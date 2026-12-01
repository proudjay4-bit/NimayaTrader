import type { ActiveSymbol } from '../types';

const DEFAULT_SYMBOL = '1HZ100V';

const isOpen = (symbol: ActiveSymbol) => symbol.exchange_is_open === 1;

/**
 * Mirrors the chart's default-symbol priority: an explicitly requested symbol,
 * then the user's chart favorites, then Volatility 100 (1s).
 */
export const pickDefaultSymbol = (symbols: ActiveSymbol[]): ActiveSymbol => {
    if (!symbols.length) throw new Error('No active symbols available');

    try {
        const favorites = JSON.parse(localStorage.getItem('cq-favorites') ?? '{}')?.['chartTitle&Comparison'];
        if (Array.isArray(favorites)) {
            for (const favorite of favorites) {
                const match = symbols.find(symbol => symbol.underlying_symbol === favorite && isOpen(symbol));
                if (match) return match;
            }
        }
    } catch {
        /* malformed favorites entry - fall through to the defaults */
    }

    return (
        symbols.find(symbol => symbol.underlying_symbol === DEFAULT_SYMBOL && isOpen(symbol)) ??
        symbols.find(symbol => symbol.submarket === 'random_index' && isOpen(symbol)) ??
        symbols.find(symbol => symbol.submarket === 'major_pairs' && isOpen(symbol)) ??
        symbols.find(symbol => symbol.submarket === 'major_pairs') ??
        symbols[0]
    );
};
