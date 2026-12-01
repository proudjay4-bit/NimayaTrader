import { useEffect } from 'react';
import classNames from 'classnames';
import {
    LabelPairedChartMixedMdRegularIcon,
    LabelPairedChevronLeftCaptionRegularIcon,
    LabelPairedChevronRightCaptionRegularIcon,
} from '@deriv/quill-icons/LabelPaired';
import { CONTRACT_MODE_OPTIONS, isDigitMode, TRADE_TYPE_LABELS, TRADE_TYPE_ORDER } from '../lib/contract-modes';
import type { BuyResult, ContractMode, DurationLimits, ProposalInfo, TradeType } from '../types';

type TTradePanel = {
    tradeType: TradeType;
    onTradeTypeChange: (tradeType: TradeType) => void;
    contractMode: ContractMode;
    proposals: Partial<Record<ContractMode, ProposalInfo>>;
    selectedDigit: number;
    isConnected: boolean;
    isAuthenticated: boolean;
    currency: string;
    stake: string;
    onStakeChange: (value: string) => void;
    duration: number;
    onDurationChange: (value: number) => void;
    durationLimits: DurationLimits;
    onBuy: (mode: ContractMode) => void;
    buyingMode: ContractMode | null;
    buyResult: BuyResult | null;
    buyError: string | null;
    onClearBuyResult: () => void;
};

export const TradePanel = ({
    tradeType,
    onTradeTypeChange,
    contractMode,
    proposals,
    selectedDigit,
    isConnected,
    isAuthenticated,
    currency,
    stake,
    onStakeChange,
    duration,
    onDurationChange,
    durationLimits,
    onBuy,
    buyingMode,
    buyResult,
    buyError,
    onClearBuyResult,
}: TTradePanel) => {
    useEffect(() => {
        if (!buyResult && !buyError) return;
        const timer = setTimeout(onClearBuyResult, 6000);
        return () => clearTimeout(timer);
    }, [buyResult, buyError, onClearBuyResult]);

    const modes = CONTRACT_MODE_OPTIONS[tradeType];
    const needs_digit = isDigitMode(contractMode);
    const unit = durationLimits.unit === 't' ? (duration === 1 ? 'tick' : 'ticks') : durationLimits.unit;

    const shiftTradeType = (delta: number) => {
        const index = TRADE_TYPE_ORDER.indexOf(tradeType);
        const next = (index + delta + TRADE_TYPE_ORDER.length) % TRADE_TYPE_ORDER.length;
        onTradeTypeChange(TRADE_TYPE_ORDER[next]);
    };

    return (
        <section className='digit-panel'>
            <div className='digit-panel__type'>
                <button
                    type='button'
                    className='digit-panel__arrow'
                    aria-label='Previous trade type'
                    onClick={() => shiftTradeType(-1)}
                >
                    <LabelPairedChevronLeftCaptionRegularIcon height='16px' width='16px' fill='var(--text-general)' />
                </button>

                <span className='digit-panel__type-icon' aria-hidden='true'>
                    <LabelPairedChartMixedMdRegularIcon height='20px' width='20px' fill='var(--text-general)' />
                </span>
                <span className='digit-panel__type-name'>{TRADE_TYPE_LABELS[tradeType]}</span>
                {needs_digit && <span className='digit-panel__digit'>digit: {selectedDigit}</span>}

                <button
                    type='button'
                    className='digit-panel__arrow'
                    aria-label='Next trade type'
                    onClick={() => shiftTradeType(1)}
                >
                    <LabelPairedChevronRightCaptionRegularIcon height='16px' width='16px' fill='var(--text-general)' />
                </button>
            </div>

            <div className='digit-panel__fields'>
                <label className='digit-panel__field'>
                    <span className='digit-panel__field-value'>
                        <input
                            className='digit-panel__input digit-panel__input--duration'
                            type='number'
                            inputMode='numeric'
                            min={durationLimits.min}
                            max={durationLimits.max}
                            step={1}
                            value={duration}
                            aria-label='Duration in ticks'
                            onChange={event => {
                                const value = parseInt(event.target.value, 10);
                                if (!Number.isNaN(value)) onDurationChange(value);
                            }}
                        />
                        <span className='digit-panel__unit'>{unit}</span>
                    </span>
                    <span className='digit-panel__field-label'>Duration</span>
                </label>

                <label className='digit-panel__field digit-panel__field--end'>
                    <span className='digit-panel__field-value'>
                        <input
                            className='digit-panel__input digit-panel__input--stake'
                            type='number'
                            inputMode='decimal'
                            min={0}
                            step='0.01'
                            value={stake}
                            aria-label={`Stake in ${currency}`}
                            onChange={event => onStakeChange(event.target.value)}
                            onKeyDown={event => {
                                if (['e', 'E', '+', '-'].includes(event.key)) event.preventDefault();
                            }}
                        />
                        <span className='digit-panel__unit'>{currency}</span>
                    </span>
                    <span className='digit-panel__field-label'>Stake</span>
                </label>
            </div>

            <div className='digit-panel__actions'>
                {modes.map(option => {
                    const proposal = proposals[option.value];
                    const is_buying = buyingMode === option.value;

                    return (
                        <button
                            key={option.value}
                            type='button'
                            className={classNames(
                                'digit-panel__action',
                                `digit-panel__action--${option.tone}`,
                                { 'digit-panel__action--active': option.value === contractMode }
                            )}
                            disabled={!isConnected || !isAuthenticated || !proposal || Boolean(buyingMode)}
                            onClick={() => onBuy(option.value)}
                        >
                            <span className='digit-panel__action-label'>
                                {is_buying ? 'Purchasing...' : option.label}
                            </span>
                            <span className='digit-panel__action-payoff'>
                                Payoff{' '}
                                <strong>{proposal ? `${proposal.payout.toFixed(2)} ${currency}` : '—'}</strong>
                            </span>
                        </button>
                    );
                })}
            </div>

            {buyResult && (
                <p className='digit-panel__alert digit-panel__alert--success'>
                    Contract purchased · Payout {buyResult.payout.toFixed(2)} {currency} · Balance{' '}
                    {buyResult.balanceAfter.toFixed(2)} {currency}
                </p>
            )}
            {buyError && <p className='digit-panel__alert digit-panel__alert--error'>{buyError}</p>}

            {!isAuthenticated && (
                <p className='digit-panel__hint'>Log in to place digit trades with your account balance.</p>
            )}
        </section>
    );
};
