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
    fields: { name: string; type: string }[];
    inputs: { name: string; type: string; check: unknown }[];
    restrictedParents: string[] | null;
    requiredChildren: string[] | null;
    generatorSource: string;
    isAi: boolean;
}
 
type BlocklyLike = {
    Blocks: Record<string, any>;
    JavaScript?: { javascriptGenerator?: { forBlock?: Record<string, any> } };
    Categories?: Record<string, string>;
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
 
export function scanBlocks(): BlockKnowledge[] {
    const Blockly = getBlockly();
    if (!Blockly?.Blocks) return [];
    const out: BlockKnowledge[] = [];
    for (const type of Object.keys(Blockly.Blocks)) {
        const def = Blockly.Blocks[type];
        if (!def) continue;
        let meta: any = {};
        let definition: any = {};
        try {
            meta = typeof def.meta === 'function' ? def.meta() : {};
        } catch {
            meta = {};
        }
        try {
            definition = typeof def.definition === 'function' ? def.definition() : {};
        } catch {
            definition = {};
        }
        const args = [...(definition.args0 ?? []), ...(definition.args1 ?? []), ...(definition.args2 ?? [])];
        const gen = Blockly.JavaScript?.javascriptGenerator?.forBlock?.[type];
        out.push({
            type,
            displayName: meta?.display_name ?? type,
            description: meta?.description ?? '',
            category: definition?.category ?? '',
            message: definition?.message0 ?? '',
            output: definition?.output ?? null,
            hasPrevious: definition?.previousStatement !== undefined,
            hasNext: definition?.nextStatement !== undefined,
            fields: args.filter((a: any) => String(a?.type).startsWith('field_')).map((a: any) => ({ name: a.name, type: a.type })),
            inputs: args
                .filter((a: any) => String(a?.type).startsWith('input_') && a?.type !== 'input_dummy')
                .map((a: any) => ({ name: a.name, type: a.type, check: a.check ?? null })),
            restrictedParents: def.restricted_parents ?? null,
            requiredChildren: def.required_child_blocks ?? null,
            generatorSource: typeof gen === 'function' ? gen.toString() : '',
            isAi: type.startsWith('ai_'),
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