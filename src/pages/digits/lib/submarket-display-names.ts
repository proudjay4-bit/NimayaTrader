/**
 * Fallback display names for `submarket` keys returned by the active_symbols
 * API. `submarket_display_name` is optional in the response and is missing for
 * some configurations, so the symbol picker groups would otherwise show raw
 * keys such as "random_index".
 *
 * Source: deriv-com/derivatives-charts src/config/displayNames.ts
 */
export const SUBMARKET_DISPLAY_NAMES: Record<string, string> = {
    major_pairs: 'Major Pairs',
    minor_pairs: 'Minor Pairs',
    exotic_pairs: 'Exotic Pairs',
    smart_fx: 'Smart FX',
    americas: 'American indices',
    asia_oceania: 'Asian indices',
    europe_africa: 'European indices',
    europe: 'European indices',
    americas_OTC: 'American indices',
    asia_oceania_OTC: 'Asian indices',
    europe_OTC: 'European indices',
    otc_index: 'OTC Indices',
    random_index: 'Continuous Indices',
    random_daily: 'Daily Reset Indices',
    crash_boom: 'Crash/Boom Indices',
    crash_index: 'Crash/Boom Indices',
    jump_index: 'Jump Indices',
    step_index: 'Step Indices',
    volatility_indices: 'Volatility Indices',
    range_break_indices: 'Range Break Indices',
    forex_basket: 'Forex Basket',
    commodity_basket: 'Commodities Basket',
    cryptocurrency_basket: 'Cryptocurrency Basket',
    energy_basket: 'Energy Basket',
    precious_metals: 'Precious Metals',
    base_metals: 'Base Metals',
    grains: 'Grains',
    soft_commodities: 'Soft Commodities',
    livestock: 'Livestock',
    crypto_usd: 'Cryptocurrencies',
    non_stable_coin: 'Cryptocurrencies',
    crypto_non_usd: 'Crypto/Non-USD',
    us_stocks: 'US Stocks',
    european_stocks: 'European Stocks',
    asian_stocks: 'Asian Stocks',
    metals: 'Metals',
};

const titleCase = (raw: string) =>
    raw
        .replace(/[_-]/g, ' ')
        .split(' ')
        .map(word => (word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : word))
        .join(' ')
        .trim();

export const getSubmarketDisplayName = (submarket: string): string =>
    SUBMARKET_DISPLAY_NAMES[submarket] ?? titleCase(submarket);
