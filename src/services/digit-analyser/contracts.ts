import { wilsonInterval } from './stats';
import type {
    AnalyserConfig,
    Candidate,
    ContractReport,
    Decision,
    DigitContract,
    DigitRow,
} from './types';
import { CONTRACT_LABELS } from './types';
 
export const DIGIT_MODEL_VERSION = 'digit-analyser-2';
 
export type Pricing = { ask_price: number; payout: number } | null;
 
export type ContractContext = {
    rows: DigitRow[];
    primary_counts: number[];
    sample_size: number;
    agreement: number;
};
 
export type TargetSpec = {
    target: number | null;
    label: string;
};
 
const ALL_DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const EVEN_DIGITS = [0, 2, 4, 6, 8];
const ODD_DIGITS = [1, 3, 5, 7, 9];
 
/**
 * Settlement digits for a contract. Over 9 and Under 0 have no winning digit
 * because comparison is strict: the barrier itself never wins.
 */
export const winningDigits = (contract: DigitContract, target: number | null): number[] => {
    if (contract === 'DIGITMATCH') return target === null ? [] : [target];
    if (contract === 'DIGITDIFF') return target === null ? ALL_DIGITS.slice() : ALL_DIGITS.filter(d => d !== target);
    if (contract === 'DIGITEVEN') return EVEN_DIGITS.slice();
    if (contract === 'DIGITODD') return ODD_DIGITS.slice();
    if (contract === 'DIGITOVER') return target === null ? [] : ALL_DIGITS.filter(d => d > target);
    if (contract === 'DIGITUNDER') return target === null ? [] : ALL_DIGITS.filter(d => d < target);
    return [];
};
 
export const settlesAsWin = (contract: DigitContract, target: number | null, digit: number): boolean =>
    winningDigits(contract, target).includes(digit);
 
const targetLabel = (contract: DigitContract, target: number | null, winning: number[]): string => {
    const name = CONTRACT_LABELS[contract];
    if (contract === 'DIGITEVEN' || contract === 'DIGITODD') return name;
    if (contract === 'DIGITMATCH') return `${name} ${target}`;
    if (contract === 'DIGITDIFF') return `${name} ${target}`;
    if (!winning.length) return `${name} ${target} (no winning digit)`;
    return `${name} ${target}`;
};
 
/** Every target the model evaluates for a contract, one candidate per target. */
export const candidateTargets = (contract: DigitContract): TargetSpec[] => {
    if (contract === 'DIGITMATCH' || contract === 'DIGITDIFF') {
        return ALL_DIGITS.map(digit => ({ target: digit, label: targetLabel(contract, digit, []) }));
    }
    if (contract === 'DIGITEVEN' || contract === 'DIGITODD') {
        return [{ target: null, label: targetLabel(contract, null, []) }];
    }
    if (contract === 'DIGITOVER') {
        return ALL_DIGITS.map(barrier => ({
            target: barrier,
            label: targetLabel(contract, barrier, winningDigits(contract, barrier)),
        }));
    }
    return ALL_DIGITS.map(barrier => ({
        target: barrier,
        label: targetLabel(contract, barrier, winningDigits(contract, barrier)),
    }));
};
 
const targetKey = (contract: DigitContract, target: number | null): string =>
    `${contract}:${target === null ? 'all' : target}`;
 
/**
 * Probability that the next tick belongs to a group, derived from the
 * transition row of the last observed digit rather than the window frequency.
 */
export const nextTickProbability = (
    contract: DigitContract,
    target: number | null,
    rows: DigitRow[],
    last_digit: number | null
): number | null => {
    if (last_digit === null) return null;
    const row = rows.find(entry => entry.digit === last_digit);
    if (!row) return null;
    return winningDigits(contract, target).reduce((sum, digit) => sum + (row.next_probabilities[digit] ?? 0), 0);
};
 
const buildEvidence = (
    contract: DigitContract,
    target: number | null,
    winning: number[],
    context: ContractContext,
    probability: number,
    interval: { low: number; high: number },
    pricing: Pricing
): string[] => {
    const evidence: string[] = [];
    const percent = (value: number) => `${(value * 100).toFixed(2)}%`;
    if (contract === 'DIGITEVEN' || contract === 'DIGITODD') {
        evidence.push(`${winning.join(', ')} make up the target group of 5 digits.`);
    } else if (contract === 'DIGITOVER' || contract === 'DIGITUNDER') {
        const comparator = contract === 'DIGITOVER' ? '>' : '<';
        evidence.push(
            winning.length
                ? `Wins when the last digit is ${comparator} ${target}: {${winning.join(', ')}}. The barrier digit itself does not win.`
                : `Barrier ${target} has no winning digit; this contract cannot win.`
        );
    } else if (contract === 'DIGITMATCH') {
        evidence.push(`Wins only on digit ${target}. Uniform baseline is 10%.`);
    } else {
        evidence.push(`Wins on any digit except ${target}; uniform baseline is 90%.`);
    }

    evidence.push(
        `Observed in ${context.sample_size} ticks with probability ${percent(probability)} (95% interval ${percent(
            interval.low
        )}-${percent(interval.high)}).`
    );
    evidence.push(`Window agreement ${percent(context.agreement)} across rolling samples.`);
    if (pricing) {
        const break_even = pricing.ask_price / pricing.payout;
        evidence.push(
            `Break-even probability ${percent(break_even)} (ask ${pricing.ask_price.toFixed(
                2
            )}, payout ${pricing.payout.toFixed(2)}).`
        );
    }
    evidence.push('Past outcomes are not overdue; they do not alter the next tick distribution.');
    return evidence;
};
 
export const evaluateCandidate = (
    contract: DigitContract,
    target: number | null,
    context: ContractContext,
    pricing: Pricing,
    config: AnalyserConfig
): Candidate => {
    const winning = winningDigits(contract, target);
    const group_count = winning.reduce((sum, digit) => sum + (context.primary_counts[digit] ?? 0), 0);
    const probability = winning.reduce(
        (sum, digit) => sum + (context.rows.find(row => row.digit === digit)?.probability ?? 0),
        0
    );
    const interval = wilsonInterval(group_count, context.sample_size);
    const break_even = pricing && pricing.payout > 0 ? pricing.ask_price / pricing.payout : null;

    let expected_value: number | null = null;
    if (pricing && break_even !== null) {
        // Stake is the ask price; a win pays `payout`, a loss costs the stake.
        expected_value = probability * pricing.payout - pricing.ask_price;
    }

    return {
        contract,
        target,
        label: targetLabel(contract, target, winning),
        winning_digits: winning,
        probability,
        probability_low: interval.low,
        probability_high: interval.high,
        sample_size: context.sample_size,
        agreement: context.agreement,
        payout: pricing?.payout ?? null,
        ask_price: pricing?.ask_price ?? null,
        break_even,
        expected_value,
        evidence: buildEvidence(contract, target, winning, context, probability, interval, pricing),
        priced: pricing !== null,
    };
};
 
/**
 * Rank on evidence alone. Pricing covers one target at a time, so mixing the
 * quoted edge into the score would let an unpriced candidate outrank the
 * target the quote actually belongs to.
 */
const scoreOf = (candidate: Candidate): number => {
    if (!candidate.winning_digits.length) return Number.NEGATIVE_INFINITY;
    const baseline = candidate.winning_digits.length / 10;
    return candidate.probability_low - baseline;
};
 
export const buildContractReport = (
    contract: DigitContract,
    context: ContractContext,
    pricing: Pricing,
    config: AnalyserConfig,
    priced_target?: number | null
): ContractReport => {
    const candidates = candidateTargets(contract)
        .map(spec => {
            // A proposal prices one target only; every other candidate stays
            // unpriced rather than inheriting a price it was never quoted.
            const applies = priced_target === undefined || priced_target === spec.target;
            return evaluateCandidate(contract, spec.target, context, applies ? pricing : null, config);
        })
        .sort((a, b) => {
            const difference = scoreOf(b) - scoreOf(a);
            if (difference !== 0) return difference;
            return b.probability_low - a.probability_low;
        });
    const best = candidates.find(candidate => candidate.winning_digits.length > 0) ?? null;

    return {
        contract,
        candidates,
        best,
        model_version: DIGIT_MODEL_VERSION,
        note: reportNote(contract),
    };
};
 
/** Re-check that a locked or locking candidate still clears the decision gate. */
export const isCandidateViable = (
    candidate: Candidate,
    config: AnalyserConfig
): { ok: boolean; reason: string } => {
    const probability = config.threshold === 'conservative' ? candidate.probability_low : candidate.probability;
    if (!candidate.winning_digits.length) return { ok: false, reason: 'The target has no winning digit.' };
    if (candidate.sample_size < config.min_observed) {
        return {
            ok: false,
            reason: `Only ${candidate.sample_size} ticks observed; ${config.min_observed} required.`,
        };
    }
    if (candidate.agreement < 0.45) {
        return {
            ok: false,
            reason: `Rolling windows disagree (agreement ${(candidate.agreement * 100).toFixed(2)}%).`,
        };
    }
    if (!candidate.priced || candidate.break_even === null) {
        return { ok: false, reason: 'No live proposal price is available for this target.' };
    }
    if (probability <= candidate.break_even + config.min_edge) {
        return {
            ok: false,
            reason: `${(probability * 100).toFixed(2)}% does not exceed break-even ${(
                candidate.break_even * 100
            ).toFixed(2)}% plus ${(config.min_edge * 100).toFixed(2)}% edge.`,
        };
    }
    return { ok: true, reason: 'Evidence clears the threshold.' };
};
 
const reportNote = (contract: DigitContract): string => {
    if (contract === 'DIGITMATCH') return 'Each digit is scored independently from its own frequency, gap and transition evidence.';
    if (contract === 'DIGITDIFF') return 'Scores exclude one digit at a time; the excluded digit is the target.';
    if (contract === 'DIGITEVEN') return 'Even digits are {0, 2, 4, 6, 8}; probability is the sum of five digit probabilities.';
    if (contract === 'DIGITODD') return 'Odd digits are {1, 3, 5, 7, 9}; probability is the sum of five digit probabilities.';
    if (contract === 'DIGITOVER') return 'Every barrier is evaluated with strict comparison; Over 9 has no winning digit.';
    return 'Every barrier is evaluated with strict comparison; Under 0 has no winning digit.';
};
 
const percent = (value: number) => `${(value * 100).toFixed(2)}%`;
 
/**
 * Conservative mode compares the Wilson lower bound against break-even plus
 * the required edge. Experimental mode compares the point estimate instead.
 * Both refuse a signal when the sample is too small, the windows disagree or
 * the barrier cannot win.
 */
export const decide = (
    report: ContractReport,
    context: ContractContext,
    pricing: Pricing,
    config: AnalyserConfig
): Decision => {
    const candidate = report.best;
    if (!candidate) {
        return { kind: 'no_signal', reasons: ['No valid target exists for this contract.'], candidate: null };
    }
    const reasons: string[] = [];

    if (context.sample_size < config.min_observed) {
        reasons.push(
            `Only ${context.sample_size} ticks observed; ${config.min_observed} required before a signal is allowed.`
        );
    }
    if (!candidate.winning_digits.length) {
        reasons.push(`${candidate.label} has no winning digit, so it can never settle as a win.`);
    }
    if (context.agreement < 0.45) {
        reasons.push(`Rolling windows disagree (agreement ${percent(context.agreement)}); evidence is unstable.`);
    }

    const test_probability = config.threshold === 'conservative' ? candidate.probability_low : candidate.probability;
    if (candidate.break_even !== null) {
        const required = candidate.break_even + config.min_edge;
        if (test_probability <= required) {
            reasons.push(
                `${config.threshold === 'conservative' ? 'Lower-bound' : 'Estimated'} probability ${percent(
                    test_probability
                )} does not exceed break-even ${percent(candidate.break_even)} plus ${percent(
                    config.min_edge
                )} edge (${percent(required)}).`
            );
        }
    } else {
        const baseline = candidate.winning_digits.length / 10;
        if (test_probability <= baseline + config.min_edge) {
            reasons.push(
                `${config.threshold === 'conservative' ? 'Lower-bound' : 'Estimated'} probability ${percent(
                    test_probability
                )} shows no edge over the ${percent(baseline)} uniform baseline.`
            );
        } else {
            reasons.push('No live proposal has been priced yet, so payout, break-even and EV are unconfirmed.');
        }
    }

    if (reasons.length) return { kind: 'no_signal', reasons, candidate };

    const edge = candidate.break_even !== null ? test_probability - candidate.break_even : test_probability;
    const confirmation: string[] = [
        `${candidate.label} wins on {${candidate.winning_digits.join(', ')}} with ${percent(
            config.threshold === 'conservative' ? candidate.probability_low : candidate.probability
        )} ${config.threshold === 'conservative' ? 'lower-bound' : 'estimated'} probability.`,
        `Edge over ${candidate.break_even !== null ? 'break-even' : 'baseline'} is ${percent(edge)}.`,
    ];
    return { kind: 'signal', reasons: confirmation, candidate };
};
 
export const candidateKey = targetKey;
 