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
 
// Digit contracts need a digit in range (a blank digit is only allowed where it
// inherits the Trade parameters prediction); barrier contracts need a barrier
// (absolute price or signed offset); in/out contracts need both barriers.
function validateLegFields(
    block: Element,
    fields: LegFields,
    error: (message: string, blockType?: string) => void,
    opts: { digitMayInherit?: boolean } = {}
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
        if (digit === '' && opts.digitMayInherit) {
            // Blank digit inherits the Trade parameters prediction; the trade
            // options branch cross-checks that prediction exists and is in range.
        } else if (!/^\d$/.test(digit) || Number(digit) < option.min! || Number(digit) > option.max!) {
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
// the number the bot was seeded with. Entries accumulate in order so a seed
// copied from an earlier variable (stake from base_stake) also resolves.
function seedValues(tradeDef: Element | undefined): Map<string, number> {
    const seeds = new Map<string, number>();
    let statement = target(child(tradeDef, 'statement', 'INITIALIZATION'));
    while (statement) {
        if (enabled(statement) && statement.getAttribute('type') === 'variables_set') {
            const name = field(statement, 'VAR');
            const value = numberLiteral(target(child(statement, 'value', 'VALUE')), seeds);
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
        const bulkCountValues: Element[] = [];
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
            if (enabled(block) && type === 'ai_entry_digit_pattern') {
                const ticks = Number(field(block, 'TICKS'));
                const under = Number(field(block, 'UNDER'));
                const above = Number(field(block, 'ABOVE'));
                const threshold = Number(field(block, 'THRESHOLD'));
                if (!Number.isInteger(ticks) || ticks < 2 || ticks > 100) {
                    error('TICKS in ai_entry_digit_pattern must be a whole number from 2 to 100.', type);
                }
                if (!Number.isInteger(under) || under < 0 || under > ticks) {
                    error('UNDER in ai_entry_digit_pattern must be a whole number inside the window.', type);
                }
                if (!Number.isInteger(above) || above < 0 || above > ticks) {
                    error('ABOVE in ai_entry_digit_pattern must be a whole number inside the window.', type);
                }
                if (!Number.isInteger(threshold) || threshold < 0 || threshold > 9) {
                    error('THRESHOLD in ai_entry_digit_pattern must be a whole digit from 0 to 9.', type);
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
                validateLegFields(
                    block,
                    { contract: 'CONTRACT', digit: 'DIGIT', barrier: 'BARRIER', barrier2: 'BARRIER2' },
                    error,
                    { digitMayInherit: true }
                );
                const countVar = target(child(block, 'value', 'COUNT_VAR'));
                if (countVar) {
                    // Resolve the wired variable against the start seeds below.
                    bulkCountValues.push(countVar);
                } else {
                    const count = field(block, 'COUNT');
                    if (!positive(count) || !Number.isInteger(Number(count)) || Number(count) > 50) {
                        error('COUNT in ai_bulk_purchase must be a whole number from 1 to 50.', type);
                    }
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
            const seeded = seedValues(tradeDef);
            for (const value of bulkCountValues) {
                const resolved = numberLiteral(value, seeded);
                if (resolved === undefined || !Number.isInteger(resolved) || resolved < 1 || resolved > 50) {
                    error('COUNT_VAR in ai_bulk_purchase must read a seeded whole number from 1 to 50.', 'ai_bulk_purchase');
                }
            }
            // Gate and entry blocks may read the seeded prediction variable
            // instead of a literal digit; validate whatever they resolve to.
            for (const block of blocks) {
                if (!enabled(block)) continue;
                const type = block.getAttribute('type');
                const inputs: [string, string][] =
                    type === 'ai_entry_digit_pattern'
                        ? [['THRESHOLD_VAR', 'THRESHOLD']]
                        : type === 'ai_entry_digit'
                          ? [['VALUE_VAR', 'VALUE']]
                          : [];
                for (const [input, label] of inputs) {
                    const wired = target(child(block, 'value', input));
                    if (!wired) continue;
                    const resolved = numberLiteral(wired, seeded);
                    if (resolved === undefined || !Number.isInteger(resolved) || resolved < 0 || resolved > 9) {
                        error(`${input} in ${type} must read a seeded whole digit from 0 to 9 (${label}).`, type);
                    }
                }
            }
            let market = target(child(tradeDef, 'statement', 'TRADE_OPTIONS'));
            const chain: [string, string[]][] = [
                ['trade_definition_market', ['MARKET_LIST', 'SUBMARKET_LIST', 'SYMBOL_LIST']],
                ['trade_definition_tradetype', ['TRADETYPECAT_LIST', 'TRADETYPE_LIST']],
                ['trade_definition_contracttype', ['TYPE_LIST']],
                ['trade_definition_candleinterval', ['CANDLEINTERVAL_LIST']],
                ['trade_definition_restartbuysell', ['TIME_MACHINE_ENABLED']],
                ['trade_definition_restartonerror', ['RESTARTONERROR']],
            ];
            let tradeType = '';
            for (const [type, fields] of chain) {
                if (!market || market.getAttribute('type') !== type || !enabled(market)) {
                    error(`TRADE_OPTIONS must contain the enabled market chain; expected ${type}.`, type);
                    break;
                }
                for (const name of fields) {
                    if (!field(market, name)) error(`Missing ${name} in ${type}.`, type);
                }
                if (type === 'trade_definition_tradetype') tradeType = field(market, 'TRADETYPE_LIST');
                if (type === 'trade_definition_candleinterval' && !positive(field(market, 'CANDLEINTERVAL_LIST'))) {
                    error('Candle interval must be a positive number.', type);
                }
                market = target(child(market, 'next'));
            }

            const validateAmount = (options: Element) => {
                const value = target(child(options, 'value', 'AMOUNT'));
                let valid = false;
                if (value && enabled(value)) {
                    const valueType = value.getAttribute('type');
                    if (valueType?.startsWith('math_number')) valid = positive(field(value, 'NUM'));
                    else if (valueType === 'variables_get') {
                        // The stake variable must resolve to a positive seeded value
                        // (possibly copied from base_stake), not just a shadow fallback.
                        const seededStake = seeded.get(field(value, 'VAR'));
                        valid = seededStake !== undefined && positive(seededStake);
                    } else if (valueType === 'ai_reverse_martingale') {
                        valid = positive(field(value, 'BASE')) && positive(field(value, 'FACTOR'));
                    }
                }
                if (!valid) error('AMOUNT must have a valid positive numeric value (or a verified positive stake initialization).');
            };

            const validateExits = (options: Element, statementName: string, allowed: string[], label: string) => {
                const seen = new Set<string>();
                let exit = target(child(options, 'statement', statementName));
                while (exit && enabled(exit)) {
                    const exitType = exit.getAttribute('type') ?? '';
                    if (!allowed.includes(exitType)) {
                        error(`${statementName} in the ${label} options contains an unsupported block: ${exitType}.`, exitType);
                        break;
                    }
                    if (seen.has(exitType)) {
                        error(`${statementName} must not repeat ${exitType}.`, exitType);
                        break;
                    }
                    seen.add(exitType);
                    const amount = target(child(exit, 'value', 'AMOUNT'));
                    if (!amount || !enabled(amount) || !amount.getAttribute('type')?.startsWith('math_number') || !positive(field(amount, 'NUM'))) {
                        error(`${exitType} in ${statementName} must have a positive amount.`, exitType);
                    }
                    exit = target(child(exit, 'next'));
                }
            };

            const options = target(child(tradeDef, 'statement', 'SUBMARKET'));
            const expectedType =
                tradeType === 'multiplier' ? 'trade_definition_multiplier'
                : tradeType === 'accumulator' ? 'trade_definition_accumulator'
                : 'trade_definition_tradeoptions';
            if (!options || options.getAttribute('type') !== expectedType || !enabled(options)) {
                error(`SUBMARKET must contain an enabled ${expectedType} block.`);
            } else if (expectedType === 'trade_definition_multiplier') {
                if (!positive(field(options, 'MULTIPLIERTYPE_LIST')) || !Number.isInteger(Number(field(options, 'MULTIPLIERTYPE_LIST')))) {
                    error('MULTIPLIERTYPE_LIST must be a positive whole multiplier such as 100.');
                }
                validateAmount(options);
                validateExits(options, 'MULTIPLIER_PARAMS', ['multiplier_take_profit', 'multiplier_stop_loss'], 'multiplier');
            } else if (expectedType === 'trade_definition_accumulator') {
                const growth = field(options, 'GROWTHRATE_LIST');
                if (!positive(growth) || Number(growth) > 1) {
                    error('GROWTHRATE_LIST must be a positive fraction such as 0.03 for 3%.');
                }
                validateAmount(options);
                validateExits(options, 'ACCUMULATOR_PARAMS', ['accumulator_take_profit'], 'accumulator');
            } else {
                // Currency is an account-derived field_label and is not serialized by Blockly.
                for (const name of ['DURATIONTYPE_LIST']) {
                    if (!field(options, name)) error(`Trade options missing ${name}.`);
                }
                if (!['t', 's', 'm', 'h', 'd'].includes(field(options, 'DURATIONTYPE_LIST'))) {
                    error('Trade options contain an invalid duration unit.');
                }
                validateAmount(options);
                const duration = target(child(options, 'value', 'DURATION'));
                if (!duration || !enabled(duration) || !duration.getAttribute('type')?.startsWith('math_number') || !positive(field(duration, 'NUM'))) {
                    error('DURATION must have a valid positive numeric value.');
                }

                const mutation = child(options, 'mutation');
                const hasFirst = mutation?.getAttribute('has_first_barrier') === 'true';
                const hasSecond = mutation?.getAttribute('has_second_barrier') === 'true';
                if (hasSecond && !hasFirst) error('A second barrier requires a first barrier in the trade options.');
                const barrierChecks: [boolean, string, string][] = [
                    [hasFirst, 'BARRIEROFFSET', 'BARRIEROFFSETTYPE_LIST'],
                    [hasSecond, 'SECONDBARRIEROFFSET', 'SECONDBARRIEROFFSETTYPE_LIST'],
                ];
                for (const [present, valueName, typeName] of barrierChecks) {
                    if (!present) continue;
                    if (!['+', '-', 'absolute'].includes(field(options, typeName))) {
                        error(`${typeName} must be +, - or absolute.`);
                    }
                    const barrier = target(child(options, 'value', valueName));
                    if (!barrier || !enabled(barrier) || !barrier.getAttribute('type')?.startsWith('math_number') || !positive(field(barrier, 'NUM'))) {
                        error(`${valueName} must have a positive numeric barrier value.`);
                    }
                }
                if (mutation?.getAttribute('has_prediction') === 'true') {
                    const prediction = target(child(options, 'value', 'PREDICTION'));
                    // The prediction may be a seeded variable (the single digit source).
                    const resolved = numberLiteral(prediction, seeded);
                    if (!prediction || !enabled(prediction) || resolved === undefined || !Number.isInteger(resolved) || resolved < 0 || resolved > 9) {
                        error('PREDICTION must be an integer from 0 to 9 (or a seeded variable holding one).');
                    }
                }
                // The bulk block owns the purchases. An explicit DIGIT must equal
                // the trade options prediction; a blank DIGIT inherits that
                // prediction, which therefore must be present and in range.
                const bulk = blocks.find(b => enabled(b) && b.getAttribute('type') === 'ai_bulk_purchase');
                const bulkDigit = bulk ? field(bulk, 'DIGIT') : '';
                const bulkOption = bulk ? getContractOption(field(bulk, 'CONTRACT')) : undefined;
                if (bulk && bulkOption?.param === 'digit') {
                    const predictionNumber = numberLiteral(target(child(options, 'value', 'PREDICTION')), seeded);
                    const predictionText = predictionNumber === undefined ? '' : String(predictionNumber);
                    if (predictionNumber === undefined) {
                        error(
                            bulkDigit
                                ? `Trade options must set PREDICTION to the bulk purchase digit (${bulkDigit}).`
                                : `Trade options must set PREDICTION: the blank bulk digit inherits it.`,
                            'ai_bulk_purchase'
                        );
                    } else if (bulkDigit && predictionText !== bulkDigit) {
                        error(`Trade options PREDICTION (${predictionText}) must match the bulk purchase digit (${bulkDigit}).`, 'ai_bulk_purchase');
                    } else if (!bulkDigit && !Number.isInteger(predictionNumber)) {
                        error('Trade options PREDICTION must be a whole digit because the bulk purchase inherits it.', 'ai_bulk_purchase');
                    } else if (!bulkDigit && (predictionNumber < bulkOption.min! || predictionNumber > bulkOption.max!)) {
                        error(
                            `Trade options PREDICTION (${predictionText}) must be from ${bulkOption.min} to ${bulkOption.max} for ${bulkOption.label}, which the bulk purchase inherits.`,
                            'ai_bulk_purchase'
                        );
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
 