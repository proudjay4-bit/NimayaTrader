import { api_base } from '@/external/bot-skeleton';
import { isDemoAccount } from '@/utils/account-helpers';
import { isBotRunning, stopExecution } from '@/services/ai-architect/execution/controller';
import { marketRefFromInfo, syncArchitectSignal, type ArchitectSignalInput } from './architect-sync';
import { isCandidateViable, type Pricing } from './contracts';
import { runBacktest, type BacktestOptions } from './backtest';
import { buildTickRecord, emptyIntegrity, extractLastDigit, pipSizeFromPip } from './digits';
import { analyse, TICK_BUFFER_LIMIT, type EnginePricing } from './engine';
import {
    loadActivity,
    loadConfig,
    loadPerformance,
    loadRunState,
    saveActivity,
    saveConfig,
    savePerformance,
    saveRunState,
    sanitizeConfig,
} from './storage';
import {
    DIGIT_CONTRACTS,
    type ActivityKind,
    type AnalyserConfig,
    type AnalyserState,
    type Candidate,
    type ContractRange,
    type DecisionThreshold,
    type DemoAccount,
    type DigitContract,
    type Integrity,
    type LockRecord,
    type LockState,
    type MarketInfo,
    type Outcome,
    type PerformanceRecord,
    type ProposalState,
    type SessionStats,
    type TickRecord,
} from './types';
 
export type AnalyserApi = {
    send: (payload: Record<string, unknown>) => Promise<any>;
    onMessage: () => {
        subscribe: (callback: (message: { data: Record<string, any> }) => void) => { unsubscribe: () => void };
    };
    /** Present on DerivAPIBasic; used to detect a replaced socket. */
    connection?: {
        readyState?: number;
        addEventListener?: (type: string, listener: () => void) => void;
        removeEventListener?: (type: string, listener: () => void) => void;
    };
};
 
type ControllerOptions = {
    analysis_interval_ms?: number;
    proposal_interval_ms?: number;
    clock?: () => number;
};
 
const digitApi = () => (api_base as unknown as { api?: AnalyserApi }).api ?? null;
 
const accountInfo = (): Record<string, any> =>
    ((api_base as unknown as { account_info?: Record<string, any> }).account_info ?? {}) as Record<string, any>;
 
const freshSession = (): SessionStats => ({
    proposals: 0,
    locks: 0,
    cancelled: 0,
    paper_tests: 0,
    demo_trades: 0,
    wins: 0,
    losses: 0,
    net: 0,
    consecutive_losses: 0,
});
 
const TERMINAL_LOCK_STATES: LockState[] = ['COMPLETED', 'REJECTED', 'LOCK_CANCELLED'];
const ACTIVE_LOCK_STATES: LockState[] = [
    'CANDIDATE_FOUND',
    'VALIDATING',
    'TARGET_ACQUIRED',
    'TARGET_LOCKED',
    'COUNTDOWN',
    'READY_TO_EXECUTE',
    'EXECUTING',
    'CONTRACT_ACTIVE',
];
 
const isActiveLock = (lock: LockRecord | null): boolean => Boolean(lock && ACTIVE_LOCK_STATES.includes(lock.state));
const isTerminalLock = (lock: LockRecord | null): boolean => Boolean(lock && TERMINAL_LOCK_STATES.includes(lock.state));
 
const errorText = (error: unknown): string => {
    const api_error = (error as { error?: { message?: string; code?: string } })?.error;
    if (api_error?.message) return api_error.message;
    if (error instanceof Error) return error.message;
    return 'Unexpected error';
};
 
const uniqueId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
 
const parseDuration = (duration: string | undefined, fallback: number): number => {
    const parsed = parseInt(String(duration ?? ''), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};
 
const durationUnit = (duration: string | undefined): string => String(duration ?? '').replace(/^\d+/, '') || 't';
 
const withTimeout = async <T>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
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
 
export class DigitAnalyserController {
    private state: AnalyserState;
    private listeners = new Set<() => void>();
    private api: AnalyserApi | null = null;
    private message_subscription: { unsubscribe: () => void } | null = null;
    private records: TickRecord[] = [];
    private integrity: Integrity = emptyIntegrity();
    private seq = 0;
    private version = 0;
    private last_analysis_at = 0;
    private last_proposal_at = 0;
    private proposal_cache = new Map<string, { pricing: Pricing; ts: number }>();
    private proposal_in_flight = false;
    private proposal_errors = new Map<string, number>();
    private tick_subscription_id: string | null = null;
    private tick_retry_timer: ReturnType<typeof setTimeout> | null = null;
    private current_symbol: string | null = null;
    private lock_cooldown_until = 0;
    private paper_ticket: { lock_id: string; entry_index: number; expiry_index: number } | null = null;
    private contract_subscription_id: string | null = null;
    private active_contract_id: number | null = null;
    private disposing = false;
    private architect_in_flight = false;
    private analysis_interval_ms: number;
    private proposal_interval_ms: number;
    private clock: () => number;
 
    constructor(options: ControllerOptions = {}) {
        this.analysis_interval_ms = options.analysis_interval_ms ?? 1000;
        this.proposal_interval_ms = options.proposal_interval_ms ?? 4000;
        this.clock = options.clock ?? (() => Date.now());
        this.state = {
            status: 'idle',
            message: 'Attach to the trading connection to begin.',
            attached: false,
            config: loadConfig(),
            markets: [],
            contracts: [],
            snapshot: null,
            proposal: null,
            lock: null,
            performance: loadPerformance(),
            activity: loadActivity(),
            backtest: null,
            demo: null,
            architect: {
                status: 'idle',
                message: 'No signal has been sent to the AI Architect yet.',
                conversation_id: null,
                last_at: null,
                spec: null,
            },
            session: freshSession(),
            ticks_collected: 0,
            buffered_ticks: 0,
            last_tick_ts: null,
            busy: false,
        };
    }
 
    getState = (): AnalyserState => this.state;
 
    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };
 
    private set(partial: Partial<AnalyserState>) {
        this.state = { ...this.state, ...partial };
        this.listeners.forEach(listener => listener());
    }
 
    private log(kind: ActivityKind, message: string) {
        const entry = { id: uniqueId('act'), ts: this.clock(), kind, message };
        const activity = [...this.state.activity, entry].slice(-300);
        saveActivity(activity);
        this.set({ activity });
    }
 
    private readAccount(): DemoAccount | null {
        const info = accountInfo();
        const loginid = String(info.loginid ?? info.login_id ?? '');
        if (!loginid) return null;
        return {
            loginid,
            currency: String(info.currency ?? 'USD'),
            is_virtual: Boolean(info.is_virtual) || isDemoAccount(loginid),
        };
    }
 
    private get currency(): string {
        return this.state.demo?.currency || String(accountInfo().currency ?? 'USD');
    }
 
    private get authorized(): boolean {
        return Boolean((api_base as unknown as { is_authorized?: boolean }).is_authorized);
    }
 
    // ── connection lifecycle ────────────────────────────────────────────
 
    attach(api?: AnalyserApi | null) {
        const target = api ?? digitApi();
        if (!target) return;
        if (this.api === target) {
            this.set({ attached: true });
            return;
        }
        this.detach();
        this.disposing = false;
        this.api = target;
        this.message_subscription = target.onMessage().subscribe(({ data }) => this.handleMessage(data));
        this.set({ attached: true, demo: this.readAccount() });
        this.log('info', 'Digits intelligence agent attached to the app connection.');
        void this.bootstrap();
    }
 
    detach() {
        this.disposing = true;
        this.message_subscription?.unsubscribe();
        this.message_subscription = null;
        this.forgetTickStream();
        this.forgetContractStream();
        this.api = null;
        this.set({ attached: false });
    }
 
    private async bootstrap() {
        const loaded = await this.refreshMarkets();
        if (!loaded || this.disposing) return;
        const saved = loadRunState();
        if (saved) {
            await this.loadSymbol(this.state.config.symbol || this.pickDefaultSymbol(), { silent: true });
            if (this.disposing) return;
            this.set({
                status: saved,
                message: saved === 'running' ? 'Resumed from the previous session.' : 'Paused (restored).',
            });
            if (saved === 'running') {
                this.log('info', 'Resumed the background analysis after reload.');
                this.analyseNow();
            }
        }
    }
 
    async refreshMarkets(): Promise<boolean> {
        const api = this.api;
        if (!api) return false;
        try {
            const response = await withTimeout(
                api.send({ active_symbols: 'full', contract_type: DIGIT_CONTRACTS.slice() }),
                15000,
                'active_symbols'
            );
            const raw = (response?.active_symbols ?? []) as Record<string, any>[];
            const markets: MarketInfo[] = raw
                .map(item => ({
                    symbol: String(item.underlying_symbol ?? ''),
                    name: String(item.underlying_symbol_name ?? item.underlying_symbol ?? ''),
                    market: String(item.market ?? ''),
                    submarket: String(item.submarket ?? ''),
                    market_name: String(item.market_display_name ?? item.market ?? ''),
                    pip_size: pipSizeFromPip(Number(item.pip_size)),
                    is_open: Number(item.exchange_is_open) === 1 && Number(item.is_trading_suspended) !== 1,
                }))
                .filter(market => market.symbol);
            if (!markets.length) {
                this.log('error', 'No markets with digit contracts were returned.');
                return false;
            }
            const symbol = markets.some(market => market.symbol === this.state.config.symbol)
                ? this.state.config.symbol
                : this.pickDefaultSymbol(markets);
            this.set({ markets });
            if (symbol !== this.state.config.symbol) this.updateConfig({ symbol }, { silent: true, reload: false });
            return true;
        } catch (error) {
            this.log('error', `Market discovery failed: ${errorText(error)}`);
            return false;
        }
    }
 
    private pickDefaultSymbol(markets?: MarketInfo[]): string {
        const list = markets ?? this.state.markets;
        const preferred = ['R_100', 'R_50', 'R_75', 'R_10', '1HZ100V'];
        for (const candidate of preferred) {
            const match = list.find(market => market.symbol === candidate && market.is_open);
            if (match) return match.symbol;
        }
        return list.find(market => market.is_open)?.symbol ?? list[0]?.symbol ?? '';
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
 
    private forgetContractStream() {
        if (this.contract_subscription_id && this.api) {
            this.api.send({ forget: this.contract_subscription_id }).catch(() => undefined);
        }
        this.contract_subscription_id = null;
        this.active_contract_id = null;
    }
 
    // ── configuration and symbol ────────────────────────────────────────
 
    updateConfig(patch: Partial<AnalyserConfig>, options: { silent?: boolean; reload?: boolean } = {}) {
        const config = sanitizeConfig({ ...this.state.config, ...patch });
        const symbolChanged = config.symbol !== this.state.config.symbol;
        this.set({ config });
        saveConfig(config);
        if (!options.silent) this.log('info', 'Configuration updated.');
        if (options.reload !== false && symbolChanged && this.api && this.current_symbol !== config.symbol) {
            void this.loadSymbol(config.symbol);
        } else if (!options.silent && this.state.status === 'running') {
            this.analyseNow();
        }
    }
 
    selectSymbol(symbol: string) {
        this.updateConfig({ symbol });
    }
 
    setThreshold(threshold: DecisionThreshold) {
        this.updateConfig({ threshold });
    }
 
    async loadSymbol(symbol: string, options: { silent?: boolean } = {}) {
        const api = this.api;
        if (!api || !symbol) return;
        if (!options.silent) this.set({ busy: true });
        this.forgetTickStream();
        this.forgetContractStream();
        this.records = [];
        this.integrity = emptyIntegrity();
        this.seq = 0;
        this.paper_ticket = null;
        this.proposal_cache.clear();
        this.current_symbol = symbol;
        this.set({ snapshot: null, proposal: null, buffered_ticks: 0, contracts: [], lock: null, backtest: null });
 
        const market = this.state.markets.find(item => item.symbol === symbol) ?? null;
        const pip_size = market?.pip_size ?? 2;
 
        try {
            const contracts_response = await withTimeout(
                api.send({ contracts_for: symbol }),
                15000,
                'contracts_for'
            );
            if (this.disposing || this.current_symbol !== symbol) return;
            this.set({ contracts: this.mapContractRanges(contracts_response) });
 
            const history = await withTimeout(
                api.send({ ticks_history: symbol, end: 'latest', start: 1, count: TICK_BUFFER_LIMIT, style: 'ticks' }),
                20000,
                'ticks_history'
            );
            if (this.disposing || this.current_symbol !== symbol) return;
 
            const prices = (history?.history?.prices ?? []) as number[];
            const times = (history?.history?.times ?? []) as number[];
            const records: TickRecord[] = [];
            let accepted = 0;
            let invalid = 0;
            prices.forEach((price, index) => {
                const result = buildTickRecord(
                    { symbol, epoch: Number(times[index] ?? 0), quote: Number(price) },
                    { pip_size, seq: records.length, source: 'history' }
                );
                if (result.ok) {
                    records.push(result.record);
                    accepted++;
                } else {
                    invalid++;
                }
            });
            this.records = records;
            this.seq = records.length;
            this.integrity = { accepted, duplicates: 0, out_of_order: 0, invalid };
            this.set({ buffered_ticks: records.length, ticks_collected: records.length });
            if (!options.silent) {
                this.log('info', `Loaded ${records.length} ticks for ${market?.name ?? symbol}.`);
            }
            this.subscribeTicks(symbol);
            this.ensureContractAvailable();
            this.analyseNow();
        } catch (error) {
            this.log('error', `Could not load ${symbol}: ${errorText(error)}`);
            this.set({ status: 'error', message: `Could not load ${symbol}.` });
        } finally {
            if (!options.silent) this.set({ busy: false });
        }
    }
 
    private mapContractRanges(response: Record<string, any> | undefined): ContractRange[] {
        const available = (response?.contracts_for?.available ?? []) as Record<string, any>[];
        const ranges = new Map<DigitContract, ContractRange>();
        available.forEach(contract => {
            const type = String(contract.contract_type ?? '') as DigitContract;
            if (!DIGIT_CONTRACTS.includes(type)) return;
            const min = parseDuration(contract.min_contract_duration, 1);
            const max = parseDuration(contract.max_contract_duration, 10);
            const unit = durationUnit(contract.min_contract_duration);
            const existing = ranges.get(type);
            if (existing) {
                existing.min = Math.min(existing.min, min);
                existing.max = Math.max(existing.max, max);
            } else {
                ranges.set(type, { contract: type, min, max, unit });
            }
        });
        return Array.from(ranges.values());
    }
 
    private ensureContractAvailable() {
        const ranges = this.state.contracts;
        if (!ranges.length) return;
        if (!ranges.some(range => range.contract === this.state.config.contract)) {
            const fallback = ranges[0].contract;
            this.updateConfig({ contract: fallback, barrier: 'auto' }, { silent: true });
            this.log('info', `${this.state.config.contract} is not offered on this market; switched to ${fallback}.`);
        }
    }
 
    private subscribeTicks(symbol: string) {
        const api = this.api;
        if (!api) return;
        api.send({ ticks: symbol, subscribe: 1 })
            .then(response => {
                if (this.disposing || this.current_symbol !== symbol) {
                    const id = response?.subscription?.id;
                    if (id) api.send({ forget: id }).catch(() => undefined);
                    return;
                }
                this.tick_subscription_id = response?.subscription?.id ?? null;
            })
            .catch(error => {
                // A running bot or the digits page may own the stream; its ticks
                // still reach our listener. Retry so the analyser survives the
                // owner unmounting and forgetting its subscription.
                if (this.disposing || this.current_symbol !== symbol) return;
                if (this.tick_retry_timer) return;
                this.tick_retry_timer = setTimeout(() => {
                    this.tick_retry_timer = null;
                    if (!this.disposing && this.current_symbol === symbol) this.subscribeTicks(symbol);
                }, 5000);
                this.log('info', `Live tick stream is held elsewhere; retrying shortly (${errorText(error)}).`);
            });
    }
 
    // ── messages ────────────────────────────────────────────────────────
 
    private handleMessage(data: Record<string, any>) {
        if (!data || this.disposing) return;
        if (data.msg_type === 'tick' && data.tick) {
            this.handleTick(data.tick as Record<string, any>);
            return;
        }
        if (data.msg_type === 'proposal_open_contract') {
            const id = data.subscription?.id;
            if (this.contract_subscription_id && id !== this.contract_subscription_id) return;
            this.handleContractUpdate(data.proposal_open_contract as Record<string, any>);
        }
    }
 
    private handleTick(tick: Record<string, any>) {
        const symbol = String(tick.symbol ?? '');
        if (!symbol || symbol !== this.current_symbol) return;
        const market = this.state.markets.find(item => item.symbol === symbol);
        const pip_size = Number(tick.pip_size) >= 0 ? Number(tick.pip_size) : (market?.pip_size ?? 2);
        const previous = this.records[this.records.length - 1] ?? null;
        const result = buildTickRecord(
            { symbol, epoch: Number(tick.epoch), quote: Number(tick.quote), pip_size },
            {
                pip_size,
                seq: this.seq,
                source: 'live',
                previous_epoch: previous && previous.symbol === symbol ? previous.epoch : null,
            }
        );
        if (!result.ok) {
            this.integrity = { ...this.integrity, invalid: this.integrity.invalid + 1 };
            return;
        }
        if (result.duplicate) {
            this.integrity = { ...this.integrity, duplicates: this.integrity.duplicates + 1 };
            return;
        }
        if (result.out_of_order) {
            this.integrity = { ...this.integrity, out_of_order: this.integrity.out_of_order + 1 };
            return;
        }
 
        this.records.push(result.record);
        this.seq++;
        if (this.records.length > TICK_BUFFER_LIMIT) this.records = this.records.slice(-TICK_BUFFER_LIMIT);
        this.integrity = { ...this.integrity, accepted: this.integrity.accepted + 1 };
        this.set({
            buffered_ticks: this.records.length,
            last_tick_ts: this.clock(),
            ticks_collected: this.state.ticks_collected + 1,
        });
 
        if (this.state.status !== 'running') return;
        this.runTickDrivenWork();
    }
 
    private runTickDrivenWork() {
        this.settlePaperIfDue();
        const lock = this.state.lock;
        const needsFreshEvidence = lock && ACTIVE_LOCK_STATES.includes(lock.state);
        const now = this.clock();
        const due = now - this.last_analysis_at >= this.analysis_interval_ms;
        if (due || needsFreshEvidence) this.analyseNow();
        this.advanceCountdown();
    }
 
    // ── analysis ────────────────────────────────────────────────────────
 
    analyseNow() {
        const architect = this.state.architect;
        if (
            architect.status === 'running' &&
            architect.last_at !== null &&
            this.clock() - architect.last_at > 10000 &&
            !isBotRunning()
        ) {
            this.set({
                architect: {
                    ...architect,
                    status: 'ready',
                    message: 'The analyser bot is no longer running (stopped or trade limit reached).',
                },
            });
        }
        const market = this.state.markets.find(item => item.symbol === this.current_symbol) ?? null;
        const config = this.state.config;
        const pricing = this.pricingForCurrentBest();
        this.version++;
        const snapshot = analyse({
            records: this.records,
            config,
            market,
            pricing,
            integrity: this.integrity,
            version: this.version,
        });
        this.last_analysis_at = this.clock();
        if (!snapshot) return;
        this.set({ snapshot });
        if (
            this.state.status === 'running' &&
            this.state.message !== 'Analysing digit distributions in the background.'
        ) {
            this.set({ message: 'Analysing digit distributions in the background.' });
        }
 
        const best = snapshot.report.best;
        if (best && this.state.status === 'running') void this.ensurePricing(best);
        if (this.state.status !== 'running') return;
 
        const lock = this.state.lock;
        if (isTerminalLock(lock) && this.clock() >= this.lock_cooldown_until && lock) {
            this.set({ lock: null });
        }
        if (
            config.auto_lock &&
            !isActiveLock(this.state.lock) &&
            snapshot.decision.kind === 'signal' &&
            this.clock() >= this.lock_cooldown_until
        ) {
            this.startLock({ manual: false });
        }
    }
 
    /**
     * Every quote is stored per target. The leader digit changes between ticks,
     * so a single-slot cache would almost never line up with it; quotes stay
     * indicative for 60 seconds and execution always re-quotes.
     */
    private pricingForCurrentBest(): EnginePricing {
        const best = this.state.snapshot?.report.best;
        if (!best) return null;
        const entry = this.proposal_cache.get(this.proposalKey(this.state.config.contract, best.target));
        if (!entry || this.clock() - entry.ts >= 60000) return null;
        return {
            pricing: entry.pricing,
            contract: this.state.config.contract,
            target: best.target,
        };
    }
 
    private proposalKey(contract: DigitContract, target: number | null): string {
        return `${contract}:${target === null ? 'none' : target}`;
    }
 
    private async ensurePricing(candidate: Candidate) {
        const config = this.state.config;
        const key = this.proposalKey(config.contract, candidate.target);
        const cache = this.proposal_cache.get(key);
        const freshEnough = Boolean(cache) && this.clock() - (cache?.ts ?? 0) < 30000;
        if (freshEnough || this.proposal_in_flight || !this.api) return;
        if (this.clock() - this.last_proposal_at < this.proposal_interval_ms) return;
        const failed_at = this.proposal_errors.get(key);
        if (failed_at !== undefined && this.clock() - failed_at < 30000) return;
        await this.requestPricing(candidate.target, { fresh: false });
    }
 
    private async requestPricing(target: number | null, options: { fresh: boolean }): Promise<Pricing> {
        const api = this.api;
        if (!api) return null;
        const config = this.state.config;
        const key = this.proposalKey(config.contract, target);
        if (!options.fresh && this.clock() - this.last_proposal_at < this.proposal_interval_ms) {
            return this.proposal_cache.get(key)?.pricing ?? null;
        }
        if (this.proposal_in_flight) return this.proposal_cache.get(key)?.pricing ?? null;
 
        this.proposal_in_flight = true;
        this.last_proposal_at = this.clock();
        try {
            const range = this.state.contracts.find(item => item.contract === config.contract);
            const duration = Math.min(Math.max(config.duration_ticks, range?.min ?? 1), range?.max ?? config.duration_ticks);
            const payload: Record<string, unknown> = {
                proposal: 1,
                amount: config.stake,
                basis: 'stake',
                contract_type: config.contract,
                currency: this.currency,
                underlying_symbol: this.current_symbol,
                duration: Math.max(1, duration),
                duration_unit: range?.unit ?? 't',
            };
            if (target !== null) payload.barrier = target;
            const response = await withTimeout(api.send(payload), 15000, 'proposal');
            const proposal = response?.proposal;
            if (!proposal) throw new Error(String(response?.error?.message ?? 'No proposal price returned.'));
            const pricing: Pricing = {
                ask_price: Number(proposal.ask_price),
                payout: Number(proposal.payout),
            };
            if (!Number.isFinite(pricing.ask_price) || !Number.isFinite(pricing.payout) || pricing.payout <= 0) {
                throw new Error('Proposal returned an invalid price.');
            }
            this.proposal_cache.set(key, { pricing, ts: this.clock() });
            this.set({
                proposal: {
                    id: String(proposal.id ?? ''),
                    ask_price: pricing.ask_price,
                    payout: pricing.payout,
                    longcode: String(proposal.longcode ?? ''),
                    target,
                    contract: config.contract,
                    ts: this.clock(),
                },
                session: { ...this.state.session, proposals: this.state.session.proposals + 1 },
            });
            this.proposal_errors.delete(key);
            return pricing;
        } catch (error) {
            const message = errorText(error);
            this.proposal_errors.set(key, this.clock());
            this.log('error', `Pricing unavailable for ${key}: ${message}`);
            return null;
        } finally {
            this.proposal_in_flight = false;
        }
    }
 
    // ── lock state machine ──────────────────────────────────────────────
 
    /** Manual acquisition uses the same gate as auto-lock; no bypass exists. */
    lockNow() {
        if (!isActiveLock(this.state.lock)) this.startLock({ manual: true });
    }
 
    /** Build the current locked signal as a bot in the AI Architect. */
    syncArchitectNow() {
        const snapshot = this.state.snapshot;
        if (!snapshot) {
            this.log('info', 'No analysis is available yet, so nothing was sent to the AI Architect.');
            return;
        }
        if (snapshot.decision.kind !== 'signal') {
            this.log('info', 'No signal is active, so nothing was sent to the AI Architect.');
            return;
        }
        void this.runArchitectSync(snapshot.decision.candidate, { manual: true });
    }
 
    private sameArchitectSpec(spec: ArchitectSignalInput, architect = this.state.architect): boolean {
        return Boolean(
            architect.spec &&
                architect.spec.symbol === spec.symbol &&
                architect.spec.contract === spec.contract &&
                architect.spec.target === spec.target &&
                architect.spec.stake === spec.stake &&
                architect.spec.duration_ticks === spec.duration_ticks &&
                architect.spec.bulk_trades === (spec.bulk_trades ?? 1)
        );
    }
 
    private async runArchitectSync(candidate: Candidate, options: { manual: boolean }) {
        const config = this.state.config;
        if (this.architect_in_flight) {
            if (options.manual) this.log('info', 'The AI Architect is already applying a signal.');
            return;
        }
        const snapshot = this.state.snapshot;
        const symbol = snapshot?.symbol ?? config.symbol;
        const market = marketRefFromInfo(this.state.markets.find(item => item.symbol === symbol) ?? null);
        const spec: ArchitectSignalInput = {
            symbol,
            market,
            contract: candidate.contract,
            target: candidate.target,
            label: candidate.label,
            stake: config.stake,
            duration_ticks: config.duration_ticks,
            bulk_trades: config.bulk_trades,
            max_runs: config.max_trades,
            stop_loss: config.max_loss,
            probability: candidate.probability,
            probability_low: candidate.probability_low,
            quality: snapshot?.layers.match.label ?? null,
            baseline: snapshot?.layers.window ?? 0,
            agreement: snapshot?.agreement ?? 0,
            autorun: config.architect_autorun,
            allow_live: config.live_execution === true,
            may_stop_running: this.state.architect.status === 'running',
        };
 
        if (!options.manual) {
            const architect = this.state.architect;
            if (this.sameArchitectSpec(spec, architect)) {
                if (architect.status === 'ready') return;
                if (architect.status === 'running' && isBotRunning()) return;
            }
            if (architect.status === 'error' && this.clock() - (architect.last_at ?? 0) < 30000) return;
        }
 
        this.architect_in_flight = true;
        this.set({
            architect: {
                status: 'building',
                message: `Building ${candidate.label} in the AI Architect…`,
                conversation_id: this.state.architect.conversation_id,
                last_at: this.clock(),
                spec: {
                    symbol,
                    contract: candidate.contract,
                    target: candidate.target,
                    label: candidate.label,
                    stake: config.stake,
                    duration_ticks: config.duration_ticks,
                    bulk_trades: config.bulk_trades,
                },
            },
        });
        this.log('info', `Sending ${candidate.label} on ${symbol} to the AI Architect.`);
        try {
            const outcome = await syncArchitectSignal(spec);
            this.set({
                architect: {
                    status: outcome.status,
                    message: outcome.message,
                    conversation_id: outcome.conversation_id,
                    last_at: this.clock(),
                    spec: this.state.architect.spec,
                },
            });
            const kind: ActivityKind = outcome.ok ? (outcome.running ? 'demo' : 'info') : outcome.status === 'skipped' ? 'info' : 'error';
            this.log(kind, outcome.message);
        } catch (error) {
            const message = `AI Architect sync failed: ${errorText(error)}`;
            this.set({
                architect: {
                    ...this.state.architect,
                    status: 'error',
                    message,
                    last_at: this.clock(),
                },
            });
            this.log('error', message);
        } finally {
            this.architect_in_flight = false;
        }
    }
 
    /** Stops only a bot this analyser started; a user's own bot is left alone. */
    private stopArchitectBot(reason: string) {
        if (this.state.architect.status !== 'running') return;
        const result = stopExecution();
        this.set({
            architect: {
                ...this.state.architect,
                status: 'ready',
                message: `Analyser ${reason}; ${result.message}`,
                last_at: this.clock(),
            },
        });
        this.log('info', `AI Architect bot stop requested: ${result.message}`);
    }
 
    private rejectLock(reason: string, candidate: Candidate | null) {
        const snapshot = this.state.snapshot;
        const lock: LockRecord = {
            id: uniqueId('lock'),
            state: 'REJECTED',
            symbol: this.state.config.symbol,
            contract: this.state.config.contract,
            target: candidate?.target ?? null,
            label: candidate?.label ?? 'No candidate',
            probability: candidate?.probability ?? 0,
            probability_low: candidate?.probability_low ?? 0,
            break_even: candidate?.break_even ?? null,
            expected_value: candidate?.expected_value ?? null,
            stake: this.state.config.stake,
            duration_ticks: this.state.config.duration_ticks,
            countdown_ticks: this.state.config.countdown_ticks,
            entry_ticks_remaining: this.state.config.countdown_ticks,
            proposal: null,
            created_at: this.clock(),
            locked_at: null,
            model_version: snapshot?.report.model_version ?? 'unknown',
            snapshot_summary: {
                sample_size: snapshot?.sample_size ?? 0,
                agreement: snapshot?.agreement ?? 0,
                digits: snapshot?.digits.map(row => row.count) ?? [],
            },
            reason,
        };
        this.set({ lock });
        this.log('signal', `Lock rejected: ${reason}`);
    }
 
    private startLock({ manual }: { manual: boolean }) {
        const snapshot = this.state.snapshot;
        const config = this.state.config;
        if (!snapshot || this.state.status !== 'running') return;
        if (this.clock() < this.lock_cooldown_until) return;
        if (snapshot.decision.kind !== 'signal') {
            if (manual) this.log('info', 'No signal can be locked right now.');
            return;
        }
        const candidate = snapshot.decision.candidate;
        const gate = isCandidateViable(candidate, config);
        if (!gate.ok) {
            if (manual) this.log('signal', `Lock rejected: ${gate.reason}`);
            return;
        }
        const key = this.proposalKey(config.contract, candidate.target);
        const fresh = this.proposal_cache.get(key);
        if (!candidate.priced || !fresh || this.clock() - fresh.ts > 60000) {
            if (manual) this.log('info', 'Waiting for a fresh proposal before locking.');
            void this.ensurePricing(candidate);
            return;
        }
 
        const now = this.clock();
        const lock: LockRecord = {
            id: uniqueId('lock'),
            state: 'CANDIDATE_FOUND',
            symbol: snapshot.symbol,
            contract: config.contract,
            target: candidate.target,
            label: candidate.label,
            probability: candidate.probability,
            probability_low: candidate.probability_low,
            break_even: candidate.break_even,
            expected_value: candidate.expected_value,
            stake: config.stake,
            duration_ticks: config.duration_ticks,
            countdown_ticks: config.countdown_ticks,
            entry_ticks_remaining: config.countdown_ticks,
            proposal: fresh.pricing
                ? {
                      id: this.state.proposal?.id ?? '',
                      ask_price: fresh.pricing.ask_price,
                      payout: fresh.pricing.payout,
                  }
                : null,
            created_at: now,
            locked_at: null,
            model_version: snapshot.report.model_version,
            snapshot_summary: {
                sample_size: snapshot.sample_size,
                agreement: snapshot.agreement,
                digits: snapshot.digits.map(row => row.count),
            },
            reason: snapshot.decision.reasons.join(' '),
        };
        this.set({
            lock,
            session: { ...this.state.session, locks: this.state.session.locks + 1 },
        });
        this.log('signal', `Candidate found: ${lock.label} at ${(lock.probability * 100).toFixed(2)}%.`);
 
        this.set({ lock: { ...lock, state: 'VALIDATING' } });
        const still_viable = isCandidateViable(candidate, config);
        const contract_best = snapshot.report.best;
        const cached_quote = this.proposal_cache.get(this.proposalKey(config.contract, candidate.target));
        const pricing_still_matches = Boolean(cached_quote) && this.clock() - (cached_quote?.ts ?? 0) <= 60000;
        if (!still_viable.ok) {
            this.rejectLock(still_viable.reason, candidate);
            return;
        }
        if (!contract_best || contract_best.target !== candidate.target) {
            this.rejectLock('The best target changed during validation.', candidate);
            return;
        }
        if (!pricing_still_matches) {
            this.rejectLock('The proposal price expired during validation.', candidate);
            return;
        }
        this.set({ lock: { ...this.state.lock!, state: 'TARGET_ACQUIRED' } });
        this.set({
            lock: { ...this.state.lock!, state: 'TARGET_LOCKED', locked_at: this.clock() },
        });
        this.log('lock', `Target locked: ${lock.label}.`);
        if (this.state.config.architect_sync) void this.runArchitectSync(candidate, { manual: false });
 
        if (lock.countdown_ticks <= 0) {
            this.set({ lock: { ...this.state.lock!, state: 'READY_TO_EXECUTE' } });
            void this.executeLock();
        } else {
            this.set({
                lock: {
                    ...this.state.lock!,
                    state: 'COUNTDOWN',
                    entry_ticks_remaining: lock.countdown_ticks,
                },
            });
            this.log('lock', `Waiting ${lock.countdown_ticks} ticks before entry.`);
        }
    }
 
    private advanceCountdown() {
        const lock = this.state.lock;
        if (!lock || lock.state !== 'COUNTDOWN') return;
        const snapshot = this.state.snapshot;
        const candidate = snapshot?.report.candidates.find(
            item => item.contract === lock.contract && item.target === lock.target
        );
        if (!snapshot || !candidate) {
            this.cancelLock('Evidence disappeared while waiting for entry.');
            return;
        }
        const gate = isCandidateViable(candidate, this.state.config);
        if (!gate.ok) {
            this.cancelLock(`Evidence invalidated before entry: ${gate.reason}`);
            return;
        }
        const remaining = lock.entry_ticks_remaining - 1;
        if (remaining > 0) {
            this.set({ lock: { ...lock, entry_ticks_remaining: remaining } });
            return;
        }
        this.set({ lock: { ...lock, entry_ticks_remaining: 0, state: 'READY_TO_EXECUTE' } });
        void this.executeLock();
    }
 
    cancelLock(reason = 'Cancelled by the user.') {
        const lock = this.state.lock;
        if (!lock || !isActiveLock(lock)) return;
        if (lock.state === 'CONTRACT_ACTIVE' || lock.state === 'EXECUTING') {
            this.log('error', 'A contract is already active; it cannot be cancelled.');
            return;
        }
        this.paper_ticket = null;
        this.set({
            lock: { ...lock, state: 'LOCK_CANCELLED', cancelled_reason: reason },
            session: { ...this.state.session, cancelled: this.state.session.cancelled + 1 },
        });
        this.lock_cooldown_until = this.clock() + 3000;
        this.log('lock', `Lock cancelled: ${reason}`);
    }
 
    private canExecute(): { ok: boolean; reason: string } {
        const session = this.state.session;
        const config = this.state.config;
        if (session.demo_trades >= config.max_trades) {
            return { ok: false, reason: `Trade limit reached (${config.max_trades}).` };
        }
        if (session.net <= -Math.abs(config.max_loss)) {
            return { ok: false, reason: `Loss limit reached (${config.max_loss.toFixed(2)}).` };
        }
        if (session.consecutive_losses >= config.stop_after_losses) {
            return { ok: false, reason: `Stopped after ${config.stop_after_losses} consecutive losses.` };
        }
        return { ok: true, reason: '' };
    }
 
    private stopForLimit(reason: string) {
        this.log('error', reason);
        this.cancelLock(reason);
        this.stop(reason);
    }
 
    private async executeLock() {
        const lock = this.state.lock;
        if (!lock || lock.state !== 'READY_TO_EXECUTE') return;
        const limits = this.canExecute();
        if (!limits.ok) {
            this.stopForLimit(limits.reason);
            return;
        }
        const config = this.state.config;
        if (config.architect_sync && config.architect_autorun) {
            // One execution path only: the Blockly bot places the trades.
            const architect = this.state.architect;
            this.set({
                lock: {
                    ...lock,
                    state: 'COMPLETED',
                    cancelled_reason: `Execution delegated to the AI Architect bot (${architect.status}).`,
                },
            });
            this.lock_cooldown_until = this.clock() + 5000;
            this.log(
                architect.status === 'running' ? 'demo' : 'info',
                `Entry delegated to the AI Architect bot (${architect.status}).`
            );
            return;
        }
        if (!config.demo_execution) {
            this.startPaperTicket(lock);
            return;
        }
        this.refreshDemoAccount();
        const demo = this.state.demo?.is_virtual === true;
        if (!demo && config.live_execution !== true) {
            this.rejectExecution(
                lock,
                'This is a real account and live trading is off. Turn on live trading in the analyser settings to place this trade, or switch to a demo account for demo execution.'
            );
            return;
        }
        if (!this.authorized) {
            this.rejectExecution(lock, `You must be logged in to place a ${demo ? 'demo' : 'live'} trade.`);
            return;
        }
        await this.executeDemoTrade(lock);
    }
 
    private refreshDemoAccount() {
        const demo = this.readAccount();
        if (demo) this.set({ demo });
    }
 
    private rejectExecution(lock: LockRecord, reason: string) {
        this.set({ lock: { ...lock, state: 'REJECTED', cancelled_reason: reason } });
        this.lock_cooldown_until = this.clock() + 5000;
        this.log('error', reason);
    }
 
    private startPaperTicket(lock: LockRecord) {
        const entry_index = this.records.length;
        this.paper_ticket = {
            lock_id: lock.id,
            entry_index,
            expiry_index: entry_index + Math.max(1, lock.duration_ticks) - 1,
        };
        this.set({ lock: { ...lock, state: 'CONTRACT_ACTIVE' } });
        this.log(
            'demo',
            `Paper test started for ${lock.label}; result after ${lock.duration_ticks} ticks (no money involved).`
        );
    }
 
    private settlePaperIfDue() {
        const ticket = this.paper_ticket;
        if (!ticket) return;
        if (this.records.length <= ticket.expiry_index) return;
        const lock = this.state.lock;
        if (!lock || lock.id !== ticket.lock_id || lock.state !== 'CONTRACT_ACTIVE') {
            this.paper_ticket = null;
            return;
        }
        const expiry = this.records[ticket.expiry_index];
        this.paper_ticket = null;
        const won = expiry ? this.winningDigitsForLock(lock).includes(expiry.digit) : false;
        const outcome: Outcome = won ? 'paper_won' : 'paper_lost';
        const pricing = lock.break_even ? { ask: lock.stake, payout: lock.stake / lock.break_even } : null;
        const profit = pricing ? (won ? pricing.payout - pricing.ask : -pricing.ask) : null;
        this.recordOutcome(lock, outcome, expiry?.digit ?? -1, profit, null, 'paper', null);
    }
 
    private winningDigitsForLock(lock: LockRecord): number[] {
        const winning: number[] = [];
        for (let digit = 0; digit <= 9; digit++) {
            const settles =
                lock.contract === 'DIGITOVER'
                    ? lock.target !== null && digit > lock.target
                    : lock.contract === 'DIGITUNDER'
                      ? lock.target !== null && digit < lock.target
                      : lock.contract === 'DIGITMATCH'
                        ? digit === lock.target
                        : lock.contract === 'DIGITDIFF'
                          ? digit !== lock.target
                          : lock.contract === 'DIGITEVEN'
                            ? digit % 2 === 0
                            : digit % 2 === 1;
            if (settles) winning.push(digit);
        }
        return winning;
    }
 
    private async executeDemoTrade(lock: LockRecord) {
        const api = this.api;
        if (!api) return;
        this.set({ lock: { ...lock, state: 'EXECUTING' }, busy: true });
        try {
            const pricing = await this.requestPricing(lock.target, { fresh: true });
            if (!pricing) throw new Error('No fresh proposal was available.');
            const proposal_state = this.state.proposal;
            if (!proposal_state || proposal_state.contract !== lock.contract) {
                throw new Error('The proposal did not match the locked contract.');
            }
            const buy_response = await withTimeout(
                api.send({ buy: proposal_state.id, price: String(pricing.ask_price) }),
                20000,
                'buy'
            );
            const buy = buy_response?.buy;
            if (!buy?.contract_id) throw new Error(String(buy_response?.error?.message ?? 'Buy was rejected.'));
            this.active_contract_id = Number(buy.contract_id);
            this.set({
                lock: {
                    ...this.state.lock!,
                    state: 'CONTRACT_ACTIVE',
                    proposal: {
                        id: proposal_state.id,
                        ask_price: pricing.ask_price,
                        payout: pricing.payout,
                    },
                },
            });
            this.log(
                'demo',
                `${this.state.demo?.is_virtual === false ? 'Live' : 'Demo'} contract ${buy.contract_id} purchased for ${pricing.ask_price.toFixed(2)}.`
            );
            await this.monitorContract(this.active_contract_id, lock);
        } catch (error) {
            this.set({ busy: false });
            this.rejectExecution(
                this.state.lock ?? lock,
                `${this.state.demo?.is_virtual === false ? 'Live' : 'Demo'} execution failed: ${errorText(error)}`
            );
        } finally {
            this.set({ busy: false });
        }
    }
 
    private async monitorContract(contract_id: number, lock: LockRecord) {
        const api = this.api;
        if (!api) return;
        try {
            const response = await withTimeout(
                api.send({ proposal_open_contract: 1, contract_id, subscribe: 1 }),
                15000,
                'proposal_open_contract'
            );
            this.contract_subscription_id = response?.subscription?.id ?? null;
            if (response?.proposal_open_contract) {
                this.handleContractUpdate(response.proposal_open_contract as Record<string, any>);
            }
            if (!this.contract_subscription_id) {
                await this.pollContract(contract_id, lock);
            }
        } catch (error) {
            this.log('error', `Contract monitoring failed: ${errorText(error)}`);
            await this.pollContract(contract_id, lock);
        }
    }
 
    private async pollContract(contract_id: number, lock: LockRecord, attempts = 60) {
        const api = this.api;
        if (!api) return;
        for (let attempt = 0; attempt < attempts; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 5000));
            if (!this.api) return;
            try {
                const response = await withTimeout(
                    api.send({ proposal_open_contract: 1, contract_id }),
                    15000,
                    'proposal_open_contract'
                );
                const contract = response?.proposal_open_contract;
                if (contract?.is_sold) {
                    this.handleContractUpdate(contract as Record<string, any>);
                    return;
                }
            } catch {
                // keep polling until attempts are exhausted
            }
        }
        this.log('error', `Contract ${contract_id} did not settle within the monitoring window.`);
        this.set({ lock: { ...lock, state: 'COMPLETED', cancelled_reason: 'Settlement not observed.' } });
    }
 
    private handleContractUpdate(contract: Record<string, any>) {
        if (!contract || this.active_contract_id === null) return;
        if (Number(contract.contract_id) !== this.active_contract_id) return;
        if (!contract.is_sold) return;
        const lock = this.state.lock;
        if (!lock || lock.state !== 'CONTRACT_ACTIVE') return;
 
        const profit = Number(contract.profit);
        const won = Number.isFinite(profit) ? profit >= 0 : false;
        const pip_size = this.state.snapshot?.pip_size ?? 2;
        const exit_digit = extractLastDigit(Number(contract.sell_spot), pip_size);
        const outcome: Outcome = won ? 'won' : 'lost';
        const safe_profit = Number.isFinite(profit) ? profit : null;
        this.recordOutcome(
            lock,
            outcome,
            exit_digit ?? -1,
            safe_profit,
            Number(contract.contract_id),
            this.state.demo?.is_virtual === false ? 'live' : 'demo',
            this.state.proposal?.id ?? null
        );
        this.forgetContractStream();
    }
 
    private recordOutcome(
        lock: LockRecord,
        outcome: Outcome,
        expiry_digit: number,
        profit: number | null,
        contract_id: number | null,
        mode: 'live' | 'demo' | 'paper',
        proposal_id: string | null
    ) {
        const record: PerformanceRecord = {
            id: uniqueId('perf'),
            ts: this.clock(),
            symbol: lock.symbol,
            market_name: this.state.snapshot?.market_name ?? lock.symbol,
            contract: lock.contract,
            target: lock.target,
            winning_digits: this.winningDigitsForLock(lock),
            predicted_probability: lock.probability,
            probability_low: lock.probability_low,
            break_even: lock.break_even,
            expected_value: lock.expected_value,
            stake: lock.stake,
            payout: lock.proposal?.payout ?? null,
            profit,
            expiry_digit,
            outcome,
            mode,
            contract_id,
            proposal_id,
            model_version: lock.model_version,
            sample_size: lock.snapshot_summary.sample_size,
            lock_id: lock.id,
        };
        const performance = [...this.state.performance, record].slice(-500);
        savePerformance(performance);
        const won = outcome === 'won' || outcome === 'paper_won';
        const session = this.state.session;
        const traded = mode !== 'paper';
        const next_session: SessionStats = {
            ...session,
            paper_tests: traded ? session.paper_tests : session.paper_tests + 1,
            demo_trades: traded ? session.demo_trades + 1 : session.demo_trades,
            wins: traded && won ? session.wins + 1 : session.wins,
            losses: traded && !won ? session.losses + 1 : session.losses,
            net: traded && profit !== null ? session.net + profit : session.net,
            consecutive_losses: traded ? (won ? 0 : session.consecutive_losses + 1) : session.consecutive_losses,
        };
        this.set({
            performance,
            session: next_session,
            lock: {
                ...lock,
                state: 'COMPLETED',
                cancelled_reason: won ? 'Won' : 'Lost',
            },
        });
        this.lock_cooldown_until = this.clock() + 5000;
        this.log(
            won ? 'demo' : 'error',
            `${mode === 'demo' ? 'Demo' : mode === 'live' ? 'Live' : 'Paper'} ${lock.label} ${won ? 'won' : 'lost'} on digit ${expiry_digit}${
                profit !== null ? ` (${profit >= 0 ? '+' : ''}${profit.toFixed(2)})` : ''
            }.`
        );
 
        if (traded) {
            const limits = this.canExecute();
            if (!limits.ok) {
                this.stopForLimit(limits.reason);
            }
        }
    }
 
    // ── lifecycle ───────────────────────────────────────────────────────
 
    async start() {
        if (!this.api) {
            this.set({ status: 'error', message: 'No trading connection. Open the app first.' });
            return;
        }
        const config = this.state.config;
        if (!config.symbol) {
            const loaded = this.state.markets.length ? true : await this.refreshMarkets();
            if (!loaded) return;
            this.updateConfig({ symbol: this.pickDefaultSymbol() }, { silent: true });
        }
        this.set({ session: freshSession(), lock: null });
        this.paper_ticket = null;
        this.lock_cooldown_until = 0;
        this.set({ status: 'running', message: 'Analysing digit distributions in the background.', attached: true });
        saveRunState('running');
        this.log('info', 'Digit analysis started.');
        await this.loadSymbol(this.state.config.symbol);
        if (this.state.status !== 'error') {
            this.set({ status: 'running' });
            this.analyseNow();
        }
    }
 
    pause() {
        if (this.state.status !== 'running') return;
        this.stopArchitectBot('paused');
        saveRunState('paused');
        this.set({ status: 'paused', message: 'Analysis paused. Ticks are still being recorded.' });
        this.log('info', 'Analysis paused.');
    }
 
    resume() {
        if (this.state.status === 'running') return;
        if (!this.api) {
            this.set({ status: 'error', message: 'No trading connection.' });
            return;
        }
        saveRunState('running');
        this.set({ status: 'running', message: 'Analysis resumed.' });
        this.log('info', 'Analysis resumed.');
        if (!this.records.length) {
            void this.loadSymbol(this.state.config.symbol);
            return;
        }
        this.analyseNow();
    }
 
    stop(message = 'Analysis stopped.') {
        if (this.state.status === 'stopped' || this.state.status === 'idle') return;
        this.stopArchitectBot('stopped');
        saveRunState(null);
        this.paper_ticket = null;
        this.forgetTickStream();
        const lock = this.state.lock;
        if (lock && isActiveLock(lock) && lock.state !== 'CONTRACT_ACTIVE' && lock.state !== 'EXECUTING') {
            this.set({ lock: { ...lock, state: 'LOCK_CANCELLED', cancelled_reason: 'Analyser stopped.' } });
        }
        this.set({ status: 'stopped', message });
        this.log('info', message);
    }
 
    async restart() {
        this.stop('Restarting analysis.');
        this.set({ status: 'idle' });
        await this.start();
    }
 
    clearHistory() {
        const performance: PerformanceRecord[] = [];
        savePerformance(performance);
        this.set({ performance, session: freshSession() });
        this.log('info', 'Performance history cleared.');
    }
 
    runBacktest(options: BacktestOptions = {}) {
        if (!this.records.length) {
            this.log('error', 'No ticks are buffered, so a walk-forward test cannot run.');
            return null;
        }
        const report = runBacktest(this.records, this.state.config, options);
        this.set({ backtest: report });
        this.log(
            'analysis',
            `Walk-forward test finished: ${report.trades.length} trades, ${report.wins} wins (${(
                report.win_rate * 100
            ).toFixed(1)}%), simulated profit ${report.profit.toFixed(2)}.`
        );
        return report;
    }
}
 
export const digitAnalyser = new DigitAnalyserController();
 