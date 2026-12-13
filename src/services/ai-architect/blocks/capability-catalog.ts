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
    extractParams: (text: string, ctx: { stake?: number; text?: string }) => Record<string, number | string>;
    buildSpec: (params: Record<string, number | string>) => AiBlockSpec;
}
 
function spec(
    def: Pick<CapabilityDef, 'slug' | 'displayName' | 'description' | 'handler'>,
    shape: {
        message0: string;
        args0: any[];
        message1?: string;
        args1?: any[];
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
        message1: shape.message1,
        args1: shape.args1,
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
                message1: 'Digit from %1',
                args1: [{ type: 'input_value', name: 'VALUE_VAR', check: 'Number' }],
                paramMap: {
                    condition: { field: 'CONDITION' },
                    value: { field: 'VALUE', numeric: true },
                    value_var: { input: 'VALUE_VAR' },
                    scan: { field: 'SCAN' },
                },
                defaults: { CONDITION: condition, VALUE: value, SCAN: scan },
            });
        },
    },
    {
        slug: 'entry_digit_pattern',
        displayName: 'Entry Point Digit Pattern',
        description:
            'Signals entry when the last few ticks contain a digit pattern, such as 2 digits under 7 and 1 at or above 7, rechecking before every trade or only until the first match.',
        handler: 'entry_digit_pattern',
        placement: 'entry_gate',
        patterns: [
            /\b(?:wait(?:s|ing)?|enters?)\s+(?:for|until)\b[^.!?\n]{0,80}?\b(?:digits?|ticks?)\b[^.!?\n]{0,60}?(?=\s*(?:\band\s+(?:then\s+)?(?:buy|take|purchase|place|run|execute|open|trade)\b|,\s*(?:stake|take|stop|duration|with|and)\b|[.;]|$))/i,
            /\b\d{1,2}\s*(?:of\s+the\s+)?(?:last\s+)?(?:digits?|ticks?)\b[^.!?\n]{0,80}?\b(?:under|below)\s*\d\b[^.!?\n]{0,40}?\b(?:above|over)\b(?:\s*\d)?/i,
        ],
        extractParams: (text, ctx) => {
            const under = num(
                text,
                [
                    /(\d{1,2})\s*(?:of\s+the\s+)?(?:last\s+)?(?:digits?|ticks?)\b[^\n]{0,20}?\b(?:under|below)\s*\d/i,
                    /(\d{1,2})[^\d,.;]{0,20}\b(?:under|below)\s*\d/i,
                ],
                2
            );
            // The above-count clause can sit past the next capability match, so
            // fall back to the whole request when the slice misses it.
            const aboveText = /(\d{1,2})\s*(?:digits?\s+)?(?:above|over|at\s+or\s+above)\b/i.test(text)
                ? text
                : ctx.text ?? text;
            const above = num(aboveText, [/(\d{1,2})\s*(?:digits?\s+)?(?:above|over|at\s+or\s+above)\b/i], 1);
            const threshold = num(text, [/(?:under|below)\s*(\d)\b/i], 7);
            const explicitTicks = num(text, [/(?:last|recent|past)\s+(\d{1,2})\s*(?:digits?|ticks?)/i], NaN);
            const windowSize = Number.isFinite(explicitTicks) ? explicitTicks : under + above;
            const ticks = Math.min(100, Math.max(2, Math.round(windowSize)));
            return {
                ticks,
                under: Math.min(ticks, Math.max(0, Math.round(under))),
                above: Math.min(ticks, Math.max(0, Math.round(above))),
                threshold: Math.min(9, Math.max(0, Math.round(threshold))),
                mode: /(?:above|over)\s*\d\b/i.test(aboveText) ? 'above' : 'at_least',
                scan: scanMode(text),
            };
        },
        buildSpec(params) {
            const ticks = Math.min(100, Math.max(2, Math.round(Number(params.ticks ?? 3))));
            const under = Math.min(ticks, Math.max(0, Math.round(Number(params.under ?? 2))));
            const above = Math.min(ticks, Math.max(0, Math.round(Number(params.above ?? 1))));
            const threshold = Math.min(9, Math.max(0, Math.round(Number(params.threshold ?? 7))));
            const mode = params.mode === 'above' ? 'above' : 'at_least';
            const scan = params.scan === 'once' ? 'once' : 'each_trade';
            return spec(this, {
                message0: 'Enter when last %1 digits: %2 under %3 and %4 %5 — scan %6',
                args0: [
                    { type: 'field_number', name: 'TICKS', value: ticks, min: 2, max: 100, precision: 1 },
                    { type: 'field_number', name: 'UNDER', value: under, min: 0, max: 100, precision: 1 },
                    { type: 'field_number', name: 'THRESHOLD', value: threshold, min: 0, max: 9, precision: 1 },
                    { type: 'field_number', name: 'ABOVE', value: above, min: 0, max: 100, precision: 1 },
                    {
                        type: 'field_dropdown',
                        name: 'MODE',
                        options: [
                            ['at or above', 'at_least'],
                            ['above', 'above'],
                        ],
                    },
                    {
                        type: 'field_dropdown',
                        name: 'SCAN',
                        options: [['each trade', 'each_trade'], ['just once', 'once']],
                    },
                ],
                output: 'Boolean',
                message1: 'Threshold from %1',
                args1: [{ type: 'input_value', name: 'THRESHOLD_VAR', check: 'Number' }],
                paramMap: {
                    ticks: { field: 'TICKS', numeric: true },
                    under: { field: 'UNDER', numeric: true },
                    threshold: { field: 'THRESHOLD', numeric: true },
                    threshold_var: { input: 'THRESHOLD_VAR' },
                    above: { field: 'ABOVE', numeric: true },
                    mode: { field: 'MODE' },
                    scan: { field: 'SCAN' },
                },
                defaults: { TICKS: ticks, UNDER: under, THRESHOLD: threshold, ABOVE: above, MODE: mode, SCAN: scan },
            });
        },
    },
    {
        slug: 'entry_over2',
        displayName: 'Entry Point Over 2 Gate',
        description:
            'Waits for the Over 2 strategy trigger (cold-digit touch for mode one, upper-lower-return sequence for mode two, two touches then the first 5–9 digit with an optional 0/1 follow-up for mode three) while revalidating the last 1000 ticks before every trade.',
        handler: 'entry_over2',
        placement: 'entry_gate',
        patterns: [
            /\bentry\s*gate\s*(?:for\s*)?over\s*2\s*(?:mode|strategy)\s*(?:one|two|three|1|2|3|first|second|third)\b/i,
            /\bover\s*2\s*(?:entry\s*)?(?:mode|strategy)\s*(?:one|two|three|1|2|3|first|second|third)\b/i,
        ],
        extractParams: text => {
            // Read the mode word only, so the "Over 2" barrier never reads as mode two.
            const mode = /\b(?:mode|strategy)\s+(?:three|3|third)\b/i.test(text)
                ? 'three'
                : /\b(?:mode|strategy)\s+(?:two|2|second)\b/i.test(text)
                  ? 'two'
                  : 'one';
            return {
                mode,
                runs: mode === 'three' ? (/\bruns?\s+1\b/i.test(text) ? 1 : 2) : 2,
            };
        },
        buildSpec(params) {
            const mode = params.mode === 'three' ? 'three' : params.mode === 'two' ? 'two' : 'one';
            const runs = Number(params.runs) === 1 ? '1' : '2';
            return spec(this, {
                message0: 'Over 2 entry gate: %1, %2 — scan each trade',
                args0: [
                    {
                        type: 'field_dropdown',
                        name: 'MODE',
                        options: [
                            ['mode one', 'one'],
                            ['mode two', 'two'],
                            ['mode three', 'three'],
                        ],
                    },
                    {
                        type: 'field_dropdown',
                        name: 'RUNS',
                        options: [
                            ['1 run', '1'],
                            ['2 runs', '2'],
                        ],
                    },
                ],
                output: 'Boolean',
                paramMap: { mode: { field: 'MODE' }, runs: { field: 'RUNS', numeric: true } },
                defaults: { MODE: mode, RUNS: runs },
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
            /\b\d{1,2}\s+(?:identical|the\s+same)\b[^.!?\n]{0,20}\b(?:contracts?|trades?|copies)\b/i,
            /\b(?:multiple|several|many)\s+(?:identical|the\s+same)\b[^.!?\n]{0,25}\b(?:contracts?|trades?|copies)\b/i,
            /\bconfigurable\s+(?:bulk\s+|trade\s+)?(?:count|number)\b/i,
            /\b(?:execute|place|run)\s+identical\s+(?:contracts?|trades?|copies)\b/i,
            /\b(?:buy|purchase|place)\s+\d{1,2}\s*(?:x|copies|contracts?|trades?)\b/i,
            /\b\d{1,2}\s*(?:x|copies)\b/i,
        ],
        extractParams: text => {
            const explicit = num(
                text,
                [
                    /\bbulk(?:\s+trades?)?\s*(?:of|:|=|size)?\s*(\d{1,2})/i,
                    /(?:buy|purchase|place|run|execute)\s+(\d{1,2})\s*(?:x|times|copies|contracts?|trades?)\b/i,
                    /(\d{1,2})\s+(?:identical|the\s+same)\b/i,
                    /(\d{1,2})\s*x\b/i,
                ],
                NaN
            );
            const count = Number.isFinite(explicit) ? explicit : /\b(?:multiple|several|many)\b/i.test(text) ? 4 : 1;
            return { count: Math.min(50, Math.max(1, Math.round(count))) };
        },
        buildSpec(params) {
            const count = Math.min(50, Math.max(1, Math.round(Number(params.count ?? 1))));
            const contract = getContractOption(params.contract) ? String(params.contract) : 'DIGITOVER';
            // Blank by default: the bulk leg inherits the Trade parameters
            // prediction, which is the single place the digit is entered.
            const digit = String(params.digit ?? '');
            const barrier = String(params.barrier ?? '');
            const barrier2 = String(params.barrier2 ?? '');
            return spec(this, {
                message0: 'Bulk buy %1 identical contracts: %2 %3 · barrier %4 / %5 · blank digit = Trade prediction',
                args0: [
                    { type: 'field_number', name: 'COUNT', value: count, min: 1, max: 50, precision: 1 },
                    { type: 'field_dropdown', name: 'CONTRACT', options: CONTRACT_DROPDOWN_OPTIONS },
                    { type: 'field_input', name: 'DIGIT', text: digit },
                    { type: 'field_input', name: 'BARRIER', text: barrier },
                    { type: 'field_input', name: 'BARRIER2', text: barrier2 },
                ],
                message1: 'Trades per cycle from %1',
                args1: [{ type: 'input_value', name: 'COUNT_VAR', check: 'Number' }],
                output: null,
                statement: true,
                paramMap: {
                    count: { field: 'COUNT', numeric: true },
                    count_var: { input: 'COUNT_VAR' },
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
    // A hedged strategy buys both twin legs in one cycle; the dual purchase block
    // owns that purchase, with each leg's own digit and barriers.
    if (ir.hedge && ir.contract) {
        const leg = (contract: typeof ir.contract, side: 'a' | 'b') => ({
            [`contract_${side}`]: contract!.contractType,
            [`digit_${side}`]: contract!.prediction,
            [`barrier_${side}`]: contract!.barrier,
            [`barrier2_${side}`]: contract!.secondBarrier,
        });
        capabilities.set('dual_purchase', {
            slug: 'dual_purchase',
            params: { ...leg(ir.contract, 'a'), ...leg(ir.hedge.counterpart, 'b'), split: 50 },
        });
    }
    return { ...ir, risk, capabilities: [...capabilities.values()] };
}
 
export function getCapabilityDef(slug: string): CapabilityDef | undefined {
    return CAPABILITY_CATALOG.find(c => c.slug === slug);
}

// Every generated bot carries the classic safety scaffold: stake (required),
// classic martingale, take profit and stop loss. Values are editable at runtime
// through the seeded variables; explicit user requests win over these defaults.
export const DEFAULT_RISK_SCAFFOLD = { takeProfit: 10, stopLoss: 10, martingaleFactor: 2 };

const NO_MARTINGALE_TRADE_TYPES = new Set(['multiplier', 'accumulator']);

export function withDefaultRiskScaffold(ir: StrategyIR): StrategyIR {
    const risk: RiskRef = { ...ir.risk };
    if (risk.takeProfit === undefined) risk.takeProfit = DEFAULT_RISK_SCAFFOLD.takeProfit;
    if (risk.stopLoss === undefined) risk.stopLoss = DEFAULT_RISK_SCAFFOLD.stopLoss;
    const martingale =
        ir.martingale ??
        (NO_MARTINGALE_TRADE_TYPES.has(ir.contract?.tradeType ?? '')
            ? undefined
            : { factor: DEFAULT_RISK_SCAFFOLD.martingaleFactor });
    return normalizeStrategyCapabilities({ ...ir, risk, martingale });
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
        found.push({ slug: def.slug, params: def.extractParams(text.slice(index, end), { ...ctx, text }) });
    }
    return found;
}

// Blank out entry-gate phrases before the parser reads trade parameters, so
// gate wording such as "2 digits under 7 and 1 above" cannot become the traded
// contract, prediction or a hedge leg.
export function maskEntryGateText(text: string): string {
    let masked = text;
    for (const def of CAPABILITY_CATALOG) {
        if (def.placement !== 'entry_gate') continue;
        for (const re of def.patterns) {
            masked = masked.replace(new RegExp(re.source, 'gi'), ' ');
        }
    }
    return masked;
}