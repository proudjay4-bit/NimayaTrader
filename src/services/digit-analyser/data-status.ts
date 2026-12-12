import { extractLastDigit } from './digits';
import { ENSEMBLE_MIN_SAMPLES } from './ensemble';
 
/**
 * Data conditions are kept separate from analytical ones: a missing feed, a
 * short sample and a complete analysis must never read as the same state.
 */
export type DataStatus = 'NO_LIVE_DATA' | 'INSUFFICIENT_DATA' | 'ANALYSIS_COMPLETE';
 
/**
 * `NO_VALID_SIGNAL` means priced data was evaluated and nothing cleared the
 * quality bar. `QUOTE_UNAVAILABLE` means the evaluation finished but the broker
 * refused or failed every proposal request, so nothing could be priced at all.
 */
export type ScanStatus = DataStatus | 'NO_VALID_SIGNAL' | 'QUOTE_UNAVAILABLE';
 
/** The ensemble itself will not evaluate a signal below this many ticks. */
export const MIN_OBSERVATIONS = ENSEMBLE_MIN_SAMPLES;
 
/**
 * Synthetic indices print every one or two seconds; a minute without a
 * delivered tick is stale. Freshness needs both a current broker timestamp and
 * a recent arrival: a frozen feed stops arriving, while a broker replaying old
 * prices keeps arriving with stale epochs. Either one leaves the market
 * without a live tick.
 */
export const MAX_TICK_AGE_MS = 60_000;
 
export type TickExtraction = { digits: number[]; invalid: number };
 
/** Digits come from the market's own precision, so 98.1200 keeps its final zero. */
export const extractDigits = (prices: number[], pip_size: number): TickExtraction => {
    const digits: number[] = [];
    let invalid = 0;
    for (const price of prices) {
        const digit = extractLastDigit(Number(price), pip_size);
        if (digit === null) invalid++;
        else digits.push(digit);
    }
    return { digits, invalid };
};
 
export type MarketDataReport = {
    symbol: string;
    name: string;
    /** Prices Deriv returned for this market. */
    received: number;
    /** Usable digits after precision-aware extraction. */
    observations: number;
    invalid: number;
    /** Newest tick epoch in milliseconds, from the Deriv response. */
    last_tick_at: number | null;
    /** Age of that broker timestamp against the local clock. */
    age_ms: number | null;
    /** When the newest tick reached this client, in milliseconds. */
    last_arrival_at: number | null;
    /** How long ago the newest tick was delivered; this decides freshness. */
    arrival_age_ms: number | null;
    status: DataStatus;
    reason: string | null;
};
 
export type MarketHistoryInput = {
    symbol: string;
    name: string;
    pip_size: number;
    prices: number[];
    /** Deriv sends `history.times` alongside `history.prices`. */
    times: number[];
    /** Local receive time of the newest tick, from the live feed. */
    received_at?: number | null;
    now?: number;
};
 
const toMillis = (epoch: number): number => (epoch > 1e12 ? epoch : epoch * 1000);

/**
 * MODE 3 does not trust market names: it measures the real tick cadence and
 * keeps only markets delivering a tick this fast. Flat indices stream one tick
 * every two seconds, so they fall out by measurement alone.
 */
export const MAX_FAST_TICK_SECONDS = 1.5;
/** Intervals needed before a delivery speed counts as measured. */
const MIN_SPEED_INTERVALS = 10;

/** Seconds between consecutive delivered ticks, measured over the last 30 intervals. */
export const tickIntervalSeconds = (times: number[]): number | null => {
    const clock = times
        .map(epoch => toMillis(Number(epoch)))
        .filter(ms => Number.isFinite(ms) && ms > 0)
        .slice(-(MIN_SPEED_INTERVALS + 21));
    if (clock.length < MIN_SPEED_INTERVALS + 1) return null;
    const span = clock[clock.length - 1] - clock[0];
    if (!(span > 0)) return null;
    return span / 1000 / (clock.length - 1);
};

export const isFastTickMarket = (times: number[]): boolean => {
    const interval = tickIntervalSeconds(times);
    return interval !== null && interval <= MAX_FAST_TICK_SECONDS + 1e-9;
};
 
export const assessMarketHistory = (input: MarketHistoryInput): MarketDataReport => {
    const now = input.now ?? Date.now();
    const { digits, invalid } = extractDigits(input.prices, input.pip_size);
    let last_tick_at: number | null = null;
    input.times.forEach(epoch => {
        const ms = toMillis(Number(epoch));
        if (Number.isFinite(ms) && ms > 0 && (last_tick_at === null || ms > last_tick_at)) last_tick_at = ms;
    });
    const age_ms = last_tick_at === null ? null : Math.max(0, now - last_tick_at);
    const last_arrival_at = input.received_at ?? null;
    const arrival_age_ms = last_arrival_at === null ? null : Math.max(0, now - last_arrival_at);
    // A live tick is current at the broker and was just delivered here.
    const stale_arrival = arrival_age_ms !== null && arrival_age_ms > MAX_TICK_AGE_MS;
    const stale_tick = age_ms !== null && age_ms > MAX_TICK_AGE_MS;
 
    const base = {
        symbol: input.symbol,
        name: input.name,
        received: input.prices.length,
        observations: digits.length,
        invalid,
        last_tick_at,
        age_ms,
        last_arrival_at,
        arrival_age_ms,
    };
 
    if (!digits.length) {
        return {
            ...base,
            status: 'NO_LIVE_DATA',
            reason: input.prices.length
                ? `Deriv returned ${input.prices.length} prices but none produced a valid final digit.`
                : 'Deriv returned no ticks for this market.',
        };
    }
    if (last_tick_at === null) {
        return {
            ...base,
            status: 'NO_LIVE_DATA',
            reason: 'Ticks arrived without timestamps, so their freshness cannot be verified.',
        };
    }
    if (stale_arrival || stale_tick) {
        const seconds = Math.round((stale_arrival ? (arrival_age_ms ?? 0) : (age_ms ?? 0)) / 1000);
        return {
            ...base,
            status: 'NO_LIVE_DATA',
            reason: stale_arrival
                ? `No tick has been delivered for ${seconds}s, so the feed is stale.`
                : `The newest tick is ${seconds}s old, so the broker data is stale.`,
        };
    }
    if (digits.length < MIN_OBSERVATIONS) {
        return {
            ...base,
            status: 'INSUFFICIENT_DATA',
            reason: `${digits.length} of the ${MIN_OBSERVATIONS} observations required are available.`,
        };
    }
    return { ...base, status: 'ANALYSIS_COMPLETE', reason: null };
};
 
export type ScanDataSummary = {
    status: ScanStatus;
    markets_total: number;
    /** Markets that delivered at least one fresh, usable tick. */
    markets_delivering: number;
    /** Markets that met the observation minimum and were analysed. */
    markets_eligible: number;
    ticks_received: number;
    observations: number;
    required: number;
    last_tick_at: number | null;
    /** Newest local arrival across the scanned markets. */
    last_arrival_at: number | null;
    reason: string;
    markets: MarketDataReport[];
};
 
export type ScanDataOptions = {
    markets_total: number;
    /** Whether the scan produced a priced signal from eligible data. */
    has_result: boolean;
    now?: number;
    /** Set when the scan stopped before any request could be made. */
    connection_error?: string | null;
    /**
     * The broker rejection shared by every proposal request. Present only when
     * pricing was attempted and no quote came back; that is a broker condition,
     * not a missing signal.
     */
    quote_error?: string | null;
};
 
const formatAge = (last_tick_at: number | null, now: number): string => {
    if (last_tick_at === null) return 'no tick has arrived';
    const seconds = Math.max(0, Math.round((now - last_tick_at) / 1000));
    return seconds < 1 ? 'the newest tick is current' : `the newest tick is ${seconds}s old`;
};
 
const formatDelivery = (last_arrival_at: number | null, last_tick_at: number | null, now: number): string => {
    if (last_arrival_at === null) return formatAge(last_tick_at, now);
    const seconds = Math.max(0, Math.round((now - last_arrival_at) / 1000));
    return seconds < 1 ? 'the newest tick was just delivered' : `the newest tick was delivered ${seconds}s ago`;
};
 
export const summariseScanData = (reports: MarketDataReport[], options: ScanDataOptions): ScanDataSummary => {
    const now = options.now ?? Date.now();
    const delivering = reports.filter(report => report.observations > 0 && report.status !== 'NO_LIVE_DATA');
    const eligible = reports.filter(report => report.status === 'ANALYSIS_COMPLETE');
    const ticks_received = reports.reduce((sum, report) => sum + report.received, 0);
    const observations = reports.reduce((sum, report) => sum + report.observations, 0);
    const last_tick_at = reports.reduce<number | null>(
        (latest, report) =>
            report.last_tick_at !== null && (latest === null || report.last_tick_at > latest)
                ? report.last_tick_at
                : latest,
        null
    );
    const last_arrival_at = reports.reduce<number | null>(
        (latest, report) =>
            report.last_arrival_at !== null && (latest === null || report.last_arrival_at > latest)
                ? report.last_arrival_at
                : latest,
        null
    );
    const largest = delivering.reduce((max, report) => Math.max(max, report.observations), 0);
 
    const base = {
        markets_total: options.markets_total,
        markets_delivering: delivering.length,
        markets_eligible: eligible.length,
        ticks_received,
        observations,
        required: MIN_OBSERVATIONS,
        last_tick_at,
        last_arrival_at,
        markets: reports,
    };
 
    // A dead connection explains the absence of data; it must never override
    // markets that did deliver usable ticks.
    if (options.connection_error && !eligible.length) {
        return { ...base, status: 'NO_LIVE_DATA', reason: options.connection_error };
    }
    if (!options.markets_total) {
        return {
            ...base,
            status: 'NO_LIVE_DATA',
            reason: 'Deriv returned no open market that supports digit contracts.',
        };
    }
    if (options.quote_error && eligible.length && !options.has_result) {
        return { ...base, status: 'QUOTE_UNAVAILABLE', reason: options.quote_error };
    }
    if (eligible.length) {
        return options.has_result
            ? {
                  ...base,
                  status: 'ANALYSIS_COMPLETE',
                  reason: `${eligible.length} of ${options.markets_total} markets delivered sufficient data.`,
              }
            : {
                  ...base,
                  status: 'NO_VALID_SIGNAL',
                  reason: 'The tick data is sufficient, but no contract produced a usable quote.',
              };
    }
    if (delivering.length) {
        return {
            ...base,
            status: 'INSUFFICIENT_DATA',
            reason: `Ticks are arriving, but the largest sample has ${largest} of the ${MIN_OBSERVATIONS} observations required.`,
        };
    }
    const stale = reports.filter(report => report.observations > 0);
    if (stale.length) {
        return {
            ...base,
            status: 'NO_LIVE_DATA',
            reason: `Every market returned stale ticks; ${formatDelivery(last_arrival_at, last_tick_at, now)}.`,
        };
    }
    return {
        ...base,
        status: 'NO_LIVE_DATA',
        reason:
            ticks_received > 0
                ? `Deriv delivered ${ticks_received} prices, but none produced a usable tick for analysis.`
                : `Deriv returned no ticks for any of the ${options.markets_total} markets scanned.`,
    };
};
 