/**
 * RESET CALL / RESET PUT strategy.
 *
 * Every number here is computed from the market's own recent tick prices:
 * EMA5/EMA13, RSI7, MACD(5,13,4), ATR7, ADX7 and a simple swing structure.
 * A contract only qualifies when the trend, the momentum and a retracement
 * followed by a continuation line up; the weighted score decides whether the
 * signal may execute (≥80), has to wait (65–79) or is rejected (<65).
 */

export const RESET_CONTRACTS = ['RESETCALL', 'RESETPUT'] as const;

export type ResetContractType = (typeof RESET_CONTRACTS)[number];

export const RESET_DURATION_TICKS = 5;
export const RESET_EXECUTE_CONFIDENCE = 80;
export const RESET_WAIT_CONFIDENCE = 65;
/** The scan reads at most this many of the market's buffered ticks. */
export const RESET_HISTORY_TICKS = 500;
/** Below this many ordered ticks the indicators are not trustworthy. */
export const RESET_MIN_SAMPLES = 120;
/** A tick older than this cannot back an entry or an execution. */
export const RESET_STALE_MS = 10000;

export type ResetDirection = 'up' | 'down';
export type ResetStructure = 'HH/HL' | 'LH/LL' | 'mixed';
export type ResetCheckKey = 'ema' | 'rsi' | 'macd' | 'adx' | 'price_action';
export type ResetDecision = 'execute' | 'wait' | 'reject';

export type ResetIndicators = {
    price: number;
    prev_price: number;
    ema5: number;
    ema13: number;
    rsi7: number;
    macd: number;
    macd_signal: number;
    macd_hist: number;
    macd_hist_prev: number;
    atr7: number;
    adx7: number;
    plus_di: number;
    minus_di: number;
    structure: ResetStructure;
    retracement: boolean;
    continuation: boolean;
    samples: number;
};

export type ResetCheck = {
    key: ResetCheckKey;
    label: string;
    weight: number;
    /** 0..1 share of the check's weight that the evidence earned. */
    score: number;
    detail: string;
};

export type ResetEvaluation = {
    symbol: string;
    market_name: string;
    contract: ResetContractType;
    direction: ResetDirection;
    confidence: number;
    decision: ResetDecision;
    checks: ResetCheck[];
    reasons: string[];
    indicators: ResetIndicators | null;
    samples: number;
    last_epoch: number | null;
    stale: boolean;
    signal_id: string;
};

export const resetContractLabel = (contract: ResetContractType): string =>
    contract === 'RESETCALL' ? 'Reset Call' : 'Reset Put';

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

const finite = (value: number): boolean => Number.isFinite(value);

const mean = (values: number[]): number =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : NaN;

/** Full EMA series; index 0 is the first value the period can seed. */
export const emaSeries = (values: number[], period: number): number[] => {
    if (!values.length || period < 1 || values.length < period) return [];
    const out: number[] = [];
    let ema = mean(values.slice(0, period));
    out.push(ema);
    for (let index = period; index < values.length; index++) {
        const k = 2 / (period + 1);
        ema = values[index] * k + ema * (1 - k);
        out.push(ema);
    }
    return out;
};

const wilderSeries = (values: number[], period: number): number[] => {
    if (values.length < period) return [];
    const out: number[] = [];
    let smoothed = mean(values.slice(0, period));
    out.push(smoothed);
    for (let index = period; index < values.length; index++) {
        smoothed = (smoothed * (period - 1) + values[index]) / period;
        out.push(smoothed);
    }
    return out;
};

/** Wilder RSI over the recent closes. */
export const rsiLast = (values: number[], period = 7): number => {
    if (values.length <= period) return NaN;
    let gains = 0;
    let losses = 0;
    for (let index = 1; index <= period; index++) {
        const change = values[index] - values[index - 1];
        if (change >= 0) gains += change;
        else losses -= change;
    }
    let avg_gain = gains / period;
    let avg_loss = losses / period;
    for (let index = period + 1; index < values.length; index++) {
        const change = values[index] - values[index - 1];
        avg_gain = (avg_gain * (period - 1) + Math.max(0, change)) / period;
        avg_loss = (avg_loss * (period - 1) + Math.max(0, change < 0 ? -change : 0)) / period;
    }
    if (avg_loss === 0) return avg_gain === 0 ? 50 : 100;
    const rs = avg_gain / avg_loss;
    return 100 - 100 / (1 + rs);
};

/** MACD(5,13,4) on tick closes. */
export const macdLast = (values: number[]): { macd: number; signal: number; hist: number; prev_hist: number } => {
    const fast = emaSeries(values, 5);
    const slow = emaSeries(values, 13);
    if (!fast.length || !slow.length) return { macd: NaN, signal: NaN, hist: NaN, prev_hist: NaN };
    // fast starts 4 values before slow; align the two tails.
    const fast_tail = fast.slice(fast.length - slow.length);
    const macd_series = slow.map((value, index) => fast_tail[index] - value);
    const signal_series = emaSeries(macd_series, 4);
    const macd = macd_series[macd_series.length - 1];
    const signal = signal_series[signal_series.length - 1] ?? NaN;
    const hist_series = macd_series
        .slice(macd_series.length - signal_series.length)
        .map((value, index) => value - signal_series[index]);
    const hist = hist_series[hist_series.length - 1] ?? NaN;
    const prev_hist = hist_series[hist_series.length - 2] ?? hist;
    return { macd, signal, hist, prev_hist };
};

/** ATR7 on ticks: the mean absolute tick-to-tick move. */
export const atrLast = (values: number[], period = 7): number => {
    if (values.length <= period) return NaN;
    const ranges: number[] = [];
    for (let index = values.length - period; index < values.length; index++) {
        ranges.push(Math.abs(values[index] - values[index - 1]));
    }
    return mean(ranges);
};

/** ADX7 with directional movement derived from the tick prices. */
export const adxLast = (values: number[], period = 7): { adx: number; plus_di: number; minus_di: number } => {
    if (values.length <= period * 2) return { adx: NaN, plus_di: NaN, minus_di: NaN };
    const tr: number[] = [];
    const plus_dm: number[] = [];
    const minus_dm: number[] = [];
    for (let index = 1; index < values.length; index++) {
        const change = values[index] - values[index - 1];
        tr.push(Math.abs(change));
        plus_dm.push(Math.max(0, change));
        minus_dm.push(Math.max(0, -change));
    }
    const tr_smooth = wilderSeries(tr, period);
    const plus_smooth = wilderSeries(plus_dm, period);
    const minus_smooth = wilderSeries(minus_dm, period);
    if (!tr_smooth.length) return { adx: NaN, plus_di: NaN, minus_di: NaN };
    const dx: number[] = [];
    let last_plus = NaN;
    let last_minus = NaN;
    for (let index = 0; index < tr_smooth.length; index++) {
        const total = tr_smooth[index];
        if (!total) {
            dx.push(0);
            continue;
        }
        const plus_di = (100 * plus_smooth[index]) / total;
        const minus_di = (100 * minus_smooth[index]) / total;
        last_plus = plus_di;
        last_minus = minus_di;
        const sum = plus_di + minus_di;
        dx.push(sum ? (100 * Math.abs(plus_di - minus_di)) / sum : 0);
    }
    const adx_series = wilderSeries(dx, period);
    return {
        adx: adx_series[adx_series.length - 1] ?? NaN,
        plus_di: last_plus,
        minus_di: last_minus,
    };
};

/** Swing structure from four equal windows of the recent ticks. */
export const structureLast = (values: number[]): ResetStructure => {
    const window = 15;
    const span = window * 4;
    if (values.length < span) return 'mixed';
    const tail = values.slice(-span);
    const highs: number[] = [];
    const lows: number[] = [];
    for (let index = 0; index < 4; index++) {
        const segment = tail.slice(index * window, (index + 1) * window);
        highs.push(Math.max(...segment));
        lows.push(Math.min(...segment));
    }
    let higher_highs = 0;
    let higher_lows = 0;
    let lower_highs = 0;
    let lower_lows = 0;
    for (let index = 1; index < 4; index++) {
        if (highs[index] > highs[index - 1]) higher_highs++;
        if (highs[index] < highs[index - 1]) lower_highs++;
        if (lows[index] > lows[index - 1]) higher_lows++;
        if (lows[index] < lows[index - 1]) lower_lows++;
    }
    if (higher_highs >= 3 && higher_lows >= 2) return 'HH/HL';
    if (lower_highs >= 3 && lower_lows >= 2) return 'LH/LL';
    return 'mixed';
};

const round = (value: number, digits = 4): number => {
    if (!finite(value)) return value;
    const factor = Math.pow(10, digits);
    return Math.round(value * factor) / factor;
};

const toMillis = (epoch: number): number => (epoch > 1e12 ? epoch : epoch * 1000);

type EvaluateInput = {
    symbol: string;
    market_name: string;
    contract: ResetContractType;
    prices: number[];
    last_epoch: number | null;
    now: number;
};

/**
 * Evaluates one contract type on one market. The returned evaluation always
 * carries its reasons, so a rejected market still explains itself.
 */
export const evaluateResetMarket = (input: EvaluateInput): ResetEvaluation => {
    const direction: ResetDirection = input.contract === 'RESETCALL' ? 'up' : 'down';
    const prices = input.prices.filter(finite).slice(-RESET_HISTORY_TICKS);
    const samples = prices.length;
    const last_epoch_ms = input.last_epoch === null ? null : toMillis(input.last_epoch);
    const stale = last_epoch_ms === null || input.now - last_epoch_ms > RESET_STALE_MS;
    const base = {
        symbol: input.symbol,
        market_name: input.market_name,
        contract: input.contract,
        direction,
        samples,
        last_epoch: input.last_epoch,
        stale,
        signal_id: `${input.symbol}:${input.contract}:${input.last_epoch ?? 0}`,
    };

    if (samples < RESET_MIN_SAMPLES) {
        return {
            ...base,
            confidence: 0,
            decision: 'reject',
            checks: [],
            reasons: [`Only ${samples} live ticks are available; ${RESET_MIN_SAMPLES} are required.`],
            indicators: null,
        };
    }
    if (stale) {
        return {
            ...base,
            confidence: 0,
            decision: 'reject',
            checks: [],
            reasons: ['The newest tick is stale, so no entry can be validated.'],
            indicators: null,
        };
    }

    const price = prices[samples - 1];
    const prev_price = prices[samples - 2];
    const ema5 = emaSeries(prices, 5).slice(-1)[0] ?? NaN;
    const ema13 = emaSeries(prices, 13).slice(-1)[0] ?? NaN;
    const rsi7 = rsiLast(prices, 7);
    const macd = macdLast(prices);
    const atr7 = atrLast(prices, 7);
    const adx = adxLast(prices, 7);
    const structure = structureLast(prices);

    const recent = prices.slice(-25);
    const recent_high = Math.max(...recent);
    const recent_low = Math.min(...recent);
    const last8 = prices.slice(-8);
    const pull_low = Math.min(...last8);
    const pull_high = Math.max(...last8);
    // Continuation: the newest tick closes beyond the three ticks before it.
    const continuation_ref = prices.slice(-4, -1);
    const continuation = direction === 'up'
        ? price > prev_price && price > Math.max(...continuation_ref)
        : price < prev_price && price < Math.min(...continuation_ref);
    const retracement = direction === 'up'
        ? recent_high - pull_low >= atr7 * 0.6 && price > ema13
        : pull_high - recent_low >= atr7 * 0.6 && price < ema13;

    const indicators: ResetIndicators = {
        price: round(price),
        prev_price: round(prev_price),
        ema5: round(ema5),
        ema13: round(ema13),
        rsi7: round(rsi7, 2),
        macd: round(macd.macd),
        macd_signal: round(macd.signal),
        macd_hist: round(macd.hist),
        macd_hist_prev: round(macd.prev_hist),
        atr7: round(atr7),
        adx7: round(adx.adx, 2),
        plus_di: round(adx.plus_di, 2),
        minus_di: round(adx.minus_di, 2),
        structure,
        retracement,
        continuation,
        samples,
    };

    const bullish = direction === 'up';
    const checks: ResetCheck[] = [];
    const reasons: string[] = [];

    let ema_score = 0;
    if (bullish ? ema5 > ema13 && price > ema13 : ema5 < ema13 && price < ema13) ema_score = 1;
    else if (bullish ? ema5 > ema13 : ema5 < ema13) ema_score = 0.5;
    checks.push({
        key: 'ema',
        label: 'EMA5 / EMA13',
        weight: 25,
        score: ema_score,
        detail: bullish
            ? `EMA5 ${indicators.ema5} ${ema5 > ema13 ? '>' : '<'} EMA13 ${indicators.ema13} · price ${
                  price > ema13 ? 'above' : 'below'
              } EMA13`
            : `EMA5 ${indicators.ema5} ${ema5 < ema13 ? '<' : '>'} EMA13 ${indicators.ema13} · price ${
                  price < ema13 ? 'below' : 'above'
              } EMA13`,
    });
    if (ema_score < 0.5) reasons.push(`The EMA trend is not ${bullish ? 'bullish' : 'bearish'}.`);

    let rsi_score = 0.15;
    if (bullish) {
        if (rsi7 >= 52 && rsi7 <= 70) rsi_score = 1;
        else if (rsi7 >= 45 && rsi7 < 52) rsi_score = 0.6;
        else if (rsi7 > 70 && rsi7 <= 75) rsi_score = 0.5;
    } else if (rsi7 >= 30 && rsi7 <= 48) rsi_score = 1;
    else if (rsi7 > 48 && rsi7 <= 55) rsi_score = 0.6;
    else if (rsi7 >= 25 && rsi7 < 30) rsi_score = 0.5;
    checks.push({
        key: 'rsi',
        label: 'RSI7',
        weight: 20,
        score: rsi_score,
        detail: `RSI7 ${indicators.rsi7} · ${
            bullish ? 'wants 52–70 bullish room' : 'wants 30–48 bearish room'
        }`,
    });
    if (rsi_score < 0.5) reasons.push(`RSI7 ${indicators.rsi7} is outside the ${bullish ? 'bullish' : 'bearish'} band.`);

    let macd_score = 0.05;
    if (bullish ? macd.macd > macd.signal : macd.macd < macd.signal) {
        const expanding = bullish ? macd.hist > macd.prev_hist : macd.hist < macd.prev_hist;
        macd_score = expanding ? 1 : 0.65;
    }
    checks.push({
        key: 'macd',
        label: 'MACD (5,13,4)',
        weight: 20,
        score: macd_score,
        detail: `MACD ${indicators.macd} ${bullish ? 'vs' : 'vs'} signal ${indicators.macd_signal} · histogram ${
            indicators.macd_hist
        } (${bullish ? 'expanding' : 'contracting'} ${indicators.macd_hist_prev})`,
    });
    if (macd_score < 0.5) reasons.push(`MACD is not confirming the ${bullish ? 'up' : 'down'} move yet.`);

    const di_match = bullish ? adx.plus_di > adx.minus_di : adx.minus_di > adx.plus_di;
    const trend_strength = clamp01((adx.adx - 15) / 15);
    const adx_score = (di_match ? 0.5 : 0) + trend_strength * 0.5;
    checks.push({
        key: 'adx',
        label: 'ADX7 / DI',
        weight: 15,
        score: adx_score,
        detail: `ADX7 ${indicators.adx7} · +DI ${indicators.plus_di} / -DI ${indicators.minus_di} · ${
            di_match ? `${bullish ? '+DI' : '-DI'} leads` : 'direction not confirmed'
        }`,
    });
    if (adx_score < 0.5) reasons.push('ADX7 does not show a strong enough directional trend.');

    const structure_match = bullish ? structure === 'HH/HL' : structure === 'LH/LL';
    const structure_opposite = bullish ? structure === 'LH/LL' : structure === 'HH/HL';
    const pa_score =
        (structure_match ? 0.6 : structure_opposite ? 0 : 0.2) +
        (retracement ? 0.2 : 0) +
        (continuation ? 0.2 : 0);
    checks.push({
        key: 'price_action',
        label: 'Price action',
        weight: 20,
        score: pa_score,
        detail: `${structure} · ${retracement ? 'retracement seen' : 'no retracement'} · ${
            continuation ? 'continuation confirmed' : 'continuation not confirmed'
        }`,
    });
    if (!retracement) reasons.push('No retracement leg preceded the continuation.');
    if (!continuation) reasons.push('Continuation is not confirmed on the newest tick.');
    if (structure_opposite) {
        reasons.push(`Swing structure ${structure} opposes a ${bullish ? 'Reset Call' : 'Reset Put'}.`);
    }

    const points = checks.reduce((sum, check) => sum + check.weight * check.score, 0);
    const confidence = Math.round(Math.min(100, Math.max(0, points)));
    const decision: ResetDecision =
        confidence >= RESET_EXECUTE_CONFIDENCE
            ? 'execute'
            : confidence >= RESET_WAIT_CONFIDENCE
              ? 'wait'
              : 'reject';

    return {
        ...base,
        confidence,
        decision,
        checks,
        reasons,
        indicators,
    };
};
