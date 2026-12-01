import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import clsx from 'clsx';
import AiAnalysisChat from '../../ai-analysis-chat/ai-analysis-chat';
import {
    scanAnalyser,
    SCAN_STAGES,
    SIGNAL_TTL_MS,
    signalDirection,
    marketInScope,
    type AnalysisMethod,
    type MarketScope,
    type ScanState,
    type SessionPhase,
} from '@/services/digit-analyser/scan-controller';
import type { ScanStatus } from '@/services/digit-analyser/data-status';
import { REGIME_LABELS } from '@/services/digit-analyser/ensemble';
import type { ScanCandidate, ScanFamily } from '@/services/digit-analyser/scan';
import { effectiveDuration } from '@/services/digit-analyser/risk';
import { LOGIC_SHARE_FLOOR, overUnderSpec, type LogicCandidateEvidence } from '@/services/digit-analyser/logic';
import { useScanAnalyser } from './use-scan-analyser';
import {
    LabelPairedGearSmRegularIcon,
    LabelPairedMessageLinesSmRegularIcon,
    LabelPairedMinusCaptionRegularIcon,
    LabelPairedXmarkSmRegularIcon,
} from '@deriv/quill-icons/LabelPaired';
import { localize } from '@deriv-com/translations';
import './analysis-flow.scss';
 
const STRATEGIES: { value: ScanFamily; label: string }[] = [
    { value: 'DIGITMATCH', label: 'MATCHES' },
    { value: 'DIGITDIFF', label: 'DIFFERS' },
    { value: 'DIGITOVER', label: 'OVER' },
    { value: 'DIGITUNDER', label: 'UNDER' },
];
 
const FAMILY_ORDER: ScanFamily[] = ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER'];
 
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
 
type DragState = {
    dragging: boolean;
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
};
 
/** Repositions the shared floating panel; pointer capture keeps the drag stable. */
const usePanelDrag = (): DragState => {
    const [dragging, setDragging] = useState(false);
    const offset = useRef({ x: 0, y: 0 });
 
    const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
        const target = event.target as HTMLElement;
        if (target.closest('button, input, select, a')) return;
        const panel = document.getElementById('ai-floating-panel');
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        offset.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        panel.style.left = `${rect.left}px`;
        panel.style.top = `${rect.top}px`;
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
        try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
            // The pointer may already be released; the drag itself still works.
        }
        setDragging(true);
    };
 
    const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
        if (!dragging) return;
        const panel = document.getElementById('ai-floating-panel');
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        const max_left = Math.max(8, window.innerWidth - rect.width - 8);
        const max_top = Math.max(8, window.innerHeight - rect.height - 8);
        const left = Math.min(max_left, Math.max(8, event.clientX - offset.current.x));
        const top = Math.min(max_top, Math.max(8, event.clientY - offset.current.y));
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
    };
 
    const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
        try {
            event.currentTarget.releasePointerCapture?.(event.pointerId);
        } catch {
            // Nothing was captured (synthetic or already lost pointer).
        }
        setDragging(false);
    };
 
    return { dragging, onPointerDown, onPointerMove, onPointerUp };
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
 
const FocusMarketSelect = ({ state, disabled }: { state: ScanState; disabled?: boolean }) => {
    const options = state.markets.filter(market => marketInScope(market.symbol, state.market_scope));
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
 
const MarketScopeField = ({ state }: { state: ScanState }) => (
    <label className='da-field'>
        <span className='da-label'>{localize('MARKET SCOPE')}</span>
        <select
            value={state.market_scope}
            onChange={event => scanAnalyser.setMarketScope(event.target.value as MarketScope)}
            disabled={state.scanning || state.bot.status === 'running' || state.bot.status === 'starting'}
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
    </label>
);
 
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
}: {
    checked: boolean;
    onChange: (next: boolean) => void;
    label: string;
    testid: string;
    hint: string;
}) => (
    <div className='da-switch-row'>
        <button
            type='button'
            role='switch'
            aria-checked={checked}
            className={clsx('da-switch', { 'is-on': checked })}
            onClick={() => onChange(!checked)}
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
 
const LiveTradingField = ({ state }: { state: ScanState }) => {
    const on = state.risk.live_execution;
    const demo = state.demo?.is_virtual !== false;
    return (
        <Switch
            checked={on}
            onChange={enabled => scanAnalyser.setRisk({ live_execution: enabled })}
            label={localize('LIVE TRADING')}
            testid='live-trading-switch'
            hint={
                demo
                    ? localize('Off. This is a demo account; the switch only matters after you switch to a real account.')
                    : on
                      ? localize('On: RUN BOT places real-money trades on this account. Turn it off to block live execution.')
                      : localize('Off: real-account execution is blocked. Turn it on to allow real-money trades.')
            }
        />
    );
};
 
const EntryDigitField = ({ state }: { state: ScanState }) => {
    const on = state.risk.use_entry_digit;
    return (
        <Switch
            checked={on}
            onChange={enabled => scanAnalyser.setRisk({ use_entry_digit: enabled })}
            label={localize('USE ENTRY DIGIT')}
            testid='entry-digit-toggle'
            hint={
                on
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
                onChange={enabled => scanAnalyser.setRisk({ martingale: enabled ? 2 : 1, ...(enabled ? {} : { martingale_after_losses: 0 }) })}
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
                        hint={localize('0 starts on the first loss; N waits for N consecutive losses before multiplying.')}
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
    if (family === 'DIGITMATCH') return `${localize('Matches')} · ${localize('all digits')}`;
    return `${localize('Differs')} · ${localize('all digits')}`;
};
 
const AnalysisMethodField = ({ state }: { state: ScanState }) => (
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
        </select>
    </label>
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
                        </select>
                    </label>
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
                    const every_digit = family === 'DIGITMATCH' || family === 'DIGITDIFF' || value === 'all';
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
                                    {localize('all digits')}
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
                    <LiveTradingField state={state} />
                    <RescanFields state={state} />
                    <SafetyFields state={state} />
                </section>
            )}
        </>
    );
};
 
const DashboardView = ({ state }: { state: ScanState }) => {
    const blocked = state.scanning;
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
            <DigitTargets state={state} />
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
 
            {state.error && <div className='da-banner'>{state.error}</div>}
 
            <div className='da-statusline' data-testid='feed-status'>
                <span className='da-dot da-dot--live' aria-hidden='true' />
                {streamLine(state)}
            </div>
            <p className='da-note'>
                {localize(
                    'Demo is the default execution mode. Real accounts trade only while live trading is on. No outcome is guaranteed; every signal is an estimate from live ticks.'
                )}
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
            <LiveTradingField state={state} />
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
                {starting
                    ? localize('STARTING…')
                    : state.demo?.is_virtual === false
                      ? state.risk.live_execution
                          ? localize('RUN BOT · LIVE')
                          : localize('RUN BOT · LIVE OFF')
                      : localize('RUN BOT · DEMO')}
            </button>
            {best && (
                <p className='da-note' data-testid='entry-gate-note'>
                    {state.risk.use_entry_digit ? (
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
                                    {localize('Rule entry gate: the bot scans for this digit once, then trades the segment.')}
                                </>
                            ) : null}
                        </>
                    ) : (
                        localize('Entry digit off: the bot buys as soon as the signal is live, without waiting for a digit.')
                    )}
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
 
/** The verdict the user sees: data problems first, then the signal grade. */
const resultStatusLabel = (state: ScanState): string => {
    const result = state.result;
    if (!result) return localize('NO VALID SIGNAL');
    if (result.status === 'NO_LIVE_DATA') return localize('MARKET DATA UNAVAILABLE');
    if (result.status === 'INSUFFICIENT_DATA') return localize('INSUFFICIENT DATA');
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
                    {pct(evidence.threshold)}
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
 
    return (
        <div className='da-flow' data-view='results'>
            <span className='da-eyebrow' data-testid='result-status'>
                {resultStatusLabel(state)}
            </span>
            <h3 className='da-heading'>{localize('AI SIGNAL')}</h3>
 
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
                    {state.risk.use_entry_digit ? (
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
                            hint={localize('barrier') + ` ${best.target}`}
                        />
                        <Metric
                            label={localize('ENTRY DIGIT')}
                            value={state.risk.use_entry_digit ? best.entry_digit : localize('Off')}
                            hint={
                                state.risk.use_entry_digit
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
                            {state.risk.use_entry_digit
                                ? `${localize('last digit is')} ${best.entry_digit} ${localize('before each purchase')}`
                                : localize('off · buys without waiting for a digit')}
                        </span>
                        <span data-testid='signal-timing-duration'>
                            {localize('Duration')}: {duration} {localize('ticks')} ·{' '}
                            {state.risk.duration_mode === 'auto' ? localize('AI-suggested') : localize('manual')}
                        </span>
                        {state.risk.use_entry_digit && best.contract === 'DIGITDIFF' && best.entry_support ? (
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
                                    {best.symbol} · {best.contract} {best.target}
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
                                    state.risk.use_entry_digit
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
 
export const AnalyserWorkspace = ({ onClose, onMinimize }: { onClose?: () => void; onMinimize?: () => void }) => {
    const state = useScanAnalyser();
    const [chat_open, set_chat_open] = useState(false);
    const drag = usePanelDrag();
 
    useEffect(() => {
        scanAnalyser.refreshAccount();
    }, []);
 
    useEffect(() => {
        if (state.view !== 'dashboard') return;
        void scanAnalyser.loadMarkets();
    }, [state.view]);
 
    useEffect(() => {
        if (state.view !== 'results') return;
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
    }, [state.view]);
 
    useEffect(() => {
        if (state.view !== 'running') return;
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
 
            <div className='da__body' key={state.view}>
                {state.view === 'dashboard' && <DashboardView state={state} />}
                {state.view === 'scanning' && <ScanningView state={state} />}
                {state.view === 'results' && <ResultsView state={state} />}
                {state.view === 'running' && <RunningView state={state} />}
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
 