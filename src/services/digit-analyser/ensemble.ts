import { buildReversionDistribution } from './mean-reversion';
import { bhAdjust, proportionTest } from './stat-engine';
import { clamp01, countDigits, tail, wilsonInterval } from './stats';
 
/**
 * Hidden multi-model ensemble. Every model returns a probability distribution
 * over the next digit; weights come from chronological out-of-sample scoring,
 * never from hand-set confidence. The UI never sees model names or weights.
 */
 
export const ENSEMBLE_MODEL_IDS = [
    'bayesian',
    'markov',
    'frequency',
    'ewma',
    'pattern',
    'reversion',
    'parity',
] as const;
export type EnsembleModelId = (typeof ENSEMBLE_MODEL_IDS)[number];
 
/** Ticks used as the current-behaviour window for the forecast. */
export const ENSEMBLE_BASE_SAMPLES = 200;
 
/** Ticks kept for structure, pattern and volatility work. */
export const ENSEMBLE_HISTORY_LIMIT = 1000;
 
/** Ticks the ensemble needs before any contract can be evaluated. */
export const ENSEMBLE_MIN_SAMPLES = ENSEMBLE_BASE_SAMPLES;
 
/**
 * Models that only describe how often a digit appeared. A digit is not more
 * likely just because it led the last window, so their combined weight is
 * capped and the surplus goes to the conditional models.
 */
export const DESCRIPTIVE_MODELS: EnsembleModelId[] = ['frequency', 'ewma'];
const DESCRIPTIVE_CAP = 0.4;
 
export type RegimeLabel = 'stable' | 'changing' | 'high_variability' | 'low_variability' | 'unreliable';
 
export const REGIME_LABELS: Record<RegimeLabel, string> = {
    stable: 'Stable',
    changing: 'Changing',
    high_variability: 'High variability',
    low_variability: 'Low variability',
    unreliable: 'Unreliable data',
};
 
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
 
/** Brier score of the uniform distribution for a ten-class one-hot outcome. */
export const UNIFORM_BRIER = 0.9;
export const UNIFORM_LOG_LOSS = Math.log(10);
 
export const uniformDistribution = (): number[] => DIGITS.map(() => 0.1);
 
export const normalizeDistribution = (values: number[]): number[] => {
    const safe = DIGITS.map(digit => {
        const value = Number(values[digit]);
        return Number.isFinite(value) && value > 0 ? value : 0;
    });
    const total = safe.reduce((sum, value) => sum + value, 0);
    if (!(total > 0)) return uniformDistribution();
    return safe.map(value => value / total);
};
 
export const argmaxDigit = (distribution: number[]): number => {
    let best = 0;
    for (let digit = 1; digit < distribution.length; digit++) {
        if (distribution[digit] > distribution[best]) best = digit;
    }
    return best;
};
 
const smooth = (counts: number[], alpha: number): number[] => {
    const total = counts.reduce((sum, value) => sum + value, 0);
    const denominator = total + alpha * counts.length;
    return counts.map(count => (count + alpha) / denominator);
};
 
/** Recency-weighted counts; half-life in observations. */
const decayedCounts = (sample: number[], half_life: number): number[] => {
    const counts = new Array(10).fill(0);
    const size = sample.length;
    for (let index = 0; index < size; index++) {
        const weight = Math.pow(0.5, (size - 1 - index) / half_life);
        counts[sample[index]] += weight;
    }
    return counts;
};
 
const bayesianDistribution = (history: number[]): number[] | null => {
    if (history.length < 20) return null;
    // The forecast is anchored on the latest 200 ticks; older ticks only reach
    // the ensemble through the structural models.
    const sample = tail(history, ENSEMBLE_BASE_SAMPLES);
    // Dirichlet prior with a long half-life: recent ticks sway the posterior,
    // but a 200-tick window cannot produce extreme probabilities.
    return smooth(decayedCounts(sample, 140), 0.5);
};
 
const markovDistribution = (history: number[]): number[] | null => {
    if (history.length < 40) return null;
    const sample = tail(history, ENSEMBLE_HISTORY_LIMIT);
    const last = sample[sample.length - 1];
    const counts = new Array(10).fill(0);
    for (let index = 1; index < sample.length; index++) {
        if (sample[index - 1] === last) counts[sample[index]] += 1;
    }
    const first_order = smooth(counts, 0.6);
 
    // Second order only when the pair has real support; otherwise it is noise.
    if (sample.length < 600 || sample.length < 2) return first_order;
    const key = sample[sample.length - 2] * 10 + last;
    const pair = new Array(10).fill(0);
    let pair_support = 0;
    for (let index = 2; index < sample.length; index++) {
        if (sample[index - 2] * 10 + sample[index - 1] === key) {
            pair[sample[index]] += 1;
            pair_support += 1;
        }
    }
    if (pair_support < 40) return first_order;
    const second_order = smooth(pair, 0.6);
    const blend = Math.min(0.45, pair_support / 250);
    return normalizeDistribution(first_order.map((value, digit) => value * (1 - blend) + second_order[digit] * blend));
};
 
const FREQUENCY_WINDOWS = [50, 100, 200];
 
const frequencyDistribution = (history: number[]): number[] | null => {
    if (history.length < 30) return null;
    const usable = FREQUENCY_WINDOWS.filter(window => history.length >= Math.min(window, 100));
    if (!usable.length) return smooth(countDigits(history), 1);
    const shares = usable.map(window => smooth(countDigits(tail(history, window)), 1));
    return normalizeDistribution(
        DIGITS.map(digit => shares.reduce((sum, share) => sum + share[digit], 0) / shares.length)
    );
};
 
const ewmaDistribution = (history: number[]): number[] | null => {
    if (history.length < 40) return null;
    const sample = tail(history, ENSEMBLE_BASE_SAMPLES);
    return smooth(decayedCounts(sample, 60), 0.5);
};
 
const patternDistribution = (history: number[]): number[] | null => {
    if (history.length < 250) return null;
    const sample = tail(history, ENSEMBLE_HISTORY_LIMIT);
    for (const length of [3, 2]) {
        if (sample.length <= length + 20) continue;
        let key = 0;
        for (let offset = length; offset > 0; offset--) key = key * 10 + sample[sample.length - offset];
        const counts = new Array(10).fill(0);
        let support = 0;
        for (let index = length; index < sample.length; index++) {
            let candidate = 0;
            for (let offset = length; offset > 0; offset--) candidate = candidate * 10 + sample[index - offset];
            if (candidate === key) {
                counts[sample[index]] += 1;
                support += 1;
            }
        }
        if (support >= 30) {
            // A pattern seen only a few dozen times is weak evidence: shrink it
            // toward uniform before it reaches the ensemble.
            const strength = Math.min(1, support / 120);
            const conditional = smooth(counts, 1);
            return normalizeDistribution(conditional.map(value => value * strength + 0.1 * (1 - strength)));
        }
    }
    return null;
};
 
/**
 * Parity of the next tick: when the last digit was even, how often the next
 * one was even too. This is the only model that speaks directly to the Even
 * and Odd contracts, so the parity split also distributes its mass inside each
 * group by recent digit shares.
 */
const parityDistribution = (history: number[]): number[] | null => {
    if (history.length < 40) return null;
    const sample = tail(history, ENSEMBLE_HISTORY_LIMIT);
    const current = sample[sample.length - 1] % 2;
    let even_hits = 0;
    let total = 0;
    for (let index = 1; index < sample.length; index++) {
        if (sample[index - 1] % 2 !== current) continue;
        total += 1;
        if (sample[index] % 2 === 0) even_hits += 1;
    }
    // A Beta prior worth ten even and ten odd observations stops a thin parity
    // row from claiming a strong next-tick bias.
    const p_even = (even_hits + 10) / (total + 20);
    const inside = smooth(decayedCounts(tail(sample, ENSEMBLE_BASE_SAMPLES), 120), 0.5);
    const even_weight = [0, 2, 4, 6, 8].reduce((sum, digit) => sum + inside[digit], 0);
    const odd_weight = 1 - even_weight;
    const split = (digit: number, mass: number, group_mass: number): number =>
        (mass * (group_mass > 0 ? inside[digit] / group_mass : 0.2));
    return DIGITS.map(digit =>
        digit % 2 === 0 ? split(digit, p_even, even_weight) : split(digit, 1 - p_even, odd_weight)
    );
};

const PREDICTORS: Record<EnsembleModelId, (history: number[]) => number[] | null> = {
    bayesian: bayesianDistribution,
    markov: markovDistribution,
    frequency: frequencyDistribution,
    ewma: ewmaDistribution,
    pattern: patternDistribution,
    reversion: history => (history.length < 40 ? null : buildReversionDistribution(history)),
    parity: parityDistribution,
};
 
/**
 * Blend the model distributions with fixed weights. Replay uses this so the
 * weights come from history before the replayed ticks, never from them.
 */
export const predictWithWeights = (
    history: number[],
    weights: Record<EnsembleModelId, number>
): number[] => {
    const mixed = new Array(10).fill(0);
    let total = 0;
    for (const id of ENSEMBLE_MODEL_IDS) {
        const weight = Number(weights[id]);
        if (!(weight > 0)) continue;
        const distribution = PREDICTORS[id](history);
        if (!distribution) continue;
        total += weight;
        for (let digit = 0; digit < 10; digit++) mixed[digit] += distribution[digit] * weight;
    }
    return total > 0 ? normalizeDistribution(mixed) : uniformDistribution();
};
 
const REGIME_TRUST: Record<RegimeLabel, Record<EnsembleModelId, number>> = {
    stable: { bayesian: 1, markov: 1, frequency: 0.9, ewma: 0.9, pattern: 1, reversion: 0.7, parity: 0.9 },
    changing: { bayesian: 0.8, markov: 0.9, frequency: 0.6, ewma: 1.2, pattern: 1.1, reversion: 0.4, parity: 1.1 },
    high_variability: { bayesian: 1, markov: 0.7, frequency: 0.6, ewma: 0.9, pattern: 0.5, reversion: 0.5, parity: 0.6 },
    low_variability: { bayesian: 0.8, markov: 0.5, frequency: 0.5, ewma: 0.5, pattern: 0.3, reversion: 0.6, parity: 0.4 },
    unreliable: { bayesian: 0.4, markov: 0.4, frequency: 0.4, ewma: 0.4, pattern: 0.4, reversion: 0.4, parity: 0.4 },
};
 
const REGIME_RELIABILITY = {
    stable: 1,
    changing: 0.75,
    high_variability: 0.55,
    low_variability: 0.9,
    unreliable: 0,
} as const;
 
export type RegimeReport = {
    label: RegimeLabel;
    entropy: number;
    divergence: number;
    volatility: number;
    detail: string;
};
 
const shannonEntropy = (counts: number[]): number => {
    const total = counts.reduce((sum, value) => sum + value, 0);
    if (!total) return 0;
    return -counts.reduce((sum, count) => (count > 0 ? sum + (count / total) * Math.log(count / total) : sum), 0);
};
 
export const detectRegime = (digits: number[]): RegimeReport => {
    const sample = tail(digits, ENSEMBLE_HISTORY_LIMIT);
    const counts = countDigits(tail(sample, 500));
    const entropy = sample.length ? shannonEntropy(counts) / Math.log(10) : 0;
    const shareOf = (window: number): number[] => {
        const slice = tail(sample, window);
        const row = countDigits(slice);
        const total = slice.length || 1;
        return row.map(count => count / total);
    };
    const short = shareOf(100);
    const long = shareOf(500);
    const divergence = 0.5 * short.reduce((sum, value, digit) => sum + Math.abs(value - long[digit]), 0);
    const recent = tail(sample, 100);
    const mean = recent.reduce((sum, digit) => sum + digit, 0) / (recent.length || 1);
    const variance = recent.reduce((sum, digit) => sum + (digit - mean) ** 2, 0) / (recent.length || 1);
    const volatility = Math.sqrt(variance) / Math.sqrt(8.25);
 
    let label: RegimeLabel = 'stable';
    let detail = 'Digit shares are consistent across windows.';
    if (sample.length < 200) {
        label = 'unreliable';
        detail = `Only ${sample.length} ticks are available; the regime cannot be classified.`;
    } else if (divergence > 0.18 || volatility > 1.35) {
        label = 'high_variability';
        detail = 'Recent digit shares moved sharply away from the longer window.';
    } else if (divergence > 0.06) {
        label = 'changing';
        detail = 'Short and long windows disagree; behaviour is shifting.';
    } else if (entropy > 0.985 && divergence < 0.03) {
        label = 'low_variability';
        detail = 'The digit distribution is close to uniform with little structural change.';
    }
    return { label, entropy, divergence, volatility, detail };
};
 
export type ModelScore = {
    id: EnsembleModelId;
    available: boolean;
    brier: number;
    log_loss: number;
    calibration: number;
    accuracy: number;
    samples: number;
    beats_uniform: boolean;
    weight: number;
};
 
type Evaluation = {
    brier: number;
    log_loss: number;
    calibration: number;
    accuracy: number;
    samples: number;
};
 
const evaluateDistributions = (
    digits: number[],
    start: number,
    end: number,
    predict: (history: number[]) => number[] | null
): Evaluation | null => {
    let brier = 0;
    let log_loss = 0;
    let correct = 0;
    let samples = 0;
    const buckets = Array.from({ length: 10 }, () => ({ confidence: 0, hits: 0, count: 0 }));
 
    for (let index = start; index < end; index++) {
        const distribution = predict(digits.slice(0, index));
        if (!distribution) continue;
        const actual = digits[index];
        const predicted = argmaxDigit(distribution);
        brier += distribution.reduce((sum, value, digit) => sum + (value - (digit === actual ? 1 : 0)) ** 2, 0);
        log_loss += -Math.log(Math.max(1e-9, distribution[actual]));
        if (predicted === actual) correct++;
        const confidence = distribution[predicted];
        const bucket = buckets[Math.min(9, Math.max(0, Math.floor(confidence * 10)))];
        bucket.confidence += confidence;
        bucket.hits += predicted === actual ? 1 : 0;
        bucket.count += 1;
        samples++;
    }
    if (!samples) return null;
 
    const calibration = buckets.reduce((sum, bucket) => {
        if (!bucket.count) return sum;
        const accuracy = bucket.hits / bucket.count;
        return sum + (bucket.count / samples) * Math.abs(bucket.confidence / bucket.count - accuracy);
    }, 0);
 
    return {
        brier: brier / samples,
        log_loss: log_loss / samples,
        calibration,
        accuracy: correct / samples,
        samples,
    };
};
 
export type EnsembleReport = {
    distribution: number[];
    favourite_digit: number;
    weights: Record<EnsembleModelId, number>;
    models: ModelScore[];
    regime: RegimeReport;
    reliability: number;
    /** Ticks in the base forecast window. */
    sample_size: number;
    /** Ticks available to the structural models. */
    history_size: number;
    window: number;
    last_digit: number | null;
    /** How closely the models agree on the blend, 0..1. */
    agreement: number;
    /** Every digit, scored rather than assumed. */
    digit_board: DigitBiasRow[];
    /** Out-of-sample ensemble metrics on the evaluation tail. */
    brier: number;
    log_loss: number;
    calibration: number;
    baselines: {
        uniform: { brier: number; log_loss: number };
        frequency: { brier: number; log_loss: number };
    };
    skill: number;
    abstain_reason: string | null;
    note: string;
};
 
export type EnsembleOptions = {
    window?: number;
    /** Minimum ticks before any contract can be considered. */
    min_samples?: number;
};
 
const zeroWeights = (): Record<EnsembleModelId, number> =>
    ENSEMBLE_MODEL_IDS.reduce((weights, id) => ({ ...weights, [id]: 0 }), {} as Record<EnsembleModelId, number>);
 
/** Keep descriptive models from turning "most seen digit" into the forecast. */
const capDescriptive = (weights: Record<EnsembleModelId, number>): void => {
    const descriptive = DESCRIPTIVE_MODELS.reduce((sum, id) => sum + weights[id], 0);
    if (descriptive <= DESCRIPTIVE_CAP) return;
    const predictive = ENSEMBLE_MODEL_IDS.filter(id => !DESCRIPTIVE_MODELS.includes(id));
    const predictive_total = predictive.reduce((sum, id) => sum + weights[id], 0);
    if (!(predictive_total > 0)) return;
    const surplus = descriptive - DESCRIPTIVE_CAP;
    const scale = DESCRIPTIVE_CAP / descriptive;
    DESCRIPTIVE_MODELS.forEach(id => {
        weights[id] *= scale;
    });
    predictive.forEach(id => {
        weights[id] += (surplus * weights[id]) / predictive_total;
    });
};
 
export type DigitBiasRow = {
    digit: number;
    /** Empirical share over the previous 1000 ticks. */
    share: number;
    /** Ticks the empirical share was counted over. */
    sample_size: number;
    /** Empirical share over the latest 50 ticks. */
    recent_share: number;
    /** Model probability for the next tick. */
    probability: number;
    low: number;
    high: number;
    /** Ticks since this digit last appeared. */
    gap: number | null;
    z: number;
    p_value: number;
    q_value: number;
    significant: boolean;
};
 
/**
 * Score every digit the same way. Leading the sample is not a forecast, so the
 * share, its interval, the appearance gap and a corrected test against the 10%
 * baseline are reported beside the model probability for each digit.
 */
export const buildDigitBoard = (digits: number[], distribution: number[]): DigitBiasRow[] => {
    // The displayed digit percentages always come from the previous 1000 ticks,
    // even though the forecast model reads a shorter base window.
    const sample = tail(digits, ENSEMBLE_HISTORY_LIMIT);
    const counts = countDigits(sample);
    const total = sample.length;
    const recent = tail(sample, 50);
    const recent_counts = countDigits(recent);
    const recent_total = recent.length;
    const tests = DIGITS.map(digit => proportionTest(counts[digit], total, 0.1, 'two-sided'));
    const adjusted = bhAdjust(tests.map(test => test.p_value));
 
    return DIGITS.map((digit, index) => {
        const interval = wilsonInterval(counts[digit], total);
        let gap: number | null = null;
        for (let cursor = sample.length - 1; cursor >= 0; cursor--) {
            if (sample[cursor] === digit) {
                gap = sample.length - 1 - cursor;
                break;
            }
        }
        return {
            digit,
            share: total ? counts[digit] / total : 0.1,
            sample_size: total,
            recent_share: recent_total ? recent_counts[digit] / recent_total : 0.1,
            probability: distribution[digit] ?? 0.1,
            low: interval.low,
            high: interval.high,
            gap,
            z: tests[index].z,
            p_value: tests[index].p_value,
            q_value: adjusted.p_adjusted[index],
            significant: adjusted.significant[index] ?? false,
        };
    });
};
 
export const buildEnsemble = (input: number[], options: EnsembleOptions = {}): EnsembleReport => {
    const history = input
        .filter(digit => Number.isInteger(digit) && digit >= 0 && digit <= 9)
        .slice(-ENSEMBLE_HISTORY_LIMIT);
    // The forecast is judged on the latest 200 ticks; the structural models may
    // read further back through `history`.
    const window = Math.min(options.window ?? ENSEMBLE_BASE_SAMPLES, ENSEMBLE_BASE_SAMPLES);
    const sample = tail(history, window);
    const regime = detectRegime(history);
    const min_samples = options.min_samples ?? ENSEMBLE_MIN_SAMPLES;
    const last_digit = history.length ? history[history.length - 1] : null;
 
    const final = PREDICTORS.bayesian(history) ?? uniformDistribution();
    if (history.length < Math.max(120, min_samples)) {
        const distribution = normalizeDistribution(final);
        return {
            distribution,
            favourite_digit: argmaxDigit(distribution),
            weights: zeroWeights(),
            models: ENSEMBLE_MODEL_IDS.map(id => ({
                id,
                available: false,
                brier: UNIFORM_BRIER,
                log_loss: UNIFORM_LOG_LOSS,
                calibration: 0,
                accuracy: 0.1,
                samples: 0,
                beats_uniform: false,
                weight: 0,
            })),
            regime,
            reliability: 0,
            sample_size: sample.length,
            history_size: history.length,
            window: sample.length,
            last_digit,
            agreement: 0,
            digit_board: buildDigitBoard(history, distribution),
            brier: UNIFORM_BRIER,
            log_loss: UNIFORM_LOG_LOSS,
            calibration: 0,
            baselines: {
                uniform: { brier: UNIFORM_BRIER, log_loss: UNIFORM_LOG_LOSS },
                frequency: { brier: UNIFORM_BRIER, log_loss: UNIFORM_LOG_LOSS },
            },
            skill: 0,
            abstain_reason: `Only ${history.length} ticks are available; ${min_samples} are required before a signal can be evaluated.`,
            note: 'Model weights need a chronological evaluation window.',
        };
    }
 
    // Learn weights earlier than the window used to score the ensemble, so the
    // reported out-of-sample metrics never reuse the data that chose the weights.
    const evaluation_start = Math.max(150, history.length - 700);
    const split = Math.max(
        evaluation_start + 1,
        evaluation_start + Math.floor((history.length - evaluation_start) * 0.55)
    );
    const test_start = Math.min(split + 1, history.length - 1);
 
    const model_scores: ModelScore[] = ENSEMBLE_MODEL_IDS.map(id => {
        const evaluation = evaluateDistributions(history, evaluation_start, split, PREDICTORS[id]);
        return {
            id,
            available: evaluation !== null,
            brier: evaluation?.brier ?? UNIFORM_BRIER,
            log_loss: evaluation?.log_loss ?? UNIFORM_LOG_LOSS,
            calibration: evaluation?.calibration ?? 0,
            accuracy: evaluation?.accuracy ?? 0.1,
            samples: evaluation?.samples ?? 0,
            beats_uniform: evaluation !== null && evaluation.brier < UNIFORM_BRIER,
            weight: 0,
        };
    });
 
    // A model earns weight only when it actually beat the uniform forecast.
    // Brier skill and log-loss skill are blended, and a model whose published
    // confidence was miscalibrated keeps less of that skill, so a lucky score
    // from an overconfident model cannot dominate the blend.
    const raw = model_scores.map(score => {
        if (!score.available) return 0;
        const brier_skill = Math.max(0, (UNIFORM_BRIER - score.brier) / UNIFORM_BRIER);
        if (!(brier_skill > 0)) return 0;
        const log_skill = Math.max(0, (UNIFORM_LOG_LOSS - score.log_loss) / UNIFORM_LOG_LOSS);
        const calibration = 1 - Math.min(0.8, score.calibration / 0.25);
        const signal = (0.7 * brier_skill + 0.3 * log_skill) * calibration + 0.0005;
        return signal * REGIME_TRUST[regime.label][score.id];
    });
    const raw_total = raw.reduce((sum, value) => sum + value, 0);
    const weights = zeroWeights();
    model_scores.forEach((score, index) => {
        const weight = raw_total > 0 ? raw[index] / raw_total : score.available ? 1 : 0;
        weights[score.id] = weight;
    });
    if (raw_total <= 0) {
        const available = model_scores.filter(score => score.available);
        available.forEach(score => {
            weights[score.id] = available.length ? 1 / available.length : 0;
        });
    }
    capDescriptive(weights);
    const weights_total = ENSEMBLE_MODEL_IDS.reduce((sum, id) => sum + weights[id], 0);
    if (weights_total > 0) {
        ENSEMBLE_MODEL_IDS.forEach(id => {
            weights[id] /= weights_total;
        });
    }
    model_scores.forEach(score => {
        score.weight = weights[score.id];
    });
 
    const combine = (ticks: number[]): number[] => {
        const total = ENSEMBLE_MODEL_IDS.reduce((sum, id) => sum + weights[id], 0);
        if (total <= 0) return uniformDistribution();
        return predictWithWeights(ticks, weights);
    };
 
    const ensemble_evaluation = evaluateDistributions(history, test_start, history.length, combine);
    const frequency_evaluation = evaluateDistributions(history, test_start, history.length, frequencyDistribution);
    const out_of_sample: Evaluation = ensemble_evaluation ?? {
        brier: UNIFORM_BRIER,
        log_loss: UNIFORM_LOG_LOSS,
        calibration: 0,
        accuracy: 0.1,
        samples: 0,
    };
 
    const skill = clamp01((UNIFORM_BRIER - out_of_sample.brier) / 0.02);
    const calibration_quality = 1 - Math.min(1, out_of_sample.calibration / 0.2);
    const sample_factor = clamp01((history.length - 120) / 380);
    let reliability = clamp01(
        (0.6 * calibration_quality + 0.4 * skill) * sample_factor * REGIME_RELIABILITY[regime.label]
    );
    if (regime.label === 'unreliable') reliability = 0;
 
    // Shrink toward uniform when the evidence is weak rather than publish an
    // overconfident distribution.
    const shrink = 0.3 * (1 - reliability);
    const distribution = normalizeDistribution(
        combine(history).map(value => value * (1 - shrink) + 0.1 * shrink)
    );
 
    // Agreement is the weighted distance between the individual models and the
    // blend; it drops when the models point in different directions.
    let agreement_distance = 0;
    let agreement_weight = 0;
    ENSEMBLE_MODEL_IDS.forEach(id => {
        if (!(weights[id] > 0)) return;
        const model = PREDICTORS[id](history);
        if (!model) return;
        const distance = 0.5 * model.reduce((sum, value, digit) => sum + Math.abs(value - distribution[digit]), 0);
        agreement_distance += distance * weights[id];
        agreement_weight += weights[id];
    });
    const agreement = agreement_weight > 0 ? clamp01(1 - agreement_distance / agreement_weight / 0.5) : 0;
 
    const abstain_reason =
        regime.label === 'unreliable'
            ? regime.detail
            : history.length < min_samples
              ? `Only ${history.length} ticks are available; ${min_samples} are required.`
              : null;
 
    return {
        distribution,
        favourite_digit: argmaxDigit(distribution),
        weights,
        models: model_scores,
        regime,
        reliability,
        sample_size: sample.length,
        history_size: history.length,
        window: sample.length,
        last_digit,
        agreement,
        digit_board: buildDigitBoard(history, distribution),
        brier: out_of_sample.brier,
        log_loss: out_of_sample.log_loss,
        calibration: out_of_sample.calibration,
        baselines: {
            uniform: { brier: UNIFORM_BRIER, log_loss: UNIFORM_LOG_LOSS },
            frequency: {
                brier: frequency_evaluation?.brier ?? UNIFORM_BRIER,
                log_loss: frequency_evaluation?.log_loss ?? UNIFORM_LOG_LOSS,
            },
        },
        skill,
        abstain_reason,
        note: `Forecast uses the latest ${sample.length} ticks; weights are fitted on earlier history and scored on later ticks.`,
    };
};
 
/** Wilson interval for a model-estimated probability over `samples` ticks. */
export const probabilityInterval = (probability: number, samples: number): { low: number; high: number } => {
    const total = Math.max(1, Math.round(samples));
    const successes = Math.round(clamp01(probability) * total);
    const p = successes / total;
    const z = 1.96;
    const z2 = z * z;
    const denominator = 1 + z2 / total;
    const centre = (p + z2 / (2 * total)) / denominator;
    const margin = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator;
    return { low: clamp01(centre - margin), high: clamp01(centre + margin) };
};