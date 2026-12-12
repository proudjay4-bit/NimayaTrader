import type { ScanCandidate } from './scan';
import { MIN_OBSERVATIONS } from './data-status';
import { isDigitStatsRule } from './logic';
 
export type ExecutionMode = 'manual' | 'automatic';
 
/** Whether the contract duration comes from the analysis or from the user. */
export type DurationMode = 'auto' | 'manual';
 
export type RiskSettings = {
    stake: number;
    /** Identical contracts bought together each cycle; 1 keeps a single purchase. */
    bulk_trades: number;
    /** 1 means off; above 1 multiplies the stake after a loss. */
    martingale: number;
    /** Consecutive losses before the multiplier starts; 1 (default) starts on the first loss. */
    martingale_after_losses: number;
    /** Duration used only when `duration_mode` is manual. */
    duration_ticks: number;
    /** The analysis suggests the duration from its own evidence, or the user pins it. */
    duration_mode: DurationMode;
    take_profit: number;
    stop_loss: number;
    /** Manual trading waits for RUN BOT; automatic starts after a fresh signal. */
    execution_mode: ExecutionMode;
    /** When false the bot buys immediately instead of waiting for the entry digit. */
    use_entry_digit: boolean;
    /** Re-run the analysis after a number of settled trades during a session. */
    auto_rescan: boolean;
    rescan_after: number;
    /** Re-run the analysis after this many consecutive losses; 0 disables the trigger. */
    rescan_after_losses: number;
    /** 0 disables the limit. */
    max_consecutive_losses: number;
    max_trades: number;
    max_session_minutes: number;
};
 
export const DEFAULT_RISK: RiskSettings = {
    stake: 1,
    bulk_trades: 1,
    martingale: 1,
    martingale_after_losses: 1,
    duration_ticks: 5,
    duration_mode: 'auto',
    take_profit: 5,
    stop_loss: 10,
    execution_mode: 'manual',
    use_entry_digit: true,
    auto_rescan: false,
    rescan_after: 2,
    rescan_after_losses: 0,
    max_consecutive_losses: 3,
    max_trades: 20,
    max_session_minutes: 30,
};
 
/**
 * The duration a trade will actually use. Automatic mode follows the analysis,
 * so the contract window matches the horizon the evidence was tested on.
 */
export const effectiveDuration = (risk: RiskSettings, candidate: ScanCandidate | null | undefined): number =>
    // MODE 4 Over 2 always expires after one tick, as the strategy specifies.
    candidate?.logic?.mode === 'over2'
        ? 1
        : risk.duration_mode === 'auto' && candidate
          ? candidate.suggested_duration
          : risk.duration_ticks;

/**
 * Stake the bot must trade after a losing streak. Every analyser restart (the
 * bot's own stop-loss segment, an engine stop or a rescan) rebuilds the bot and
 * re-runs "Run once at start", which would otherwise reset the stake to the
 * base stake and silently swallow the martingale recovery mid-session.
 */
export const recoveryStake = (risk: RiskSettings, consecutive_losses: number): number => {
    const streak = Math.max(0, Math.floor(consecutive_losses));
    const factor = risk.martingale > 1 ? risk.martingale : 1;
    const after = risk.martingale_after_losses > 1 ? risk.martingale_after_losses : 1;
    // The bot scales the stake once the loss streak reaches the configured
    // threshold, and again after every following loss.
    const crossings = factor > 1 ? Math.max(0, streak - after + 1) : 0;
    return Number((risk.stake * Math.pow(factor, crossings)).toFixed(2));
};
 
export type RiskContext = {
    balance: number | null;
    is_demo: boolean;
    signal_age_ms: number;
    sample_size: number;
    reliability: number;
};
 
export type RiskCheck = {
    ok: boolean;
    blocking: string[];
    warnings: string[];
};
 
const finite = (value: number): boolean => Number.isFinite(value);
 
/**
 * Runs before RUN BOT. Configuration errors and missing evidence stay
 * blocking. The account type never gates execution: the engine trades the
 * connected account, and signals that did not clear every validation gate
 * (`estimated`/`unpriced`) remain runnable with explicit warnings.
 */
export const validateRisk = (
    risk: RiskSettings,
    candidate: ScanCandidate | null,
    context: RiskContext
): RiskCheck => {
    const blocking: string[] = [];
    const warnings: string[] = [];
 
    if (!candidate) {
        blocking.push('There is no scanned signal to execute.');
        return { ok: false, blocking, warnings };
    }
    const stats_rule = isDigitStatsRule(candidate.logic?.mode);
    if (stats_rule && !candidate.logic?.validated) {
        if (candidate.logic?.mode === 'differs_pairs') {
            // Each Differs lane waits for its own activation range and a
            // strictly lower digit of its pair; a tie means no trade.
            blocking.push(
                'The Differs strategy is not active yet. Wait until the most appearing digit reaches the strategy range and one digit of its pair appears less than the other.'
            );
        } else if (candidate.logic?.mode === 'over2') {
            // Both Over 2 lanes need two of digits 0, 1, 2 below 10% plus
            // their own most-digit condition before the entry scanner runs.
            blocking.push(
                'The Over 2 strategy is not active yet. Wait until at least two of digits 0, 1, 2 are below 10% and the strategy’s most-digit condition holds.'
            );
        } else {
            // The rule waits for exactly one most appearing and one second most
            // appearing digit inside its gap band; a tie or an out-of-band gap
            // means no trade yet.
            blocking.push(
                'The top two digits are not settled yet. Wait for the 1000-tick percentages to settle on one most appearing and one second most appearing digit.'
            );
        }
    }
 
    if (!finite(risk.stake) || risk.stake < 0.35) {
        blocking.push('Stake must be at least 0.35.');
    } else if (context.balance !== null && risk.stake > context.balance) {
        blocking.push('Stake is larger than the account balance.');
    } else if (risk.stake > 100) {
        blocking.push('Stake exceeds the per-trade cap of 100.');
    } else if (context.balance !== null && context.balance > 0 && risk.stake > context.balance * 0.05) {
        warnings.push('Stake is more than 5% of the account balance.');
    }
 
    if (!finite(risk.martingale) || risk.martingale < 1 || risk.martingale > 10) {
        blocking.push('Martingale factor must be between 1 (off) and 10.');
    } else if (risk.martingale > 1) {
        warnings.push(
            risk.martingale_after_losses > 1
                ? `Martingale factor ${risk.martingale} starts after ${risk.martingale_after_losses} consecutive losses; exposure grows quickly.`
                : `Martingale factor ${risk.martingale} multiplies the stake after every loss; exposure grows quickly.`
        );
    }
    if (
        !Number.isInteger(risk.martingale_after_losses) ||
        risk.martingale_after_losses < 0 ||
        risk.martingale_after_losses > 50
    ) {
        blocking.push('Martingale start after must be between 0 (first loss) and 50 losses.');
    }
 
    if (!Number.isInteger(risk.bulk_trades) || risk.bulk_trades < 1 || risk.bulk_trades > 50) {
        blocking.push('Bulk trades must be a whole number from 1 to 50.');
    } else if (risk.bulk_trades > 1 && finite(risk.stake) && risk.stake / risk.bulk_trades < 0.35) {
        // Every copy is its own contract, so the broker applies its minimum to
        // each share, not to the cycle total.
        blocking.push(
            `Stake ${risk.stake.toFixed(2)} split into ${risk.bulk_trades} contracts is ${(
                risk.stake / risk.bulk_trades
            ).toFixed(2)} each, below the 0.35 broker minimum. Raise the stake to at least ${(
                risk.bulk_trades * 0.35
            ).toFixed(2)} or reduce bulk trades.`
        );
    }
 
    const duration = effectiveDuration(risk, candidate);
    if (!Number.isInteger(duration) || duration < 1 || duration > 10) {
        blocking.push('Duration must be a whole number of ticks between 1 and 10.');
    }
 
    if (!finite(risk.take_profit) || risk.take_profit <= 0) {
        blocking.push('Take profit must be greater than zero.');
    } else if (risk.take_profit < risk.stake) {
        warnings.push('Take profit is below one stake, so the bot may stop after a single win.');
    }
 
    if (!finite(risk.stop_loss) || risk.stop_loss <= 0) {
        blocking.push('Stop loss must be greater than zero.');
    } else if (context.balance !== null && risk.stop_loss > context.balance) {
        blocking.push('Stop loss is larger than the account balance.');
    }
 
    if (risk.execution_mode !== 'manual' && risk.execution_mode !== 'automatic') {
        blocking.push('Choose a valid execution mode.');
    }
    if (risk.auto_rescan && (!Number.isInteger(risk.rescan_after) || risk.rescan_after < 1 || risk.rescan_after > 100)) {
        blocking.push('Rescan after must be a whole number between 1 and 100 runs.');
    }
    if (
        !Number.isInteger(risk.rescan_after_losses) ||
        risk.rescan_after_losses < 0 ||
        risk.rescan_after_losses > 50
    ) {
        blocking.push('Rescan after losses must be between 0 (off) and 50.');
    }
    if (!Number.isInteger(risk.max_consecutive_losses) || risk.max_consecutive_losses < 0 || risk.max_consecutive_losses > 50) {
        blocking.push('Maximum consecutive losses must be between 0 (off) and 50.');
    }
    if (!Number.isInteger(risk.max_trades) || risk.max_trades < 0 || risk.max_trades > 1000) {
        blocking.push('Maximum trades must be between 0 (off) and 1000.');
    }
    if (!Number.isFinite(risk.max_session_minutes) || risk.max_session_minutes < 0 || risk.max_session_minutes > 1440) {
        blocking.push('Maximum session duration must be between 0 (off) and 1440 minutes.');
    }
 
    // A `validated` signal cleared every evidence gate. `estimated` and
    // `unpriced` did not, but on demo they stay runnable with explicit
    // warnings: a refused or unfavourable quote limits confidence, it does
    // not invalidate the analysis. Live execution keeps the strict gates.
    const best_effort = candidate.tier !== 'validated';
    const demo_lenient = best_effort && context.is_demo;

    if (context.signal_age_ms > 120000) {
        if (context.is_demo) {
            warnings.push('The scan is older than two minutes; the run is allowed but the market may have moved.');
        } else {
            blocking.push('The scan is older than two minutes. Run the analysis again.');
        }
    }
    if (context.sample_size < MIN_OBSERVATIONS) {
        blocking.push(`Fewer than ${MIN_OBSERVATIONS} ticks back the signal.`);
    }
    if (context.reliability < 0.45) {
        if (best_effort) {
            warnings.push(
                `Model reliability ${(context.reliability * 100).toFixed(0)}% is below the validated minimum; this is a best-effort signal.`
            );
        } else {
            blocking.push('Model reliability is below the execution minimum.');
        }
    }
    // The top-two Matches rule is decided by the digits' own percentages, so
    // the payout quote and its break-even never block or warn on it.
    if (!stats_rule) {
        if (!candidate.priced || candidate.break_even === null) {
            if (demo_lenient) {
                warnings.push('No live payout quote is available; the broker will price this contract at purchase.');
            } else {
                blocking.push('No live payout quote is available.');
            }
        } else if (candidate.probability <= candidate.break_even) {
            if (best_effort) {
                warnings.push('The estimated probability is at or below break-even, so this run is expected to lose on average.');
            } else {
                blocking.push('The estimated win probability is not above break-even.');
            }
        } else if (candidate.probability_low <= candidate.break_even) {
            warnings.push('The 95% interval touches break-even, so this edge is not statistically certain.');
        }
        if (candidate.expected_value === null || candidate.expected_value <= 0) {
            if (best_effort) {
                warnings.push('Expected value is not positive at the quoted price, so this run is expected to lose on average.');
            } else {
                blocking.push('Expected value is not positive at the quoted price.');
            }
        }
    }
    if (candidate.tier === 'estimated') {
        warnings.unshift('Estimated signal: the edge is not statistically validated.');
    } else if (candidate.tier === 'unpriced') {
        warnings.unshift('Unpriced signal: no live quote backs this edge; this is a best-effort run.');
    }
 
    return { ok: blocking.length === 0, blocking, warnings };
};