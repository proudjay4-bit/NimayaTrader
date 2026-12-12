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
    ref: Omit<ContractRef, 'prediction' | 'barrier' | 'secondBarrier' | 'multiplier' | 'takeProfit' | 'stopLoss' | 'growthRate'>;
    needsPrediction: boolean;
    /** Barriers the contract needs: 0, 1 or 2. */
    barriers: number;
}

// Order matters: earlier entries win, so "no touch" precedes "touch", "rise
// equals" precedes "rise", and the barrier families precede the digit words
// they share ("higher"/"lower" vs "over"/"under").
export const CONTRACT_LEXICON: ContractLexeme[] = [
    {
        patterns: [/\bno[\s-]?touch\b/],
        ref: { category: 'touchnotouch', tradeType: 'touchnotouch', contractType: 'NOTOUCH', purchaseList: 'NOTOUCH' },
        needsPrediction: false,
        barriers: 1,
    },
    {
        patterns: [/\btouch\b/],
        ref: { category: 'touchnotouch', tradeType: 'touchnotouch', contractType: 'ONETOUCH', purchaseList: 'ONETOUCH' },
        needsPrediction: false,
        barriers: 1,
    },
    {
        patterns: [/\bstays?\b[^.]{0,20}\b(?:in|between|within)\b/, /\bstay\s+in\b/],
        ref: { category: 'inout', tradeType: 'staysinout', contractType: 'RANGE', purchaseList: 'RANGE' },
        needsPrediction: false,
        barriers: 2,
    },
    {
        patterns: [/\bgoes?\b[^.]{0,20}\b(?:out|outside)\b/],
        ref: { category: 'inout', tradeType: 'staysinout', contractType: 'UPORDOWN', purchaseList: 'UPORDOWN' },
        needsPrediction: false,
        barriers: 2,
    },
    {
        patterns: [/\bends?\b[^.]{0,20}\b(?:in|between|within)\b/],
        ref: { category: 'inout', tradeType: 'endsinout', contractType: 'EXPIRYRANGE', purchaseList: 'EXPIRYRANGE' },
        needsPrediction: false,
        barriers: 2,
    },
    {
        patterns: [/\bends?\b[^.]{0,20}\b(?:out|outside)\b/],
        ref: { category: 'inout', tradeType: 'endsinout', contractType: 'EXPIRYMISS', purchaseList: 'EXPIRYMISS' },
        needsPrediction: false,
        barriers: 2,
    },
    {
        patterns: [/\bhigher\b/],
        ref: { category: 'callput', tradeType: 'higherlower', contractType: 'CALL', purchaseList: 'CALL' },
        needsPrediction: false,
        barriers: 1,
    },
    {
        patterns: [/\blower\b/],
        ref: { category: 'callput', tradeType: 'higherlower', contractType: 'PUT', purchaseList: 'PUT' },
        needsPrediction: false,
        barriers: 1,
    },
    {
        patterns: [/\basian\s+(?:up|call|rise)\b/],
        ref: { category: 'asian', tradeType: 'asians', contractType: 'ASIANU', purchaseList: 'ASIANU' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\basian\s+(?:down|put|fall)\b/],
        ref: { category: 'asian', tradeType: 'asians', contractType: 'ASIAND', purchaseList: 'ASIAND' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bhigh\s*tick\b/],
        ref: { category: 'highlowticks', tradeType: 'highlowticks', contractType: 'TICKHIGH', purchaseList: 'TICKHIGH' },
        needsPrediction: true,
        barriers: 0,
    },
    {
        patterns: [/\blow\s*tick\b/],
        ref: { category: 'highlowticks', tradeType: 'highlowticks', contractType: 'TICKLOW', purchaseList: 'TICKLOW' },
        needsPrediction: true,
        barriers: 0,
    },
    {
        patterns: [/\bonly\s+ups?\b/, /\brun\s*high\b/],
        ref: { category: 'runs', tradeType: 'runs', contractType: 'RUNHIGH', purchaseList: 'RUNHIGH' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bonly\s+downs?\b/, /\brun\s*low\b/],
        ref: { category: 'runs', tradeType: 'runs', contractType: 'RUNLOW', purchaseList: 'RUNLOW' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\breset\s+(?:call|up)\b/],
        ref: { category: 'reset', tradeType: 'reset', contractType: 'RESETCALL', purchaseList: 'RESETCALL' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\breset\s+(?:put|down)\b/],
        ref: { category: 'reset', tradeType: 'reset', contractType: 'RESETPUT', purchaseList: 'RESETPUT' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bcall\s*spread\b/, /\bspread\s+up\b/],
        ref: { category: 'callputspread', tradeType: 'callputspread', contractType: 'CALLSPREAD', purchaseList: 'CALLSPREAD' },
        needsPrediction: false,
        barriers: 1,
    },
    {
        patterns: [/\bput\s*spread\b/, /\bspread\s+down\b/],
        ref: { category: 'callputspread', tradeType: 'callputspread', contractType: 'PUTSPREAD', purchaseList: 'PUTSPREAD' },
        needsPrediction: false,
        barriers: 1,
    },
    {
        patterns: [/\brise\s+equals?\b/, /\bcalle\b/],
        ref: { category: 'callputequal', tradeType: 'callputequal', contractType: 'CALLE', purchaseList: 'CALLE' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bfall\s+equals?\b/, /\bpute\b/],
        ref: { category: 'callputequal', tradeType: 'callputequal', contractType: 'PUTE', purchaseList: 'PUTE' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bmultiplier\s+up\b/, /\bmultup\b/],
        ref: { category: 'multiplier', tradeType: 'multiplier', contractType: 'MULTUP', purchaseList: 'MULTUP' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bmultiplier\s+down\b/, /\bmultdown\b/],
        ref: { category: 'multiplier', tradeType: 'multiplier', contractType: 'MULTDOWN', purchaseList: 'MULTDOWN' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\baccumulators?\b/, /\baccu\b/],
        ref: { category: 'accumulator', tradeType: 'accumulator', contractType: 'ACCU', purchaseList: 'ACCU' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bunder\b/, /\bbelow\b/],
        ref: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER' },
        needsPrediction: true,
        barriers: 0,
    },
    {
        patterns: [/\bover\b/, /\babove\b/],
        ref: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITOVER', purchaseList: 'DIGITOVER' },
        needsPrediction: true,
        barriers: 0,
    },
    {
        patterns: [/\bmatch(es|ing)?\b/, /\bequal(s)? to\b/],
        ref: { category: 'digits', tradeType: 'matchesdiffers', contractType: 'DIGITMATCH', purchaseList: 'DIGITMATCH' },
        needsPrediction: true,
        barriers: 0,
    },
    {
        patterns: [/\bdiffer(s|ent)?\b/, /\bnot equal\b/, /\bdoes not match\b/],
        ref: { category: 'digits', tradeType: 'matchesdiffers', contractType: 'DIGITDIFF', purchaseList: 'DIGITDIFF' },
        needsPrediction: true,
        barriers: 0,
    },
    {
        patterns: [/\beven\b/],
        ref: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITEVEN', purchaseList: 'DIGITEVEN' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bodd\b/],
        ref: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITODD', purchaseList: 'DIGITODD' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        // Bare "multiplier 100" defaults to the Up leg; say "multiplier down"
        // for MULTDOWN.
        patterns: [/\bmultipliers?\b/],
        ref: { category: 'multiplier', tradeType: 'multiplier', contractType: 'MULTUP', purchaseList: 'MULTUP' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\brise\b/, /\bcall\b/, /\bup\b/, /\bbuy up\b/],
        ref: { category: 'callput', tradeType: 'callput', contractType: 'CALL', purchaseList: 'CALL' },
        needsPrediction: false,
        barriers: 0,
    },
    {
        patterns: [/\bfall\b/, /\bput\b/, /\bdown\b/, /\bbuy down\b/],
        ref: { category: 'callput', tradeType: 'callput', contractType: 'PUT', purchaseList: 'PUT' },
        needsPrediction: false,
        barriers: 0,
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
