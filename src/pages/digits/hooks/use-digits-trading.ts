import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { CONTRACT_MODE_OPTIONS, isDigitMode } from '../lib/contract-modes';
import { computeDigitStats, getLastDigit, pipSizeFromPip } from '../lib/digit-stats';
import { pickDefaultSymbol } from '../lib/pick-default-symbol';
import type {
    ActiveSymbol,
    BuyResult,
    ContractInfo,
    ContractMode,
    DigitStats,
    DurationLimits,
    ProposalInfo,
    Tick,
    TradeType,
} from '../types';

const CONTRACT_TYPES: string[] = ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER', 'DIGITEVEN', 'DIGITODD'];
const TICK_COUNT = 1000;

/** The slice of DerivAPIBasic the digits page talks to. */
type TDigitsApi = {
    send: (payload: Record<string, unknown>) => Promise<any>;
    onMessage: () => {
        subscribe: (callback: (message: { data: Record<string, any> }) => void) => { unsubscribe: () => void };
    };
};

const errorMessage = (error: unknown): string => {
    const api_error = (error as { error?: { message?: string } })?.error?.message;
    if (api_error) return api_error;
    if (error instanceof Error) return error.message;
    return 'Unexpected error occurred. Please try again.';
};

export const useDigitsTrading = ({ currency }: { currency: string }) => {
    const { connectionStatus, isAuthorized } = useApiBase();
    const isConnected = connectionStatus === CONNECTION_STATUS.OPENED && Boolean(api_base.api);
    const api = (isConnected ? api_base.api : null) as unknown as TDigitsApi | null;

    const [symbols, setSymbols] = useState<ActiveSymbol[]>([]);
    const [activeSymbol, setActiveSymbol] = useState<ActiveSymbol | null>(null);
    const [symbolsLoading, setSymbolsLoading] = useState(true);
    const [contractsAvailable, setContractsAvailable] = useState(false);
    const [durationLimits, setDurationLimits] = useState<DurationLimits>({ min: 1, max: 10, unit: 't' });

    const [currentTick, setCurrentTick] = useState<Tick | null>(null);
    const [prices, setPrices] = useState<number[]>([]);
    const [pipSize, setPipSize] = useState(2);
    const prices_ref = useRef<number[]>([]);

    const [tradeType, setTradeTypeRaw] = useState<TradeType>('matches-differs');
    const [contractMode, setContractMode] = useState<ContractMode>('DIGITMATCH');
    const [selectedDigit, setSelectedDigit] = useState(5);
    const [stake, setStake] = useState('10');
    const [duration, setDuration] = useState(5);
    const [tickDirection, setTickDirection] = useState<'up' | 'down' | null>(null);

    const [proposals, setProposals] = useState<Partial<Record<ContractMode, ProposalInfo>>>({});
    const [buyingMode, setBuyingMode] = useState<ContractMode | null>(null);
    const [buyResult, setBuyResult] = useState<BuyResult | null>(null);
    const [buyError, setBuyError] = useState<string | null>(null);

    const setTradeType = useCallback((type: TradeType) => {
        setTradeTypeRaw(type);
        setContractMode(type === 'matches-differs' ? 'DIGITMATCH' : type === 'over-under' ? 'DIGITOVER' : 'DIGITEVEN');
    }, []);

    const selectSymbol = useCallback((underlying_symbol: string) => {
        setActiveSymbol(previous => {
            if (previous?.underlying_symbol === underlying_symbol) return previous;
            return symbols.find(symbol => symbol.underlying_symbol === underlying_symbol) ?? previous;
        });
    }, [symbols]);

    // Symbol list comes from the app's connection, filtered to digit contracts.
    useEffect(() => {
        if (!api) return;
        let disposed = false;

        setSymbolsLoading(true);
        api.send({ active_symbols: 'full', contract_type: CONTRACT_TYPES })
            .then(response => {
                if (disposed) return;
                const all = (response?.active_symbols ?? []) as ActiveSymbol[];
                if (!all.length) return;
                setSymbols(all);
                setActiveSymbol(previous => previous ?? pickDefaultSymbol(all));
            })
            .catch(() => {})
            .finally(() => {
                if (!disposed) setSymbolsLoading(false);
            });

        return () => {
            disposed = true;
        };
    }, [api]);

    // Duration limits and digit-contract availability for the chosen symbol.
    useEffect(() => {
        if (!api || !activeSymbol) return;
        let disposed = false;

        api.send({ contracts_for: activeSymbol.underlying_symbol })
            .then(response => {
                if (disposed) return;
                const available = (response?.contracts_for?.available ?? []) as ContractInfo[];
                const digit_contracts = available.filter(contract => CONTRACT_TYPES.includes(contract.contract_type));
                setContractsAvailable(digit_contracts.length > 0);

                const contract = digit_contracts[0];
                if (!contract) return;

                const min = parseInt(contract.min_contract_duration, 10) || 1;
                const max = parseInt(contract.max_contract_duration, 10) || 10;
                const unit = contract.min_contract_duration.replace(/^\d+/, '') || 't';
                setDurationLimits({ min, max, unit });
                setDuration(previous => Math.min(Math.max(previous, min), max));
            })
            .catch(() => {});

        return () => {
            disposed = true;
        };
    }, [api, activeSymbol]);

    // Tick history plus the live tick stream for the chosen symbol.
    useEffect(() => {
        if (!api || !activeSymbol) return;
        let disposed = false;
        let subscription_id: string | null = null;

        const symbol = activeSymbol.underlying_symbol;
        prices_ref.current = [];
        setPrices([]);
        setCurrentTick(null);
        setTickDirection(null);
        setPipSize(pipSizeFromPip(activeSymbol.pip_size));

        api.send({ ticks_history: symbol, end: 'latest', start: 1, count: TICK_COUNT, style: 'ticks' })
            .then(response => {
                if (disposed) return;
                prices_ref.current = (response?.history?.prices ?? []) as number[];
                setPrices([...prices_ref.current]);
                return api.send({ ticks: symbol, subscribe: 1 });
            })
            .then(response => {
                if (!response) return;
                subscription_id = response?.subscription?.id ?? response?.tick?.id ?? null;
                if (disposed && subscription_id) {
                    api.send({ forget: subscription_id }).catch(() => {});
                }
            })
            // AlreadySubscribed (e.g. a running bot owns the stream) is fine: the
            // listener below still receives that symbol's ticks.
            .catch(() => {});

        const listener = api.onMessage().subscribe(({ data }) => {
            if (disposed) return;
            const tick = data?.tick as Tick | undefined;
            if (data?.msg_type !== 'tick' || !tick || tick.symbol !== symbol) return;

            const previous_quote = prices_ref.current[prices_ref.current.length - 1];
            if (typeof previous_quote === 'number' && tick.quote !== previous_quote) {
                setTickDirection(tick.quote > previous_quote ? 'up' : 'down');
            }

            setCurrentTick(tick);
            if (tick.pip_size) setPipSize(tick.pip_size);

            prices_ref.current = [...prices_ref.current, tick.quote];
            if (prices_ref.current.length > TICK_COUNT) prices_ref.current = prices_ref.current.slice(-TICK_COUNT);
            setPrices([...prices_ref.current]);
        });

        return () => {
            disposed = true;
            listener.unsubscribe();
            if (subscription_id) api.send({ forget: subscription_id }).catch(() => {});
        };
    }, [api, activeSymbol]);

    // Both sides of the selected trade type are quoted so the two action
    // buttons can show their payout at the same time.
    const proposal_requests = useMemo(() => {
        if (!isAuthorized || !activeSymbol) return [];
        const amount = parseFloat(stake);
        if (!amount || amount <= 0) return [];

        return CONTRACT_MODE_OPTIONS[tradeType].map(({ value: mode }) => ({
            mode,
            payload: {
                proposal: 1,
                amount,
                basis: 'stake',
                contract_type: mode,
                currency,
                underlying_symbol: activeSymbol.underlying_symbol,
                duration,
                duration_unit: 't',
                ...(isDigitMode(mode) ? { barrier: selectedDigit } : {}),
            } as Record<string, unknown>,
        }));
    }, [isAuthorized, activeSymbol, stake, tradeType, currency, duration, selectedDigit]);

    // Live payouts for the current selection. Suspended while a buy is in
    // flight, which also drops the consumed proposals.
    useEffect(() => {
        setProposals({});
        if (!api || !proposal_requests.length || buyingMode) return;

        let cancelled = false;
        const subscription_modes = new Map<string, ContractMode>();
        const subscription_ids: string[] = [];

        const apply = (mode: ContractMode, data: Record<string, any>) => {
            const response = data?.proposal;
            if (!response) return;
            setProposals(previous => ({
                ...previous,
                [mode]: {
                    id: response.id,
                    askPrice: Number(response.ask_price),
                    payout: Number(response.payout),
                    longcode: response.longcode,
                },
            }));
        };

        proposal_requests.forEach(({ mode, payload }) => {
            api.send({ ...payload, subscribe: 1 })
                .then(response => {
                    const subscription_id = response?.subscription?.id ?? null;
                    if (subscription_id) {
                        subscription_modes.set(subscription_id, mode);
                        subscription_ids.push(subscription_id);
                    }
                    if (cancelled) {
                        if (subscription_id) api.send({ forget: subscription_id }).catch(() => {});
                        return;
                    }
                    apply(mode, response);
                })
                .catch(() => {});
        });

        // Other parts of the app (e.g. quick strategy) also stream proposals, so
        // only this request's subscriptions are applied.
        const listener = api.onMessage().subscribe(({ data }) => {
            if (cancelled || data?.msg_type !== 'proposal') return;
            const mode = subscription_modes.get(data?.subscription?.id);
            if (mode) apply(mode, data);
        });

        return () => {
            cancelled = true;
            listener.unsubscribe();
            setProposals({});
            subscription_ids.forEach(id => api.send({ forget: id }).catch(() => {}));
        };
    }, [api, proposal_requests, buyingMode]);

    const buyContract = useCallback(
        async (mode: ContractMode) => {
            const proposal = proposals[mode];
            if (!api || !proposal) return;

            setContractMode(mode);
            setBuyingMode(mode);
            setBuyError(null);
            setBuyResult(null);

            try {
                const response = await api.send({ buy: proposal.id, price: String(proposal.askPrice) });
                if (response?.buy) {
                    setBuyResult({
                        contractId: response.buy.contract_id,
                        buyPrice: Number(response.buy.buy_price),
                        payout: Number(response.buy.payout),
                        balanceAfter: Number(response.buy.balance_after),
                    });
                }
            } catch (error) {
                setBuyError(errorMessage(error));
            } finally {
                setBuyingMode(null);
            }
        },
        [api, proposals]
    );

    const clearBuyResult = useCallback(() => {
        setBuyResult(null);
        setBuyError(null);
    }, []);

    const digitStats: DigitStats = useMemo(() => computeDigitStats(prices, pipSize), [prices, pipSize]);
    const lastDigit = useMemo(
        () =>
            currentTick
                ? getLastDigit(currentTick.quote, pipSize)
                : prices.length
                  ? getLastDigit(prices[prices.length - 1], pipSize)
                  : null,
        [currentTick, prices, pipSize]
    );

    return {
        isConnected,
        isAuthorized,
        isLoading: !isConnected || symbolsLoading,
        contractsAvailable,
        symbols,
        activeSymbol,
        selectSymbol,
        currentTick,
        lastDigit,
        digitStats,
        pipSize,
        tickDirection,
        tradeType,
        setTradeType,
        contractMode,
        setContractMode,
        selectedDigit,
        setSelectedDigit,
        stake,
        setStake,
        duration,
        setDuration,
        durationLimits,
        proposals,
        isProposalLoading: proposal_requests.length > 0 && Object.keys(proposals).length < proposal_requests.length,
        buyContract,
        buyingMode,
        buyResult,
        buyError,
        clearBuyResult,
    };
};

export type TDigitsTrading = ReturnType<typeof useDigitsTrading>;
