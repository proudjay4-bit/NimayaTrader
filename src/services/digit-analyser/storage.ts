import { DIGIT_CONTRACTS, DEFAULT_CONFIG, type ActivityEntry, type AnalyserConfig, type PerformanceRecord } from './types';
 
const CONFIG_KEY = 'digit_analyser_config_v2';
const PERFORMANCE_KEY = 'digit_analyser_performance_v2';
const ACTIVITY_KEY = 'digit_analyser_activity_v2';
const RUNNING_KEY = 'digit_analyser_running_v2';
 
const safeParse = <T>(key: string, fallback: T): T => {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
};
 
const safeStore = (key: string, value: unknown) => {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Storage full or unavailable: analysis continues in memory.
    }
};
 
const finite = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
 
const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
    const parsed = Math.round(finite(value, fallback));
    return Math.min(max, Math.max(min, parsed));
};
 
/** Repairs persisted config so stale or hand-edited storage cannot break analysis. */
export const sanitizeConfig = (input: Partial<AnalyserConfig> | null | undefined): AnalyserConfig => {
    const source = input ?? {};
    const windows = Array.isArray(source.windows)
        ? source.windows
              .map(value => Math.round(Number(value)))
              .filter(value => Number.isFinite(value) && value >= 10 && value <= 5000)
        : [];
    return {
        symbol: typeof source.symbol === 'string' ? source.symbol : DEFAULT_CONFIG.symbol,
        contract: DIGIT_CONTRACTS.includes(source.contract as never) ? (source.contract as AnalyserConfig['contract']) : DEFAULT_CONFIG.contract,
        primary_window: clampInt(source.primary_window, 10, 5000, DEFAULT_CONFIG.primary_window),
        windows: windows.length ? Array.from(new Set(windows)).sort((a, b) => a - b) : DEFAULT_CONFIG.windows.slice(),
        duration_ticks: clampInt(source.duration_ticks, 1, 10, DEFAULT_CONFIG.duration_ticks),
        stake: Math.max(0.35, finite(source.stake, DEFAULT_CONFIG.stake)),
        bulk_trades: clampInt(source.bulk_trades, 1, 50, DEFAULT_CONFIG.bulk_trades),
        barrier:
            source.barrier === 'auto'
                ? 'auto'
                : Number.isInteger(source.barrier) && (source.barrier as number) >= 0 && (source.barrier as number) <= 9
                  ? (source.barrier as number)
                  : 'auto',
        countdown_ticks: clampInt(source.countdown_ticks, 0, 10, DEFAULT_CONFIG.countdown_ticks),
        auto_lock: typeof source.auto_lock === 'boolean' ? source.auto_lock : DEFAULT_CONFIG.auto_lock,
        demo_execution: typeof source.demo_execution === 'boolean' ? source.demo_execution : DEFAULT_CONFIG.demo_execution,
        live_execution: typeof source.live_execution === 'boolean' ? source.live_execution : DEFAULT_CONFIG.live_execution,
        architect_sync: typeof source.architect_sync === 'boolean' ? source.architect_sync : DEFAULT_CONFIG.architect_sync,
        architect_autorun:
            typeof source.architect_autorun === 'boolean' ? source.architect_autorun : DEFAULT_CONFIG.architect_autorun,
        threshold: source.threshold === 'experimental' ? 'experimental' : 'conservative',
        min_edge: Math.min(0.5, Math.max(0, finite(source.min_edge, DEFAULT_CONFIG.min_edge))),
        min_observed: clampInt(source.min_observed, 20, 5000, DEFAULT_CONFIG.min_observed),
        max_trades: clampInt(source.max_trades, 1, 100, DEFAULT_CONFIG.max_trades),
        max_loss: Math.max(0.01, finite(source.max_loss, DEFAULT_CONFIG.max_loss)),
        stop_after_losses: clampInt(source.stop_after_losses, 1, 20, DEFAULT_CONFIG.stop_after_losses),
    };
};
 
export const loadConfig = (): AnalyserConfig => sanitizeConfig(safeParse<Partial<AnalyserConfig>>(CONFIG_KEY, {}));
 
export const saveConfig = (config: AnalyserConfig) => safeStore(CONFIG_KEY, config);
 
export const loadPerformance = (): PerformanceRecord[] => {
    const records = safeParse<PerformanceRecord[]>(PERFORMANCE_KEY, []);
    return Array.isArray(records) ? records.slice(-500) : [];
};
 
export const savePerformance = (records: PerformanceRecord[]) => safeStore(PERFORMANCE_KEY, records.slice(-500));
 
export const loadActivity = (): ActivityEntry[] => {
    const entries = safeParse<ActivityEntry[]>(ACTIVITY_KEY, []);
    return Array.isArray(entries) ? entries.slice(-300) : [];
};
 
export const saveActivity = (entries: ActivityEntry[]) => safeStore(ACTIVITY_KEY, entries.slice(-300));
 
export type RunState = 'running' | 'paused' | null;
 
export const loadRunState = (): RunState => {
    const value = safeParse<string | null>(RUNNING_KEY, null);
    return value === 'running' || value === 'paused' ? value : null;
};
 
export const saveRunState = (state: RunState) => safeStore(RUNNING_KEY, state);
 