import type { DigitRow, SequenceRow, StreakReport, TransitionReport } from './types';
 
export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
 
export const countDigits = (digits: number[]): number[] => {
    const counts = new Array(10).fill(0);
    for (const digit of digits) {
        if (Number.isInteger(digit) && digit >= 0 && digit <= 9) counts[digit]++;
    }
    return counts;
};
 
export const tail = <T>(values: T[], size: number): T[] =>
    size >= values.length ? values.slice() : values.slice(values.length - size);
 
export const percentages = (counts: number[], total: number): number[] =>
    counts.map(count => (total > 0 ? (count / total) * 100 : 0));
 
/** Dirichlet(1) smoothing so a sparse window never yields a zero probability. */
export const bayesianProbabilities = (counts: number[], alpha = 1): number[] => {
    const total = counts.reduce((sum, count) => sum + count, 0);
    const denominator = total + alpha * counts.length;
    return counts.map(count => (count + alpha) / denominator);
};
 
export const wilsonInterval = (
    successes: number,
    total: number,
    z = 1.96
): { low: number; high: number } => {
    if (total <= 0) return { low: 0, high: 1 };
    const p = clamp01(successes / total);
    const z2 = z * z;
    const denominator = 1 + z2 / total;
    const centre = (p + z2 / (2 * total)) / denominator;
    const margin = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator;
    return { low: clamp01(centre - margin), high: clamp01(centre + margin) };
};
 
/** Upper regularised incomplete gamma function (Numerical Recipes). */
const gammaIncompleteUpper = (a: number, x: number): number => {
    if (x <= 0) return 1;
    const log_prefactor = -x + a * Math.log(x) - logGamma(a);
    if (x < a + 1) {
        let sum = 1 / a;
        let term = sum;
        let n = a;
        for (let iteration = 0; iteration < 200; iteration++) {
            n += 1;
            term *= x / n;
            sum += term;
            if (Math.abs(term) < Math.abs(sum) * 1e-12) break;
        }
        return clamp01(1 - sum * Math.exp(log_prefactor));
    }
    let b = x + 1 - a;
    let c = 1e300;
    let d = 1 / b;
    let h = d;
    for (let iteration = 1; iteration <= 200; iteration++) {
        const an = -iteration * (iteration - a);
        b += 2;
        d = an * d + b;
        if (Math.abs(d) < 1e-300) d = 1e-300;
        c = b + an / c;
        if (Math.abs(c) < 1e-300) c = 1e-300;
        d = 1 / d;
        const delta = d * c;
        h *= delta;
        if (Math.abs(delta - 1) < 1e-12) break;
    }
    return clamp01(Math.exp(log_prefactor) * h);
};
 
const logGamma = (value: number): number => {
    const coefficients = [
        76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2,
        -0.5395239384953e-5,
    ];
    let x = value;
    let y = value;
    let tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    let ser = 1.000000000190015;
    for (const coefficient of coefficients) {
        y += 1;
        ser += coefficient / y;
    }
    return -tmp + Math.log((2.5066282746310005 * ser) / x);
};
 
/** Chi-square goodness of fit against a uniform 10-digit distribution. */
export const chiSquareUniform = (counts: number[]): { chi_square: number; p_value: number; df: number } => {
    const total = counts.reduce((sum, count) => sum + count, 0);
    const df = 9;
    if (total === 0) return { chi_square: 0, p_value: 1, df };
    const expected = total / 10;
    const chi_square = counts.reduce((sum, count) => sum + ((count - expected) ** 2) / expected, 0);
    return { chi_square, p_value: gammaIncompleteUpper(df / 2, chi_square / 2), df };
};
 
export const transitionMatrix = (digits: number[]): TransitionReport => {
    const counts = Array.from({ length: 10 }, () => new Array(10).fill(0));
    for (let index = 1; index < digits.length; index++) {
        const previous = digits[index - 1];
        const next = digits[index];
        if (previous >= 0 && previous <= 9 && next >= 0 && next <= 9) counts[previous][next]++;
    }
    const row_totals = counts.map(row => row.reduce((sum, count) => sum + count, 0));
    const probabilities = counts.map((row, previous) =>
        row_totals[previous] > 0 ? row.map(count => count / row_totals[previous]) : new Array(10).fill(0.1)
    );
    return { counts, probabilities, row_totals };
};
 
export const buildSequences = (digits: number[], min_samples = 30, limit = 8): SequenceRow[] => {
    const map = new Map<string, number[]>();
    for (let index = 2; index < digits.length; index++) {
        const key = `${digits[index - 2]}${digits[index - 1]}`;
        const row = map.get(key) ?? new Array(10).fill(0);
        row[digits[index]]++;
        map.set(key, row);
    }
    return Array.from(map.entries())
        .map(([sequence, counts]) => ({
            sequence,
            samples: counts.reduce((sum, count) => sum + count, 0),
            next: counts.map(count => count / (counts.reduce((sum, value) => sum + value, 0) || 1)),
        }))
        .filter(row => row.samples >= min_samples)
        .sort((a, b) => b.samples - a.samples)
        .slice(0, limit);
};
 
export const buildStreaks = (digits: number[]): StreakReport => {
    const empty: StreakReport = {
        last_digit: null,
        digit_run: 0,
        parity: null,
        parity_run: 0,
        high_run: 0,
        low_run: 0,
        max_digit_run: 0,
    };
    if (!digits.length) return empty;

    let max_digit_run = 1;
    let current_run = 1;
    for (let index = 1; index < digits.length; index++) {
        current_run = digits[index] === digits[index - 1] ? current_run + 1 : 1;
        max_digit_run = Math.max(max_digit_run, current_run);
    }

    const last = digits[digits.length - 1];
    const parity: 'even' | 'odd' = last % 2 === 0 ? 'even' : 'odd';
    const parityOf = (digit: number) => (digit % 2 === 0 ? 'even' : 'odd');
    const countTail = (matches: (digit: number) => boolean) => {
        let run = 0;
        for (let index = digits.length - 1; index >= 0 && matches(digits[index]); index--) run++;
        return run;
    };

    return {
        last_digit: last,
        digit_run: countTail(digit => digit === last),
        parity,
        parity_run: countTail(digit => parityOf(digit) === parity),
        high_run: countTail(digit => digit >= 5),
        low_run: countTail(digit => digit <= 4),
        max_digit_run,
    };
};
 
const buildDigitRow = (
    digit: number,
    digits: number[],
    primary_counts: number[],
    primary_probabilities: number[],
    windows: number[],
    transition: TransitionReport
): DigitRow => {
    const total = digits.length;
    const count = countDigits(digits)[digit];
    const primary_total = primary_counts.reduce((sum, value) => sum + value, 0);
    const primary_count = primary_counts[digit];
    const interval = wilsonInterval(primary_count, primary_total);

    const window_percent: Record<string, number> = {};
    const deviations: number[] = [];
    const primary_pct = primary_total ? (primary_count / primary_total) * 100 : 10;
    for (const window of windows) {
        const sample = tail(digits, window);
        const window_counts = countDigits(sample);
        const pct = sample.length ? (window_counts[digit] / sample.length) * 100 : 0;
        window_percent[String(window)] = pct;
        if (sample.length >= Math.min(window, 50)) {
            deviations.push(Math.abs(pct - primary_pct) / 100);
        }
    }

    let gap: number | null = null;
    for (let index = digits.length - 1; index >= 0; index--) {
        if (digits[index] === digit) {
            gap = digits.length - 1 - index;
            break;
        }
    }

    let runs = 0;
    let max_streak = 0;
    let run = 0;
    for (const value of digits) {
        if (value === digit) {
            run++;
            max_streak = Math.max(max_streak, run);
        } else if (run > 0) {
            runs++;
            run = 0;
        }
    }
    if (run > 0) runs++;

    const mean_deviation = deviations.length ? deviations.reduce((sum, value) => sum + value, 0) / deviations.length : 0;

    return {
        digit,
        count,
        percent: total ? (count / total) * 100 : 0,
        probability: primary_probabilities[digit],
        window_percent,
        gap,
        runs,
        max_streak,
        next_probabilities: transition.probabilities[digit].slice(),
        lift: primary_probabilities[digit] / 0.1,
        agreement: clamp01(1 - mean_deviation / 0.08),
        ci_low: interval.low,
        ci_high: interval.high,
    };
};
 
export const buildDigitRows = (
    digits: number[],
    windows: number[],
    primary_window: number,
    transition: TransitionReport
): DigitRow[] => {
    const primary_sample = tail(digits, primary_window);
    const primary_counts = countDigits(primary_sample);
    const primary_probabilities = bayesianProbabilities(primary_counts);
    return Array.from({ length: 10 }, (_, digit) =>
        buildDigitRow(digit, digits, primary_counts, primary_probabilities, windows, transition)
    );
};
 
export const overallAgreement = (rows: DigitRow[]): number => {
    if (!rows.length) return 0;
    return rows.reduce((sum, row) => sum + row.agreement, 0) / rows.length;
};
 
export const groupProbability = (probabilities: number[], digits: number[]): number =>
    digits.reduce((sum, digit) => sum + (probabilities[digit] ?? 0), 0);
 
export const groupCount = (counts: number[], digits: number[]): number =>
    digits.reduce((sum, digit) => sum + (counts[digit] ?? 0), 0);
 