import { api_base } from '@/external/bot-skeleton';
import { isBotRunning, stopExecution } from '@/services/ai-architect/execution/controller';
import { marketRefFromInfo, syncArchitectSignal } from './architect-sync';
import { digitAnalyser, type AnalyserApi } from './controller';
import {
    isFlatIndexSymbol,
    isOneSecondSymbol,
    LiveMarketFeed,
    scanAnalyser,
} from './scan-controller';
import {
    evaluateResetMarket,
    RESET_DURATION_TICKS,
    RESET_EXECUTE_CONFIDENCE,
    RESET_MIN_SAMPLES,
    RESET_WAIT_CONFIDENCE,
    resetContractLabel,
    type ResetContractType,
    type ResetEvaluation,
} from './reset-strategy';
import type { MarketInfo } from './types';

export const RESET_SCAN_STAGES = [
    'Connecting to the live Deriv feed',
    'Loading real tick history for every market',
    'Evaluating reset conditions market by market',
    'Selecting the strongest qualifying signal',
] as const;

const QUOTE_TIMEOUT_MS = 12000;
const CONTRACTS_CACHE_MS = 5 * 60 * 1000;
const EXECUTION_COOLDOWN_MS = 60 * 1000;
const DAILY_KEY = 'reset_analyser_daily_v1';
const TARGETS_KEY = 'reset_analyser_targets_v1';
const CONFIG_KEY = 'reset_analyser_config_v1';
const RESUME_KEY = 'reset_analyser_resume_v1';
const RESUME_WINDOW_MS = 10 * 60 * 1000;
const RESUME_MAX_RELOADS = 2;

export type ResetMarketScope = 'ones' | 'flat' | 'all';

export type ResetConfig = {
    market_scope: ResetMarketScope;
    bot_mode: boolean;
};

const RESET_MARKET_SCOPES: ResetMarketScope[] = ['ones', 'flat', 'all'];

const loadConfig = (): ResetConfig => {
    try {
        const raw = localStorage.getItem(CONFIG_KEY);
        const parsed = raw ? (JSON.parse(raw) as Partial<ResetConfig>) : null;
        const scope = RESET_MARKET_SCOPES.includes(parsed?.market_scope as ResetMarketScope)
            ? (parsed?.market_scope as ResetMarketScope)
            : 'all';
        return { market_scope: scope, bot_mode: parsed?.bot_mode === true };
    } catch {
        return { market_scope: 'all', bot_mode: false };
    }
};

const saveConfig = (config: ResetConfig) => {
    try {
        localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    } catch {
        // Applied for this session.
    }
};

/** Marks a scan that is about to reload the app because Deriv sent no tick history. */
type ResumeRecord = {
    at: number;
    attempts: number;
    window_start: number;
    /** True once the reloaded app restarted the scan, so it only resumes once. */
    resumed: boolean;
    /** Auto trade is disarmed on a normal reload; the resume restores it. */
    execution_mode: 'automatic' | 'manual' | null;
};

const loadResume = (): ResumeRecord | null => {
    try {
        const raw = localStorage.getItem(RESUME_KEY);
        const parsed = raw ? (JSON.parse(raw) as Partial<ResumeRecord>) : null;
        const at = Number(parsed?.at);
        const attempts = Number(parsed?.attempts);
        const window_start = Number(parsed?.window_start);
        if (Number.isFinite(at) && Number.isFinite(attempts) && Number.isFinite(window_start)) {
            return {
                at,
                attempts,
                window_start,
                resumed: parsed?.resumed === true,
                execution_mode: parsed?.execution_mode === 'automatic' ? 'automatic' : parsed?.execution_mode === 'manual' ? 'manual' : null,
            };
        }
    } catch {
        // An unreadable record simply means no resume was requested.
    }
    return null;
};

const saveResume = (record: ResumeRecord) => {
    try {
        localStorage.setItem(RESUME_KEY, JSON.stringify(record));
    } catch {
        // The current scan still shows the error instead of reloading.
    }
};

const clearResume = () => {
    try {
        localStorage.removeItem(RESUME_KEY);
    } catch {
        // A refused storage only risks one extra resume check.
    }
};

/** The market group picked before the scan; only reset-capable markets survive the preflight. */
export const resetMarketInScope = (symbol: string, scope: ResetMarketScope): boolean => {
    switch (scope) {
        case 'ones':
            return isOneSecondSymbol(symbol);
        case 'flat':
            return isFlatIndexSymbol(symbol);
        default:
            return true;
    }
};

export type ResetView = 'dashboard' | 'scanning' | 'results' | 'running';

export type ResetTargets = {
    reset_call: boolean;
    reset_put: boolean;
};

export type ResetProgress = {
    stage: number;
    message: string;
    markets_done: number;
    markets_total: number;
    started_at: number;
};

export type ResetMarketRow = {
    symbol: string;
    market_name: string;
    status: 'evaluated' | 'stale' | 'no_data';
    call: ResetEvaluation | null;
    put: ResetEvaluation | null;
    best_confidence: number;
};

export type ResetScanResult = {
    at: number;
    scanned: number;
    /** Open markets skipped because the broker does not offer 5-tick Reset there. */
    skipped: number;
    evaluated: number;
    stale: number;
    auto: boolean;
    executed: boolean;
    market_scope: ResetMarketScope;
    bot_mode: boolean;
    signal: ResetEvaluation | null;
    best_rejected: ResetEvaluation | null;
    rows: ResetMarketRow[];
};

export type ResetArchitectStatus = 'building' | 'running' | 'ready' | 'error' | 'skipped';

export type ResetArchitectState = {
    status: ResetArchitectStatus;
    message: string;
    conversation_id: string | null;
    symbol: string | null;
    contract: ResetContractType | null;
    /** True only while the running bot was started by this reset controller. */
    owned: boolean;
    at: number;
};

export type ResetContractRecord = {
    contract_id: string;
    signal_id: string;
    proposal_id: string;
    symbol: string;
    market_name: string;
    contract: ResetContractType;
    confidence: number;
    stake: number;
    buy_price: number;
    payout: number;
    entry_spot: number | null;
    barrier: number | null;
    current_spot: number | null;
    exit_spot: number | null;
    profit: number | null;
    status: 'open' | 'won' | 'lost' | 'sold' | 'error';
    purchased_at: number;
    settled_at: number | null;
    expiry_epoch: number | null;
    duration_ticks: number;
    reset_status: string;
    account: string;
    demo: boolean;
    error: string | null;
};

export type ResetStats = {
    trades: number;
    wins: number;
    losses: number;
    pnl: number;
    win_rate: number;
};

export type ResetAccount = {
    loginid: string;
    currency: string;
    is_virtual: boolean;
    balance: number | null;
};

export type ResetState = {
    view: ResetView;
    scanning: boolean;
    executing: boolean;
    progress: ResetProgress | null;
    targets: ResetTargets;
    market_scope: ResetMarketScope;
    bot_mode: boolean;
    result: ResetScanResult | null;
    active: ResetContractRecord | null;
    history: ResetContractRecord[];
    stats: ResetStats;
    daily_pnl: number;
    error: string | null;
    account: ResetAccount | null;
    /** Analysis requires a signed-in Deriv account; anonymous visitors may not run it. */
    signed_in: boolean;
    streams: { markets: number; live: number } | null;
    architect: ResetArchitectState | null;
};

type Listener = () => void;

type ContractSupport = {
    at: number;
    ok: boolean;
    /** The broker gave no answer (timeout / socket still connecting); never cached. */
    unknown: boolean;
    reason: string | null;
};

type ProposeResponse = {
    proposal?: {
        id?: string;
        ask_price?: number | string;
        payout?: number | string;
        longcode?: string;
    };
    error?: { code?: string; message?: string };
};

const digitApi = (): AnalyserApi | null => (api_base as unknown as { api?: AnalyserApi }).api ?? null;

type ClientLike = {
    loginid?: string;
    currency?: string;
    balance?: number | string;
    is_virtual?: boolean;
    is_logged_in?: boolean;
};

/** The analysis is a paid-account feature: it requires a signed-in Deriv account. */
const isSignedIn = (): boolean => {
    if ((api_base as unknown as { is_authorized?: unknown }).is_authorized === true) return true;
    const client =
        ((window as unknown as { __rootStore?: { core?: { client?: ClientLike } } }).__rootStore?.core?.client ??
            {}) as ClientLike;
    return client.is_logged_in === true && Boolean(client.loginid);
};

const readAccount = (): ResetAccount => {
    const info = ((api_base as unknown as { account_info?: Record<string, any> }).account_info ?? {}) as Record<string, any>;
    const client =
        ((window as unknown as { __rootStore?: { core?: { client?: ClientLike } } }).__rootStore?.core?.client ??
            {}) as ClientLike;
    const loginid = String(client.loginid ?? info.loginid ?? '');
    const balance = Number(client.balance ?? info.balance);
    return {
        loginid,
        currency: String(client.currency ?? info.currency ?? 'USD'),
        is_virtual: client.is_virtual === true || info.is_virtual === true || /^VRTC/i.test(loginid),
        balance: Number.isFinite(balance) ? balance : null,
    };
};

const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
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

const idle = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const errorText = (error: unknown): string => {
    if (!error) return 'Unknown broker error.';
    const shape = error as Record<string, any>;
    const inner = shape.error ?? shape;
    if (inner && typeof inner === 'object' && typeof inner.message === 'string') return inner.message;
    if (error instanceof Error) return error.message;
    return String(inner);
};

const toMillis = (epoch: number): number => (epoch > 1e12 ? epoch : epoch * 1000);

const cents = (value: number): number => Number(value.toFixed(2));

const dayKey = (): string => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const loadDaily = (): { date: string; pnl: number } => {
    try {
        const raw = localStorage.getItem(DAILY_KEY);
        const parsed = raw ? (JSON.parse(raw) as { date?: string; pnl?: number }) : null;
        const pnl = Number(parsed?.pnl);
        if (parsed?.date === dayKey() && Number.isFinite(pnl)) return { date: parsed.date, pnl };
    } catch {
        // A refused storage only loses the daily total across reloads.
    }
    return { date: dayKey(), pnl: 0 };
};

const saveDaily = (pnl: number) => {
    try {
        localStorage.setItem(DAILY_KEY, JSON.stringify({ date: dayKey(), pnl }));
    } catch {
        // The total still holds for this session.
    }
};

const loadTargets = (): ResetTargets => {
    try {
        const raw = localStorage.getItem(TARGETS_KEY);
        const parsed = raw ? (JSON.parse(raw) as Partial<ResetTargets>) : null;
        if (parsed && typeof parsed.reset_call === 'boolean' && typeof parsed.reset_put === 'boolean') {
            return { reset_call: parsed.reset_call, reset_put: parsed.reset_put };
        }
    } catch {
        // Defaults below.
    }
    return { reset_call: true, reset_put: true };
};

const saveTargets = (targets: ResetTargets) => {
    try {
        localStorage.setItem(TARGETS_KEY, JSON.stringify(targets));
    } catch {
        // Applied for this session.
    }
};

const parseTickRange = (value: unknown): { min: number; max: number; unit: string } | null => {
    const text = String(value ?? '').trim().toLowerCase();
    const match = /^(\d+(?:\.\d+)?)([a-z])$/.exec(text);
    if (!match) return null;
    return { min: Number(match[1]), max: Number(match[1]), unit: match[2] };
};

const emptyStats = (): ResetStats => ({ trades: 0, wins: 0, losses: 0, pnl: 0, win_rate: 0 });

const computeStats = (history: ResetContractRecord[]): ResetStats => {
    const settled = history.filter(record => record.status !== 'open' && record.status !== 'error');
    const wins = settled.filter(record => (record.profit ?? 0) > 0).length;
    const losses = settled.length - wins;
    const pnl = settled.reduce((sum, record) => sum + (record.profit ?? 0), 0);
    return {
        trades: settled.length,
        wins,
        losses,
        pnl: Math.round(pnl * 100) / 100,
        win_rate: settled.length ? wins / settled.length : 0,
    };
};

const describeReset = (record: ResetContractRecord, payload: Record<string, any>): string => {
    const status = String(payload.status ?? record.status);
    if (status === 'won' || status === 'lost' || status === 'sold' || payload.is_sold === 1) {
        const exit = record.exit_spot ?? payload.exit_spot;
        return `${status === 'won' ? 'Won' : status === 'lost' ? 'Lost' : 'Sold'}${
            exit !== undefined && exit !== null ? ` · exit spot ${exit}` : ''
        }`;
    }
    if (record.barrier !== null) {
        return record.current_spot !== null
            ? `Reset barrier ${record.barrier} · current spot ${record.current_spot}`
            : `Reset barrier ${record.barrier} · waiting for the next tick`;
    }
    return 'Open · the broker has not reported the reset barrier yet';
};

export class ResetAnalyserController {
    private listeners = new Set<Listener>();
    private state: ResetState = {
        view: 'dashboard',
        scanning: false,
        executing: false,
        progress: null,
        targets: loadTargets(),
        market_scope: loadConfig().market_scope,
        bot_mode: loadConfig().bot_mode,
        result: null,
        active: null,
        history: [],
        stats: emptyStats(),
        daily_pnl: loadDaily().pnl,
        error: null,
        account: null,
        signed_in: isSignedIn(),
        streams: null,
        architect: null,
    };

    private feed = new LiveMarketFeed();
    private message_subscription: { unsubscribe: () => void } | null = null;
    private listener_api: AnalyserApi | null = null;
    private support_cache = new Map<string, ContractSupport>();
    private executed_signals = new Set<string>();
    private cooldowns = new Map<string, number>();
    private settle_timer: ReturnType<typeof setInterval> | null = null;
    private settle_deadline = 0;
    /** Settled reset contracts observed while bot mode is on (architect trades). */
    private bot_settled = new Set<string>();
    private bot_streak = 0;
    private bot_trades = 0;
    private rescan_pending = false;
    private architect_watch: ReturnType<typeof setInterval> | null = null;

    subscribe = (listener: Listener): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    getState = (): ResetState => this.state;

    private set(partial: Partial<ResetState>) {
        this.state = { ...this.state, ...partial };
        this.listeners.forEach(listener => listener());
    }

    setTarget(key: keyof ResetTargets, on: boolean) {
        if (this.state.scanning || this.state.executing) return;
        const targets = { ...this.state.targets, [key]: on };
        saveTargets(targets);
        this.set({ targets, error: null });
    }

    setMarketScope(scope: ResetMarketScope) {
        if (this.state.scanning || this.state.executing) return;
        const next = RESET_MARKET_SCOPES.includes(scope) ? scope : 'all';
        saveConfig({ market_scope: next, bot_mode: this.state.bot_mode });
        this.set({ market_scope: next, error: null, result: null });
    }

    setBotMode(on: boolean) {
        if (this.state.scanning || this.state.executing) return;
        saveConfig({ market_scope: this.state.market_scope, bot_mode: on });
        this.set({ bot_mode: on, error: null });
    }

    setView(view: ResetView) {
        this.set({ view });
    }

    backToDashboard() {
        this.set({ view: 'dashboard', error: null });
    }

    openRunning() {
        this.set({ view: 'running' });
    }

    refreshAccount() {
        const account = readAccount();
        const signed_in = isSignedIn();
        const current = this.state.account;
        const unchanged =
            current &&
            current.loginid === account.loginid &&
            current.balance === account.balance &&
            current.currency === account.currency &&
            current.is_virtual === account.is_virtual;
        if (!unchanged || this.state.signed_in !== signed_in) this.set({ account, signed_in });
    }

    private ensureMessageListener(api: AnalyserApi) {
        if (this.listener_api === api && this.message_subscription) return;
        this.message_subscription?.unsubscribe();
        this.listener_api = api;
        this.message_subscription = api.onMessage().subscribe(({ data }) => this.handleMessage(data));
    }

    private handleMessage(data: Record<string, any>) {
        if (!data || data.msg_type !== 'proposal_open_contract') return;
        const payload = data.proposal_open_contract as Record<string, any> | undefined;
        if (payload) this.trackBotSettlement(payload);
        const active = this.state.active;
        if (!active) return;
        if (!payload || String(payload.contract_id ?? '') !== active.contract_id) return;

        const status_text = String(payload.status ?? 'open');
        const settled =
            status_text === 'won' || status_text === 'lost' || status_text === 'sold' || payload.is_sold === 1;
        const record: ResetContractRecord = {
            ...active,
            entry_spot: Number.isFinite(Number(payload.entry_spot)) ? Number(payload.entry_spot) : active.entry_spot,
            barrier: Number.isFinite(Number(payload.barrier)) ? Number(payload.barrier) : active.barrier,
            current_spot: Number.isFinite(Number(payload.current_spot))
                ? Number(payload.current_spot)
                : active.current_spot,
            exit_spot: Number.isFinite(Number(payload.exit_spot)) ? Number(payload.exit_spot) : active.exit_spot,
            profit: Number.isFinite(Number(payload.profit)) ? Number(payload.profit) : active.profit,
            expiry_epoch: Number.isFinite(Number(payload.date_expiry)) ? Number(payload.date_expiry) : active.expiry_epoch,
            status: settled ? (status_text === 'sold' ? 'sold' : status_text === 'won' ? 'won' : 'lost') : 'open',
            settled_at: settled ? Date.now() : active.settled_at,
            error: null,
        };
        record.reset_status = describeReset(record, payload);

        if (settled && active.status === 'open') {
            const history = [record, ...this.state.history].slice(0, 100);
            const stats = computeStats(history);
            const daily = loadDaily();
            const daily_pnl = Math.round((daily.pnl + (record.profit ?? 0)) * 100) / 100;
            saveDaily(daily_pnl);
            this.set({ active: record, history, stats, daily_pnl });
            return;
        }
        this.set({ active: record });
    }

    /**
     * In bot mode the AI Architect owns the trades, so its settlement messages
     * are the loss evidence for the rescan trigger. Only settled reset
     * contracts that are not this controller's own purchase are counted, once
     * per contract id.
     */
    private trackBotSettlement(payload: Record<string, any>) {
        if (!this.state.bot_mode) return;
        const id = String(payload.contract_id ?? '');
        if (!id || this.bot_settled.has(id)) return;
        if (this.state.active?.contract_id === id) return;
        const contract = String(payload.contract_type ?? '').toUpperCase();
        if (contract !== 'RESETCALL' && contract !== 'RESETPUT') return;
        const architect = this.state.architect;
        if (!architect?.conversation_id) return;
        // A replaced bot's late settlements must not feed the next rescan's
        // loss streak, so only contracts that started after this build count.
        const started = Number(payload.date_start);
        if (Number.isFinite(started) && started > 0 && started * 1000 < architect.at - 10_000) return;
        const status = String(payload.status ?? '');
        if (status !== 'won' && status !== 'lost' && status !== 'sold') return;
        this.bot_settled.add(id);
        this.bot_trades += 1;
        const profit = Number(payload.profit);
        const lost = Number.isFinite(profit) ? profit < 0 : status === 'lost';
        this.bot_streak = lost ? this.bot_streak + 1 : 0;
        if (architect) {
            this.set({
                architect: {
                    ...architect,
                    message: `${resetContractLabel(contract as ResetContractType)} bot: ${this.bot_trades} settled, ${this.bot_streak} consecutive loss${
                        this.bot_streak === 1 ? '' : 'es'
                    }.`,
                },
            });
        }
        const risk = scanAnalyser.getState().risk;
        if (risk.rescan_after_losses > 0 && this.bot_streak >= risk.rescan_after_losses && !this.rescan_pending) {
            void this.autoRescan(`${this.bot_streak} consecutive reset losses`);
        }
    }

    /**
     * Stops the bot this reset session started (never a bot the user started
     * elsewhere), then runs a fresh analysis that rebuilds it on new evidence.
     */
    private async autoRescan(reason: string) {
        if (this.rescan_pending) return;
        this.rescan_pending = true;
        this.stopArchitectWatch();
        try {
            const architect = this.state.architect;
            if (architect) {
                this.set({ architect: { ...architect, status: 'ready', message: `Rescan due after ${reason}.` } });
            }
            if (architect?.owned && isBotRunning()) {
                stopExecution();
                for (let i = 0; i < 60 && isBotRunning(); i += 1) await idle(250);
            }
            if (isBotRunning()) {
                this.set({ error: 'The reset bot did not stop in time, so the automatic rescan was not started.' });
                return;
            }
            this.bot_streak = 0;
            await this.startScan();
        } finally {
            this.rescan_pending = false;
        }
    }

    /** Manual stop for the bot this reset session owns. */
    stopArchitectBot() {
        const architect = this.state.architect;
        if (!isBotRunning()) {
            if (architect?.owned) {
                this.stopArchitectWatch();
                this.set({
                    architect: { ...architect, status: 'ready', owned: false, message: 'The reset bot has already stopped.' },
                });
                return;
            }
            this.set({ error: 'No bot is running.' });
            return;
        }
        if (!this.state.architect?.owned) {
            this.set({ error: 'The running bot was not started by this reset session, so it was left untouched.' });
            return;
        }
        const stopped = stopExecution();
        this.set({
            architect: architect
                ? { ...architect, status: 'ready', owned: false, message: 'Stop requested; any open contract finishes first.' }
                : null,
            error: stopped.ok ? null : stopped.message,
        });
    }

    /**
     * The AI Architect bot can stop on its own (take profit, stop loss, run
     * cap, runtime error), so a "running" label is only trusted while the
     * engine is actually running.
     */
    private startArchitectWatch() {
        this.stopArchitectWatch();
        this.architect_watch = setInterval(() => {
            const architect = this.state.architect;
            if (!architect || !architect.owned || architect.status !== 'running') {
                this.stopArchitectWatch();
                return;
            }
            if (!isBotRunning()) {
                this.stopArchitectWatch();
                this.set({
                    architect: { ...architect, status: 'ready', owned: false, message: 'The reset bot has stopped.' },
                });
            }
        }, 3000);
    }

    private stopArchitectWatch() {
        if (this.architect_watch !== null) {
            clearInterval(this.architect_watch);
            this.architect_watch = null;
        }
    }

    private stopSettleWatch() {
        if (this.settle_timer !== null) {
            clearInterval(this.settle_timer);
            this.settle_timer = null;
        }
    }

    /**
     * The broker's push subscription can be lost (socket swap, a refused
     * subscribe). A cheap poll keeps settlement detection alive until the
     * contract closes, so a finished trade never stays "open" forever.
     */
    private startSettleWatch(api: AnalyserApi, contract_id: string) {
        this.stopSettleWatch();
        this.settle_deadline = Date.now() + 3 * 60 * 1000;
        this.settle_timer = setInterval(async () => {
            const active = this.state.active;
            if (
                !active ||
                active.contract_id !== contract_id ||
                active.status !== 'open' ||
                Date.now() > this.settle_deadline
            ) {
                this.stopSettleWatch();
                return;
            }
            try {
                const response = await api.send({ proposal_open_contract: 1, contract_id });
                const payload = response?.proposal_open_contract;
                if (payload) {
                    this.handleMessage({ msg_type: 'proposal_open_contract', proposal_open_contract: payload });
                }
            } catch {
                // The next poll retries; the subscription may still deliver.
            }
        }, 2500);
    }

    private async contractSupport(
        api: AnalyserApi,
        symbol: string,
        contract: ResetContractType
    ): Promise<ContractSupport> {
        const cached = this.support_cache.get(`${symbol}:${contract}`);
        if (cached && Date.now() - cached.at < CONTRACTS_CACHE_MS) return cached;
        const cache_key = `${symbol}:${contract}`;
        try {
            const response = await withTimeout(api.send({ contracts_for: symbol }), 8000, 'contracts_for');
            const available = (response?.contracts_for?.available ?? []) as Record<string, any>[];
            let tick_ok = false;
            let offered = false;
            for (const item of available) {
                const type = String(item.contract_type ?? '').toUpperCase();
                if (type !== contract) continue;
                offered = true;
                const min = parseTickRange(item.min_contract_duration);
                const max = parseTickRange(item.max_contract_duration);
                tick_ok =
                    !min && !max
                        ? true
                        : Boolean(min && max && min.unit === 't' && max.unit === 't') &&
                          RESET_DURATION_TICKS >= (min?.min ?? 0) &&
                          RESET_DURATION_TICKS <= (max?.max ?? RESET_DURATION_TICKS);
            }
            const support: ContractSupport = tick_ok
                ? { at: Date.now(), ok: true, unknown: false, reason: null }
                : {
                      at: Date.now(),
                      ok: false,
                      unknown: false,
                      reason: offered
                          ? `${contract} does not accept a ${RESET_DURATION_TICKS}-tick duration on this market.`
                          : `${contract} is not offered on this market right now.`,
                  };
            this.support_cache.set(cache_key, support);
            return support;
        } catch (error) {
            // A timeout or a socket that is still reconnecting is not evidence
            // that the contract is unavailable, so it must never be cached and
            // must never hide a tradable market from the scan.
            return {
                at: Date.now(),
                ok: false,
                unknown: true,
                reason: `Could not verify the contract offer: ${errorText(error)}`,
            };
        }
    }

    async startScan(): Promise<void> {
        if (this.state.scanning || this.state.executing) return;
        this.refreshAccount();
        // Ownership only matters while a bot is actually running; a bot that
        // has stopped frees the next scan to build a fresh one.
        if (this.state.architect?.owned && !isBotRunning()) {
            this.stopArchitectWatch();
            this.set({
                architect: { ...this.state.architect, owned: false, status: 'ready', message: 'The reset bot is no longer running.' },
            });
        }
        const api = digitApi();
        if (!api) {
            this.set({ error: 'No trading connection. Open the app and sign in first.' });
            return;
        }
        if (!isSignedIn()) {
            this.set({ error: 'Sign in to your Deriv account to run the AI analysis.' });
            return;
        }
        const selected = [
            ...(this.state.targets.reset_call ? (['RESETCALL'] as ResetContractType[]) : []),
            ...(this.state.targets.reset_put ? (['RESETPUT'] as ResetContractType[]) : []),
        ];
        if (!selected.length) {
            this.set({ error: 'Tick Reset Call, Reset Put, or both before starting the analysis.' });
            return;
        }

        this.executed_signals.clear();
        this.ensureMessageListener(api);
        this.set({
            view: 'scanning',
            scanning: true,
            executing: false,
            result: null,
            error: null,
            progress: {
                stage: 0,
                message: RESET_SCAN_STAGES[0],
                markets_done: 0,
                markets_total: 0,
                started_at: Date.now(),
            },
        });

        try {
            let markets = digitAnalyser.getState().markets;
            if (!markets.length) {
                await digitAnalyser.refreshMarkets();
                markets = digitAnalyser.getState().markets;
            }
            const scope = this.state.market_scope;
            const open: MarketInfo[] = markets.filter(
                market => market.is_open && resetMarketInScope(market.symbol, scope)
            );
            if (!open.length) {
                const group =
                    scope === 'ones'
                        ? '1-second indices (1HZ*)'
                        : scope === 'flat'
                          ? 'flat volatility indices (R_10–R_100)'
                          : 'all markets';
                this.set({
                    scanning: false,
                    view: 'dashboard',
                    error: `Deriv returned no open market in ${group}, so the reset scan could not start. Pick another market group.`,
                });
                return;
            }

            // Only rank markets where the broker actually offers the selected
            // reset contract at the fixed 5-tick duration. Jump and Step
            // markets list reset contracts but reject 5 ticks, so they would
            // otherwise win the ranking and then fail at purchase. A check that
            // cannot reach the broker (socket still connecting, timeout) keeps
            // the market in the scan instead of claiming it is unsupported.
            const supported: MarketInfo[] = [];
            let skipped = 0;
            const socket_open = typeof api.connection?.readyState !== 'number' || api.connection.readyState === 1;
            this.set({
                progress: {
                    stage: 0,
                    message: socket_open
                        ? `Checking which of the ${open.length} open markets offer a ${RESET_DURATION_TICKS}-tick reset…`
                        : 'Waiting for the trading connection to finish reconnecting…',
                    markets_done: 0,
                    markets_total: open.length,
                    started_at: Date.now(),
                },
            });
            const batch = 6;
            for (let start = 0; socket_open && start < open.length; start += batch) {
                const slice = open.slice(start, start + batch);
                const verdicts = await Promise.all(
                    slice.map(async market => {
                        const checks = await Promise.all(
                            selected.map(contract => this.contractSupport(api, market.symbol, contract))
                        );
                        if (checks.some(check => check.ok)) return 'supported' as const;
                        if (checks.some(check => check.unknown)) return 'unverified' as const;
                        return 'unsupported' as const;
                    })
                );
                verdicts.forEach((verdict, index) => {
                    if (verdict === 'unsupported') skipped++;
                    else supported.push(slice[index]);
                });
            }
            const universe = socket_open ? supported : open;
            if (!universe.length) {
                this.set({
                    scanning: false,
                    view: 'dashboard',
                    error: `None of the open markets offers ${selected.join(
                        ' / '
                    )} at a ${RESET_DURATION_TICKS}-tick duration right now.`,
                });
                return;
            }

            this.feed.attach(api);
            this.set({
                progress: {
                    stage: 1,
                    message: `Loading real tick history for ${universe.length} open markets…`,
                    markets_done: 0,
                    markets_total: universe.length,
                    started_at: Date.now(),
                },
            });
            await this.feed.ensure(universe, { force: true });
            const short = universe.filter(market => {
                const snapshot = this.feed.snapshot(market.symbol);
                return !snapshot?.hydrated || snapshot.prices.length < RESET_MIN_SAMPLES;
            });
            if (short.length) {
                await idle(150);
                await this.feed.retry(short, { force: true });
            }
            this.set({ streams: { markets: universe.length, live: this.feed.status().live }, account: readAccount() });
            this.set({
                progress: {
                    stage: 2,
                    message: RESET_SCAN_STAGES[2],
                    markets_done: 0,
                    markets_total: universe.length,
                    started_at: Date.now(),
                },
            });

            const now = Date.now();
            const rows: ResetMarketRow[] = universe.map(market => {
                const snapshot = this.feed.snapshot(market.symbol);
                const prices = snapshot?.prices ?? [];
                const last_epoch = snapshot?.last_epoch ?? null;
                const evaluate = (contract: ResetContractType) =>
                    selected.includes(contract)
                        ? evaluateResetMarket({
                              symbol: market.symbol,
                              market_name: market.name,
                              contract,
                              prices,
                              last_epoch,
                              now,
                          })
                        : null;
                const call = evaluate('RESETCALL');
                const put = evaluate('RESETPUT');
                const status: ResetMarketRow['status'] = !prices.length
                    ? 'no_data'
                    : call?.stale || put?.stale
                      ? 'stale'
                      : 'evaluated';
                const best_confidence = Math.max(call?.confidence ?? 0, put?.confidence ?? 0);
                return {
                    symbol: market.symbol,
                    market_name: market.name,
                    status,
                    call,
                    put,
                    best_confidence,
                };
            });

            const evaluated = rows.filter(row => row.status === 'evaluated').length;
            // Deriv can accept the subscription but deliver no usable history
            // (no prices, or timestamps stuck in the past). Reloading reopens
            // its data stream; the saved targets, market group, bot mode and
            // risk settings bring the user straight back to the same analysis.
            if (evaluated === 0) {
                if (this.reloadForMissingHistory()) return;
                this.set({
                    scanning: false,
                    view: 'dashboard',
                    progress: null,
                    error: 'Deriv is not delivering tick history for the scanned markets, even after reloading the app. Try again in a minute.',
                });
                return;
            }
            // History is flowing again, so any pending reload-resume is settled.
            clearResume();

            const candidates = rows
                .flatMap(row => [row.call, row.put])
                .filter((evaluation): evaluation is ResetEvaluation => evaluation !== null)
                .sort((a, b) => b.confidence - a.confidence);
            const best = candidates[0] ?? null;
            this.set({
                progress: {
                    stage: 3,
                    message: RESET_SCAN_STAGES[3],
                    markets_done: universe.length,
                    markets_total: universe.length,
                    started_at: Date.now(),
                },
            });
            const signal = best && best.confidence >= RESET_WAIT_CONFIDENCE ? best : null;
            const best_rejected = best && best.confidence < RESET_WAIT_CONFIDENCE ? best : null;
            const auto = scanAnalyser.getState().risk.execution_mode === 'automatic';
            const result: ResetScanResult = {
                at: now,
                scanned: universe.length,
                skipped,
                evaluated,
                stale: rows.filter(row => row.status === 'stale').length,
                auto,
                executed: false,
                market_scope: this.state.market_scope,
                bot_mode: this.state.bot_mode,
                signal,
                best_rejected,
                rows: rows.sort((a, b) => b.best_confidence - a.best_confidence),
            };

            this.set({ scanning: false, view: 'results', result, progress: null });

            if (auto) {
                // Try the strongest candidates in order: the first one that
                // still scores >= 80 on fresh ticks is executed. This keeps the
                // 80/100 gate intact while a single tick of drift no longer
                // wastes the whole analysis cycle. Bot mode hands the signal to
                // the AI Architect instead of buying the contract directly.
                const ranked = candidates
                    .filter(candidate => candidate.confidence >= RESET_EXECUTE_CONFIDENCE)
                    .slice(0, 6);
                if (ranked.length) {
                    if (this.state.bot_mode) await this.runArchitect(ranked);
                    else await this.execute(ranked[0], ranked.slice(1));
                }
            }
        } catch (error) {
            this.set({
                scanning: false,
                view: 'dashboard',
                progress: null,
                error: `The reset scan failed: ${errorText(error)}`,
            });
        }
    }

    /**
     * Deriv sometimes accepts the tick subscription but never delivers usable
     * history. Reloading the app reopens its data stream; persisted targets,
     * market group, bot mode and risk settings bring the user straight back to
     * the same analysis. A running bot is never interrupted, and repeated
     * reloads are capped so a persistent outage cannot loop the page.
     */
    private reloadForMissingHistory(): boolean {
        if (isBotRunning()) return false;
        const now = Date.now();
        const previous = loadResume();
        const record =
            previous && now - previous.window_start < RESUME_WINDOW_MS
                ? previous
                : { at: now, attempts: 0, window_start: now, resumed: false, execution_mode: null };
        if (record.attempts >= RESUME_MAX_RELOADS) return false;
        saveResume({
            at: now,
            attempts: record.attempts + 1,
            window_start: record.window_start,
            resumed: false,
            execution_mode: scanAnalyser.getState().risk.execution_mode,
        });
        this.set({
            scanning: false,
            view: 'dashboard',
            progress: null,
            error: 'Deriv is not delivering tick history. Reloading the app and resuming this analysis with your saved settings…',
        });
        window.setTimeout(() => window.location.reload(), 1500);
        return true;
    }

    /**
     * Called on app start. If the previous session reloaded because Deriv was
     * not delivering tick history, restart the same analysis once the trading
     * connection is back, using the settings the panel already persisted.
     */
    resumeIfRequested(): 'none' | 'waiting' | 'started' {
        const record = loadResume();
        if (!record || record.resumed) return 'none';
        if (Date.now() - record.at > RESUME_WINDOW_MS) {
            clearResume();
            return 'none';
        }
        if (!digitApi() || this.state.scanning || this.state.executing) return 'waiting';
        // Keep the attempt count: if history is still missing, the resumed
        // scan reloads again only while the cap allows.
        saveResume({ ...record, resumed: true });
        // A normal reload disarms auto trade; this resume was automatic, so
        // restore the mode the user had when the scan failed.
        if (record.execution_mode === 'automatic') {
            scanAnalyser.setRisk({ execution_mode: 'automatic' });
        }
        void this.startScan();
        return 'started';
    }

    private riskBlock(api: AnalyserApi): string | null {
        const risk = scanAnalyser.getState().risk;
        const account = readAccount();
        if (!account.loginid) return 'Connect a Deriv account before trading.';
        if (!Number.isFinite(risk.stake) || risk.stake < 0.35) return 'Stake must be at least 0.35.';
        if (risk.stake > 100) return 'Stake exceeds the per-trade cap of 100.';
        if (account.balance !== null && risk.stake > account.balance) return 'Stake is larger than the account balance.';
        if (this.state.active?.status === 'open') {
            return 'A reset contract is already open; wait for it to settle before executing another.';
        }
        if (risk.stop_loss > 0 && this.state.stats.pnl <= -risk.stop_loss) {
            return `Session stop loss (${risk.stop_loss.toFixed(2)}) has been reached.`;
        }
        if (risk.stop_loss > 0 && this.state.daily_pnl <= -risk.stop_loss) {
            return `Daily loss limit (${risk.stop_loss.toFixed(2)}) has been reached.`;
        }
        if (risk.take_profit > 0 && this.state.stats.pnl >= risk.take_profit) {
            return `Session take profit (${risk.take_profit.toFixed(2)}) has been reached.`;
        }
        if (risk.max_trades > 0 && this.state.stats.trades >= risk.max_trades) {
            return `Maximum trades per session (${risk.max_trades}) has been reached.`;
        }
        const ready = api.connection?.readyState;
        if (typeof ready === 'number' && ready !== 1) {
            return 'The trading connection is not open, so the purchase was not requested.';
        }
        return null;
    }

    /** Re-evaluates the signal on the newest ticks and enforces the execute band. */
    private revalidate(signal: ResetEvaluation): { evaluation: ResetEvaluation | null; reason: string | null } {
        const snapshot = this.feed.snapshot(signal.symbol);
        if (!snapshot || !snapshot.prices.length) {
            return { evaluation: null, reason: `Live ticks for ${signal.market_name} are unavailable; scan again.` };
        }
        const arrival = snapshot.last_arrival_at ?? snapshot.updated_at;
        if (!arrival || Date.now() - arrival > 8000) {
            return { evaluation: null, reason: `Live ticks for ${signal.market_name} are stale; scan again.` };
        }
        const evaluation = evaluateResetMarket({
            symbol: signal.symbol,
            market_name: signal.market_name,
            contract: signal.contract,
            prices: snapshot.prices,
            last_epoch: snapshot.last_epoch,
            now: Date.now(),
        });
        if (evaluation.stale) {
            return { evaluation, reason: 'The newest tick is stale; no entry can be validated.' };
        }
        if (evaluation.confidence < RESET_EXECUTE_CONFIDENCE) {
            return {
                evaluation,
                reason: `The signal revalidated at ${evaluation.confidence}/100, below the ${RESET_EXECUTE_CONFIDENCE} execution threshold.`,
            };
        }
        return { evaluation, reason: null };
    }

    /** TRADE NOW: builds and starts the architect bot in bot mode, else buys directly. */
    tradeNow(signal: ResetEvaluation) {
        if (this.state.bot_mode) void this.runArchitect([signal]);
        else void this.execute(signal);
    }

    /**
     * Bot mode: a signal that still scores >= 80 on fresh ticks is handed to
     * the AI Architect, which builds a reset bot with the session's stake,
     * duration, take profit, stop loss, run cap and martingale, then starts it
     * on the connected account. A bot started outside this reset session is
     * never stopped or replaced.
     */
    private async runArchitect(ranked: ResetEvaluation[]): Promise<void> {
        if (this.state.scanning || this.state.executing) return;
        const api = digitApi();
        if (!api) {
            this.set({ error: 'No trading connection, so no bot was built.' });
            return;
        }
        const blocked = this.riskBlock(api);
        if (blocked) {
            this.set({ error: blocked });
            return;
        }
        this.ensureMessageListener(api);
        const risk = scanAnalyser.getState().risk;
        if (!Number.isFinite(risk.take_profit) || risk.take_profit <= 0) {
            this.set({ error: 'Take profit must be greater than zero before the bot can be built.' });
            return;
        }
        if (!Number.isFinite(risk.stop_loss) || risk.stop_loss <= 0) {
            this.set({ error: 'Stop loss must be greater than zero before the bot can be built.' });
            return;
        }
        const markets = digitAnalyser.getState().markets;
        const chain = ranked.filter(
            (candidate, index, all) => all.findIndex(other => other.signal_id === candidate.signal_id) === index
        );
        this.set({ executing: true, error: null });

        let last_reason: string | null = null;
        try {
            for (const candidate of chain.slice(0, 6)) {
                if (this.executed_signals.has(candidate.signal_id)) continue;
                const checked = this.revalidate(candidate);
                if (!checked.evaluation || checked.reason) {
                    last_reason = checked.reason ?? 'The signal could not be revalidated.';
                    continue;
                }
                const evaluation = checked.evaluation;
                const market = markets.find(item => item.symbol === evaluation.symbol) ?? null;
                const market_ref = marketRefFromInfo(market);
                if (!market_ref) {
                    last_reason = `No AI Architect market mapping is available for ${evaluation.market_name}.`;
                    continue;
                }
                const label = resetContractLabel(evaluation.contract);
                this.set({
                    architect: {
                        status: 'building',
                        message: `Building a ${label} bot on ${evaluation.market_name}…`,
                        conversation_id: null,
                        symbol: evaluation.symbol,
                        contract: evaluation.contract,
                        owned: false,
                        at: Date.now(),
                    },
                });
                const max_runs = Math.max(1, Math.round(risk.max_trades));
                const outcome = await syncArchitectSignal({
                    symbol: evaluation.symbol,
                    market: market_ref,
                    contract: evaluation.contract,
                    target: null,
                    label,
                    stake: risk.stake,
                    duration_ticks: RESET_DURATION_TICKS,
                    max_runs,
                    stop_loss: risk.stop_loss,
                    take_profit: risk.take_profit,
                    martingale: risk.martingale,
                    martingale_after_losses: risk.martingale_after_losses,
                    probability: evaluation.confidence / 100,
                    probability_low: evaluation.confidence / 100,
                    quality: `${evaluation.confidence}/100`,
                    baseline: evaluation.samples,
                    agreement: 1,
                    evidence: [
                        `Reset intelligence signal: ${label} on ${evaluation.market_name}.`,
                        `Confidence ${evaluation.confidence}/100 (execute at ${RESET_EXECUTE_CONFIDENCE}+).`,
                        `${evaluation.samples} live ticks analysed; structure ${evaluation.indicators?.structure ?? 'n/a'}.`,
                        `Bot limits: stake ${cents(risk.stake)}, duration ${RESET_DURATION_TICKS} ticks, take profit ${cents(risk.take_profit)}, stop loss ${cents(risk.stop_loss)}, maximum ${max_runs} runs.`,
                        risk.martingale > 1
                            ? `Martingale ${cents(risk.martingale)}× after ${Math.max(1, risk.martingale_after_losses)} loss${
                                  Math.max(1, risk.martingale_after_losses) === 1 ? '' : 'es'
                              }.`
                            : 'Every trade uses the same stake.',
                    ].join(' '),
                    autorun: true,
                    may_stop_running: false,
                });
                if (!outcome.ok || !outcome.running) {
                    last_reason = outcome.message;
                    this.set({
                        architect: {
                            status: outcome.status === 'skipped' ? 'skipped' : 'error',
                            message: outcome.message,
                            conversation_id: outcome.conversation_id,
                            symbol: evaluation.symbol,
                            contract: evaluation.contract,
                            owned: false,
                            at: Date.now(),
                        },
                    });
                    // A bot started outside this session stays untouched; no
                    // other candidate can run either.
                    if (outcome.status === 'skipped') break;
                    continue;
                }
                this.executed_signals.add(evaluation.signal_id);
                this.bot_streak = 0;
                this.set({
                    architect: {
                        status: 'running',
                        message: outcome.message,
                        conversation_id: outcome.conversation_id,
                        symbol: evaluation.symbol,
                        contract: evaluation.contract,
                        owned: true,
                        at: Date.now(),
                    },
                    view: 'running',
                    error: null,
                    result: this.state.result ? { ...this.state.result, executed: true } : this.state.result,
                });
                this.startArchitectWatch();
                return;
            }
            this.set({
                error:
                    last_reason ??
                    'No scanned signal still scored 80/100 on fresh ticks. Run the analysis again.',
            });
        } catch (error) {
            this.set({ error: `The AI Architect could not build the bot: ${errorText(error)}` });
        } finally {
            this.set({ executing: false });
        }
    }

    async execute(signal: ResetEvaluation, ranked: ResetEvaluation[] = []): Promise<void> {
        if (this.state.scanning || this.state.executing) return;
        if (signal.confidence < RESET_EXECUTE_CONFIDENCE) {
            this.set({
                error: `Confidence ${signal.confidence}/100 is below the ${RESET_EXECUTE_CONFIDENCE} execution threshold.`,
            });
            return;
        }
        if (this.state.result?.executed || this.executed_signals.has(signal.signal_id)) {
            this.set({ error: 'This analysis cycle already executed a contract. Run a new analysis.' });
            return;
        }
        const api = digitApi();
        if (!api) {
            this.set({ error: 'No trading connection, so nothing was purchased.' });
            return;
        }
        const blocked = this.riskBlock(api);
        if (blocked) {
            this.set({ error: blocked });
            return;
        }
        const risk = scanAnalyser.getState().risk;
        const account = readAccount();
        const chain = [signal, ...ranked]
            .filter(
                (candidate, index, all) =>
                    all.findIndex(other => other.signal_id === candidate.signal_id) === index
            )
            .slice(0, 6);
        this.set({ executing: true, error: null });

        let last_reason: string | null = null;
        try {
            for (const candidate of chain) {
                if (this.executed_signals.has(candidate.signal_id)) continue;
                const key = `${candidate.symbol}:${candidate.contract}`;
                const cooldown_until = this.cooldowns.get(key) ?? 0;
                if (Date.now() < cooldown_until) {
                    last_reason = `Cooldown active on ${candidate.market_name} for ${Math.ceil(
                        (cooldown_until - Date.now()) / 1000
                    )}s.`;
                    continue;
                }
                const checked = this.revalidate(candidate);
                if (!checked.evaluation || checked.reason) {
                    last_reason = checked.reason ?? 'The signal could not be revalidated.';
                    continue;
                }
                const evaluation = checked.evaluation;
                const support = await this.contractSupport(api, evaluation.symbol, evaluation.contract);
                if (!support.ok) {
                    last_reason = `${support.reason ?? 'Contract unavailable.'} (${evaluation.market_name})`;
                    continue;
                }

                let proposal: ProposeResponse['proposal'] | null = null;
                for (let attempt = 0; attempt < 2 && !proposal; attempt++) {
                    const response = (await withTimeout(
                        api.send({
                            proposal: 1,
                            amount: risk.stake,
                            basis: 'stake',
                            contract_type: evaluation.contract,
                            currency: account.currency,
                            underlying_symbol: evaluation.symbol,
                            duration: RESET_DURATION_TICKS,
                            duration_unit: 't',
                        }),
                        QUOTE_TIMEOUT_MS,
                        'proposal'
                    )) as ProposeResponse;
                    if (response?.error) {
                        throw new Error(String(response.error.message ?? 'The broker rejected the proposal.'));
                    }
                    const ask = Number(response?.proposal?.ask_price);
                    const payout = Number(response?.proposal?.payout);
                    if (
                        !response?.proposal?.id ||
                        !Number.isFinite(ask) ||
                        ask <= 0 ||
                        !Number.isFinite(payout) ||
                        payout <= 0
                    ) {
                        throw new Error('The proposal did not include a usable price and payout.');
                    }
                    proposal = response.proposal;
                }
                if (!proposal?.id) throw new Error('No proposal could be priced for this contract.');

                const buy_response = await withTimeout(
                    api.send({ buy: proposal.id, price: Number(proposal.ask_price) }),
                    15000,
                    'buy'
                );
                if (buy_response?.error) {
                    throw new Error(String(buy_response.error.message ?? 'The broker refused the purchase.'));
                }
                const bought = (buy_response?.buy ?? {}) as Record<string, any>;
                const contract_id = String(bought.contract_id ?? '');
                if (!contract_id) throw new Error('The purchase returned no contract id.');

                const record: ResetContractRecord = {
                    contract_id,
                    signal_id: evaluation.signal_id,
                    proposal_id: String(proposal.id),
                    symbol: evaluation.symbol,
                    market_name: evaluation.market_name,
                    contract: evaluation.contract,
                    confidence: evaluation.confidence,
                    stake: risk.stake,
                    buy_price: Number(bought.buy_price ?? proposal.ask_price),
                    payout: Number(bought.payout ?? proposal.payout),
                    entry_spot: Number.isFinite(Number(bought.entry_spot)) ? Number(bought.entry_spot) : null,
                    barrier: null,
                    current_spot: null,
                    exit_spot: null,
                    profit: null,
                    status: 'open',
                    purchased_at: Date.now(),
                    settled_at: null,
                    expiry_epoch: null,
                    duration_ticks: RESET_DURATION_TICKS,
                    reset_status: 'Open · waiting for the broker’s reset barrier',
                    account: account.loginid,
                    demo: account.is_virtual,
                    error: null,
                };

                this.executed_signals.add(evaluation.signal_id);
                this.cooldowns.set(key, Date.now() + EXECUTION_COOLDOWN_MS);
                this.set({
                    active: record,
                    view: 'running',
                    error: null,
                    result: this.state.result ? { ...this.state.result, executed: true } : this.state.result,
                });

                try {
                    await withTimeout(api.send({ proposal_open_contract: 1, contract_id, subscribe: 1 }), 6000, 'monitor');
                } catch {
                    // The purchase succeeded; the poll below keeps watching.
                }
                this.startSettleWatch(api, contract_id);
                return;
            }
            this.set({
                error:
                    last_reason ??
                    'No scanned signal still scored 80/100 on fresh ticks. Run the analysis again.',
            });
        } catch (error) {
            this.set({ error: `Execution failed: ${errorText(error)}` });
        } finally {
            this.set({ executing: false });
        }
    }

    resetSession() {
        this.stopSettleWatch();
        const history: ResetContractRecord[] = [];
        this.executed_signals.clear();
        this.cooldowns.clear();
        this.set({
            active: null,
            history,
            stats: emptyStats(),
            daily_pnl: loadDaily().pnl,
            result: null,
            view: 'dashboard',
            error: null,
        });
    }
}

export const resetAnalyser = new ResetAnalyserController();
