import type { Integrity, TickRecord } from './types';
 
const MAX_PIP_SIZE = 8;
 
export const pipSizeFromPip = (pip: number): number => {
    if (!Number.isFinite(pip) || pip <= 0) return 0;
    if (pip >= 1) return 0;
    const str = pip.toString();
    const dot_index = str.indexOf('.');
    return dot_index === -1 ? 0 : str.length - dot_index - 1;
};
 
export const normalizePipSize = (value: unknown): number | null => {
    const pip = Number(value);
    if (!Number.isInteger(pip) || pip < 0 || pip > MAX_PIP_SIZE) return null;
    return pip;
};
 
/**
 * Formats with the market precision and reads the final character. `toFixed`
 * keeps trailing zeros, so 1.2 at 2 dp is "1.20" -> 0, never a float shortcut.
 */
export const extractLastDigit = (quote: number, pipSize: number): number | null => {
    if (typeof quote !== 'number' || !Number.isFinite(quote)) return null;
    const precision = normalizePipSize(pipSize);
    if (precision === null) return null;
    const formatted = quote.toFixed(precision);
    const last = formatted[formatted.length - 1];
    const digit = Number(last);
    return Number.isInteger(digit) && digit >= 0 && digit <= 9 ? digit : null;
};
 
export const formatQuote = (quote: number, pipSize: number): string => {
    const precision = normalizePipSize(pipSize) ?? 2;
    return Number.isFinite(quote) ? quote.toFixed(precision) : '';
};
 
export type RawQuote = {
    symbol: string;
    epoch: number;
    quote: number;
    pip_size?: number;
};
 
export type RecordResult =
    | { ok: true; record: TickRecord; duplicate: boolean; out_of_order: boolean }
    | { ok: false; reason: 'invalid_quote' | 'invalid_precision' | 'invalid_epoch' };
 
export const buildTickRecord = (
    raw: RawQuote,
    options: {
        pip_size: number;
        seq: number;
        source: TickRecord['source'];
        previous_epoch?: number | null;
    }
): RecordResult => {
    if (!Number.isFinite(raw.epoch) || raw.epoch <= 0) return { ok: false, reason: 'invalid_epoch' };
    const precision = normalizePipSize(raw.pip_size ?? options.pip_size);
    if (precision === null) return { ok: false, reason: 'invalid_precision' };
    const digit = extractLastDigit(Number(raw.quote), precision);
    if (digit === null) return { ok: false, reason: 'invalid_quote' };

    const previous = options.previous_epoch ?? null;
    return {
        ok: true,
        duplicate: previous !== null && raw.epoch === previous,
        out_of_order: previous !== null && raw.epoch < previous,
        record: {
            seq: options.seq,
            symbol: raw.symbol,
            quote: Number(raw.quote),
            formatted: formatQuote(Number(raw.quote), precision),
            pip_size: precision,
            digit,
            epoch: raw.epoch,
            source: options.source,
        },
    };
};
 
export const emptyIntegrity = (): Integrity => ({
    accepted: 0,
    duplicates: 0,
    out_of_order: 0,
    invalid: 0,
});
 
export const lastDigitFromRecords = (records: TickRecord[]): number | null =>
    records.length ? records[records.length - 1].digit : null;
 
export const digitsFromRecords = (records: TickRecord[]): number[] => records.map(record => record.digit);
 