import { getContractOption } from '../blocks/contract-options';
import type { RiskRef, ValidationIssue, ValidationReport } from '../types';
 
function child(element: Element | undefined, tag: string, name?: string): Element | undefined {
    return Array.from(element?.children ?? []).find(e => e.localName === tag && (name === undefined || e.getAttribute('name') === name));
}
 
function target(element: Element | undefined): Element | undefined {
    // A real block overrides its fallback shadow.
    return child(element, 'block') ?? child(element, 'shadow');
}
 
function enabled(element: Element): boolean {
    for (let current: Element | null = element; current; current = current.parentElement) {
        if (current.getAttribute('disabled') === 'true' || current.getAttribute('enabled') === 'false') return false;
    }
    return true;
}
 
function field(block: Element | undefined, name: string): string {
    return child(block, 'field', name)?.textContent?.trim() ?? '';
}
 
function positive(value: string | number | undefined): boolean {
    return value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) > 0;
}
 
interface LegFields {
    contract: string;
    digit: string;
    barrier: string;
    barrier2: string;
}
 
const BARRIER_TEXT = /^[+-]?\d+(?:\.\d+)?$/;
 
// Digit contracts need a digit in range; barrier contracts need a barrier
// (absolute price or signed offset); in/out contracts need both barriers.
function validateLegFields(
    block: Element,
    fields: LegFields,
    error: (message: string, blockType?: string) => void
) {
    const type = block.getAttribute('type') ?? '';
    const option = getContractOption(field(block, fields.contract));
    if (!option) {
        error(`${fields.contract} in ${type} must be one of the available contract types.`, type);
        return;
    }
    const digit = field(block, fields.digit);
    const barrier = field(block, fields.barrier);
    const barrier2 = field(block, fields.barrier2);
    if (option.param === 'digit') {
        if (!/^\d$/.test(digit) || Number(digit) < option.min! || Number(digit) > option.max!) {
            error(`${fields.digit} in ${type} must be a whole digit from ${option.min} to ${option.max} for ${option.label}.`, type);
        }
    } else if (option.param === 'prediction') {
        if (digit !== '' && !/^\d$/.test(digit)) {
            error(`${fields.digit} in ${type} must be a whole tick from 0 to 9 or empty (inherits Trade options).`, type);
        }
    } else if (option.param === 'barrier') {
        if (!BARRIER_TEXT.test(barrier)) {
            error(`${fields.barrier} in ${type} must be a barrier such as +0.5 or 1234.56 for ${option.label}.`, type);
        }
    } else if (option.param === 'range') {
        if (!BARRIER_TEXT.test(barrier) || !BARRIER_TEXT.test(barrier2)) {
            error(`${fields.barrier} and ${fields.barrier2} in ${type} must be low and high barriers for ${option.label}.`, type);
        }
    }
}
 
/**
 * Blockly quantizes a float field to its own precision (0.01 for money), so a
 * requested 9.209999999999999 serializes as 9.21. Limits are money, which is
 * cent-precise, so compare within that tolerance instead of exact equality.
 */
function sameLimit(actual: number, expected: number): boolean {
    return Math.abs(actual - expected) <= 1e-6;
}

// Resolve a numeric literal, following the math ("negate") wrapper the
// translator uses for stop-loss comparisons, and the named variables seeded in
// "Run once at start" (stake, take_profit, max_runs, …).
function numberLiteral(element: Element | undefined, seeds?: Map<string, number>): number | undefined {
    if (!element) return undefined;
    const type = element.getAttribute('type') ?? '';
    if (type.startsWith('math_number')) {
        const raw = field(element, 'NUM');
        const n = Number(raw);
        return raw !== '' && Number.isFinite(n) ? n : undefined;
    }
    if (type === 'variables_get' && seeds) {
        const seeded = seeds.get(field(element, 'VAR'));
        return seeded !== undefined && Number.isFinite(seeded) ? seeded : undefined;
    }
    if (type === 'math_single' && field(element, 'OP') === 'NEG') {
        const inner = numberLiteral(target(child(element, 'value', 'NUM')), seeds);
        return inner === undefined ? undefined : -inner;
    }
    return undefined;
}

// Values assigned once to named variables in the trade definition's
// INITIALIZATION stack, so a limit compared against a variable resolves back to
// the number the bot was seeded with.
function seedValues(tradeDef: Element | undefined): Map<string, number> {
    const seeds = new Map<string, number>();
    let statement = target(child(tradeDef, 'statement', 'INITIALIZATION'));
    while (statement) {
        if (enabled(statement) && statement.getAttribute('type') === 'variables_set') {
            const name = field(statement, 'VAR');
            const value = numberLiteral(target(child(statement, 'value', 'VALUE')));
            if (name && value !== undefined) seeds.set(name, value);
        }
        statement = target(child(statement, 'next'));
    }
    return seeds;
}

// Native composition expresses limits as total_profit / total_runs comparisons
// instead of registered AI blocks; accept either form for the requested risk.
function nativeLimit(after: Element | undefined, slug: string, value: number, seeds?: Map<string, number>): boolean {
    if (!after) return false;
    const compares = Array.from(after.getElementsByTagNameNS('*', 'block')).filter(
        b => b.getAttribute('type') === 'logic_compare' && enabled(b)
    );
    const operand = (cmp: Element, name: string) => target(child(cmp, 'value', name));
    const isType = (el: Element | undefined, type: string) => el?.getAttribute('type') === type;
    const near = (el: Element | undefined, expected: number) => {
        const literal = numberLiteral(el, seeds);
        return literal !== undefined && sameLimit(literal, expected);
    };
    return compares.some(cmp => {
        const op = field(cmp, 'OP');
        const a = operand(cmp, 'A');
        const b = operand(cmp, 'B');
        if (slug === 'take_profit') {
            if (!['GTE', 'GT'].includes(op)) return false;
            return (isType(a, 'total_profit') && near(b, value)) || (isType(b, 'total_profit') && near(a, value));
        }
        if (slug === 'stop_loss') {
            if (!['LTE', 'LT'].includes(op)) return false;
            return (isType(a, 'total_profit') && near(b, -value)) || (isType(b, 'total_profit') && near(a, -value));
        }
        if (slug === 'max_runs') {
            if (!['GTE', 'GT', 'EQ'].includes(op)) return false;
            return (isType(a, 'total_runs') && near(b, value)) || (isType(b, 'total_runs') && near(a, value));
        }
        return false;
    });
}
 
export function validateXml(xml: string, risk?: RiskRef): ValidationReport {
    const issues: ValidationIssue[] = [];
    const error = (message: string, blockType?: string) => issues.push({ severity: 'error', message, blockType });
    const report = () => ({ ok: issues.length === 0, issues, checkedAt: Date.now() });

    try {
        const registry = (window as any).Blockly?.Blocks;
        if (!registry || Object.keys(registry).length === 0) error('Blockly block registry is not available.');
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        if (doc.getElementsByTagName('parsererror').length) {
            error('XML is not well-formed.');
            return report();
        }
        const root = doc.documentElement;
        if (root.localName !== 'xml') error('Expected an xml workspace root.');
        const blocks = Array.from(doc.querySelectorAll('block, shadow'));
        if (!blocks.length) error('No blocks found in XML.');
        for (const block of blocks) {
            const type = block.getAttribute('type');
            if (!type) error('Block missing type attribute.');
            else if (registry && !Object.prototype.hasOwnProperty.call(registry, type)) error(`Unknown block type: ${type}`, type);
            // Only numeric-literal blocks carry a NUM field; math_number_property
            // shares the prefix but has no NUM, so require the field itself.
            if (enabled(block) && type?.startsWith('math_number') && child(block, 'field', 'NUM')) {
                const value = field(block, 'NUM');
                if (!value || !Number.isFinite(Number(value))) error(`Invalid numeric field NUM in ${type}.`, type);
            }
            if (enabled(block) && type?.startsWith('ai_')) {
                for (const name of ['AMOUNT', 'BASE', 'FACTOR', 'TICKS', 'PERIOD', 'COUNT', 'MAX_RUNS', 'RUNS']) {
                    if (child(block, 'field', name) && !positive(field(block, name))) {
                        error(`${name} in ${type} must be a positive finite number.`, type);
                    }
                }
            }
            if (enabled(block) && type === 'ai_dual_purchase') {
                validateLegFields(block, { contract: 'CONTRACT_A', digit: 'DIGIT_A', barrier: 'BARRIER_A', barrier2: 'BARRIER2_A' }, error);
                validateLegFields(block, { contract: 'CONTRACT_B', digit: 'DIGIT_B', barrier: 'BARRIER_B', barrier2: 'BARRIER2_B' }, error);
                const split = field(block, 'SPLIT');
                if (!positive(split) || Number(split) < 10 || Number(split) > 90) {
                    error('SPLIT in ai_dual_purchase must be between 10 and 90.', type);
                }
            }
            if (enabled(block) && type === 'ai_bulk_purchase') {
                validateLegFields(block, { contract: 'CONTRACT', digit: 'DIGIT', barrier: 'BARRIER', barrier2: 'BARRIER2' }, error);
                const count = field(block, 'COUNT');
                if (!positive(count) || !Number.isInteger(Number(count)) || Number(count) > 50) {
                    error('COUNT in ai_bulk_purchase must be a whole number from 1 to 50.', type);
                }
            }
        }

        const required = ['trade_definition', 'before_purchase', 'during_purchase', 'after_purchase'];
        const roots = Array.from(root.children).filter(b => b.localName === 'block');
        for (const type of required) {
            const matches = roots.filter(b => b.getAttribute('type') === type && enabled(b));
            if (matches.length !== 1) error(`Expected one enabled required top-level block: ${type}`, type);
            if (blocks.some(b => b.getAttribute('type') === type && b.parentElement !== root)) {
                error(`Required block must be top-level: ${type}`, type);
            }
        }

        // Multi-contract blocks and a native purchase in the same cycle would
        // place uncoordinated buys; allow only one purchase strategy.
        const before = roots.find(b => b.getAttribute('type') === 'before_purchase' && enabled(b));
        if (before) {
            const inner = Array.from(before.getElementsByTagNameNS('*', 'block')).filter(enabled);
            const dualBlocks = inner.filter(b => b.getAttribute('type') === 'ai_dual_purchase');
            const bulkBlocks = inner.filter(b => b.getAttribute('type') === 'ai_bulk_purchase');
            const nativePurchases = inner.filter(b => b.getAttribute('type') === 'purchase');
            if (dualBlocks.length > 1) error('Only one dual purchase block is allowed in Purchase conditions.', 'ai_dual_purchase');
            if (bulkBlocks.length > 1) error('Only one bulk purchase block is allowed in Purchase conditions.', 'ai_bulk_purchase');
            if (dualBlocks.length && bulkBlocks.length) {
                error('Use either the dual purchase block or the bulk purchase block, not both.', 'ai_bulk_purchase');
            }
            if ((dualBlocks.length || bulkBlocks.length) && nativePurchases.length) {
                error('Use either the native Purchase block or the dual/bulk purchase block, not both.', 'purchase');
            }
        }

        const tradeDef = roots.find(b => b.getAttribute('type') === 'trade_definition' && enabled(b));
        if (tradeDef) {
            let market = target(child(tradeDef, 'statement', 'TRADE_OPTIONS'));
            const chain: [string, string[]][] = [
                ['trade_definition_market', ['MARKET_LIST', 'SUBMARKET_LIST', 'SYMBOL_LIST']],
                ['trade_definition_tradetype', ['TRADETYPECAT_LIST', 'TRADETYPE_LIST']],
                ['trade_definition_contracttype', ['TYPE_LIST']],
                ['trade_definition_candleinterval', ['CANDLEINTERVAL_LIST']],
                ['trade_definition_restartbuysell', ['TIME_MACHINE_ENABLED']],
                ['trade_definition_restartonerror', ['RESTARTONERROR']],
            ];
            for (const [type, fields] of chain) {
                if (!market || market.getAttribute('type') !== type || !enabled(market)) {
                    error(`TRADE_OPTIONS must contain the enabled market chain; expected ${type}.`, type);
                    break;
                }
                for (const name of fields) {
                    if (!field(market, name)) error(`Missing ${name} in ${type}.`, type);
                }
                if (type === 'trade_definition_candleinterval' && !positive(field(market, 'CANDLEINTERVAL_LIST'))) {
                    error('Candle interval must be a positive number.', type);
                }
                market = target(child(market, 'next'));
            }
            const options = target(child(tradeDef, 'statement', 'SUBMARKET'));
            if (!options || options.getAttribute('type') !== 'trade_definition_tradeoptions' || !enabled(options)) {
                error('SUBMARKET must contain an enabled trade_definition_tradeoptions block.');
            } else {
                // Currency is an account-derived field_label and is not serialized by Blockly.
                for (const name of ['DURATIONTYPE_LIST']) {
                    if (!field(options, name)) error(`Trade options missing ${name}.`);
                }
                if (!['t', 's', 'm', 'h', 'd'].includes(field(options, 'DURATIONTYPE_LIST'))) {
                    error('Trade options contain an invalid duration unit.');
                }
                for (const name of ['AMOUNT', 'DURATION']) {
                    const value = target(child(options, 'value', name));
                    let valid = false;
                    if (value && enabled(value)) {
                        const type = value.getAttribute('type');
                        if (type?.startsWith('math_number')) valid = positive(field(value, 'NUM'));
                        else if (name === 'AMOUNT' && type === 'variables_get') {
                            // Martingale stake must have a positive literal initialization, not just a shadow fallback.
                            let init = target(child(tradeDef, 'statement', 'INITIALIZATION'));
                            while (init) {
                                if (enabled(init) && init.getAttribute('type') === 'variables_set' && field(init, 'VAR') === field(value, 'VAR')) {
                                    const initialValue = target(child(init, 'value', 'VALUE'));
                                    valid = !!initialValue && enabled(initialValue) && !!initialValue.getAttribute('type')?.startsWith('math_number') && positive(field(initialValue, 'NUM'));
                                    break;
                                }
                                init = target(child(init, 'next'));
                            }
                        } else if (name === 'AMOUNT' && type === 'ai_reverse_martingale') {
                            valid = positive(field(value, 'BASE')) && positive(field(value, 'FACTOR'));
                        }
                    }
                    if (!valid) error(`${name} must have a valid positive numeric value (or a verified positive stake initialization).`);
                }
                if (child(options, 'mutation')?.getAttribute('has_prediction') === 'true') {
                    const prediction = target(child(options, 'value', 'PREDICTION'));
                    const value = field(prediction, 'NUM');
                    if (!prediction || !enabled(prediction) || !prediction.getAttribute('type')?.startsWith('math_number') || !value || !Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 9) {
                        error('PREDICTION must be an integer from 0 to 9.');
                    }
                }
            }
        }

        // Requested limits must be unconditional, enabled statements before any trade-again branch.
        // Native AI block names retain their ai_ prefix in serialized workspaces.
        const after = roots.find(b => b.getAttribute('type') === 'after_purchase' && enabled(b));
        const limits = new Map<string, number>();
        let statement = target(child(after, 'statement', 'AFTERPURCHASE_STACK'));
        while (statement && enabled(statement)) {
            const type = statement.getAttribute('type') ?? '';
            const slug = type.replace(/^ai_/, '');
            if (!['take_profit', 'stop_loss', 'max_runs'].includes(slug)) break;
            const raw = field(statement, slug === 'max_runs' ? 'COUNT' : 'AMOUNT');
            if (!positive(raw) || (slug === 'max_runs' && !Number.isInteger(Number(raw)))) {
                error(`Invalid positive risk limit in ${type}.`, type);
            } else {
                limits.set(slug, Number(raw));
            }
            statement = target(child(statement, 'next'));
        }
        const requested: [keyof RiskRef, string][] = [['takeProfit', 'take_profit'], ['stopLoss', 'stop_loss'], ['maxRuns', 'max_runs']];
        const seeds = seedValues(tradeDef);
        for (const [key, slug] of requested) {
            const value = risk?.[key];
            if (value === undefined) continue;
            if (!positive(value) || (key === 'maxRuns' && !Number.isInteger(value))) error(`Invalid requested risk limit: ${key}.`);
            else {
                const serialized = limits.get(slug);
                const satisfied = serialized !== undefined ? sameLimit(serialized, value) : nativeLimit(after, slug, Number(value), seeds);
                if (!satisfied) {
                    error(`Requested ${key} (${value}) is not present in the enabled after_purchase risk chain.`, slug);
                }
            }
        }
    } catch (e: any) {
        error(`Validation error: ${e?.message ?? String(e)}`);
    }
    return report();
}
 
export function validateWorkspace(risk?: RiskRef): ValidationReport {
    try {
        const Blockly = (window as any).Blockly;
        const workspace = Blockly?.derivWorkspace;
        if (!workspace) throw new Error('Workspace not available.');
        const dom = Blockly.Xml.workspaceToDom(workspace);
        return validateXml(Blockly.Xml.domToPrettyText(dom), risk);
    } catch (e: any) {
        return { ok: false, issues: [{ severity: 'error', message: e?.message ?? String(e) }], checkedAt: Date.now() };
    }
}
 