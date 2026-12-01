import { DIGIT_MODEL_VERSION, settlesAsWin, type ContractContext } from './contracts';
import { buildLayers, contractFromLayers, evaluateFromLayers } from './multilayer';
import { buildDigitRows, countDigits, overallAgreement, transitionMatrix } from './stats';
import type { AnalyserConfig, BacktestReport, BacktestTrade, TickRecord } from './types';
import { BASELINE_WINDOW } from './types';
 
export type BacktestOptions = {
    payout_ratio?: number;
    stride?: number;
    duration_ticks?: number;
};
 
/**
 * Walk-forward test: at each step only the trailing 1000 ticks are used to
 * form a decision, and the outcome comes from ticks that were not in that
 * window. Payout is simulated from a fixed ratio because historical proposals
 * do not exist; the report is labelled as a backtest, never as live performance.
 */
export const runBacktest = (
    records: TickRecord[],
    config: AnalyserConfig,
    options: BacktestOptions = {}
): BacktestReport => {
    const payout_ratio = Math.max(1.01, options.payout_ratio ?? 2);
    const stride = Math.max(1, Math.round(options.stride ?? 5));
    const duration = Math.max(1, Math.round(options.duration_ticks ?? config.duration_ticks));
    const break_even = 1 / payout_ratio;
    const trades: BacktestTrade[] = [];
    let evaluations = 0;
 
    for (let index = config.min_observed; index + duration < records.length; ) {
        const sample = records.slice(Math.max(0, index - BASELINE_WINDOW), index);
        if (sample.length < config.min_observed) {
            index += stride;
            continue;
        }
        const digits = sample.map(record => record.digit);
        const rows = buildDigitRows(digits, config.windows, BASELINE_WINDOW, transitionMatrix(digits));
        const context: ContractContext = {
            rows,
            primary_counts: countDigits(digits),
            sample_size: digits.length,
            agreement: overallAgreement(rows),
        };
        const layers = buildLayers(sample, config, context);
        evaluations++;
 
        const unpriced = contractFromLayers(layers, config, context, null);
        const leader = unpriced.best;
        if (leader === null) {
            index += stride;
            continue;
        }
        const { report, decision } = evaluateFromLayers(layers, config, context, {
            target: leader.target,
            pricing: { ask_price: 1, payout: payout_ratio },
        });
        const candidate = report.best;
        if (!candidate || decision.kind !== 'signal') {
            index += stride;
            continue;
        }
 
        const expiry_index = index + duration;
        const expiry_digit = records[expiry_index].digit;
        const won = settlesAsWin(config.contract, candidate.target, expiry_digit);
        trades.push({
            index,
            expiry_index,
            contract: config.contract,
            target: candidate.target,
            label: candidate.label,
            probability: candidate.probability,
            probability_low: candidate.probability_low,
            break_even,
            expiry_digit,
            won,
            profit: won ? payout_ratio - 1 : -1,
        });
        index += Math.max(duration, stride);
    }
 
    const wins = trades.filter(trade => trade.won).length;
    const losses = trades.length - wins;
    let cumulative = 0;
    let peak = 0;
    let max_drawdown = 0;
    let streak = 0;
    let longest_loss_streak = 0;
    trades.forEach(trade => {
        cumulative += trade.profit;
        peak = Math.max(peak, cumulative);
        max_drawdown = Math.max(max_drawdown, peak - cumulative);
        streak = trade.won ? 0 : streak + 1;
        longest_loss_streak = Math.max(longest_loss_streak, streak);
    });
    const total_profit = trades.reduce((sum, trade) => sum + trade.profit, 0);
    const expected_win_rate = trades.length
        ? trades.reduce((sum, trade) => sum + trade.probability, 0) / trades.length
        : 0;
 
    return {
        symbol: config.symbol,
        contract: config.contract,
        threshold: config.threshold,
        payout_ratio,
        duration_ticks: duration,
        stride,
        evaluations,
        signals: trades.length,
        skipped: Math.max(0, evaluations - trades.length),
        trades,
        wins,
        losses,
        win_rate: trades.length ? wins / trades.length : 0,
        expected_win_rate,
        profit: total_profit,
        roi: trades.length ? total_profit / trades.length : 0,
        max_drawdown,
        longest_loss_streak,
        model_version: DIGIT_MODEL_VERSION,
        note: `Walk-forward multilayer test on ${config.contract} using the trailing ${BASELINE_WINDOW} ticks, with a simulated ${payout_ratio.toFixed(
            2
        )}x payout; outcomes are historical ticks, not live results.`,
        ts: Date.now(),
    };
};
 