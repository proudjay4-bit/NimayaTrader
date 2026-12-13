import { refreshBlockRegistry } from '../knowledge/registries';
import { CONTRACT_DROPDOWN_OPTIONS } from './contract-options';
import { getAiHandler } from './handlers';
 
export interface AiParamSource {
    field?: string;
    input?: string;
    literal?: unknown;
    numeric?: boolean;
}
 
export interface AiBlockSpec {
    type: string;
    displayName: string;
    description: string;
    purpose: string;
    usage: string;
    example: string;
    message0: string;
    args0: any[];
    message1?: string;
    args1?: any[];
    output: string | null;
    statement?: boolean;
    handler: string;
    paramMap: Record<string, AiParamSource>;
    defaults?: Record<string, string | number>;
    builtIn?: boolean;
}
 
const STORAGE_KEY = 'ai_architect_custom_blocks_v1';
const AI_COLOUR = '#7C4DFF';
 
const builtInSpecs: AiBlockSpec[] = [];
const persistedSpecs: AiBlockSpec[] = [];
 
function readPersisted(): AiBlockSpec[] {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}
 
function writePersisted() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(persistedSpecs.filter(s => !s.builtIn)));
    } catch {
        // storage unavailable; blocks remain for this session only
    }
}
 
function isBuiltInType(type: string): boolean {
    return BUILT_IN_SPECS.some(s => s.type === type) || builtInSpecs.some(s => s.type === type);
}
 
export function getAiBlockSpecs(): AiBlockSpec[] {
    // A persisted copy of a built-in type would duplicate the toolbox entry.
    return [...builtInSpecs, ...persistedSpecs.filter(s => !isBuiltInType(s.type))];
}
 
export function getAiBlockSpec(type: string): AiBlockSpec | undefined {
    return getAiBlockSpecs().find(s => s.type === type);
}
 
function serialize(value: unknown): string {
    // The sandbox parses ES5, where literal line separators are not valid in strings.
    return (JSON.stringify(value) ?? 'undefined').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
 
function buildParamsExpression(spec: AiBlockSpec, block: any): string {
    const parts: string[] = [];
    for (const [key, src] of Object.entries(spec.paramMap)) {
        if (key === 'blockId') continue;
        let expr: string;
        if (src.literal !== undefined) expr = serialize(src.literal);
        else if (src.field) {
            const raw = block.getFieldValue(src.field);
            const numeric = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '');
            expr = serialize(src.numeric ? (numeric ? Number(raw) : NaN) : raw);
        } else if (src.input) {
            const gen = (window as any).Blockly.JavaScript.javascriptGenerator;
            // An empty input must stay undefined: a wired digit may legitimately
            // be 0, which a "0" fallback would confuse with "not wired".
            const code = gen.valueToCode(block, src.input, gen.ORDER_ATOMIC);
            expr = code && code.trim() ? code : 'undefined';
        } else expr = 'undefined';
        parts.push(`${serialize(key)}: ${expr}`);
    }
    parts.push(`"blockId": ${serialize(block.id)}`);
    return `{ ${parts.join(', ')} }`;
}
 
export function registerAiBlock(spec: AiBlockSpec, opts: { persist?: boolean; refresh?: boolean } = {}): boolean {
    const Blockly = (window as any).Blockly;
    if (!Blockly?.Blocks) return false;
    if (Blockly.Blocks[spec.type]) return false; // prevent duplicate registration
    if (!getAiHandler(spec.handler)) return false; // never register a block without working logic
 
    Blockly.Blocks[spec.type] = {
        init() {
            this.jsonInit(this.definition());
            // JSON cannot default a dropdown, so apply declared defaults last.
            for (const [name, value] of Object.entries(spec.defaults ?? {})) {
                try {
                    this.setFieldValue(value, name);
                } catch {
                    // field not on this block
                }
            }
        },
        definition() {
            const def: any = {
                message0: spec.message0,
                args0: spec.args0,
                ...(spec.message1 && spec.args1 ? { message1: spec.message1, args1: spec.args1 } : {}),
                colour: AI_COLOUR,
                colourSecondary: AI_COLOUR,
                colourTertiary: AI_COLOUR,
                tooltip: spec.description,
                category: 'AI Blocks',
            };
            if (spec.output !== null) def.output = spec.output;
            if (spec.statement) {
                def.previousStatement = null;
                def.nextStatement = null;
            }
            return def;
        },
        meta() {
            return { display_name: spec.displayName, description: spec.description };
        },
    };
 
    Blockly.JavaScript.javascriptGenerator.forBlock[spec.type] = (block: any) => {
        const params = buildParamsExpression(spec, block);
        const call = `Bot.aiBlock(${serialize(spec.type)}, ${params})`;
        if (spec.output !== null) {
            return [call, Blockly.JavaScript.javascriptGenerator.ORDER_ATOMIC];
        }
        return `${call};\n`;
    };
 
    if (opts.persist && !spec.builtIn) {
        if (!persistedSpecs.some(s => s.type === spec.type)) persistedSpecs.push(spec);
        writePersisted();
    }
    // Registry scans instantiate every block, so batch it: bulk registration
    // refreshes once through its caller instead of once per block.
    if (opts.refresh !== false) refreshBlockRegistry();
    return true;
}
 
export function registerBuiltInAiBlocks() {
    for (const spec of BUILT_IN_SPECS) {
        if (!builtInSpecs.some(s => s.type === spec.type)) builtInSpecs.push(spec);
        registerAiBlock(spec, { refresh: false });
    }
    refreshBlockRegistry();
}
 
export function registerPersistedAiBlocks() {
    for (const spec of readPersisted()) {
        if (isBuiltInType(spec.type)) continue; // built-in registration already defines this block
        if (!persistedSpecs.some(s => s.type === spec.type)) persistedSpecs.push(spec);
        registerAiBlock(spec, { refresh: false });
    }
    refreshBlockRegistry();
}
 
// The agent calls this when a requested capability has no existing block. It
// composes a NEW registered block from an implemented native handler.
export function createBlockFromCapability(input: {
    slug: string;
    displayName: string;
    description: string;
    handler: string;
    pick?: string;
    ticks?: number;
    output?: string | null;
}): AiBlockSpec | null {
    if (!getAiHandler(input.handler)) return null;
    const type = `ai_${input.slug}`.replace(/[^a-z0-9_]/gi, '_').toLowerCase();
    if (getAiBlockSpec(type) || (window as any).Blockly?.Blocks?.[type]) return getAiBlockSpec(type) ?? null;
    const ticks = input.ticks ?? 1000;
    const spec: AiBlockSpec = {
        type,
        displayName: input.displayName,
        description: input.description,
        purpose: input.description,
        usage: `Connect this block's output into a condition or variable. Tick count is configurable (1-5000).`,
        example: `${input.displayName} with ${ticks} ticks`,
        message0: `${input.displayName} (last %1 ticks)`,
        args0: [{ type: 'field_number', name: 'TICKS', value: ticks, min: 1, max: 5000, precision: 1 }],
        output: input.output ?? 'Number',
        handler: input.handler,
        paramMap: { ticks: { field: 'TICKS', numeric: true }, pick: { literal: input.pick ?? 'percentages' } },
        defaults: { TICKS: ticks },
    };
    const ok = registerAiBlock(spec, { persist: true });
    return ok ? spec : null;
}
 
function toolboxElement(tag: string): Element {
    const blockly = (window as any).Blockly;
    if (typeof blockly?.utils?.xml?.createElement === 'function') {
        return blockly.utils.xml.createElement(tag);
    }
    return document.createElement(tag);
}

export function getAiBlocksToolboxXml(_workspace?: any): Element[] {
    const els: Element[] = [];
    for (const spec of getAiBlockSpecs()) {
        const block = toolboxElement('block');
        block.setAttribute('type', spec.type);
        for (const arg of spec.args0) {
            if (String(arg.type).startsWith('field_') && arg.name) {
                const field = toolboxElement('field');
                field.setAttribute('name', arg.name);
                field.textContent = String(spec.defaults?.[arg.name] ?? arg.value ?? '');
                block.appendChild(field);
            }
        }
        els.push(block);
    }
    return els;
}
 
export const BUILT_IN_SPECS: AiBlockSpec[] = [
    {
        type: 'ai_digit_frequency',
        displayName: 'Analyze Digit Frequency',
        description:
            'Retrieves the last N historical ticks, extracts each final digit using the platform quotation precision, and returns the percentage occurrence of digits 0-9 as a list.',
        purpose: 'Expose digit-frequency percentages for trading decisions.',
        usage: 'Output is a 10-element list of percentages (index = digit). Combine with list blocks to inspect individual digits.',
        example: 'Analyze Digit Frequency (last 1000 ticks) -> [10.1, 9.8, ...]',
        message0: 'Analyze digit frequency %% (last %1 ticks)',
        args0: [{ type: 'field_number', name: 'TICKS', value: 1000, min: 1, max: 5000, precision: 1 }],
        output: 'Array',
        handler: 'digit_frequency',
        paramMap: { ticks: { field: 'TICKS', numeric: true }, pick: { literal: 'percentages' } },
        defaults: { TICKS: 1000 },
        builtIn: true,
    },
    {
        type: 'ai_most_frequent_digit',
        displayName: 'Most Frequent Digit',
        description: 'Returns the digit (0-9) that occurred most often in the last N ticks.',
        purpose: 'Identify the hottest digit for digit contracts.',
        usage: 'Connect the numeric output into a prediction or comparison block.',
        example: 'Most Frequent Digit (last 1000 ticks) -> 7',
        message0: 'Most frequent digit (last %1 ticks)',
        args0: [{ type: 'field_number', name: 'TICKS', value: 1000, min: 1, max: 5000, precision: 1 }],
        output: 'Number',
        handler: 'digit_frequency',
        paramMap: { ticks: { field: 'TICKS', numeric: true }, pick: { literal: 'most_frequent' } },
        defaults: { TICKS: 1000 },
        builtIn: true,
    },
    {
        type: 'ai_least_frequent_digit',
        displayName: 'Least Frequent Digit',
        description: 'Returns the digit (0-9) that occurred least often in the last N ticks.',
        purpose: 'Identify the coldest digit for digit contracts.',
        usage: 'Connect the numeric output into a prediction or comparison block.',
        example: 'Least Frequent Digit (last 1000 ticks) -> 3',
        message0: 'Least frequent digit (last %1 ticks)',
        args0: [{ type: 'field_number', name: 'TICKS', value: 1000, min: 1, max: 5000, precision: 1 }],
        output: 'Number',
        handler: 'digit_frequency',
        paramMap: { ticks: { field: 'TICKS', numeric: true }, pick: { literal: 'least_frequent' } },
        defaults: { TICKS: 1000 },
        builtIn: true,
    },
    {
        type: 'ai_digit_percentage',
        displayName: 'Digit Percentage',
        description: 'Returns the percentage occurrence of a specific digit (0-9) over the last N ticks.',
        purpose: 'Measure how often one digit appears.',
        usage: 'Set DIGIT to the digit of interest; connect the percentage output into a comparison.',
        example: 'Digit Percentage 7 (last 1000 ticks) -> 10.4',
        message0: 'Percentage of digit %1 (last %2 ticks)',
        args0: [
            { type: 'field_number', name: 'DIGIT', value: 0, min: 0, max: 9, precision: 1 },
            { type: 'field_number', name: 'TICKS', value: 1000, min: 1, max: 5000, precision: 1 },
        ],
        output: 'Number',
        handler: 'digit_frequency',
        paramMap: { ticks: { field: 'TICKS', numeric: true }, digit: { field: 'DIGIT', numeric: true }, pick: { literal: 'percentage' } },
        defaults: { DIGIT: 0, TICKS: 1000 },
        builtIn: true,
    },
    {
        type: 'ai_entry_scanner',
        displayName: 'Entry Point Scanner',
        description:
            'Signals entry after N consecutive ticks move in the chosen direction. Scan each trade rechecks before every purchase; just once locks the entry in after the first match.',
        purpose: 'Time entries with consecutive tick momentum.',
        usage:
            'Connect the Boolean output into an entry condition. With "each trade" the condition is rechecked before every purchase; with "just once" it is checked until the first match, then stays true.',
        example: 'Entry point scanner: rise, 3 consecutive ticks, scan each trade',
        message0: 'Entry point scanner: %1 consecutive %2 ticks — scan %3',
        args0: [
            { type: 'field_dropdown', name: 'DIRECTION', options: [['rise', 'rise'], ['fall', 'fall']] },
            { type: 'field_number', name: 'TICKS', value: 3, min: 2, max: 100, precision: 1 },
            {
                type: 'field_dropdown',
                name: 'SCAN',
                options: [['each trade', 'each_trade'], ['just once', 'once']],
            },
        ],
        output: 'Boolean',
        handler: 'entry_scanner',
        paramMap: {
            direction: { field: 'DIRECTION' },
            ticks: { field: 'TICKS', numeric: true },
            scan: { field: 'SCAN' },
        },
        defaults: { DIRECTION: 'rise', TICKS: 3, SCAN: 'each_trade' },
        builtIn: true,
    },
    {
        type: 'ai_entry_digit',
        displayName: 'Entry Point Digit',
        description:
            'Signals entry based on the current final digit (even/odd/over/under/equals). Scan each trade rechecks before every purchase; just once locks the entry in after the first match.',
        purpose: 'Gate entries on the last digit of the current tick.',
        usage:
            'Connect the Boolean output into an entry condition. With "each trade" the digit is rechecked before every purchase; with "just once" it is checked until the first match, then stays true.',
        example: 'Entry point digit: last digit is even — scan each trade',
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
            { type: 'field_number', name: 'VALUE', value: 0, min: 0, max: 9, precision: 1 },
            {
                type: 'field_dropdown',
                name: 'SCAN',
                options: [['each trade', 'each_trade'], ['just once', 'once']],
            },
        ],
        output: 'Boolean',
        handler: 'entry_digit',
        message1: 'Digit from %1',
        args1: [{ type: 'input_value', name: 'VALUE_VAR', check: 'Number' }],
        paramMap: {
            condition: { field: 'CONDITION' },
            value: { field: 'VALUE', numeric: true },
            value_var: { input: 'VALUE_VAR' },
            scan: { field: 'SCAN' },
        },
        defaults: { CONDITION: 'even', VALUE: 0, SCAN: 'each_trade' },
        builtIn: true,
    },
    {
        type: 'ai_entry_digit_rescan',
        displayName: 'Entry Digit Re-scan',
        description:
            'Locks the digit entry in after the first match, then re-scans after a set number of consecutive wins or consecutive losses. Set a threshold to 0 to disable that trigger.',
        purpose: 'Keep a digit entry open, then refresh it after a win or loss streak.',
        usage:
            'Connect the Boolean output into an entry condition. Once the digit matches, the entry stays open; after the configured win streak (e.g. 3) or loss streak (e.g. 2) the digit is scanned again.',
        example: 'Re-scan entry digit even after 3 consecutive wins or 2 losses',
        message0: 'Re-scan entry digit %1 %2 after %3 wins or %4 losses',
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
            { type: 'field_number', name: 'VALUE', value: 0, min: 0, max: 9, precision: 1 },
            { type: 'field_number', name: 'WINS', value: 3, min: 0, max: 100, precision: 1 },
            { type: 'field_number', name: 'LOSSES', value: 2, min: 0, max: 100, precision: 1 },
        ],
        output: 'Boolean',
        handler: 'entry_digit_rescan',
        paramMap: {
            condition: { field: 'CONDITION' },
            value: { field: 'VALUE', numeric: true },
            wins: { field: 'WINS', numeric: true },
            losses: { field: 'LOSSES', numeric: true },
        },
        defaults: { CONDITION: 'even', VALUE: 0, WINS: 3, LOSSES: 2 },
        builtIn: true,
    },
    {
        // Promoted from a dynamically created capability to a built-in: saved
        // bots and fresh page loads must always resolve this block and its
        // entry_digit_pattern handler without relying on persisted localStorage.
        type: 'ai_entry_digit_pattern',
        displayName: 'Entry Point Digit Pattern',
        description:
            'Signals entry when the last few ticks contain a digit pattern, such as 2 digits under 7 and 1 at or above 7. Scan each trade rechecks before every purchase; just once locks the entry in after the first match.',
        purpose: 'Gate entries on a window of recent final digits.',
        usage:
            'Connect the Boolean output into an entry condition. UNDER counts digits below THRESHOLD, ABOVE counts digits at-or-above (or strictly above) it across the TICKS window.',
        example: 'Enter when last 3 digits have 2 under 7 and 1 at or above 7 — scan each trade',
        message0: 'Enter when last %1 digits: %2 under %3 and %4 %5 — scan %6',
        args0: [
            { type: 'field_number', name: 'TICKS', value: 3, min: 2, max: 100, precision: 1 },
            { type: 'field_number', name: 'UNDER', value: 2, min: 0, max: 100, precision: 1 },
            { type: 'field_number', name: 'THRESHOLD', value: 7, min: 0, max: 9, precision: 1 },
            { type: 'field_number', name: 'ABOVE', value: 1, min: 0, max: 100, precision: 1 },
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
        handler: 'entry_digit_pattern',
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
        defaults: { TICKS: 3, UNDER: 2, THRESHOLD: 7, ABOVE: 1, MODE: 'at_least', SCAN: 'each_trade' },
        builtIn: true,
    },
    {
        // MODE 4 gate: waits for the Over 2 strategy trigger while re-deriving
        // the 1000-tick statistics on every tick, so a purchase can never fire
        // on stale conditions.
        type: 'ai_entry_over2',
        displayName: 'Over 2 Entry Gate',
        description:
            'Signals entry only when the Over 2 strategy is active and its trigger fires: mode one waits until the moving window touches two distinct digits among 0, 1, 2; mode two waits for 3+ consecutive upper ticks (0-4), a lower tick (5-9), then the first return to 0-4; mode three waits for two touches among 0, 1, 2 then the first 5-9 digit for the first run, and the next 0 or 1 for the second run when 2 runs are configured. Statistics are revalidated before every trade.',
        purpose: 'Gate Over 2 purchases on the strategy trigger and live 1000-tick statistics.',
        usage:
            'Connect the Boolean output into an entry condition. The handler recomputes the last 1000 digits each tick: at least two of 0, 1, 2 must sit below 10%, the most digit must beat 2 (and be even for mode two), and the second most must beat 2. Mode three additionally requires the most and second most digits to be 4-9 and never repeats the follow-up run for the same first-run signal.',
        example: 'Over 2 entry gate: mode three, 2 runs — scan each trade',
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
        handler: 'entry_over2',
        paramMap: { mode: { field: 'MODE' }, runs: { field: 'RUNS', numeric: true } },
        defaults: { MODE: 'one', RUNS: '2' },
        builtIn: true,
    },
    {
        type: 'ai_dual_purchase',
        displayName: 'Buy Two Contracts Together',
        description:
            'Buys two contracts in the same trade cycle. Digits cover Over/Under/Matches/Differs/Ends in/Ends out; Higher, Lower, Touch and No touch take a barrier (absolute price or +offset); Stays in and Goes out take low and high barriers. The cycle stake is split between the legs.',
        purpose: 'Hedge or cover two outcomes within one trade cycle.',
        usage:
            'Place inside Purchase conditions instead of the native Purchase block. Set both legs and the first leg\'s share of the stake. Barriers accept an absolute price (1234.56) or an offset such as +0.5.',
        example: 'Buy Over 1 and Under 8 together, first leg 50% of stake',
        message0: 'Buy two contracts together: %1 %2 and %3 %4 — first leg %5%% of stake · barriers %6 / %7 and %8 / %9',
        args0: [
            { type: 'field_dropdown', name: 'CONTRACT_A', options: CONTRACT_DROPDOWN_OPTIONS },
            { type: 'field_input', name: 'DIGIT_A', text: '1' },
            { type: 'field_dropdown', name: 'CONTRACT_B', options: CONTRACT_DROPDOWN_OPTIONS },
            { type: 'field_input', name: 'DIGIT_B', text: '8' },
            { type: 'field_number', name: 'SPLIT', value: 50, min: 10, max: 90, precision: 1 },
            { type: 'field_input', name: 'BARRIER_A', text: '' },
            { type: 'field_input', name: 'BARRIER2_A', text: '' },
            { type: 'field_input', name: 'BARRIER_B', text: '' },
            { type: 'field_input', name: 'BARRIER2_B', text: '' },
        ],
        output: null,
        statement: true,
        handler: 'dual_purchase',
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
            CONTRACT_A: 'DIGITOVER',
            DIGIT_A: '1',
            CONTRACT_B: 'DIGITUNDER',
            DIGIT_B: '8',
            SPLIT: 50,
            BARRIER_A: '',
            BARRIER2_A: '',
            BARRIER_B: '',
            BARRIER2_B: '',
        },
        builtIn: true,
    },
    {
        type: 'ai_bulk_purchase',
        displayName: 'Bulk Buy Contracts',
        description:
            'Buys the same contract N times in one trade cycle, dividing the cycle stake evenly between all copies. Digits cover Over/Under/Matches/Differs/Ends in/Ends out; Higher, Lower, Touch and No touch take a barrier; Stays in and Goes out take low and high barriers.',
        purpose: 'Enter the same contract many times at once.',
        usage:
            'Place inside Purchase conditions instead of the native Purchase block. Set the number of copies (1-50) and the contract. Each copy receives an equal share of the Trade parameters stake. Leave the digit blank to trade the Trade parameters prediction.',
        example: 'Buy 10 Over 1 contracts at once',
        message0: 'Bulk buy %1 identical contracts: %2 %3 · barrier %4 / %5 · blank digit = Trade prediction',
        args0: [
            { type: 'field_number', name: 'COUNT', value: 10, min: 1, max: 50, precision: 1 },
            { type: 'field_dropdown', name: 'CONTRACT', options: CONTRACT_DROPDOWN_OPTIONS },
            { type: 'field_input', name: 'DIGIT', text: '' },
            { type: 'field_input', name: 'BARRIER', text: '' },
            { type: 'field_input', name: 'BARRIER2', text: '' },
        ],
        message1: 'Trades per cycle from %1',
        args1: [{ type: 'input_value', name: 'COUNT_VAR', check: 'Number' }],
        output: null,
        statement: true,
        handler: 'bulk_purchase',
        paramMap: {
            count: { field: 'COUNT', numeric: true },
            count_var: { input: 'COUNT_VAR' },
            contract: { field: 'CONTRACT' },
            digit: { field: 'DIGIT' },
            barrier: { field: 'BARRIER' },
            barrier2: { field: 'BARRIER2' },
        },
        defaults: { COUNT: 10, CONTRACT: 'DIGITOVER', DIGIT: '', BARRIER: '', BARRIER2: '' },
        builtIn: true,
    },
];