import type { ContractRef, MarketRef } from '../types';
 
// Fallback synthetic-index symbol table used when the live active_symbols feed
// is unavailable (e.g. logged out, unit tests). The runtime resolver in
// market-knowledge.ts prefers live ApiHelpers data over this table.
const SYNTHETIC_SYMBOLS: Record<string, { symbol: string; display: string }> = {
    'volatility 10': { symbol: 'R_10', display: 'Volatility 10 Index' },
    'volatility 25': { symbol: 'R_25', display: 'Volatility 25 Index' },
    'volatility 50': { symbol: 'R_50', display: 'Volatility 50 Index' },
    'volatility 75': { symbol: 'R_75', display: 'Volatility 75 Index' },
    'volatility 100': { symbol: 'R_100', display: 'Volatility 100 Index' },
    'volatility 10 (1s)': { symbol: '1HZ10V', display: 'Volatility 10 (1s) Index' },
    'volatility 25 (1s)': { symbol: '1HZ25V', display: 'Volatility 25 (1s) Index' },
    'volatility 50 (1s)': { symbol: '1HZ50V', display: 'Volatility 50 (1s) Index' },
    'volatility 75 (1s)': { symbol: '1HZ75V', display: 'Volatility 75 (1s) Index' },
    'volatility 100 (1s)': { symbol: '1HZ100V', display: 'Volatility 100 (1s) Index' },
};
 
const SYMBOL_ALIASES: Record<string, string> = {
    vol10: 'volatility 10',
    vol25: 'volatility 25',
    vol50: 'volatility 50',
    vol75: 'volatility 75',
    vol100: 'volatility 100',
    'vol 10': 'volatility 10',
    'vol 25': 'volatility 25',
    'vol 50': 'volatility 50',
    'vol 75': 'volatility 75',
    'vol 100': 'volatility 100',
    v10: 'volatility 10',
    v25: 'volatility 25',
    v50: 'volatility 50',
    v75: 'volatility 75',
    v100: 'volatility 100',
    r_10: 'volatility 10',
    r_25: 'volatility 25',
    r_50: 'volatility 50',
    r_75: 'volatility 75',
    r_100: 'volatility 100',
};
 
export const DEFAULT_MARKET: MarketRef = {
    display: 'Volatility 100 Index',
    symbol: 'R_100',
    market: 'synthetic_index',
    submarket: 'random_index',
};
 
export function resolveMarketFromText(text: string): MarketRef | undefined {
    const lower = text.toLowerCase();
    // Prefer the longest match so "volatility 100 (1s)" beats "volatility 100".
    const keys = Object.keys(SYNTHETIC_SYMBOLS).sort((a, b) => b.length - a.length);
    for (const key of keys) {
        if (lower.includes(key)) {
            const entry = SYNTHETIC_SYMBOLS[key];
            return { display: entry.display, symbol: entry.symbol, market: 'synthetic_index', submarket: 'random_index' };
        }
    }
    for (const [alias, key] of Object.entries(SYMBOL_ALIASES)) {
        const re = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (re.test(lower)) {
            const entry = SYNTHETIC_SYMBOLS[key];
            return { display: entry.display, symbol: entry.symbol, market: 'synthetic_index', submarket: 'random_index' };
        }
    }
    return undefined;
}
 
export function marketFromSymbol(symbol: string): MarketRef | undefined {
    const entry = Object.values(SYNTHETIC_SYMBOLS).find(e => e.symbol === symbol);
    if (!entry) return undefined;
    return { display: entry.display, symbol: entry.symbol, market: 'synthetic_index', submarket: 'random_index' };
}
 
export interface ContractLexeme {
    patterns: RegExp[];
    ref: Omit<ContractRef, 'prediction'>;
    needsPrediction: boolean;
}
 
export const CONTRACT_LEXICON: ContractLexeme[] = [
    {
        patterns: [/\bunder\b/, /\bbelow\b/, /\blower than\b/],
        ref: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER' },
        needsPrediction: true,
    },
    {
        patterns: [/\bover\b/, /\babove\b/, /\bhigher than\b/],
        ref: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITOVER', purchaseList: 'DIGITOVER' },
        needsPrediction: true,
    },
    {
        patterns: [/\bmatch(es|ing)?\b/, /\bequal(s)? to\b/],
        ref: { category: 'digits', tradeType: 'matchesdiffers', contractType: 'DIGITMATCH', purchaseList: 'DIGITMATCH' },
        needsPrediction: true,
    },
    {
        patterns: [/\bdiffer(s|ent)?\b/, /\bnot equal\b/, /\bdoes not match\b/],
        ref: { category: 'digits', tradeType: 'matchesdiffers', contractType: 'DIGITDIFF', purchaseList: 'DIGITDIFF' },
        needsPrediction: true,
    },
    {
        patterns: [/\beven\b/],
        ref: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITEVEN', purchaseList: 'DIGITEVEN' },
        needsPrediction: false,
    },
    {
        patterns: [/\bodd\b/],
        ref: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITODD', purchaseList: 'DIGITODD' },
        needsPrediction: false,
    },
    {
        patterns: [/\brise\b/, /\bcall\b/, /\bup\b/, /\bbuy up\b/],
        ref: { category: 'callput', tradeType: 'callput', contractType: 'CALL', purchaseList: 'CALL' },
        needsPrediction: false,
    },
    {
        patterns: [/\bfall\b/, /\bput\b/, /\bdown\b/, /\bbuy down\b/],
        ref: { category: 'callput', tradeType: 'callput', contractType: 'PUT', purchaseList: 'PUT' },
        needsPrediction: false,
    },
];
 
export const INDICATOR_LEXICON: { name: string; patterns: RegExp[]; defaultPeriod: number }[] = [
    { name: 'rsi', patterns: [/\brsi\b/, /relative strength/], defaultPeriod: 14 },
    { name: 'ema', patterns: [/\bema\b/, /exponential moving average/], defaultPeriod: 9 },
    { name: 'sma', patterns: [/\bsma\b/, /simple moving average/], defaultPeriod: 9 },
    { name: 'bb', patterns: [/\bbb\b/, /bollinger/], defaultPeriod: 20 },
    { name: 'macd', patterns: [/\bmacd\b/], defaultPeriod: 12 },
];
 
// Indicators that traders commonly ask for but that are NOT implemented in this
// project. The knowledge engine reports these as unavailable rather than
// pretending to support them.
export const UNIMPLEMENTED_INDICATORS = ['stochastic', 'atr', 'cci', 'adx', 'williams', 'parabolic'];