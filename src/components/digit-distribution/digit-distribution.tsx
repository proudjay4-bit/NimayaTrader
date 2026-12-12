import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import clsx from 'clsx';
import { observer } from 'mobx-react-lite';
import { useFloatingPanelDrag } from '@/components/floating-panel/use-floating-panel-drag';
import { useStore } from '@/hooks/useStore';
import {
    digitDistribution,
    TICK_COUNT_OPTIONS,
} from '@/services/digit-distribution/controller';
import { LabelPairedChevronDownSmRegularIcon, LabelPairedXmarkSmRegularIcon } from '@deriv/quill-icons/LabelPaired';
import { localize } from '@deriv-com/translations';
import './digit-distribution.scss';

const PANEL_ID = 'digit-distribution-panel';
const DEFAULT_WIDTH = 350;
const DEFAULT_HEIGHT = 360;
const MIN_WIDTH = 330;
const MIN_HEIGHT = 300;

const formatPct = (value: number) => `${value.toFixed(1)}%`;

const readWorkspaceSymbol = (): string => {
    const workspace = (window as any).Blockly?.derivWorkspace;
    if (!workspace) return '';
    const block = workspace.getAllBlocks?.().find((item: any) => item.type === 'trade_definition_market');
    const symbol = block?.getFieldValue?.('SYMBOL_LIST');
    return typeof symbol === 'string' ? symbol : '';
};

const DigitDistribution = observer(() => {
    const { dashboard } = useStore() ?? {};
    const is_open = dashboard?.is_digit_distribution_open === true;
    const state = useSyncExternalStore(digitDistribution.subscribe, digitDistribution.getState);
    const drag = useFloatingPanelDrag(PANEL_ID, is_open, false);
    const [size, setSize] = useState({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
    const resize_ref = useRef<{ x: number; y: number; width: number; height: number } | null>(null);

    useEffect(() => {
        if (!is_open) return;
        setSize({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
        digitDistribution.open();
        return () => digitDistribution.close();
    }, [is_open]);

    // The panel has no market picker of its own: it follows the market block in
    // the bot workspace and reloads its history whenever that market changes.
    useEffect(() => {
        if (!is_open) return;
        let disposed = false;
        let workspace: any = null;
        let retry: number | undefined;

        const applySymbol = () => {
            if (disposed) return;
            if (!workspace) {
                workspace = (window as any).Blockly?.derivWorkspace ?? null;
                if (!workspace) {
                    retry = window.setTimeout(applySymbol, 500);
                    return;
                }
                workspace.addChangeListener?.(handleChange);
            }
            const symbol = readWorkspaceSymbol();
            if (symbol) digitDistribution.setSymbol(symbol);
        };

        function handleChange(event: any) {
            if (event?.isUiEvent) return;
            const symbol = readWorkspaceSymbol();
            if (symbol) digitDistribution.setSymbol(symbol);
        }

        applySymbol();
        return () => {
            disposed = true;
            if (retry) window.clearTimeout(retry);
            workspace?.removeChangeListener?.(handleChange);
        };
    }, [is_open]);

    const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
        resize_ref.current = {
            x: event.clientX,
            y: event.clientY,
            width: size.width,
            height: size.height,
        };
        const move = (move_event: PointerEvent) => {
            const start = resize_ref.current;
            if (!start) return;
            setSize({
                width: Math.min(
                    Math.max(MIN_WIDTH, start.width + move_event.clientX - start.x),
                    window.innerWidth - 16
                ),
                height: Math.min(
                    Math.max(MIN_HEIGHT, start.height + move_event.clientY - start.y),
                    window.innerHeight - 16
                ),
            });
        };
        const up = () => {
            resize_ref.current = null;
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    if (!is_open) return null;

    const loading = state.status === 'loading' || state.status === 'idle';
    const price_body = state.price ? state.price.slice(0, -1) : '';
    const price_last = state.price ? state.price.slice(-1) : '';
    const bars = [
        { left: 'EVEN', left_pct: state.even_pct, right: 'ODD', right_pct: state.odd_pct },
        { left: 'RISE', left_pct: state.rise_pct, right: 'FALL', right_pct: state.fall_pct },
        { left: 'OVER 4', left_pct: state.over_pct, right: 'UNDER 5', right_pct: state.under_pct },
    ];

    return (
        <aside
            id={PANEL_ID}
            className='digit-distribution'
            style={{ width: size.width, height: size.height }}
            role='dialog'
            aria-label={localize('Digit Distribution')}
            data-testid='digit-distribution-panel'
        >
            <header
                className={clsx('digit-distribution__header', {
                    'digit-distribution__header--dragging': drag.dragging,
                })}
                onPointerDown={drag.onPointerDown}
                onPointerMove={drag.onPointerMove}
                onPointerUp={drag.onPointerUp}
                onPointerCancel={drag.onPointerCancel}
            >
                <div className='digit-distribution__heading'>
                    <span className='digit-distribution__eyebrow'>{localize('LIVE ANALYSIS')}</span>
                    <span className='digit-distribution__title'>{localize('Digit Distribution')}</span>
                </div>
                <div className='digit-distribution__tools'>
                    <div className='digit-distribution__ticks' data-no-drag>
                        <span className='digit-distribution__ticks-label'>{localize('TICKS')}</span>
                        <span className='digit-distribution__ticks-control'>
                            <select
                                value={state.count}
                                onChange={event => digitDistribution.setCount(Number(event.target.value))}
                                aria-label={localize('Ticks to analyse')}
                            >
                                {TICK_COUNT_OPTIONS.map(option => (
                                    <option key={option} value={option}>
                                        {option}
                                    </option>
                                ))}
                            </select>
                            <LabelPairedChevronDownSmRegularIcon className='digit-distribution__ticks-chevron' />
                        </span>
                    </div>
                    <button
                        type='button'
                        className='digit-distribution__close'
                        onClick={() => dashboard?.setDigitDistributionOpen(false)}
                        aria-label={localize('Close digit distribution')}
                        data-testid='digit-distribution-close'
                    >
                        <LabelPairedXmarkSmRegularIcon />
                    </button>
                </div>
            </header>

            <div className='digit-distribution__body'>
                <div className='digit-distribution__top'>
                    <div className='digit-distribution__market'>
                        <span className='digit-distribution__market-label'>{localize('SELECTED MARKET')}</span>
                        <span className='digit-distribution__market-name' title={state.market_name ?? undefined}>
                            {state.market_name || state.symbol || localize('Waiting for the bot market…')}
                        </span>
                        <span className='digit-distribution__market-symbol'>{state.symbol ?? ''}</span>
                    </div>
                    <div className='digit-distribution__price'>
                        <span className='digit-distribution__price-label'>{localize('CURRENT PRICE')}</span>
                        <span className='digit-distribution__price-value'>
                            {price_body ? (
                                <>
                                    {price_body}
                                    <span className='digit-distribution__price-last'>{price_last}</span>
                                </>
                            ) : (
                                '\u2014\u2014'
                            )}
                        </span>
                    </div>
                </div>

                {state.status === 'loading' && (
                    <div className='digit-distribution__message'>
                        {localize('Loading the last {{ count }} digits for the selected market…', {
                            count: state.count,
                        })}
                    </div>
                )}
                {state.status === 'idle' && (
                    <div className='digit-distribution__message'>
                        {localize('Waiting for the bot market to become available…')}
                    </div>
                )}
                {state.status === 'error' && (
                    <div className='digit-distribution__message digit-distribution__message--error'>
                        {localize('Live ticks could not be loaded for this market.')}
                        {state.error ? <small>{state.error}</small> : null}
                    </div>
                )}

                {!loading && state.status === 'ready' && (
                    <>
                        <div className='digit-distribution__digits'>
                            {state.percentages.map((percentage, digit) => {
                                const is_latest = state.last_digit === digit;
                                const is_hot = state.hot === digit;
                                const is_cold = state.cold === digit;
                                return (
                                    <div
                                        key={digit}
                                        className={clsx('digit-distribution__coin', {
                                            'digit-distribution__coin--latest': is_latest,
                                        })}
                                    >
                                        <div className='digit-distribution__coin-circle'>
                                            <span className='digit-distribution__coin-digit'>{digit}</span>
                                            <span className='digit-distribution__coin-pct'>
                                                {formatPct(percentage)}
                                            </span>
                                            {(is_hot || is_cold) && (
                                                <svg
                                                    className='digit-distribution__coin-arc'
                                                    viewBox='0 0 100 100'
                                                    aria-hidden='true'
                                                >
                                                    <circle
                                                        cx='50'
                                                        cy='50'
                                                        r='48'
                                                        pathLength={100}
                                                        fill='none'
                                                        stroke={is_hot ? '#1ec9a4' : '#f26a5a'}
                                                        strokeWidth='5'
                                                        strokeLinecap='round'
                                                        strokeDasharray='50 100'
                                                        transform='rotate(-90 50 50)'
                                                    />
                                                </svg>
                                            )}
                                        </div>
                                        {is_latest && (
                                            <span className='digit-distribution__coin-pointer' aria-hidden='true' />
                                        )}
                                    </div>
                                );
                            })}
                        </div>

                        <div className='digit-distribution__chips'>
                            {state.last_10.map((digit, index) => (
                                <span
                                    key={`${index}-${digit}`}
                                    className={clsx('digit-distribution__chip', {
                                        'digit-distribution__chip--even': digit % 2 === 0,
                                        'digit-distribution__chip--odd': digit % 2 === 1,
                                        'digit-distribution__chip--latest': index === state.last_10.length - 1,
                                    })}
                                >
                                    {digit}
                                </span>
                            ))}
                        </div>

                        <div className='digit-distribution__bars'>
                            {bars.map(bar => (
                                <div className='digit-distribution__bar' key={bar.left}>
                                    <div className='digit-distribution__bar-labels'>
                                        <span className='digit-distribution__bar-left'>
                                            {localize(bar.left)} {formatPct(bar.left_pct)}
                                        </span>
                                        <span className='digit-distribution__bar-right'>
                                            {localize(bar.right)} {formatPct(bar.right_pct)}
                                        </span>
                                    </div>
                                    <div className='digit-distribution__bar-track'>
                                        <span
                                            className='digit-distribution__bar-fill digit-distribution__bar-fill--positive'
                                            style={{ width: `${bar.left_pct}%` }}
                                        />
                                        <span className='digit-distribution__bar-divider' />
                                        <span className='digit-distribution__bar-fill digit-distribution__bar-fill--negative' />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </>
                )}
            </div>

            <div
                className='digit-distribution__resize'
                role='separator'
                aria-label={localize('Resize panel')}
                onPointerDown={startResize}
            >
                <svg viewBox='0 0 16 16' aria-hidden='true'>
                    <path d='M3.5 12.5 12.5 3.5' stroke='#17c9a5' strokeWidth='2' strokeLinecap='round' />
                    <path d='M9 14.5 14.5 9' stroke='#f2573d' strokeWidth='2' strokeLinecap='round' />
                </svg>
            </div>
        </aside>
    );
});

export default DigitDistribution;
