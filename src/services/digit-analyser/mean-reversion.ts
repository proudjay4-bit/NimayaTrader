import { countDigits } from './stats';
import { meanTest, proportionTest } from './stat-engine';
 
/** Mean and standard deviation of a uniform digit draw. */
export const UNIFORM_MEAN = 4.5;
export const UNIFORM_SD = Math.sqrt(8.25);
 
/** How much of a short-window deviation the reversion model expects to unwind. */
export const REVERSION_PULL = 0.5;
 
export type ReversionDigit = {
    digit: number;
    /** Long-window share used as the reference level. */
    share: number;
    gap: number | null;
    z: number;
};
 
export type ReversionDirection = 'down' | 'up' | 'flat';
 
export type ReversionReport = {
    sample_size: number;
    /** Mean digit over the short window (last 100 ticks). */
    mean_digit: number;
    expected_mean: number;
    /** z-score of the short-run mean against a uniform digit draw. */
    mean_z: number;
    mean_p_value: number;
    /** Where the mean is expected to move next; `flat` when the shift is noise. */
    direction: ReversionDirection;
    mean_reverting: boolean;
    hot: ReversionDigit[];
    cold: ReversionDigit[];
    pull: number;
    note: string;
};
 
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
 
const windowSize = (sample: number[], requested: number): number => Math.max(1, Math.min(requested, sample.length));
 
const shares = (values: number[]): number[] => {
    const counts = countDigits(values);
    const total = values.length || 1;
    return counts.map(count => count / total);
};
 
export const gapSince = (digits: number[], digit: number): number | null => {
    for (let index = digits.length - 1; index >= 0; index--) {
        if (digits[index] === digit) return digits.length - 1 - index;
    }
    return null;
};
 
export const meanDigit = (digits: number[]): number =>
    digits.length ? digits.reduce((sum, digit) => sum + digit, 0) / digits.length : UNIFORM_MEAN;
 
/**
 * Reversion predictor: a digit that is over-represented in the short window is
 * expected to give part of that excess back. The pull is fixed, and like every
 * other model it must earn its ensemble weight out of sample; if digit draws
 * are independent this model simply scores no better than uniform.
 */
export const buildReversionDistribution = (digits: number[], pull = REVERSION_PULL): number[] => {
    if (!digits.length) return DIGITS.map(() => 0.1);
    const sample = digits.slice(-1000);
    const short = windowSize(sample, 100);
    const long = windowSize(sample, 500);
    const recent = shares(sample.slice(-short));
    const reference = shares(sample.slice(-long));
    const pulled = reference.map((share, digit) => Math.max(1e-4, share - pull * (recent[digit] - share)));
    const total = pulled.reduce((sum, value) => sum + value, 0);
    return total > 0 ? pulled.map(value => value / total) : DIGITS.map(() => 0.1);
};
 
const emptyReversion = (): ReversionReport => ({
    sample_size: 0,
    mean_digit: UNIFORM_MEAN,
    expected_mean: UNIFORM_MEAN,
    mean_z: 0,
    mean_p_value: 1,
    direction: 'flat',
    mean_reverting: false,
    hot: [],
    cold: [],
    pull: REVERSION_PULL,
    note: 'No ticks were available, so the mean-reversion layer could not be measured.',
});
 
export const analyseReversion = (digits: number[]): ReversionReport => {
    if (!digits.length) return emptyReversion();
    const sample = digits.slice(-1000);
    const short = sample.slice(-windowSize(sample, 100));
    const long = sample.slice(-windowSize(sample, 500));
    const counts = countDigits(long);
 
    const perDigit: ReversionDigit[] = DIGITS.map(digit => {
        const test = proportionTest(counts[digit], long.length, 0.1, 'two-sided');
        return { digit, share: long.length ? counts[digit] / long.length : 0.1, gap: gapSince(sample, digit), z: test.z };
    });
 
    const mean_test = meanTest(short, UNIFORM_MEAN, UNIFORM_SD);
    const mean = meanDigit(short);
    const mean_reverting = Math.abs(mean_test.z) >= 1.96;
    const direction: ReversionDirection = !mean_reverting ? 'flat' : mean > UNIFORM_MEAN ? 'down' : 'up';
 
    const hot = perDigit
        .filter(entry => entry.z > 0)
        .sort((a, b) => b.z - a.z)
        .slice(0, 3);
    const cold = perDigit
        .filter(entry => entry.z < 0)
        .sort((a, b) => a.z - b.z)
        .slice(0, 3);
 
    const note = mean_reverting
        ? `The last ${short.length} ticks average ${mean.toFixed(2)} against a uniform mean of ${UNIFORM_MEAN}; the layer expects a move ${direction}.`
        : `The short-run mean ${mean.toFixed(2)} is within noise of ${UNIFORM_MEAN}, so no reversion direction is claimed.`;
 
    return {
        sample_size: sample.length,
        mean_digit: mean,
        expected_mean: UNIFORM_MEAN,
        mean_z: mean_test.z,
        mean_p_value: mean_test.p_value,
        direction,
        mean_reverting,
        hot,
        cold,
        pull: REVERSION_PULL,
        note,
    };
};
 