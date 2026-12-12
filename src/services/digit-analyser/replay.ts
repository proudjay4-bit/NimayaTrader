import { winningDigits } from './contracts';
import { buildEnsemble, predictWithWeights } from './ensemble';
import type { ScanCandidate, ScanSample } from './scan';
import type { DigitContract } from './types';
 
export type ReplayTrade = {
    index: number;
    digit: number;
    probability: number;
    won: boolean;
    profit: number;
};
 
export type ReplayReport = {
    symbol: string;
    contract: DigitContract;
    target: number | null;
    label: string;
    /** Ticks used to fit the model; every replayed tick comes strictly after this. */
    train_size: number;
    replay_size: number;
    trades: ReplayTrade[];
    evaluated: number;
    wins: number;
    losses: number;
    hit_rate: number;
    /** Mean probability the model assigned to the replayed ticks. */
    expected_probability: number;
    /** hit_rate - expected_probability; positive means the estimate was too low. */
    calibration_gap: number;
    ev_per_trade: number;
    net: number;
    roi: number;
    max_drawdown: number;
    longest_loss: number;
    ask_price: number;
    payout: number;
    note: string;
    ts: number;
};
 
export type ReplayOptions = {
    /** Replay at most this many ticks (default 300). */
    max_ticks?: number;
};
 
const MAX_REPLAY = 300;
/** Models need history before their first honest prediction. */
const MIN_TRAIN = 300;
const MIN_REPLAY = 20;
 
/**
 * Walks the live model forward over the market's own tick history. Weights are
 * fitted only on ticks before the replay window and every prediction uses just
 * the prefix, so nothing in the replay could have seen its own outcome. The
 * current quote is reused because historical payouts are not available; that
 * assumption is stated in the report.
 */
export const replayCandidate = (
    sample: ScanSample,
    candidate: ScanCandidate,
    options: ReplayOptions = {}
): ReplayReport | null => {
    const digits = sample.digits.filter(digit => Number.isInteger(digit) && digit >= 0 && digit <= 9);
    if (digits.length < MIN_TRAIN + MIN_REPLAY) return null;
 
    const max_ticks = Math.max(MIN_REPLAY, options.max_ticks ?? MAX_REPLAY);
    const replay_size = Math.min(max_ticks, digits.length - MIN_TRAIN);
    const train_end = digits.length - replay_size;
    if (replay_size < MIN_REPLAY) return null;
 
    const training = buildEnsemble(digits.slice(0, train_end));
    const winning = winningDigits(candidate.contract, candidate.target);
    if (!winning.length) return null;
 
    const ask_price = Math.max(1e-6, candidate.ask_price ?? 1);
    const payout = candidate.payout && candidate.payout > 0 ? candidate.payout : 1 / Math.max(1e-6, candidate.baseline);
 
    const trades: ReplayTrade[] = [];
    let wins = 0;
    let probability_sum = 0;
    let net = 0;
    let peak = 0;
    let max_drawdown = 0;
    let loss_streak = 0;
    let longest_loss = 0;
 
    for (let index = train_end; index < digits.length; index++) {
        const distribution = predictWithWeights(digits.slice(0, index), training.weights);
        const probability = winning.reduce((sum, digit) => sum + (distribution[digit] ?? 0), 0);
        const digit = digits[index];
        const won = winning.includes(digit);
        const profit = won ? payout - ask_price : -ask_price;
        probability_sum += probability;
        if (won) {
            wins++;
            loss_streak = 0;
        } else {
            loss_streak++;
            longest_loss = Math.max(longest_loss, loss_streak);
        }
        net += profit;
        peak = Math.max(peak, net);
        max_drawdown = Math.max(max_drawdown, peak - net);
        trades.push({ index: index - train_end, digit, probability, won, profit });
    }
 
    const evaluated = trades.length;
    const hit_rate = wins / evaluated;
    const expected_probability = probability_sum / evaluated;
    const net_stake = ask_price * evaluated;
 
    return {
        symbol: sample.symbol,
        contract: candidate.contract,
        target: candidate.target,
        label: candidate.label,
        train_size: train_end,
        replay_size,
        trades,
        evaluated,
        wins,
        losses: evaluated - wins,
        hit_rate,
        expected_probability,
        calibration_gap: hit_rate - expected_probability,
        ev_per_trade: net / evaluated,
        net,
        roi: net_stake > 0 ? net / net_stake : 0,
        max_drawdown,
        longest_loss,
        ask_price,
        payout,
        note: `Walk-forward on ${evaluated} ticks after ${train_end} training ticks; the quote is the live one (ask ${ask_price.toFixed(
            2
        )}, payout ${payout.toFixed(2)}). Payouts are not repriced per historical tick.`,
        ts: Date.now(),
    };
};
 