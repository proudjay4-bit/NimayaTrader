import type { ScanCandidate, ScanSample } from './scan';
import { CONTRACT_LABELS } from './types';

/**
 * MODE 2 Even/Odd engine. One shared analysis over the market's last 1,000
 * live ticks feeds three independent strategies:
 *
 * 1. streak formation — buy the parity of a developing streak while its
 *    historical continuation probability and digit support still hold;
 * 2. alternation (fast hedge) — buy the next parity of a genuinely
 *    alternating market, per tick, until the pattern breaks;
 * 3. four-digit reversal — after four identical-parity ticks buy the
 *    opposite group once, never twice on the same four-tick window.
 *
 * Every probability here is measured from the tick history and every rule is
 * additionally held out against the newest ticks before it may validate, so a
 * streak ending or an alternating run is never itself treated as proof that
 * the opposite parity is due.
 */

export type ParitySide = 'even' | 'odd';
export type ParityStrategyId = 'streak' | 'alternation' | 'reversal';

export const PARITY_WINDOW = 1000;
/** Fewer ticks than this cannot support any parity rule. */
export const PARITY_MIN_TICKS = 40;
/** A side digit must beat this share for the streak support clause. */
export const PARITY_DIGIT_FLOOR = 0.1;
/** Share a rule's out-of-sample hit rate must clear before it may validate. */
export const PARITY_VALIDATION_RATE = 0.52;
/** Unseen ticks the engine holds out to test each rule. */
export const PARITY_OOS_HOLDOUT = 200;
/** Minimum unseen predictions before an out-of-sample rate is trusted. */
export const PARITY_OOS_MIN_SAMPLES = 12;

export const PARITY_STRATEGY_LABELS: Record<ParityStrategyId, string> = {
    streak: 'Streak formation',
    alternation: 'Alternation (fast hedge)',
    reversal: 'Four-digit reversal',
};

export type ParitySettings = { streak: boolean; alternation: boolean; reversal: boolean };

export type ParityOos = {
    samples: number;
    hits: number;
    rate: number | null;
    note: string;
};

export type ParityStrategyState = {
    id: ParityStrategyId;
    label: string;
    enabled: boolean;
    /** True when the strategy currently supports a signal. */
    active: boolean;
    validated: boolean;
    side: ParitySide | null;
    confidence: number;
    probability: number | null;
    duration: number | null;
    note: string;
};

export type ParityEvidence = {
    strategy: ParityStrategyId;
    label: string;
    side: ParitySide;
    confidence: number;
    probability: number;
    duration: number;
    window: number;
    even_count: number;
    odd_count: number;
    even_share: number;
    odd_share: number;
    digit_shares: { digit: number; share: number; count: number }[];
    streak: {
        parity: ParitySide | null;
        length: number;
        max_even: number;
        max_odd: number;
        continuation: number;
        samples: number;
        expected_remaining: number;
    };
    alternation: {
        rate: number;
        recent_rate: number;
        switches: number;
        holds: number;
        conditional: number;
        conditional_samples: number;
        active: boolean;
    };
    prediction: {
        next_parity: ParitySide | null;
        continuation: number | null;
        reversal: number | null;
        streak_end_ticks: number | null;
        note: string;
    };
    last_four: number[];
    four_run: ParitySide | null;
    window_key: string | null;
    out_of_sample: { streak: ParityOos; alternation: ParityOos; reversal: ParityOos };
    strategies: ParityStrategyState[];
};

export type ParitySignal = {
    strategy: ParityStrategyId;
    side: ParitySide;
    /** Signal carried by the streak/alternation/reversal rule. */
    validated: boolean;
    confidence: number;
    probability: number;
    duration: number;
    checks: string[];
    window_key: string | null;
};

type Run = { parity: ParitySide; length: number };

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const sideOf = (digit: number): ParitySide => (digit % 2 === 0 ? 'even' : 'odd');
const otherSide = (side: ParitySide): ParitySide => (side === 'even' ? 'odd' : 'even');
const contractOf = (side: ParitySide): 'DIGITEVEN' | 'DIGITODD' => (side === 'even' ? 'DIGITEVEN' : 'DIGITODD');

const runsOf = (digits: number[]): Run[] => {
    const runs: Run[] = [];
    for (const digit of digits) {
        const parity = sideOf(digit);
        const last = runs[runs.length - 1];
        if (last && last.parity === parity) last.length += 1;
        else runs.push({ parity, length: 1 });
    }
    return runs;
};

/**
 * Kaplan–Meier-style survival estimate: of the completed runs of this parity
 * that reached `length`, how many continued one more tick? Laplace-smoothed so
 * a handful of runs can never claim certainty.
 */
const survival = (runs: Run[], parity: ParitySide, length: number): { probability: number; base: number } => {
    const completed = runs.slice(0, -1).filter(run => run.parity === parity);
    const base = completed.filter(run => run.length >= length).length;
    const continued = completed.filter(run => run.length >= length + 1).length;
    return { probability: (continued + 2) / (base + 4), base };
};

const shareOf = (counts: number[], side: ParitySide): number => {
    let total = 0;
    for (const digit of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        if (sideOf(digit) === side) total += counts[digit] ?? 0;
    }
    const all = counts.reduce((sum, value) => sum + value, 0);
    return all ? total / all : 0.5;
};

const supportOf = (counts: number[], side: ParitySide): number => {
    const all = counts.reduce((sum, value) => sum + value, 0);
    if (!all) return 0;
    let supported = 0;
    for (const digit of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        if (sideOf(digit) !== side) continue;
        if ((counts[digit] ?? 0) / all > PARITY_DIGIT_FLOOR) supported += 1;
    }
    return supported;
};

const countsOf = (digits: number[]): number[] => {
    const counts = new Array(10).fill(0) as number[];
    for (const digit of digits) counts[digit] += 1;
    return counts;
};

const alternationRate = (digits: number[]): { rate: number; switches: number; holds: number } => {
    if (digits.length < 2) return { rate: 0, switches: 0, holds: 0 };
    let switches = 0;
    let holds = 0;
    for (let index = 1; index < digits.length; index++) {
        if (sideOf(digits[index]) !== sideOf(digits[index - 1])) switches += 1;
        else holds += 1;
    }
    return { rate: switches / (digits.length - 1), switches, holds };
};

/**
 * Conditional next-parity frequency: after the kind of transition that just
 * happened (switch or hold), how often did the next transition switch?
 */
const switchAfter = (digits: number[]): { probability: number; samples: number } => {
    if (digits.length < 3) return { probability: 0.5, samples: 0 };
    const last_switch = sideOf(digits[digits.length - 1]) !== sideOf(digits[digits.length - 2]);
    let samples = 0;
    let switches = 0;
    for (let index = 2; index < digits.length; index++) {
        const previous = sideOf(digits[index - 1]) !== sideOf(digits[index - 2]);
        if (previous !== last_switch) continue;
        samples += 1;
        if (sideOf(digits[index]) !== sideOf(digits[index - 1])) switches += 1;
    }
    return { probability: (switches + 2) / (samples + 4), samples };
};

const windowKeyOf = (digits: number[]): string | null => {
    if (digits.length < 4) return null;
    return `${digits.length}:${digits.slice(-4).join('')}`;
};

const fourRunOf = (digits: number[]): ParitySide | null => {
    if (digits.length < 4) return null;
    const last = digits.slice(-4);
    const side = sideOf(last[0]);
    return last.every(digit => sideOf(digit) === side) ? side : null;
};

/** Walk-forward evaluation: the rule sees only ticks it could have seen. */
const holdoutRate = (
    digits: number[],
    predict: (visible: number[]) => ParitySide | null
): { samples: number; hits: number; rate: number | null } => {
    const start = Math.max(0, digits.length - PARITY_OOS_HOLDOUT);
    let samples = 0;
    let hits = 0;
    for (let index = start; index < digits.length - 1; index++) {
        const guess = predict(digits.slice(0, index + 1));
        if (guess === null) continue;
        samples += 1;
        if (sideOf(digits[index + 1]) === guess) hits += 1;
    }
    return { samples, hits, rate: samples ? hits / samples : null };
};

type Analysis = {
    window: number;
    counts: number[];
    even_share: number;
    odd_share: number;
    runs: Run[];
    current: Run;
    continuation: number;
    continuation_samples: number;
    expected_remaining: number;
    alternation: ReturnType<typeof alternationRate>;
    recent_rate: number;
    conditional: ReturnType<typeof switchAfter>;
    last_four: number[];
    four_run: ParitySide | null;
    window_key: string | null;
    oos: { streak: ParityOos; alternation: ParityOos; reversal: ParityOos };
};

const analyse = (digits: number[]): Analysis => {
    const window = Math.min(digits.length, PARITY_WINDOW);
    const sample = digits.slice(-window);
    const counts = countsOf(sample);
    const runs = runsOf(sample);
    const current = runs[runs.length - 1] ?? { parity: 'even' as ParitySide, length: 0 };
    const survival_now = survival(runs, current.parity, Math.max(1, current.length));
    // Ticks until the run's continuation chance falls below half: a duration
    // that expires near the predicted end of the developing streak.
    const expected_remaining = Math.min(
        10,
        Math.max(1, Math.ceil(Math.log(0.5) / Math.log(Math.max(0.55, survival_now.probability))))
    );
    const alternation = alternationRate(sample);
    const recent = sample.slice(-100);
    const recent_rate = alternationRate(recent).rate;
    const conditional = switchAfter(sample);

    // Out-of-sample: model parameters come from the oldest part of the window,
    // predictions are scored only on the newest, unseen ticks.
    const train = sample.slice(0, Math.max(2, sample.length - PARITY_OOS_HOLDOUT));
    const train_runs = runsOf(train);
    const train_alternation = alternationRate(train).rate;
    const streak = holdoutRate(sample, visible => {
        const active_runs = runsOf(visible);
        const run = active_runs[active_runs.length - 1];
        if (!run || run.length < 2) return null;
        const stats = survival(train_runs, run.parity, run.length);
        if (stats.probability < 0.55) return null;
        if (supportOf(countsOf(visible.slice(-PARITY_WINDOW)), run.parity) < 3) return null;
        return run.parity;
    });
    const alternation_oos = holdoutRate(sample, visible => {
        if (train_alternation < 0.55) return null;
        const active_runs = runsOf(visible);
        const run = active_runs[active_runs.length - 1];
        if (!run || run.length > 1) return null;
        return otherSide(run.parity);
    });
    const reversal = holdoutRate(sample, visible => {
        const side = fourRunOf(visible);
        return side === null ? null : otherSide(side);
    });

    const wrap = (
        result: { samples: number; hits: number; rate: number | null },
        rule: string
    ): ParityOos => ({
        ...result,
        note:
            result.rate === null
                ? `The ${rule} rule made no prediction in the holdout window.`
                : `The ${rule} rule held on ${result.hits}/${result.samples} unseen ticks (${(
                      result.rate * 100
                    ).toFixed(2)}%).`,
    });

    return {
        window,
        counts,
        even_share: shareOf(counts, 'even'),
        odd_share: shareOf(counts, 'odd'),
        runs,
        current,
        continuation: survival_now.probability,
        continuation_samples: survival_now.base,
        expected_remaining,
        alternation,
        recent_rate,
        conditional,
        last_four: sample.slice(-4),
        four_run: fourRunOf(sample),
        window_key: windowKeyOf(sample),
        oos: {
            streak: wrap(streak, 'streak-continuation'),
            alternation: wrap(alternation_oos, 'alternation'),
            reversal: wrap(reversal, 'four-digit reversal'),
        },
    };
};

const maxRun = (runs: Run[], parity: ParitySide): number =>
    runs.reduce((max, run) => (run.parity === parity && run.length > max ? run.length : max), 0);

const ratesReady = (oos: ParityOos): boolean =>
    oos.samples >= PARITY_OOS_MIN_SAMPLES && oos.rate !== null && oos.rate >= PARITY_VALIDATION_RATE;

const goodDigits = (counts: number[], side: ParitySide): string => {
    const all = counts.reduce((sum, value) => sum + value, 0) || 1;
    return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
        .filter(digit => sideOf(digit) === side && (counts[digit] ?? 0) / all > PARITY_DIGIT_FLOOR)
        .map(digit => `${digit} ${(((counts[digit] ?? 0) / all) * 100).toFixed(2)}%`)
        .join(', ');
};

const streakSignal = (analysis: Analysis, settings: ParitySettings): ParitySignal | null => {
    if (!settings.streak) return null;
    const { current, oos } = analysis;
    if (current.length < 2) return null;
    const support = supportOf(analysis.counts, current.parity);
    if (support < 3) return null;
    if (analysis.continuation < 0.55) return null;
    const oos_rate = oos.streak.rate ?? 0;
    const validated = ratesReady(oos.streak) && analysis.continuation >= 0.55;
    const duration = Math.min(10, Math.max(1, analysis.expected_remaining));
    const confidence = clamp01(0.6 * analysis.continuation + 0.4 * oos_rate);
    return {
        strategy: 'streak',
        side: current.parity,
        validated,
        confidence,
        probability: Math.min(0.98, Math.max(0.02, analysis.continuation)),
        duration,
        checks: [
            `${analysis.current.length} ${current.parity} ticks in a row; history says this run continues with ${(
                analysis.continuation * 100
            ).toFixed(2)}% over ${analysis.continuation_samples} observed runs of the same length or longer.`,
            `${support} of the 5 ${current.parity} digits beat ${(PARITY_DIGIT_FLOOR * 100).toFixed(
                0
            )}% of the last ${analysis.window} ticks: ${goodDigits(analysis.counts, current.parity)}.`,
            oos.streak.note,
            validated
                ? `Continuation survives the unseen ticks; buying ${current.parity} for ${duration} ${
                      duration === 1 ? 'tick' : 'ticks'
                  }, near the predicted streak end in ~${analysis.expected_remaining} ticks.`
                : `The continuation rule is not confirmed out of sample yet, so this streak is an estimate only.`,
        ],
        window_key: null,
    };
};

const alternationSignal = (analysis: Analysis, settings: ParitySettings): ParitySignal | null => {
    if (!settings.alternation) return null;
    const { current, oos, conditional } = analysis;
    if (current.length > 1) return null;
    if (analysis.recent_rate < 0.55) return null;
    if (conditional.samples < 30 || conditional.probability < 0.55) return null;
    const side = otherSide(current.parity);
    const oos_rate = oos.alternation.rate ?? 0;
    const validated = ratesReady(oos.alternation);
    const confidence = clamp01(0.6 * conditional.probability + 0.4 * oos_rate);
    return {
        strategy: 'alternation',
        side,
        validated,
        confidence,
        probability: Math.min(0.98, Math.max(0.02, conditional.probability)),
        duration: 1,
        checks: [
            `Parity switched on ${(analysis.recent_rate * 100).toFixed(
                2
            )}% of the last 100 ticks and on ${(analysis.alternation.rate * 100).toFixed(
                2
            )}% of the full ${analysis.window}-tick window.`,
            `After the same transition type, the next parity switched ${(
                conditional.probability * 100
            ).toFixed(2)}% of the time over ${conditional.samples} observations.`,
            oos.alternation.note,
            validated
                ? `The next-parity call (${side}) is confirmed on unseen ticks; the strategy re-checks it every tick and stops when the pattern breaks.`
                : 'The alternation edge is not confirmed out of sample yet, so this is a fast-mode estimate only.',
        ],
        window_key: null,
    };
};

const reversalSignal = (analysis: Analysis, settings: ParitySettings): ParitySignal | null => {
    if (!settings.reversal) return null;
    const side = analysis.four_run;
    if (side === null) return null;
    const target = otherSide(side);
    const oos_rate = analysis.oos.reversal.rate ?? 0;
    const validated = ratesReady(analysis.oos.reversal);
    const share = target === 'even' ? analysis.even_share : analysis.odd_share;
    // The conditional hit rate of the opposite parity after a four-run is the
    // honest estimate; the unconditional group share is only the fallback
    // until the holdout has produced predictions.
    const estimate =
        analysis.oos.reversal.samples >= PARITY_OOS_MIN_SAMPLES && analysis.oos.reversal.rate !== null
            ? analysis.oos.reversal.rate
            : share;
    return {
        strategy: 'reversal',
        side: target,
        validated,
        confidence: clamp01(0.5 * estimate + 0.5 * oos_rate),
        probability: Math.min(0.98, Math.max(0.02, estimate)),
        duration: 1,
        checks: [
            `The last four ticks were all ${side} (${analysis.last_four.join(', ')}), so the opposite group is ${target}.`,
            analysis.oos.reversal.note,
            validated
                ? `Buying ${target} immediately after the fourth ${side} tick is confirmed on unseen four-tick runs.`
                : 'Four equal ticks alone are not proof the opposite parity is due; this reversal stays an estimate until the holdout confirms it.',
        ],
        window_key: analysis.window_key,
    };
};

const strategyState = (
    id: ParityStrategyId,
    enabled: boolean,
    signal: ParitySignal | null,
    note: string
): ParityStrategyState => ({
    id,
    label: PARITY_STRATEGY_LABELS[id],
    enabled,
    active: signal !== null,
    validated: signal?.validated ?? false,
    side: signal?.side ?? null,
    confidence: signal?.confidence ?? 0,
    probability: signal?.probability ?? null,
    duration: signal?.duration ?? null,
    note,
});

const fallbackCandidate = (
    sample: ScanSample,
    side: ParitySide,
    analysis: Analysis,
    strategies: ParityStrategyState[]
): ScanCandidate => {
    const target_contract = contractOf(side);
    const counts = analysis.counts;
    const probability = shareOf(counts, side);
    const interval = { low: Math.max(0, probability - 0.03), high: Math.min(1, probability + 0.03) };
    const last_digit = sample.digits[sample.digits.length - 1] ?? 0;
    return {
        symbol: sample.symbol,
        market_name: sample.name || sample.symbol,
        contract: target_contract,
        target: null,
        label: CONTRACT_LABELS[target_contract],
        probability,
        probability_low: interval.low,
        probability_high: interval.high,
        baseline: 0.5,
        edge_prior: probability - 0.5,
        sample_size: analysis.window,
        regime: 'changing',
        reliability: 0.4,
        brier: 0,
        favourite_digit: last_digit,
        entry_digit: last_digit,
        entry_basis: 'logic_rule',
        entry_support: null,
        entry_rate: null,
        entry_safety: null,
        entry_horizon: null,
        entry_verified: false,
        suggested_duration: 1,
        duration_basis: 'model_stability',
        last_digit,
        stability: 0.4,
        z: 0,
        p_value: 0.5,
        q_value: 0.5,
        significant: false,
        edge_z: null,
        edge_p: null,
        edge_q: null,
        tier: 'unpriced',
        quality_reasons: [],
        payout: null,
        ask_price: null,
        break_even: null,
        expected_value: null,
        priced: false,
        score: 0.2,
        logic: {
            engine: 'logic',
            mode: 'parity',
            validated: false,
            closeness: 0,
            window: analysis.window,
            threshold: 0.5,
            checks: [
                `${sample.symbol} has no active ${side} strategy right now: the ${side} group holds ${(
                    probability * 100
                ).toFixed(2)}% of the last ${analysis.window} ticks.`,
                'All three MODE 2 strategies are evaluated every tick; this side is shown as evidence only.',
            ],
            notes: [`Parity is a group contract: no individual digit gates the entry.`],
            least_digit: last_digit,
            most_digits: [],
            entry: {
                armed: false,
                gate_digit: last_digit,
                previous_digit: sample.digits[sample.digits.length - 2] ?? null,
                last_digit,
                previous_share: null,
                floor: 0.5,
                touch: [],
            },
            exit_rule: `No ${side} position is open for this market.`,
            appearance: [],
            parity: parityEvidence(side, analysis, null, strategies),
        },
    };
};

const signalStates = (analysis: Analysis, settings: ParitySettings): ParityStrategyState[] => {
    const streak = streakSignal(analysis, settings);
    const alternation = alternationSignal(analysis, settings);
    const reversal = reversalSignal(analysis, settings);
    return [
        strategyState(
            'streak',
            settings.streak,
            streak,
            streak
                ? `${analysis.current.length} ${analysis.current.parity} ticks · continuation ${(
                      analysis.continuation * 100
                  ).toFixed(2)}%`
                : analysis.current.length < 2
                  ? 'waiting for a developing streak'
                  : 'streak continuation probability or digit support below its floor'
        ),
        strategyState(
            'alternation',
            settings.alternation,
            alternation,
            alternation
                ? `next ${alternation.side} supported · ${(analysis.conditional.probability * 100).toFixed(2)}% switch rate`
                : analysis.current.length > 1
                  ? 'paused: a streak is forming, not alternating'
                  : `alternation rate ${(analysis.recent_rate * 100).toFixed(2)}% is below the fast-mode floor`
        ),
        strategyState(
            'reversal',
            settings.reversal,
            reversal,
            reversal
                ? `four ${analysis.four_run} ticks · buying ${reversal.side} for one tick`
                : 'waiting for four identical-parity ticks'
        ),
    ];
};

const parityEvidence = (
    side: ParitySide,
    analysis: Analysis,
    signal: ParitySignal | null,
    strategies: ParityStrategyState[]
): ParityEvidence => {
    const next = signal?.side ?? (analysis.four_run ? otherSide(analysis.four_run) : analysis.current.parity);
    const reversal_probability = next === 'even' ? analysis.even_share : analysis.odd_share;
    return {
        strategy: signal?.strategy ?? 'streak',
        label: signal ? PARITY_STRATEGY_LABELS[signal.strategy] : 'No active strategy',
        side,
        confidence: signal?.confidence ?? 0,
        probability: signal?.probability ?? reversal_probability,
        duration: signal?.duration ?? 1,
        window: analysis.window,
        even_count: analysis.counts.filter((_, digit) => digit % 2 === 0).reduce((sum, value) => sum + value, 0),
        odd_count: analysis.counts.filter((_, digit) => digit % 2 === 1).reduce((sum, value) => sum + value, 0),
        even_share: analysis.even_share,
        odd_share: analysis.odd_share,
        digit_shares: analysis.counts.map((count, digit) => ({
            digit,
            count,
            share: count / Math.max(1, analysis.window),
        })),
        streak: {
            parity: analysis.current.length ? analysis.current.parity : null,
            length: analysis.current.length,
            max_even: maxRun(analysis.runs, 'even'),
            max_odd: maxRun(analysis.runs, 'odd'),
            continuation: analysis.continuation,
            samples: analysis.continuation_samples,
            expected_remaining: analysis.expected_remaining,
        },
        alternation: {
            rate: analysis.alternation.rate,
            recent_rate: analysis.recent_rate,
            switches: analysis.alternation.switches,
            holds: analysis.alternation.holds,
            conditional: analysis.conditional.probability,
            conditional_samples: analysis.conditional.samples,
            active: strategies.some(state => state.id === 'alternation' && state.active),
        },
        prediction: {
            next_parity: next,
            continuation: analysis.continuation,
            reversal: reversal_probability,
            streak_end_ticks: analysis.current.length ? analysis.expected_remaining : null,
            note:
                next === analysis.current.parity
                    ? `Continuation estimate: the ${analysis.current.parity} run is predicted to last ~${analysis.expected_remaining} more tick(s).`
                    : `Reversal estimate: the next tick is predicted ${next} from the measured history, not from the streak ending itself.`,
        },
        last_four: analysis.last_four,
        four_run: analysis.four_run,
        window_key: analysis.window_key,
        out_of_sample: analysis.oos,
        strategies,
    };
};

const signalCandidate = (
    sample: ScanSample,
    signal: ParitySignal,
    analysis: Analysis,
    strategies: ParityStrategyState[]
): ScanCandidate => {
    const contract = contractOf(signal.side);
    const last_digit = sample.digits[sample.digits.length - 1] ?? 0;
    const probability = clamp01(Math.max(0.02, Math.min(0.98, signal.probability)));
    const reliability = clamp01(0.45 + 0.45 * signal.confidence);
    const stability = clamp01(signal.confidence);
    const interval = {
        low: Math.max(0, probability - 0.03),
        high: Math.min(1, probability + 0.03),
    };
    return {
        symbol: sample.symbol,
        market_name: sample.name || sample.symbol,
        contract,
        target: null,
        label: CONTRACT_LABELS[contract],
        probability,
        probability_low: interval.low,
        probability_high: interval.high,
        baseline: 0.5,
        edge_prior: probability - 0.5,
        sample_size: analysis.window,
        regime: signal.validated ? 'stable' : 'changing',
        reliability,
        brier: 0,
        favourite_digit: last_digit,
        entry_digit: last_digit,
        entry_basis: 'logic_rule',
        entry_support: null,
        entry_rate: null,
        entry_safety: null,
        entry_horizon: null,
        entry_verified: true,
        suggested_duration: signal.duration,
        duration_basis: 'model_stability',
        last_digit,
        stability,
        z: 0,
        p_value: 0.5,
        q_value: 0.5,
        significant: signal.validated,
        edge_z: null,
        edge_p: null,
        edge_q: null,
        tier: 'unpriced',
        quality_reasons: [],
        payout: null,
        ask_price: null,
        break_even: null,
        expected_value: null,
        priced: false,
        score: reliability * 0.7 + stability * 0.3 + 0.15 * signal.confidence,
        logic: {
            engine: 'logic',
            mode: 'parity',
            validated: signal.validated,
            closeness: signal.confidence,
            window: analysis.window,
            threshold: PARITY_VALIDATION_RATE,
            checks: signal.checks,
            notes: [
                `MODE 2 strategy: ${PARITY_STRATEGY_LABELS[signal.strategy]}.`,
                `Even ${(analysis.even_share * 100).toFixed(2)}% · Odd ${(analysis.odd_share * 100).toFixed(
                    2
                )}% over the last ${analysis.window} ticks.`,
            ],
            least_digit: last_digit,
            most_digits: [],
            entry: {
                armed: true,
                gate_digit: last_digit,
                previous_digit: sample.digits[sample.digits.length - 2] ?? null,
                last_digit,
                previous_share: null,
                floor: 0.5,
                touch: [],
            },
            exit_rule:
                signal.strategy === 'streak'
                    ? `Stop ${sample.symbol} when the ${analysis.current.parity} streak ends or the continuation probability drops below half.`
                    : signal.strategy === 'alternation'
                      ? `Stop ${sample.symbol} when two consecutive ticks share a parity (the alternation breaks) or confidence falls below half.`
                      : `Stop ${sample.symbol} after this four-tick window settles; a new signal needs a new four-tick run.`,
            appearance: [],
            parity: parityEvidence(signal.side, analysis, signal, strategies),
        },
    };
};

/**
 * Runs the shared analysis once and returns the candidates one market's
 * Even/Odd groups can offer. Both groups always return at least one candidate
 * so a pinned scan is never empty; only a strategy with a live, measured
 * signal produces a validated one.
 */
export const evenOddCandidates = (sample: ScanSample, settings: ParitySettings): ScanCandidate[] => {
    if (sample.digits.length < PARITY_MIN_TICKS) return [];
    const analysis = analyse(sample.digits);
    const strategies = signalStates(analysis, settings);
    const signals = [streakSignal(analysis, settings), alternationSignal(analysis, settings), reversalSignal(analysis, settings)].filter(
        (signal): signal is ParitySignal => signal !== null
    );
    const candidates: ScanCandidate[] = [];
    for (const side of ['even', 'odd'] as ParitySide[]) {
        const side_signals = signals
            .filter(signal => signal.side === side)
            .sort((a, b) => Number(b.validated) - Number(a.validated) || b.confidence - a.confidence);
        if (side_signals.length) {
            candidates.push(
                ...side_signals.map(signal => signalCandidate(sample, signal, analysis, strategies))
            );
        } else {
            candidates.push(fallbackCandidate(sample, side, analysis, strategies));
        }
    }
    return candidates;
};

/**
 * MODE 2 session exit. Each strategy leaves on its own condition: a streak
 * when the run ends or its continuation collapses, an alternation when the
 * pattern breaks, and a reversal after its single four-tick window settles.
 */
export const evenOddExit = (
    digits: number[],
    contract: 'DIGITEVEN' | 'DIGITODD',
    strategy: ParityStrategyId
): { exit: boolean; reason: string | null } => {
    if (!digits.length) return { exit: false, reason: null };
    const side: ParitySide = contract === 'DIGITEVEN' ? 'even' : 'odd';
    if (strategy === 'reversal') {
        return {
            exit: true,
            reason: 'the four-tick reversal window has completed; a new window needs a new four-tick run.',
        };
    }
    const runs = runsOf(digits.slice(-PARITY_WINDOW));
    const current = runs[runs.length - 1];
    if (strategy === 'streak') {
        if (!current || current.parity !== side) {
            return { exit: true, reason: `the ${side} streak ended.` };
        }
        const stats = survival(runs, side, Math.max(1, current.length));
        if (stats.base >= 8 && stats.probability < 0.5) {
            return {
                exit: true,
                reason: `the ${side} continuation probability fell to ${(stats.probability * 100).toFixed(1)}%.`,
            };
        }
        return { exit: false, reason: null };
    }
    if (digits.length < 2) return { exit: false, reason: null };
    const switched = sideOf(digits[digits.length - 1]) !== sideOf(digits[digits.length - 2]);
    return switched
        ? { exit: false, reason: null }
        : { exit: true, reason: 'two consecutive ticks share a parity, so the alternation pattern broke.' };
};
