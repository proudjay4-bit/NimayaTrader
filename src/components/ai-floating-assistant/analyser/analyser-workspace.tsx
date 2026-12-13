import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { useFloatingPanelDrag } from '@/components/floating-panel/use-floating-panel-drag';
import type { ScanStatus } from '@/services/digit-analyser/data-status';
import type { Decision } from '@/services/digit-analyser/decision';
import { REGIME_LABELS } from '@/services/digit-analyser/ensemble';
import {
    DIFFERS_DURATION,
    DIFFERS_LANES,
    DIFFERS_RUNS,
    differsLaneStates,
    LOGIC_SHARE_FLOOR,
    isDigitStatsRule,
    type LogicCandidateEvidence,
    type Over2Selection,
    OVER2_COLD_FLOOR,
    OVER2_DURATION,
    OVER2_LANES,
    OVER2_RUNS,
    OVER2_TOUCH_WINDOW,
    OVER2_UPPER_MAX,
    OVER2_UPPER_RUN,
    over2LaneStates,
    over2SelectionOf,
    overUnderSpec,
} from '@/services/digit-analyser/logic';
import { effectiveDuration } from '@/services/digit-analyser/risk';
import {
    PARITY_STRATEGY_LABELS,
    type ParityEvidence,
    type ParityStrategyId,
} from '@/services/digit-analyser/even-odd';
import {
    resetAnalyser,
    RESET_SCAN_STAGES,
    type ResetMarketScope,
    type ResetState,
} from '@/services/digit-analyser/reset-controller';
import {
    RESET_DURATION_TICKS,
    RESET_EXECUTE_CONFIDENCE,
    RESET_WAIT_CONFIDENCE,
    resetContractLabel,
    type ResetContractType,
    type ResetEvaluation,
} from '@/services/digit-analyser/reset-strategy';
import { isGroupFamily, type ScanCandidate, type ScanFamily } from '@/services/digit-analyser/scan';
import {
    type AnalysisMethod,
    isOneSecondSymbol,
    marketInScope,
    type MarketScope,
    SCAN_STAGES,
    scanAnalyser,
    type ScanState,
    type SessionPhase,
    SIGNAL_TTL_MS,
    signalDirection,
} from '@/services/digit-analyser/scan-controller';
import {
    LabelPairedGearSmRegularIcon,
    LabelPairedMessageLinesSmRegularIcon,
    LabelPairedMinusCaptionRegularIcon,
    LabelPairedXmarkSmRegularIcon,
} from '@deriv/quill-icons/LabelPaired';
import { localize } from '@deriv-com/translations';
import AiAnalysisChat from '../../ai-analysis-chat/ai-analysis-chat';
import { useResetAnalyser } from './use-reset-analyser';
import { useScanAnalyser } from './use-scan-analyser';
import './analysis-flow.scss';
 
const STRATEGIES: { value: ScanFamily; label: string }[] = [
    { value: 'DIGITMATCH', label: 'MATCHES' },
    { value: 'DIGITDIFF', label: 'DIFFERS' },
    { value: 'DIGITOVER', label: 'OVER' },
    { value: 'DIGITUNDER', label: 'UNDER' },
    { value: 'DIGITEVEN', label: 'EVEN' },
    { value: 'DIGITODD', label: 'ODD' },
];
 
const FAMILY_ORDER: ScanFamily[] = [
    'DIGITMATCH',
    'DIGITDIFF',
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITEVEN',
    'DIGITODD',
];
 
const familyLabel = (contract: ScanFamily): string =>
    STRATEGIES.find(item => item.value === contract)?.label ?? contract;
 
const pct = (value: number | null | undefined): string =>
    value === null || value === undefined || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(2)}%`;
 
const money = (value: number | null | undefined): string =>
    value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(2);
 
const signed = (value: number | null | undefined): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
};
 
const MARKET_SCOPE_OPTIONS: { value: MarketScope; label: string }[] = [
    { value: 'flat', label: 'Flat indices only (R_10–R_100)' },
    { value: 'ones', label: '1-second indices only (1HZ*)' },
    { value: 'both', label: 'Flat + 1-second indices' },
    { value: 'all_no_ones', label: 'All digit markets without 1s' },
    { value: 'all', label: 'All digit markets including 1s' },
];
 
const marketScopeLabel = (scope: MarketScope): string =>
    MARKET_SCOPE_OPTIONS.find(option => option.value === scope)?.label ?? MARKET_SCOPE_OPTIONS[2].label;

/** The top-two Matches rule is measured on 1-second market speed only. */
const topTwoMatchRule = (state: ScanState): boolean =>
    state.analysis_method === 'logic' && state.logic.DIGITMATCH === 'top_two';

/** MODE 2 is the rule engine fixed to the Even/Odd parity group contracts. */
const parityMode = (state: ScanState): boolean => state.analysis_method === 'parity';

/** MODE 3 is the rule engine fixed to the matches gap strategy. */
const matchesMode = (state: ScanState): boolean => state.analysis_method === 'matches';

/** MODE 4 is the rule engine fixed to the two Over 2 strategies. */
const over2Mode = (state: ScanState): boolean => state.analysis_method === 'over2';

/** Whether the bot adds a last-digit entry gate in the current mode. */
const entryGateActive = (state: ScanState): boolean =>
    !parityMode(state) &&
    !over2Mode(state) &&
    (matchesMode(state) || state.risk.use_entry_digit || topTwoMatchRule(state));

const FocusMarketSelect = ({ state, disabled }: { state: ScanState; disabled?: boolean }) => {
    const ones_only = topTwoMatchRule(state);
    const all_markets = matchesMode(state) || over2Mode(state);
    const options = state.markets.filter(market =>
        all_markets
            ? true
            : ones_only
              ? isOneSecondSymbol(market.symbol)
              : marketInScope(market.symbol, state.market_scope)
    );
    const locked = state.scanning || state.bot.status === 'running' || state.bot.status === 'starting';
    return (
        <label className='da-field'>
            <span className='da-label'>{localize('MARKET')}</span>
            <select
                value={state.focus_symbol ?? ''}
                onChange={event => scanAnalyser.setFocusSymbol(event.target.value || null)}
                disabled={disabled ?? locked}
                aria-label={localize('Market Selection')}
                data-testid='market-select'
            >
                <option value=''>{localize('All markets')}</option>
                {options.map(market => (
                    <option key={market.symbol} value={market.symbol}>
                        {market.name} · {market.symbol}
                    </option>
                ))}
            </select>
        </label>
    );
};
 
const MarketScopeField = ({ state }: { state: ScanState }) => {
    const ones_only = topTwoMatchRule(state);
    const matches = matchesMode(state);
    return (
        <label className='da-field'>
            <span className='da-label'>{localize('MARKET SCOPE')}</span>
            <select
                value={state.market_scope}
                onChange={event => scanAnalyser.setMarketScope(event.target.value as MarketScope)}
                disabled={ones_only || matches || state.scanning || state.bot.status === 'running' || state.bot.status === 'starting'}
                aria-label={localize('Market scope')}
                data-testid='market-scope'
            >
                {MARKET_SCOPE_OPTIONS.map(option => (
                    <option key={option.value} value={option.value}>
                        {localize(option.label)}
                    </option>
                ))}
            </select>
            <p className='da-note'>
                {localize(
                    'Flat indices are the R_* volatility series; 1-second markets are the 1HZ* series. The scan only analyses markets inside this scope.'
                )}
            </p>
            {ones_only && (
                <p className='da-note' data-testid='top-two-scope-note'>
                    {localize('The top-two Matches rule scans 1-second markets (1HZ*) only, whatever scope is selected.')}
                </p>
            )}
            {matches && (
                <p className='da-note' data-testid='matches-scope-note'>
                    {localize(
                        'MODE 3 measures the real tick speed of every open digit market and scans only those delivering a tick every 1.5 seconds or faster; slow flat indices are excluded whatever scope is selected.'
                    )}
                </p>
            )}
        </label>
    );
};
 
const streamLine = (state: ScanState): string => {
    const streams = state.streams;
    if (!streams.markets) return localize('Connecting to the live market feed…');
    return localize('Live Deriv ticks') + ` · ${streams.live}/${streams.markets} ` + localize('markets streaming');
};
 
const NumberField = ({
    label,
    value,
    min,
    max,
    step,
    onChange,
    testid,
    hint,
}: {
    label: string;
    value: number;
    min: number;
    max?: number;
    step: number;
    onChange: (value: number) => void;
    testid?: string;
    hint?: string;
}) => (
    <label className='da-field'>
        <span>{label}</span>
        <input
            type='number'
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={event => onChange(Number(event.target.value))}
            aria-label={label}
            data-testid={testid}
        />
        {hint && <small className='da-hint'>{hint}</small>}
    </label>
);
 
/** Stake, targets and duration shared by the dashboard and the results panel. */
const RiskFields = ({ state, compact }: { state: ScanState; compact?: boolean }) => (
    <div className={compact ? 'da-grid' : 'da-grid da-grid--wide'}>
        <NumberField
            label={localize('Stake (USD)')}
            value={state.risk.stake}
            min={0.35}
            step={0.01}
            testid='stake-input'
            hint={localize('Two decimals, reused for the whole session.')}
            onChange={value => scanAnalyser.setRisk({ stake: Math.round(value * 100) / 100 })}
        />
        <NumberField
            label={localize('Bulk trades')}
            value={state.risk.bulk_trades}
            min={1}
            max={50}
            step={1}
            testid='bulk-trades-input'
            hint={localize('Identical copies bought together each cycle; the stake is split evenly. 1 keeps a single purchase.')}
            onChange={value => scanAnalyser.setRisk({ bulk_trades: Math.round(value) })}
        />
        <NumberField
            label={localize('Take profit (USD)')}
            value={state.risk.take_profit}
            min={0.01}
            step={0.5}
            testid='take-profit-input'
            onChange={value => scanAnalyser.setRisk({ take_profit: value })}
        />
        <NumberField
            label={localize('Stop loss (USD)')}
            value={state.risk.stop_loss}
            min={0.01}
            step={0.5}
            testid='stop-loss-input'
            onChange={value => scanAnalyser.setRisk({ stop_loss: value })}
        />
    </div>
);
 
/** Whether the analysis picks the contract duration or the user pins it. */
const DurationField = ({ state }: { state: ScanState }) => {
    const auto = state.risk.duration_mode === 'auto';
    const best = state.result?.best ?? null;
    const suggested = best?.suggested_duration ?? null;
    return (
        <>
            <Switch
                checked={auto}
                onChange={enabled => scanAnalyser.setRisk({ duration_mode: enabled ? 'auto' : 'manual' })}
                label={localize('AI TICK DURATION')}
                testid='duration-mode-switch'
                hint={
                    auto
                        ? suggested
                            ? `${localize('On: the analysis picked')} ${suggested} ${localize(
                                  'ticks from'
                              )} ${
                                  best?.logic
                                      ? localize('rule stability')
                                      : best?.duration_basis === 'diff_transition'
                                        ? localize('a verified differs entry window')
                                        : localize('ensemble agreement and regime stability')
                              }.`
                            : localize('On: the analysis will pick the tick duration from its own evidence.')
                        : localize('Off: every trade uses the duration you typed below.')
                }
            />
            {auto ? (
                suggested !== null && (
                    <p className='da-note' data-testid='duration-suggestion'>
                        {localize('Suggested duration')}: {suggested} {localize('ticks')}
                        {best?.contract === 'DIGITDIFF' && best.entry_verified && best.entry_basis !== 'logic_rule'
                            ? ` · ${localize('the differs entry stayed safe through')} ${best.entry_horizon} ${localize(
                                  'ticks'
                              )}`
                            : ''}
                    </p>
                )
            ) : (
                <NumberField
                    label={localize('Duration (ticks)')}
                    value={state.risk.duration_ticks}
                    min={1}
                    max={10}
                    step={1}
                    testid='duration-input'
                    hint={localize('Manual duration used for every trade, 1 to 10 ticks.')}
                    onChange={value => scanAnalyser.setRisk({ duration_ticks: value })}
                />
            )}
        </>
    );
};
 
/** A real on/off switch; the pressed state is the whole opt-in. */
const Switch = ({
    checked,
    onChange,
    label,
    testid,
    hint,
    disabled = false,
}: {
    checked: boolean;
    onChange: (next: boolean) => void;
    label: string;
    testid: string;
    hint: string;
    disabled?: boolean;
}) => (
    <div className='da-switch-row'>
        <button
            type='button'
            role='switch'
            aria-checked={checked}
            className={clsx('da-switch', { 'is-on': checked, 'is-disabled': disabled })}
            onClick={() => (disabled ? undefined : onChange(!checked))}
            disabled={disabled}
            data-testid={testid}
        >
            <span className='da-switch__track' aria-hidden='true'>
                <span className='da-switch__thumb' />
            </span>
            <span className='da-switch__label'>{label}</span>
            <span className='da-switch__state' aria-hidden='true'>
                {checked ? localize('ON') : localize('OFF')}
            </span>
        </button>
        <small className='da-hint'>{hint}</small>
    </div>
);
 
const AutomaticTradingField = ({ state }: { state: ScanState }) => {
    const automatic = state.risk.execution_mode === 'automatic';
    return (
        <Switch
            checked={automatic}
            onChange={enabled => scanAnalyser.setRisk({ execution_mode: enabled ? 'automatic' : 'manual' })}
            label={localize('AUTOMATIC TRADING')}
            testid='auto-trader-switch'
            hint={
                automatic
                    ? localize('On: the bot starts a valid signal without you pressing RUN BOT. Switch off to return to manual.')
                    : localize('Off: manual mode — you press RUN BOT on each signal.')
            }
        />
    );
};
 
const EntryDigitField = ({ state }: { state: ScanState }) => {
    const rule = topTwoMatchRule(state);
    const parity = parityMode(state);
    const matches = matchesMode(state);
    const over2 = over2Mode(state);
    const on = !parity && !over2 && (state.risk.use_entry_digit || rule || matches);
    return (
        <Switch
            checked={on}
            onChange={enabled => scanAnalyser.setRisk({ use_entry_digit: enabled })}
            disabled={rule || parity || matches || over2}
            label={localize('USE ENTRY DIGIT')}
            testid='entry-digit-toggle'
            hint={
                parity
                    ? localize(
                          'MODE 2 trades the Even/Odd group, so there is no digit to wait for. The parity rule itself must hold before the bot trades.'
                      )
                    : over2
                      ? localize(
                            'MODE 4 has no fixed digit gate: the bot waits for the selected Over 2 strategy trigger and revalidates the 1000-tick statistics before every trade.'
                        )
                      : matches
                        ? localize(
                              'Always on for MODE 3: the bot waits until the last digit is the most appearing digit, and this gate cannot be switched off.'
                          )
                      : rule
                        ? localize(
                              'Always on for the top-two rule: the bot waits for the most appearing digit before buying, and this gate cannot be switched off.'
                          )
                        : on
                          ? localize('On: the bot waits for the analysis entry digit before every trade.')
                          : localize('Off: the bot buys immediately and never waits for a digit.')
            }
        />
    );
};
 
/** Martingale recovery, kept visible next to the stake instead of buried in safety. */
const RecoveryFields = ({ state }: { state: ScanState }) => {
    const on = state.risk.martingale > 1;
    return (
        <div className='da-recovery' data-testid='martingale-fields'>
            <Switch
                checked={on}
                onChange={enabled => scanAnalyser.setRisk({ martingale: enabled ? 2 : 1 })}
                label={localize('MARTINGALE')}
                testid='martingale-switch'
                hint={
                    on
                        ? localize(
                              'On: a losing trade multiplies the next stake. A win resets it to the base stake, and it never bypasses the session limits.'
                          )
                        : localize('Off: every trade uses the same stake.')
                }
            />
            {on && (
                <div className='da-grid da-grid--wide'>
                    <NumberField
                        label={localize('Martingale multiplier')}
                        value={state.risk.martingale}
                        min={1.1}
                        max={10}
                        step={0.1}
                        testid='martingale-multiplier-input'
                        hint={localize('Multiplier applied to the stake after a loss (1.1 to 10).')}
                        onChange={value => scanAnalyser.setRisk({ martingale: value })}
                    />
                    <NumberField
                        label={localize('Start martingale after losses')}
                        value={state.risk.martingale_after_losses}
                        min={0}
                        max={50}
                        step={1}
                        testid='martingale-after-losses-input'
                        hint={localize('1 (default) starts on the first loss; a higher N waits for N consecutive losses before multiplying.')}
                        onChange={value => scanAnalyser.setRisk({ martingale_after_losses: Math.round(value) })}
                    />
                </div>
            )}
        </div>
    );
};

const RescanFields = ({ state }: { state: ScanState }) => (
    <>
        <label className='da-check' data-testid='auto-rescan-toggle'>
            <input
                type='checkbox'
                checked={state.risk.auto_rescan}
                onChange={event => scanAnalyser.setRisk({ auto_rescan: event.target.checked })}
            />
            {localize('AUTOMATIC SIGNAL RESCAN')}
        </label>
        {state.risk.auto_rescan ? (
            <>
                <NumberField
                    label={localize('RESCAN AFTER RUNS')}
                    value={state.risk.rescan_after}
                    min={1}
                    step={1}
                    testid='rescan-after-input'
                    hint={localize(
                        'After this many settled trades the bot pauses, runs a fresh analysis and resumes with the new signal.'
                    )}
                    onChange={value => scanAnalyser.setRisk({ rescan_after: Math.round(value) })}
                />
                <NumberField
                    label={localize('RESCAN AFTER LOSSES')}
                    value={state.risk.rescan_after_losses}
                    min={0}
                    max={50}
                    step={1}
                    testid='rescan-after-losses-input'
                    hint={localize(
                        'Re-run the analysis after this many consecutive losses, whatever the run count. 0 disables the loss trigger.'
                    )}
                    onChange={value => scanAnalyser.setRisk({ rescan_after_losses: Math.round(value) })}
                />
            </>
        ) : (
            <p className='da-note'>{localize('Off: the signal never changes automatically during a session.')}</p>
        )}
    </>
);
 
const SafetyFields = ({ state }: { state: ScanState }) => (
    <details className='da-safety' data-testid='session-safety'>
        <summary>
            {localize('SESSION SAFETY')}
            <span className='da-evidence__hint'>{localize('losses · trades · time')}</span>
        </summary>
        <div className='da-grid'>
            <NumberField
                label={localize('Max consecutive losses')}
                value={state.risk.max_consecutive_losses}
                min={0}
                max={50}
                step={1}
                testid='max-losses-input'
                hint={localize('0 turns the limit off.')}
                onChange={value => scanAnalyser.setRisk({ max_consecutive_losses: Math.round(value) })}
            />
            <NumberField
                label={localize('Max trades per session')}
                value={state.risk.max_trades}
                min={0}
                max={1000}
                step={1}
                testid='max-trades-input'
                hint={localize('0 turns the limit off.')}
                onChange={value => scanAnalyser.setRisk({ max_trades: Math.round(value) })}
            />
            <NumberField
                label={localize('Max session minutes')}
                value={state.risk.max_session_minutes}
                min={0}
                max={1440}
                step={1}
                testid='max-minutes-input'
                hint={localize('0 turns the limit off.')}
                onChange={value => scanAnalyser.setRisk({ max_session_minutes: Math.round(value) })}
            />
        </div>
    </details>
);
 
/** Barriers a contract can settle as a win, matching the engine's barrier set. */
const TARGET_DIGITS: Record<ScanFamily, number[]> = {
    DIGITMATCH: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    DIGITDIFF: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    DIGITOVER: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    DIGITUNDER: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    DIGITEVEN: [],
    DIGITODD: [],
};
 
/** Barrier a family starts on the moment its box is ticked (Over and Under only). */
const TARGET_DEFAULT: Partial<Record<ScanFamily, number>> = {
    DIGITOVER: 2,
    DIGITUNDER: 8,
};
 
const targetLabel = (family: ScanFamily, digit: number | 'all'): string => {
    if (family === 'DIGITOVER') {
        return digit === 'all' ? `${localize('Over')} · ${localize('all barrier digits')}` : `${localize('Over')} ${digit}`;
    }
    if (family === 'DIGITUNDER') {
        return digit === 'all' ? `${localize('Under')} · ${localize('all barrier digits')}` : `${localize('Under')} ${digit}`;
    }
    if (family === 'DIGITEVEN') return `${localize('Even')} · ${localize('0, 2, 4, 6, 8')}`;
    if (family === 'DIGITODD') return `${localize('Odd')} · ${localize('1, 3, 5, 7, 9')}`;
    if (family === 'DIGITMATCH') return `${localize('Matches')} · ${localize('all digits')}`;
    return `${localize('Differs')} · ${localize('all digits')}`;
};
 
/**
 * The verdict the engine reached, shown right under the analysis method the
 * user picked. TRADE appears only for a validated edge; everything else is an
 * explicit NO TRADE with the checks that refused it.
 */
const DecisionLine = ({ decision }: { decision: Decision | null | undefined }) => {
    if (!decision) return null;
    const trade = decision.action === 'TRADE';
    return (
        <div
            className={clsx('da-decision', trade ? 'da-decision--trade' : 'da-decision--no-trade')}
            data-testid='decision-trigger'
            data-action={decision.action}
        >
            <span className='da-decision__badge'>{trade ? localize('TRADE') : localize('NO TRADE')}</span>
            <div className='da-decision__body'>
                <strong data-testid='decision-headline'>{decision.headline}</strong>
                {decision.triggers.slice(0, 2).map(trigger => (
                    <small key={trigger}>{trigger}</small>
                ))}
            </div>
        </div>
    );
};

const DECISION_CHECK_LABELS: Record<Decision['checks'][number]['key'], string> = {
    probability: 'Probability vs break-even',
    ev: 'Expected value',
    significance: 'Statistical significance',
    sample: 'Sample size',
    reliability: 'Model reliability',
    oos: 'Out-of-sample replay',
};

/** The full gate-by-gate trigger behind the current decision. */
const DecisionCard = ({ decision, statsRule = false }: { decision: Decision; statsRule?: boolean }) => {
    const trade = decision.action === 'TRADE';
    const labels = statsRule
        ? { ...DECISION_CHECK_LABELS, probability: 'Target digit share', ev: 'Payout quote' }
        : DECISION_CHECK_LABELS;
    return (
        <section
            className={clsx('da-decision-card', trade ? 'da-decision-card--trade' : 'da-decision-card--no-trade')}
            data-testid='decision-card'
            data-action={decision.action}
        >
            <div className='da-decision-card__top'>
                <span className='da-decision__badge'>{trade ? localize('TRADE') : localize('NO TRADE')}</span>
                <strong data-testid='decision-headline'>{decision.headline}</strong>
            </div>
            <ul className='da-list da-decision-card__checks' data-testid='decision-checks'>
                {decision.checks.map(check => (
                    <li key={check.key} data-ok={check.ok === null ? 'pending' : check.ok ? 'pass' : 'fail'}>
                        <span className='da-decision-card__mark' aria-hidden='true'>
                            {check.ok === null ? '…' : check.ok ? '✓' : '✗'}
                        </span>
                        <span>
                            <strong>{localize(labels[check.key])}</strong> — {check.detail}
                        </span>
                    </li>
                ))}
            </ul>
            <p className='da-note'>
                {trade
                    ? localize(
                          'Executes only while this verdict holds. Run the walk-forward replay to confirm the edge on unseen ticks.'
                      )
                    : localize(
                          'The engine returns NO TRADE rather than trade a weak signal. Widen the targets or scan again later.'
                      )}
            </p>
        </section>
    );
};

const AnalysisMethodField = ({ state }: { state: ScanState }) => (
    <>
        <label className='da-field'>
            <span className='da-label'>{localize('ANALYSIS METHOD')}</span>
            <select
                value={state.analysis_method}
                onChange={event => scanAnalyser.setAnalysisMethod(event.target.value as AnalysisMethod)}
                disabled={state.scanning}
                aria-label={localize('Analysis method')}
                data-testid='analysis-method'
            >
                <option value='ai'>{localize('AI analysis — live ensemble model')}</option>
                <option value='logic'>{localize('AI logic analysis — rule engine')}</option>
                <option value='parity'>{localize('MODE 2 — Even/Odd AI engine (3 strategies)')}</option>
                <option value='matches'>{localize('MODE 3 — Matches gap / Differs pair')}</option>
                <option value='over2'>{localize('MODE 4 — Over 2 (statistical / sequence)')}</option>
                <option value='reset'>{localize('MODE 5 — Reset Call / Reset Put strategy')}</option>
            </select>
        </label>
        <DecisionLine decision={state.last_decision} />
    </>
);
 
/**
 * Matches and Differs ask how to analyse before the scan, per the rule sheet:
 * Differs picks multilayer research or appear/disappear tracking, Matches
 * picks all-digits analysis or appear/disappear tracking. Over and Under use
 * one pinned rule per barrier, summarised here so the conditions are visible.
 */
const LogicRuleFields = ({ state }: { state: ScanState }) => {
    const diff_on = state.targets.DIGITDIFF !== undefined;
    const match_on = state.targets.DIGITMATCH !== undefined;
    const over_under_all = state.targets.DIGITOVER === 'all' && state.targets.DIGITUNDER === 'all';
    const pins: { family: 'DIGITOVER' | 'DIGITUNDER'; target: number | 'all' }[] = [];
    (['DIGITOVER', 'DIGITUNDER'] as const).forEach(family => {
        const value = state.targets[family];
        if (value !== undefined) pins.push({ family, target: value });
    });
    return (
        <section className='da-section da-logic-rules' data-testid='logic-rules'>
            <p className='da-note'>
                {localize(
                    'The rule engine compares each digit’s share of the last 1000 ticks with the 10.2% fair share, checks the last 200 ticks so the cold digits are not heating up, and only trades the exact entry pattern.'
                )}
            </p>
            <label className='da-check' data-testid='logic-over-under-all'>
                <input
                    type='checkbox'
                    checked={over_under_all}
                    disabled={state.scanning}
                    onChange={event => {
                        const next = event.target.checked;
                        scanAnalyser.setTarget('DIGITOVER', next ? 'all' : null);
                        scanAnalyser.setTarget('DIGITUNDER', next ? 'all' : null);
                    }}
                />
                {localize('Analyse both Over and Under — every barrier digit, safest market first')}
            </label>
            {diff_on && (
                <label className='da-field'>
                    <span className='da-label'>{localize('DIFFERS ANALYSIS')}</span>
                    <select
                        value={state.logic.DIGITDIFF}
                        disabled={state.scanning}
                        onChange={event => scanAnalyser.setLogicMode('DIGITDIFF', event.target.value)}
                        aria-label={localize('Differs analysis mode')}
                        data-testid='logic-mode-DIGITDIFF'
                    >
                        <option value='multilayer'>
                            {localize('Multilayer analysis — 1000/700/500/300/200 ticks + decision maker')}
                        </option>
                        <option value='appearance'>
                            {localize('Most/least appearing digits — appear/disappear patterns')}
                        </option>
                    </select>
                </label>
            )}
            {match_on && (
                <>
                    <label className='da-field'>
                        <span className='da-label'>{localize('MATCHES ANALYSIS')}</span>
                        <select
                            value={state.logic.DIGITMATCH}
                            disabled={state.scanning}
                            onChange={event => scanAnalyser.setLogicMode('DIGITMATCH', event.target.value)}
                            aria-label={localize('Matches analysis mode')}
                            data-testid='logic-mode-DIGITMATCH'
                        >
                            <option value='all_digits'>{localize('All digits analysis')}</option>
                            <option value='appearance'>
                                {localize('Most/least appearing digits — appear/disappear patterns')}
                            </option>
                            <option value='top_two'>
                                {localize('Top two digits — gap ≤ 0.30% (1s markets · 1-tick)')}
                            </option>
                        </select>
                    </label>
                    {state.logic.DIGITMATCH === 'top_two' && (
                        <p className='da-note' data-testid='logic-top-two-note'>
                            {localize(
                                'Runs on 1-second markets only. Use entry digit switches on automatically: the most appearing digit is the entry gate and the second most appearing digit is the Matches target over the last 1000 ticks; both must be unique, so when digits tie the rule waits for the market to settle. Their percentages must be within 0.30 points. Duration defaults to 1 tick, and the payout quote is not part of this rule.'
                            )}
                        </p>
                    )}
                    <LogicDigitPicker state={state} />
                </>
            )}
            {pins.length > 0 && (
                <ul className='da-list da-note' data-testid='logic-over-under-rules'>
                    {pins.map(({ family, target }) => {
                        if (target === 'all') {
                            return (
                                <li key={family}>
                                    <strong>{targetLabel(family, 'all')}</strong>{' '}
                                    {localize(
                                        'every barrier digit is checked against its rule; the safest market with the strongest hold is signalled.'
                                    )}
                                </li>
                            );
                        }
                        const spec = overUnderSpec(family, target);
                        if (!spec) return null;
                        return (
                            <li key={`${family}:${target}`}>
                                <strong>{targetLabel(family, target)}</strong>{' '}
                                {localize('cold')} {spec.suppressed.join(', ')} &lt; {pct(LOGIC_SHARE_FLOOR)} ·{' '}
                                {localize('coldest in')} {spec.least_in.join(', ')} · {localize('top two in')}{' '}
                                {spec.top_two_in[0]}–{spec.top_two_in[spec.top_two_in.length - 1]} ·{' '}
                                {localize('entry')} {spec.entry_prev[0]}–{spec.entry_prev[spec.entry_prev.length - 1]}{' '}
                                ≥ {pct(spec.entry_floor)} {localize('then touch')} {spec.entry_touch.join(', ')}
                            </li>
                        );
                    })}
                </ul>
            )}
            <p className='da-note' data-testid='logic-exit-note'>
                {localize(
                    'Exit: trading on the market stops the moment its coldest digit joins the winning side, becomes the most appearing digit, or the losing digits start gaining in the last 200 ticks.'
                )}
            </p>
        </section>
    );
};
 
/** Optional digit restriction for Matches; an empty selection analyses every digit. */
const LogicDigitPicker = ({ state }: { state: ScanState }) => {
    const selected = state.logic.digits.DIGITMATCH;
    const toggle = (digit: number) => {
        const next = selected.includes(digit)
            ? selected.filter(item => item !== digit)
            : [...selected, digit].sort((a, b) => a - b);
        scanAnalyser.setLogicDigits('DIGITMATCH', next);
    };
    return (
        <div className='da-logic__chips' data-testid='logic-digits-DIGITMATCH'>
            <span className='da-label'>{localize('MATCHES DIGITS')}</span>
            <label className={clsx('da-logic__chip', { 'is-on': !selected.length })}>
                <input
                    type='checkbox'
                    checked={!selected.length}
                    onChange={() => scanAnalyser.setLogicDigits('DIGITMATCH', [])}
                />
                {localize('All digits')}
            </label>
            {TARGET_DIGITS.DIGITMATCH.map(digit => (
                <label key={digit} className={clsx('da-logic__chip', { 'is-on': selected.includes(digit) })}>
                    <input type='checkbox' checked={selected.includes(digit)} onChange={() => toggle(digit)} />
                    {digit}
                </label>
            ))}
        </div>
    );
};
 
/**
 * Contract types are ticked to include them in the scan. Over and Under then
 * need one barrier digit; Matches and Differs always evaluate every digit, so
 * they have no digit picker. With nothing ticked the engine scans every family
 * and every barrier, which is the unconstrained default.
 */
const DigitTargets = ({ state }: { state: ScanState }) => {
    const pinned = FAMILY_ORDER.filter(family => state.targets[family] !== undefined);
    return (
        <section className='da-section da-targets' data-testid='digit-targets'>
            <span className='da-label'>{localize('DIGIT TARGETS')}</span>
            <p className='da-note'>
                {localize(
                    'Tick the contract types to analyse. Over and Under also need a barrier digit; Matches and Differs always analyse every digit. Clear every box to analyse all contract types.'
                )}
            </p>
            <ul className='da-targets__list'>
                {FAMILY_ORDER.map(family => {
                    const value = state.targets[family];
                    const on = value !== undefined;
                    const every_digit =
                        family === 'DIGITMATCH' || family === 'DIGITDIFF' || isGroupFamily(family) || value === 'all';
                    return (
                        <li key={family} className={clsx('da-target', { 'is-on': on })}>
                            <label className='da-check'>
                                <input
                                    type='checkbox'
                                    checked={on}
                                    disabled={state.scanning}
                                    onChange={event =>
                                        scanAnalyser.setTarget(
                                            family,
                                            !event.target.checked
                                                ? null
                                                : every_digit
                                                  ? 'all'
                                                  : TARGET_DEFAULT[family] ?? 2
                                        )
                                    }
                                    aria-label={`${familyLabel(family)} ${localize('target')}`}
                                    data-testid={`target-toggle-${family}`}
                                />
                                {familyLabel(family)}
                            </label>
                            {on && (every_digit ? (
                                <span className='da-target__all' data-testid={`target-all-${family}`}>
                                    {isGroupFamily(family)
                                        ? family === 'DIGITEVEN'
                                            ? localize('0, 2, 4, 6, 8')
                                            : localize('1, 3, 5, 7, 9')
                                        : localize('all digits')}
                                </span>
                            ) : (
                                <select
                                    value={typeof value === 'number' ? value : ''}
                                    disabled={state.scanning}
                                    onChange={event => scanAnalyser.setTarget(family, Number(event.target.value))}
                                    aria-label={`${familyLabel(family)} ${localize('barrier digit')}`}
                                    data-testid={`target-digit-${family}`}
                                >
                                    {TARGET_DIGITS[family].map(digit => (
                                        <option key={digit} value={digit}>
                                            {targetLabel(family, digit)}
                                        </option>
                                    ))}
                                </select>
                            ))}
                        </li>
                    );
                })}
            </ul>
            <p className='da-note' data-testid='target-summary'>
                {pinned.length
                    ? `${localize('Pinned')}: ${pinned
                          .map(family => targetLabel(family, state.targets[family] as number | 'all'))
                          .join(' · ')}`
                    : localize('No targets pinned: every contract family and every barrier is analysed.')}
            </p>
        </section>
    );
};
 
/** MODE 2 runs three independent Even/Odd strategies; any subset can be on. */
const MODE2_STRATEGIES: { id: ParityStrategyId; hint: string }[] = [
    { id: 'streak', hint: 'buy a developing streak while its history says it continues' },
    { id: 'alternation', hint: 'fast hedge: buy the next parity while the market alternates' },
    { id: 'reversal', hint: 'after four identical-parity ticks, buy the opposite group once' },
];

/** MODE 2 pins the scan to the Even/Odd group contracts on every market. */
const ParityTargets = () => (
    <section className='da-section da-targets' data-testid='parity-targets'>
        <span className='da-label'>{localize('PARITY TARGETS')}</span>
        <p className='da-note'>
            {localize(
                'MODE 2 analyses both Even/Odd group contracts on every market from the last 1,000 live ticks. The strongest strategy signal that clears its out-of-sample check becomes the trade.'
            )}
        </p>
        <ul className='da-targets__list'>
            <li className='da-target is-on'>
                <span className='da-check'>{localize('Even')}</span>
                <span className='da-target__all'>0, 2, 4, 6, 8</span>
            </li>
            <li className='da-target is-on'>
                <span className='da-check'>{localize('Odd')}</span>
                <span className='da-target__all'>1, 3, 5, 7, 9</span>
            </li>
        </ul>
        <p className='da-note' data-testid='mode2-rule-note'>
            {localize(
                'Three strategies share one analysis: streak formation (continuation from historical streak lengths, 3 of 5 same-parity digits above 10%, duration near the predicted streak end), alternation (next-parity frequency measured after the same transition, rechecked every tick), and four-digit reversal (four identical-parity ticks, one trade per four-tick window). Every rule must also clear a 200-tick unseen holdout before it validates.'
            )}
        </p>
    </section>
);

/** MODE 2 lets each strategy run independently; at least one stays on. */
const Mode2Selection = ({ state }: { state: ScanState }) => {
    const enabled: Record<ParityStrategyId, boolean> = {
        streak: state.logic.parity_streak,
        alternation: state.logic.parity_alternation,
        reversal: state.logic.parity_reversal,
    };
    const on_count = MODE2_STRATEGIES.filter(item => enabled[item.id]).length;
    return (
        <section className='da-section' data-testid='mode2-selection'>
            <span className='da-label'>{localize('MODE 2 STRATEGIES')}</span>
            <p className='da-note'>
                {localize(
                    'The three strategies keep their own signal state and trade independently. Turn any of them off to scan with the rest; at least one strategy always stays on.'
                )}
            </p>
            {MODE2_STRATEGIES.map(item => (
                <label className='da-check' key={item.id} data-testid={`mode2-toggle-${item.id}`}>
                    <input
                        type='checkbox'
                        checked={enabled[item.id]}
                        disabled={state.scanning || (enabled[item.id] && on_count === 1)}
                        onChange={event => scanAnalyser.setMode2Strategy(item.id, event.target.checked)}
                    />
                    {localize(PARITY_STRATEGY_LABELS[item.id])} — {localize(item.hint)}
                </label>
            ))}
        </section>
    );
};

/** MODE 2 live dashboard: the shared 1,000-tick analysis and every strategy state. */
const ParityDashboard = ({
    evidence,
    contract,
    state,
}: {
    evidence: ParityEvidence;
    contract: ScanCandidate['contract'];
    state: ScanState;
}) => {
    const sideLabel = (side: 'even' | 'odd' | null): string =>
        side === null ? '—' : localize(side === 'even' ? 'EVEN' : 'ODD');
    const bot = state.bot;
    const execution =
        bot.status === 'idle' ? localize('Not running') : `${bot.status.toUpperCase()} · ${bot.phase}`;
    return (
        <section className='da-section' data-testid='parity-dashboard'>
            <div className='da-meta'>
                <span className='da-label'>{localize('EVEN / ODD ENGINE')}</span>
                <span>
                    {evidence.window} {localize('ticks')} · {localize('live Deriv history')}
                </span>
            </div>
            <div className='da-metrics'>
                <Metric
                    label={localize('EVEN TOTAL')}
                    value={pct(evidence.even_share)}
                    hint={`${evidence.even_count} / ${evidence.window} · 0, 2, 4, 6, 8`}
                />
                <Metric
                    label={localize('ODD TOTAL')}
                    value={pct(evidence.odd_share)}
                    hint={`${evidence.odd_count} / ${evidence.window} · 1, 3, 5, 7, 9`}
                />
                <Metric
                    label={localize('CURRENT STREAK')}
                    value={`${evidence.streak.length} × ${sideLabel(evidence.streak.parity)}`}
                    hint={`${localize('longest')} ${evidence.streak.max_even} ${localize('even')} · ${
                        evidence.streak.max_odd
                    } ${localize('odd')}`}
                />
                <Metric
                    label={localize('ALTERNATION')}
                    value={
                        evidence.alternation.active
                            ? localize('FAST MODE ACTIVE')
                            : `${(evidence.alternation.recent_rate * 100).toFixed(2)}% ${localize('switch rate')}`
                    }
                    hint={`${evidence.alternation.switches} ${localize('switches')} · ${evidence.alternation.holds} ${localize(
                        'holds'
                    )} · ${localize('next switch')} ${pct(evidence.alternation.conditional)}`}
                />
            </div>
            <div className='da-metrics'>
                <Metric
                    label={localize('PREDICTED NEXT PARITY')}
                    value={sideLabel(evidence.prediction.next_parity)}
                    hint={evidence.prediction.note}
                />
                <Metric
                    label={localize('STREAK OUTLOOK')}
                    value={`${pct(evidence.streak.continuation)} ${localize('continue')}`}
                    hint={`${localize('historical runs')} ${evidence.streak.samples} · ${localize(
                        'predicted end in'
                    )} ~${evidence.streak.expected_remaining} ${localize('ticks')}`}
                />
                <Metric
                    label={localize('REVERSAL OUTLOOK')}
                    value={evidence.four_run === null ? localize('No four-run') : sideLabel(evidence.four_run)}
                    hint={
                        evidence.last_four.length
                            ? `${localize('last four')}: ${evidence.last_four.join(', ')} · ${evidence.out_of_sample.reversal.note}`
                            : localize('waiting for four ticks')
                    }
                />
                <Metric
                    label={localize('ACTIVE STRATEGY')}
                    value={evidence.label}
                    hint={`${localize('signal')} ${pct(evidence.confidence)} · ${localize('duration')} ${
                        evidence.duration
                    } ${localize('ticks')}`}
                />
            </div>
            <div className='da-metrics'>
                <Metric label={localize('CONTRACT TYPE')} value={contract} hint={localize('group contract · no barrier digit')} />
                <Metric
                    label={localize('EXECUTION STATUS')}
                    value={execution}
                    hint={`${bot.completed} ${localize('settled')} · ${bot.wins}W ${bot.losses}L · ${localize('net')} ${money(
                        bot.net
                    )}`}
                />
                <Metric
                    label={localize('OUT-OF-SAMPLE')}
                    value={
                        evidence.out_of_sample.streak.rate === null
                            ? '—'
                            : pct(evidence.out_of_sample.streak.rate)
                    }
                    hint={evidence.out_of_sample.streak.note}
                />
            </div>
            <p className='da-note' data-testid='parity-digit-shares'>
                {evidence.digit_shares.map(row => `${row.digit}: ${pct(row.share)}`).join(' · ')}
            </p>
            <ul className='da-list' data-testid='parity-strategies'>
                {evidence.strategies.map(strategy => (
                    <li key={strategy.id} data-testid={`parity-strategy-${strategy.id}`}>
                        <strong>{localize(strategy.label)}</strong>
                        {' — '}
                        {!strategy.enabled
                            ? localize('switched off')
                            : strategy.active
                              ? `${localize('ACTIVE on')} ${sideLabel(strategy.side)} · ${localize('confidence')} ${pct(
                                    strategy.confidence
                                )}${strategy.validated ? ` · ${localize('validated out of sample')}` : ''}`
                              : localize('waiting')}
                        {' · '}
                        {strategy.note}
                    </li>
                ))}
            </ul>
            <p className='da-note'>
                {localize(
                    'Open contracts and settled results appear in the run monitor. A streak ending or an alternation is never treated as proof that the opposite parity is due; only the measured, out-of-sample-confirmed history can validate a trade.'
                )}
            </p>
        </section>
    );
};

/** MODE 3 lets either of its two strategies run alone or both together. */
const Mode3Selection = ({ state }: { state: ScanState }) => {
    const { matches_on, differs_on } = state.logic;
    return (
        <section className='da-section' data-testid='mode3-selection'>
            <span className='da-label'>{localize('MODE 3 STRATEGIES')}</span>
            <p className='da-note'>
                {localize(
                    'Choose which strategies MODE 3 analyses. You can run both together, or keep only one and leave the other switched off. At least one strategy stays on.'
                )}
            </p>
            <label className='da-check' data-testid='mode3-toggle-matches'>
                <input
                    type='checkbox'
                    checked={matches_on}
                    disabled={state.scanning || (matches_on && !differs_on)}
                    onChange={event => scanAnalyser.setMode3Strategy('matches', event.target.checked)}
                />
                {localize('Matches gap strategy')}
            </label>
            <label className='da-check' data-testid='mode3-toggle-differs'>
                <input
                    type='checkbox'
                    checked={differs_on}
                    disabled={state.scanning || (differs_on && !matches_on)}
                    onChange={event => scanAnalyser.setMode3Strategy('differs', event.target.checked)}
                />
                {localize('Differs pair strategies')}
            </label>
        </section>
    );
};

/** MODE 3 pins the scan to the Matches gap rule across the fastest digit markets. */
const MatchesStrategy = () => (
    <section className='da-section da-targets' data-testid='matches-strategy'>
        <span className='da-label'>{localize('MATCHES GAP STRATEGY')}</span>
        <p className='da-note'>{localize('MODE 3 trades DIGITMATCH on the most appearing digit, targeting the second most appearing digit.')}</p>
        <ul className='da-targets__list'>
            <li className='da-target is-on'>
                <span className='da-check'>{localize('Entry digit')}</span>
                <span className='da-target__all'>{localize('most appearing digit')}</span>
            </li>
            <li className='da-target is-on'>
                <span className='da-check'>{localize('Matches target')}</span>
                <span className='da-target__all'>{localize('second most appearing digit')}</span>
            </li>
            <li className='da-target is-on'>
                <span className='da-check'>{localize('Duration')}</span>
                <span className='da-target__all'>{localize('1 tick')}</span>
            </li>
        </ul>
        <p className='da-note' data-testid='matches-rule-note'>
            {localize(
                'Rule: over the last 1000 ticks the two most appearing digits must be unique and their percentages must differ by 0.10% to 0.30%, inclusive. The bot buys when the last digit is the most appearing digit and revalidates the clauses immediately before each purchase. A tie, a gap below 0.10% or above 0.30% means no trade.'
            )}
        </p>
        <p className='da-note'>
            {localize(
                'The scan measures real tick delivery on every open digit market and analyses only markets ticking at 1.5 seconds or faster, so slow flat indices are excluded.'
            )}
        </p>
    </section>
);

/** MODE 3's two independent Differs lanes. */
const DiffersStrategy = () => (
    <section className='da-section da-targets' data-testid='differs-strategy'>
        <span className='da-label'>{localize('DIFFERS PAIR STRATEGIES')}</span>
        <p className='da-note'>
            {localize(
                'Two independent Differs lanes run alongside Matches on every scanned market. Each lane reads the market’s own rolling 1000 ticks, recalculates every tick and never shares data with another market.'
            )}
        </p>
        <ul className='da-targets__list'>
            {DIFFERS_LANES.map(lane => (
                <li className='da-target is-on' key={lane.id} data-testid={`differs-lane-${lane.id.toLowerCase()}`}>
                    <span className='da-check'>
                        {lane.id} · {localize('pair')} {lane.pair[0]}/{lane.pair[1]}
                    </span>
                    <span className='da-target__all'>
                        {localize('active only while the most appearing digit is')} {lane.active_when.join(', ')} ·{' '}
                        {localize('target = lower appearance % of the pair')}
                    </span>
                </li>
            ))}
            <li className='da-target is-on'>
                <span className='da-check'>{localize('Entry & duration')}</span>
                <span className='da-target__all'>
                    {localize('buy DIGITDIFF on the target when the last digit is the target')} · {DIFFERS_DURATION}{' '}
                    {localize('ticks')} · {DIFFERS_RUNS} {localize('runs')}
                </span>
            </li>
        </ul>
        <p className='da-note' data-testid='differs-rule-note'>
            {localize(
                'Rule: each lane activates only inside its most appearing digit range; the target is always the strictly lower appearing digit of the pair, and a tie skips the lane. The bot waits until the last digit is the target, revalidates the lane immediately before each purchase and buys the 2-tick Differs contract. Every lane defaults to 2 runs per segment.'
            )}
        </p>
    </section>
);

/** MODE 4: selects one Over 2 mode alone, or modes one and two together. */
const Over2Strategy = ({ state }: { state: ScanState }) => {
    const { over2_mode_one, over2_mode_two, over2_mode_three, over2_three_runs } = state.logic;
    return (
        <section className='da-section da-targets' data-testid='over2-strategy'>
            <span className='da-label'>{localize('OVER 2 STRATEGIES')}</span>
            <label className='da-field'>
                <span className='da-label'>{localize('MODE 4 SELECTION')}</span>
                <select
                    value={over2SelectionOf(state.logic)}
                    onChange={event => scanAnalyser.setOver2Selection(event.target.value as Over2Selection)}
                    disabled={state.scanning}
                    aria-label={localize('Over 2 mode selection')}
                    data-testid='over2-selection'
                >
                    <option value='one'>{localize('Mode one only — statistical entry')}</option>
                    <option value='two'>{localize('Mode two only — sequence entry')}</option>
                    <option value='three'>{localize('Mode three only — two-run sequential entry')}</option>
                    <option value='both'>{localize('Both modes — mode one and mode two')}</option>
                </select>
            </label>
            <p className='da-note'>
                {localize(
                    'Select one Over 2 mode to analyse only that strategy, or choose Both modes to run mode one and mode two together. Each strategy reads its market’s own rolling 1000 ticks, recalculates on every tick and revalidates the statistics immediately before each purchase.'
                )}
            </p>
            <ul className='da-targets__list'>
                <li className={clsx('da-target', { 'is-on': over2_mode_one })} data-testid='over2-mode-one-row'>
                    <span className='da-check'>{localize('Mode one — statistical entry')}</span>
                    <span className='da-target__all'>
                        {localize('most and second most digits both > 2 · at least two of 0, 1, 2 below')} {pct(OVER2_COLD_FLOOR)}{' '}
                        · {localize('buy on')} {localize('two cold-digit touches in')} {OVER2_TOUCH_WINDOW} {localize('ticks')} ·{' '}
                        {OVER2_DURATION} {localize('tick')} · {OVER2_RUNS.M1} {localize('run')}
                    </span>
                </li>
                <li className={clsx('da-target', { 'is-on': over2_mode_two })} data-testid='over2-mode-two-row'>
                    <span className='da-check'>{localize('Mode two — sequence entry')}</span>
                    <span className='da-target__all'>
                        {localize('at least two of 0, 1, 2 below')} {pct(OVER2_COLD_FLOOR)} · {localize('most digit even')} ·{' '}
                        {localize('second most > 2')} · {OVER2_UPPER_RUN} × 0–{OVER2_UPPER_MAX} → 5–9 → {localize('return')} ·{' '}
                        {OVER2_DURATION} {localize('tick')} · {OVER2_RUNS.M2} {localize('runs')}
                    </span>
                </li>
                <li className={clsx('da-target', { 'is-on': over2_mode_three })} data-testid='over2-mode-three-row'>
                    <span className='da-check'>{localize('Mode three — two-run sequence')}</span>
                    <span className='da-target__all'>
                        {localize('at least two of 0, 1, 2 below')} {pct(OVER2_COLD_FLOOR)} · {localize('most and second most in 4–9')} ·{' '}
                        {localize('two cold touches → first 5–9 buys')} ·{' '}
                        {over2_three_runs === 2 ? localize('then 0/1 buys the follow-up') : localize('follow-up disabled')} ·{' '}
                        {OVER2_DURATION} {localize('tick')} · {over2_three_runs} {over2_three_runs === 1 ? localize('run') : localize('runs')}
                    </span>
                </li>
            </ul>
            {over2_mode_three && (
                <label className='da-field'>
                    <span className='da-label'>{localize('MODE THREE RUNS')}</span>
                    <select
                        value={over2_three_runs}
                        onChange={event => scanAnalyser.setOver2ThreeRuns(Number(event.target.value))}
                        disabled={state.scanning}
                        aria-label={localize('Mode three run count')}
                        data-testid='over2-three-runs'
                    >
                        <option value={2}>{localize('2 runs — first run then follow-up')}</option>
                        <option value={1}>{localize('1 run — first only, follow-up disabled')}</option>
                    </select>
                </label>
            )}
            <p className='da-note' data-testid='over2-rule-note'>
                {localize(
                    'All strategies buy a one-tick Over 2 contract. Mode one activates when the two most appearing digits are both above 2 and at least two of 0, 1, 2 sit below 10%, then waits for the moving window to touch at least two of those cold digits. Mode two also needs the most appearing digit to be even, then waits for three consecutive upper ticks (0–4), at least one lower tick (5–9) and the immediate return to the upper category. Mode three needs the most and second most digits in 4–9, buys on the first 5–9 digit after touches of two cold digits among 0, 1, 2, then buys the follow-up run on the next 0 or 1; set 1 run to trade the first run only. A broken sequence resets and no trade fires early.'
                )}
            </p>
        </section>
    );
};

/** Market, money and execution settings, collapsed behind a gear on the dashboard. */
const DashboardSettings = ({ state }: { state: ScanState }) => {
    const [open, set_open] = useState(false);
    const market = state.markets.find(item => item.symbol === state.focus_symbol);
    return (
        <>
            <button
                type='button'
                className='da-settings-bar'
                onClick={() => set_open(value => !value)}
                aria-expanded={open}
                aria-controls='da-dashboard-settings'
                data-testid='dashboard-settings-toggle'
            >
                <span className='da-settings-bar__icon' aria-hidden='true'>
                    <LabelPairedGearSmRegularIcon />
                </span>
                <span className='da-settings-bar__label'>{localize('MARKET & STAKE SETTINGS')}</span>
                <span className='da-settings-bar__summary' data-testid='settings-summary'>
                    {market ? market.name : localize('All markets')} · {localize('stake')} {money(state.risk.stake)} ·{' '}
                    {state.risk.bulk_trades > 1 ? `${state.risk.bulk_trades}× · ` : ''}
                    {localize('TP')} {money(state.risk.take_profit)} / {localize('SL')} {money(state.risk.stop_loss)} ·{' '}
                    {state.risk.execution_mode === 'automatic' ? localize('automatic') : localize('manual')} ·{' '}
                    {state.risk.duration_mode === 'auto'
                        ? localize('AI duration')
                        : `${state.risk.duration_ticks}${localize('t')}`}{' '}
                    · {marketScopeLabel(state.market_scope)}
                    {state.risk.martingale > 1
                        ? ` · ${localize('martingale')} ${state.risk.martingale}×${
                              state.risk.martingale_after_losses > 1 ? ` ${localize('after')} ${state.risk.martingale_after_losses}L` : ''
                          }`
                        : ''}
                    {state.risk.auto_rescan && state.risk.rescan_after_losses > 0
                        ? ` · ${localize('rescan')} @${state.risk.rescan_after_losses}L`
                        : ''}
                </span>
                <span className='da-settings-bar__chevron' aria-hidden='true'>
                    {open ? '▴' : '▾'}
                </span>
            </button>
            {open && (
                <section className='da-section' id='da-dashboard-settings' data-testid='dashboard-settings'>
                    <MarketScopeField state={state} />
                    <FocusMarketSelect state={state} />
                    <RiskFields state={state} compact />
                    <RecoveryFields state={state} />
                    <DurationField state={state} />
                    <EntryDigitField state={state} />
                    <AutomaticTradingField state={state} />
                    <RescanFields state={state} />
                    <SafetyFields state={state} />
                </section>
            )}
        </>
    );
};
 
const DashboardView = ({ state }: { state: ScanState }) => {
    const blocked = state.scanning || !state.signed_in;
    return (
        <div className='da-flow' data-view='dashboard'>
            <span className='da-eyebrow'>{localize('ROOT INTELLIGENCE')}</span>
            <h3 className='da-heading' data-testid='dashboard-heading'>
                {localize('AI ANALYSIS')}
            </h3>
            <p className='da-sub'>
                {localize(
                    'Pick the contract types and barrier digits you want analysed, then start the scan. ROOT reads live Deriv ticks and returns the strongest signal the evidence supports.'
                )}
            </p>
 
            <AnalysisMethodField state={state} />
            {matchesMode(state) ? (
                <>
                    <Mode3Selection state={state} />
                    {state.logic.matches_on && <MatchesStrategy />}
                    {state.logic.differs_on && <DiffersStrategy />}
                </>
            ) : over2Mode(state) ? (
                <Over2Strategy state={state} />
            ) : parityMode(state) ? (
                <>
                    <Mode2Selection state={state} />
                    <ParityTargets />
                </>
            ) : (
                <DigitTargets state={state} />
            )}
            {state.analysis_method === 'logic' && <LogicRuleFields state={state} />}
            <DashboardSettings state={state} />
 
            <button
                type='button'
                className='da-primary'
                data-testid='start-analysis'
                onClick={() => void scanAnalyser.startScan()}
                disabled={blocked}
            >
                {localize('START ANALYSIS')}
            </button>
 
            {!state.signed_in && (
                <div className='da-banner' data-testid='signin-required'>
                    {localize(
                        'Sign in to your Deriv account to run the AI analysis. Analysis is only available to signed-in traders.'
                    )}
                </div>
            )}
 
            {state.error && <div className='da-banner'>{state.error}</div>}
 
            <div className='da-statusline' data-testid='feed-status'>
                <span className='da-dot da-dot--live' aria-hidden='true' />
                {streamLine(state)}
            </div>
            <p className='da-note'>
                {localize('No outcome is guaranteed; every signal is an estimate from live ticks.')}
            </p>
        </div>
    );
};
 
const ScanningView = ({ state }: { state: ScanState }) => {
    const progress = state.progress;
    const stage = progress?.stage ?? 0;
    const within = progress?.markets_total ? progress.markets_done / progress.markets_total : 0;
    const percent = Math.max(4, Math.min(100, Math.round(((stage + within) / SCAN_STAGES.length) * 100)));
 
    return (
        <div className='da-flow' data-view='scanning'>
            <span className='da-eyebrow'>{localize('MARKET INTELLIGENCE')}</span>
            <h3 className='da-heading da-heading--inline'>
                {localize('Scanning markets...')}
                <span className='da-spinner' aria-hidden='true' />
            </h3>
            <p className='da-sub'>{progress?.message ?? localize('Loading real tick history…')}</p>
 
            <div className='da-progress' role='progressbar' aria-label={localize('Scan progress')} aria-valuenow={percent}>
                <span className='da-progress__fill' style={{ width: `${percent}%` }} />
            </div>
            <div className='da-meta'>
                <span>
                    {progress ? `${progress.markets_done} / ${progress.markets_total}` : '0 / 0'} {localize('markets')}
                </span>
                <span>
                    {localize('Stage')} {Math.min(stage + 1, SCAN_STAGES.length)} / {SCAN_STAGES.length}
                </span>
            </div>
 
            <ol className='da-stages'>
                {SCAN_STAGES.map((label, index) => (
                    <li
                        key={label}
                        className={clsx('da-stage', {
                            'is-done': index < stage,
                            'is-active': index === stage,
                        })}
                    >
                        <span className='da-stage__dot' aria-hidden='true'>
                            {index < stage ? '✓' : index + 1}
                        </span>
                        {localize(label)}
                    </li>
                ))}
            </ol>
        </div>
    );
};
 
/** Movement settings and their warnings; details only, never the action itself. */
const SettingsPanel = ({ state }: { state: ScanState }) => {
    const check = scanAnalyser.previewRisk();
    return (
        <section className='da-section' data-testid='execution-settings'>
            <span className='da-label'>{localize('EXECUTION SETTINGS')}</span>
            <p className='da-note'>
                {localize(
                    'These settings travel with the signal to the bot. The market, contract, barrier and direction are never changed on the way.'
                )}
            </p>
 
            <RiskFields state={state} compact />
            <RecoveryFields state={state} />
            <DurationField state={state} />
            <EntryDigitField state={state} />
            <AutomaticTradingField state={state} />
            <RescanFields state={state} />
            <SafetyFields state={state} />
 
            {check.warnings.length > 0 && (
                <ul className='da-list da-list--warning'>
                    {check.warnings.map(item => (
                        <li key={item}>{item}</li>
                    ))}
                </ul>
            )}
            {!check.ok && (
                <ul className='da-list da-list--blocking' data-testid='risk-blocking'>
                    {check.blocking.map(item => (
                        <li key={item}>{item}</li>
                    ))}
                </ul>
            )}
            {state.error && <div className='da-banner'>{state.error}</div>}
        </section>
    );
};
 
/** RUN BOT and navigation stay visible; everything else sits under the gear. */
const ExecutionActions = ({ state }: { state: ScanState }) => {
    const check = scanAnalyser.previewRisk();
    const starting = state.bot.status === 'starting';
    const best = state.result?.best ?? null;
    const entry_on = entryGateActive(state);
    const blocked = !check.ok || starting;
    return (
        <>
            <button
                type='button'
                className='da-primary'
                data-testid='run-bot'
                onClick={() => void scanAnalyser.runBot()}
                disabled={blocked || !best}
            >
                {starting ? localize('STARTING…') : localize('RUN BOT')}
            </button>
            {best && state.result?.decision?.action === 'NO_TRADE' && (
                <p className='da-note da-note--warning' data-testid='no-trade-warning'>
                    {localize(
                        'Engine verdict: NO TRADE — this is not a validated edge. Automatic execution stays off; a manual run is still your call.'
                    )}
                </p>
            )}
            {best && (
                <p className='da-note' data-testid='entry-gate-note'>
                    {entry_on ? (
                        <>
                            {localize('The bot waits until the last digit is')} <strong>{best.entry_digit}</strong>{' '}
                            {localize('before every trade.')}
                            {best.contract === 'DIGITDIFF' && best.entry_verified && best.entry_basis !== 'logic_rule' ? (
                                <>
                                    {' '}
                                    {localize('Verified: after this digit the differs target stayed away for')}{' '}
                                    {best.entry_horizon} {localize('ticks').toLowerCase()}.
                                </>
                            ) : best.logic ? (
                                <>
                                    {' '}
                                    {best.logic.mode === 'matches_gap'
                                        ? localize(
                                              'MODE 3 entry gate: the bot waits for the most appearing digit and revalidates the gap before every trade.'
                                          )
                                        : best.logic.mode === 'differs_pairs'
                                          ? localize(
                                                'MODE 3 Differs lane: the bot waits for the target digit and revalidates the lane before every trade.'
                                            )
                                          : localize(
                                                'Rule entry gate: the bot scans for this digit once, then trades the segment.'
                                            )}
                                </>
                            ) : null}
                        </>
                    ) : over2Mode(state) && best.logic?.over2_lane ? (
                        best.logic.over2_lane.id === 'M3'
                            ? localize(
                                  'MODE 4 · Over 2 mode three: after touches of two digits among 0, 1, 2, the bot buys on the first 5–9 digit, then buys the follow-up run on the next 0 or 1 (1 run disables it), revalidating the 1000-tick statistics before every purchase.'
                              )
                            : best.logic.over2_lane.id === 'M2'
                              ? localize(
                                    'MODE 4 · Over 2 mode two: the bot waits for 3+ upper ticks (0–4), a lower tick (5–9), then the first return to the upper category, and revalidates the 1000-tick statistics before every purchase.'
                                )
                              : localize(
                                    'MODE 4 · Over 2 mode one: the bot waits until the moving window touches two distinct digits among 0, 1, 2, and revalidates the 1000-tick statistics before every purchase.'
                                )
                    ) : (
                        localize('Entry digit off: the bot buys as soon as the signal is live, without waiting for a digit.')
                    )}
                    {parityMode(state) && ` ${localize('MODE 2 has no digit gate: it trades the Even/Odd group while the rule holds.')}`}
                </p>
            )}
            {!check.ok && (
                <p className='da-note da-note--warning' data-testid='run-blocked-note'>
                    {localize('Execution is blocked. Open the signal details to see why.')}
                </p>
            )}
            <div className='da-actions'>
                <button type='button' className='da-ghost' onClick={() => scanAnalyser.backToDashboard()}>
                    {localize('BACK')}
                </button>
                <button type='button' className='da-ghost' onClick={() => void scanAnalyser.rescan()}>
                    {localize('SCAN AGAIN')}
                </button>
            </div>
        </>
    );
};
 
 
const TierBadge = ({ tier }: { tier: ScanCandidate['tier'] }) => (
    <span className={clsx('da-tier', `da-tier--${tier}`)} data-testid='signal-tier'>
        {tier === 'validated' ? localize('VALIDATED') : tier === 'estimated' ? localize('ESTIMATED') : localize('UNPRICED')}
    </span>
);
 
const Metric = ({ label, value, hint }: { label: string; value: string | number; hint?: string }) => (
    <div className='da-metric'>
        <span>{label}</span>
        <strong>{value}</strong>
        {hint && <small>{hint}</small>}
    </div>
);
 
const pText = (value: number | null | undefined): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return value < 0.0001 ? '<0.0001' : value.toFixed(3);
};
 
/**
 * Every digit, scored. The leading digit is the model's estimate for the next
 * tick, not the most frequent digit of the sample, so the table shows both.
 */
const DigitBoard = ({ state }: { state: ScanState }) => {
    const result = state.result;
    const rows = result?.digit_board ?? [];
    if (!rows.length) return null;
    const leader = rows.reduce((best, row) => (row.probability > best.probability ? row : best), rows[0]);
    return (
        <div className='da-block da-digit-board' data-testid='digit-board'>
            <span className='da-label'>
                {localize('ALL-DIGIT OUTLOOK')} · {result?.focus_market?.name ?? result?.focus_symbol ?? '—'}
            </span>
            <p className='da-note'>
                {localize(
                    'Each digit shows its share of the previous 1000 ticks. The leader is the model estimate, not the digit that simply appeared most often.'
                )}
            </p>
            <div className='da-digit-grid'>
                {rows.map(row => (
                    <div
                        key={row.digit}
                        className={clsx('da-digit', {
                            'is-leader': row.digit === leader.digit,
                            'is-significant': row.significant,
                        })}
                    >
                        <span className='da-digit__value'>{row.digit}</span>
                        <span className='da-digit__prob'>{pct(row.share)}</span>
                        <span className='da-digit__share'>
                            {row.sample_size} {localize('ticks')} · {localize('model')} {pct(row.probability)}
                        </span>
                        <span className='da-digit__gap'>
                            {row.gap === null ? localize('not seen') : `${row.gap} ${localize('ago')}`}
                        </span>
                    </div>
                ))}
            </div>
            <p className='da-note'>
                {localize('Model leader')}: {leader.digit} · {pct(leader.probability)} · p {pText(leader.p_value)} ·{' '}
                {leader.significant ? localize('sample bias holds') : localize('no proven sample bias')}
            </p>
        </div>
    );
};
 
const FamilyStrip = ({ state }: { state: ScanState }) => {
    const families = state.result?.families ?? [];
    if (!families.length) return null;
    const targets = state.result?.targets ?? {};
    const pinned = Object.keys(targets).length > 0;
    const ordered = FAMILY_ORDER.map(contract => families.find(item => item.contract === contract)).filter(
        (item): item is (typeof families)[number] => Boolean(item)
    );
    return (
        <div className='da-block' data-testid='family-summary'>
            <span className='da-label'>{localize('FAMILY COMPARISON')}</span>
            <ul className='da-families'>
                {ordered.map(({ contract, best }) => (
                    <li key={contract} className={clsx('da-family', { 'is-best': best?.tier === 'validated' })}>
                        <span className='da-family__name'>{familyLabel(contract)}</span>
                        {best ? (
                            <span className='da-family__detail'>
                                {best.label} · {pct(best.probability)}
                            </span>
                        ) : (
                            <span className='da-family__detail'>
                                {pinned && targets[contract] === undefined
                                    ? localize('Not selected for this analysis')
                                    : localize('Not priced in this scan')}
                            </span>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
};
 
const ReversionCard = ({ state }: { state: ScanState }) => {
    const reversion = state.result?.reversion;
    if (!reversion) return null;
    const direction =
        reversion.direction === 'down' ? localize('Down') : reversion.direction === 'up' ? localize('Up') : localize('Flat');
    const digits = (rows: { digit: number }[]): string => (rows.length ? rows.map(row => row.digit).join(', ') : '—');
    return (
        <div className='da-block' data-testid='mean-reversion'>
            <span className='da-label'>{localize('MEAN REVERSION')}</span>
            <div className='da-kv'>
                <div>
                    <span>{localize('Short-run mean')}</span>
                    <strong>{reversion.mean_digit.toFixed(2)}</strong>
                </div>
                <div>
                    <span>{localize('Expected move')}</span>
                    <strong>{direction}</strong>
                </div>
                <div>
                    <span>{localize('Hot digits')}</span>
                    <strong>{digits(reversion.hot)}</strong>
                </div>
                <div>
                    <span>{localize('Cold digits')}</span>
                    <strong>{digits(reversion.cold)}</strong>
                </div>
            </div>
            <p className='da-note'>{reversion.note}</p>
        </div>
    );
};
 
const ReplayCard = ({ state }: { state: ScanState }) => {
    const replay = state.result?.replay ?? null;
    return (
        <div className='da-block' data-testid='replay'>
            <span className='da-label'>{localize('WALK-FORWARD REPLAY')}</span>
            {replay ? (
                <div className='da-kv'>
                    <div>
                        <span>{localize('Trades')}</span>
                        <strong>{replay.evaluated}</strong>
                    </div>
                    <div>
                        <span>{localize('Hit rate')}</span>
                        <strong>{pct(replay.hit_rate)}</strong>
                    </div>
                    <div>
                        <span>{localize('EV per trade')}</span>
                        <strong>{signed(replay.ev_per_trade)}</strong>
                    </div>
                    <div>
                        <span>{localize('Net')}</span>
                        <strong>{signed(replay.net)}</strong>
                    </div>
                </div>
            ) : (
                <p className='da-note'>
                    {localize(
                        'Replay refits the model on earlier ticks, then trades the remaining ticks with no look-ahead.'
                    )}
                </p>
            )}
            {replay && <p className='da-note'>{replay.note}</p>}
            <button
                type='button'
                className='da-ghost da-ghost--wide'
                data-testid='run-replay'
                onClick={() => void scanAnalyser.replay()}
                disabled={state.replay_running}
            >
                {state.replay_running ? localize('REPLAYING…') : localize('RUN REPLAY')}
            </button>
        </div>
    );
};
 
const STATUS_LABELS: Record<ScanStatus, string> = {
    NO_LIVE_DATA: 'MARKET DATA UNAVAILABLE',
    INSUFFICIENT_DATA: 'INSUFFICIENT DATA',
    QUOTE_UNAVAILABLE: 'BROKER QUOTE UNAVAILABLE',
    NO_VALID_SIGNAL: 'NO VALID SIGNAL',
    ANALYSIS_COMPLETE: 'ANALYSIS COMPLETE',
};
 
const statusLabel = (status: ScanStatus): string => localize(STATUS_LABELS[status]);
 
/** The verdict the user sees: data problems first, then the engine's decision. */
const resultStatusLabel = (state: ScanState): string => {
    const result = state.result;
    if (!result) return localize('NO VALID SIGNAL');
    if (result.status === 'NO_LIVE_DATA') return localize('MARKET DATA UNAVAILABLE');
    if (result.status === 'INSUFFICIENT_DATA') return localize('INSUFFICIENT DATA');
    if (result.decision?.action === 'TRADE') return localize('TRADE SIGNAL · VALIDATED');
    if (result.decision) return localize('NO TRADE');
    if (result.signal_status === 'VALID') return localize('VALID SIGNAL');
    if (result.signal_status === 'WEAK') return localize('WEAK SIGNAL');
    return localize('NO VALID SIGNAL');
};
 
const clockLabel = (at: number | null | undefined): string =>
    at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
 
const lastTickLabel = (at: number | null | undefined): string => {
    if (!at) return '—';
    const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
    return seconds < 1 ? localize('now') : `${seconds}s ${localize('ago')}`;
};
 
const DiagnosticsPanel = ({ state }: { state: ScanState }) => {
    const d = state.diagnostics;
    const subscriptions = d?.subscriptions ?? [];
    const last_delivery = subscriptions.reduce<number | null>(
        (latest, item) =>
            item.last_arrival_at !== null && (latest === null || item.last_arrival_at > latest)
                ? item.last_arrival_at
                : latest,
        null
    );
    const rows: [string, string][] = [
        [localize('Scan scope'), d?.scope === 'single' ? localize('Selected market only') : localize('All markets')],
        [localize('Markets in scan'), d?.scan_symbols?.length ? `${d.scan_symbols.length}` : '0'],
        [localize('Deriv symbol'), d?.symbol ?? '—'],
        [localize('Contract'), d?.contract ?? '—'],
        [localize('WebSocket'), d?.ws_status ?? 'unknown'],
        [localize('Feed connection'), d?.connection_error ?? '—'],
        [
            localize('Account authorized'),
            d?.authorized === null || d?.authorized === undefined ? '—' : d.authorized ? localize('yes') : localize('no'),
        ],
        [localize('Ticks buffered'), `${subscriptions.reduce((sum, item) => sum + item.ticks, 0)}`],
        [localize('Last tick'), clockLabel(d?.last_tick_at)],
        [localize('Last delivery'), clockLabel(last_delivery)],
        [localize('Analysis'), d?.analysis_status ? statusLabel(d.analysis_status) : '—'],
        [localize('Proposal status'), d?.quote_status ?? 'idle'],
        [localize('Proposals requested'), `${d?.quote_requests ?? 0} · ${d?.quote_failures ?? 0} ${localize('failed')}`],
        [localize('Last quote'), clockLabel(d?.last_quote_at)],
        [
            localize('Broker error'),
            d?.broker_error
                ? `${d.broker_error.code ?? '—'} · ${d.broker_error.message}`
                : localize('none reported'),
        ],
    ];
 
    return (
        <details className='da-diagnostics' data-testid='diagnostics'>
            <summary>
                {localize('DIAGNOSTICS')}
                <span className='da-evidence__hint'>{localize('connection · ticks · broker')}</span>
            </summary>
            <div className='da-kv'>
                {rows.map(([label, value]) => (
                    <div key={label}>
                        <span>{label}</span>
                        <strong>{value}</strong>
                    </div>
                ))}
            </div>
            {subscriptions.length > 0 && (
                <ul className='da-list da-list--diagnostics'>
                    {subscriptions.map(item => (
                        <li key={item.symbol}>
                            <strong>
                                {item.symbol} · {item.name}
                            </strong>
                            <span>
                                {item.subscription_id
                                    ? `${localize('subscription')} ${item.subscription_id}`
                                    : localize('no subscription id')}
                                {' · '}
                                {item.live ? localize('streaming') : localize('waiting')}
                                {' · '}
                                {item.ticks} {localize('ticks')}
                                {' · '}
                                {localize('last tick')} {clockLabel(item.last_tick_at)}
                            </span>
                            {item.error && <span className='da-list__error'>{item.error}</span>}
                        </li>
                    ))}
                </ul>
            )}
        </details>
    );
};
 
const ScanStatusView = ({ state }: { state: ScanState }) => {
    const result = state.result;
    const data = result?.data;
    const status: ScanStatus = result?.status ?? 'NO_VALID_SIGNAL';
    const largest = data?.markets.reduce((max, market) => Math.max(max, market.observations), 0) ?? 0;
    const message =
        status === 'NO_VALID_SIGNAL'
            ? (result?.no_signal ?? data?.reason ?? localize('No contract met the quality criteria.'))
            : (data?.reason ?? localize('No usable tick data was returned.'));
    const broker = state.diagnostics?.broker_error ?? null;
 
    const rows: [string, string][] =
        status === 'NO_LIVE_DATA'
            ? [
                  [localize('Markets delivering'), `${data?.markets_delivering ?? 0}/${data?.markets_total ?? 0}`],
                  [localize('Ticks in sample'), `${data?.ticks_received ?? 0}`],
                  [localize('Newest tick'), lastTickLabel(data?.last_tick_at)],
                  [localize('Last delivery'), lastTickLabel(data?.last_arrival_at)],
              ]
            : status === 'INSUFFICIENT_DATA'
              ? [
                    [localize('Largest sample'), `${largest}`],
                    [localize('Required'), `${data?.required ?? 0}`],
                    [localize('Markets delivering'), `${data?.markets_delivering ?? 0}/${data?.markets_total ?? 0}`],
                ]
              : [
                    [localize('Markets analysed'), `${result?.markets_scanned ?? 0}/${result?.markets_total ?? 0}`],
                    [localize('Live quotes'), `${result?.quotes ?? 0}`],
                    [localize('Observations'), `${data?.observations ?? 0}`],
                ];
 
    return (
        <div className='da-flow' data-view='results'>
            <div
                className={clsx('da-empty', {
                    'da-empty--no-live': status === 'NO_LIVE_DATA',
                    'da-empty--insufficient': status === 'INSUFFICIENT_DATA',
                })}
                data-testid='scan-status'
                data-status={status}
            >
                <span className='da-eyebrow' data-testid='result-status'>
                    {resultStatusLabel(state)}
                </span>
                <h3 className='da-heading'>
                    {status === 'NO_LIVE_DATA'
                        ? localize('Deriv is not delivering ticks.')
                        : status === 'INSUFFICIENT_DATA'
                          ? localize('Collecting ticks for the sample.')
                          : localize('No contract met the quality criteria.')}
                </h3>
                <p className='da-sub'>{message}</p>
                {result?.decision && (
                    <DecisionCard decision={result.decision} statsRule={isDigitStatsRule(result.best?.logic?.mode)} />
                )}
                <div className='da-kv'>
                    {rows.map(([label, value]) => (
                        <div key={label}>
                            <span>{label}</span>
                            <strong>{value}</strong>
                        </div>
                    ))}
                </div>
                {result?.quote_error && (
                    <div className='da-banner' data-testid='quote-error'>
                        {localize('Broker')}: {result.quote_error}
                        {broker?.code ? ` · ${broker.code}` : ''}
                    </div>
                )}
                <DiagnosticsPanel state={state} />
                <button type='button' className='da-primary' onClick={() => void scanAnalyser.rescan()}>
                    {localize('SCAN AGAIN')}
                </button>
                <button type='button' className='da-ghost da-ghost--wide' onClick={() => scanAnalyser.backToDashboard()}>
                    {localize('BACK')}
                </button>
            </div>
        </div>
    );
};
 
const MODE_LABELS: Record<LogicCandidateEvidence['mode'], string> = {
    over_under: 'Over/Under rule',
    multilayer: 'Multilayer research',
    appearance: 'Appear/disappear tracking',
    all_digits: 'All-digits analysis',
    top_two: 'Top-two gap rule',
    matches_gap: 'Matches gap rule',
    differs_pairs: 'Differs pair rule',
    parity: 'Even/Odd engine',
    over2: 'Over 2 strategy',
};
 
/** The rule clauses, entry pattern, exit rule and every layer behind a logic signal. */
const LogicEvidence = ({ evidence }: { evidence: LogicCandidateEvidence }) => {
    const entry = evidence.entry;
    const pattern =
        entry.previous_digit === null || entry.last_digit === null
            ? '—'
            : `${entry.previous_digit} → ${entry.last_digit}`;
    return (
        <section className='da-section da-logic' data-testid='logic-evidence'>
            <div className='da-meta'>
                <span className='da-label'>{localize('RULE ENGINE')}</span>
                <span>
                    {localize(MODE_LABELS[evidence.mode])} · {evidence.window} {localize('ticks')} ·{' '}
                    {evidence.mode === 'matches_gap'
                        ? '0.10%–0.30%'
                        : evidence.mode === 'differs_pairs'
                          ? evidence.differs_lane
                              ? `${localize('pair')} ${evidence.differs_lane.pair[0]}/${evidence.differs_lane.pair[1]}`
                              : localize('lower of pair')
                          : evidence.mode === 'over2'
                            ? `${evidence.over2_lane?.label ?? localize('Over 2')} · ${localize('cold <')} ${pct(OVER2_COLD_FLOOR)}`
                            : pct(evidence.threshold)}
                </span>
            </div>
            <span className='da-label' data-testid='logic-verdict'>
                {evidence.validated
                    ? localize('RULE HOLDS · VALIDATED')
                    : localize('PARTIAL RULE MATCH · ESTIMATED')}
            </span>
            <ul className='da-list da-list--reason' data-testid='logic-checks'>
                {evidence.checks.map(check => (
                    <li key={check}>{check}</li>
                ))}
            </ul>
            <div className='da-metrics'>
                {evidence.mode === 'over_under' ? (
                    <>
                        <Metric
                            label={localize('ENTRY PATTERN')}
                            value={pattern}
                            hint={`${localize('wait for digit')} ${entry.gate_digit} · ${localize('floor')} ${pct(
                                entry.floor
                            )} · ${localize('touch')} ${entry.touch.join(', ')}`}
                        />
                        <Metric
                            label={localize('ENTRY STATE')}
                            value={entry.armed ? localize('ARMED') : localize('waiting')}
                            hint={
                                entry.armed
                                    ? localize('the last two ticks match the rule')
                                    : localize('the bot buys only when the pattern fires')
                            }
                        />
                    </>
                ) : evidence.mode === 'parity' ? (
                    <>
                        <Metric
                            label={localize('GROUP CONTRACT')}
                            value={localize('Even/Odd')}
                            hint={localize('no barrier digit · the group share is the signal')}
                        />
                        <Metric
                            label={localize('STRATEGY')}
                            value={evidence.parity?.label ?? '—'}
                            hint={localize('each MODE 2 strategy is evaluated independently every tick')}
                        />
                        <Metric
                            label={localize('PREDICTED NEXT')}
                            value={evidence.parity?.prediction.next_parity ?? '—'}
                            hint={evidence.parity?.prediction.note}
                        />
                        <Metric
                            label={localize('SIGNAL CONFIDENCE')}
                            value={pct(evidence.parity?.confidence ?? 0)}
                            hint={`${localize('even')} ${pct(evidence.parity?.even_share ?? 0.5)} · ${localize('odd')} ${pct(
                                evidence.parity?.odd_share ?? 0.5
                            )}`}
                        />
                    </>
                ) : evidence.mode === 'differs_pairs' ? (
                    <>
                        <Metric
                            label={localize('DIFFERS LANE')}
                            value={
                                evidence.differs_lane
                                    ? `${evidence.differs_lane.id} · ${evidence.differs_lane.pair[0]}/${evidence.differs_lane.pair[1]}`
                                    : '—'
                            }
                            hint={
                                evidence.differs_lane
                                    ? `${localize('active while the most appearing digit is')} ${evidence.differs_lane.active_when.join(', ')}`
                                    : localize('pair strategy')
                            }
                        />
                        <Metric
                            label={localize('DIFFERS TARGET')}
                            value={evidence.differs_lane?.target ?? '—'}
                            hint={localize(
                                'lower appearance percentage of the pair · the bot waits for this last digit and revalidates the lane before each purchase'
                            )}
                        />
                    </>
                ) : evidence.mode === 'over2' ? (
                    <>
                        <Metric
                            label={localize('OVER 2 MODE')}
                            value={evidence.over2_lane ? `${evidence.over2_lane.id} · ${evidence.over2_lane.label}` : '—'}
                            hint={localize(
                                'most and second most digits must beat 2 · at least two of 0, 1, 2 below 10% · mode two also needs an even most digit · mode three needs both top digits in 4–9'
                            )}
                        />
                        <Metric
                            label={localize('STATUS')}
                            value={evidence.over2_lane?.active ? localize('STATISTICS ACTIVE') : localize('WAITING FOR STATISTICS')}
                            hint={
                                evidence.over2_lane
                                    ? `${localize('most')} ${evidence.over2_lane.most} (${pct(evidence.over2_lane.most_share)}) · ${localize(
                                          'second'
                                      )} ${evidence.over2_lane.second} (${pct(evidence.over2_lane.second_share)}) · 0/1/2 ${evidence.over2_lane.low_shares
                                          .map(pct)
                                          .join(' / ')}`
                                    : undefined
                            }
                        />
                        <Metric
                            label={localize('ENTRY TRIGGER')}
                            value={evidence.over2_lane?.entry_ready ? localize('SIGNAL READY') : localize('waiting')}
                            hint={
                                evidence.over2_lane
                                    ? evidence.over2_lane.id === 'M3'
                                        ? `${localize('cold touches')}: ${evidence.over2_lane.three_sequence.cold_touches}${
                                              evidence.over2_lane.three_sequence.touched.length
                                                  ? ` (${evidence.over2_lane.three_sequence.touched.join(', ')})`
                                                  : ''
                                          } (need 2 → 5–9) · ${evidence.over2_lane.three_sequence.phase}`
                                        : evidence.over2_lane.id === 'M2'
                                          ? `${localize('sequence')}: ${evidence.over2_lane.sequence.upper_run} ${localize(
                                                'upper'
                                            )} → ${evidence.over2_lane.sequence.lower_run} ${localize('lower')} → ${
                                                evidence.over2_lane.sequence.return_from
                                            } ${localize('prior upper')} · ${evidence.over2_lane.sequence.phase}`
                                          : `${localize('cold touches in last')} ${OVER2_TOUCH_WINDOW}: ${
                                                evidence.over2_lane.touched_cold.join(', ') || 'none'
                                            } (${evidence.over2_lane.touched_cold.length}/2)`
                                    : undefined
                            }
                        />
                    </>
                ) : evidence.mode === 'matches_gap' ? (
                    <>
                        <Metric
                            label={localize('ENTRY GATE')}
                            value={entry.gate_digit}
                            hint={localize(
                                'most appearing digit · the bot waits for it and revalidates the gap immediately before each purchase'
                            )}
                        />
                        <Metric
                            label={localize('MATCHES TARGET')}
                            value={evidence.most_digits[1] ?? '—'}
                            hint={localize('second most appearing digit · 0.10%–0.30% behind the entry digit')}
                        />
                    </>
                ) : (
                    <>
                        <Metric
                            label={localize('ENTRY GATE')}
                            value={entry.gate_digit}
                            hint={localize('digit the bot scans for once per segment')}
                        />
                        <Metric
                            label={localize('ENTRY STATE')}
                            value={localize('RULE HOLDS')}
                            hint={localize('re-checked on every tick until it no longer holds')}
                        />
                    </>
                )}
                <Metric label={localize('COLDEST DIGIT')} value={evidence.least_digit} hint={localize('least appearing')} />
                <Metric
                    label={localize('TOP DIGITS')}
                    value={evidence.most_digits.join(' · ')}
                    hint={localize('most appearing')}
                />
                {typeof evidence.closeness === 'number' && (
                    <Metric
                        label={localize('RULE CLOSENESS')}
                        value={pct(evidence.closeness)}
                        hint={localize('how near this market is to every clause of the rule')}
                    />
                )}
            </div>
            {evidence.notes.length > 0 && (
                <ul className='da-list da-note' data-testid='logic-notes'>
                    {evidence.notes.map((note, index) => (
                        <li key={`${index}:${note}`}>{note}</li>
                    ))}
                </ul>
            )}
            {evidence.layers && evidence.layers.length > 0 && (
                <div data-testid='logic-layers'>
                    <span className='da-label'>{localize('MULTILAYER RESEARCH')}</span>
                    <div className='da-logic__table'>
                        <table>
                            <thead>
                                <tr>
                                    <th>{localize('Window')}</th>
                                    <th>{localize('Digit')}</th>
                                    <th>{localize('Share')}</th>
                                    <th>{localize('Trend (pp)')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {evidence.layers.map(layer => (
                                    <tr key={layer.window}>
                                        <td>{layer.window}</td>
                                        <td>{layer.digit}</td>
                                        <td>{pct(layer.share)}</td>
                                        <td>{signed(layer.trend * 100)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {evidence.decision && (
                        <p className='da-note' data-testid='logic-decision'>
                            {localize('Decision maker')}: {localize('digit')} <strong>{evidence.decision.digit}</strong> ·{' '}
                            {evidence.decision.votes}/{evidence.layers.length} {localize('layers agree')} ·{' '}
                            {localize('margin')} {pct(evidence.decision.margin)} · {localize('agreement')}{' '}
                            {pct(evidence.decision.agreement)}
                        </p>
                    )}
                </div>
            )}
            <div data-testid='logic-appearance'>
                <span className='da-label'>{localize('APPEAR / DISAPPEAR')}</span>
                <div className='da-logic__table'>
                    <table>
                        <thead>
                            <tr>
                                <th>{localize('Digit')}</th>
                                <th>{localize('Share')}</th>
                                <th>{localize('Last 200')}</th>
                                <th>{localize('Trend (pp)')}</th>
                                <th>{localize('Gap')}</th>
                                <th>{localize('Mean gap')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {evidence.appearance.map(row => (
                                <tr key={row.digit} data-testid={`logic-appearance-${row.digit}`}>
                                    <td>{row.digit}</td>
                                    <td>{pct(row.share)}</td>
                                    <td>{pct(row.recent_share)}</td>
                                    <td>{signed(row.trend * 100)}</td>
                                    <td>{row.gap}</td>
                                    <td>{row.mean_gap.toFixed(1)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
            <p className='da-note' data-testid='logic-exit-rule'>
                <strong>{localize('Exit rule')}</strong> · {evidence.exit_rule}
            </p>
        </section>
    );
};
 
/**
 * Live state of both MODE 3 Differs lanes on the signal's market, re-derived
 * from that market's own rolling ticks on every refresh.
 */
const DiffersLanesPanel = ({ state }: { state: ScanState }) => {
    const result = state.result;
    const best = result?.best ?? null;
    if (!best) return null;
    const digits = result?.samples[best.symbol]?.digits ?? [];
    const lanes = differsLaneStates(digits);
    const bot = state.bot;
    const signal = bot.signal ?? null;
    const running = bot.status === 'running' || bot.status === 'starting';
    const window = Math.min(digits.length, 1000);
    return (
        <section className='da-section' data-testid='differs-status'>
            <div className='da-meta'>
                <span className='da-label'>{localize('DIFFERS LANES')}</span>
                <span>
                    {best.market_name} · {best.symbol} · {window} {localize('ticks')} · {localize('session')} {bot.wins}W/
                    {bot.losses}L · {signed(bot.net)}
                </span>
            </div>
            <ul className='da-list'>
                {lanes.map(lane => {
                    const status = lane.tie ? localize('TIE · SKIP') : lane.active ? localize('ACTIVE') : localize('INACTIVE');
                    const executing =
                        running && signal !== null && signal.contract === 'DIGITDIFF' && signal.target === lane.target;
                    const execution = executing
                        ? `${localize('EXECUTING')} ${signal?.label ?? ''}`
                        : lane.active && !lane.tie
                          ? lane.entry_ready
                              ? localize('ENTRY READY')
                              : localize('WAITING FOR ENTRY DIGIT')
                          : localize('IDLE');
                    return (
                        <li key={lane.id} data-testid={`differs-status-${lane.id.toLowerCase()}`}>
                            <strong>
                                {lane.id} · {localize('pair')} {lane.pair[0]}/{lane.pair[1]} · {status}
                            </strong>
                            <span>
                                {localize('most appearing')} {lane.most} ({pct(lane.most_share)}) · {lane.pair[0]}{' '}
                                {pct(lane.pair_shares[0])} · {lane.pair[1]} {pct(lane.pair_shares[1])} ·{' '}
                                {localize('target')} {lane.target ?? '—'}
                            </span>
                            <span>
                                {localize('last digit')} {lane.last_digit ?? '—'} · {localize('entry')} {execution} ·{' '}
                                {DIFFERS_DURATION} {localize('ticks')} · {DIFFERS_RUNS} {localize('runs')}
                            </span>
                        </li>
                    );
                })}
            </ul>
            <p className='da-note'>
                {localize(
                    'Each lane recalculates on every tick from this market’s own 1000-tick buffer; the bot revalidates the active lane immediately before each purchase and never overlaps trades.'
                )}
            </p>
        </section>
    );
};

/**
 * Live state of the selected MODE 4 Over 2 strategies on the signal's market,
 * re-derived from that market's own rolling ticks on every refresh.
 */
const Over2StatusPanel = ({ state }: { state: ScanState }) => {
    const result = state.result;
    const best = result?.best ?? null;
    if (!best) return null;
    const digits = result?.samples[best.symbol]?.digits ?? [];
    const lanes = over2LaneStates(digits).filter(lane =>
        lane.id === 'M1'
            ? state.logic.over2_mode_one
            : lane.id === 'M2'
              ? state.logic.over2_mode_two
              : state.logic.over2_mode_three
    );
    const bot = state.bot;
    const signal = bot.signal ?? null;
    const running = bot.status === 'running' || bot.status === 'starting';
    const window = Math.min(digits.length, 1000);
    return (
        <section className='da-section' data-testid='over2-status'>
            <div className='da-meta'>
                <span className='da-label'>{localize('OVER 2 STRATEGIES')}</span>
                <span>
                    {best.market_name} · {best.symbol} · {window} {localize('ticks')} · {localize('session')} {bot.wins}W/
                    {bot.losses}L · {signed(bot.net)}
                </span>
            </div>
            <ul className='da-list'>
                {lanes.map(lane => {
                    const status = lane.active ? localize('STATISTICS ACTIVE') : localize('WAITING FOR STATISTICS');
                    const executing =
                        running && signal !== null && signal.contract === 'DIGITOVER' && signal.over2_mode === lane.id;
                    const trigger = lane.entry_ready ? localize('ENTRY SIGNAL READY') : localize('WAITING FOR TRIGGER');
                    return (
                        <li key={lane.id} data-testid={`over2-status-${lane.id.toLowerCase()}`}>
                            <strong>
                                {lane.id} · {lane.label} · {status}
                            </strong>
                            <span>
                                {localize('most')} {lane.most} ({pct(lane.most_share)}) · {localize('second')} {lane.second} (
                                {pct(lane.second_share)}) · 0/1/2 {lane.low_shares.map(pct).join(' / ')}
                            </span>
                            <span>
                                {localize('cold digits')}: {lane.cold_digits.join(', ') || 'none'} ({lane.cold_digits.length}/3)
                                {' · '}
                                {lane.id === 'M3'
                                    ? `${localize('cold touches')} ${lane.three_sequence.cold_touches}${
                                          lane.three_sequence.touched.length
                                              ? ` (${lane.three_sequence.touched.join(', ')})`
                                              : ''
                                      } (need 2 → 5–9) · ${lane.three_sequence.phase}`
                                    : lane.id === 'M2'
                                      ? `${localize('sequence')} ${lane.sequence.upper_run} ${localize('upper')} → ${lane.sequence.lower_run} ${localize(
                                            'lower'
                                        )} → ${lane.sequence.return_from} ${localize('prior upper')} (${lane.sequence.phase})`
                                      : `${localize('touches in last')} ${OVER2_TOUCH_WINDOW} ${localize('ticks')}: ${
                                            lane.touched_cold.join(', ') || 'none'
                                        } (${lane.touched_cold.length}/2)`}
                            </span>
                            <span>
                                {localize('last digit')} {lane.last_digit ?? '—'} · {localize('entry')}{' '}
                                {executing
                                    ? `${localize('EXECUTING')} ${signal?.label ?? ''}`
                                    : lane.active
                                      ? trigger
                                      : localize('IDLE')}{' '}
                                · {OVER2_DURATION} {localize('tick')} ·{' '}
                                {lane.id === 'M3'
                                    ? state.logic.over2_three_runs
                                    : OVER2_RUNS[lane.id]}{' '}
                                {lane.id === 'M2' ? localize('runs') : lane.id === 'M3' ? (state.logic.over2_three_runs === 1 ? localize('run') : localize('runs')) : localize('run')}
                            </span>
                        </li>
                    );
                })}
            </ul>
            <p className='da-note'>
                {localize(
                    'Each strategy recalculates on every tick from this market’s own 1000-tick buffer; the bot revalidates the statistics immediately before each purchase and never overlaps trades.'
                )}
            </p>
        </section>
    );
};

const ResultsView = ({ state }: { state: ScanState }) => {
    const [details_open, set_details_open] = useState(false);
    const result = state.result;
    if (!result) return <DashboardView state={state} />;
    const best = result.best;
    if (!best) return <ScanStatusView state={state} />;
 
    const expires_at = result.signal_expires_at ?? result.ts + SIGNAL_TTL_MS;
    const valid = expires_at > Date.now();
    const validity = valid
        ? `${localize('Valid until')} ${clockLabel(expires_at)}`
        : `${localize('Expired')} · ${localize('run a fresh analysis')}`;
    const duration = effectiveDuration(state.risk, best);
    const entry_on = entryGateActive(state);
 
    return (
        <div className='da-flow' data-view='results'>
            <span className='da-eyebrow' data-testid='result-status'>
                {resultStatusLabel(state)}
            </span>
            <h3 className='da-heading'>{localize('AI SIGNAL')}</h3>

            <DecisionCard decision={result.decision} statsRule={isDigitStatsRule(best.logic?.mode)} />
 
            <article className='da-signal' data-testid='ai-signal'>
                <div className='da-signal__top'>
                    <span className='da-signal__tag'>{localize('AI SIGNAL · LIVE DATA')}</span>
                    <TierBadge tier={best.tier} />
                </div>
                <div className='da-signal__row'>
                    <div>
                        <strong className='da-signal__name' data-testid='signal-prediction'>
                            {best.label.toUpperCase()}
                        </strong>
                        <span className='da-signal__market' data-testid='signal-market'>
                            {best.market_name} · {best.symbol}
                        </span>
                    </div>
                    <div className='da-signal__prob'>
                        <strong data-testid='signal-probability'>{pct(best.probability)}</strong>
                        <small>{localize('win probability')}</small>
                    </div>
                </div>
                <p className='da-signal__direction' data-testid='signal-direction'>
                    {signalDirection(best.contract, best.target)}
                </p>
                <div className='da-signal__entry' data-testid='signal-entry-digit'>
                    <span className='da-label'>{localize('ENTRY DIGIT')}</span>
                    {entry_on ? (
                        <>
                            <strong>{best.entry_digit}</strong>
                            <small>
                                {best.logic
                                    ? localize('digit the bot waits for · rule entry gate scanned once per segment')
                                    : best.contract === 'DIGITDIFF'
                                      ? best.entry_verified
                                          ? `${localize('digit the bot waits for · differs target verified away for')} ${
                                                best.entry_horizon
                                            } ${localize('ticks')}`
                                          : localize(
                                                'digit the bot waits for · no verified safe entry, most frequent winning digit'
                                            )
                                      : localize('digit the bot waits for · most likely in the winning set')}
                            </small>
                        </>
                    ) : (
                        <>
                            <strong>{localize('OFF')}</strong>
                            <small>{localize('the bot does not wait for any digit before buying')}</small>
                        </>
                    )}
                </div>
                <div className='da-signal__entry' data-testid='signal-duration'>
                    <span className='da-label'>{localize('TICK DURATION')}</span>
                    <strong>{duration}</strong>
                    <small>
                        {state.risk.duration_mode === 'auto'
                            ? `${localize('AI-suggested from')} ${
                                  best.logic
                                      ? localize('rule stability')
                                      : best.duration_basis === 'diff_transition'
                                        ? localize('the verified differs entry window')
                                        : localize('ensemble stability')
                              }`
                            : localize('the manual duration you set')}
                    </small>
                </div>
                <p className='da-signal__validity' data-testid='signal-validity'>
                    <strong>{valid ? localize('VALID SIGNAL WINDOW') : localize('SIGNAL EXPIRED')}</strong> · {validity}
                </p>
            </article>
 
            <ExecutionActions state={state} />
 
            {best.logic && <LogicEvidence evidence={best.logic} />}

            {parityMode(state) && best.logic?.parity && (
                <ParityDashboard evidence={best.logic.parity} contract={best.contract} state={state} />
            )}

            {matchesMode(state) && state.logic.differs_on && <DiffersLanesPanel state={state} />}

            {over2Mode(state) && <Over2StatusPanel state={state} />}
 
            <button
                type='button'
                className='da-settings-bar'
                onClick={() => set_details_open(value => !value)}
                aria-expanded={details_open}
                aria-controls='da-signal-details'
                data-testid='signal-details-toggle'
            >
                <span className='da-settings-bar__icon' aria-hidden='true'>
                    <LabelPairedGearSmRegularIcon />
                </span>
                <span className='da-settings-bar__label'>{localize('SIGNAL DETAILS')}</span>
                <span className='da-settings-bar__summary'>
                    {localize('evidence · quote · diagnostics · settings')}
                </span>
                <span className='da-settings-bar__chevron' aria-hidden='true'>
                    {details_open ? '▴' : '▾'}
                </span>
            </button>
 
            {details_open && (
                <div className='da-details' id='da-signal-details' data-testid='signal-details'>
                    <div className='da-meta' data-testid='data-status-line'>
                        <span>
                            {result.data?.markets_eligible ?? 0}{' '}
                            {result.data?.markets_eligible === 1
                                ? localize('market analysed')
                                : localize('markets analysed')}{' '}
                            · {result.data?.observations ?? 0} {localize('ticks')}
                        </span>
                        <span>
                            {localize('newest tick')} {lastTickLabel(result.data?.last_tick_at)}
                        </span>
                    </div>
                    <div className='da-statusline' data-testid='live-status'>
                        <span
                            className={clsx('da-dot', { 'da-dot--live': result.streams.live > 0 })}
                            aria-hidden='true'
                        />
                        {result.streams.live}/{result.streams.markets} {localize('markets streaming · updated')}{' '}
                        {lastTickLabel(result.live_updated_at)}
                    </div>
 
                    <div className='da-metrics'>
                        <Metric label={localize('MARKET')} value={best.market_name} hint={best.symbol} />
                        <Metric
                            label={localize('CONTRACT')}
                            value={familyLabel(best.contract as ScanFamily)}
                            hint={best.contract}
                        />
                        <Metric
                            label={localize('PREDICTION')}
                            value={best.label}
                            hint={
                                best.target === null
                                    ? localize('group contract · no barrier digit')
                                    : `${localize('barrier')} ${best.target}`
                            }
                        />
                        <Metric
                            label={localize('ENTRY DIGIT')}
                            value={entry_on ? best.entry_digit : localize('Off')}
                            hint={
                                entry_on
                                    ? best.contract === 'DIGITDIFF'
                                        ? best.entry_verified
                                            ? localize('verified safe entry')
                                            : localize('not verified')
                                        : localize('winning set')
                                    : localize('bot buys immediately')
                            }
                        />
                        <Metric
                            label={localize('TICK DURATION')}
                            value={`${duration} ${localize('ticks')}`}
                            hint={
                                state.risk.duration_mode === 'auto'
                                    ? best.logic
                                        ? localize('AI · rule stability')
                                        : best.duration_basis === 'diff_transition'
                                          ? localize('AI · verified differs window')
                                          : localize('AI · ensemble stability')
                                    : localize('manual')
                            }
                        />
                    </div>
                    <div className='da-metrics'>
                        <Metric
                            label={localize('ESTIMATED PROBABILITY')}
                            value={pct(best.probability)}
                            hint={`95% ${pct(best.probability_low)} – ${pct(best.probability_high)}`}
                        />
                        <Metric
                            label={localize('CONFIDENCE')}
                            value={pct(best.reliability)}
                            hint={localize('model calibration')}
                        />
                        <Metric label={localize('SAMPLE SIZE')} value={`${best.sample_size}`} hint={localize('ticks')} />
                        <Metric label={localize('MARKET REGIME')} value={localize(REGIME_LABELS[best.regime])} />
                    </div>
                    <div className='da-meta' data-testid='signal-timing'>
                        <span>
                            {localize('Analysed')} {clockLabel(result.ts)}
                        </span>
                        <span>
                            {localize('Entry gate')}:{' '}
                            {entry_on
                                ? `${localize('last digit is')} ${best.entry_digit} ${localize('before each purchase')}`
                                : localize('off · buys without waiting for a digit')}
                        </span>
                        <span data-testid='signal-timing-duration'>
                            {localize('Duration')}: {duration} {localize('ticks')} ·{' '}
                            {state.risk.duration_mode === 'auto' ? localize('AI-suggested') : localize('manual')}
                        </span>
                        {entry_on && best.contract === 'DIGITDIFF' && best.entry_support ? (
                            <span data-testid='entry-proof'>
                                {localize('Entry check')}: {localize('target')} {best.target}{' '}
                                {localize('appeared within')} {best.entry_horizon} {localize('ticks in')}{' '}
                                {pct(best.entry_rate ?? 0)} {localize('of')} {best.entry_support}{' '}
                                {localize('cases')} · 95% ≤ {pct(best.entry_safety ?? 1)} ·{' '}
                                {best.entry_verified ? localize('verified safe') : localize('not verified')}
                            </span>
                        ) : null}
                        <span>{validity}</span>
                    </div>
 
                    <div className='da-quote' data-testid='broker-quote' data-priced={best.priced ? 'true' : 'false'}>
                        <span className='da-quote__tag'>{localize('BROKER QUOTE')}</span>
                        {best.priced ? (
                            <>
                                <span className='da-quote__symbol'>
                                    {best.symbol} · {best.contract}
                                    {best.target === null ? '' : ` ${best.target}`}
                                </span>
                                <span>
                                    {localize('Ask')} <strong>{money(best.ask_price)}</strong>
                                </span>
                                <span>
                                    {localize('Payout')} <strong>{money(best.payout)}</strong>
                                </span>
                                <span>
                                    {localize('Break-even')} <strong>{pct(best.break_even)}</strong>
                                </span>
                            </>
                        ) : (
                            <span className='da-quote__error'>
                                {result.quote_error ??
                                    localize('The broker has not priced this signal. The analysis stays valid.')}
                            </span>
                        )}
                    </div>
 
                    <FocusMarketSelect state={state} />
                    <SettingsPanel state={state} />
                    <DigitBoard state={state} />
                    <DiagnosticsPanel state={state} />
 
                    <details className='da-evidence' data-testid='evidence'>
                        <summary>
                            {localize('EVIDENCE & REPLAY')}
                            <span className='da-evidence__hint'>
                                {localize('family comparison · reversion · replay')}
                            </span>
                        </summary>
                        {best.tier !== 'validated' && best.quality_reasons.length > 0 && (
                            <ul className='da-list da-list--reason' data-testid='quality-reasons'>
                                {best.quality_reasons.map(reason => (
                                    <li key={reason}>{reason}</li>
                                ))}
                            </ul>
                        )}
                        <FamilyStrip state={state} />
                        <ReversionCard state={state} />
                        <ReplayCard state={state} />
                    </details>
                </div>
            )}
        </div>
    );
};
 
const PHASE_LABELS: Record<SessionPhase, string> = {
    IDLE: 'Idle',
    ANALYSING: 'Analysing market',
    SIGNAL_READY: 'Signal ready',
    BOT_READY: 'Validating proposal',
    EXECUTING: 'Executing trades',
    TRADE_SETTLED: 'Trade settled',
    CHECKING_LIMITS: 'Checking limits',
    EVALUATING_RESCAN: 'Evaluating rescan',
    ANALYSING_AGAIN: 'Analysing again',
};
 
const PHASE_STEPS: { label: string; phases: SessionPhase[] }[] = [
    { label: 'AI signal', phases: ['ANALYSING', 'ANALYSING_AGAIN', 'SIGNAL_READY'] },
    { label: 'Proposal validation', phases: ['BOT_READY'] },
    { label: 'Trade execution', phases: ['EXECUTING'] },
    { label: 'Trade settlement', phases: ['TRADE_SETTLED', 'CHECKING_LIMITS', 'EVALUATING_RESCAN'] },
];
 
const RunningView = ({ state }: { state: ScanState }) => {
    const best = state.result?.best ?? null;
    const bot = state.bot;
    const signal = bot.signal;
    const last = bot.trades[bot.trades.length - 1] ?? null;
    const active = bot.status === 'running' || bot.status === 'paused' || bot.status === 'starting';
    const status_label =
        bot.status === 'running'
            ? localize('Bot running')
            : bot.status === 'paused'
              ? localize('Bot paused')
              : bot.status === 'stopped'
                ? localize('Bot stopped')
                : bot.status === 'starting'
                  ? localize('Starting bot')
                  : bot.status === 'error'
                    ? localize('Execution error')
                    : localize('Bot idle');
    const expires_at = signal ? signal.ts + SIGNAL_TTL_MS : null;
    const signal_valid = expires_at !== null && expires_at > Date.now();
    const rescan_left = bot.rescan_after > 0 ? Math.max(0, bot.rescan_after - bot.runs_since_rescan) : null;
    const can_start = Boolean(best) && ['idle', 'stopped', 'error'].includes(bot.status);
 
    return (
        <div className='da-flow' data-view='running'>
            <span className='da-eyebrow'>{localize('EXECUTION MONITOR')}</span>
            <h3 className='da-heading da-heading--inline' data-testid='bot-status'>
                <span className={clsx('da-dot', { 'da-dot--live': bot.status === 'running' })} aria-hidden='true' />
                {status_label}
            </h3>
            <p className='da-sub' data-testid='bot-message'>
                {bot.message}
            </p>
 
            <ol className='da-phases' data-testid='bot-phase'>
                {PHASE_STEPS.map(step => {
                    const is_active = step.phases.includes(bot.phase);
                    return (
                        <li key={step.label} className={clsx('da-phase', { 'is-active': is_active })}>
                            <span className='da-phase__dot' aria-hidden='true' />
                            {localize(step.label)}
                        </li>
                    );
                })}
            </ol>
            <p className='da-note' data-testid='bot-phase-label'>
                {localize('Current step')}: {localize(PHASE_LABELS[bot.phase])}
                {bot.auto ? ` · ${localize('automatic mode')}` : ` · ${localize('manual mode')}`}
            </p>
 
            <div className='da-metrics'>
                <Metric
                    label={localize('MARKET')}
                    value={signal?.market_name ?? best?.market_name ?? '—'}
                    hint={signal?.symbol ?? best?.symbol ?? ''}
                />
                <Metric
                    label={localize('CONTRACT')}
                    value={signal ? familyLabel(signal.contract as ScanFamily) : best ? familyLabel(best.contract as ScanFamily) : '—'}
                    hint={signal?.contract ?? best?.contract ?? ''}
                />
                <Metric
                    label={localize('PREDICTION')}
                    value={signal?.label ?? best?.label ?? '—'}
                    hint={
                        signal
                            ? `${signal.direction} · ${
                                  signal.entry_digit === null
                                      ? localize('no entry gate')
                                      : `${localize('entry digit')} ${signal.entry_digit}`
                              }`
                            : best
                              ? `${signalDirection(best.contract, best.target)} · ${
                                    entryGateActive(state)
                                        ? `${localize('entry digit')} ${best.entry_digit}`
                                        : localize('no entry gate')
                                }`
                              : ''
                    }
                />
                <Metric
                    label={localize('STAKE')}
                    value={money(state.risk.stake)}
                    hint={`${localize('duration')} ${signal?.duration_ticks ?? effectiveDuration(state.risk, best)}t`}
                />
            </div>
            <div className='da-metrics'>
                <Metric label={localize('TAKE PROFIT')} value={money(state.risk.take_profit)} hint={localize('session target')} />
                <Metric label={localize('STOP LOSS')} value={money(state.risk.stop_loss)} hint={localize('session limit')} />
                <Metric label={localize('COMPLETED RUNS')} value={bot.completed} hint={`${bot.wins} ${localize('won')} · ${bot.losses} ${localize('lost')}`} />
                <Metric
                    label={localize('TOTAL P/L')}
                    value={signed(bot.net)}
                    hint={`${localize('balance')} ${money(state.balance)}`}
                />
            </div>
            <div className='da-metrics'>
                <Metric
                    label={localize('NEXT RESCAN')}
                    value={rescan_left === null ? localize('Off') : `${rescan_left} ${rescan_left === 1 ? localize('run') : localize('runs')}`}
                    hint={bot.rescan_after > 0 ? `${localize('after')} ${bot.rescan_after} ${localize('settled trades')}` : localize('manual signal')}
                />
                <Metric label={localize('RESCANS')} value={bot.rescans} hint={`${localize('signal')} ${bot.signal?.signal_id ?? '—'}`} />
                <Metric
                    label={localize('SIGNAL VALIDITY')}
                    value={signal_valid ? localize('Valid') : localize('Expired')}
                    hint={expires_at ? clockLabel(expires_at) : '—'}
                />
                <Metric
                    label={localize('SESSION STARTED')}
                    value={clockLabel(bot.session_started_at)}
                    hint={bot.auto ? localize('automatic') : localize('manual')}
                />
            </div>
 
            {last && (
                <div
                    className={clsx('da-trade', {
                        'da-trade--won': last.won === true,
                        'da-trade--lost': last.won === false,
                    })}
                    data-testid='last-trade'
                >
                    <span>
                        {last.won === null
                            ? localize('Trade open — not counted until settled')
                            : last.won
                              ? localize('Last trade won')
                              : localize('Last trade lost')}
                    </span>
                    <strong>{last.profit === null ? '—' : signed(last.profit)}</strong>
                </div>
            )}
 
            <div className='da-meta'>
                <span>
                    <strong data-testid='bot-trades'>{bot.completed}</strong> {localize('settled trades this session')}
                </span>
                <span data-testid='bot-net'>
                    {bot.wins} {localize('won')} · {bot.losses} {localize('lost')} · {signed(bot.net)}
                </span>
            </div>
 
            <div className='da-actions da-actions--controls'>
                {can_start && (
                    <button
                        type='button'
                        className='da-primary'
                        data-testid='start-bot'
                        onClick={() => void scanAnalyser.runBot()}
                    >
                        {localize('START BOT')}
                    </button>
                )}
                {bot.status === 'running' && (
                    <button
                        type='button'
                        className='da-primary da-primary--secondary'
                        data-testid='pause-bot'
                        onClick={() => scanAnalyser.pauseBot()}
                    >
                        {localize('PAUSE')}
                    </button>
                )}
                {bot.status === 'paused' && (
                    <button
                        type='button'
                        className='da-primary'
                        data-testid='resume-bot'
                        onClick={() => void scanAnalyser.resumeBot()}
                    >
                        {localize('RESUME')}
                    </button>
                )}
                <button
                    type='button'
                    className='da-primary da-primary--danger'
                    data-testid='stop-bot'
                    onClick={() => scanAnalyser.stopBot()}
                    disabled={!active}
                >
                    {localize('EMERGENCY STOP')}
                </button>
            </div>
            <button type='button' className='da-ghost da-ghost--wide' onClick={() => scanAnalyser.backToResults()}>
                {localize('BACK TO RESULTS')}
            </button>
        </div>
    );
};
 
/**
 * The only account notice in the workspace: it states which account the
 * connected session belongs to. Execution is never gated by account type.
 */
const AccountReminder = ({ state }: { state: ScanState }) => {
    if (!state.demo?.loginid) return null;
    const demo = state.demo.is_virtual;
    return (
        <div
            className={clsx('da-account', demo ? 'da-account--demo' : 'da-account--real')}
            data-testid='account-reminder'
            data-account={demo ? 'demo' : 'real'}
            role='status'
        >
            {demo ? localize('YOU ARE USING A DEMO ACCOUNT') : localize('YOU ARE USING A REAL ACCOUNT.')}
        </div>
    );
};

// ---------------------------------------------------------------------------
// MODE 5 — Reset Call / Reset Put
// ---------------------------------------------------------------------------

const RESET_TARGET_ROWS: { key: 'reset_call' | 'reset_put'; contract: ResetContractType; label: string; note: string }[] = [
    {
        key: 'reset_call',
        contract: 'RESETCALL',
        label: 'Reset Call',
        note: 'bullish trend + pullback continuation',
    },
    { key: 'reset_put', contract: 'RESETPUT', label: 'Reset Put', note: 'bearish trend + pullback continuation' },
];

const resetBand = (confidence: number): 'execute' | 'wait' | 'reject' =>
    confidence >= RESET_EXECUTE_CONFIDENCE ? 'execute' : confidence >= RESET_WAIT_CONFIDENCE ? 'wait' : 'reject';

const resetBandLabel = (confidence: number): string =>
    confidence >= RESET_EXECUTE_CONFIDENCE
        ? localize('EXECUTE')
        : confidence >= RESET_WAIT_CONFIDENCE
          ? localize('WAIT')
          : localize('REJECT');

const RESET_SCOPE_OPTIONS: { value: ResetMarketScope; label: string; note: string }[] = [
    {
        value: 'ones',
        label: '1-second indices (1HZ*)',
        note: 'Volatility 10–100 (1s), the fastest reset markets',
    },
    {
        value: 'flat',
        label: 'Flat volatility indices (R_10–R_100)',
        note: 'the standard volatility series',
    },
    {
        value: 'all',
        label: 'All markets that support reset',
        note: 'every open market offering a 5-tick reset',
    },
];

const ResetMarketScopeField = ({ reset }: { reset: ResetState }) => {
    const locked = reset.scanning || reset.executing;
    const current = RESET_SCOPE_OPTIONS.find(option => option.value === reset.market_scope);
    return (
        <section className='da-section' data-testid='reset-market-scope'>
            <span className='da-label'>{localize('MARKET GROUP')}</span>
            <label className='da-field'>
                <select
                    value={reset.market_scope}
                    onChange={event => resetAnalyser.setMarketScope(event.target.value as ResetMarketScope)}
                    disabled={locked}
                    aria-label={localize('Reset market group')}
                    data-testid='reset-market-scope-select'
                >
                    {RESET_SCOPE_OPTIONS.map(option => (
                        <option key={option.value} value={option.value}>
                            {localize(option.label)}
                        </option>
                    ))}
                </select>
                <small className='da-hint'>{localize(current?.note ?? '')}</small>
            </label>
            <p className='da-note'>
                {localize(
                    'The scan ranks only the markets in this group that the broker actually offers at a 5-tick reset duration. Pick a group before starting the analysis.'
                )}
            </p>
        </section>
    );
};

const ResetTargets = ({ state }: { state: ResetState }) => {
    const locked = state.scanning || state.executing;
    return (
        <section className='da-section da-targets' data-testid='reset-targets'>
            <span className='da-label'>{localize('RESET TARGETS')}</span>
            <p className='da-note'>
                {localize(
                    'Tick the reset contracts to analyse. Every open Deriv market is scanned independently and only the single strongest qualifying signal is shown, with its EMA5/13, RSI7, MACD(5,13,4), ATR7, ADX7 and swing structure.'
                )}
            </p>
            <ul className='da-targets__list'>
                {RESET_TARGET_ROWS.map(row => {
                    const on = state.targets[row.key];
                    return (
                        <li key={row.key} className={clsx('da-target', { 'is-on': on })}>
                            <label className='da-check'>
                                <input
                                    type='checkbox'
                                    checked={on}
                                    disabled={locked}
                                    onChange={event => resetAnalyser.setTarget(row.key, event.target.checked)}
                                    aria-label={`${row.label} ${localize('target')}`}
                                    data-testid={`reset-target-${row.contract}`}
                                />
                                {localize(row.label)}
                            </label>
                            <span className='da-target__all'>{localize(row.note)}</span>
                        </li>
                    );
                })}
            </ul>
            <p className='da-note' data-testid='reset-threshold-note'>
                {localize('Confidence ≥ 80 executes · 65–79 waits · below 65 is rejected. Duration is fixed at 5 ticks.')}
            </p>
            <p className='da-note' data-testid='reset-payoff-note'>
                {localize(
                    'Broker quote: a 5-tick Reset pays about 1.58× here, so 63.3% of contracts must win to break even. A 6,000-tick live check measured these setups at about 59–60% wins, so any run is expected to lose slightly on average.'
                )}
            </p>
        </section>
    );
};

const ResetSettings = ({ state, reset }: { state: ScanState; reset: ResetState }) => {
    const risk = state.risk;
    return (
        <section className='da-section' data-testid='reset-settings'>
            <span className='da-label'>{localize('RESET EXECUTION SETTINGS')}</span>
            <div className='da-grid da-grid--wide'>
                <NumberField
                    label={localize('Stake (USD)')}
                    value={risk.stake}
                    min={0.35}
                    step={0.01}
                    testid='reset-stake-input'
                    hint={localize('One stake per reset contract.')}
                    onChange={value => scanAnalyser.setRisk({ stake: Math.round(value * 100) / 100 })}
                />
                <NumberField
                    label={localize('Take profit (USD)')}
                    value={risk.take_profit}
                    min={0.01}
                    step={0.5}
                    testid='reset-take-profit-input'
                    onChange={value => scanAnalyser.setRisk({ take_profit: value })}
                />
                <NumberField
                    label={localize('Stop loss (USD)')}
                    value={risk.stop_loss}
                    min={0.01}
                    step={0.5}
                    testid='reset-stop-loss-input'
                    hint={localize('Caps session and daily losses; no new contract is bought past it.')}
                    onChange={value => scanAnalyser.setRisk({ stop_loss: value })}
                />
            </div>
            <Switch
                checked={reset.bot_mode}
                onChange={on => resetAnalyser.setBotMode(on)}
                label={localize('BOT MODE')}
                testid='reset-bot-mode-switch'
                hint={
                    reset.bot_mode
                        ? localize(
                              'On: a qualifying signal is handed to the AI Architect, which builds a Reset Call / Reset Put bot from these settings and starts it on the connected account. A bot you started yourself is never touched.'
                          )
                        : localize(
                              'Off: the analyser buys the strongest qualifying reset signal directly in the background. Switch on to build and run an AI Architect bot instead.'
                          )
                }
            />
            {reset.bot_mode && (
                <>
                    <div className='da-grid da-grid--wide'>
                        <NumberField
                            label={localize('Number of runs')}
                            value={Math.max(1, risk.max_trades)}
                            min={1}
                            max={1000}
                            step={1}
                            testid='reset-max-trades-input'
                            hint={localize('How many trades the built bot may place before it stops.')}
                            onChange={value => scanAnalyser.setRisk({ max_trades: Math.max(1, Math.round(value)) })}
                        />
                        <NumberField
                            label={localize('Rescan after losses')}
                            value={risk.rescan_after_losses}
                            min={0}
                            max={50}
                            step={1}
                            testid='reset-rescan-after-losses-input'
                            hint={localize(
                                'The bot the analyser started is stopped and a fresh analysis rebuilds it after this many consecutive losses. 0 disables the trigger.'
                            )}
                            onChange={value => scanAnalyser.setRisk({ rescan_after_losses: Math.round(value) })}
                        />
                    </div>
                    <RecoveryFields state={state} />
                    {reset.architect && (
                        <div className='da-statusline' data-testid='reset-architect-status' data-status={reset.architect.status}>
                            <span
                                className={clsx('da-dot', { 'da-dot--live': reset.architect.status === 'running' })}
                                aria-hidden='true'
                            />
                            <span>
                                {localize('AI Architect')}: {reset.architect.message}
                            </span>
                        </div>
                    )}
                </>
            )}
            <AutomaticTradingField state={state} />
            <p className='da-note'>
                {localize(
                    reset.bot_mode
                        ? 'AUTO TRADE ON builds and starts the reset bot for the strongest signal that clears 80/100. Take profit, stop loss, martingale and the run cap are enforced by the bot itself; rescan-after-losses restarts the analysis on fresh ticks.'
                        : 'AUTO TRADE ON buys the strongest signal that clears 80/100 on the connected account. AUTO TRADE OFF only displays it for your review, with a manual trade button. Every purchase is revalidated against fresh ticks, the broker’s contract offer and a new proposal first.'
                )}
            </p>
        </section>
    );
};

const ResetConfidence = ({ evaluation }: { evaluation: ResetEvaluation }) => {
    const band = resetBand(evaluation.confidence);
    return (
        <div className={clsx('da-confidence', `da-confidence--${band}`)} data-testid='reset-confidence'>
            <span className='da-confidence__value'>{evaluation.confidence}</span>
            <span className='da-confidence__unit'>/100</span>
            <span className='da-confidence__bar' aria-hidden='true'>
                <span className='da-confidence__fill' style={{ width: `${evaluation.confidence}%` }} />
            </span>
            <span className='da-confidence__badge'>{resetBandLabel(evaluation.confidence)}</span>
        </div>
    );
};

const fmtPrice = (value: number): string => (Number.isFinite(value) ? value.toFixed(4) : '—');
const fmtScore = (value: number): string => (Number.isFinite(value) ? value.toFixed(1) : '—');

const ResetSignalCard = ({ evaluation, executed }: { evaluation: ResetEvaluation; executed: boolean }) => {
    const indicators = evaluation.indicators;
    return (
        <section className='da-block' data-testid='reset-signal' data-contract={evaluation.contract}>
            <div className='da-metrics'>
                <Metric
                    label={localize('MARKET')}
                    value={evaluation.market_name}
                    hint={evaluation.symbol}
                />
                <Metric
                    label={localize('CONTRACT')}
                    value={resetContractLabel(evaluation.contract)}
                    hint={evaluation.contract}
                />
                <Metric
                    label={localize('DIRECTION')}
                    value={evaluation.direction === 'up' ? localize('Bullish') : localize('Bearish')}
                    hint={indicators ? indicators.structure : ''}
                />
                <Metric
                    label={localize('DURATION')}
                    value={`${RESET_DURATION_TICKS} ${localize('ticks')}`}
                    hint={localize('fixed reset window')}
                />
            </div>
            <ResetConfidence evaluation={evaluation} />
            {indicators && (
                <div className='da-metrics' data-testid='reset-indicators'>
                    <Metric
                        label={localize('EMA5 / EMA13')}
                        value={`${fmtPrice(indicators.ema5)} / ${fmtPrice(indicators.ema13)}`}
                    />
                    <Metric label={localize('RSI7')} value={fmtScore(indicators.rsi7)} />
                    <Metric
                        label={localize('MACD (5,13,4)')}
                        value={fmtPrice(indicators.macd)}
                        hint={`${localize('signal')} ${fmtPrice(indicators.macd_signal)} · ${localize('hist')} ${fmtPrice(
                            indicators.macd_hist
                        )}`}
                    />
                    <Metric label={localize('ATR7')} value={fmtPrice(indicators.atr7)} />
                    <Metric
                        label={localize('ADX7')}
                        value={fmtScore(indicators.adx7)}
                        hint={`+DI ${fmtScore(indicators.plus_di)} / -DI ${fmtScore(indicators.minus_di)}`}
                    />
                    <Metric
                        label={localize('STRUCTURE')}
                        value={indicators.structure}
                        hint={`${indicators.retracement ? localize('retracement confirmed') : localize('no retracement')} · ${
                            indicators.continuation ? localize('continuation') : localize('no continuation')
                        }`}
                    />
                </div>
            )}
            <ul className='da-list da-check-list' data-testid='reset-checks'>
                {evaluation.checks.map(check => (
                    <li key={check.key} data-ok={check.score >= 0.6 ? 'yes' : 'no'}>
                        <span>
                            <strong>{check.label}</strong> <small>{check.detail}</small>
                        </span>
                        <span>
                            {Math.round(check.weight * check.score)}/{check.weight}
                        </span>
                    </li>
                ))}
            </ul>
            <p className='da-note' data-testid='reset-entry'>
                {localize('Recommended entry')}: {indicators ? fmtPrice(indicators.price) : '—'} · {evaluation.samples}{' '}
                {localize('ticks analysed')}
                {executed ? ` · ${localize('executed this cycle')}` : ''}
            </p>
            {evaluation.reasons.length > 0 && (
                <ul className='da-list da-list--warning' data-testid='reset-reasons'>
                    {evaluation.reasons.map(reason => (
                        <li key={reason}>{reason}</li>
                    ))}
                </ul>
            )}
        </section>
    );
};

const ResetDashboard = ({ state }: { state: ScanState }) => {
    const reset = useResetAnalyser();
    return (
        <div className='da-flow' data-view='dashboard' data-testid='reset-dashboard'>
            <span className='da-eyebrow'>{localize('ROOT INTELLIGENCE')}</span>
            <h3 className='da-heading'>{localize('RESET CALL / RESET PUT')}</h3>
            <p className='da-sub'>
                {localize(
                    'ROOT scans every open Deriv market, scores Reset Call and Reset Put from live ticks, and returns only the strongest qualifying signal.'
                )}
            </p>
            <AnalysisMethodField state={state} />
            <ResetMarketScopeField reset={reset} />
            <ResetTargets state={reset} />
            <ResetSettings state={state} reset={reset} />
            <button
                type='button'
                className='da-primary'
                data-testid='start-reset-analysis'
                onClick={() => void resetAnalyser.startScan()}
                disabled={reset.scanning || reset.executing || !reset.signed_in}
            >
                {reset.executing ? localize('EXECUTING…') : localize('START ANALYSIS')}
            </button>
            {!reset.signed_in && (
                <div className='da-banner' data-testid='reset-signin-required'>
                    {localize(
                        'Sign in to your Deriv account to run the AI analysis. Analysis is only available to signed-in traders.'
                    )}
                </div>
            )}
            {reset.error && (
                <div className='da-banner' data-testid='reset-error'>
                    {reset.error}
                </div>
            )}
            <div className='da-statusline' data-testid='reset-feed-status'>
                <span className='da-dot da-dot--live' aria-hidden='true' />
                {reset.streams
                    ? `${localize('Live Deriv ticks')} · ${reset.streams.live}/${reset.streams.markets} ${localize(
                          'markets streaming'
                      )}`
                    : localize('The scan hydrates 500 real ticks on every open market before it evaluates.')}
            </div>
            <p className='da-note'>
                {localize('No outcome is guaranteed; every reset signal is an estimate from live ticks.')}
            </p>
        </div>
    );
};

const ResetScanningView = ({ reset }: { reset: ResetState }) => {
    const progress = reset.progress;
    const stage = progress?.stage ?? 0;
    const percent = Math.max(4, Math.min(100, Math.round(((stage + 1) / RESET_SCAN_STAGES.length) * 100)));
    return (
        <div className='da-flow' data-view='scanning' data-testid='reset-scanning'>
            <span className='da-eyebrow'>{localize('MARKET INTELLIGENCE')}</span>
            <h3 className='da-heading da-heading--inline'>
                {localize('Scanning markets…')}
                <span className='da-spinner' aria-hidden='true' />
            </h3>
            <p className='da-sub'>{progress?.message ?? RESET_SCAN_STAGES[0]}</p>
            <div className='da-progress' role='progressbar' aria-label={localize('Reset scan progress')} aria-valuenow={percent}>
                <span className='da-progress__fill' style={{ width: `${percent}%` }} />
            </div>
            <div className='da-meta'>
                <span>
                    {progress ? `${progress.markets_done} / ${progress.markets_total}` : '0 / 0'} {localize('markets')}
                </span>
                <span>
                    {localize('Stage')} {Math.min(stage + 1, RESET_SCAN_STAGES.length)} / {RESET_SCAN_STAGES.length}
                </span>
            </div>
            <ol className='da-stages'>
                {RESET_SCAN_STAGES.map((label, index) => (
                    <li
                        key={label}
                        className={clsx('da-stage', {
                            'is-done': index < stage,
                            'is-active': index === stage,
                        })}
                    >
                        <span className='da-stage__dot' aria-hidden='true'>
                            {index < stage ? '✓' : index + 1}
                        </span>
                        {localize(label)}
                    </li>
                ))}
            </ol>
        </div>
    );
};

const ResetResultsView = ({ reset, scan }: { reset: ResetState; scan: ScanState }) => {
    const result = reset.result;
    if (!result) return <ResetDashboard state={scan} />;
    const signal = result.signal;
    const best = signal ?? result.best_rejected;
    const can_trade =
        Boolean(signal) &&
        signal!.confidence >= RESET_EXECUTE_CONFIDENCE &&
        !result.executed &&
        !reset.executing &&
        reset.active?.status !== 'open';
    return (
        <div className='da-flow' data-view='results' data-testid='reset-results'>
            <span className='da-eyebrow'>{localize('RESET INTELLIGENCE')}</span>
            <h3 className='da-heading' data-testid='reset-headline'>
                {signal ? localize('Strongest qualifying signal') : localize('NO QUALIFYING SIGNAL')}
            </h3>
            <p className='da-sub'>
                {result.scanned} {localize('open markets scanned')} · {result.evaluated} {localize('evaluated')} ·{' '}
                {result.stale} {localize('stale')}
                {result.skipped > 0
                    ? ` · ${result.skipped} ${localize('without a 5-tick reset offer, skipped')}`
                    : ''}{' '}
                · {result.auto ? localize('AUTO TRADE ON') : localize('AUTO TRADE OFF')} ·{' '}
                {result.bot_mode ? localize('BOT MODE ON') : localize('DIRECT PURCHASE')} ·{' '}
                {localize(
                    RESET_SCOPE_OPTIONS.find(option => option.value === result.market_scope)?.label ?? 'All markets'
                )}
            </p>
            {result.bot_mode && reset.architect && (
                <p
                    className='da-note'
                    data-testid='reset-bot-status'
                    data-status={reset.architect.status}
                >
                    {localize('AI Architect')}: {reset.architect.message}
                </p>
            )}

            {best ? (
                <ResetSignalCard evaluation={best} executed={result.executed} />
            ) : (
                <div className='da-empty da-empty--insufficient' data-testid='reset-no-data'>
                    <strong>{localize('No market returned usable live ticks.')}</strong>
                    <p className='da-note'>{localize('Wait for the feed to reconnect, then run the scan again.')}</p>
                </div>
            )}
            {!signal && best && (
                <p className='da-note' data-testid='reset-no-qualify-note'>
                    {localize(
                        'Its confidence did not reach 65, so ROOT returned NO QUALIFYING SIGNAL instead of forcing a trade. The checks above list why.'
                    )}
                </p>
            )}

            <section className='da-section' data-testid='reset-market-table'>
                <span className='da-label'>{localize('MARKET SCAN')}</span>
                <ul className='da-targets__list'>
                    {result.rows.map(row => (
                        <li key={row.symbol} className={clsx('da-target', { 'is-on': row.best_confidence >= RESET_WAIT_CONFIDENCE })}>
                            <span className='da-check'>
                                {row.market_name} <small>· {row.symbol}</small>
                            </span>
                            <span className='da-target__all'>
                                {localize('Call')} {row.call ? `${row.call.confidence}` : '—'} · {localize('Put')}{' '}
                                {row.put ? `${row.put.confidence}` : '—'} · {row.status}
                            </span>
                        </li>
                    ))}
                </ul>
            </section>

            <div className='da-actions da-actions--controls'>
                <button
                    type='button'
                    className='da-ghost'
                    onClick={() => void resetAnalyser.startScan()}
                    disabled={reset.scanning || !reset.signed_in}
                    data-testid='reset-scan-again'
                >
                    {localize('SCAN AGAIN')}
                </button>
                {can_trade && (
                    <button
                        type='button'
                        className='da-primary'
                        onClick={() => resetAnalyser.tradeNow(signal!)}
                        data-testid='reset-trade-now'
                    >
                        {result.bot_mode ? localize('BUILD & RUN BOT') : localize('TRADE NOW')}
                    </button>
                )}
                {result.executed && (
                    <button
                        type='button'
                        className='da-primary'
                        onClick={() => resetAnalyser.openRunning()}
                        data-testid='reset-view-contract'
                    >
                        {localize('VIEW CONTRACT')}
                    </button>
                )}
                <button type='button' className='da-ghost' onClick={() => resetAnalyser.backToDashboard()}>
                    {localize('DASHBOARD')}
                </button>
            </div>
            {reset.error && (
                <div className='da-banner' data-testid='reset-error'>
                    {reset.error}
                </div>
            )}
        </div>
    );
};

const ResetRunningView = ({ reset }: { reset: ResetState }) => {
    const active = reset.active;
    const open = active?.status === 'open';
    const remaining =
        active?.expiry_epoch && open ? Math.max(0, Math.round(active.expiry_epoch - Date.now() / 1000)) : null;
    return (
        <div className='da-flow' data-view='running' data-testid='reset-running'>
            <span className='da-eyebrow'>{localize('RESET EXECUTION MONITOR')}</span>
            <h3 className='da-heading da-heading--inline'>
                <span className={clsx('da-dot', { 'da-dot--live': open })} aria-hidden='true' />
                {open
                    ? localize('Reset contract open')
                    : active
                      ? `${localize('Reset contract')} ${active.status}`
                      : localize('No reset contract yet')}
            </h3>
            {active ? (
                <>
                    <p className='da-sub' data-testid='reset-status'>
                        {active.reset_status}
                    </p>
                    <div className='da-metrics'>
                        <Metric label={localize('MARKET')} value={active.market_name} hint={active.symbol} />
                        <Metric
                            label={localize('CONTRACT')}
                            value={resetContractLabel(active.contract)}
                            hint={`#${active.contract_id}`}
                        />
                        <Metric
                            label={localize('ACCOUNT')}
                            value={active.demo ? localize('DEMO') : localize('REAL')}
                            hint={active.account}
                        />
                        <Metric
                            label={localize('STAKE')}
                            value={money(active.stake)}
                            hint={`${localize('buy')} ${money(active.buy_price)} · ${localize('payout')} ${money(active.payout)}`}
                        />
                    </div>
                    <div className='da-metrics'>
                        <Metric label={localize('ENTRY SPOT')} value={active.entry_spot ?? '—'} />
                        <Metric label={localize('RESET BARRIER')} value={active.barrier ?? localize('not reported')} />
                        <Metric label={localize('CURRENT SPOT')} value={active.current_spot ?? '—'} />
                        <Metric label={localize('EXIT SPOT')} value={active.exit_spot ?? '—'} />
                    </div>
                    <div className='da-metrics'>
                        <Metric
                            label={localize('REMAINING')}
                            value={remaining === null ? '—' : `${remaining}s`}
                            hint={`${active.duration_ticks} ${localize('ticks')}`}
                        />
                        <Metric
                            label={localize('P/L')}
                            value={active.profit === null ? '—' : signed(active.profit)}
                            hint={active.status}
                        />
                        <Metric label={localize('CONFIDENCE')} value={`${active.confidence}/100`} />
                        <Metric
                            label={localize('PURCHASED')}
                            value={clockLabel(active.purchased_at)}
                            hint={active.settled_at ? `settled ${clockLabel(active.settled_at)}` : localize('open')}
                        />
                    </div>
                </>
            ) : reset.architect ? (
                <>
                    <p className='da-sub' data-testid='reset-bot-status' data-status={reset.architect.status}>
                        {reset.architect.message}
                    </p>
                    <div className='da-metrics'>
                        <Metric
                            label={localize('CONTRACT')}
                            value={reset.architect.contract ? resetContractLabel(reset.architect.contract) : '—'}
                            hint={localize('AI Architect bot')}
                        />
                        <Metric label={localize('MARKET')} value={reset.architect.symbol ?? '—'} />
                        <Metric
                            label={localize('BOT MODE')}
                            value={localize('ON')}
                            hint={reset.architect.owned ? localize('started by this session') : localize('not owned by this session')}
                        />
                        <Metric label={localize('STATUS')} value={reset.architect.status} />
                    </div>
                    <p className='da-note'>
                        {localize(
                            'The AI Architect bot trades Reset Call / Reset Put on the connected account with the stake, take profit, stop loss, run cap and martingale configured in the reset settings. Its settled trades feed the rescan-after-losses trigger.'
                        )}
                    </p>
                </>
            ) : (
                <p className='da-note'>{localize('No reset contract has been executed yet.')}</p>
            )}

            <div className='da-metrics' data-testid='reset-stats'>
                <Metric
                    label={localize('SETTLED TRADES')}
                    value={reset.stats.trades}
                    hint={`${reset.stats.wins} ${localize('won')} · ${reset.stats.losses} ${localize('lost')}`}
                />
                <Metric label={localize('WIN RATE')} value={pct(reset.stats.win_rate)} hint={localize('settled only')} />
                <Metric
                    label={localize('TOTAL P/L')}
                    value={signed(reset.stats.pnl)}
                    hint={`${localize('today')} ${signed(reset.daily_pnl)}`}
                />
                <Metric label={localize('SESSION')} value={reset.scanning ? localize('scanning') : localize('ready')} hint={localize('reset engine')} />
            </div>

            {reset.history.length > 0 && (
                <section className='da-section' data-testid='reset-records'>
                    <span className='da-label'>{localize('PERFORMANCE RECORDS')}</span>
                    <ul className='da-targets__list'>
                        {reset.history.slice(0, 8).map(record => (
                            <li
                                key={`${record.contract_id}-${record.purchased_at}`}
                                className={clsx('da-target', {
                                    'is-on': (record.profit ?? 0) > 0,
                                })}
                            >
                                <span className='da-check'>
                                    {record.market_name} <small>· {resetContractLabel(record.contract)}</small>
                                </span>
                                <span className='da-target__all'>
                                    #{record.contract_id} · {record.confidence}/100 ·{' '}
                                    {record.profit === null ? '—' : signed(record.profit)} · {record.status}
                                </span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            <div className='da-actions da-actions--controls'>
                <button
                    type='button'
                    className='da-ghost'
                    onClick={() => void resetAnalyser.startScan()}
                    disabled={reset.scanning || !reset.signed_in}
                    data-testid='reset-scan-again'
                >
                    {localize('SCAN AGAIN')}
                </button>
                {reset.architect?.owned && (
                    <button
                        type='button'
                        className='da-primary da-primary--danger'
                        onClick={() => resetAnalyser.stopArchitectBot()}
                        data-testid='reset-stop-bot'
                    >
                        {localize('STOP BOT')}
                    </button>
                )}
                <button
                    type='button'
                    className='da-ghost'
                    onClick={() => resetAnalyser.setView('results')}
                    disabled={!reset.result}
                >
                    {localize('BACK TO RESULTS')}
                </button>
                <button type='button' className='da-ghost' onClick={() => resetAnalyser.backToDashboard()}>
                    {localize('DASHBOARD')}
                </button>
            </div>
            {reset.error && (
                <div className='da-banner' data-testid='reset-error'>
                    {reset.error}
                </div>
            )}
        </div>
    );
};

const ResetWorkspace = ({ state }: { state: ScanState }) => {
    const reset = useResetAnalyser();
    useEffect(() => {
        resetAnalyser.refreshAccount();
    }, []);
    if (reset.view === 'scanning') return <ResetScanningView reset={reset} />;
    if (reset.view === 'results') return <ResetResultsView reset={reset} scan={state} />;
    if (reset.view === 'running') return <ResetRunningView reset={reset} />;
    return <ResetDashboard state={state} />;
};

export const AnalyserWorkspace = ({ onClose, onMinimize }: { onClose?: () => void; onMinimize?: () => void }) => {
    const state = useScanAnalyser();
    const [chat_open, set_chat_open] = useState(false);
    const drag = useFloatingPanelDrag('ai-floating-panel');
    // MODE 5 runs on the reset controller with its own views, feed and scanner.
    const reset_mode = state.analysis_method === 'reset';
 
    useEffect(() => {
        // The connected account can change while the panel is open, so keep
        // the reminder and the execution context in step with the session.
        const refresh = () => scanAnalyser.refreshAccount();
        refresh();
        const timer = window.setInterval(refresh, 2000);
        document.addEventListener('visibilitychange', refresh);
        window.addEventListener('focus', refresh);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
            window.removeEventListener('focus', refresh);
        };
    }, []);
 
    useEffect(() => {
        if (reset_mode || state.view !== 'dashboard') return;
        void scanAnalyser.loadMarkets();
    }, [state.view, reset_mode]);
 
    useEffect(() => {
        if (reset_mode || state.view !== 'results') return;
        // Re-analyses the focused market as new ticks land and re-quotes the
        // best candidate only when its price has aged.
        const refresh = () => void scanAnalyser.refreshLive();
        refresh();
        const timer = window.setInterval(refresh, 3000);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [state.view, reset_mode]);
 
    useEffect(() => {
        if (reset_mode || state.view !== 'running') return;
        const refresh = () => {
            scanAnalyser.refreshAccount();
            scanAnalyser.refreshBot();
        };
        refresh();
        // Background tabs throttle timers, so refresh the moment the monitor is visible again.
        const timer = window.setInterval(refresh, 1500);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [state.view]);
 
    return (
        <section className='da' aria-label={localize('AI Analysis')} data-testid='digit-analyser' data-view={state.view}>
            <header
                className='da__header'
                onPointerDown={drag.onPointerDown}
                onPointerMove={drag.onPointerMove}
                onPointerUp={drag.onPointerUp}
                onPointerCancel={drag.onPointerUp}
            >
                <div className='da__brand'>
                    <span className='da__logo' aria-hidden='true'>
                        R
                    </span>
                    <h2 className='da__title' data-testid='analyser-title'>
                        {localize('AI ANALYSIS')}
                    </h2>
                </div>
                <div className='da__header-actions'>
                    <button
                        type='button'
                        className='da__icon'
                        onClick={() => set_chat_open(open => !open)}
                        aria-label={localize('Open AI assistant')}
                        aria-pressed={chat_open}
                    >
                        <LabelPairedMessageLinesSmRegularIcon />
                    </button>
                    <span className='da__badge'>{localize('LIVE DATA')}</span>
                    {onMinimize && (
                        <button type='button' className='da__icon' onClick={onMinimize} aria-label={localize('Minimise')}>
                            <LabelPairedMinusCaptionRegularIcon />
                        </button>
                    )}
                    {onClose && (
                        <button
                            type='button'
                            className='da__icon'
                            onClick={onClose}
                            aria-label={localize('Close AI analysis')}
                        >
                            <LabelPairedXmarkSmRegularIcon />
                        </button>
                    )}
                </div>
            </header>
 
            <AccountReminder state={state} />
 
            <div className='da__body' key={reset_mode ? 'reset' : state.view}>
                {reset_mode ? (
                    <ResetWorkspace state={state} />
                ) : (
                    <>
                        {state.view === 'dashboard' && <DashboardView state={state} />}
                        {state.view === 'scanning' && <ScanningView state={state} />}
                        {state.view === 'results' && <ResultsView state={state} />}
                        {state.view === 'running' && <RunningView state={state} />}
                    </>
                )}
            </div>
 
            {chat_open && (
                <div className='da-chat' role='dialog' aria-label={localize('AI assistant')}>
                    <div className='da-chat__head'>
                        <strong>{localize('AI assistant')}</strong>
                        <button
                            type='button'
                            className='da__icon'
                            onClick={() => set_chat_open(false)}
                            aria-label={localize('Close assistant')}
                        >
                            <LabelPairedXmarkSmRegularIcon />
                        </button>
                    </div>
                    <div className='da-chat__body'>
                        <AiAnalysisChat variant='panel' />
                    </div>
                </div>
            )}
        </section>
    );
};
 