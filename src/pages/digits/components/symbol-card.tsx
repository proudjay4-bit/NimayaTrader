import { useMemo } from 'react';
import classNames from 'classnames';
import { LabelPairedChartMixedMdRegularIcon, LabelPairedChevronDownMdRegularIcon } from '@deriv/quill-icons/LabelPaired';
import { getSubmarketDisplayName } from '../lib/submarket-display-names';
import type { ActiveSymbol } from '../types';

type TSymbolCard = {
    symbols: ActiveSymbol[];
    activeSymbol: ActiveSymbol | null;
    onSymbolChange: (symbol: string) => void;
    quote: number | null;
    pipSize: number;
    tickDirection: 'up' | 'down' | null;
    isConnected: boolean;
};

export const SymbolCard = ({
    symbols,
    activeSymbol,
    onSymbolChange,
    quote,
    pipSize,
    tickDirection,
    isConnected,
}: TSymbolCard) => {
    const groups = useMemo(() => {
        const by_submarket = new Map<string, { display_name: string; symbols: ActiveSymbol[] }>();
        for (const symbol of symbols) {
            const group = by_submarket.get(symbol.submarket);
            if (group) {
                group.symbols.push(symbol);
            } else {
                by_submarket.set(symbol.submarket, {
                    display_name: symbol.submarket_display_name || getSubmarketDisplayName(symbol.submarket),
                    symbols: [symbol],
                });
            }
        }
        return by_submarket;
    }, [symbols]);

    return (
        <div className='digit-symbol-card'>
            <span className='digit-symbol-card__icon' aria-hidden='true'>
                <LabelPairedChartMixedMdRegularIcon height='22px' width='22px' fill='var(--text-general)' />
            </span>

            <div className='digit-symbol-card__body'>
                <p className='digit-symbol-card__name'>
                    {activeSymbol?.underlying_symbol_name ?? 'Select a symbol'}
                </p>
                <p className='digit-symbol-card__quote'>
                    <span className='digit-symbol-card__price'>
                        {quote === null ? '—' : quote.toFixed(pipSize)}
                    </span>
                    {tickDirection && (
                        <span
                            className={classNames('digit-symbol-card__tick', {
                                'digit-symbol-card__tick--up': tickDirection === 'up',
                                'digit-symbol-card__tick--down': tickDirection === 'down',
                            })}
                            aria-label={tickDirection === 'up' ? 'Price moved up' : 'Price moved down'}
                        />
                    )}
                    <span
                        className={classNames('digit-symbol-card__status', {
                            'digit-symbol-card__status--live': isConnected,
                        })}
                    >
                        {isConnected ? 'Live' : 'Connecting'}
                    </span>
                </p>
            </div>

            <LabelPairedChevronDownMdRegularIcon
                className='digit-symbol-card__chevron'
                height='18px'
                width='18px'
                fill='var(--text-less-prominent)'
            />

            <select
                className='digit-symbol-card__select'
                aria-label='Select a symbol'
                value={activeSymbol?.underlying_symbol ?? ''}
                onChange={event => onSymbolChange(event.target.value)}
            >
                {!activeSymbol && <option value=''>Select a symbol</option>}
                {Array.from(groups.entries()).map(([submarket, group]) => (
                    <optgroup key={submarket} label={group.display_name}>
                        {group.symbols.map(symbol => (
                            <option key={symbol.underlying_symbol} value={symbol.underlying_symbol}>
                                {symbol.underlying_symbol_name}
                            </option>
                        ))}
                    </optgroup>
                ))}
            </select>
        </div>
    );
};
