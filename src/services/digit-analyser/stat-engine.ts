import { clamp01 } from './stats';
 
/** Two-sided normal critical value at 95%. */
export const Z_95 = 1.959963984540054;
 
/** Normal critical value for 80% power. */
export const Z_POWER_80 = 0.8416212335729143;
 
/** False-discovery rate the scanner allows across all priced signals. */
export const DEFAULT_Q = 0.1;
 
export type TestResult = { z: number; p_value: number };
 
/**
 * Complementary error function (Abramowitz & Stegun 7.1.26).
 * Absolute error is below 1.5e-7, which is far finer than any decision here.
 */
export const erfc = (value: number): number => {
    const z = Math.abs(value);
    const t = 1 / (1 + 0.5 * z);
    const polynomial =
        1.00002368 +
        t *
            (0.37409196 +
                t *
                    (0.09678418 +
                        t *
                            (-0.18628806 +
                                t *
                                    (0.27886807 +
                                        t *
                                            (-1.13520398 +
                                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))));
    const result = t * Math.exp(-z * z - 1.26551223 + polynomial * t);
    return value >= 0 ? result : 2 - result;
};
 
export const normalTwoSidedP = (z: number): number => clamp01(erfc(Math.abs(z) / Math.SQRT2));
 
/**
 * One-sample proportion test for "this winning set wins more often than p0".
 * Each tick is a Bernoulli trial for the set, so the normal approximation is
 * valid once the expected counts exceed ~5, which 1000 ticks guarantee.
 */
export const proportionTest = (
    successes: number,
    total: number,
    expected: number,
    alternative: 'two-sided' | 'greater' | 'less' = 'two-sided'
): TestResult => {
    if (!(total > 0) || !Number.isFinite(expected)) return { z: 0, p_value: 1 };
    const p0 = clamp01(expected);
    const observed = clamp01(successes / total);
    const standard_error = Math.sqrt((p0 * (1 - p0)) / total);
    if (!(standard_error > 0)) return { z: 0, p_value: 1 };
    const z = (observed - p0) / standard_error;
    const tail = erfc(Math.abs(z) / Math.SQRT2) / 2;
    if (alternative === 'greater') return { z, p_value: clamp01(z >= 0 ? tail : 1 - tail) };
    if (alternative === 'less') return { z, p_value: clamp01(z <= 0 ? tail : 1 - tail) };
    return { z, p_value: clamp01(2 * tail) };
};
 
/** Test whether the sample mean differs from a known mean with a known sigma. */
export const meanTest = (values: number[], expected: number, sigma: number): TestResult => {
    if (!values.length || !(sigma > 0)) return { z: 0, p_value: 1 };
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const standard_error = sigma / Math.sqrt(values.length);
    const z = (mean - expected) / standard_error;
    return { z, p_value: normalTwoSidedP(z) };
};
 
/**
 * Samples needed to detect a move from `baseline` to `target` at 95%
 * confidence and 80% power; used to say honestly when evidence is thin.
 */
export const requiredSampleSize = (
    baseline: number,
    target: number,
    z_alpha = Z_95,
    z_power = Z_POWER_80
): number => {
    const p0 = clamp01(baseline);
    const p1 = clamp01(target);
    const difference = Math.abs(p1 - p0);
    if (difference < 1e-6) return Number.POSITIVE_INFINITY;
    const numerator = z_alpha * Math.sqrt(p0 * (1 - p0)) + z_power * Math.sqrt(p1 * (1 - p1));
    return Math.ceil((numerator / difference) ** 2);
};
 
export type Adjustment = {
    /** Benjamini-Hochberg adjusted p-values, in the input order. */
    p_adjusted: number[];
    significant: boolean[];
    /** Largest raw p-value that survives the correction; 0 when none does. */
    threshold: number;
};
 
/**
 * Benjamini-Hochberg false-discovery control. Many barriers and markets are
 * tested at once, so an uncorrected 5% cut would manufacture "wins" by chance.
 */
export const bhAdjust = (pValues: number[], q = DEFAULT_Q): Adjustment => {
    const n = pValues.length;
    if (!n) return { p_adjusted: [], significant: [], threshold: 0 };
    const ordered = pValues
        .map((p, index) => ({ p: clamp01(Number.isFinite(p) ? p : 1), index }))
        .sort((a, b) => a.p - b.p);
 
    const p_adjusted = new Array<number>(n).fill(1);
    let running = 1;
    for (let rank = n - 1; rank >= 0; rank--) {
        running = Math.min(running, (ordered[rank].p * n) / (rank + 1));
        p_adjusted[ordered[rank].index] = clamp01(running);
    }
 
    let survivors = 0;
    for (let rank = 0; rank < n; rank++) {
        if (ordered[rank].p <= (q * (rank + 1)) / n) survivors = rank + 1;
    }
 
    return {
        p_adjusted,
        significant: p_adjusted.map(value => value <= q),
        threshold: survivors ? ordered[survivors - 1].p : 0,
    };
};
 
/** Compact p-value text for evidence lines. */
export const pText = (value: number | null | undefined): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
    if (value < 0.0001) return '<0.0001';
    return value.toFixed(4);
};
 