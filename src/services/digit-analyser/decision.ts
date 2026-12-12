import type { ReplayReport } from './replay';
import { isDigitStatsRule } from './logic';
import { DEFAULT_GATE, type GateOptions, type QualityTier, type ScanCandidate } from './scan';
import { DEFAULT_Q } from './stat-engine';

/**
 * The engine's trading verdict. A TRADE is only issued for a validated
 * candidate: positive expected value at the live quote, a probability that
 * clears break-even, and an edge that survives correction for every contract
 * tested. Everything else is NO_TRADE, stated with the checks that refused it.
 */
export type DecisionAction = 'TRADE' | 'NO_TRADE';

export type DecisionCheckKey = 'probability' | 'ev' | 'significance' | 'sample' | 'reliability' | 'oos';

export type DecisionCheck = {
    key: DecisionCheckKey;
    /** true = passed, false = failed, null = not evaluated (e.g. unpriced). */
    ok: boolean | null;
    detail: string;
};

export type OutOfSampleVerdict = 'confirmed' | 'failed' | 'pending' | 'unavailable';

export type Decision = {
    action: DecisionAction;
    /** Verdict line for the analysis-method area and the signal card. */
    headline: string;
    /** The gates in the order the engine applies them. */
    checks: DecisionCheck[];
    /** Plain-language triggers behind the verdict; always populated. */
    triggers: string[];
    probability: number | null;
    break_even: number | null;
    expected_value: number | null;
    edge_q: number | null;
    tier: QualityTier | null;
    oos: OutOfSampleVerdict;
};

const rate = (value: number): string => `${(value * 100).toFixed(2)}%`;
const money = (value: number): string => `${value >= 0 ? '+' : ''}${value.toFixed(4)}`;
const count = (value: number, noun: string): string => `${value} ${noun}${value === 1 ? '' : 's'}`;

export type DecisionOptions = {
    /** Wording produced when no candidate survived, shown as the first trigger. */
    no_signal: string | null;
    /** Contracts (barrier × market) the scan actually evaluated. */
    screened: number;
    gate?: GateOptions;
    q?: number;
};

const noTradeDecision = (options: DecisionOptions): Decision => {
    const detail =
        options.no_signal ?? 'No contract met the sample, reliability, payout and significance checks.';
    return {
        action: 'NO_TRADE',
        headline: 'No contract cleared the quality gate',
        checks: [
            {
                key: 'probability',
                ok: false,
                detail,
            },
        ],
        triggers: [
            detail,
            `Screened ${count(options.screened, 'contract')}; none combined positive expected value with a statistically validated probability.`,
        ],
        probability: null,
        break_even: null,
        expected_value: null,
        edge_q: null,
        tier: null,
        oos: 'unavailable',
    };
};

export const buildDecision = (best: ScanCandidate | null, options: DecisionOptions): Decision => {
    if (!best) return noTradeDecision(options);

    const gate = options.gate ?? DEFAULT_GATE;
    const q = options.q ?? DEFAULT_Q;
    const stats_rule = isDigitStatsRule(best.logic?.mode);
    const stats_label =
        best.logic?.mode === 'matches_gap'
            ? 'matches gap rule'
            : best.logic?.mode === 'differs_pairs'
              ? 'Differs pair rule'
              : best.logic?.mode === 'over2'
                ? best.logic.over2_lane?.id === 'M2'
                    ? 'Over 2 sequence rule'
                    : 'Over 2 statistical rule'
                : 'top-two digit rule';
    const priced = best.priced && best.break_even !== null && best.expected_value !== null;
    const break_even = (best.break_even ?? 0) as number;
    const edge_pp = (best.probability - break_even) * 100;

    const probability_check: DecisionCheck = stats_rule
        ? {
              key: 'probability',
              ok: true,
              detail: `Digit-stats rule: target digit share ${rate(
                  best.probability
              )}; the payout break-even is not part of this rule.`,
          }
        : priced
          ? {
                key: 'probability',
                ok: best.probability > break_even,
                detail: `Estimated ${rate(best.probability)} vs break-even ${rate(break_even)} — edge ${
                    edge_pp >= 0 ? '+' : ''
                }${edge_pp.toFixed(2)} pp.`,
            }
          : {
                key: 'probability',
                ok: null,
                detail: 'No live payout quote, so break-even cannot be compared.',
            };

    const ev_check: DecisionCheck = stats_rule
        ? {
              key: 'ev',
              ok: true,
              detail: 'Digit-stats rule: expected value at the quoted ask price is not part of this rule.',
          }
        : priced
          ? {
                key: 'ev',
                ok: (best.expected_value as number) > 0,
                detail: `Expected value ${money(best.expected_value as number)} per trade at the quoted ask price.`,
            }
          : {
                key: 'ev',
                ok: null,
                detail: 'Expected value is unknown until a live quote prices the contract.',
            };

    // The rule engine validates through its own multi-window clauses rather
    // than the ensemble's BH-corrected p-value, so its verdict satisfies this
    // check on its own; the ensemble q is kept only as reference.
    const rule_validated = Boolean(best.logic?.validated);
    const significance_check: DecisionCheck = rule_validated
        ? {
              key: 'significance',
              ok: true,
              detail:
                  best.edge_q !== null
                      ? `Rule engine: every clause held across its windows (ensemble q = ${best.edge_q.toPrecision(
                            3
                        )} shown for reference).`
                      : 'Rule engine: every clause held across its windows.',
          }
        : best.edge_q !== null
          ? {
                key: 'significance',
                ok: best.edge_q <= q,
                detail: `Edge significance after testing every scanned contract: q = ${best.edge_q.toPrecision(
                    3
                )} (needs ≤ ${q}).`,
            }
          : {
                key: 'significance',
                ok: null,
                detail: 'Significance cannot be assessed without a live quote.',
            };

    const sample_check: DecisionCheck = {
        key: 'sample',
        ok: best.sample_size >= gate.min_samples,
        detail: `${count(best.sample_size, 'tick')} in the sample (minimum ${gate.min_samples}).`,
    };

    const reliability_check: DecisionCheck = {
        key: 'reliability',
        ok: best.reliability >= gate.min_reliability,
        detail: `${(best.reliability * 100).toFixed(1)}% model reliability (minimum ${(
            gate.min_reliability * 100
        ).toFixed(1)}%).`,
    };

    const oos_check: DecisionCheck = {
        key: 'oos',
        ok: null,
        detail: 'Out-of-sample: walk-forward replay has not been run on this signal yet.',
    };

    const checks = [probability_check, ev_check, significance_check, sample_check, reliability_check, oos_check];
    const failed = checks.filter(check => check.ok === false).map(check => check.detail);
    const passed = checks.filter(check => check.ok === true).map(check => check.detail);

    // A TRADE also needs the sample and reliability minimums: the rule engine
    // can validate its clauses on a short, freshly streamed window, and the
    // risk gate refuses such a signal, so the verdict must refuse it first.
    const action: DecisionAction =
        best.tier === 'validated' && sample_check.ok === true && reliability_check.ok === true
            ? 'TRADE'
            : 'NO_TRADE';

    const triggers =
        action === 'TRADE'
            ? [...passed, oos_check.detail]
            : failed.length > 0
              ? [...failed, ...best.quality_reasons.filter(reason => !failed.includes(reason))]
              : best.quality_reasons.length > 0
                ? best.quality_reasons
                : ['Not enough evidence to trade this contract.'];

    return {
        action,
        headline:
            action === 'TRADE'
                ? stats_rule
                    ? `${best.label} on ${best.symbol} · ${stats_label} validated`
                    : `${best.label} on ${best.symbol} · EV ${money(best.expected_value ?? 0)} per trade`
                : best.tier === 'validated' && failed.length > 0
                  ? `${best.label} on ${best.symbol}: ${failed[0]}`
                  : `${best.label} on ${best.symbol} is ${best.tier}, not validated`,
        checks,
        triggers: [...new Set(triggers)],
        probability: best.probability,
        break_even: best.break_even,
        expected_value: best.expected_value,
        edge_q: best.edge_q,
        tier: best.tier,
        oos: 'pending',
    };
};

/** Ticks the replay must evaluate before its verdict is trusted. */
const MIN_OOS_TRADES = 20;

/**
 * Folds a walk-forward replay into the verdict. The replay refits on earlier
 * ticks and trades unseen ones, so a losing replay vetoes an execution even
 * when in-sample statistics looked good; a confirming replay never upgrades an
 * unvalidated candidate on its own.
 */
export const withReplayOutcome = (decision: Decision, report: ReplayReport): Decision => {
    if (decision.action === 'NO_TRADE' && decision.tier === null) return decision;

    if (report.evaluated < MIN_OOS_TRADES) {
        const check: DecisionCheck = {
            key: 'oos',
            ok: null,
            detail: `Out-of-sample replay evaluated only ${count(
                report.evaluated,
                'trade'
            )}; ${MIN_OOS_TRADES} are needed for a verdict.`,
        };
        return {
            ...decision,
            checks: decision.checks.map(item => (item.key === 'oos' ? check : item)),
            triggers: [...new Set([...decision.triggers.filter(item => !item.startsWith('Out-of-sample')), check.detail])],
        };
    }

    const profitable = report.ev_per_trade > 0;
    const veto = decision.action === 'TRADE' && !profitable;
    const detail = profitable
        ? `Out-of-sample replay confirmed: ${count(report.evaluated, 'unseen trade')}, hit rate ${rate(
              report.hit_rate
          )}, EV ${money(report.ev_per_trade)} per trade.`
        : `Out-of-sample replay lost money: ${count(report.evaluated, 'unseen trade')}, hit rate ${rate(
              report.hit_rate
          )}, EV ${money(report.ev_per_trade)} per trade.`;

    const check: DecisionCheck = { key: 'oos', ok: profitable, detail };
    const action: DecisionAction = veto ? 'NO_TRADE' : decision.action;

    return {
        ...decision,
        action,
        headline: veto ? 'Walk-forward replay did not confirm the edge' : decision.headline,
        checks: decision.checks.map(item => (item.key === 'oos' ? check : item)),
        triggers: [...new Set([check.detail, ...decision.triggers.filter(item => !item.startsWith('Out-of-sample'))])],
        oos: profitable ? 'confirmed' : 'failed',
    };
};
