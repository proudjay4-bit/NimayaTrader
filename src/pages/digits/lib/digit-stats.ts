import type { DigitStats } from '../types';

/** E.g. 0.01 -> 2, 0.001 -> 3, 1 -> 0. */
export const pipSizeFromPip = (pip: number): number => {
    if (pip >= 1) return 0;
    const str = pip.toString();
    const dot_index = str.indexOf('.');
    return dot_index === -1 ? 0 : str.length - dot_index - 1;
};

/** The last digit of the price formatted to `pipSize` decimals (JS drops trailing zeros). */
export const getLastDigit = (price: number, pipSize: number): number =>
    parseInt(price.toFixed(pipSize).slice(-1), 10);

export const computeDigitStats = (prices: number[], pipSize: number): DigitStats => {
    const counts = new Array(10).fill(0);

    for (const price of prices) {
        counts[getLastDigit(price, pipSize)]++;
    }

    const total_ticks = prices.length;
    const percentages = counts.map(count => (total_ticks > 0 ? (count / total_ticks) * 100 : 0));

    return { counts, percentages, totalTicks: total_ticks };
};
