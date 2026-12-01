import type { CapabilityRef, RiskRef, StrategyIR } from '../types';
import { CONTRACT_DROPDOWN_OPTIONS, getContractOption } from './contract-options';
import type { AiBlockSpec } from './custom-block-engine';
 
const NUM = '((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)';
 
function num(text: string, patterns: RegExp[], fallback: number): number {
    for (const re of patterns) {
        const m = text.match(re);
        if (m) {
            const n = parseFloat((m[1] ?? '').replace(/,/g, ''));
            if (!Number.isNaN(n)) return n;
        }
    }
    return fallback;
}
 
const ONCE_SCAN = /\b(?:just|only)\s+once\b|\bone[\s-]?time\b|\bfirst\s+(?:trade|entry)\s+only\b|\bscan\s+(?:the\s+)?entry\s+once\b|\bentry\s+once\b/i;
 
function scanMode(text: string): 'once' | 'each_trade' {
    return ONCE_SCAN.test(text) ? 'once' : 'each_trade';
}
 
export type CapabilityPlacement = 'after_purchase' | 'entry_gate' | 'amount' | 'purchase';
 
export interface CapabilityDef {
    slug: string;
    displayName: string;
    description: string;
    handler: string;
    placement: CapabilityPlacement;
    patterns: RegExp[];
    extractParams: (text: string, ctx: { stake?: number }) => Record<string, number | string>;
    buildSpec: (params: Record<string, number | string>) => AiBlockSpec;
}
 
function spec(
    def: Pick<CapabilityDef, 'slug' | 'displayName' | 'description' | 'handler'>,
    shape: {
        message0: string;
        args0: any[];
        output: string | null;
        statement?: boolean;
        paramMap: Record<string, any>;
        defaults: Record<string, string | number>;
    }
): AiBlockSpec {
    return {
        type: `ai_${def.slug}`,
        displayName: def.displayName,
        description: def.description,
        purpose: def.description,
        usage:
            shape.output !== null
                ? 'Connect the output into a condition or stake input. Fields are configurable.'
                : 'Place in the after-purchase stack; it runs after each contract settles.',
        example: def.displayName,
        message0: shape.message0,
        args0: shape.args0,
        output: shape.output,
        statement: shape.statement,
        handler: def.handler,
        paramMap: shape.paramMap,
        defaults: shape.defaults,
    };
}
 
export const CAPABILITY_CATALOG: CapabilityDef[] = [
    {
        slug: 'take_profit',
        displayName: 'Take Profit',
        description: 'Stops the bot once session profit reaches the target amount.',
        handler: 'take_profit',
        placement: 'after_purchase',
        patterns: [/\btake\s*profit\b/],
        extractParams: text => ({
            amount: num(
                text,
                [
                    new RegExp(`take\\s*profit\\s*(?:of|to|=|:|at)?\\s*\\$?${NUM}`, 'i'),
                    new RegExp(`take\\s*profit\\b[^\\d.]{0,30}?\\$?${NUM}`, 'i'),
                ],
                10
            ),
        }),
        buildSpec(params) {
            const amount = Number(params.amount ?? 10);
            return spec(this, {
                message0: 'Take profit — stop when session profit reaches %1',
                args0: [{ type: 'field_number', name: 'AMOUNT', value: amount, min: 0, precision: 0.01 }],
                output: null,
                statement: true,
                paramMap: { amount: { field: 'AMOUNT', numeric: true } },
                defaults: { AMOUNT: amount },
            });
        },
    },
    {
        slug: 'stop_loss',
        displayName: 'Stop Loss',
        description: 'Stops the bot once session loss reaches the limit amount.',
        handler: 'stop_loss',
        placement: 'after_purchase',
        patterns: [/\bstop\s*loss\b/],
        extractParams: text => ({
            amount: num(
                text,
                [
                    new RegExp(`stop\\s*loss\\s*(?:of|to|=|:|at)?\\s*\\$?${NUM}`, 'i'),
                    new RegExp(`stop\\s*loss\\b[^\\d.]{0,30}?\\$?${NUM}`, 'i'),
                ],
                10
            ),
        }),
        buildSpec(params) {
            const amount = Number(params.amount ?? 10);
            return spec(this, {
                message0: 'Stop loss — stop when session loss reaches %1',
                args0: [{ type: 'field_number', name: 'AMOUNT', value: amount, min: 0, precision: 0.01 }],
                output: null,
                statement: true,
                paramMap: { amount: { field: 'AMOUNT', numeric: true } },
                defaults: { AMOUNT: amount },
            });
        },
    },
    {
        slug: 'max_runs',
        displayName: 'Maximum Trades',
        description: 'Stops the bot after the configured number of settled trades in this session.',
        handler: 'max_runs',
        placement: 'after_purchase',
        patterns: [/\bmax(?:imum)?\s*(?:runs|trades)\b/i],
        extractParams: text => ({
            count: num(text, [new RegExp(`max(?:imum)?\\s*(?:runs|trades)\\s*(?:of|to|=|:)?\\s*${NUM}`, 'i')], 10),
        }),
        buildSpec(params) {
            const count = Number(params.count ?? 10);
            return spec(this, {
                message0: 'Stop after %1 settled trades',
                args0: [{ type: 'field_number', name: 'COUNT', value: count, min: 1, precision: 1 }],
                output: null,
                statement: true,
                paramMap: { count: { field: 'COUNT', numeric: true } },
                defaults: { COUNT: count },
            });
        },
    },
    {
        slug: 'reverse_martingale',
        displayName: 'Reverse Martingale',
        description: 'Anti-martingale (parlay): increases stake after a win and resets to base after a loss.',
        handler: 'reverse_martingale',
        placement: 'amount',
        patterns: [/\breverse\s*martingale\b/, /\banti[\s-]?martingale\b/, /\bparlay\b/],
        extractParams: (text, ctx) => ({
            base: num(text, [new RegExp(`base\\s*(?:stake)?\\s*(?:of|to|=|:)?\\s*\\$?${NUM}`, 'i')], ctx.stake ?? 1),
            factor: num(
                text,
                [
                    new RegExp(`(?:factor|multiplier)\\s*(?:of|to|=|:)?\\s*${NUM}`, 'i'),
                    new RegExp(`martingale\\s*(?:factor)?\\s*(?:of|to|=|:)?\\s*${NUM}`, 'i'),
                ],
                2
            ),
        }),
        buildSpec(params) {
            const base = Number(params.base ?? 1);
            const factor = Number(params.factor ?? 2);
            return spec(this, {
                message0: 'Reverse martingale stake (base %1 , factor %2 after a win)',
                args0: [
                    { type: 'field_number', name: 'BASE', value: base, min: 0, precision: 0.01 },
                    { type: 'field_number', name: 'FACTOR', value: factor, min: 1, precision: 0.1 },
                ],
                output: 'Number',
                paramMap: { base: { field: 'BASE', numeric: true }, factor: { field: 'FACTOR', numeric: true } },
                defaults: { BASE: base, FACTOR: factor },
            });
        },
    },
    {
        slug: 'entry_scanner',
        displayName: 'Entry Point Scanner',
        description:
            'Signals entry after N consecutive ticks move in the chosen direction, rechecking before every trade or only until the first match.',
        handler: 'entry_scanner',
        placement: 'entry_gate',
        patterns: [/\bentry\s*(?:point\s*)?scanner\b/, /\bscan\s+for\s+entry\b/, /\bentry\s*signal\b/, /\bscanner\b/],
        extractParams: text => ({
            direction: /\b(fall|down|bear|bearish)\b/i.test(text) ? 'fall' : 'rise',
            ticks: num(
                text,
                [
                    new RegExp(`${NUM}\\s*(?:consecutive\\s*)?(?:rise\\s*|fall\\s*|up\\s*|down\\s*)?ticks?`, 'i'),
                    new RegExp(`${NUM}\\s*(?:in a row|consecutive|straight)`, 'i'),
                ],
                3
            ),
            scan: scanMode(text),
        }),
        buildSpec(params) {
            const direction = params.direction === 'fall' ? 'fall' : 'rise';
            const ticks = Math.max(2, Math.round(Number(params.ticks ?? 3)));
            const scan = params.scan === 'once' ? 'once' : 'each_trade';
            return spec(this, {
                message0: 'Entry scanner: %1 consecutive %2 ticks — scan %3',
                args0: [
                    { type: 'field_dropdown', name: 'DIRECTION', options: [['rise', 'rise'], ['fall', 'fall']] },
                    { type: 'field_number', name: 'TICKS', value: ticks, min: 2, max: 100, precision: 1 },
                    {
                        type: 'field_dropdown',
                        name: 'SCAN',
                        options: [['each trade', 'each_trade'], ['just once', 'once']],
                    },
                ],
                output: 'Boolean',
                paramMap: {
                    direction: { field: 'DIRECTION' },
                    ticks: { field: 'TICKS', numeric: true },
                    scan: { field: 'SCAN' },
                },
                defaults: { DIRECTION: direction, TICKS: ticks, SCAN: scan },
            });
        },
    },
    {
        slug: 'entry_digit',
        displayName: 'Entry Point Digit',
        description:
            'Signals entry based on the current final digit (even/odd/over/under/equals), rechecking before every trade or only until the first match.',
        handler: 'entry_digit',
        placement: 'entry_gate',
        patterns: [/\bentry\s*(?:point\s*)?digit\b/, /\bdigit\s*entry\b/, /\benter\s*(?:when|on|if)\s*(?:the\s*)?(?:last\s*)?digit\b/],
        extractParams: text => {
            const t = text.toLowerCase();
            let condition = 'even';
            if (/\bodd\b/.test(t)) condition = 'odd';
            else if (/\b(even)\b/.test(t)) condition = 'even';
            else if (/\b(over|above|greater|higher)\b/.test(t)) condition = 'over';
            else if (/\b(under|below|less|lower)\b/.test(t)) condition = 'under';
            else if (/\b(match|matches|equal|equals|is)\b/.test(t)) condition = 'equals';
            const value = num(
                text,
                [
                    new RegExp(`(?:digit|over|under|above|below|equals?|match(?:es)?|is|of|to)\\s*(\\d)\\b`, 'i'),
                ],
                0
            );
            return { condition, value, scan: scanMode(text) };
        },
        buildSpec(params) {
            const condition = String(params.condition ?? 'even');
            const value = Math.min(9, Math.max(0, Math.round(Number(params.value ?? 0))));
            const scan = params.scan === 'once' ? 'once' : 'each_trade';
            return spec(this, {
                message0: 'Enter when last digit is %1 %2 — scan %3',
                args0: [
                    {
                        type: 'field_dropdown',
                        name: 'CONDITION',
                        options: [
                            ['even', 'even'],
                            ['odd', 'odd'],
                            ['over', 'over'],
                            ['under', 'under'],
                            ['equals', 'equals'],
                        ],
                    },
                    { type: 'field_number', name: 'VALUE', value, min: 0, max: 9, precision: 1 },
                    {
                        type: 'field_dropdown',
                        name: 'SCAN',
                        options: [['each trade', 'each_trade'], ['just once', 'once']],
                    },
                ],
                output: 'Boolean',
                paramMap: {
                    condition: { field: 'CONDITION' },
                    value: { field: 'VALUE', numeric: true },
                    scan: { field: 'SCAN' },
                },
                defaults: { CONDITION: condition, VALUE: value, SCAN: scan },
            });
        },
    },
    {
        slug: 'dual_purchase',
        displayName: 'Buy Two Contracts Together',
        description:
            'Buys two digit contracts in the same trade cycle (e.g. Over 1 and Under 8), splitting the cycle stake between the legs.',
        handler: 'dual_purchase',
        placement: 'purchase',
        patterns: [
            /\b(?:over|above|under|below|match(?:es|ing)?|differ(?:s|ent)?|equal(?:s)?)\s*(?:digit\s*)?\d\b[^.!?\n]*\b(?:and|plus|with)\b[^.!?\n]*\b(?:over|above|under|below|match(?:es|ing)?|differ(?:s|ent)?|equal(?:s)?)\s*(?:digit\s*)?\d\b/i,
            /\b(?:two|2|both|dual|simultaneous(?:ly)?|at\s+the\s+same\s+time|same\s+run)\b[^.!?\n]*\b(?:over|above|under|below|match(?:es|ing)?|differ(?:s|ent)?)\b[^.!?\n]*\b(?:and|plus)\b[^.!?\n]*\b(?:over|above|under|below|match(?:es|ing)?|differ(?:s|ent)?)\b/i,
        ],
        extractParams: text => {
            const legs: { contractType: string; prediction: number }[] = [];
            for (const match of text.matchAll(/\b(over|above|under|below|match(?:es|ing)?|differ(?:s|ent)?|equal(?:s)?(?:\s+to)?)\s*(?:digit\s*)?(\d)\b/gi)) {
                const leg = dualLeg(match[1], Number(match[2]));
                if (!leg) continue;
                if (!legs.some(existing => existing.contractType === leg.contractType && existing.prediction === leg.prediction)) {
                    legs.push(leg);
                }
                if (legs.length === 2) break;
            }
            if (legs.length < 2) return {};
            const split = num(
                text,
                [
                    /(\d{1,2})\s*%\s*(?:on|for|to|in)?\s*(?:the\s*)?(?:first|leg\s*(?:1|a)|over|under)/i,
                    /(?:split|first\s+leg)\D{0,10}(\d{1,2})\s*%?/i,
                    /(\d{1,2})\s*\/\s*\d{1,2}/,
                ],
                50
            );
            return {
                contract_a: legs[0].contractType,
                digit_a: legs[0].prediction,
                contract_b: legs[1].contractType,
                digit_b: legs[1].prediction,
                split: Math.min(90, Math.max(10, Math.round(split))),
            };
        },
        buildSpec(params) {
            const contractA = getContractOption(params.contract_a) ? String(params.contract_a) : 'DIGITOVER';
            const contractB = getContractOption(params.contract_b) ? String(params.contract_b) : 'DIGITUNDER';
            const digitA = Math.min(9, Math.max(0, Math.round(Number(params.digit_a ?? 1))));
            const digitB = Math.min(9, Math.max(0, Math.round(Number(params.digit_b ?? 8))));
            const split = Math.min(90, Math.max(10, Math.round(Number(params.split ?? 50))));
            const barrierA = String(params.barrier_a ?? '');
            const barrier2A = String(params.barrier2_a ?? '');
            const barrierB = String(params.barrier_b ?? '');
            const barrier2B = String(params.barrier2_b ?? '');
            return spec(this, {
                message0: 'Buy two contracts together: %1 %2 and %3 %4 — first leg %5%% of stake · barriers %6 / %7 and %8 / %9',
                args0: [
                    { type: 'field_dropdown', name: 'CONTRACT_A', options: CONTRACT_DROPDOWN_OPTIONS },
                    { type: 'field_input', name: 'DIGIT_A', text: String(digitA) },
                    { type: 'field_dropdown', name: 'CONTRACT_B', options: CONTRACT_DROPDOWN_OPTIONS },
                    { type: 'field_input', name: 'DIGIT_B', text: String(digitB) },
                    { type: 'field_number', name: 'SPLIT', value: split, min: 10, max: 90, precision: 1 },
                    { type: 'field_input', name: 'BARRIER_A', text: barrierA },
                    { type: 'field_input', name: 'BARRIER2_A', text: barrier2A },
                    { type: 'field_input', name: 'BARRIER_B', text: barrierB },
                    { type: 'field_input', name: 'BARRIER2_B', text: barrier2B },
                ],
                output: null,
                statement: true,
                paramMap: {
                    contract_a: { field: 'CONTRACT_A' },
                    digit_a: { field: 'DIGIT_A' },
                    contract_b: { field: 'CONTRACT_B' },
                    digit_b: { field: 'DIGIT_B' },
                    split: { field: 'SPLIT', numeric: true },
                    barrier_a: { field: 'BARRIER_A' },
                    barrier2_a: { field: 'BARRIER2_A' },
                    barrier_b: { field: 'BARRIER_B' },
                    barrier2_b: { field: 'BARRIER2_B' },
                },
                defaults: {
                    CONTRACT_A: contractA,
                    DIGIT_A: String(digitA),
                    CONTRACT_B: contractB,
                    DIGIT_B: String(digitB),
                    SPLIT: split,
                    BARRIER_A: barrierA,
                    BARRIER2_A: barrier2A,
                    BARRIER_B: barrierB,
                    BARRIER2_B: barrier2B,
                },
            });
        },
    },
    {
        slug: 'bulk_purchase',
        displayName: 'Bulk Buy Contracts',
        description:
            'Buys the same contract N times in one trade cycle, dividing the cycle stake evenly between the copies.',
        handler: 'bulk_purchase',
        placement: 'purchase',
        patterns: [
            /\bbulk\b/i,
            /\bbatch\b/i,
            /\b(?:buy|purchase|place)\s+\d{1,2}\s*(?:x|copies|contracts?|trades?)\b/i,
            /\b\d{1,2}\s*(?:x|copies)\b/i,
        ],
        extractParams: text => {
            const count = num(
                text,
                [
                    /\bbulk(?:\s+trades?)?\s*(?:of|:|=|size)?\s*(\d{1,2})/i,
                    /(\d{1,2})\s*(?:x|times|copies|contracts?|trades?)\b/i,
                    /(\d{1,2})/,
                ],
                1
            );
            return { count: Math.min(50, Math.max(1, Math.round(count))) };
        },
        buildSpec(params) {
            const count = Math.min(50, Math.max(1, Math.round(Number(params.count ?? 1))));
            const contract = getContractOption(params.contract) ? String(params.contract) : 'DIGITOVER';
            const digit = String(params.digit ?? '1');
            const barrier = String(params.barrier ?? '');
            const barrier2 = String(params.barrier2 ?? '');
            return spec(this, {
                message0: 'Bulk buy %1 identical contracts: %2 %3 · barrier %4 / %5',
                args0: [
                    { type: 'field_number', name: 'COUNT', value: count, min: 1, max: 50, precision: 1 },
                    { type: 'field_dropdown', name: 'CONTRACT', options: CONTRACT_DROPDOWN_OPTIONS },
                    { type: 'field_input', name: 'DIGIT', text: digit },
                    { type: 'field_input', name: 'BARRIER', text: barrier },
                    { type: 'field_input', name: 'BARRIER2', text: barrier2 },
                ],
                output: null,
                statement: true,
                paramMap: {
                    count: { field: 'COUNT', numeric: true },
                    contract: { field: 'CONTRACT' },
                    digit: { field: 'DIGIT' },
                    barrier: { field: 'BARRIER' },
                    barrier2: { field: 'BARRIER2' },
                },
                defaults: { COUNT: count, CONTRACT: contract, DIGIT: digit, BARRIER: barrier, BARRIER2: barrier2 },
            });
        },
    },
];
 
// Digit barriers must stay inside the range the platform accepts for each
// contract type, otherwise the leg would never be offered.
function dualLeg(condition: string, digit: number): { contractType: string; prediction: number } | null {
    const text = condition.toLowerCase();
    if (text.startsWith('over') || text.startsWith('above')) {
        return digit >= 0 && digit <= 8 ? { contractType: 'DIGITOVER', prediction: digit } : null;
    }
    if (text.startsWith('under') || text.startsWith('below')) {
        return digit >= 1 && digit <= 9 ? { contractType: 'DIGITUNDER', prediction: digit } : null;
    }
    if (text.startsWith('match') || text.startsWith('equal')) return { contractType: 'DIGITMATCH', prediction: digit };
    if (text.startsWith('differ')) return { contractType: 'DIGITDIFF', prediction: digit };
    return null;
}
 
export function normalizeStrategyCapabilities(ir: StrategyIR): StrategyIR {
    const capabilities = new Map((ir.capabilities ?? []).map(cap => [cap.slug, cap]));
    const risk: RiskRef = Object.fromEntries(Object.entries(ir.risk ?? {}).filter(([, value]) => value !== undefined));
    for (const [key, slug, param] of [
        ['takeProfit', 'take_profit', 'amount'],
        ['stopLoss', 'stop_loss', 'amount'],
        ['maxRuns', 'max_runs', 'count'],
    ] as const) {
        if (risk[key] !== undefined) capabilities.set(slug, { slug, params: { [param]: risk[key]! } });
        else if (capabilities.has(slug)) risk[key] = Number(capabilities.get(slug)!.params[param]);
    }
    return { ...ir, risk, capabilities: [...capabilities.values()] };
}
 
export function getCapabilityDef(slug: string): CapabilityDef | undefined {
    return CAPABILITY_CATALOG.find(c => c.slug === slug);
}

/**
 * Capabilities the XML translator can express with native utility blocks and
 * variables instead of a registered AI block. Everything the analyser sends
 * on a normal signal belongs here, so a routine build registers no new blocks.
 * A one-shot entry digit still needs its latch and stays a registered block.
 */
export function isNativeCapability(cap: CapabilityRef): boolean {
    if (cap.slug === 'entry_digit') return cap.params.scan !== 'once';
    return cap.slug === 'take_profit' || cap.slug === 'stop_loss' || cap.slug === 'max_runs' || cap.slug === 'reverse_martingale';
}
 
// Detect requested capabilities in natural language and extract their concrete
// parameters. Used by the parser for both build and modify intents.
export function extractCapabilities(text: string, ctx: { stake?: number } = {}): CapabilityRef[] {
    // Scope parameters to their capability so contract predictions cannot become entry conditions.
    const located: { def: CapabilityDef; index: number }[] = [];
    for (const def of CAPABILITY_CATALOG) {
        let earliest = -1;
        for (const re of def.patterns) {
            const m = new RegExp(re.source, 'i').exec(text);
            if (m && (earliest === -1 || m.index < earliest)) earliest = m.index;
        }
        if (earliest !== -1) located.push({ def, index: earliest });
    }
    located.sort((a, b) => a.index - b.index);
 
    const found: CapabilityRef[] = [];
    for (let i = 0; i < located.length; i++) {
        const { def, index } = located[i];
        const end = i + 1 < located.length ? located[i + 1].index : text.length;
        found.push({ slug: def.slug, params: def.extractParams(text.slice(index, end), ctx) });
    }
    return found;
}