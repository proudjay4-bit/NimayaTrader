import { api_base } from '@/external/bot-skeleton';
import { extractLastDigit, formatQuote, pipSizeFromPip } from '@/services/digit-analyser/digits';

export type DigitDistributionStatus = 'idle' | 'loading' | 'ready' | 'error';

export type DigitDistributionState = {
    status: DigitDistributionStatus;
    error: string | null;
    symbol: string | null;
    market_name: string | null;
    count: number;
    total: number;
    pip_size: number;
    price: string;
    digits: number[];
    last_digit: number | null;
    last_10: number[];
    per_digit: number[];
    percentages: number[];
    hot: number | null;
    cold: number | null;
    even_pct: number;
    odd_pct: number;
    rise_pct: number;
    fall_pct: number;
    over_pct: number;
    under_pct: number;
};

export const TICK_COUNT_OPTIONS = [100, 250, 500, 1000] as const;
export const DEFAULT_TICK_COUNT = 1000;

type MarketMeta = { symbol: string; name: string; pip_size: number };

type TickApi = {
    send: (payload: Record<string, unknown>) => Promise<any>;
    onMessage: () => {
        subscribe: (callback: (message: { data: Record<string, any> }) => void) => { unsubscribe: () => void };
    };
};

const apiOrNull = () => (api_base as unknown as { api?: TickApi }).api ?? null;

const initialState = (): DigitDistributionState => ({
    status: 'idle',
    error: null,
    symbol: null,
    market_name: null,
    count: DEFAULT_TICK_COUNT,
    total: 0,
    pip_size: 2,
    price: '',
    digits: [],
    last_digit: null,
    last_10: [],
    per_digit: new Array(10).fill(0),
    percentages: new Array(10).fill(0),
    hot: null,
    cold: null,
    even_pct: 0,
    odd_pct: 0,
    rise_pct: 0,
    fall_pct: 0,
    over_pct: 0,
    under_pct: 0,
});

const withTimeout = <T>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });

const errorText = (error: unknown): string => {
    const api_error = (error as { error?: { message?: string } })?.error;
    if (api_error?.message) return api_error.message;
    if (error instanceof Error) return error.message;
    return 'Unexpected error';
};

/**
 * Live digit distribution for the market selected inside the bot. It follows
 * the workspace symbol (not the digit analyser's own config) and keeps a
 * rolling window of the most recent ticks.
 */
export class DigitDistributionController {
    private state: DigitDistributionState = initialState();
    private listeners = new Set<() => void>();
    private api: TickApi | null = null;
    private message_subscription: { unsubscribe: () => void } | null = null;
    private tick_subscription_id: string | null = null;
    private tick_retry_timer: ReturnType<typeof setTimeout> | null = null;
    private meta = new Map<string, MarketMeta>();
    private meta_loaded = false;
    private meta_promise: Promise<void> | null = null;
    private quotes: number[] = [];
    private digits: number[] = [];
    private last_epoch = 0;
    private symbol: string | null = null;
    private count: number = DEFAULT_TICK_COUNT;
    private active = false;
    private load_token = 0;

    getState = (): DigitDistributionState => this.state;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    private set(partial: Partial<DigitDistributionState>) {
        this.state = { ...this.state, ...partial };
        this.listeners.forEach(listener => listener());
    }

    open() {
        this.active = true;
        this.symbol = null;
        this.useApi();
    }

    close() {
        this.active = false;
        this.load_token++;
        this.forgetTickStream();
        this.symbol = null;
        this.quotes = [];
        this.digits = [];
        this.last_epoch = 0;
        this.set({ ...initialState(), count: this.count });
    }

    setCount(count: number) {
        if (!Number.isFinite(count) || count <= 0) return;
        if (count === this.count) return;
        this.count = count;
        if (this.active && this.symbol) {
            void this.startLoad(this.symbol);
        } else {
            this.set({ count });
        }
    }

    setSymbol(symbol: string) {
        const next = String(symbol ?? '').trim();
        if (!next) return;
        if (!this.active) {
            this.symbol = next;
            this.set({ symbol: next, market_name: this.meta.get(next)?.name ?? null });
            return;
        }
        const same_symbol_still_loaded =
            next === this.symbol && (this.state.status === 'loading' || this.state.status === 'ready');
        if (same_symbol_still_loaded) return;
        this.symbol = next;
        void this.startLoad(next);
    }

    private useApi() {
        const api = apiOrNull();
        if (!api || this.api === api) return;
        this.message_subscription?.unsubscribe();
        this.api = api;
        this.message_subscription = api.onMessage().subscribe(({ data }) => this.handleMessage(data));
        this.meta.clear();
        this.meta_loaded = false;
        this.meta_promise = null;
    }

    private waitForApi(token: number): Promise<TickApi | null> {
        const ready = apiOrNull();
        if (ready) {
            this.useApi();
            return Promise.resolve(ready);
        }
        return new Promise(resolve => {
            let attempts = 0;
            const timer = setInterval(() => {
                attempts++;
                const api = apiOrNull();
                if (api) {
                    clearInterval(timer);
                    this.useApi();
                    resolve(api);
                    return;
                }
                if (attempts >= 40 || token !== this.load_token || !this.active) {
                    clearInterval(timer);
                    resolve(null);
                }
            }, 300);
        });
    }

    private async ensureMeta(api: TickApi) {
        if (this.meta_loaded) return;
        if (!this.meta_promise) {
            this.meta_promise = withTimeout(api.send({ active_symbols: 'full' }), 15000, 'active_symbols')
                .then(response => {
                    const symbols = (response?.active_symbols ?? []) as Record<string, any>[];
                    symbols.forEach(item => {
                        const symbol = String(item.underlying_symbol ?? '');
                        if (!symbol) return;
                        this.meta.set(symbol, {
                            symbol,
                            name: String(item.underlying_symbol_name ?? item.display_name ?? symbol),
                            pip_size: pipSizeFromPip(Number(item.pip_size)),
                        });
                    });
                    this.meta_loaded = this.meta.size > 0;
                })
                .catch(() => undefined)
                .finally(() => {
                    this.meta_promise = null;
                });
        }
        await this.meta_promise;
    }

    private async startLoad(symbol: string) {
        const token = ++this.load_token;
        this.forgetTickStream();
        this.quotes = [];
        this.digits = [];
        this.last_epoch = 0;
        this.set({
            ...initialState(),
            count: this.count,
            symbol,
            market_name: this.meta.get(symbol)?.name ?? null,
            status: 'loading',
        });

        const api = await this.waitForApi(token);
        if (!api || token !== this.load_token || !this.active) return;

        try {
            await this.ensureMeta(api);
            if (token !== this.load_token || !this.active) return;
            const meta = this.meta.get(symbol);
            const pip_size = meta?.pip_size ?? 2;

            const history = await withTimeout(
                api.send({ ticks_history: symbol, end: 'latest', start: 1, count: this.count, style: 'ticks' }),
                20000,
                'ticks_history'
            );
            if (token !== this.load_token || !this.active) return;

            const prices = (history?.history?.prices ?? []) as number[];
            const times = (history?.history?.times ?? []) as number[];
            const quotes = prices.map(price => Number(price)).filter(price => Number.isFinite(price));
            this.quotes = quotes.slice(-this.count);
            this.digits = this.quotes
                .map(quote => extractLastDigit(quote, pip_size))
                .filter((digit): digit is number => digit !== null);
            const last_time = Number(times[times.length - 1]);
            this.last_epoch = Number.isFinite(last_time) ? last_time : 0;

            this.set({
                ...this.computeState(this.quotes, this.digits, pip_size),
                status: 'ready',
                error: null,
                symbol,
                market_name: meta?.name ?? symbol,
            });
            this.subscribeTicks(api, symbol, token);
        } catch (error) {
            if (token !== this.load_token) return;
            this.set({
                status: 'error',
                symbol,
                market_name: this.meta.get(symbol)?.name ?? symbol,
                error: errorText(error),
            });
        }
    }

    private forgetTickStream() {
        if (this.tick_retry_timer) {
            clearTimeout(this.tick_retry_timer);
            this.tick_retry_timer = null;
        }
        if (this.tick_subscription_id && this.api) {
            this.api.send({ forget: this.tick_subscription_id }).catch(() => undefined);
        }
        this.tick_subscription_id = null;
    }

    private subscribeTicks(api: TickApi, symbol: string, token: number) {
        api.send({ ticks: symbol, subscribe: 1 })
            .then(response => {
                if (token !== this.load_token || !this.active) {
                    const id = response?.subscription?.id;
                    if (id) api.send({ forget: id }).catch(() => undefined);
                    return;
                }
                this.tick_subscription_id = response?.subscription?.id ?? null;
            })
            .catch(() => {
                // A running bot may own the symbol's stream; its ticks still
                // reach our listener. Retry so we survive that owner leaving.
                if (token !== this.load_token || !this.active || this.tick_retry_timer) return;
                this.tick_retry_timer = setTimeout(() => {
                    this.tick_retry_timer = null;
                    if (this.active && token === this.load_token) this.subscribeTicks(api, symbol, token);
                }, 5000);
            });
    }

    private handleMessage(data: Record<string, any>) {
        if (!this.active || !data) return;
        if (data.msg_type !== 'tick' || !data.tick) return;
        const tick = data.tick as Record<string, any>;
        if (String(tick.symbol ?? '') !== this.symbol) return;

        const epoch = Number(tick.epoch);
        const quote = Number(tick.quote);
        if (!Number.isFinite(epoch) || !Number.isFinite(quote)) return;
        if (epoch <= this.last_epoch) return;
        this.last_epoch = epoch;

        const meta = this.symbol ? this.meta.get(this.symbol) : undefined;
        const tick_pip = Number(tick.pip_size);
        const pip_size = Number.isInteger(tick_pip) && tick_pip >= 0 ? tick_pip : (meta?.pip_size ?? 2);
        const digit = extractLastDigit(quote, pip_size);
        if (digit === null) return;

        this.quotes.push(quote);
        this.digits.push(digit);
        if (this.quotes.length > this.count) this.quotes = this.quotes.slice(-this.count);
        if (this.digits.length > this.count) this.digits = this.digits.slice(-this.count);

        this.set({
            ...this.computeState(this.quotes, this.digits, pip_size),
            status: 'ready',
            error: null,
            symbol: this.symbol,
            market_name: meta?.name ?? this.symbol,
        });
    }

    private computeState(quotes: number[], digits: number[], pip_size: number): Partial<DigitDistributionState> {
        const total = digits.length;
        const per_digit = new Array(10).fill(0);
        digits.forEach(digit => {
            if (digit >= 0 && digit <= 9) per_digit[digit]++;
        });
        const percentages = per_digit.map(count => (total ? (count / total) * 100 : 0));

        let hot: number | null = null;
        let cold: number | null = null;
        if (total) {
            let max = -1;
            let min = Infinity;
            percentages.forEach((pct, digit) => {
                if (pct > max) {
                    max = pct;
                    hot = digit;
                }
                if (pct < min) {
                    min = pct;
                    cold = digit;
                }
            });
            if (hot !== null && cold !== null && per_digit[hot] === per_digit[cold]) {
                hot = null;
                cold = null;
            }
        }

        let even = 0;
        let over = 0;
        digits.forEach(digit => {
            if (digit % 2 === 0) even++;
            if (digit > 4) over++;
        });
        const even_pct = total ? (even / total) * 100 : 0;
        const over_pct = total ? (over / total) * 100 : 0;

        let rise = 0;
        let fall = 0;
        for (let index = 1; index < quotes.length; index++) {
            if (quotes[index] > quotes[index - 1]) rise++;
            else if (quotes[index] < quotes[index - 1]) fall++;
        }
        const moves = rise + fall;
        const rise_pct = moves ? (rise / moves) * 100 : 0;

        const latest = quotes.length ? quotes[quotes.length - 1] : null;
        return {
            total,
            pip_size,
            price: latest === null ? '' : formatQuote(latest, pip_size),
            digits,
            last_digit: total ? digits[total - 1] : null,
            last_10: digits.slice(-10),
            per_digit,
            percentages,
            hot,
            cold,
            even_pct,
            odd_pct: total ? 100 - even_pct : 0,
            rise_pct,
            fall_pct: moves ? 100 - rise_pct : 0,
            over_pct,
            under_pct: total ? 100 - over_pct : 0,
        };
    }
}

export const digitDistribution = new DigitDistributionController();
