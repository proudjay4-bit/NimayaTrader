import type { MarketRef } from '../types';
import { marketFromSymbol } from '../nlu/lexicon';

export interface BlockKnowledge {
    type: string;
    displayName: string;
    description: string;
    category: string;
    message: string;
    output: string | null;
    hasPrevious: boolean;
    hasNext: boolean;
    fields: { name: string; type: string; options?: string[] }[];
    inputs: { name: string; type: string; check: unknown }[];
    restrictedParents: string[] | null;
    requiredChildren: string[] | null;
    generatorSource: string;
    isAi: boolean;
    /** The block supports mutation (dynamic inputs such as controls_if else-if). */
    mutable?: boolean;
}

type BlocklyLike = {
    Blocks: Record<string, any>;
    JavaScript?: { javascriptGenerator?: { forBlock?: Record<string, any> } };
    Categories?: Record<string, string>;
    Workspace?: any;
    inputs?: { inputTypes?: Record<string, number> };
};

function getBlockly(): BlocklyLike | undefined {
    return (window as any).Blockly as BlocklyLike | undefined;
}

const listeners = new Set<() => void>();

export function onRegistryChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

function notify() {
    listeners.forEach(fn => fn());
}

function safeMeta(def: any): any {
    try {
        return typeof def.meta === 'function' ? def.meta() ?? {} : {};
    } catch {
        return {};
    }
}

function safeDefinition(def: any): any {
    try {
        return typeof def.definition === 'function' ? def.definition() ?? {} : {};
    } catch {
        return {};
    }
}

function definitionArgs(definition: any): any[] {
    const args: any[] = [];
    for (let index = 0; definition[`args${index}`]; index++) args.push(...definition[`args${index}`]);
    return args;
}

interface InstancedShape {
    fields: BlockKnowledge['fields'];
    inputs: BlockKnowledge['inputs'];
    output: string | null;
    hasPrevious: boolean;
    hasNext: boolean;
    mutable: boolean;
}

// A real block reports every field, input and connection, including shapes the
// JSON definition hides behind mutations. Instantiating it in a throwaway
// headless workspace keeps the registry honest for the whole toolbox.
function inspectInstance(Blockly: BlocklyLike, type: string): InstancedShape | null {
    if (!Blockly.Workspace) return null;
    let workspace: any;
    try {
        workspace = new Blockly.Workspace();
        const block = workspace.newBlock(type);
        const fieldTypes = Blockly.inputs?.inputTypes ?? {};
        const statementType = fieldTypes.statement ?? 3;
        const fields: BlockKnowledge['fields'] = [];
        const inputs: BlockKnowledge['inputs'] = [];
        for (const input of block.inputList ?? []) {
            for (const field of input.fieldRow ?? []) {
                if (!field?.name) continue;
                let options: string[] | undefined;
                try {
                    const raw = typeof field.getOptions === 'function' ? field.getOptions() : null;
                    if (Array.isArray(raw)) options = raw.map((option: any) => String(option?.[1] ?? option?.[0]));
                } catch {
                    options = undefined;
                }
                fields.push({
                    name: field.name,
                    type: options ? 'dropdown' : field.variable ? 'variable' : 'field',
                    ...(options ? { options } : {}),
                });
            }
            if (input.connection) {
                const isStatement = input.type === statementType;
                const check = input.connection.getCheck?.() ?? null;
                inputs.push({
                    name: input.name,
                    type: isStatement ? 'statement' : 'value',
                    check: Array.isArray(check) ? check.join('|') : check,
                });
            }
        }
        const outputCheck = block.outputConnection?.getCheck?.() ?? null;
        const shape: InstancedShape = {
            fields,
            inputs,
            output: block.outputConnection ? (Array.isArray(outputCheck) ? outputCheck.join('|') : outputCheck) ?? 'Value' : null,
            hasPrevious: Boolean(block.previousConnection),
            hasNext: Boolean(block.nextConnection),
            mutable: typeof block.mutationToDom === 'function',
        };
        return shape;
    } catch {
        return null;
    } finally {
        try {
            workspace?.dispose();
        } catch {
            // disposal is best-effort
        }
    }
}

function definitionShape(definition: any): InstancedShape {
    const args = definitionArgs(definition);
    return {
        fields: args
            .filter((arg: any) => String(arg?.type).startsWith('field_') && arg?.name)
            .map((arg: any) => ({
                name: arg.name,
                type: String(arg.type).replace('field_', ''),
                ...(Array.isArray(arg.options)
                    ? { options: arg.options.map((option: any) => String(Array.isArray(option) ? option[1] ?? option[0] : option)) }
                    : {}),
            })),
        inputs: args
            .filter((arg: any) => arg?.type === 'input_statement' || arg?.type === 'input_value')
            .map((arg: any) => ({
                name: arg.name,
                type: arg.type === 'input_statement' ? 'statement' : 'value',
                check: arg.check ?? null,
            })),
        output: definition.output ?? null,
        hasPrevious: definition.previousStatement !== undefined,
        hasNext: definition.nextStatement !== undefined,
        mutable: Boolean(definition.mutator) || Boolean(definition.extensions?.some?.((name: string) => /mutat/i.test(String(name)))),
    };
}

export function scanBlocks(): BlockKnowledge[] {
    const Blockly = getBlockly();
    if (!Blockly?.Blocks) return [];
    const out: BlockKnowledge[] = [];
    for (const type of Object.keys(Blockly.Blocks)) {
        const def = Blockly.Blocks[type];
        if (!def) continue;
        const meta = safeMeta(def);
        const definition = safeDefinition(def);
        const shape = inspectInstance(Blockly, type) ?? definitionShape(definition);
        const gen = Blockly.JavaScript?.javascriptGenerator?.forBlock?.[type];
        out.push({
            type,
            displayName: meta?.display_name ?? type,
            description: meta?.description ?? '',
            category: definition?.category ?? '',
            message: definition?.message0 ?? '',
            output: shape.output,
            hasPrevious: shape.hasPrevious,
            hasNext: shape.hasNext,
            fields: shape.fields,
            inputs: shape.inputs,
            restrictedParents: def.restricted_parents ?? null,
            requiredChildren: def.required_child_blocks ?? null,
            generatorSource: typeof gen === 'function' ? gen.toString() : '',
            isAi: type.startsWith('ai_'),
            mutable: shape.mutable,
        });
    }
    return out;
}

let cache: BlockKnowledge[] | null = null;

export function getBlockRegistry(): BlockKnowledge[] {
    if (!cache) cache = scanBlocks();
    return cache;
}

export function refreshBlockRegistry(): BlockKnowledge[] {
    cache = scanBlocks();
    notify();
    return cache;
}

export function getBlockKnowledge(type: string): BlockKnowledge | undefined {
    return getBlockRegistry().find(b => b.type === type);
}

export interface IndicatorKnowledge {
    name: string;
    displayName: string;
    blockType: string;
    apiCall: string;
    formula: string;
    params: string[];
    implemented: boolean;
}

export const INDICATOR_REGISTRY: IndicatorKnowledge[] = [
    { name: 'sma', displayName: 'Simple Moving Average', blockType: 'sma_statement', apiCall: 'Bot.sma', formula: 'mean of last N inputs', params: ['period'], implemented: true },
    { name: 'smaa', displayName: 'SMA Array', blockType: 'smaa_statement', apiCall: 'Bot.smaa', formula: 'SMA over a sliding window', params: ['period'], implemented: true },
    { name: 'ema', displayName: 'Exponential Moving Average', blockType: 'ema_statement', apiCall: 'Bot.ema', formula: 'EMA with smoothing 2/(N+1)', params: ['period'], implemented: true },
    { name: 'emaa', displayName: 'EMA Array', blockType: 'emaa_statement', apiCall: 'Bot.emaa', formula: 'EMA over a sliding window', params: ['period'], implemented: true },
    { name: 'rsi', displayName: 'Relative Strength Index', blockType: 'rsi_statement', apiCall: 'Bot.rsi', formula: '100 - 100/(1+RS), RS=avgGain/avgLoss', params: ['period'], implemented: true },
    { name: 'rsia', displayName: 'RSI Array', blockType: 'rsia_statement', apiCall: 'Bot.rsia', formula: 'RSI over a sliding window', params: ['period'], implemented: true },
    { name: 'bb', displayName: 'Bollinger Bands', blockType: 'bb_statement', apiCall: 'Bot.bb', formula: 'SMA +/- k*stddev', params: ['period', 'std_dev_multiplier_up', 'std_dev_multiplier_down'], implemented: true },
    { name: 'bba', displayName: 'Bollinger Bands Array', blockType: 'bba_statement', apiCall: 'Bot.bba', formula: 'BB over a sliding window', params: ['period', 'std_dev_multiplier_up', 'std_dev_multiplier_down'], implemented: true },
    { name: 'macd', displayName: 'MACD', blockType: 'macda_statement', apiCall: 'Bot.macda', formula: 'fastEMA - slowEMA, signal EMA', params: ['fast_ema_period', 'slow_ema_period', 'signal_ema_period'], implemented: true },
    { name: 'stochastic', displayName: 'Stochastic', blockType: '', apiCall: '', formula: '', params: [], implemented: false },
    { name: 'atr', displayName: 'Average True Range', blockType: '', apiCall: '', formula: '', params: [], implemented: false },
    { name: 'cci', displayName: 'Commodity Channel Index', blockType: '', apiCall: '', formula: '', params: [], implemented: false },
];

export function getIndicator(name: string): IndicatorKnowledge | undefined {
    return INDICATOR_REGISTRY.find(i => i.name === name);
}

export interface ContractKnowledge {
    /** Unique registry key; CONTRACT_OPTIONS codes share ids where unambiguous. */
    id: string;
    /** Purchase-list code the platform buys (DIGITEVEN, CALL, ...). */
    code: string;
    label: string;
    /** Human family used to group explanations. */
    family: string;
    /** Workspace trade-type category (digits, callput, inout, ...). */
    category: string;
    /** Workspace trade-type id (evenodd, callput, higherlower, ...). */
    tradeType: string;
    needs: 'nothing' | 'a digit' | 'a barrier' | 'two barriers' | 'a tick number';
    /** Exactly what the user must supply for this contract to be purchasable. */
    requirement: string;
    /** How the contract wins and loses. */
    mechanics: string;
    duration: string;
    /** Our XML builder can compose it as the bot's main trade definition. */
    buildAsTrade: boolean;
    /** Offered by the dual/bulk multi-contract blocks. */
    buildAsLeg: boolean;
    notes?: string;
}

// Every contract family the workspace can trade, with its mechanics and the
// inputs it needs. Even and Odd are contract types (DIGITEVEN/DIGITODD); an
// "entry digit equals 2" gate is a separate buy condition layered on top.
export const CONTRACT_REGISTRY: ContractKnowledge[] = [
    {
        id: 'DIGITEVEN', code: 'DIGITEVEN', label: 'Even', family: 'Digits · Even/Odd',
        category: 'digits', tradeType: 'evenodd',
        needs: 'nothing',
        requirement: 'Symbol, stake and a tick duration. No barrier digit is needed.',
        mechanics: 'Wins when the last digit of the exit tick is 0, 2, 4, 6 or 8 (5 of 10 digits). Loses on 1, 3, 5, 7 or 9. Payout is close to even money because the chance is 50% before the house edge.',
        duration: 'Tick durations only (1-10 ticks).',
        buildAsTrade: true, buildAsLeg: true,
        notes: 'Even is the contract type. "Buy only when the last digit equals 2" is an entry condition, not part of the Even contract.',
    },
    {
        id: 'DIGITODD', code: 'DIGITODD', label: 'Odd', family: 'Digits · Even/Odd',
        category: 'digits', tradeType: 'evenodd',
        needs: 'nothing',
        requirement: 'Symbol, stake and a tick duration. No barrier digit is needed.',
        mechanics: 'Wins when the last digit of the exit tick is 1, 3, 5, 7 or 9 (5 of 10 digits). Loses on 0, 2, 4, 6 or 8.',
        duration: 'Tick durations only (1-10 ticks).',
        buildAsTrade: true, buildAsLeg: true,
        notes: 'Odd is the contract type; any digit gate you add is a separate entry condition.',
    },
    {
        id: 'DIGITMATCH', code: 'DIGITMATCH', label: 'Matches', family: 'Digits · Matches/Differs',
        category: 'digits', tradeType: 'matchesdiffers',
        needs: 'a digit',
        requirement: 'A prediction digit 0-9 in addition to symbol, stake and duration.',
        mechanics: 'Wins when the last digit equals the chosen digit (1 of 10). Loses on any other digit.',
        duration: 'Tick durations only (1-10 ticks).',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'DIGITDIFF', code: 'DIGITDIFF', label: 'Differs', family: 'Digits · Matches/Differs',
        category: 'digits', tradeType: 'matchesdiffers',
        needs: 'a digit',
        requirement: 'A prediction digit 0-9 in addition to symbol, stake and duration.',
        mechanics: 'Wins when the last digit is anything except the chosen digit (9 of 10). Loses only on that digit.',
        duration: 'Tick durations only (1-10 ticks).',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'DIGITOVER', code: 'DIGITOVER', label: 'Over', family: 'Digits · Over/Under',
        category: 'digits', tradeType: 'overunder',
        needs: 'a digit',
        requirement: 'A barrier digit from 0 to 8 in addition to symbol, stake and duration. 9 is rejected because no digit is above it.',
        mechanics: 'Wins when the last digit is strictly greater than the barrier (e.g. Over 2 wins on 3-9). Loses on the barrier and below.',
        duration: 'Tick durations only (1-10 ticks).',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'DIGITUNDER', code: 'DIGITUNDER', label: 'Under', family: 'Digits · Over/Under',
        category: 'digits', tradeType: 'overunder',
        needs: 'a digit',
        requirement: 'A barrier digit from 1 to 9 in addition to symbol, stake and duration. 0 is rejected because no digit is below it.',
        mechanics: 'Wins when the last digit is strictly less than the barrier (e.g. Under 7 wins on 0-6). Loses on the barrier and above.',
        duration: 'Tick durations only (1-10 ticks).',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'CALL', code: 'CALL', label: 'Rise', family: 'Rise/Fall',
        category: 'callput', tradeType: 'callput',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No barrier.',
        mechanics: 'Wins when the exit spot is strictly higher than the entry spot. Loses when it is lower or unchanged.',
        duration: 'Tick or time durations.',
        buildAsTrade: true, buildAsLeg: false,
    },
    {
        id: 'PUT', code: 'PUT', label: 'Fall', family: 'Rise/Fall',
        category: 'callput', tradeType: 'callput',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No barrier.',
        mechanics: 'Wins when the exit spot is strictly lower than the entry spot. Loses when it is higher or unchanged.',
        duration: 'Tick or time durations.',
        buildAsTrade: true, buildAsLeg: false,
    },
    {
        id: 'HIGHER', code: 'CALL', label: 'Higher', family: 'Higher/Lower',
        category: 'callput', tradeType: 'higherlower',
        needs: 'a barrier',
        requirement: 'A barrier quoted as an absolute price or an offset from spot (e.g. +0.5), plus symbol, stake and duration.',
        mechanics: 'Wins when the exit spot is above the barrier at expiry. Loses when it is at or below the barrier.',
        duration: 'Tick durations of 2 or more, or time durations. Platform minimums apply.',
        buildAsTrade: true, buildAsLeg: true,
        notes: 'The barrier can be an absolute price (e.g. 1234.56) or an offset from spot (e.g. +0.5).',
    },
    {
        id: 'LOWER', code: 'PUT', label: 'Lower', family: 'Higher/Lower',
        category: 'callput', tradeType: 'higherlower',
        needs: 'a barrier',
        requirement: 'A barrier quoted as an absolute price or an offset from spot (e.g. -0.5), plus symbol, stake and duration.',
        mechanics: 'Wins when the exit spot is below the barrier at expiry. Loses when it is at or above the barrier.',
        duration: 'Tick durations of 2 or more, or time durations. Platform minimums apply.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'ONETOUCH', code: 'ONETOUCH', label: 'Touch', family: 'Touch/No Touch',
        category: 'touchnotouch', tradeType: 'touchnotouch',
        needs: 'a barrier',
        requirement: 'A barrier (absolute or offset), plus symbol, stake and duration. Duration limits are longer than tick contracts; the platform enforces minimums.',
        mechanics: 'Wins when the spot touches the barrier at any moment before expiry. Loses if it never reaches it.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'NOTOUCH', code: 'NOTOUCH', label: 'No Touch', family: 'Touch/No Touch',
        category: 'touchnotouch', tradeType: 'touchnotouch',
        needs: 'a barrier',
        requirement: 'A barrier (absolute or offset), plus symbol, stake and duration.',
        mechanics: 'Wins when the spot never touches the barrier before expiry. Loses the moment it touches it.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'EXPIRYRANGE', code: 'EXPIRYRANGE', label: 'Ends In', family: 'In/Out',
        category: 'inout', tradeType: 'endsinout',
        needs: 'two barriers',
        requirement: 'Low and high barriers, plus symbol, stake and duration.',
        mechanics: 'Wins when the exit spot is inside the two barriers at expiry. It may touch either barrier before expiry and still win.',
        duration: 'Tick or time durations; platform minimums apply.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'EXPIRYMISS', code: 'EXPIRYMISS', label: 'Ends Out', family: 'In/Out',
        category: 'inout', tradeType: 'endsinout',
        needs: 'two barriers',
        requirement: 'Low and high barriers, plus symbol, stake and duration.',
        mechanics: 'Wins when the exit spot is outside the two barriers at expiry, touching or crossing either one.',
        duration: 'Tick or time durations; platform minimums apply.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'RANGE', code: 'RANGE', label: 'Stays In', family: 'In/Out',
        category: 'inout', tradeType: 'staysinout',
        needs: 'two barriers',
        requirement: 'Low and high barriers, plus symbol, stake and duration.',
        mechanics: 'Wins only when the spot stays strictly between the barriers for the whole duration. Touching a barrier loses.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'UPORDOWN', code: 'UPORDOWN', label: 'Goes Out', family: 'In/Out',
        category: 'inout', tradeType: 'staysinout',
        needs: 'two barriers',
        requirement: 'Low and high barriers, plus symbol, stake and duration.',
        mechanics: 'Wins as soon as the spot touches or crosses either barrier before expiry. Loses only if it never leaves the range.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'ASIANU', code: 'ASIANU', label: 'Asian Up', family: 'Asians',
        category: 'asian', tradeType: 'asians',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No barrier.',
        mechanics: 'Wins when the exit spot is above the average of the tick prices over the contract duration.',
        duration: 'Tick durations (typically 5 or more ticks).',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'ASIAND', code: 'ASIAND', label: 'Asian Down', family: 'Asians',
        category: 'asian', tradeType: 'asians',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No barrier.',
        mechanics: 'Wins when the exit spot is below the average of the tick prices over the contract duration.',
        duration: 'Tick durations (typically 5 or more ticks).',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'TICKHIGH', code: 'TICKHIGH', label: 'High Tick', family: 'High/Low Ticks',
        category: 'highlowticks', tradeType: 'highlowticks',
        needs: 'a tick number',
        requirement: 'A target tick number 0-9 (which tick after entry to compare), plus symbol, stake and duration.',
        mechanics: 'Wins when the chosen tick is the highest tick among the compared ticks in the duration.',
        duration: 'Tick durations of at least the chosen tick number plus one.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'TICKLOW', code: 'TICKLOW', label: 'Low Tick', family: 'High/Low Ticks',
        category: 'highlowticks', tradeType: 'highlowticks',
        needs: 'a tick number',
        requirement: 'A target tick number 0-9 (which tick after entry to compare), plus symbol, stake and duration.',
        mechanics: 'Wins when the chosen tick is the lowest tick among the compared ticks in the duration.',
        duration: 'Tick durations of at least the chosen tick number plus one.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'CALLE', code: 'CALLE', label: 'Rise Equals', family: 'Rise/Fall Equals',
        category: 'callputequal', tradeType: 'callputequal',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No barrier.',
        mechanics: 'Wins when the exit spot is higher than or equal to the entry spot. Loses only when the exit spot is strictly lower.',
        duration: 'Tick or time durations.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'PUTE', code: 'PUTE', label: 'Fall Equals', family: 'Rise/Fall Equals',
        category: 'callputequal', tradeType: 'callputequal',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No barrier.',
        mechanics: 'Wins when the exit spot is lower than or equal to the entry spot. Loses only when the exit spot is strictly higher.',
        duration: 'Tick or time durations.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'RESETCALL', code: 'RESETCALL', label: 'Reset Call', family: 'Reset',
        category: 'reset', tradeType: 'reset',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No user barrier; the platform adds the reset barrier.',
        mechanics: 'A Call whose barrier resets when the spot touches it; you win if the exit spot is above the entry spot after any resets.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'RESETPUT', code: 'RESETPUT', label: 'Reset Put', family: 'Reset',
        category: 'reset', tradeType: 'reset',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No user barrier; the platform adds the reset barrier.',
        mechanics: 'A Put whose barrier resets when the spot touches it; you win if the exit spot is below the entry spot after any resets.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'RUNHIGH', code: 'RUNHIGH', label: 'Only Ups', family: 'Runs',
        category: 'runs', tradeType: 'runs',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No barrier.',
        mechanics: 'Wins when every tick in the run moves up, with no down move in between. A single down tick breaks the run and loses.',
        duration: 'Tick durations; longer runs are harder to complete.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'RUNLOW', code: 'RUNLOW', label: 'Only Downs', family: 'Runs',
        category: 'runs', tradeType: 'runs',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No barrier.',
        mechanics: 'Wins when every tick in the run moves down, with no up move in between. A single up tick breaks the run and loses.',
        duration: 'Tick durations; longer runs are harder to complete.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'CALLSPREAD', code: 'CALLSPREAD', label: 'Call Spread', family: 'Spreads',
        category: 'callputspread', tradeType: 'callputspread',
        needs: 'a barrier',
        requirement: 'A barrier as an absolute price or an offset from spot, plus symbol, stake and duration.',
        mechanics: 'A bullish spread: wins when the exit spot is above the barrier by expiry. The payout is capped by the spread, so it trades a smaller win for higher odds.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'PUTSPREAD', code: 'PUTSPREAD', label: 'Put Spread', family: 'Spreads',
        category: 'callputspread', tradeType: 'callputspread',
        needs: 'a barrier',
        requirement: 'A barrier as an absolute price or an offset from spot, plus symbol, stake and duration.',
        mechanics: 'A bearish spread: wins when the exit spot is below the barrier by expiry. The payout is capped by the spread, so it trades a smaller win for higher odds.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: true, buildAsLeg: true,
    },
    {
        id: 'MULTIPLIER', code: 'MULTUP', label: 'Multipliers', family: 'Multipliers',
        category: 'multiplier', tradeType: 'multiplier',
        needs: 'nothing',
        requirement: 'Stake (margin), a multiplier value and a take-profit/stop-loss exit. No expiry.',
        mechanics: 'Opens a position with leverage; profit and loss scale with the multiplier. The position closes on your take profit or stop loss, or when you close it. You can lose the full margin, and liquidation closes the trade early.',
        duration: 'No expiry. Exit is driven by take profit and stop loss.',
        buildAsTrade: true, buildAsLeg: false,
        notes: 'Mandatory trade-options settings: a multiplier value (e.g. 100) and a stake; take profit and stop loss are contract-level exits inside the multiplier options block.',
    },
    {
        id: 'ACCUMULATOR', code: 'ACCU', label: 'Accumulators', family: 'Accumulators',
        category: 'accumulator', tradeType: 'accumulator',
        needs: 'nothing',
        requirement: 'Stake (margin) and a growth rate percentage. No expiry.',
        mechanics: 'Profit compounds by the growth rate on every tick while the spot moves in your direction. A move against you beyond the barrier bursts the contract and the stake is lost.',
        duration: 'No expiry. The trade runs until you close it or it bursts.',
        buildAsTrade: true, buildAsLeg: false,
        notes: 'Mandatory trade-options settings: a growth rate percentage (commonly 1-5%, stored as a fraction such as 0.03) and a stake; take profit is a contract-level exit inside the accumulator options block.',
    },
    {
        id: 'LB_CALL', code: 'LB_CALL', label: 'Lookback Call', family: 'Lookbacks (dtrader)',
        category: 'lookback', tradeType: 'lookback',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No user barrier.',
        mechanics: 'Wins when the exit spot is above every spot seen during the contract, so it pays when the market ends at its highest point of the period.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: false, buildAsLeg: false,
        notes: 'Offered in dtrader; the bot builder trade blocks do not expose this contract type.',
    },
    {
        id: 'LB_PUT', code: 'LB_PUT', label: 'Lookback Put', family: 'Lookbacks (dtrader)',
        category: 'lookback', tradeType: 'lookback',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No user barrier.',
        mechanics: 'Wins when the exit spot is below every spot seen during the contract, so it pays when the market ends at its lowest point of the period.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: false, buildAsLeg: false,
        notes: 'Offered in dtrader; the bot builder trade blocks do not expose this contract type.',
    },
    {
        id: 'LB_HIGH_LOW', code: 'LB_HIGH_LOW', label: 'Lookback High/Low', family: 'Lookbacks (dtrader)',
        category: 'lookback', tradeType: 'lookback',
        needs: 'nothing',
        requirement: 'Symbol, stake and duration. No user barrier.',
        mechanics: 'Pays based on how far the exit spot sits inside the highest-to-lowest range reached during the contract, rewarding range rather than direction alone.',
        duration: 'Time durations; platform minimum applies.',
        buildAsTrade: false, buildAsLeg: false,
        notes: 'Offered in dtrader; the bot builder trade blocks do not expose this contract type.',
    },
    {
        id: 'VANILLACALL', code: 'VANILLACALL', label: 'Vanilla Call', family: 'Vanillas (dtrader)',
        category: 'vanilla', tradeType: 'vanilla',
        needs: 'a barrier',
        requirement: 'A strike barrier, plus symbol, stake and a fixed expiry.',
        mechanics: 'A European call option: wins when the exit spot is above the strike at expiry. The premium is the stake and the payoff grows with the distance above the strike.',
        duration: 'Fixed expiry times only.',
        buildAsTrade: false, buildAsLeg: false,
        notes: 'Offered in dtrader with its own strike and expiry controls; not a bot builder block.',
    },
    {
        id: 'VANILLAPUT', code: 'VANILLAPUT', label: 'Vanilla Put', family: 'Vanillas (dtrader)',
        category: 'vanilla', tradeType: 'vanilla',
        needs: 'a barrier',
        requirement: 'A strike barrier, plus symbol, stake and a fixed expiry.',
        mechanics: 'A European put option: wins when the exit spot is below the strike at expiry. The premium is the stake and the payoff grows with the distance below the strike.',
        duration: 'Fixed expiry times only.',
        buildAsTrade: false, buildAsLeg: false,
        notes: 'Offered in dtrader with its own strike and expiry controls; not a bot builder block.',
    },
    {
        id: 'TURBOSLONG', code: 'TURBOSLONG', label: 'Turbo Long', family: 'Turbos (dtrader)',
        category: 'turbos', tradeType: 'turbos',
        needs: 'a barrier',
        requirement: 'A knock-out barrier, plus symbol, stake and duration.',
        mechanics: 'A leveraged long with a knock-out barrier; gains as the spot rises and is knocked out (losing the stake) if the spot touches the barrier.',
        duration: 'Intraday durations; platform minimum applies.',
        buildAsTrade: false, buildAsLeg: false,
        notes: 'Offered in dtrader; the bot builder trade blocks do not expose turbo contracts.',
    },
    {
        id: 'TURBOSSHORT', code: 'TURBOSSHORT', label: 'Turbo Short', family: 'Turbos (dtrader)',
        category: 'turbos', tradeType: 'turbos',
        needs: 'a barrier',
        requirement: 'A knock-out barrier, plus symbol, stake and duration.',
        mechanics: 'A leveraged short with a knock-out barrier; gains as the spot falls and is knocked out (losing the stake) if the spot touches the barrier.',
        duration: 'Intraday durations; platform minimum applies.',
        buildAsTrade: false, buildAsLeg: false,
        notes: 'Offered in dtrader; the bot builder trade blocks do not expose turbo contracts.',
    },
];

export function getContractKnowledge(key: string): ContractKnowledge | undefined {
    const needle = key.trim().toLowerCase();
    if (!needle) return undefined;
    return (
        CONTRACT_REGISTRY.find(entry => entry.id.toLowerCase() === needle) ??
        CONTRACT_REGISTRY.find(entry => entry.code.toLowerCase() === needle) ??
        CONTRACT_REGISTRY.find(entry => entry.label.toLowerCase() === needle)
    );
}

// Rank a free-text question against ids, codes, labels and family words.
// Longer labels win so "no touch" resolves to No Touch, not Touch.
export function findContractByText(text: string): ContractKnowledge | undefined {
    const lower = text.toLowerCase();
    let best: { entry: ContractKnowledge; score: number } | undefined;
    for (const entry of CONTRACT_REGISTRY) {
        let score = 0;
        if (new RegExp(`\\b${entry.id.toLowerCase()}\\b`).test(lower)) score += 30;
        if (new RegExp(`\\b${entry.label.toLowerCase()}\\b`).test(lower)) score += 20 + entry.label.length;
        if (new RegExp(`\\b${entry.code.toLowerCase()}\\b`).test(lower)) score += 12;
        if (lower.includes(entry.family.toLowerCase())) score += 8;
        if (score > 0 && (!best || score > best.score)) best = { entry, score };
    }
    return best?.entry;
}

export function describeContractRegistry(): string {
    const groups = new Map<string, string[]>();
    for (const entry of CONTRACT_REGISTRY) {
        const needs = entry.needs === 'nothing' ? 'no extra input' : `needs ${entry.needs}`;
        const build = entry.buildAsTrade ? 'buildable as the main trade' : entry.buildAsLeg ? 'available as a multi-contract leg' : 'workspace only';
        groups.set(entry.family, [...(groups.get(entry.family) ?? []), `• ${entry.label} [${entry.id}] — ${needs} · ${build}`]);
    }
    const sections = [...groups.entries()].map(([family, items]) => `${family}\n${items.join('\n')}`);
    return [
        `Contract types: ${CONTRACT_REGISTRY.length} across ${groups.size} families.`,
        ...sections,
        'Ask "explain the Even contract" or "how does Touch work" for mechanics, required inputs and duration rules.',
    ].join('\n\n');
}

// Runtime market resolver: prefers a live active_symbols provider (injected at
// bootstrap from ApiHelpers), falls back to the bundled synthetic table.
let liveSymbolProvider: ((symbol: string) => MarketRef | undefined) | null = null;

export function setLiveSymbolProvider(fn: ((symbol: string) => MarketRef | undefined) | null) {
    liveSymbolProvider = fn;
}

export function resolveSymbolLive(symbol: string): MarketRef | undefined {
    if (liveSymbolProvider) {
        const live = liveSymbolProvider(symbol);
        if (live) return live;
    }
    return marketFromSymbol(symbol);
}
