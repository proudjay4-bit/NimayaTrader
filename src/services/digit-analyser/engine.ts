import type { ContractContext, Pricing } from './contracts';
import { digitsFromRecords } from './digits';
import { buildLayers, contractFromLayers, evaluateFromLayers } from './multilayer';
import {
    buildDigitRows,
    buildSequences,
    buildStreaks,
    chiSquareUniform,
    countDigits,
    overallAgreement,
    transitionMatrix,
} from './stats';
import type {
    AnalysisSnapshot,
    AnalyserConfig,
    ContractReport,
    DigitContract,
    Integrity,
    MarketInfo,
    TickRecord,
} from './types';
import { BASELINE_WINDOW, DIGIT_CONTRACTS } from './types';
 
export const TICK_BUFFER_LIMIT = 5000;
 
export type EnginePricing = { pricing: Pricing; contract: DigitContract; target: number | null } | null;
 
export type EngineInput = {
    records: TickRecord[];
    config: AnalyserConfig;
    market: Pick<MarketInfo, 'symbol' | 'name' | 'market_name' | 'pip_size'> | null;
    pricing: EnginePricing;
    integrity: Integrity;
    version: number;
};
 
/**
 * Builds a full snapshot from the tick buffer. Every layer is estimated from
 * the trailing 1000 ticks only, so the snapshot rolls forward as ticks arrive.
 * Pure: same input, same output.
 */
export const analyse = (input: EngineInput): AnalysisSnapshot | null => {
    const { records, config, market, pricing, integrity, version } = input;
    if (!records.length) return null;
 
    const baseline = records.slice(-BASELINE_WINDOW);
    const digits = digitsFromRecords(baseline);
    const transition = transitionMatrix(digits);
    const windows = Array.from(new Set([100, 250, 500, BASELINE_WINDOW, config.primary_window]))
        .filter(window => Number.isFinite(window) && window > 0)
        .sort((a, b) => a - b);
    const rows = buildDigitRows(digits, windows, BASELINE_WINDOW, transition);
    const primary_counts = countDigits(digits);
    const context: ContractContext = {
        rows,
        primary_counts,
        sample_size: digits.length,
        agreement: overallAgreement(rows),
    };
    const layers = buildLayers(baseline, config, context);
    const quote =
        pricing && pricing.contract === config.contract
            ? { target: pricing.target, pricing: pricing.pricing }
            : null;
    const { report, decision } = evaluateFromLayers(layers, config, context, quote);
    const reports = DIGIT_CONTRACTS.reduce((accumulator, contract) => {
        accumulator[contract] =
            contract === config.contract
                ? report
                : contractFromLayers(layers, { ...config, contract }, context, null);
        return accumulator;
    }, {} as Record<DigitContract, ContractReport>);
    const even_probability = [0, 2, 4, 6, 8].reduce((sum, digit) => sum + rows[digit].probability, 0);
    const uniformity = chiSquareUniform(primary_counts);
 
    return {
        version,
        ts: Date.now(),
        symbol: market?.symbol ?? records[records.length - 1].symbol,
        market_name: market?.name ?? records[records.length - 1].symbol,
        pip_size: market?.pip_size ?? records[records.length - 1].pip_size,
        sample_size: digits.length,
        primary_window: BASELINE_WINDOW,
        baseline_window: BASELINE_WINDOW,
        baseline_complete: records.length >= BASELINE_WINDOW,
        layers,
        digits: rows,
        even_probability,
        odd_probability: 1 - even_probability,
        transition,
        sequences: buildSequences(digits),
        streaks: buildStreaks(digits),
        uniformity: { chi_square: uniformity.chi_square, p_value: uniformity.p_value },
        agreement: context.agreement,
        contract: config.contract,
        reports,
        report,
        decision,
        integrity,
    };
};
 