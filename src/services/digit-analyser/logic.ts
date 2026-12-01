import { winningDigits } from './contracts';
import { buildEnsemble, ENSEMBLE_HISTORY_LIMIT, probabilityInterval, type EnsembleReport, type RegimeLabel } from './ensemble';
import { analyseReversion } from './mean-reversion';
import { proportionTest } from './stat-engine';
import { CONTRACT_LABELS, type DigitContract } from './types';
import {
    barrierTargets,
    hasTargets,
    suggestedDurationFromStability,
    type FamilyScope,
    type MarketEvaluation,
    type ScanCandidate,
    type ScanFamily,
    type ScanSample,
    type ScanTargets,
} from './scan';
 
/** Digits that individually must stay below the 10.2% fair share. */
export const LOGIC_SHARE_FLOOR = 0.102;
/** Tighter floor the entry tick must clear on its own. */
export const LOGIC_ENTRY_FLOOR = 0.104;
/** Extra layer used only to make sure cold digits are not heating up. */
export const LOGIC_MOMENTUM_WINDOW = 200;
/** Tick windows the differs decision maker researches, longest first. */
export const DIFF_LAYERS = [ENSEMBLE_HISTORY_LIMIT, 700, 500, 300, 200] as const;
/** Smallest absolute share rise treated as momentum, above pure sampling noise. */
const MOMENTUM_TOLERANCE = 0.01;
/** Standard errors a rise must clear before it counts as a digit heating up. */
const MOMENTUM_Z = 1.5;

/**
 * A recent share only counts as momentum when it rises past what sampling noise
 * alone produces. The 200-tick window has a standard error near 2% per digit, so
 * a fixed 0.5% tolerance used to flag ordinary jitter and abort healthy sessions.
 */
const momentumMargin = (share: number, sampleSize: number): number => {
    const p = Math.max(0.02, Math.min(0.98, share));
    const standardError = Math.sqrt((p * (1 - p)) / Math.max(1, sampleSize));
    return Math.max(MOMENTUM_TOLERANCE, MOMENTUM_Z * standardError);
};
 
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
/** 1 while a digit sits at or under the floor; fades to 0 one full floor above it. */
const coldCloseness = (share: number): number =>
    share <= LOGIC_SHARE_FLOOR ? 1 : clamp01(1 - (share - LOGIC_SHARE_FLOOR) / LOGIC_SHARE_FLOOR);
/** How many Over/Under clauses the pinned rule tests. */
const OVER_UNDER_CLAUSES = 5;
const range = (from: number, to: number): number[] => {
    const digits: number[] = [];
    for (let digit = from; digit <= to; digit++) digits.push(digit);
    return digits;
};
 
export type LogicMode = 'multilayer' | 'appearance';
export type MatchMode = 'all_digits' | 'appearance';
 
export type LogicSettings = {
    DIGITDIFF: LogicMode;
    DIGITMATCH: MatchMode;
    /** Digits the user restricted the Matches / Differs analysis to; empty means every digit. */
    digits: { DIGITMATCH: number[]; DIGITDIFF: number[] };
};
 
export const DEFAULT_LOGIC: LogicSettings = {
    DIGITDIFF: 'multilayer',
    DIGITMATCH: 'all_digits',
    digits: { DIGITMATCH: [], DIGITDIFF: [] },
};
 
export type DigitShare = { digit: number; count: number; share: number };
 
/** How a digit behaves across the analysed history: frequency, gaps and momentum. */
export type AppearanceStats = {
    digit: number;
    count: number;
    share: number;
    recent_count: number;
    recent_share: number;
    /** Recent share minus baseline share; positive means the digit is heating up. */
    trend: number;
    /** Ticks since the digit last appeared; 0 means it is the last tick. */
    gap: number;
    appearances: number;
    mean_gap: number;
    max_gap: number;
};
 
export type LayerPrediction = {
    /** Ticks this layer read. */
    window: number;
    digit: number;
    share: number;
    /** Recent share minus this layer's share for the predicted digit. */
    trend: number;
};
 
export type LogicEntry = {
    /** True when the last two ticks are exactly the entry pattern the rule asks for. */
    armed: boolean;
    /** Digit the bot waits for; always one of the losing touch digits. */
    gate_digit: number;
    previous_digit: number | null;
    last_digit: number | null;
    previous_share: number | null;
    floor: number;
    touch: number[];
};
 
export type LogicCandidateEvidence = {
    engine: 'logic';
    mode: 'over_under' | 'multilayer' | 'appearance' | 'all_digits';
    /** True when every clause of the rule holds on this market right now. */
    validated: boolean;
    /** How close the market's own 0–9 percentages are to every clause (0–1). */
    closeness?: number;
    window: number;
    threshold: number;
    /** Rule clauses that hold right now, in plain language. */
    checks: string[];
    /** Extra context: momentum layer, layers, decision maker. */
    notes: string[];
    least_digit: number;
    most_digits: number[];
    entry: LogicEntry;
    /** What makes the analyser stop trading this market. */
    exit_rule: string;
    appearance: AppearanceStats[];
    layers?: LayerPrediction[];
    decision?: { digit: number; votes: number; margin: number; agreement: number };
};
 
export type OverUnderSpec = {
    contract: 'DIGITOVER' | 'DIGITUNDER';
    target: number;
    suppressed: number[];
    least_in: number[];
    above: number[];
    top_two_in: number[];
    entry_prev: number[];
    entry_floor: number;
    entry_touch: number[];
};
 
type SpecBody = Omit<OverUnderSpec, 'contract' | 'target'>;
 
/**
 * The eight rules the user pinned, verbatim. Each one lists the digits that
 * must stay cold, where the coldest digit must sit, which winning digits must
 * stay warm, and the exact two-tick entry pattern.
 */
const PINNED_SPECS: Record<'DIGITOVER' | 'DIGITUNDER', Record<number, SpecBody>> = {
    DIGITOVER: {
        0: {
            suppressed: [0, 1],
            least_in: [0, 1],
            above: range(3, 9),
            top_two_in: range(4, 9),
            entry_prev: range(4, 9),
            entry_floor: LOGIC_ENTRY_FLOOR,
            entry_touch: [0, 1],
        },
        1: {
            suppressed: range(0, 2),
            least_in: range(0, 2),
            above: range(3, 9),
            top_two_in: range(4, 9),
            entry_prev: range(5, 9),
            entry_floor: LOGIC_SHARE_FLOOR,
            entry_touch: [0, 1],
        },
        2: {
            suppressed: range(0, 3),
            least_in: range(0, 2),
            above: range(3, 9),
            top_two_in: range(4, 9),
            entry_prev: range(5, 9),
            entry_floor: LOGIC_SHARE_FLOOR,
            entry_touch: [0, 1],
        },
        3: {
            suppressed: range(0, 3),
            least_in: range(0, 3),
            above: range(4, 9),
            top_two_in: range(5, 9),
            entry_prev: range(5, 9),
            entry_floor: LOGIC_SHARE_FLOOR,
            entry_touch: range(0, 2),
        },
    },
    DIGITUNDER: {
        9: {
            suppressed: [9, 8],
            least_in: [9, 8],
            above: range(1, 7),
            top_two_in: range(1, 6),
            entry_prev: range(1, 7),
            entry_floor: LOGIC_ENTRY_FLOOR,
            entry_touch: [9],
        },
        8: {
            suppressed: range(7, 9),
            least_in: [9, 8],
            above: range(1, 7),
            top_two_in: range(1, 6),
            entry_prev: range(1, 6),
            entry_floor: LOGIC_ENTRY_FLOOR,
            entry_touch: [8, 9],
        },
        7: {
            suppressed: range(6, 9),
            least_in: range(7, 9),
            above: range(1, 6),
            top_two_in: range(1, 5),
            entry_prev: range(1, 6),
            entry_floor: LOGIC_ENTRY_FLOOR,
            entry_touch: [8, 9],
        },
        6: {
            suppressed: range(6, 9),
            least_in: range(7, 9),
            above: range(1, 5),
            top_two_in: range(1, 5),
            entry_prev: range(1, 5),
            entry_floor: LOGIC_ENTRY_FLOOR,
            entry_touch: range(7, 9),
        },
    },
};
 
/** Same logic for the remaining barriers, so every selectable digit is covered. */
const derivedSpec = (contract: 'DIGITOVER' | 'DIGITUNDER', target: number): SpecBody => {
    if (contract === 'DIGITOVER') {
        const suppressed = range(0, target);
        return {
            suppressed,
            least_in: suppressed,
            above: range(target + 1, 9),
            top_two_in: range(Math.min(9, target + 2), 9),
            entry_prev: range(Math.min(9, target + 2), 9),
            entry_floor: LOGIC_ENTRY_FLOOR,
            entry_touch: suppressed,
        };
    }
    const suppressed = range(target, 9);
    return {
        suppressed,
        least_in: suppressed,
        above: range(1, target - 1),
        top_two_in: range(1, Math.max(1, target - 2)),
        entry_prev: range(1, target - 1),
        entry_floor: LOGIC_ENTRY_FLOOR,
        entry_touch: suppressed,
    };
};
 
export const overUnderSpec = (
    contract: 'DIGITOVER' | 'DIGITUNDER',
    target: number
): OverUnderSpec | null => {
    if (!Number.isInteger(target)) return null;
    if (contract === 'DIGITOVER' && (target < 0 || target > 8)) return null;
    if (contract === 'DIGITUNDER' && (target < 1 || target > 9)) return null;
    const body = PINNED_SPECS[contract][target] ?? derivedSpec(contract, target);
    return { contract, target, ...body };
};
 
const windowDigits = (digits: number[], window: number): number[] => {
    if (window >= digits.length) return digits;
    return digits.slice(digits.length - Math.max(0, window));
};
 
export const digitShares = (digits: number[], window = digits.length): DigitShare[] => {
    const sample = windowDigits(digits, window);
    const counts = DIGITS.map(() => 0);
    sample.forEach(digit => {
        if (digit >= 0 && digit <= 9) counts[digit] += 1;
    });
    const total = sample.length || 1;
    return DIGITS.map(digit => ({ digit, count: counts[digit], share: counts[digit] / total }));
};
 
const leastDigit = (shares: DigitShare[]): number =>
    shares.reduce((best, row) => (row.share < best.share ? row : best), shares[0]).digit;
 
const mostDigits = (shares: DigitShare[], count = 2): number[] =>
    shares
        .slice()
        .sort((a, b) => b.share - a.share || a.digit - b.digit)
        .slice(0, count)
        .map(row => row.digit);
 
/** Every digit's fetched percentage on one line, e.g. `0 9.40% · 1 10.10% · …`. */
export const describeDigitPercentages = (shares: DigitShare[], window?: number): string =>
    `${window ? `last ${window} ticks · ` : ''}${shares
        .map(row => `${row.digit} ${(row.share * 100).toFixed(2)}%`)
        .join(' · ')}`;
 
/** Frequency, gaps and appear/disappear rhythm for every digit. */
export const appearanceStats = (digits: number[], window = digits.length): AppearanceStats[] => {
    const sample = windowDigits(digits, window);
    const total = sample.length;
    const recent = windowDigits(sample, LOGIC_MOMENTUM_WINDOW);
    const shares = digitShares(sample);
    const recent_shares = digitShares(recent);
    return DIGITS.map(digit => {
        const indices: number[] = [];
        sample.forEach((value, index) => {
            if (value === digit) indices.push(index);
        });
        let run = 0;
        let max_gap = 0;
        sample.forEach(value => {
            if (value === digit) {
                max_gap = Math.max(max_gap, run);
                run = 0;
            } else {
                run += 1;
            }
        });
        max_gap = Math.max(max_gap, run);
        const gaps: number[] = [];
        indices.forEach((index, order) => {
            if (order > 0) gaps.push(index - indices[order - 1]);
        });
        const mean_gap = gaps.length
            ? gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length
            : total || 1;
        const last = indices[indices.length - 1];
        return {
            digit,
            count: shares[digit].count,
            share: shares[digit].share,
            recent_count: recent_shares[digit].count,
            recent_share: recent_shares[digit].share,
            trend: recent_shares[digit].share - shares[digit].share,
            gap: last === undefined ? total : total - 1 - last,
            appearances: indices.length,
            mean_gap,
            max_gap,
        };
    });
};
 
export type OverUnderVerdict = {
    ok: boolean;
    /** 1 when every clause holds; otherwise how near the market is to all of them. */
    closeness: number;
    failures: string[];
    checks: string[];
    shares: DigitShare[];
    least: number;
    most: number[];
    entry: LogicEntry;
    momentum_ok: boolean;
    recent_suppressed_share: number;
    baseline_suppressed_share: number;
};
 
/** Applies one Over/Under rule to the market's own tick history. */
export const checkOverUnder = (
    digits: number[],
    contract: 'DIGITOVER' | 'DIGITUNDER',
    target: number
): OverUnderVerdict | null => {
    const spec = overUnderSpec(contract, target);
    if (!spec) return null;
    const sample = windowDigits(digits, ENSEMBLE_HISTORY_LIMIT);
    const shares = digitShares(sample);
    const by_digit = (digit: number): number => shares[digit]?.share ?? 0;
    const failures: string[] = [];
    const checks: string[] = [];
 
    const cold = spec.suppressed.every(digit => by_digit(digit) < LOGIC_SHARE_FLOOR);
    if (cold) {
        checks.push(
            `Digits ${spec.suppressed.join(', ')} are all below ${(LOGIC_SHARE_FLOOR * 100).toFixed(1)}%.`
        );
    } else {
        const hot = spec.suppressed.filter(digit => by_digit(digit) >= LOGIC_SHARE_FLOOR);
        failures.push(
            `Digits ${hot
                .map(digit => `${digit} (${(by_digit(digit) * 100).toFixed(2)}%)`)
                .join(', ')} are at or above the ${(LOGIC_SHARE_FLOOR * 100).toFixed(1)}% floor.`
        );
    }
 
    const least = leastDigit(shares);
    if (spec.least_in.includes(least)) {
        checks.push(
            `The least appearing digit is ${least} (${(by_digit(least) * 100).toFixed(2)}%), inside ${spec.least_in.join(
                ', '
            )}.`
        );
    } else {
        failures.push(
            `The least appearing digit is ${least}, but the rule needs the coldest digit inside ${spec.least_in.join(
                ', '
            )}.`
        );
    }
 
    const warm_hits = spec.above.filter(digit => by_digit(digit) > LOGIC_SHARE_FLOOR);
    const warm = warm_hits.length * 2 > spec.above.length;
    if (warm) {
        checks.push(
            `${warm_hits.length} of ${spec.above.length} digits ${spec.above[0]}–${spec.above[spec.above.length - 1]} are above ${(
                LOGIC_SHARE_FLOOR * 100
            ).toFixed(1)}%.`
        );
    } else {
        failures.push(
            `Only ${warm_hits.length} of ${spec.above.length} winning-side digits are above the ${(
                LOGIC_SHARE_FLOOR * 100
            ).toFixed(1)}% floor.`
        );
    }
 
    const most = mostDigits(shares);
    const top_two = most.slice(0, 2).every(digit => spec.top_two_in.includes(digit));
    if (top_two) {
        checks.push(
            `The two most appearing digits (${most[0]}, ${most[1]}) are both inside ${spec.top_two_in[0]}–${
                spec.top_two_in[spec.top_two_in.length - 1]
            }.`
        );
    } else {
        failures.push(
            `The two most appearing digits are ${most[0]} and ${most[1]}, outside the winning side ${spec.top_two_in[0]}–${
                spec.top_two_in[spec.top_two_in.length - 1]
            }.`
        );
    }
 
    const recent = digitShares(windowDigits(sample, LOGIC_MOMENTUM_WINDOW));
    const recent_by = (digit: number): number => recent[digit]?.share ?? 0;
    const recent_n = Math.min(LOGIC_MOMENTUM_WINDOW, sample.length);
    const rising = spec.suppressed.filter(digit => {
        const baseline = by_digit(digit);
        return recent_by(digit) > baseline + momentumMargin(baseline, recent_n);
    });
    const recent_suppressed_share = spec.suppressed.reduce((sum, digit) => sum + recent_by(digit), 0);
    const baseline_suppressed_share = spec.suppressed.reduce((sum, digit) => sum + by_digit(digit), 0);
    const total_rising =
        recent_suppressed_share > baseline_suppressed_share + momentumMargin(baseline_suppressed_share, recent_n);
    const momentum_ok = !rising.length && !total_rising;
    if (momentum_ok) {
        checks.push(
            `The last ${LOGIC_MOMENTUM_WINDOW} ticks confirm the losing digits are not gaining momentum.`
        );
    } else if (rising.length) {
        failures.push(
            `Momentum check: digit${rising.length > 1 ? 's' : ''} ${rising.join(', ')} gained share in the last ${LOGIC_MOMENTUM_WINDOW} ticks.`
        );
    } else {
        failures.push(`Momentum check: the losing digits gained share in the last ${LOGIC_MOMENTUM_WINDOW} ticks.`);
    }
 
    const previous_digit = sample.length >= 2 ? sample[sample.length - 2] : null;
    const last_digit = sample.length ? sample[sample.length - 1] : null;
    const gate_pool = spec.entry_touch
        .slice()
        .sort((a, b) => by_digit(b) - by_digit(a) || a - b);
    const gate_digit = gate_pool[0] ?? spec.entry_touch[0];
    const previous_share = previous_digit === null ? null : by_digit(previous_digit);
    const armed =
        previous_digit !== null &&
        last_digit !== null &&
        spec.entry_prev.includes(previous_digit) &&
        (previous_share ?? 0) > spec.entry_floor &&
        spec.entry_touch.includes(last_digit);
    if (armed) {
        checks.push(
            `Entry pattern fired: ${previous_digit} (${(previous_share! * 100).toFixed(2)}%) was above the ${(
                spec.entry_floor * 100
            ).toFixed(1)}% entry floor, then ${last_digit} touched the losing side.`
        );
    } else {
        checks.push(
            `Entry waits for a winning-side tick above ${(spec.entry_floor * 100).toFixed(
                1
            )}% followed by a tick in ${spec.entry_touch.join(', ')}.`
        );
    }
 
    // Every clause is scored 0–1 so a market that nearly holds the rule can be
    // ranked above one that is far off, even when neither is fully validated.
    const cold_clause =
        spec.suppressed.reduce((sum, digit) => sum + coldCloseness(by_digit(digit)), 0) /
        Math.max(1, spec.suppressed.length);
    const least_inside = spec.least_in.includes(least);
    const least_clause = least_inside
        ? 1
        : clamp01(
              1 -
                  Math.abs(by_digit(least) - Math.min(...spec.least_in.map(by_digit))) / LOGIC_SHARE_FLOOR
          );
    const warm_clause = clamp01(warm_hits.length / Math.max(1, spec.above.length));
    const top_clause = most.filter(digit => spec.top_two_in.includes(digit)).length / 2;
    const momentum_clause = momentum_ok
        ? 1
        : clamp01(1 - Math.max(0, recent_suppressed_share - baseline_suppressed_share) / LOGIC_SHARE_FLOOR);
    const closeness =
        failures.length === 0
            ? 1
            : (cold_clause + least_clause + warm_clause + top_clause + momentum_clause) / OVER_UNDER_CLAUSES;
 
    return {
        ok: failures.length === 0,
        closeness,
        failures,
        checks,
        shares,
        least,
        most,
        momentum_ok,
        recent_suppressed_share,
        baseline_suppressed_share,
        entry: {
            armed,
            gate_digit,
            previous_digit,
            last_digit,
            previous_share,
            floor: spec.entry_floor,
            touch: spec.entry_touch,
        },
    };
};
 
const logicRegime = (momentum_ok: boolean, warm_ratio: number): RegimeLabel =>
    !momentum_ok ? 'changing' : warm_ratio >= 0.75 ? 'stable' : 'low_variability';
 
const makeCandidate = (
    sample: ScanSample,
    contract: DigitContract,
    target: number,
    probability: number,
    reliability: number,
    stability: number,
    favourite_digit: number,
    window: number,
    logic: LogicCandidateEvidence,
    entry_digit: number,
    regime: RegimeLabel
): ScanCandidate => {
    const winning = winningDigits(contract, target);
    const baseline = winning.length / 10;
    const interval = probabilityInterval(probability, Math.max(1, window));
    const test = proportionTest(probability * window, window, baseline, 'two-sided');
    const duration = suggestedDurationFromStability(stability);
    const last_digit = sample.digits.length ? sample.digits[sample.digits.length - 1] : null;
    return {
        symbol: sample.symbol,
        market_name: sample.name || sample.symbol,
        contract,
        target,
        label: `${CONTRACT_LABELS[contract]} ${target}`,
        probability,
        probability_low: interval.low,
        probability_high: interval.high,
        baseline,
        edge_prior: probability - baseline,
        sample_size: window,
        regime,
        reliability,
        brier: 0,
        favourite_digit,
        entry_digit,
        entry_basis: 'logic_rule',
        entry_support: null,
        entry_rate: null,
        entry_safety: null,
        entry_horizon: null,
        entry_verified: logic.entry.armed,
        suggested_duration: duration,
        duration_basis: 'model_stability',
        last_digit,
        stability,
        z: test.z,
        p_value: test.p_value,
        q_value: test.p_value,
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
        score: reliability * 0.7 + stability * 0.3 + 0.15 * (logic.closeness ?? 0),
        logic,
    };
};
 
const overUnderCandidate = (
    sample: ScanSample,
    contract: 'DIGITOVER' | 'DIGITUNDER',
    target: number,
    verdict: OverUnderVerdict,
    appearance: AppearanceStats[]
): ScanCandidate | null => {
    const window = Math.min(sample.digits.length, ENSEMBLE_HISTORY_LIMIT);
    const winning = winningDigits(contract, target);
    const probability = winning.reduce((sum, digit) => sum + (verdict.shares[digit]?.share ?? 0), 0);
    if (!(probability > 0)) return null;
    const by_digit = (digit: number): number => verdict.shares[digit]?.share ?? 0;
    const spec = overUnderSpec(contract, target)!;
    const below_margin =
        spec.suppressed.reduce((sum, digit) => sum + Math.max(0, LOGIC_SHARE_FLOOR - by_digit(digit)), 0) /
        (spec.suppressed.length * LOGIC_SHARE_FLOOR);
    const warm_ratio =
        spec.above.filter(digit => by_digit(digit) > LOGIC_SHARE_FLOOR).length / Math.max(1, spec.above.length);
    const reliability = clamp01((0.5 + 0.3 * below_margin + 0.2 * warm_ratio) * (verdict.ok ? 1 : 0.75));
    const stability = clamp01(warm_ratio * 0.7 + (verdict.momentum_ok ? 0.3 : 0));
    const evidence: LogicCandidateEvidence = {
        engine: 'logic',
        mode: 'over_under',
        validated: verdict.ok,
        closeness: verdict.closeness,
        window,
        threshold: LOGIC_SHARE_FLOOR,
        checks: verdict.checks,
        notes: [
            `Digit percentages in ${sample.symbol} over the last ${window} ticks: ${describeDigitPercentages(
                verdict.shares
            )}.`,
            ...(verdict.ok
                ? []
                : [
                      `Rule not fully met: ${verdict.failures.join(' ')} The signal uses the strongest market for this rule.`,
                      `${OVER_UNDER_CLAUSES - verdict.failures.length}/${OVER_UNDER_CLAUSES} clauses hold; closeness ${(
                          verdict.closeness * 100
                      ).toFixed(0)}%.`,
                  ]),
            `Rule ${CONTRACT_LABELS[contract]} ${target}: ${spec.suppressed.length} losing digit(s), the coldest of them inside ${spec.least_in.join(
                ', '
            )}, and the two most appearing digits inside ${spec.top_two_in[0]}–${
                spec.top_two_in[spec.top_two_in.length - 1]
            }.`,
            `Last ${LOGIC_MOMENTUM_WINDOW} ticks: losing digits ${(verdict.recent_suppressed_share * 100).toFixed(
                2
            )}% versus ${(verdict.baseline_suppressed_share * 100).toFixed(2)}% over the window.`,
        ],
        least_digit: verdict.least,
        most_digits: verdict.most,
        entry: verdict.entry,
        exit_rule: `Stop trading ${sample.symbol} when the least appearing digit leaves ${spec.least_in.join(
            ', '
        )}, becomes the most appearing digit, or the losing digits start gaining in the last ${LOGIC_MOMENTUM_WINDOW} ticks.`,
        appearance,
    };
    return makeCandidate(
        sample,
        contract,
        target,
        probability,
        reliability,
        stability,
        verdict.most[0] ?? 0,
        window,
        evidence,
        verdict.entry.gate_digit,
        logicRegime(verdict.momentum_ok, warm_ratio)
    );
};
 
type LayerReading = LayerPrediction & { scores: number[] };
 
const buildDiffLayers = (digits: number[]): LayerReading[] => {
    const requested = DIFF_LAYERS.filter(window => window <= Math.max(200, digits.length));
    const windows = requested.length ? requested : [digits.length];
    return windows.map(window => {
        const shares = digitShares(digits, window);
        const recent = digitShares(windowDigits(digits, window), LOGIC_MOMENTUM_WINDOW);
        // A digit is the safest to exclude when it is cold AND cooling, plus the
        // gap pressure of how long it has already been away.
        const scores = DIGITS.map(digit => {
            const cold = 0.1 - shares[digit].share;
            const cooling = Math.max(0, shares[digit].share - recent[digit].share);
            return cold + cooling * 0.5;
        });
        const digit = scores.reduce((best, score, index) => (scores[best] < score ? index : best), 0);
        return {
            window,
            digit,
            share: shares[digit].share,
            trend: recent[digit].share - shares[digit].share,
            scores,
        };
    });
};
 
const diffDecision = (layers: LayerReading[]) => {
    const total_weight = layers.reduce((sum, layer) => sum + layer.window, 0) || 1;
    const totals = DIGITS.map(() => 0);
    layers.forEach(layer => {
        layer.scores.forEach((score, digit) => {
            totals[digit] += (score * layer.window) / total_weight;
        });
    });
    const ordered = DIGITS.slice().sort((a, b) => totals[b] - totals[a] || a - b);
    const digit = ordered[0];
    const votes = layers.filter(layer => layer.digit === digit).length;
    const margin = totals[ordered[0]] - totals[ordered[1]];
    return { digit, votes, margin, agreement: layers.length ? votes / layers.length : 0, totals };
};
 
const diffCandidates = (
    sample: ScanSample,
    settings: LogicSettings,
    appearance: AppearanceStats[]
): ScanCandidate[] => {
    const digits = sample.digits;
    if (!digits.length) return [];
    const layers = buildDiffLayers(digits);
    const decision = diffDecision(layers);
    const window = Math.min(digits.length, ENSEMBLE_HISTORY_LIMIT);
    const shares = digitShares(digits, window);
    const allowed =
        settings.digits.DIGITDIFF.length > 0
            ? settings.digits.DIGITDIFF.filter(digit => digit >= 0 && digit <= 9)
            : DIGITS;
    const target =
        settings.DIGITDIFF === 'appearance'
            ? [...allowed].sort((a, b) => shares[a].share - shares[b].share || a - b)[0]
            : allowed.includes(decision.digit)
              ? decision.digit
              : [...allowed].sort((a, b) => shares[a].share - shares[b].share || a - b)[0];
    if (target === undefined) return [];
    const layer_rows: LayerPrediction[] = layers.map(layer => ({
        window: layer.window,
        digit: layer.digit,
        share: layer.share,
        trend: layer.trend,
    }));
    const coldest = appearance.reduce((best, row) => (row.share < best.share ? row : best), appearance[0]);
    const validated =
        settings.DIGITDIFF === 'multilayer'
            ? decision.votes >= Math.max(1, layers.length - 1) && decision.agreement >= 0.75
            : (appearance[target].share < LOGIC_SHARE_FLOOR && appearance[target].gap >= appearance[target].mean_gap);
    const closeness = validated
        ? 1
        : settings.DIGITDIFF === 'multilayer'
          ? clamp01(decision.agreement)
          : clamp01(
                0.5 * coldCloseness(appearance[target].share) +
                    0.5 *
                        clamp01(
                            appearance[target].mean_gap > 0
                                ? appearance[target].gap / appearance[target].mean_gap
                                : 1
                        )
            );
    const digit_note = `Digit percentages in ${sample.symbol} over the last ${window} ticks: ${describeDigitPercentages(
        shares
    )}.`;
    const evidence: LogicCandidateEvidence = {
        engine: 'logic',
        mode: settings.DIGITDIFF,
        validated,
        closeness,
        window,
        threshold: LOGIC_SHARE_FLOOR,
        checks:
            settings.DIGITDIFF === 'multilayer'
                ? layers.map(
                      layer =>
                          `${layer.window}-tick layer: ${layer.digit} (${(layer.share * 100).toFixed(2)}%) is the coldest digit.`
                  )
                : [
                      `Most/least appearance view: ${coldest.digit} is the coldest digit (${(
                          coldest.share * 100
                      ).toFixed(2)}%, gap ${coldest.gap}, mean gap ${coldest.mean_gap.toFixed(1)}).`,
                  ],
        notes: [
            digit_note,
            ...(settings.DIGITDIFF === 'multilayer'
                ? [
                      `Final decision maker merged ${layers.length} layers: digit ${decision.digit} won ${decision.votes}/${layers.length} votes, margin ${(decision.margin * 100).toFixed(2)} points against the next digit.`,
                      `Digits are tracked as they appear and disappear: gap, mean gap and longest absence are compared across 1000/500/200 ticks.`,
                  ]
                : [
                      `Appearance tracking: the least appearing digit is ${coldest.digit}, absent for ${coldest.gap} ticks; its average gap is ${coldest.mean_gap.toFixed(
                          1
                      )} and its longest absence is ${coldest.max_gap} ticks.`,
                  ]),
            ...(validated ? [] : [`Rule closeness ${(closeness * 100).toFixed(0)}%.`]),
        ],
        least_digit: coldest.digit,
        most_digits: mostDigits(shares),
        entry: {
            armed: true,
            gate_digit: shares
                .slice()
                .filter(row => row.digit !== target)
                .sort((a, b) => b.share - a.share || a.digit - b.digit)[0].digit,
            previous_digit: digits.length >= 2 ? digits[digits.length - 2] : null,
            last_digit: digits[digits.length - 1] ?? null,
            previous_share: null,
            floor: LOGIC_SHARE_FLOOR,
            touch: [],
        },
        exit_rule: `Stop trading ${sample.symbol} when ${target} starts appearing on the winning side of the dot distribution, or when another digit takes over as the coldest.`,
        appearance,
        layers: layer_rows,
        decision: {
            digit: decision.digit,
            votes: decision.votes,
            margin: decision.margin,
            agreement: decision.agreement,
        },
    };
    const share = shares[target]?.share ?? 0.1;
    const probability = 1 - share;
    const reliability = clamp01(0.5 + 0.4 * decision.agreement);
    const stability = clamp01(decision.agreement);
    return [
        makeCandidate(
            sample,
            'DIGITDIFF',
            target,
            probability,
            reliability,
            stability,
            evidence.most_digits[0] ?? 0,
            window,
            evidence,
            evidence.entry.gate_digit,
            'stable'
        ),
    ];
};
 
const matchCandidates = (
    sample: ScanSample,
    settings: LogicSettings,
    appearance: AppearanceStats[]
): ScanCandidate[] => {
    const digits = sample.digits;
    if (!digits.length) return [];
    const window = Math.min(digits.length, ENSEMBLE_HISTORY_LIMIT);
    const shares = digitShares(digits, window);
    const allowed =
        settings.digits.DIGITMATCH.length > 0
            ? settings.digits.DIGITMATCH.filter(digit => digit >= 0 && digit <= 9)
            : DIGITS;
    const scored = allowed.map(digit => {
        const row = appearance[digit];
        const due = row.mean_gap > 0 ? Math.min(3, row.gap / row.mean_gap) / 3 : 0;
        return {
            digit,
            row,
            probability: 0.6 * row.share + 0.4 * row.recent_share,
            score: row.share + Math.max(0, row.trend) * 0.5 + due * 0.05,
        };
    });
    const due_now =
        settings.DIGITMATCH === 'appearance'
            ? scored.filter(item => item.row.gap >= item.row.mean_gap)
            : scored;
    const finalists = (due_now.length ? due_now : scored.slice().sort((a, b) => b.score - a.score).slice(0, 2))
        .slice()
        .sort((a, b) => b.score - a.score);
    const coldest = appearance.reduce((best, row) => (row.share < best.share ? row : best), appearance[0]);
    const hottest = appearance.reduce((best, row) => (row.share > best.share ? row : best), appearance[0]);
    return finalists
        .filter(item => item.probability > 0)
        .map(item => {
            const due = item.row.mean_gap > 0 ? item.row.gap >= item.row.mean_gap : item.row.gap > 0;
            const validated = due && item.probability > 0.1;
            const due_ratio =
                item.row.mean_gap > 0 ? clamp01(item.row.gap / item.row.mean_gap) : item.row.gap > 0 ? 1 : 0;
            const closeness = validated
                ? 1
                : clamp01(0.7 * due_ratio + 0.3 * clamp01(item.probability / 0.15));
            const evidence: LogicCandidateEvidence = {
                engine: 'logic',
                mode: settings.DIGITMATCH === 'appearance' ? 'appearance' : 'all_digits',
                validated,
                closeness,
                window,
                threshold: LOGIC_SHARE_FLOOR,
                checks: [
                    `Digit ${item.digit}: ${(item.row.share * 100).toFixed(2)}% over the window, ${(
                        item.row.recent_share * 100
                    ).toFixed(2)}% over the last ${LOGIC_MOMENTUM_WINDOW} ticks (trend ${
                        item.row.trend >= 0 ? '+' : ''
                    }${(item.row.trend * 100).toFixed(2)} points).`,
                    `Appearance rhythm: currently absent for ${item.row.gap} ticks; average gap ${item.row.mean_gap.toFixed(
                        1
                    )}, longest absence ${item.row.max_gap}.`,
                    due
                        ? `Digit ${item.digit} is due: absent ${item.row.gap} ticks against an average gap of ${item.row.mean_gap.toFixed(
                              1
                          )}.`
                        : `Digit ${item.digit} is not yet past its average gap (${item.row.gap} of ${item.row.mean_gap.toFixed(
                              1
                          )} ticks).`,
                ],
                notes: [
                    `Digit percentages in ${sample.symbol} over the last ${window} ticks: ${describeDigitPercentages(
                        shares
                    )}.`,
                    settings.DIGITMATCH === 'appearance'
                        ? `Most/least appearance view picked digits whose current gap is at least their average gap. Most appearing: ${hottest.digit} (${(
                              hottest.share * 100
                          ).toFixed(2)}%); least appearing: ${coldest.digit} (${(coldest.share * 100).toFixed(2)}%).`
                        : `All-digits analysis scored every allowed digit; the hottest is ${hottest.digit} (${(
                              hottest.share * 100
                          ).toFixed(2)}%) and the coldest is ${coldest.digit} (${(coldest.share * 100).toFixed(2)}%).`,
                    ...(validated ? [] : [`Rule closeness ${(closeness * 100).toFixed(0)}%.`]),
                ],
                least_digit: coldest.digit,
                most_digits: mostDigits(shares),
                entry: {
                    armed: true,
                    gate_digit: item.digit,
                    previous_digit: digits.length >= 2 ? digits[digits.length - 2] : null,
                    last_digit: digits[digits.length - 1] ?? null,
                    previous_share: null,
                    floor: LOGIC_SHARE_FLOOR,
                    touch: [],
                },
                exit_rule: `Stop trading ${sample.symbol} when ${item.digit} stops appearing on the expected rhythm (its gap falls well below its average) or another digit takes over the appearance pattern.`,
                appearance,
            };
            const reliability = clamp01(0.45 + Math.abs(item.row.trend) * 4 + (item.row.share - 0.1) * 2);
            const stability = clamp01(0.5 + item.row.trend * 4);
            return makeCandidate(
                sample,
                'DIGITMATCH',
                item.digit,
                clamp01(item.probability),
                reliability,
                stability,
                hottest.digit,
                window,
                evidence,
                item.digit,
                'stable'
            );
        });
};
 
export type LogicMarketResult = {
    evaluation: MarketEvaluation;
    failures: string[];
};
 
/**
 * One market, one logic pass. Each contract receives only the candidates its
 * rule actually supports; failed Over/Under rules return no candidate and a
 * plain-language reason instead of a weaker signal.
 */
export const evaluateLogicMarket = (
    sample: ScanSample,
    family: FamilyScope,
    targets: ScanTargets | undefined,
    settings: LogicSettings,
    precomputed?: EnsembleReport
): LogicMarketResult => {
    const ensemble = precomputed ?? buildEnsemble(sample.digits);
    const by_family: MarketEvaluation['by_family'] = {
        DIGITMATCH: [],
        DIGITDIFF: [],
        DIGITOVER: [],
        DIGITUNDER: [],
    };
    const failures: string[] = [];
    if (!sample.digits.length) {
        return {
            evaluation: { candidates: [], by_family, ensemble, reversion: analyseReversion([]) },
            failures,
        };
    }
    const appearance = appearanceStats(sample.digits, ENSEMBLE_HISTORY_LIMIT);
    const scoped: ScanFamily[] =
        family === 'ALL' ? ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER'] : [family];
    const families = hasTargets(targets)
        ? scoped.filter(contract => targets?.[contract] !== undefined)
        : scoped;
    for (const contract of families) {
        if (contract === 'DIGITOVER' || contract === 'DIGITUNDER') {
            const pin = targets?.[contract];
            const barriers = typeof pin === 'number' ? [pin] : barrierTargets(contract);
            for (const target of barriers) {
                const verdict = checkOverUnder(sample.digits, contract, target);
                if (!verdict) {
                    failures.push(`${sample.symbol}: ${CONTRACT_LABELS[contract]} ${target} has no logic rule.`);
                    continue;
                }
                if (!verdict.ok) {
                    failures.push(`${sample.symbol} · ${CONTRACT_LABELS[contract]} ${target}: ${verdict.failures[0]}`);
                }
                // Every barrier still produces its best evidence-only candidate so
                // a rule that is not fully met on one market can never leave the
                // scan without a signal; the tier marks it as a partial match.
                const candidate = overUnderCandidate(sample, contract, target, verdict, appearance);
                if (candidate) by_family[contract].push(candidate);
            }
        } else if (contract === 'DIGITDIFF') {
            by_family.DIGITDIFF.push(...diffCandidates(sample, settings, appearance));
        } else {
            by_family.DIGITMATCH.push(...matchCandidates(sample, settings, appearance));
        }
    }
    // The strongest rule (validated first, then the safest margin) leads each
    // family so quoting and per-family summaries quote the best barrier.
    (Object.keys(by_family) as ScanFamily[]).forEach(contract => {
        by_family[contract] = by_family[contract]
            .slice()
            .sort((a, b) => {
                const validated = Number(Boolean(b.logic?.validated)) - Number(Boolean(a.logic?.validated));
                if (validated !== 0) return validated;
                if (b.score !== a.score) return b.score - a.score;
                return a.target - b.target;
            });
    });
    const candidates = [
        ...by_family.DIGITMATCH,
        ...by_family.DIGITDIFF,
        ...by_family.DIGITOVER,
        ...by_family.DIGITUNDER,
    ];
    return { evaluation: { candidates, by_family, ensemble, reversion: analyseReversion(sample.digits) }, failures };
};
 
/**
 * Lets the live ensemble learn from the rule engine. For every barrier the two
 * engines both scored, the fused result keeps the rule's candidate whenever the
 * rule validates it (the strongest evidence available), and otherwise keeps the
 * ensemble's own candidate while inheriting the rule's reliability floor. The AI
 * result therefore always contains every rule-validated signal, so it can never
 * be weaker than the pure rule scan, while ensemble-only evidence still ranks on
 * top where the rule does not apply.
 */
export const fuseWithRuleEvidence = (ai: MarketEvaluation, rule: MarketEvaluation): MarketEvaluation => {
    const ruleByKey = new Map<string, ScanCandidate>();
    for (const candidate of rule.candidates) {
        ruleByKey.set(`${candidate.contract}:${candidate.target}`, candidate);
    }
    const families = Object.keys(ai.by_family) as ScanFamily[];
    const by_family: MarketEvaluation['by_family'] = {
        DIGITMATCH: [],
        DIGITDIFF: [],
        DIGITOVER: [],
        DIGITUNDER: [],
    };
    const seen = new Set<string>();
    for (const family of families) {
        const rows: ScanCandidate[] = ai.by_family[family].map(ai_candidate => {
            const key = `${ai_candidate.contract}:${ai_candidate.target}`;
            seen.add(key);
            const rule_candidate = ruleByKey.get(key);
            if (rule_candidate?.logic?.validated) return rule_candidate;
            if (rule_candidate && rule_candidate.reliability > ai_candidate.reliability) {
                return { ...ai_candidate, reliability: rule_candidate.reliability };
            }
            return ai_candidate;
        });
        // A rule-validated barrier the ensemble did not score still enters the
        // result, so adopting the rule model is never lossy.
        for (const rule_candidate of rule.by_family[family]) {
            const key = `${rule_candidate.contract}:${rule_candidate.target}`;
            if (seen.has(key) || !rule_candidate.logic?.validated) continue;
            seen.add(key);
            rows.push(rule_candidate);
        }
        rows.sort((a, b) => {
            const validated = Number(Boolean(b.logic?.validated)) - Number(Boolean(a.logic?.validated));
            if (validated !== 0) return validated;
            if (b.edge_prior !== a.edge_prior) return b.edge_prior - a.edge_prior;
            return b.probability - a.probability;
        });
        by_family[family] = rows;
    }
    const candidates = families.flatMap(family => by_family[family]);
    return { candidates, by_family, ensemble: ai.ensemble, reversion: ai.reversion };
};

export type LogicExit = { exit: boolean; reason: string | null; least: number; most: number }; 
/**
 * Session exit check. The market is dropped the moment its coldest digit joins
 * the winning side, becomes the most appearing digit, or the 200-tick layer
 * shows the losing digits gaining.
 */
export const logicExit = (
    digits: number[],
    contract: DigitContract,
    target: number
): LogicExit => {
    const shares = digitShares(digits, ENSEMBLE_HISTORY_LIMIT);
    const least = leastDigit(shares);
    const most = mostDigits(shares, 1)[0];
    if (contract === 'DIGITOVER' || contract === 'DIGITUNDER') {
        const spec = overUnderSpec(contract, target);
        const verdict = checkOverUnder(digits, contract, target);
        if (!spec || !verdict) return { exit: false, reason: null, least, most };
        const winning = winningDigits(contract, target);
        if (winning.includes(least) && !spec.least_in.includes(least)) {
            return {
                exit: true,
                reason: `the least appearing digit (${least}) moved into the winning side.`,
                least,
                most,
            };
        }
        if (least === most) {
            return {
                exit: true,
                reason: `the least appearing digit (${least}) became the most appearing digit.`,
                least,
                most,
            };
        }
        if (!verdict.momentum_ok) {
            return {
                exit: true,
                reason: `the losing digits started gaining momentum in the last ${LOGIC_MOMENTUM_WINDOW} ticks.`,
                least,
                most,
            };
        }
        return { exit: false, reason: null, least, most };
    }
    const winning = winningDigits(contract, target);
    if (least === most && winning.includes(least)) {
        return {
            exit: true,
            reason: `the least appearing digit (${least}) became the most appearing digit.`,
            least,
            most,
        };
    }
    return { exit: false, reason: null, least, most };
};
 
export const sanitizeLogicSettings = (value: unknown): LogicSettings => {
    const raw = value && typeof value === 'object' ? (value as Record<string, any>) : {};
    const digits = raw.digits && typeof raw.digits === 'object' ? raw.digits : {};
    const clean = (list: unknown): number[] =>
        Array.isArray(list)
            ? [...new Set(list.filter(item => Number.isInteger(item) && item >= 0 && item <= 9))].sort(
                  (a, b) => a - b
              ) as number[]
            : [];
    return {
        DIGITDIFF: raw.DIGITDIFF === 'appearance' ? 'appearance' : 'multilayer',
        DIGITMATCH: raw.DIGITMATCH === 'appearance' ? 'appearance' : 'all_digits',
        digits: { DIGITMATCH: clean(digits.DIGITMATCH), DIGITDIFF: clean(digits.DIGITDIFF) },
    };
};
 
export const defaultLogicSettings = (): LogicSettings => sanitizeLogicSettings(DEFAULT_LOGIC);
 