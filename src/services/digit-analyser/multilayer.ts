import {
    buildContractReport,
    decide as decideStandard,
    DIGIT_MODEL_VERSION,
    type ContractContext,
    type Pricing,
} from './contracts';
import {
    bayesianProbabilities,
    chiSquareUniform,
    clamp01,
    countDigits,
    transitionMatrix,
    wilsonInterval,
} from './stats';
import type {
    AnalyserConfig,
    Candidate,
    ContractReport,
    CorrelationCell,
    CorrelationReport,
    Decision,
    DiffCandidate,
    DiffReport,
    DigitRow,
    DominanceBucket,
    DominanceDigitReport,
    DominanceReport,
    LayerScore,
    MappingReport,
    MatchCandidate,
    MatchReport,
    MultilayerReport,
    TickRecord,
    VarianceReport,
    VolatilityRegime,
    VolatilityReport,
} from './types';
import { BASELINE_WINDOW } from './types';
 
const BASELINE = 0.1;
const DOMINANT_SHARE = 0.125;
const ABSENT_SHARE = 0.075;
const BUCKET_SIZE = 100;
const BUCKET_STEP = 50;
const MIN_AGREEMENT = 0.45;
const MIN_QUALITY = 0.35;
const MAX_TRIGGER_RISK = 0.2;
const MATCH_WEIGHTS = { base: 0.45, mapping: 0.25, regime: 0.15, direction: 0.15 };
 
export type Quote = { target: number | null; pricing: Pricing } | null;
 
type RegimeData = {
    counts: { calm: number[]; elevated: number[] };
    samples: { calm: number; elevated: number };
};
 
const mean = (values: number[]): number =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
 
const variance = (values: number[]): number => {
    if (!values.length) return 0;
    const average = mean(values);
    return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length;
};
 
const stddev = (values: number[]): number => Math.sqrt(variance(values));
 
const median = (values: number[]): number => {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
 
const pearson = (xs: number[], ys: number[]): number => {
    const size = Math.min(xs.length, ys.length);
    if (size < 3) return 0;
    let sum_x = 0;
    let sum_y = 0;
    let sum_xx = 0;
    let sum_yy = 0;
    let sum_xy = 0;
    for (let index = 0; index < size; index++) {
        sum_x += xs[index];
        sum_y += ys[index];
        sum_xx += xs[index] * xs[index];
        sum_yy += ys[index] * ys[index];
        sum_xy += xs[index] * ys[index];
    }
    const denominator = Math.sqrt((size * sum_xx - sum_x * sum_x) * (size * sum_yy - sum_y * sum_y));
    if (denominator <= 0) return 0;
    const corr = (size * sum_xy - sum_x * sum_y) / denominator;
    return Number.isFinite(corr) ? Math.max(-1, Math.min(1, corr)) : 0;
};
 
const sharesOf = (counts: number[], total: number): number[] =>
    counts.map(count => (total > 0 ? count / total : BASELINE));
 
const returnsOf = (records: TickRecord[]): number[] => {
    const returns: number[] = [];
    for (let index = 1; index < records.length; index++) {
        const previous = records[index - 1].quote;
        if (previous > 0) returns.push((records[index].quote - previous) / previous);
    }
    return returns;
};
 
const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;
const decimals = (value: number, digits = 3): string => value.toFixed(digits);
 
const labelFor = (quality: number): 'weak' | 'moderate' | 'strong' => {
    if (quality >= 0.65) return 'strong';
    if (quality >= 0.45) return 'moderate';
    return 'weak';
};
 
const gapInfo = (digits: number[], digit: number): { gap: number | null; max_gap: number } => {
    let gap: number | null = null;
    let max_gap = 0;
    let last = -1;
    for (let index = 0; index < digits.length; index++) {
        if (digits[index] === digit) {
            if (last >= 0) max_gap = Math.max(max_gap, index - last - 1);
            last = index;
            gap = 0;
        } else if (last >= 0 && gap !== null) {
            gap++;
        }
    }
    return { gap, max_gap };
};
 
const rollingVolumes = (returns: number[], size = 20): number[] =>
    returns.map((_, index) => stddev(returns.slice(Math.max(0, index - size + 1), index + 1)));
 
/**
 * Classifies each tick by the volatility of the twenty returns that end on it.
 * The split is relative to the median volume of the baseline, so it adapts to
 * the market instead of using a fixed threshold.
 */
const buildRegimeData = (records: TickRecord[]): RegimeData => {
    const data: RegimeData = { counts: { calm: new Array(10).fill(0), elevated: new Array(10).fill(0) }, samples: { calm: 0, elevated: 0 } };
    if (records.length < 30) return data;
    const returns = returnsOf(records);
    const volumes = rollingVolumes(returns);
    const baseline_volume = median(volumes.filter(value => value > 0));
    if (!(baseline_volume > 0)) return data;
    for (let index = 0; index < returns.length; index++) {
        const volume = volumes[index];
        const digit = records[index + 1].digit;
        if (volume >= baseline_volume * 1.25) {
            data.counts.elevated[digit]++;
            data.samples.elevated++;
        } else if (volume > 0 && volume <= baseline_volume * 0.8) {
            data.counts.calm[digit]++;
            data.samples.calm++;
        }
    }
    return data;
};
 
const buildVolatility = (
    records: TickRecord[],
    digits: number[],
    counts: number[],
    shares: number[],
    regime: RegimeData
): VolatilityReport => {
    const returns = returnsOf(records);
    const short_vol = stddev(returns.slice(-100));
    const long_vol = stddev(returns);
    const ratio = long_vol > 0 ? short_vol / long_vol : 1;
    const regime_label: VolatilityRegime = ratio >= 1.35 ? 'elevated' : ratio <= 0.7 ? 'calm' : 'normal';
    const entropy = clamp01(
        shares.reduce((sum, share) => (share > 0 ? sum - share * Math.log(share) : sum), 0) / Math.log(10)
    );
    const distribution_variance = variance(shares);
    const mean_count = digits.length / 10;
    const fano = mean_count > 0 ? variance(counts) / mean_count : 0;
 
    const window_shares: { window: number; shares: number[] }[] = [];
    const deviations: number[] = [];
    const window_list = [100, 250, 500, 1000].filter(window => window <= digits.length);
    if (!window_list.length || window_list[window_list.length - 1] !== digits.length) {
        window_list.push(digits.length);
    }
    window_list.forEach(window => {
        const sample = digits.slice(-window);
        const sample_shares = sharesOf(countDigits(sample), sample.length);
        window_shares.push({ window, shares: sample_shares });
        if (sample.length >= Math.min(window, 100)) {
            deviations.push(mean(sample_shares.map((share, digit) => Math.abs(share - shares[digit]))));
        }
    });
    const stability = clamp01(1 - mean(deviations) / 0.05);
 
    return {
        short_vol,
        long_vol,
        ratio,
        regime: regime_label,
        return_std: long_vol,
        avg_abs_return: mean(returns.map(value => Math.abs(value))),
        entropy,
        distribution_variance,
        fano,
        stability,
        window_shares,
        regime_samples: regime.samples,
        notes: [
            `Realised volatility over the tick returns: short 20-return window ${decimals(short_vol, 6)}, baseline ${decimals(
                long_vol,
                6
            )}; ratio ${decimals(ratio, 2)} classifies the market as ${regime_label}.`,
            `Digit entropy ${decimals(entropy, 4)} of a possible 1.000; the rolling windows agree at ${pct(stability)}.`,
        ],
    };
};
 
const buildCorrelation = (records: TickRecord[]): CorrelationReport => {
    const digits = records.map(record => record.digit);
    const returns = returnsOf(records);
    const same_digits = digits.slice(1);
    const overall = pearson(same_digits, returns);
    const next = pearson(digits.slice(1, digits.length - 1), returns.slice(1));
 
    const up_counts = new Array(10).fill(0);
    const down_counts = new Array(10).fill(0);
    let up_samples = 0;
    let down_samples = 0;
    for (let index = 0; index < returns.length; index++) {
        const digit = digits[index + 1];
        if (returns[index] > 0) {
            up_counts[digit]++;
            up_samples++;
        } else if (returns[index] < 0) {
            down_counts[digit]++;
            down_samples++;
        }
    }
    const total = digits.length || 1;
    const totals = countsFor(digits);
    const cells: CorrelationCell[] = Array.from({ length: 10 }, (_, digit) => {
        const up_share = up_samples ? up_counts[digit] / up_samples : BASELINE;
        const down_share = down_samples ? down_counts[digit] / down_samples : BASELINE;
        return {
            digit,
            share: totals[digit] / total,
            up_share,
            down_share,
            up_lift: up_share / BASELINE,
            down_lift: down_share / BASELINE,
        };
    });
    const strongest =
        up_samples >= 30 && down_samples >= 30
            ? cells.reduce((best, cell) =>
                  Math.abs(cell.up_lift - cell.down_lift) > Math.abs(best.up_lift - best.down_lift) ? cell : best
              )
            : null;
 
    const half = Math.floor(returns.length / 2);
    const stable =
        returns.length >= 60 && Math.abs(pearson(same_digits.slice(0, half), returns.slice(0, half)) - pearson(same_digits.slice(half), returns.slice(half))) <= 0.15;
 
    return {
        cells,
        overall,
        next,
        up_samples,
        down_samples,
        strongest,
        stable,
        notes: [
            `Same-tick Pearson correlation between the digit value and the return is ${decimals(overall)}; against the next return it is ${decimals(next)}.`,
            `Up moves: ${up_samples} ticks, down moves: ${down_samples} ticks. ${
                strongest
                    ? `Digit ${strongest.digit} is ${decimals(
                          strongest.up_share / Math.max(strongest.down_share, 1e-9),
                          2
                      )}x as frequent after up moves as after down moves.`
                    : 'Not enough up and down samples to compare digits.'
            }`,
        ],
    };
};
 
const countsFor = (digits: number[]): number[] => countDigits(digits);
 
const buildMapping = (digits: number[]): MappingReport => {
    const transition = transitionMatrix(digits);
    const self_trigger = transition.probabilities.map((row, digit) => row[digit]);
    const incoming = Array.from({ length: 10 }, (_, digit) =>
        transition.probabilities
            .map((row, predecessor) => ({
                predecessor,
                probability: row[digit],
                count: transition.counts[predecessor][digit],
                lift: row[digit] / BASELINE,
            }))
            .sort((a, b) => b.probability - a.probability)
    );
    const strongest_follow = Array.from({ length: 10 }, (_, from) =>
        transition.probabilities[from].map((probability, to) => ({
            from,
            to,
            probability,
            count: transition.counts[from][to],
        }))
    )
        .flat()
        .filter(link => link.count >= 10)
        .sort((a, b) => b.probability - a.probability)
        .slice(0, 8);
    const avoid_triggers = Array.from({ length: 10 }, (_, digit) => ({
        digit,
        max_incoming: incoming[digit][0]?.probability ?? 0,
        predecessor: incoming[digit][0]?.predecessor ?? digit,
        self: self_trigger[digit],
    }));
    // Outgoing strength: how strongly each digit pushes the stream toward one
    // particular successor. A quiet digit barely triggers anything.
    const outgoing = Array.from({ length: 10 }, (_, digit) => {
        const row = transition.probabilities[digit];
        const successor = row.reduce((best, probability, next) => (probability > row[best] ? next : best), 0);
        return { digit, max_outgoing: row[successor] ?? 0, successor, self: self_trigger[digit] };
    });
 
    return {
        self_trigger,
        row_samples: transition.row_totals.slice(),
        strongest_follow,
        incoming,
        avoid_triggers,
        outgoing,
        notes: [
            'Trigger = P(next digit | previous digit) estimated from the baseline; a digit with a high incoming trigger is risky for Differs.',
            `Self-repeat differs per digit; highest is digit ${self_trigger.indexOf(Math.max(...self_trigger))} at ${pct(
                Math.max(...self_trigger)
            )}.`,
        ],
    };
};
 
const buildDominance = (digits: number[], shares: number[], counts: number[]): DominanceReport => {
    const buckets: DominanceBucket[] = [];
    if (digits.length >= 20) {
        const size = Math.min(BUCKET_SIZE, digits.length);
        const step = Math.min(BUCKET_STEP, size);
        for (let start = 0; start + size <= digits.length; start += step) {
            const sample = digits.slice(start, start + size);
            const bucket_shares = sharesOf(countDigits(sample), sample.length);
            buckets.push({
                index: buckets.length,
                start,
                end: start + size - 1,
                shares: bucket_shares,
                dominant: bucket_shares
                    .map((share, digit) => ({ share, digit }))
                    .filter(item => item.share >= DOMINANT_SHARE)
                    .map(item => item.digit),
                absent: bucket_shares
                    .map((share, digit) => ({ share, digit }))
                    .filter(item => item.share <= ABSENT_SHARE)
                    .map(item => item.digit),
            });
        }
    }
 
    const most_digit = counts.indexOf(Math.max(...counts));
    const least_digit = counts.indexOf(Math.min(...counts));
 
    const buildDigitReport = (digit: number, high: boolean): DominanceDigitReport => {
        const current_window = Math.min(BUCKET_SIZE, digits.length) || 1;
        const current_share = sharesOf(countDigits(digits.slice(-current_window)), current_window)[digit];
        const hit = (share: number) => (high ? share >= DOMINANT_SHARE : share <= ABSENT_SHARE);
        const flags = buckets.map(bucket => hit(bucket.shares[digit]));
        let dominance_streak = 0;
        for (let index = flags.length - 1; index >= 0 && flags[index]; index--) dominance_streak++;
        let reversion_sum = 0;
        let reversion_count = 0;
        flags.forEach((flag, index) => {
            if (flag && index + 1 < buckets.length) {
                reversion_sum += buckets[index + 1].shares[digit] - buckets[index].shares[digit];
                reversion_count++;
            }
        });
        const gaps = gapInfo(digits, digit);
        return {
            digit,
            share: shares[digit],
            lift: shares[digit] / BASELINE,
            current_share,
            dominant_now: hit(current_share),
            dominance_ratio: flags.length ? flags.filter(Boolean).length / flags.length : 0,
            absence_ratio: buckets.length
                ? buckets.filter(bucket => bucket.shares[digit] <= ABSENT_SHARE).length / buckets.length
                : 0,
            dominance_streak,
            gap: gaps.gap,
            max_gap: gaps.max_gap,
            reversion: reversion_count ? reversion_sum / reversion_count : 0,
        };
    };
 
    return {
        most: buildDigitReport(most_digit, true),
        least: buildDigitReport(least_digit, false),
        buckets,
        notes: [
            `Dominance uses ${Math.min(BUCKET_SIZE, digits.length)}-tick buckets stepped by 50; a digit is dominant at ${pct(
                DOMINANT_SHARE
            )} and absent at ${pct(ABSENT_SHARE)}.`,
            'Dominance and gaps describe the past window only. They do not make a digit due or overdue.',
        ],
    };
};
 
const buildVariance = (
    digits: number[],
    counts: number[],
    shares: number[],
    volatility: VolatilityReport
): VarianceReport => {
    const chi = chiSquareUniform(counts);
    const count_variance = variance(counts);
    const mean_count = digits.length / 10;
    const multinomial_variance = (digits.length * BASELINE * (1 - BASELINE)) || 1;
    const window_variance = mean(
        volatility.window_shares.map(window => mean(window.shares.map((share, digit) => (share - shares[digit]) ** 2)))
    );
    const gaps = Array.from({ length: 10 }, (_, digit) => gapInfo(digits, digit).gap).filter(
        (gap): gap is number => gap !== null
    );
 
    return {
        count_variance,
        multinomial_variance,
        fano: mean_count > 0 ? count_variance / mean_count : 0,
        chi_square: chi.chi_square,
        p_value: chi.p_value,
        window_variance,
        gap_variance: variance(gaps),
        stable: volatility.stability >= 0.4,
        notes: [
            `Count variance ${decimals(count_variance, 1)} against the multinomial expectation ${decimals(
                multinomial_variance,
                1
            )}; Fano factor ${decimals(mean_count > 0 ? count_variance / mean_count : 0, 2)} (1.00 is Poisson).`,
            `Chi-square ${decimals(chi.chi_square, 2)} with 9 degrees of freedom, p ${decimals(chi.p_value, 4)}.`,
        ],
    };
};
 
const buildMatch = (
    records: TickRecord[],
    digits: number[],
    counts: number[],
    shares: number[],
    context: ContractContext,
    config: AnalyserConfig,
    volatility: VolatilityReport,
    regime: RegimeData,
    correlation: CorrelationReport,
    mapping: MappingReport,
    dominance: DominanceReport
): MatchReport => {
    const rows = context.rows;
    const base = rows.map((row: DigitRow) => row.probability);
    if (!digits.length) {
        return {
            baseline: BASELINE,
            leader: null,
            candidates: [],
            quality: 0,
            label: 'weak',
            layers: [],
            signal_ready: false,
            reasons: ['No ticks are buffered.'],
        };
    }
    const last_digit = digits[digits.length - 1];
    const last_row_samples = mapping.row_samples[last_digit] ?? 0;
    const recent_window = Math.min(BUCKET_SIZE, digits.length) || 1;
    const recent_shares = sharesOf(countDigits(digits.slice(-recent_window)), recent_window);
    const returns = returnsOf(records);
    const last_return = returns.length ? returns[returns.length - 1] : 0;
    const direction = last_return > 0 ? 'up' : last_return < 0 ? 'down' : 'flat';
 
    const direction_counts = new Array(10).fill(0);
    let direction_samples = 0;
    if (direction !== 'flat') {
        returns.forEach((value, index) => {
            if ((direction === 'up' && value > 0) || (direction === 'down' && value < 0)) {
                direction_counts[digits[index + 1]]++;
                direction_samples++;
            }
        });
    }
 
    const regime_counts = volatility.regime === 'elevated' ? regime.counts.elevated : regime.counts.calm;
    const regime_total =
        volatility.regime === 'elevated' ? regime.samples.elevated : volatility.regime === 'calm' ? regime.samples.calm : 0;
 
    const candidates: MatchCandidate[] = Array.from({ length: 10 }, (_, digit) => {
        const transition_raw = last_row_samples > 0 ? mapping.incoming[digit].find(trigger => trigger.predecessor === last_digit)?.probability ?? BASELINE : BASELINE;
        const transition_probability =
            last_row_samples >= 20 ? 0.5 * base[digit] + 0.5 * transition_raw : base[digit];
        const regime_share = regime_total >= 50 ? regime_counts[digit] / regime_total : base[digit];
        const regime_probability =
            volatility.regime !== 'normal' && regime_total >= 50 ? 0.6 * base[digit] + 0.4 * regime_share : base[digit];
        const direction_share = direction_samples >= 50 ? direction_counts[digit] / direction_samples : base[digit];
        const direction_probability =
            direction !== 'flat' && direction_samples >= 50 ? 0.6 * base[digit] + 0.4 * direction_share : base[digit];
        const blended_probability =
            MATCH_WEIGHTS.base * base[digit] +
            MATCH_WEIGHTS.mapping * transition_probability +
            MATCH_WEIGHTS.regime * regime_probability +
            MATCH_WEIGHTS.direction * direction_probability;
        const interval = wilsonInterval(counts[digit], digits.length);
        const cell = correlation.cells[digit];
        const correlation_edge = cell.up_lift - cell.down_lift;
        const transition_lift = transition_probability / base[digit];
        const regime_lift = regime_probability / base[digit];
        const dominance_now = recent_shares[digit] >= DOMINANT_SHARE;
 
        const sample_score = clamp01(digits.length / BASELINE_WINDOW);
        const trans_score = clamp01(Math.abs(transition_lift - 1) / 0.5);
        const regime_score = clamp01(Math.abs(regime_lift - 1) / 0.5);
        const correlation_score = clamp01(Math.abs(correlation_edge) / 0.3);
        const pattern_score = dominance_now ? clamp01((recent_shares[digit] - BASELINE) / 0.05) : 0;
        const quality =
            0.22 * sample_score +
            0.22 * volatility.stability +
            0.18 * trans_score +
            0.12 * regime_score +
            0.12 * correlation_score +
            0.14 * pattern_score;
 
        const evidence = [
            `Distribution: digit ${digit} appeared ${counts[digit]} times in ${digits.length} ticks (share ${pct(
                shares[digit]
            )}, Bayesian ${pct(base[digit])}, lift ${decimals(shares[digit] / BASELINE, 2)}).`,
            `Mapping: after the current digit ${last_digit}, digit ${digit} was next ${pct(transition_raw)} of ${last_row_samples} samples; blended map estimate ${pct(
                transition_probability
            )}.`,
            `Volatility: ${volatility.regime} regime (short/baseline ${decimals(volatility.ratio, 2)}); share ${pct(
                regime_share
            )} in ${regime_total} ${volatility.regime} ticks, blended ${pct(regime_probability)}.`,
            direction === 'flat'
                ? 'Price relation: the last return was flat, so the direction layer keeps the distribution estimate.'
                : `Price relation: when the last move was ${direction}, digit share was ${pct(
                      direction_share
                  )} over ${direction_samples} ticks (blended ${pct(direction_probability)}).`,
            `Pattern: current 100-tick share ${pct(recent_shares[digit])}; dominant now ${
                dominance_now ? 'yes' : 'no'
            }; digit/return correlation ${decimals(correlation.overall)}.`,
            `Window agreement ${pct(context.agreement)}; stability ${pct(volatility.stability)}.`,
        ];
        if (dominance.most?.digit === digit) {
            evidence.push(
                `Most frequent digit behaviour: dominant in ${pct(
                    dominance.most.dominance_ratio
                )} of buckets, average share change after a dominant bucket ${decimals(
                    dominance.most.reversion * 100,
                    2
                )} points, current gap ${dominance.most.gap ?? '—'}.`
            );
        }
        if (dominance.least?.digit === digit) {
            evidence.push(
                `Least frequent digit behaviour: absent in ${pct(
                    dominance.least.absence_ratio
                )} of buckets, average share change after an absent bucket ${decimals(
                    dominance.least.reversion * 100,
                    2
                )} points, longest gap ${dominance.least.max_gap} ticks.`
            );
        }
 
        return {
            digit,
            base_probability: base[digit],
            transition_probability,
            regime_probability,
            direction_probability,
            blended_probability,
            probability_low: interval.low,
            probability_high: interval.high,
            count: counts[digit],
            gap: rows[digit]?.gap ?? null,
            current_share: recent_shares[digit],
            dominance_now,
            transition_lift,
            regime_lift,
            correlation_edge,
            quality,
            label: labelFor(quality),
            evidence,
        };
    }).sort((a, b) => b.blended_probability - a.blended_probability || a.digit - b.digit);
 
    const leader = candidates[0] ?? null;
    const quality = leader?.quality ?? 0;
    const layers: LayerScore[] = leader
        ? [
              {
                  key: 'distribution',
                  label: 'Digit distribution',
                  score: clamp01((leader.base_probability - BASELINE) / 0.05),
                  detail: `Digit ${leader.digit} Bayesian share ${pct(leader.base_probability)} against a 10.00% uniform baseline.`,
              },
              {
                  key: 'mapping',
                  label: 'Digit mapping',
                  score: clamp01(Math.abs(leader.transition_lift - 1) / 0.5),
                  detail: `Next-tick estimate from the current digit ${last_digit}: ${pct(
                      leader.transition_probability
                  )} (lift ${decimals(leader.transition_lift, 2)}).`,
              },
              {
                  key: 'volatility',
                  label: 'Volatility regime',
                  score: clamp01(Math.abs(leader.regime_lift - 1) / 0.5),
                  detail: `${volatility.regime} regime; digit ${leader.digit} estimate ${pct(
                      leader.regime_probability
                  )} (lift ${decimals(leader.regime_lift, 2)}).`,
              },
              {
                  key: 'correlation',
                  label: 'Digit / price relation',
                  score: clamp01(Math.abs(leader.correlation_edge) / 0.3),
                  detail: `Up/down lift difference ${decimals(leader.correlation_edge, 2)}; overall digit/return correlation ${decimals(
                      correlation.overall
                  )}.`,
              },
              {
                  key: 'pattern',
                  label: 'Dominance pattern',
                  score: leader.dominance_now ? clamp01((leader.current_share - BASELINE) / 0.05) : 0,
                  detail: `Current 100-tick share ${pct(leader.current_share)}; dominant ${
                      leader.dominance_now ? 'now' : 'not now'
                  }.`,
              },
              {
                  key: 'variance',
                  label: 'Distribution stability',
                  score: volatility.stability,
                  detail: `Rolling-window agreement ${pct(volatility.stability)}; entropy ${decimals(volatility.entropy, 4)}.`,
              },
          ]
        : [];
 
    const reasons: string[] = [];
    if (digits.length < config.min_observed) {
        reasons.push(`Only ${digits.length} ticks buffered; ${config.min_observed} are required for a signal.`);
    }
    if (context.agreement < MIN_AGREEMENT) {
        reasons.push(`Rolling windows disagree (agreement ${pct(context.agreement)}); evidence is unstable.`);
    }
    if (quality < MIN_QUALITY) {
        reasons.push(`Multilayer evidence is weak (quality ${pct(quality)}); no signal is allowed.`);
    }
 
    return {
        baseline: BASELINE,
        leader,
        candidates,
        quality,
        label: labelFor(quality),
        layers,
        signal_ready: digits.length >= config.min_observed && context.agreement >= MIN_AGREEMENT && quality >= MIN_QUALITY,
        reasons,
    };
};
 
const buildDiff = (
    digits: number[],
    counts: number[],
    shares: number[],
    context: ContractContext,
    config: AnalyserConfig,
    match: MatchReport,
    mapping: MappingReport
): DiffReport => {
    if (!digits.length) {
        return { leader: null, candidates: [], signal_ready: false, reasons: ['No ticks are buffered.'] };
    }
    const candidates: DiffCandidate[] = match.candidates.map(match_candidate => {
        const digit = match_candidate.digit;
        const interval = wilsonInterval(counts[digit], digits.length);
        const strongest = mapping.incoming[digit][0];
        const self_trigger = mapping.self_trigger[digit];
        const strongest_trigger = strongest?.probability ?? 0;
        const trigger_score = Math.max(strongest_trigger, self_trigger);
        const win_probability = 1 - match_candidate.blended_probability;
        const evidence = [
            `Digit ${digit} appeared ${counts[digit]} times in ${digits.length} ticks (share ${pct(
                shares[digit]
            )}, upper bound ${pct(interval.high)}).`,
            `Relation: strongest trigger into digit ${digit} is predecessor ${strongest?.predecessor ?? digit} at ${pct(
                strongest_trigger
            )} (n=${strongest?.count ?? 0}); self-repeat ${pct(self_trigger)}; relation risk ${pct(trigger_score)}.`,
            `Outgoing: when digit ${digit} is the previous digit, its strongest successor is ${
                mapping.outgoing[digit].successor
            } at only ${pct(mapping.outgoing[digit].max_outgoing)}; quiet digits do not strongly trigger others.`,
            `Differs ${digit} wins when any other digit settles; model win probability ${pct(
                win_probability
            )} with lower bound ${pct(1 - interval.high)}.`,
            `Gap ${match_candidate.gap ?? '—'} ticks; the gap is descriptive and does not make the digit due.`,
        ];
        return {
            digit,
            appear_probability: match_candidate.blended_probability,
            appear_low: interval.low,
            appear_high: interval.high,
            win_probability,
            win_low: 1 - interval.high,
            win_high: 1 - interval.low,
            self_trigger,
            strongest_predecessor: strongest?.predecessor ?? digit,
            strongest_trigger,
            trigger_score,
            gap: match_candidate.gap,
            evidence,
        };
    });
 
    const ranked = candidates
        .slice()
        .sort(
            (a, b) =>
                a.appear_high + 0.25 * a.trigger_score - (b.appear_high + 0.25 * b.trigger_score) ||
                a.digit - b.digit
        );
    const leader = ranked[0] ?? null;
    const reasons: string[] = [];
    if (digits.length < config.min_observed) {
        reasons.push(`Only ${digits.length} ticks buffered; ${config.min_observed} are required for a signal.`);
    }
    if (context.agreement < MIN_AGREEMENT) {
        reasons.push(`Rolling windows disagree (agreement ${pct(context.agreement)}); evidence is unstable.`);
    }
    if (leader && leader.trigger_score > MAX_TRIGGER_RISK) {
        reasons.push(
            `Digit ${leader.digit} is still triggered (risk ${pct(
                leader.trigger_score
            )}); it is not a safe entry for Differs.`
        );
    }
 
    return {
        leader,
        candidates: ranked,
        signal_ready: Boolean(
            leader &&
                digits.length >= config.min_observed &&
                context.agreement >= MIN_AGREEMENT &&
                leader.trigger_score <= MAX_TRIGGER_RISK
        ),
        reasons,
    };
};
 
export const buildLayers = (records: TickRecord[], config: AnalyserConfig, context: ContractContext): MultilayerReport => {
    const digits = records.map(record => record.digit);
    const counts = countsFor(digits);
    const shares = sharesOf(counts, digits.length);
    const regime = buildRegimeData(records);
    const volatility = buildVolatility(records, digits, counts, shares, regime);
    const correlation = buildCorrelation(records);
    const mapping = buildMapping(digits);
    const dominance = buildDominance(digits, shares, counts);
    const variance = buildVariance(digits, counts, shares, volatility);
    const match = buildMatch(
        records,
        digits,
        counts,
        shares,
        context,
        config,
        volatility,
        regime,
        correlation,
        mapping,
        dominance
    );
    const diff = buildDiff(digits, counts, shares, context, config, match, mapping);
 
    return {
        window: digits.length,
        requested_window: BASELINE_WINDOW,
        agreement: context.agreement,
        start_ts: records.length ? records[0].epoch : null,
        end_ts: records.length ? records[records.length - 1].epoch : null,
        volatility,
        correlation,
        mapping,
        dominance,
        variance,
        match,
        diff,
    };
};
 
const pricedCandidate = (
    contract: 'DIGITMATCH' | 'DIGITDIFF',
    target: number,
    probability: number,
    probability_low: number,
    probability_high: number,
    winning_digits: number[],
    label: string,
    evidence: string[],
    quote: Quote,
    layers: MultilayerReport
): Candidate => {
    const pricing = quote && quote.pricing && quote.target === target ? quote.pricing : null;
    const ask_price = pricing ? pricing.ask_price : null;
    const payout = pricing ? pricing.payout : null;
    const break_even = pricing && pricing.payout > 0 ? pricing.ask_price / pricing.payout : null;
    const expected_value = pricing && break_even !== null ? probability * pricing.payout - pricing.ask_price : null;
    return {
        contract,
        target,
        label,
        winning_digits,
        probability,
        probability_low,
        probability_high,
        sample_size: layers.window,
        agreement: layers.agreement,
        payout,
        ask_price,
        break_even,
        expected_value,
        evidence,
        priced: Boolean(pricing),
    };
};
 
const matchReport = (layers: MultilayerReport, quote: Quote): ContractReport => {
    const candidates = layers.match.candidates.map(candidate =>
        pricedCandidate(
            'DIGITMATCH',
            candidate.digit,
            candidate.blended_probability,
            candidate.probability_low,
            candidate.probability_high,
            [candidate.digit],
            `Matches ${candidate.digit}`,
            candidate.evidence,
            quote,
            layers
        )
    );
    const best = candidates.find(candidate => candidate.target === layers.match.leader?.digit) ?? null;
    return {
        contract: 'DIGITMATCH',
        candidates,
        best,
        model_version: DIGIT_MODEL_VERSION,
        note: 'Multilayer ensemble: distribution 45%, digit mapping 25%, volatility regime 15%, price direction 15%. Signals use the observed lower bound in conservative mode.',
    };
};
 
const diffReport = (layers: MultilayerReport, quote: Quote): ContractReport => {
    const candidates = layers.diff.candidates.map(candidate =>
        pricedCandidate(
            'DIGITDIFF',
            candidate.digit,
            candidate.win_probability,
            candidate.win_low,
            candidate.win_high,
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(digit => digit !== candidate.digit),
            `Differs ${candidate.digit}`,
            candidate.evidence,
            quote,
            layers
        )
    );
    const best = candidates.find(candidate => candidate.target === layers.diff.leader?.digit) ?? null;
    return {
        contract: 'DIGITDIFF',
        candidates,
        best,
        model_version: DIGIT_MODEL_VERSION,
        note: 'Differs ranks digits by the upper bound of their appearance probability and the strength of their incoming/self triggers. A digit that other digits rarely trigger is the preferred entry.',
    };
};
 
export const contractFromLayers = (
    layers: MultilayerReport,
    config: AnalyserConfig,
    context: ContractContext,
    quote: Quote
): ContractReport => {
    if (config.contract === 'DIGITMATCH') return matchReport(layers, quote);
    if (config.contract === 'DIGITDIFF') return diffReport(layers, quote);
    return buildContractReport(config.contract, context, quote?.pricing ?? null, config, quote?.target);
};
 
const decideMatch = (layers: MultilayerReport, candidate: Candidate | null, config: AnalyserConfig): Decision => {
    const reasons: string[] = [];
    const leader = layers.match.leader;
    if (!candidate || !leader) {
        return { kind: 'no_signal', reasons: ['No digit target is available for Matches.'], candidate: null };
    }
    if (layers.window < config.min_observed) {
        reasons.push(`Only ${layers.window} ticks observed; ${config.min_observed} required before a signal is allowed.`);
    }
    if (layers.agreement < MIN_AGREEMENT) {
        reasons.push(`Rolling windows disagree (agreement ${pct(layers.agreement)}); evidence is unstable.`);
    }
    if (layers.match.quality < MIN_QUALITY) {
        reasons.push(`Multilayer evidence is weak (quality ${pct(layers.match.quality)}); no signal is allowed.`);
    }
    if (!candidate.priced || candidate.break_even === null) {
        const estimate = config.threshold === 'conservative' ? candidate.probability_low : candidate.probability;
        if (estimate <= BASELINE + config.min_edge) {
            reasons.push(
                `${config.threshold === 'conservative' ? 'Lower-bound' : 'Ensemble'} probability ${pct(
                    estimate
                )} shows no edge over the ${pct(BASELINE)} uniform baseline.`
            );
        } else {
            reasons.push(
                `The ensemble favours digit ${leader.digit}, but no live proposal has priced it yet, so payout, break-even and EV are unconfirmed.`
            );
        }
    } else {
        const estimate = config.threshold === 'conservative' ? candidate.probability_low : candidate.probability;
        const required = candidate.break_even + config.min_edge;
        if (estimate <= required) {
            reasons.push(
                `${config.threshold === 'conservative' ? 'Lower-bound' : 'Ensemble'} probability ${pct(
                    estimate
                )} does not exceed break-even ${pct(candidate.break_even)} plus ${pct(config.min_edge)} edge (${pct(
                    required
                )}).`
            );
        }
    }
 
    if (reasons.length) return { kind: 'no_signal', reasons, candidate };
    return {
        kind: 'signal',
        reasons: [
            `Digit ${leader.digit} clears break-even with a ${config.threshold === 'conservative' ? 'lower-bound' : 'ensemble'} probability of ${pct(
                config.threshold === 'conservative' ? candidate.probability_low : candidate.probability
            )}.`,
        ],
        candidate,
    };
};
 
const decideDiff = (layers: MultilayerReport, candidate: Candidate | null, config: AnalyserConfig): Decision => {
    const reasons: string[] = [];
    const leader = layers.diff.leader;
    if (!candidate || !leader) {
        return { kind: 'no_signal', reasons: ['No digit target is available for Differs.'], candidate: null };
    }
    if (layers.window < config.min_observed) {
        reasons.push(`Only ${layers.window} ticks observed; ${config.min_observed} required before a signal is allowed.`);
    }
    if (layers.agreement < MIN_AGREEMENT) {
        reasons.push(`Rolling windows disagree (agreement ${pct(layers.agreement)}); evidence is unstable.`);
    }
    if (leader.trigger_score > MAX_TRIGGER_RISK) {
        reasons.push(
            `Digit ${leader.digit} is still triggered (risk ${pct(leader.trigger_score)}); it is not a safe entry for Differs.`
        );
    }
    if (!candidate.priced || candidate.break_even === null) {
        reasons.push(
            `Digit ${leader.digit} is the preferred Differs entry, but no live proposal has priced it yet, so payout, break-even and EV are unconfirmed.`
        );
    } else {
        const estimate = config.threshold === 'conservative' ? candidate.probability_low : candidate.probability;
        const required = candidate.break_even + config.min_edge;
        if (estimate <= required) {
            reasons.push(
                `${config.threshold === 'conservative' ? 'Lower-bound' : 'Model'} win probability ${pct(
                    estimate
                )} does not exceed break-even ${pct(candidate.break_even)} plus ${pct(config.min_edge)} edge (${pct(
                    required
                )}).`
            );
        }
    }
 
    if (reasons.length) return { kind: 'no_signal', reasons, candidate };
    return {
        kind: 'signal',
        reasons: [
            `Differs ${leader.digit} clears break-even: the digit appears with a ${pct(
                leader.appear_probability
            )} ensemble estimate and the win lower bound is ${pct(candidate.probability_low)}.`,
        ],
        candidate,
    };
};
 
export const evaluateFromLayers = (
    layers: MultilayerReport,
    config: AnalyserConfig,
    context: ContractContext,
    quote: Quote
): { report: ContractReport; decision: Decision } => {
    const unpriced = contractFromLayers(layers, config, context, null);
    const leader_target = unpriced.best?.target ?? null;
    const applied = quote && quote.target === leader_target ? quote : null;
    const report = applied ? contractFromLayers(layers, config, context, applied) : unpriced;
    let decision: Decision;
    if (config.contract === 'DIGITMATCH') {
        decision = decideMatch(layers, report.best, config);
    } else if (config.contract === 'DIGITDIFF') {
        decision = decideDiff(layers, report.best, config);
    } else {
        decision = decideStandard(report, context, applied?.pricing ?? null, config);
    }
    return { report, decision };
};
 