export interface DigitFrequencyResult {
    total: number;
    counts: number[];
    percentages: number[];
    most_frequent: number;
    least_frequent: number;
}
 
// Percentage = (occurrences of digit / number of valid ticks) * 100.
// Ties resolve to the lowest digit index for determinism.
export function computeDigitFrequency(digits: number[]): DigitFrequencyResult {
    const counts = new Array(10).fill(0);
    let total = 0;
    for (const d of digits) {
        if (Number.isInteger(d) && d >= 0 && d <= 9) {
            counts[d] += 1;
            total += 1;
        }
    }
    const percentages = counts.map(c => (total > 0 ? (c / total) * 100 : 0));
    let most = 0;
    let least = 0;
    for (let i = 1; i < 10; i++) {
        if (counts[i] > counts[most]) most = i;
    }
    // Least frequent should be among digits that actually appeared.
    for (let i = 1; i < 10; i++) {
        if (counts[i] === 0) continue;
        if (counts[least] === 0 || counts[i] < counts[least]) least = i;
    }
    return { total, counts, percentages, most_frequent: most, least_frequent: least };
}
 
// Extract the final digit using the platform's quotation precision, mirroring
// tradeEngine.getLastDigitsFromList (tick.toFixed(pip_size) then last char).
export function digitsFromQuotes(quotes: number[], pipSize: number): number[] {
    return quotes.map(q => {
        const s = Number(q).toFixed(pipSize);
        return Number(s[s.length - 1]);
    });
}