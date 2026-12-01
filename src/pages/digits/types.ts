export type ActiveSymbol = {
    exchange_is_open: number;
    is_trading_suspended: number;
    market: string;
    market_display_name?: string;
    pip_size: number;
    subgroup: string;
    subgroup_display_name?: string;
    submarket: string;
    submarket_display_name?: string;
    trade_count: number;
    underlying_symbol: string;
    underlying_symbol_name: string;
    underlying_symbol_type: string;
};

export type Tick = {
    ask: number;
    bid: number;
    epoch: number;
    id: string;
    pip_size: number;
    quote: number;
    symbol: string;
};

export type ContractInfo = {
    barriers: number;
    contract_category: string;
    contract_type: string;
    default_stake: number;
    expiry_type: string;
    last_digit_range: number[];
    market: string;
    max_contract_duration: string;
    min_contract_duration: string;
    sentiment: string;
    submarket: string;
    underlying_symbol: string;
};

export type DurationLimits = {
    min: number;
    max: number;
    unit: string;
};

export type ProposalInfo = {
    id: string;
    askPrice: number;
    payout: number;
    longcode: string;
};

export type BuyResult = {
    contractId: number;
    buyPrice: number;
    payout: number;
    balanceAfter: number;
};

export type ContractMode = 'DIGITMATCH' | 'DIGITDIFF' | 'DIGITOVER' | 'DIGITUNDER' | 'DIGITEVEN' | 'DIGITODD';

export type TradeType = 'matches-differs' | 'over-under' | 'even-odd';

export type DigitStats = {
    counts: number[];
    percentages: number[];
    totalTicks: number;
};
