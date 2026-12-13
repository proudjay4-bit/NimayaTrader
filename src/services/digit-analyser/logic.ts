import { winningDigits } from './contracts';
import { buildEnsemble, ENSEMBLE_HISTORY_LIMIT, probabilityInterval, type EnsembleReport, type RegimeLabel } from './ensemble';
import { analyseReversion } from './mean-reversion';
import { proportionTest } from './stat-engine';
import { CONTRACT_LABELS, type DigitContract } from './types';
import { evenOddCandidates, evenOddExit, type ParityEvidence, type ParityStrategyId } from './even-odd';
import {
    barrierTargets,
    hasTargets,
    isGroupFamily,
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
/** Largest allowed gap between the two most appearing digits: 0.3 percentage points. */
export const TOP_TWO_MAX_GAP = 0.003;
/** MODE 3 requires a visible gap: the top two digits must differ by at least 0.1 points. */
export const TOP_TWO_MIN_GAP = 0.001;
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
const clampRuns = (value: number): 1 | 2 => (value === 1 ? 1 : 2);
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
 
/** `differs_pairs` is MODE 3's two independent Differs lanes. */
export type LogicMode = 'multilayer' | 'appearance' | 'differs_pairs';
/**
 * `top_two` is the gap rule behind the AI logic method; `matches_gap` is MODE 3,
 * the same rule with a 0.10–0.30 point range, forced on and revalidated at entry.
 */
export type MatchMode = 'all_digits' | 'appearance' | 'top_two' | 'matches_gap';
 
export type LogicSettings = {
    DIGITDIFF: LogicMode;
    DIGITMATCH: MatchMode;
    /** MODE 4 replaces the pinned Over rule with the Over 2 strategy lanes. */
    over2: boolean;
    /** MODE 3 runs the Matches gap strategy; at least one MODE 3 strategy stays on. */
    matches_on: boolean;
    /** MODE 3 runs the Differs pair strategy; at least one MODE 3 strategy stays on. */
    differs_on: boolean;
    /** MODE 4 runs strategy 1 (statistical entry); at least one lane stays on. */
    over2_mode_one: boolean;
    /** MODE 4 runs strategy 2 (sequence confirmation); at least one lane stays on. */
    over2_mode_two: boolean;
    /** MODE 4 runs strategy 3 (statistical entry with a two-run sequence). */
    over2_mode_three: boolean;
    /** MODE 4 strategy 3 trades the first run only (1) or first then follow-up (2). */
    over2_three_runs: number;
    /** MODE 2 runs the streak-formation strategy; at least one strategy stays on. */
    parity_streak: boolean;
    /** MODE 2 runs the alternation (fast hedge) strategy; at least one stays on. */
    parity_alternation: boolean;
    /** MODE 2 runs the four-digit reversal strategy; at least one stays on. */
    parity_reversal: boolean;
    /** Digits the user restricted the Matches / Differs analysis to; empty means every digit. */
    digits: { DIGITMATCH: number[]; DIGITDIFF: number[] };
};
 
export const DEFAULT_LOGIC: LogicSettings = {
    DIGITDIFF: 'multilayer',
    DIGITMATCH: 'all_digits',
    over2: false,
    matches_on: true,
    differs_on: true,
    over2_mode_one: true,
    over2_mode_two: true,
    over2_mode_three: false,
    over2_three_runs: 2,
    parity_streak: true,
    parity_alternation: true,
    parity_reversal: true,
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
    mode:
        | 'over_under'
        | 'multilayer'
        | 'appearance'
        | 'all_digits'
        | 'top_two'
        | 'matches_gap'
        | 'differs_pairs'
        | 'over2'
        | 'parity';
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
    /** MODE 3 Differs lane state this candidate was built from. */
    differs_lane?: DiffersLaneState;
    /** MODE 4 Over 2 lane state this candidate was built from. */
    over2_lane?: Over2LaneState;
    /** MODE 2 Even/Odd strategy state this candidate was built from. */
    parity?: ParityEvidence;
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
    target: number | null,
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
        label: target === null ? CONTRACT_LABELS[contract] : `${CONTRACT_LABELS[contract]} ${target}`,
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
 
/**
 * Matches rule: the most and second most appearing digits must sit within a
 * narrow gap over the last 1000 ticks. `top_two` allows any gap up to 0.3
 * points; `matches_gap` (MODE 3) requires the gap to stay inside the
 * inclusive 0.10–0.30 point range. The second most appearing digit becomes the
 * match target; the most appearing digit is the entry gate the bot waits for
 * before buying a single-tick contract.
 */
const topTwoMatchCandidates = (
    sample: ScanSample,
    settings: LogicSettings,
    appearance: AppearanceStats[]
): ScanCandidate[] => {
    const range_rule = settings.DIGITMATCH === 'matches_gap';
    const window = Math.min(sample.digits.length, ENSEMBLE_HISTORY_LIMIT);
    if (window < 30) return [];
    const shares = digitShares(sample.digits, window);
    const allowed =
        settings.digits.DIGITMATCH.length > 0
            ? settings.digits.DIGITMATCH.filter(digit => digit >= 0 && digit <= 9)
            : DIGITS;
    const ranked = shares
        .filter(row => allowed.includes(row.digit))
        .sort((a, b) => b.share - a.share || a.digit - b.digit);
    if (ranked.length < 3) return [];
    const most = ranked[0];
    const second = ranked[1];
    const third = ranked[2];
    // Ties mean the digits are still fighting for first and second place, so
    // the rule waits until there is exactly one most appearing and one second
    // most appearing digit.
    const stable = most.count > second.count && second.count > third.count;
    const gap = most.share - second.share;
    // Shares are counts/window, so allow float dust on the exact limits.
    const validated =
        stable &&
        gap <= TOP_TWO_MAX_GAP + 1e-9 &&
        (!range_rule || gap >= TOP_TWO_MIN_GAP - 1e-9);
    const closeness = validated
        ? range_rule
            ? clamp01(1 - Math.abs(gap - (TOP_TWO_MIN_GAP + TOP_TWO_MAX_GAP) / 2) / TOP_TWO_MAX_GAP)
            : clamp01(1 - gap / (TOP_TWO_MAX_GAP * 2))
        : 0;
    const tie = !stable
        ? most.count === second.count
            ? `Digits ${most.digit} and ${second.digit} are tied at ${(most.share * 100).toFixed(2)}%`
            : `Digits ${second.digit} and ${third.digit} are tied at ${(second.share * 100).toFixed(2)}%`
        : null;
    const below = range_rule && stable && gap < TOP_TWO_MIN_GAP - 1e-9;
    const above = stable && gap > TOP_TWO_MAX_GAP + 1e-9;
    const threshold_text = range_rule ? 'the 0.10–0.30-point range' : 'the 0.30-point limit';
    const sample_last = sample.digits[sample.digits.length - 1] ?? null;
    const evidence: LogicCandidateEvidence = {
        engine: 'logic',
        mode: range_rule ? 'matches_gap' : 'top_two',
        validated,
        closeness,
        window,
        threshold: TOP_TWO_MAX_GAP,
        checks: [
            `Digit percentages in ${sample.symbol} over the last ${window} ticks: ${describeDigitPercentages(shares)}.`,
            `Most appearing ${most.digit} (${(most.share * 100).toFixed(2)}%) and second most appearing ${second.digit} (${(
                second.share * 100
            ).toFixed(2)}%): the gap is ${(gap * 100).toFixed(2)} points against ${threshold_text}.`,
            ...(tie
                ? [`${tie}, so the rule waits for the market to settle on a unique most and second most appearing digit.`]
                : []),
            validated
                ? `The gap holds, so the bot targets digit ${second.digit} and waits for digit ${most.digit} before buying.`
                : tie
                  ? `No trade until the tie breaks; the market is not stable enough for this rule yet.`
                  : below
                    ? 'The gap is below 0.10 points, so the top two digits are too close for this rule.'
                    : above
                      ? 'The gap is above 0.30 points, so this rule does not hold on this market yet.'
                      : `The gap is outside ${threshold_text}, so this rule does not hold on ${sample.symbol} yet.`,
        ],
        notes: range_rule
            ? [
                  'MODE 3 scans every open digit market and measures real tick delivery; markets slower than 1.5 seconds per tick are excluded.',
                  'The rule reads the digits’ own percentages; the payout quote is not part of the entry decision.',
                  `The bot re-checks digit ${most.digit} before every purchase and revalidates the gap on every live tick.`,
              ]
            : [
                  'The top-two Matches rule runs on 1-second markets and buys one tick by default.',
                  'The rule reads the digits’ own percentages; the payout quote is not part of the entry decision.',
                  `The bot scans the moving cursor once per segment and enters when the last digit is ${most.digit}.`,
              ],
        least_digit: leastDigit(shares),
        most_digits: [most.digit, second.digit],
        entry: {
            armed: validated,
            gate_digit: most.digit,
            previous_digit: sample.digits.length >= 2 ? sample.digits[sample.digits.length - 2] : null,
            last_digit: sample_last,
            previous_share: null,
            floor: LOGIC_SHARE_FLOOR,
            touch: [],
        },
        exit_rule: range_rule
            ? `Stop trading ${sample.symbol} when the gap leaves the 0.10–0.30 point range, the top positions tie, or another digit becomes the most appearing.`
            : `Stop trading ${sample.symbol} when the gap between the top two digits widens past 0.30 points, the top positions tie, or another digit becomes the most appearing.`,
        appearance,
    };
    const reliability = clamp01(0.5 + 0.3 * closeness);
    const stability = clamp01(0.5 + 0.2 * closeness);
    const candidate = makeCandidate(
        sample,
        'DIGITMATCH',
        second.digit,
        clamp01(second.share),
        reliability,
        stability,
        most.digit,
        window,
        evidence,
        most.digit,
        validated ? 'stable' : 'changing'
    );
    // The rule reads a next-tick edge, so the contract expires after one tick.
    return [{ ...candidate, suggested_duration: 1 }];
};

/** MODE 3 Differs lanes: fixed pairs, activation ranges, duration and runs. */
export type DiffersLaneId = 'S1' | 'S2';

export type DiffersLaneSpec = {
    id: DiffersLaneId;
    pair: [number, number];
    /** The lane activates only while the most appearing digit is one of these. */
    active_when: number[];
};

export const DIFFERS_LANES: DiffersLaneSpec[] = [
    { id: 'S1', pair: [3, 4], active_when: [0, 1, 2] },
    { id: 'S2', pair: [5, 6], active_when: [7, 8, 9] },
];

/** Both lanes buy a two-tick contract and run two trades per segment. */
export const DIFFERS_DURATION = 2;
export const DIFFERS_RUNS = 2;

export type DiffersLaneState = {
    id: DiffersLaneId;
    pair: [number, number];
    active_when: number[];
    active: boolean;
    /** True when both digits of the pair share the same count; the lane skips. */
    tie: boolean;
    most: number;
    most_share: number;
    /** Appearing percentages of the pair, in pair order. */
    pair_shares: [number, number];
    /** Lower appearing digit of the pair; null on a tie. */
    target: number | null;
    target_share: number | null;
    other_share: number | null;
    last_digit: number | null;
    /** True when the lane holds and the live last digit is the target. */
    entry_ready: boolean;
};

const differsLaneState = (digits: number[], lane: DiffersLaneSpec): DiffersLaneState => {
    const window = Math.min(digits.length, ENSEMBLE_HISTORY_LIMIT);
    const shares = digitShares(digits, window);
    const most = shares.slice().sort((a, b) => b.share - a.share || a.digit - b.digit)[0];
    const [first, second] = lane.pair;
    const first_share = shares[first]?.share ?? 0;
    const second_share = shares[second]?.share ?? 0;
    const tie = first_share === second_share;
    const target = tie ? null : first_share < second_share ? first : second;
    const last_digit = digits.length ? digits[digits.length - 1] : null;
    const active = window >= 30 && lane.active_when.includes(most.digit);
    return {
        id: lane.id,
        pair: lane.pair,
        active_when: lane.active_when,
        active,
        tie,
        most: most.digit,
        most_share: most.share,
        pair_shares: [first_share, second_share],
        target,
        target_share: target === null ? null : Math.min(first_share, second_share),
        other_share: target === null ? null : Math.max(first_share, second_share),
        last_digit,
        entry_ready: active && target !== null && last_digit === target,
    };
};

/** Live state of both Differs lanes, re-derived from a market's own ticks. */
export const differsLaneStates = (digits: number[]): DiffersLaneState[] =>
    DIFFERS_LANES.map(lane => differsLaneState(digits, lane));

/**
 * MODE 3 Differs: two independent lanes, each activating only while a fixed
 * most appearing digit range holds. The target is always the lower appearing
 * digit of the lane's pair; a tie skips the lane. Both lanes are emitted on
 * every market so the panel can report each strategy's own state.
 */
const differsPairCandidates = (sample: ScanSample, appearance: AppearanceStats[]): ScanCandidate[] => {
    const digits = sample.digits;
    if (digits.length < 30) return [];
    const window = Math.min(digits.length, ENSEMBLE_HISTORY_LIMIT);
    const shares = digitShares(digits, window);
    return DIFFERS_LANES.map(lane => {
        const state = differsLaneState(digits, lane);
        const range = state.active_when.join(', ');
        const pair_text = `${lane.pair[0]} ${(shares[lane.pair[0]].share * 100).toFixed(
            2
        )}% and ${lane.pair[1]} ${(shares[lane.pair[1]].share * 100).toFixed(2)}%`;
        const validated = state.active && !state.tie && state.target !== null;
        const probability = state.target === null ? 1 - LOGIC_SHARE_FLOOR : 1 - (state.target_share ?? LOGIC_SHARE_FLOOR);
        const spread =
            state.target_share === null || state.other_share === null ? 0 : state.other_share - state.target_share;
        const closeness = validated ? 1 : state.active && !state.tie ? clamp01(spread / 0.02) : 0;
        const evidence: LogicCandidateEvidence = {
            engine: 'logic',
            mode: 'differs_pairs',
            validated,
            closeness,
            window,
            threshold: LOGIC_SHARE_FLOOR,
            checks: [
                `Digit percentages in ${sample.symbol} over the last ${window} ticks: ${describeDigitPercentages(shares)}.`,
                `Most appearing digit ${state.most} (${(state.most_share * 100).toFixed(2)}%) — strategy ${lane.id} activates only when it is ${range}: ${
                    state.active ? 'ACTIVE' : 'inactive'
                }.`,
                state.tie
                    ? `Digits ${pair_text} are tied, so strategy ${lane.id} skips this tick.`
                    : `Digits ${pair_text} — ${state.target} appears less, so it is the Differs target.`,
                validated
                    ? `The bot buys DIGITDIFF ${state.target} for ${DIFFERS_DURATION} ticks when the last digit is ${state.target}, and revalidates the lane immediately before each purchase.`
                    : state.tie
                      ? 'No trade until the pair separates; a tie has no Differs target.'
                      : `No trade: strategy ${lane.id} is inactive while digit ${state.most} is the most appearing digit.`,
            ],
            notes: [
                `Strategy ${lane.id}: pair ${lane.pair[0]}/${lane.pair[1]}, active when the most appearing digit is ${range}, target is the lower appearance percentage of the pair, and a tie is skipped.`,
                `Both strategies read each market's own rolling ${window}-tick buffer; they never share data between markets.`,
            ],
            least_digit: leastDigit(shares),
            most_digits: [state.most, state.target ?? lane.pair[0]],
            entry: {
                armed: state.entry_ready,
                gate_digit: state.target ?? state.most,
                previous_digit: digits.length >= 2 ? digits[digits.length - 2] : null,
                last_digit: state.last_digit,
                previous_share: null,
                floor: LOGIC_SHARE_FLOOR,
                touch: [],
            },
            exit_rule: `Stop trading ${sample.symbol} for strategy ${lane.id} when the most appearing digit leaves ${range} or the other digit of ${lane.pair[0]}/${lane.pair[1]} becomes less frequent than ${state.target}.`,
            appearance,
            differs_lane: state,
        };
        const candidate = makeCandidate(
            sample,
            'DIGITDIFF',
            state.target,
            clamp01(probability),
            clamp01(0.5 + 0.4 * closeness),
            clamp01(0.5 + 0.2 * closeness),
            state.most,
            window,
            evidence,
            state.target ?? state.most,
            validated ? 'stable' : 'changing'
        );
        return { ...candidate, suggested_duration: DIFFERS_DURATION, suggested_runs: DIFFERS_RUNS };
    });
};

/** MODE 4 Over 2 lanes: mode one (statistical), mode two (sequence), mode three (two-run sequence). */
export type Over2LaneId = 'M1' | 'M2' | 'M3';

/** MODE 4 runs exactly one Over 2 mode alone, or mode one and mode two together. */
export type Over2Selection = 'one' | 'two' | 'three' | 'both';

export const over2SelectionOf = (
    settings: Pick<LogicSettings, 'over2_mode_one' | 'over2_mode_two' | 'over2_mode_three'>
): Over2Selection => {
    if (settings.over2_mode_three) return 'three';
    if (settings.over2_mode_one && settings.over2_mode_two) return 'both';
    return settings.over2_mode_two ? 'two' : 'one';
};

export const over2SelectionFlags = (selection: Over2Selection): { one: boolean; two: boolean; three: boolean } => ({
    one: selection === 'one' || selection === 'both',
    two: selection === 'two' || selection === 'both',
    three: selection === 'three',
});

export type Over2LaneSpec = {
    id: Over2LaneId;
    label: string;
    /** Mode two additionally requires an even most appearing digit. */
    even_most: boolean;
    /** Lowest allowed appearance rank for the most and second most digits. */
    top_floor: number;
};

export const OVER2_LANES: Over2LaneSpec[] = [
    { id: 'M1', label: 'Mode one', even_most: false, top_floor: 3 },
    { id: 'M2', label: 'Mode two', even_most: true, top_floor: 3 },
    { id: 'M3', label: 'Mode three', even_most: false, top_floor: 4 },
];

/** At least two of these digits must sit strictly below the floor. */
export const OVER2_COLD_DIGITS = [0, 1, 2] as const;
/** Every cold digit must appear on fewer than 10% of the last 1000 ticks. */
export const OVER2_COLD_FLOOR = 0.1;
/** Mode two's upper category: digits 0–4. */
export const OVER2_UPPER_MAX = 4;
/** Mode two needs this many consecutive upper-category ticks first. */
export const OVER2_UPPER_RUN = 3;
/** Mode one reads this many trailing ticks to find the two cold touches. */
export const OVER2_TOUCH_WINDOW = 5;
/** Both lanes buy a one-tick Over 2 contract. */
export const OVER2_DURATION = 1;
/** Mode one runs one trade per segment, mode two three, mode three two by default. */
export const OVER2_RUNS: Record<Over2LaneId, number> = { M1: 1, M2: 3, M3: 2 };

export type Over2Sequence = {
    /** Trailing run of upper-category digits (0–4), counted from the last tick. */
    upper_run: number;
    /** Lower-category run (5–9) just before it. */
    lower_run: number;
    /** Upper-category run before that lower run. */
    return_from: number;
    phase: 'idle' | 'building' | 'lower confirmed' | 'returned';
    /** True only on the first upper tick that returns after 3 upper → ≥1 lower. */
    entry_ready: boolean;
};

/** Mode three's first-run sequence: two touches of 0/1/2, then a digit from 5–9. */
export type Over2ThreeSequence = {
    /** Cold touches accumulated since the last completed 5–9 entry. */
    cold_touches: number;
    /** The cold digits touched, in tick order. */
    touched: number[];
    /** True while the two cold touches are in and the next 5–9 tick will fire. */
    armed: boolean;
    /** True only when the newest tick is the 5–9 digit that completes the sequence. */
    first_ready: boolean;
    /** True when the newest tick is 0 or 1, the follow-up run's trigger. */
    second_ready: boolean;
    phase: 'waiting touches' | 'waiting upper digit' | 'upper digit due' | 'follow-up due';
};

export type Over2LaneState = {
    id: Over2LaneId;
    label: string;
    active: boolean;
    most: number;
    second: number;
    most_share: number;
    second_share: number;
    /** Shares of digits 0, 1, 2 in digit order. */
    low_shares: [number, number, number];
    /** Digits 0, 1, 2 whose share is strictly below 10%. */
    cold_digits: number[];
    window: number;
    last_digit: number | null;
    recent_digits: number[];
    /** Mode one: distinct cold digits touched inside the trailing window. */
    touched_cold: number[];
    touch_ready: boolean;
    /** Mode two sequence state. */
    sequence: Over2Sequence;
    /** Mode three sequence state. */
    three_sequence: Over2ThreeSequence;
    entry_ready: boolean;
};

const over2Sequence = (digits: number[]): Over2Sequence => {
    let index = digits.length - 1;
    let upper_run = 0;
    while (index >= 0 && digits[index] <= OVER2_UPPER_MAX) {
        upper_run += 1;
        index -= 1;
    }
    let lower_run = 0;
    while (index >= 0 && digits[index] > OVER2_UPPER_MAX) {
        lower_run += 1;
        index -= 1;
    }
    let return_from = 0;
    while (index >= 0 && digits[index] <= OVER2_UPPER_MAX) {
        return_from += 1;
        index -= 1;
    }
    // The signal fires on the first upper tick after the lower confirmation;
    // a longer trailing upper run means the return was already consumed.
    const entry_ready = upper_run === 1 && lower_run >= 1 && return_from >= OVER2_UPPER_RUN;
    const phase: Over2Sequence['phase'] =
        upper_run === 0
            ? return_from >= OVER2_UPPER_RUN && lower_run >= 1
                ? 'lower confirmed'
                : return_from > 0 || lower_run > 0
                  ? 'building'
                  : 'idle'
            : entry_ready
              ? 'returned'
              : 'building';
    return { upper_run, lower_run, return_from, phase, entry_ready };
};

/**
 * Mode three's first-run state machine, replayed over the window on every tick:
 * two distinct touches among 0, 1, 2 arm the sequence, and the first 5–9 digit
 * after them fires the entry. Digits 3 and 4 neither help nor reset the
 * touches; a completed 5–9 entry resets the touches for the next cycle.
 */
const over2ThreeSequence = (digits: number[]): Over2ThreeSequence => {
    let cold_touches = 0;
    const touched: number[] = [];
    let first_ready = false;
    for (let index = 0; index < digits.length; index++) {
        const digit = digits[index];
        first_ready = false;
        if (cold_touches < 2) {
            if (digit <= 2 && !touched.includes(digit)) {
                cold_touches += 1;
                touched.push(digit);
            }
            continue;
        }
        if (digit >= 5) {
            first_ready = index === digits.length - 1;
            cold_touches = 0;
            touched.length = 0;
        }
    }
    const last = digits.length ? digits[digits.length - 1] : null;
    const armed = cold_touches >= 2;
    const second_ready = last === 0 || last === 1;
    const phase: Over2ThreeSequence['phase'] = first_ready
        ? 'upper digit due'
        : armed
          ? second_ready
              ? 'follow-up due'
              : 'waiting upper digit'
          : 'waiting touches';
    return { cold_touches, touched, armed, first_ready, second_ready, phase };
};

const over2LaneState = (digits: number[], lane: Over2LaneSpec): Over2LaneState => {
    const window = Math.min(digits.length, ENSEMBLE_HISTORY_LIMIT);
    const shares = digitShares(digits, window);
    const [most, second] = shares.slice().sort((a, b) => b.share - a.share || a.digit - b.digit);
    const low_shares: [number, number, number] = [shares[0].share, shares[1].share, shares[2].share];
    const cold_digits = OVER2_COLD_DIGITS.filter(digit => shares[digit].share < OVER2_COLD_FLOOR);
    const recent = digits.slice(-OVER2_TOUCH_WINDOW);
    const touched_cold = [...new Set(recent.filter(digit => digit <= 2))].sort((a, b) => a - b);
    const sequence = over2Sequence(digits);
    const three_sequence = over2ThreeSequence(digits);
    const active =
        window >= 30 &&
        cold_digits.length >= 2 &&
        most.digit >= lane.top_floor &&
        second.digit >= lane.top_floor &&
        (!lane.even_most || most.digit % 2 === 0);
    const entry_ready =
        active &&
        (lane.id === 'M3' ? three_sequence.first_ready : lane.even_most ? sequence.entry_ready : touched_cold.length >= 2);
    return {
        id: lane.id,
        label: lane.label,
        active,
        most: most.digit,
        second: second.digit,
        most_share: most.share,
        second_share: second.share,
        low_shares,
        cold_digits,
        window,
        last_digit: digits.length ? digits[digits.length - 1] : null,
        recent_digits: recent,
        touched_cold,
        touch_ready: touched_cold.length >= 2,
        sequence,
        three_sequence,
        entry_ready,
    };
};

/** Live state of both Over 2 lanes, re-derived from a market's own ticks. */
export const over2LaneStates = (digits: number[]): Over2LaneState[] =>
    OVER2_LANES.map(lane => over2LaneState(digits, lane));

/**
 * MODE 4: independent Over 2 strategies. All need at least two of the digits
 * 0, 1, 2 below 10% of the last 1000 ticks. Mode one enters when the moving
 * window touches two distinct cold digits; mode two waits for three
 * consecutive upper ticks (0–4), one lower tick (5–9) and the first return to
 * the upper category; mode three follows the two-run sequential entry. Each
 * lane is emitted on every market so the panel can report its own state; all
 * buy a one-tick Over 2 contract.
 */
const over2Candidates = (
    sample: ScanSample,
    appearance: AppearanceStats[],
    settings: LogicSettings
): ScanCandidate[] => {
    const digits = sample.digits;
    if (digits.length < 30) return [];
    const window = Math.min(digits.length, ENSEMBLE_HISTORY_LIMIT);
    const shares = digitShares(digits, window);
    const selected = OVER2_LANES.filter(lane =>
        lane.id === 'M1'
            ? settings.over2_mode_one
            : lane.id === 'M2'
              ? settings.over2_mode_two
              : settings.over2_mode_three
    );
    // At least one lane is enforced by the settings; guard the degenerate case.
    const lanes = selected.length ? selected : OVER2_LANES;
    const cold_text = (state: Over2LaneState): string =>
        state.cold_digits.length
            ? state.cold_digits
                  .map(digit => `${digit} ${(shares[digit].share * 100).toFixed(2)}%`)
                  .join(', ')
            : 'none';
    return lanes.map(lane => {
        const state = over2LaneState(digits, lane);
        const winning_share = 1 - (shares[0].share + shares[1].share + shares[2].share);
        const met = [
            state.cold_digits.length >= 2,
            state.most >= lane.top_floor,
            state.second >= lane.top_floor,
            !lane.even_most || state.most % 2 === 0,
        ].filter(Boolean).length;
        const closeness = state.active ? 1 : clamp01(met / 4);
        const stats_text = `Most appearing ${state.most} (${(state.most_share * 100).toFixed(
            2
        )}%) and second most appearing ${state.second} (${(state.second_share * 100).toFixed(2)}%).`;
        const floor_text = `Digits 0, 1, 2 below 10%: ${cold_text(state)} — ${state.cold_digits.length} of 3${
            state.cold_digits.length >= 2 ? '' : ' (at least 2 required)'
        }.`;
        const activation =
            lane.id === 'M3'
                ? `Mode three is active only when at least two of 0, 1, 2 are below 10% and both the most and second most appearing digits are between 4 and 9: ${
                      state.active ? 'ACTIVE' : 'inactive'
                  }.`
                : lane.even_most
                  ? `Mode two is active only when at least two of 0, 1, 2 are below 10%, the most appearing digit is even and the second most appearing digit is 3–9: ${
                        state.active ? 'ACTIVE' : 'inactive'
                    }.`
                  : `Mode one is active only when at least two of 0, 1, 2 are below 10% and both the most and second most appearing digits are 3–9: ${
                        state.active ? 'ACTIVE' : 'inactive'
                    }.`;
        const sequence = state.sequence;
        const sequence_text = `Upper category (0–4) run ${sequence.upper_run}, lower category (5–9) run ${sequence.lower_run}, earlier upper run ${sequence.return_from} — ${sequence.phase}${
            sequence.entry_ready ? ': first return detected' : ''
        }.`;
        const three = state.three_sequence;
        const three_text = `Cold touches among 0, 1, 2: ${three.cold_touches}${
            three.touched.length ? ` (${three.touched.join(', ')})` : ''
        } — ${three.phase}${
            three.first_ready
                ? ': first run due'
                : three.phase === 'follow-up due'
                  ? ': second run due'
                  : ''
        }.`;
        const entry_text =
            lane.id === 'M3'
                ? `The bot runs a two-run cycle. First run: once the window touches at least two of 0, 1, 2, the first 5–9 digit triggers Over 2 immediately for one tick. Second run: only after that purchase, the next 0 or 1 triggers another Over 2 for one tick; the second run never repeats for the same first-run signal, and the cycle then restarts with the statistics revalidated. Configured runs: ${
                      settings.over2_three_runs === 2
                          ? 'first run then second run'
                          : 'first run only — the second run is disabled'
                  }. ${
                      state.active
                          ? state.entry_ready
                              ? 'The entry trigger fires now; the statistics and the exact sequence are revalidated immediately before purchase.'
                              : 'Waiting for the sequence to progress.'
                          : 'No trade while the statistics are inactive.'
                  }`
                : lane.even_most
                  ? `The bot buys Over 2 only on the first upper tick after at least three consecutive 0–4 ticks, then at least one 5–9 tick, then the return to 0–4. ${
                        state.active
                            ? state.entry_ready
                                ? 'The entry sequence fires now; the statistics and sequence are revalidated immediately before purchase.'
                                : 'Waiting for the sequence to complete.'
                            : 'No trade while the statistics are inactive.'
                    }`
                  : `The bot buys Over 2 only when the moving last-digit window touches at least two distinct digits among 0, 1, 2. ${
                        state.active
                            ? state.touch_ready
                                ? `Cold touches detected (${state.touched_cold.join(', ')}); the statistics and touch are revalidated immediately before purchase.`
                                : 'Waiting for two distinct cold touches.'
                            : 'No trade while the statistics are inactive.'
                    }`;
        const evidence: LogicCandidateEvidence = {
            engine: 'logic',
            mode: 'over2',
            validated: state.active,
            closeness,
            window,
            threshold: OVER2_COLD_FLOOR,
            checks: [
                `Digit percentages in ${sample.symbol} over the last ${window} ticks: ${describeDigitPercentages(shares)}.`,
                floor_text,
                stats_text,
                activation,
                lane.id === 'M3'
                    ? three_text
                    : lane.even_most
                      ? sequence_text
                      : `Cold touches in the last ${OVER2_TOUCH_WINDOW} ticks: ${
                            state.touched_cold.length ? state.touched_cold.join(', ') : 'none'
                        }.`,
                entry_text,
            ],
            notes: [
                lane.id === 'M3'
                    ? `Mode three (two-run sequence): two of 0, 1, 2 below 10%, most and second most appearing digits in 4–9; first run fires on the first 5–9 digit after two cold touches (0, 1, 2), second run fires on the next 0 or 1 after the first purchase. ${
                          settings.over2_three_runs === 2
                              ? 'Configured for two runs.'
                              : 'Configured for one run; the second run is fully disabled.'
                      }`
                    : lane.even_most
                      ? 'Mode two (sequence): two of 0, 1, 2 below 10%, most appearing digit even, second most appearing in 3–9; entry requires 3+ consecutive 0–4 ticks, then 1+ 5–9 tick, then the first return to 0–4.'
                      : 'Mode one (statistical): two of 0, 1, 2 below 10%, most and second most appearing digits in 3–9; entry fires when the moving window touches two distinct cold digits.',
                'All Over 2 strategies buy OVER 2 for one tick and read each market’s own rolling 1000 ticks; they never share data between markets.',
                'The bot revalidates the statistics and the exact entry trigger immediately before every purchase and never overlaps trades.',
            ],
            least_digit: leastDigit(shares),
            most_digits: [state.most, state.second],
            entry: {
                armed: state.entry_ready,
                gate_digit: state.last_digit ?? state.most,
                previous_digit: digits.length >= 2 ? digits[digits.length - 2] : null,
                last_digit: state.last_digit,
                previous_share: null,
                floor: OVER2_COLD_FLOOR,
                touch: state.touched_cold,
            },
            exit_rule: `Stop trading ${sample.symbol} for Over 2 ${lane.label.toLowerCase()} when fewer than two of digits 0, 1, 2 stay below 10% or the lane’s most-digit condition stops holding.`,
            appearance,
            over2_lane: state,
        };
        const candidate = makeCandidate(
            sample,
            'DIGITOVER',
            2,
            clamp01(winning_share),
            clamp01(0.5 + 0.4 * closeness),
            clamp01(0.5 + 0.2 * closeness),
            state.most,
            window,
            evidence,
            state.last_digit ?? state.most,
            state.active ? 'stable' : 'changing'
        );
        return {
            ...candidate,
            suggested_duration: OVER2_DURATION,
            suggested_runs: lane.id === 'M3' ? clampRuns(settings.over2_three_runs) : OVER2_RUNS[lane.id],
        };
    });
};

const matchCandidates = (
    sample: ScanSample,
    settings: LogicSettings,
    appearance: AppearanceStats[]
): ScanCandidate[] => {
    if (settings.DIGITMATCH === 'top_two' || settings.DIGITMATCH === 'matches_gap') {
        return topTwoMatchCandidates(sample, settings, appearance);
    }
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
 * MODE 2 delegates to the Even/Odd engine: one shared 1,000-tick analysis and
 * three independent strategies (streak formation, alternation and four-digit
 * reversal). Each strategy emits only the parity it measures; a side with no
 * active strategy still yields an evidence-only candidate so a pinned scan is
 * never left empty.
 */
const parityCandidates = (sample: ScanSample, appearance: AppearanceStats[], settings: LogicSettings): ScanCandidate[] =>
    evenOddCandidates(sample, {
        streak: settings.parity_streak,
        alternation: settings.parity_alternation,
        reversal: settings.parity_reversal,
    }).map(candidate => ({
        ...candidate,
        logic: candidate.logic ? { ...candidate.logic, appearance } : candidate.logic,
    }));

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
        DIGITEVEN: [],
        DIGITODD: [],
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
        family === 'ALL'
            ? ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER', 'DIGITEVEN', 'DIGITODD']
            : [family];
    const families = hasTargets(targets)
        ? scoped.filter(contract => targets?.[contract] !== undefined)
        : scoped;
    for (const contract of families) {
        if (contract === 'DIGITOVER' && settings.over2) {
            // MODE 4 replaces the pinned Over rule with the selected Over 2 lanes.
            by_family.DIGITOVER.push(...over2Candidates(sample, appearance, settings));
            continue;
        }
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
        } else if (isGroupFamily(contract)) {
            by_family[contract].push(
                ...parityCandidates(sample, appearance, settings).filter(candidate => candidate.contract === contract)
            );
        } else if (contract === 'DIGITDIFF') {
            by_family.DIGITDIFF.push(
                ...(settings.DIGITDIFF === 'differs_pairs'
                    ? differsPairCandidates(sample, appearance)
                    : diffCandidates(sample, settings, appearance))
            );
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
                return (a.target ?? -1) - (b.target ?? -1);
            });
    });
    const candidates = [
        ...by_family.DIGITMATCH,
        ...by_family.DIGITDIFF,
        ...by_family.DIGITOVER,
        ...by_family.DIGITUNDER,
        ...by_family.DIGITEVEN,
        ...by_family.DIGITODD,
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
        DIGITEVEN: [],
        DIGITODD: [],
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

/** Rules decided by the digits' own percentages rather than the payout quote. */
export const isDigitStatsRule = (mode: LogicCandidateEvidence['mode'] | null | undefined): boolean =>
    mode === 'top_two' || mode === 'matches_gap' || mode === 'differs_pairs' || mode === 'over2';

export type MatchesEntryCheck = { ok: boolean; reason: string | null };

/**
 * MODE 3 revalidates the exact matches condition against the live buffer
 * before a purchase: a unique most and second most appearing digit, the same
 * entry and target digits as the locked signal, and the gap still inside the
 * inclusive 0.10–0.30 point range.
 */
export const matchesEntryCheck = (
    digits: number[],
    entry_digit: number | null,
    target: number | null
): MatchesEntryCheck => {
    if (entry_digit === null || target === null) return { ok: false, reason: 'the locked signal has no entry or target digit.' };
    const window = Math.min(digits.length, ENSEMBLE_HISTORY_LIMIT);
    if (window < 30) return { ok: false, reason: 'the live tick buffer is too short to revalidate the rule.' };
    const ranked = digitShares(digits, window).slice().sort((a, b) => b.share - a.share || a.digit - b.digit);
    if (ranked.length < 3) return { ok: false, reason: 'the digit percentages are incomplete.' };
    const [most, second, third] = ranked;
    if (!(most.count > second.count && second.count > third.count)) {
        return {
            ok: false,
            reason: `the top digits are tied at ${(second.share * 100).toFixed(2)}%, so the most and second most appearing digits are not settled.`,
        };
    }
    if (most.digit !== entry_digit) {
        return {
            ok: false,
            reason: `the most appearing digit moved from ${entry_digit} to ${most.digit}.`,
        };
    }
    if (second.digit !== target) {
        return {
            ok: false,
            reason: `the second most appearing digit moved from ${target} to ${second.digit}.`,
        };
    }
    const gap = most.share - second.share;
    if (gap < TOP_TWO_MIN_GAP - 1e-9) {
        return { ok: false, reason: `the gap between the top two digits fell below 0.10 points (${(gap * 100).toFixed(2)}).` };
    }
    if (gap > TOP_TWO_MAX_GAP + 1e-9) {
        return { ok: false, reason: `the gap between the top two digits widened past 0.30 points (${(gap * 100).toFixed(2)}).` };
    }
    return { ok: true, reason: null };
};

export type DiffersEntryCheck = { ok: boolean; reason: string | null };

/**
 * Revalidates a MODE 3 Differs lane against the live buffer: the most
 * appearing digit must still sit inside the lane's activation range and the
 * target must still be the strictly lower appearing digit of the pair. The
 * last-digit entry trigger is enforced by the bot's own gate, so it is not
 * part of this check.
 */
export const differsEntryCheck = (digits: number[], target: number | null): DiffersEntryCheck => {
    if (target === null) return { ok: false, reason: 'the locked signal has no Differs target digit.' };
    if (digits.length < 30) return { ok: false, reason: 'the live tick buffer is too short to revalidate the lane.' };
    const lane = DIFFERS_LANES.find(spec => spec.pair.includes(target));
    if (!lane) return { ok: false, reason: `digit ${target} is not part of either Differs lane pair.` };
    const state = differsLaneState(digits, lane);
    if (!state.active) {
        return {
            ok: false,
            reason: `strategy ${lane.id} is inactive: the most appearing digit is ${state.most}, outside ${lane.active_when.join(', ')}.`,
        };
    }
    if (state.tie) {
        return {
            ok: false,
            reason: `digits ${lane.pair[0]} and ${lane.pair[1]} are tied, so there is no lower Differs target.`,
        };
    }
    if (state.target !== target) {
        return {
            ok: false,
            reason: `the lower digit of ${lane.pair[0]}/${lane.pair[1]} moved from ${target} to ${state.target}.`,
        };
    }
    return { ok: true, reason: null };
};

export type Over2EntryCheck = { ok: boolean; reason: string | null };

/**
 * Revalidates a MODE 4 Over 2 lane's statistics against the live buffer: at
 * least two of digits 0, 1, 2 below 10% and the lane's most-digit condition.
 * The entry trigger itself is instantaneous and is enforced by the bot's own
 * gate, so it is not part of this check.
 */
export const over2EntryCheck = (digits: number[], lane_id: Over2LaneId | null | undefined): Over2EntryCheck => {
    const lane = OVER2_LANES.find(spec => spec.id === lane_id);
    if (!lane) return { ok: false, reason: 'the locked signal has no Over 2 strategy.' };
    if (digits.length < 30) return { ok: false, reason: 'the live tick buffer is too short to revalidate the Over 2 rule.' };
    const state = over2LaneState(digits, lane);
    if (state.active) return { ok: true, reason: null };
    const floor = state.cold_digits.length
        ? state.cold_digits.map(digit => `${digit} ${(state.low_shares[digit] * 100).toFixed(2)}%`).join(', ')
        : 'none';
    const parity_note = lane.even_most && state.most % 2 === 1 ? '; the most appearing digit is odd' : '';
    const floor_note =
        lane.id === 'M3' && (state.most < 4 || state.second < 4)
            ? '; mode three requires the most and second most appearing digits to be 4–9'
            : '';
    return {
        ok: false,
        reason: `Over 2 ${lane.label.toLowerCase()} is inactive: ${state.cold_digits.length} of digits 0, 1, 2 are below 10% (${floor}), most appearing ${state.most} (${(
            state.most_share * 100
        ).toFixed(2)}%), second ${state.second} (${(state.second_share * 100).toFixed(2)}%)${parity_note}${floor_note}.`,
    };
};

/**
 * Session exit check. The market is dropped the moment its coldest digit joins
 * the winning side, becomes the most appearing digit, or the 200-tick layer
 * shows the losing digits gaining.
 */
export const logicExit = (
    digits: number[],
    contract: DigitContract,
    target: number | null,
    options: {
        matches_gap?: boolean;
        differs_pair?: boolean;
        over2_mode?: Over2LaneId | null;
        entry_digit?: number | null;
        /** MODE 2 strategy that opened the position; each one exits on its own rule. */
        parity_strategy?: ParityStrategyId | null;
    } = {}
): LogicExit => {
    const shares = digitShares(digits, ENSEMBLE_HISTORY_LIMIT);
    const least = leastDigit(shares);
    const most = mostDigits(shares, 1)[0];
    if (options.over2_mode && contract === 'DIGITOVER') {
        // MODE 4 owns the whole condition: the statistics behind Over 2.
        const check = over2EntryCheck(digits, options.over2_mode);
        if (!check.ok) return { exit: true, reason: check.reason, least, most };
        return { exit: false, reason: null, least, most };
    }
    if ((contract === 'DIGITEVEN' || contract === 'DIGITODD') && options.parity_strategy) {
        const check = evenOddExit(digits, contract, options.parity_strategy);
        return { exit: check.exit, reason: check.reason, least, most };
    }
    if (contract === 'DIGITEVEN' || contract === 'DIGITODD') {
        const recent = digits.slice(-LOGIC_MOMENTUM_WINDOW);
        if (!recent.length) return { exit: false, reason: null, least, most };
        const even_share = recent.filter(digit => digit % 2 === 0).length / recent.length;
        const winning_share = contract === 'DIGITEVEN' ? even_share : 1 - even_share;
        if (winning_share < 0.5) {
            return {
                exit: true,
                reason: `the ${contract === 'DIGITEVEN' ? 'even' : 'odd'} group fell below half of the last ${LOGIC_MOMENTUM_WINDOW} ticks.`,
                least,
                most,
            };
        }
        return { exit: false, reason: null, least, most };
    }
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
    if (options.matches_gap && contract === 'DIGITMATCH') {
        // MODE 3 owns the whole condition: entry digit, target digit and gap.
        const check = matchesEntryCheck(digits, options.entry_digit ?? null, target);
        if (!check.ok) return { exit: true, reason: check.reason, least, most };
    }
    if (options.differs_pair && contract === 'DIGITDIFF') {
        // MODE 3 Differs lanes own their condition: activation range and target.
        const check = differsEntryCheck(digits, target);
        if (!check.ok) return { exit: true, reason: check.reason, least, most };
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
        DIGITDIFF:
            raw.DIGITDIFF === 'appearance'
                ? 'appearance'
                : raw.DIGITDIFF === 'differs_pairs'
                  ? 'differs_pairs'
                  : 'multilayer',
        DIGITMATCH:
            raw.DIGITMATCH === 'appearance'
                ? 'appearance'
                : raw.DIGITMATCH === 'top_two'
                  ? 'top_two'
                  : raw.DIGITMATCH === 'matches_gap'
                    ? 'matches_gap'
                    : 'all_digits',
        over2: raw.over2 === true,
        matches_on: raw.matches_on !== false,
        differs_on: raw.differs_on !== false,
        over2_mode_one: raw.over2_mode_one !== false,
        over2_mode_two: raw.over2_mode_two !== false,
        over2_mode_three: raw.over2_mode_three === true,
        over2_three_runs: raw.over2_three_runs === 1 ? 1 : 2,
        parity_streak: raw.parity_streak !== false,
        parity_alternation: raw.parity_alternation !== false,
        parity_reversal: raw.parity_reversal !== false,
        digits: { DIGITMATCH: clean(digits.DIGITMATCH), DIGITDIFF: clean(digits.DIGITDIFF) },
    };
};
 
export const defaultLogicSettings = (): LogicSettings => sanitizeLogicSettings(DEFAULT_LOGIC);
 