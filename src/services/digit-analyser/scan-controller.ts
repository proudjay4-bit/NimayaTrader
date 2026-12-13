import { api_base } from '@/external/bot-skeleton';
import { isBotRunning, stopExecution } from '@/services/ai-architect/execution/controller';
import { onRiskStop, type RiskStopNotice } from '@/services/ai-architect/execution/risk-notifications';
import { marketRefFromInfo, syncArchitectSignal } from './architect-sync';
import { digitAnalyser, type AnalyserApi } from './controller';
import { buildDecision, withReplayOutcome, type Decision } from './decision';
import { extractLastDigit } from './digits';
import type { ParityStrategyId } from './even-odd';
import {
    assessMarketHistory,
    extractDigits,
    isFastTickMarket,
    summariseScanData,
    type MarketDataReport,
    type ScanDataSummary,
    type ScanStatus,
} from './data-status';
import {
    ENSEMBLE_HISTORY_LIMIT,
    buildEnsemble,
    type DigitBiasRow,
    type EnsembleReport,
} from './ensemble';
import {
    defaultLogicSettings,
    differsEntryCheck,
    evaluateLogicMarket,
    fuseWithRuleEvidence,
    isDigitStatsRule,
    logicExit,
    matchesEntryCheck,
    over2EntryCheck,
    over2SelectionFlags,
    sanitizeLogicSettings,
    type LogicSettings,
    type Over2LaneId,
    type Over2Selection,
} from './logic';
import { analyseReversion, type ReversionReport } from './mean-reversion';
import { replayCandidate, type ReplayReport } from './replay';
import { DEFAULT_RISK, effectiveDuration, recoveryStake, validateRisk, type RiskCheck, type RiskSettings } from './risk';
import {
    attachEdgeSignificance,
    classifyCandidate,
    DEFAULT_GATE,
    evaluateMarket,
    familySummaries,
    hasTargets,
    isGroupFamily,
    matchesTargets,
    rankCandidates,
    scansEveryDigit,
    selectSignal,
    shortlistForQuote,
    signalStatusOf,
    withQuote,
    type FamilyScope,
    type FamilySummary,
    type MarketEvaluation,
    type QualityTier,
    type ScanCandidate,
    type ScanFamily,
    type ScanQuote,
    type ScanSample,
    type ScanTargets,
    type SignalStatus,
} from './scan';
import type { DigitContract, MarketInfo } from './types';
 
/** The stages shown while a scan runs; kept short and non-technical. */
export const SCAN_STAGES = [
    'Loading live tick history',
    'Evaluating digit behaviour',
    'Validating model reliability',
    'Ranking market opportunities',
] as const;
 
/**
 * Signal strength for the rule engine follows its own evidence: when every
 * clause holds the signal is validated — provided the quoted payout also
 * covers the win probability. A rule that holds but whose quote does not
 * clear break-even stays a best-effort estimated signal, so it remains
 * runnable on demo with warnings instead of tripping the strict risk gate.
 * A partial match likewise stays visible as estimated. The AI engine keeps
 * the existing gate untouched.
 */
const classifySignal = (candidate: ScanCandidate, ensemble: EnsembleReport | null): ScanCandidate => {
    const base = classifyCandidate(candidate, ensemble);
    const evidence = candidate.logic;
    if (!evidence) return base;
    // A rule can hold while the payout still makes the contract negative-EV
    // (for example an Over/Under barrier near 50%). Validation must include
    // the quoted edge, otherwise the tier contradicts the risk gate.
    const priced_edge_clears =
        candidate.priced &&
        candidate.break_even !== null &&
        candidate.probability > candidate.break_even &&
        candidate.expected_value !== null &&
        candidate.expected_value > 0;
    // The rule engine validates its own clauses, but it must still clear the
    // same sample and reliability minimums as the ensemble: a rule that held
    // over 70 freshly streamed ticks is not a validated edge and would
    // otherwise be crowned best and then refused by the risk gate, leaving
    // RUN BOT permanently blocked.
    const sample_clears = candidate.sample_size >= DEFAULT_GATE.min_samples;
    const reliability_clears = candidate.reliability >= DEFAULT_GATE.min_reliability;
    // The top-two and MODE 3 Matches rules are decided by the digits' own
    // percentages; the payout quote must not downgrade or refuse them.
    const stats_rule = isDigitStatsRule(evidence.mode);
    const tier: QualityTier =
        evidence.validated && (stats_rule || priced_edge_clears) && sample_clears && reliability_clears
            ? 'validated'
            : candidate.priced || stats_rule
              ? 'estimated'
              : 'unpriced';
    const quality_reasons = evidence.validated
        ? base.quality_reasons
        : [...base.quality_reasons, 'The full rule is not met right now; this is the strongest partial match.'];
 
    return { ...base, tier, quality_reasons };
};
 
/** Real ticks held per market: 200 drive the forecast, the rest feed structure. */
const TICKS_PER_MARKET = ENSEMBLE_HISTORY_LIMIT;
/** Markets hydrated in parallel; Deriv rate-limits bursts. */
const HISTORY_POOL = 5;
const HISTORY_TIMEOUT_MS = 15000;
const HISTORY_REFRESH_MS = 30000;
/** A market that has not ticked for this long is re-hydrated from history. */
const STALE_TICK_MS = 45000;
const SUBSCRIPTION_RETRY_MS = 15000;
/** A stream with no delivered tick for this long is re-subscribed. */
const STREAM_SILENCE_MS = 12000;
/** A tick this recent means the market is streaming right now. */
const LIVE_WINDOW_MS = 20000;
/** How often the feed checks that the socket and every stream are alive. */
const WATCHDOG_MS = 5000;
/** A socket that cannot answer this probe is treated as dead. */
const PROBE_TIMEOUT_MS = 6000;
const RECONNECT_COOLDOWN_MS = 20000;
/** A refresh that runs longer than this is abandoned instead of blocking. */
const LIVE_REFRESH_STALE_MS = 20000;
/** One quote per family on the focused market, plus one per strongest market. */
const QUOTE_BUDGET = 12;
/** A failed proposal is retried once, and only for transient broker conditions. */
const QUOTE_ATTEMPTS = 2;
const QUOTE_TIMEOUT_MS = 12000;
const QUOTE_RETRY_DELAY_MS = 700;
/** Analysis of the focused market is refreshed at most this often. */
const LIVE_REFRESH_MS = 5000;
const MAX_RUNS = 20;
/** Restarts in a row that may complete without a single settled trade. */
const AUTO_RESTART_LIMIT = 3;
/** A rescan that finds no priced signal is retried before the session pauses. */
const RESCAN_RETRY_MS = 1500;
/** Session monitor poll: tracks settlements even when the panel is closed. */
const MONITOR_MS = 1500;
const MAX_RESCAN_RETRIES = 2;
/** Money is cent-precise; a limit written to a bot field must not carry float dust. */
const cents = (value: number): number => Number(value.toFixed(2));
/** An analysis older than this must not be executed; a fresh scan is required. */
export const SIGNAL_TTL_MS = 120000;
/** A socket must stay down this long before a live session is paused. */
export const DISCONNECT_GRACE_MS = 15000;
const RISK_KEY = 'digit_analyser_risk_v1';
const TARGETS_KEY = 'digit_analyser_targets_v1';
const METHOD_KEY = 'digit_analyser_method_v1';
const LOGIC_KEY = 'digit_analyser_logic_v1';
const MARKET_SCOPE_KEY = 'digit_analyser_market_scope_v1';
const PREFERRED = ['1HZ10V', '1HZ25V', '1HZ50V', '1HZ75V', '1HZ100V', 'R_10', 'R_25', 'R_50', 'R_75', 'R_100'];
 
export type FlowView = 'dashboard' | 'scanning' | 'results' | 'running';
 
/**
 * AI analysis is the live ensemble model; logic analysis is the rule engine;
 * MODE 2 is the Even/Odd engine (streak formation, alternation and four-digit
 * reversal over the last 1,000 ticks);
 * MODE 3 is the Matches gap rule on every market measured to tick fast enough;
 * MODE 4 is the two Over 2 strategies (statistical and sequence);
 * MODE 5 is the independent Reset Call / Reset Put trend strategy, run by its
 * own controller and rendered by the same workspace.
 */
export type AnalysisMethod = 'ai' | 'logic' | 'parity' | 'matches' | 'over2' | 'reset';

/** MODE 2 scans the Even and Odd group contracts only. */
export const PARITY_TARGETS: ScanTargets = { DIGITEVEN: 'all', DIGITODD: 'all' };

/** MODE 3 analyses the Matches gap rule and the two Differs pair lanes. */
export const MATCHES_TARGETS: ScanTargets = { DIGITMATCH: 'all', DIGITDIFF: 'all' };

/** MODE 4 analyses Over 2 only: barrier 2 on both strategy lanes. */
export const OVER2_TARGETS: ScanTargets = { DIGITOVER: 2 };

/** The engine scope actually used for a method, whatever the dashboard pins. */
const engineScopeFor = (
    method: AnalysisMethod,
    family: FamilyScope,
    targets: ScanTargets,
    logic: LogicSettings
): { family: FamilyScope; targets: ScanTargets; logic: LogicSettings } => {
    if (method === 'parity') return { family: 'ALL', targets: PARITY_TARGETS, logic };
    if (method === 'matches') {
        // MODE 3 runs the selected strategies only: Matches gap, Differs pair,
        // or both. At least one is guaranteed by the settings setter.
        const matches = logic.matches_on;
        const differs = logic.differs_on;
        const targets: ScanTargets = {};
        if (matches || !differs) targets.DIGITMATCH = 'all';
        if (differs || !matches) targets.DIGITDIFF = 'all';
        return {
            family: 'ALL',
            targets,
            logic: {
                ...logic,
                DIGITMATCH: 'matches_gap',
                DIGITDIFF: 'differs_pairs',
                digits: { ...logic.digits, DIGITMATCH: [], DIGITDIFF: [] },
            },
        };
    }
    if (method === 'over2') {
        return { family: 'ALL', targets: OVER2_TARGETS, logic: { ...logic, over2: true } };
    }
    // Other methods follow the dashboard's own pins. MODE 5 (reset) is
    // evaluated by ResetAnalyserController and never reaches the digit engine.
    return { family, targets, logic };
};
 
/**
 * Which digit markets a scan may cover. Flat indices are the R_* volatility
 * series; 1s markets are the 1HZ* one-second series.
 */
export type MarketScope = 'flat' | 'ones' | 'both' | 'all_no_ones' | 'all';
 
const MARKET_SCOPES: MarketScope[] = ['flat', 'ones', 'both', 'all_no_ones', 'all'];
const DEFAULT_MARKET_SCOPE: MarketScope = 'both';
 
export const sanitizeMarketScope = (value: unknown): MarketScope =>
    MARKET_SCOPES.includes(value as MarketScope) ? (value as MarketScope) : DEFAULT_MARKET_SCOPE;
 
export const isOneSecondSymbol = (symbol: string): boolean => /^1HZ/i.test(symbol);
 
export const isFlatIndexSymbol = (symbol: string): boolean => /^R_\d+$/i.test(symbol);
 
export const marketInScope = (symbol: string, scope: MarketScope): boolean => {
    const ones = isOneSecondSymbol(symbol);
    switch (sanitizeMarketScope(scope)) {
        case 'flat':
            return isFlatIndexSymbol(symbol);
        case 'ones':
            return ones;
        case 'both':
            return isFlatIndexSymbol(symbol) || ones;
        case 'all_no_ones':
            return !ones;
        default:
            return true;
    }
};

/**
 * True while the top-two Matches rule owns the scan. That rule is measured on
 * 1-second market speed, so the universe is restricted to 1HZ* symbols.
 */
const topTwoMatchesOnly = (
    method: AnalysisMethod,
    family: FamilyScope,
    logic: LogicSettings,
    targets: ScanTargets
): boolean => {
    if (method !== 'logic' || logic.DIGITMATCH !== 'top_two') return false;
    if (family === 'DIGITMATCH') return true;
    return family === 'ALL' && (!hasTargets(targets) || targets.DIGITMATCH !== undefined);
};
 
export type ScanProgress = {
    stage: number;
    message: string;
    markets_done: number;
    markets_total: number;
    started_at: number;
};
 
export type LiveStatus = {
    markets: number;
    hydrated: number;
    live: number;
    failed: number;
    last_tick_at: number | null;
};
 
export type QuoteFailureKind =
    | 'authorization'
    | 'invalid_parameters'
    | 'unsupported_contract'
    | 'market_restriction'
    | 'rate_limit'
    | 'timeout'
    | 'connectivity'
    | 'unknown';
 
/** A proposal refusal exactly as the broker reported it, kept for display. */
export type QuoteFailure = {
    symbol: string;
    contract: DigitContract;
    /** Barrier digit; null for Even and Odd, which have no digit barrier. */
    target: number | null;
    /** Deriv error code, when the broker sent one. */
    code: string | null;
    message: string;
    kind: QuoteFailureKind;
    attempts: number;
    at: number;
};
 
export type SubscriptionDiagnostic = {
    symbol: string;
    name: string;
    subscription_id: string | null;
    live: boolean;
    ticks: number;
    last_tick_at: number | null;
    last_arrival_at: number | null;
    error: string | null;
};
 
/** Everything the diagnostics panel shows; each field is real, never inferred. */
export type ScanDiagnostics = {
    scope: 'single' | 'all';
    /** Symbols this scan was allowed to touch. */
    scan_symbols: string[];
    contract: FamilyScope;
    market_name: string | null;
    symbol: string | null;
    ws_status: string;
    authorized: boolean | null;
    /** Set when the feed had to declare the socket unusable. */
    connection_error: string | null;
    subscriptions: SubscriptionDiagnostic[];
    last_tick_at: number | null;
    analysis_status: ScanStatus | null;
    quote_status: 'idle' | 'requesting' | 'quoted' | 'failed';
    quote_requests: number;
    quote_failures: number;
    last_quote_at: number | null;
    last_quote_symbol: string | null;
    broker_error: QuoteFailure | null;
};
 
export type ScanResult = {
    ts: number;
    family: FamilyScope;
    /** Barriers the scan was pinned to; empty means every barrier. */
    targets: ScanTargets;
    /** Data condition first, then whether a signal could be produced from it. */
    status: ScanStatus;
    data: ScanDataSummary;
    markets_scanned: number;
    markets_total: number;
    candidates: ScanCandidate[];
    best: ScanCandidate | null;
    best_tier: QualityTier | null;
    families: FamilySummary[];
    reversion: ReversionReport | null;
    replay: ReplayReport | null;
    no_signal: string | null;
    /** The engine's verdict with the checks behind it; NO_TRADE is explicit. */
    decision: Decision;
    elapsed_ms: number;
    quotes: number;
    quote_failures: number;
    /** VALID/WEAK/NONE is derived from the analysis alone, never from a quote. */
    signal_status: SignalStatus;
    /** Identifies the exact signal the bot receives; changes with every analysis. */
    signal_id: string | null;
    /** The signal must not be executed after this moment. */
    signal_expires_at: number | null;
    /** Broker refusal, kept apart from the analysis verdict. */
    quote_error: string | null;
    /** Market the digit board and the focused signal belong to. */
    focus_symbol: string | null;
    focus_market: MarketInfo | null;
    /** Every digit of the focused market, scored. */
    digit_board: DigitBiasRow[];
    /** Live feed state at the moment of the analysis. */
    streams: LiveStatus;
    live_updated_at: number;
    /** Tick history of every analysed market, kept for replay. */
    samples: Record<string, ScanSample>;
};
 
export type BotTrade = {
    id: string;
    stake: number | null;
    profit: number | null;
    won: boolean | null;
    completed: boolean;
};
 
/** The exact analysis output handed to the bot, frozen at launch time. */
export type BotSignal = {
    signal_id: string;
    symbol: string;
    market_name: string;
    contract: DigitContract;
    /** Barrier digit; null for Even and Odd, which have no digit barrier. */
    target: number | null;
    label: string;
    direction: string;
    /**
     * Digit the launched bot waits for; null when the entry-digit switch was
     * off and no gate was built into the bot.
     */
    entry_digit: number | null;
    /** MODE 4 Over 2 strategy the bot was built with; null outside MODE 4. */
    over2_mode: Over2LaneId | null;
    /** MODE 2 Even/Odd strategy this signal came from; null outside MODE 2. */
    parity_strategy: ParityStrategyId | null;
    /** Contract duration the bot builds with, in ticks. */
    duration_ticks: number;
    probability: number;
    probability_low: number;
    probability_high: number;
    tier: QualityTier;
    sample_size: number;
    reliability: number;
    regime: string;
    /** Analysis moment; the signal expires SIGNAL_TTL_MS after it. */
    ts: number;
};
 
export type SessionPhase =
    | 'IDLE'
    | 'ANALYSING'
    | 'SIGNAL_READY'
    | 'BOT_READY'
    | 'EXECUTING'
    | 'TRADE_SETTLED'
    | 'CHECKING_LIMITS'
    | 'EVALUATING_RESCAN'
    | 'ANALYSING_AGAIN';
 
export type BotStopReason =
    | 'user'
    | 'take_profit'
    | 'stop_loss'
    | 'max_losses'
    | 'max_trades'
    | 'max_duration'
    | 'connection'
    | 'expired'
    | 'engine'
    | 'logic_exit'
    | 'error'
    | null;
 
export type ScanBotState = {
    status: 'idle' | 'starting' | 'running' | 'paused' | 'stopped' | 'error';
    phase: SessionPhase;
    message: string;
    /** Start of the current engine segment; trades are read from here. */
    started_at: number | null;
    conversation_id: string | null;
    trades: BotTrade[];
    wins: number;
    losses: number;
    /** Settled profit of the whole session, not of one engine segment. */
    net: number;
    completed: number;
    session_started_at: number | null;
    stop_reason: BotStopReason;
    signal: BotSignal | null;
    /** Automatic sessions restart the engine after a rescan. */
    auto: boolean;
    rescan_after: number;
    runs_since_rescan: number;
    rescans: number;
};
 
export type ScanState = {
    view: FlowView;
    family: FamilyScope;
    /** Pinned contract type barriers; empty analyses every contract. */
    targets: ScanTargets;
    analysis_method: AnalysisMethod;
    /** Rule-engine choices: Matches/Differs view and the digits it may trade. */
    logic: LogicSettings;
    /** Markets a scan may cover: flat only, 1s only, both, or all. */
    market_scope: MarketScope;
    /** Market chosen for the focused DIGITMATCH analysis. */
    focus_symbol: string | null;
    /** Every open market that supports digit contracts. */
    markets: MarketInfo[];
    streams: LiveStatus;
    live_updated_at: number | null;
    scanning: boolean;
    replay_running: boolean;
    progress: ScanProgress | null;
    result: ScanResult | null;
    /** Verdict of the latest analysis; survives BACK so the trigger stays visible. */
    last_decision: Decision | null;
    error: string | null;
    risk: RiskSettings;
    risk_check: RiskCheck | null;
    /** Automatic demo execution is armed by the dashboard switch, per session. */
    auto_confirmed: boolean;
    bot: ScanBotState;
    demo: { loginid: string; currency: string; is_virtual: boolean } | null;
    balance: number | null;
    /** Analysis requires a signed-in Deriv account; anonymous visitors may not run it. */
    signed_in: boolean;
    /** Real connection, subscription and proposal state for the panel. */
    diagnostics: ScanDiagnostics;
};
 
const idleDiagnostics = (): ScanDiagnostics => ({
    scope: 'all',
    scan_symbols: [],
    contract: 'DIGITMATCH',
    market_name: null,
    symbol: null,
    ws_status: 'unknown',
    authorized: null,
    connection_error: null,
    subscriptions: [],
    last_tick_at: null,
    analysis_status: null,
    quote_status: 'idle',
    quote_requests: 0,
    quote_failures: 0,
    last_quote_at: null,
    last_quote_symbol: null,
    broker_error: null,
});
 
const idleBot = (): ScanBotState => ({
    status: 'idle',
    phase: 'IDLE',
    message: 'No bot has run yet.',
    started_at: null,
    conversation_id: null,
    trades: [],
    wins: 0,
    losses: 0,
    net: 0,
    completed: 0,
    session_started_at: null,
    stop_reason: null,
    signal: null,
    auto: false,
    rescan_after: 0,
    runs_since_rescan: 0,
    rescans: 0,
});
 
/** Contract phrasing used in the field the bot and the UI read. */
export const signalDirection = (contract: DigitContract, target: number | null): string => {
    if (contract === 'DIGITEVEN') return 'Last digit will be even';
    if (contract === 'DIGITODD') return 'Last digit will be odd';
    if (contract === 'DIGITMATCH') return `Last digit will match ${target}`;
    if (contract === 'DIGITDIFF') return `Last digit will differ from ${target}`;
    if (contract === 'DIGITOVER') return `Last digit will be over ${target}`;
    return `Last digit will be under ${target}`;
};
 
const signalIdOf = (candidate: ScanCandidate, ts: number): string =>
    `${candidate.symbol}:${candidate.contract}:${candidate.target}:${ts}`;

/** Rebuilds the verdict for a re-ranked result, keeping a replay only when it tested the same signal. */
const decisionFor = (result: ScanResult, best: ScanCandidate | null): Decision => {
    const decision = buildDecision(best, { no_signal: result.no_signal, screened: result.candidates.length });
    const report = result.replay;
    const applies =
        report !== null &&
        best !== null &&
        report.symbol === best.symbol &&
        report.contract === best.contract &&
        report.target === best.target;
    return applies ? withReplayOutcome(decision, report) : decision;
};

/** Identity of a signal regardless of when it was analysed. */
const signalKeyOf = (candidate: Pick<ScanCandidate, 'symbol' | 'contract' | 'target' | 'logic'>): string => {
    // A four-digit reversal belongs to one exact four-tick window: the window
    // key lets a genuinely new four-run trade again while the same window can
    // never be bought twice.
    const window =
        candidate.logic?.parity?.strategy === 'reversal' ? candidate.logic.parity.window_key ?? '' : '';
    return `${candidate.symbol}:${candidate.contract}:${candidate.target}${window ? `:${window}` : ''}`;
};
 
const botSignalOf = (
    candidate: ScanCandidate,
    ts: number,
    use_entry_digit: boolean,
    duration_ticks: number
): BotSignal => ({
    signal_id: signalIdOf(candidate, ts),
    symbol: candidate.symbol,
    market_name: candidate.market_name,
    contract: candidate.contract,
    target: candidate.target,
    label: candidate.label,
    direction: signalDirection(candidate.contract, candidate.target),
    entry_digit: use_entry_digit ? candidate.entry_digit : null,
    over2_mode: candidate.logic?.mode === 'over2' ? candidate.logic.over2_lane?.id ?? null : null,
    parity_strategy: candidate.logic?.mode === 'parity' ? candidate.logic.parity?.strategy ?? null : null,
    duration_ticks,
    probability: candidate.probability,
    probability_low: candidate.probability_low,
    probability_high: candidate.probability_high,
    tier: candidate.tier,
    sample_size: candidate.sample_size,
    reliability: candidate.reliability,
    regime: candidate.regime,
    ts,
});
 
const digitApi = (): AnalyserApi | null => (api_base as unknown as { api?: AnalyserApi }).api ?? null;
 
const accountInfo = (): Record<string, any> =>
    ((api_base as unknown as { account_info?: Record<string, any> }).account_info ?? {}) as Record<string, any>;
 
type ClientLike = {
    loginid?: string;
    currency?: string;
    balance?: number | string;
    is_virtual?: boolean;
    is_logged_in?: boolean;
};
 
/** The root store is authoritative; api_base.account_info omits is_virtual. */
const rootClient = (): ClientLike =>
    ((window as unknown as { __rootStore?: { core?: { client?: ClientLike } } }).__rootStore?.core?.client ?? {});

/** The analysis is a paid-account feature: it requires a signed-in Deriv account. */
const isSignedIn = (): boolean => {
    if ((api_base as unknown as { is_authorized?: unknown }).is_authorized === true) return true;
    const client = rootClient();
    return client.is_logged_in === true && Boolean(client.loginid);
};
 
const readAccount = () => {
    const info = accountInfo();
    const client = rootClient();
    const loginid = String(client.loginid ?? info.loginid ?? '');
    const balance = Number(client.balance ?? info.balance);
    return {
        loginid,
        currency: String(client.currency ?? info.currency ?? 'USD'),
        is_virtual: client.is_virtual === true || info.is_virtual === true || /^VRTC/i.test(loginid),
        balance: Number.isFinite(balance) ? balance : null,
    };
};
 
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
 
const idle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
 
/** Deriv sends seconds; freshness is measured in milliseconds. */
const toMillis = (epoch: number): number => (epoch > 1e12 ? epoch : epoch * 1000);
 
type FeedBuffer = {
    market: MarketInfo;
    prices: number[];
    times: number[];
    digits: number[];
    last_epoch: number;
    last_tick_at: number | null;
    updated_at: number;
    hydrated: boolean;
    live: boolean;
    error: string | null;
    subscription_id: string | null;
    /** A request is in flight; a refresh must not open a second stream. */
    subscribing: boolean;
    attempts: number;
    /** Local time the newest stream tick arrived; null until one does. */
    last_arrival_at: number | null;
    /** Backoff deadline before another subscribe attempt is allowed. */
    next_attempt_at: number;
};
 
export type MarketSnapshot = {
    symbol: string;
    name: string;
    pip_size: number;
    prices: number[];
    times: number[];
    digits: number[];
    last_tick_at: number | null;
    last_epoch: number;
    hydrated: boolean;
    live: boolean;
    last_arrival_at: number | null;
    /** When this buffer last took real data (history or a tick). */
    updated_at: number;
    error: string | null;
};
 
/**
 * Real tick feed for every digit market.
 *
 * Deriv broadcasts tick messages from every active subscription to all
 * listeners, so one listener can keep a buffer per symbol. Each buffer holds
 * that symbol's own history and stream; digits are extracted with that
 * market's precision, so no market can borrow another's prices or digits.
 */
export class LiveMarketFeed {
    private api: AnalyserApi | null = null;
    private buffers = new Map<string, FeedBuffer>();
    private message_subscription: { unsubscribe: () => void } | null = null;
    private retry_timer: ReturnType<typeof setTimeout> | null = null;
    private watchdog_timer: ReturnType<typeof setInterval> | null = null;
    private checking = false;
    private history_count = TICKS_PER_MARKET;
    private connection_error: string | null = null;
    private connection_lost_at = 0;
    private on_connection_lost: (() => void) | null = null;
    private socket_close_listener: (() => void) | null = null;
 
    /** The controller reconnects the app socket when the feed reports it dead. */
    onConnectionLost(handler: () => void) {
        this.on_connection_lost = handler;
    }
 
    /** Why the feed believes the connection is unusable, or null. */
    connectionError(): string | null {
        return this.connection_error;
    }
 
    attach(api: AnalyserApi | null): boolean {
        if (!api) return false;
        if (this.api === api) return true;
        this.detach();
        // Ticks belong to the connection that delivered them; a new API means a
        // new session, so every buffer is re-hydrated from this connection.
        this.buffers.forEach(buffer => {
            buffer.prices = [];
            buffer.times = [];
            buffer.digits = [];
            buffer.last_epoch = 0;
            buffer.last_tick_at = null;
            buffer.last_arrival_at = null;
            buffer.updated_at = 0;
            buffer.hydrated = false;
            buffer.live = false;
            buffer.error = null;
            buffer.subscription_id = null;
            buffer.subscribing = false;
            buffer.attempts = 0;
            buffer.next_attempt_at = 0;
        });
        this.connection_error = null;
        this.api = api;
        const stream = typeof api.onMessage === 'function' ? api.onMessage() : null;
        if (stream?.subscribe) {
            this.message_subscription = stream.subscribe(({ data }) => this.handleMessage(data));
        }
        this.watchSocket(api);
        return true;
    }
 
    private watchSocket(api: AnalyserApi) {
        const connection = api.connection;
        if (!connection?.addEventListener) return;
        const on_close = () => this.handleSocketClose(api);
        this.socket_close_listener = on_close;
        connection.addEventListener('close', on_close);
    }
 
    private unwatchSocket() {
        const listener = this.socket_close_listener;
        const connection = this.api?.connection;
        if (listener && connection?.removeEventListener) {
            connection.removeEventListener('close', listener);
        }
        this.socket_close_listener = null;
    }
 
    private handleSocketClose(api: AnalyserApi) {
        if (this.api !== api) return;
        this.buffers.forEach(buffer => {
            buffer.live = false;
            buffer.subscription_id = null;
            buffer.subscribing = false;
            buffer.next_attempt_at = 0;
        });
        this.reportConnectionLost('The trading connection closed. Reconnecting…');
    }
 
    detach() {
        this.unwatchSocket();
        this.message_subscription?.unsubscribe();
        this.message_subscription = null;
        if (this.retry_timer) {
            clearTimeout(this.retry_timer);
            this.retry_timer = null;
        }
        if (this.watchdog_timer) {
            clearInterval(this.watchdog_timer);
            this.watchdog_timer = null;
        }
        this.api = null;
    }
 
    private createBuffer(market: MarketInfo): FeedBuffer {
        return {
            market,
            prices: [],
            times: [],
            digits: [],
            last_epoch: 0,
            last_tick_at: null,
            last_arrival_at: null,
            updated_at: 0,
            hydrated: false,
            live: false,
            error: null,
            subscription_id: null,
            subscribing: false,
            attempts: 0,
            next_attempt_at: 0,
        };
    }
 
    /**
     * Replaces the universe, keeping buffers for symbols that stay listed.
     * Existing buffer objects are reused: a subscribe request that resolves
     * while the market list is refreshed must still find its buffer.
     */
    setMarkets(markets: MarketInfo[]) {
        const next = new Map<string, FeedBuffer>();
        for (const market of markets) {
            if (!market.symbol) continue;
            const existing = this.buffers.get(market.symbol);
            if (existing) {
                existing.market = market;
                next.set(market.symbol, existing);
                continue;
            }
            next.set(market.symbol, this.createBuffer(market));
        }
        // A market that leaves the scan must not keep streaming in the
        // background; its subscription is released with its buffer.
        const api = this.api;
        if (api) {
            this.buffers.forEach((buffer, symbol) => {
                if (!next.has(symbol) && buffer.subscription_id) {
                    api.send({ forget: buffer.subscription_id }).catch(() => undefined);
                }
            });
        }
        this.buffers = next;
    }
 
    /**
     * Fills real history for every open market, then subscribes to its live
     * ticks. A buffer kept fresh by an active stream is not re-fetched.
     */
    async ensure(markets: MarketInfo[], options: { force?: boolean } = {}): Promise<void> {
        const list = markets.filter(market => market.symbol && market.is_open);
        if (!list.length) return;
        this.setMarkets(markets);
        this.startWatchdog();
        await this.runPool(list, HISTORY_POOL, market => this.hydrateMarket(market, options.force === true));
        void this.ensureSubscriptions(list);
    }
 
    /** Re-hydrates markets whose stream has gone quiet. */
    async refreshStale(now = Date.now()): Promise<void> {
        const list = [...this.buffers.values()]
            .filter(
                buffer =>
                    !this.isStreaming(buffer, now) ||
                    buffer.last_arrival_at === null ||
                    buffer.last_tick_at === null ||
                    now - buffer.last_tick_at > STALE_TICK_MS
            )
            .map(buffer => buffer.market);
        if (!list.length) return;
        await this.runPool(list, HISTORY_POOL, market => this.hydrateMarket(market, true));
        void this.ensureSubscriptions(list);
    }
 
    /**
     * Re-fetches history for specific markets without disturbing the rest of
     * the universe. Used when a scan finds a market with no usable ticks: one
     * dropped request must not shrink the scan to the markets that answered.
     */
    async retry(markets: MarketInfo[], options: { force?: boolean } = {}): Promise<void> {
        const list = markets.filter(market => market.symbol && market.is_open);
        if (!list.length) return;
        for (const market of list) {
            const existing = this.buffers.get(market.symbol);
            if (existing) existing.market = market;
            else this.buffers.set(market.symbol, this.createBuffer(market));
        }
        this.startWatchdog();
        await this.runPool(list, HISTORY_POOL, market => this.hydrateMarket(market, options.force !== false));
        void this.ensureSubscriptions(list);
    }
 
    private async hydrateMarket(market: MarketInfo, force: boolean): Promise<void> {
        const api = this.api;
        const buffer = this.buffers.get(market.symbol);
        if (!api || !buffer) return;
        const streaming =
            buffer.last_arrival_at !== null && Date.now() - buffer.last_arrival_at < STALE_TICK_MS;
        if (!force && buffer.hydrated && streaming) return;
 
        try {
            const response = await withTimeout(
                api.send({
                    ticks_history: market.symbol,
                    end: 'latest',
                    start: 1,
                    count: this.history_count,
                    style: 'ticks',
                }),
                HISTORY_TIMEOUT_MS,
                'ticks_history'
            );
            if (this.buffers.get(market.symbol) !== buffer) return;
            this.mergeHistory(buffer, (response?.history?.prices ?? []) as unknown[], (response?.history?.times ?? []) as unknown[]);
        } catch (error) {
            if (this.buffers.get(market.symbol) === buffer) {
                buffer.error = `History unavailable: ${errorText(error)}`;
            }
        }
    }
 
    /** Merges fetched ticks without duplicating epochs already received live. */
    private mergeHistory(buffer: FeedBuffer, prices: unknown[], times: unknown[]) {
        const merged = new Map<number, number>();
        buffer.times.forEach((epoch, index) => merged.set(epoch, buffer.prices[index]));
        for (let index = 0; index < prices.length; index++) {
            const epoch = Number(times[index]);
            const price = Number(prices[index]);
            if (!Number.isFinite(epoch) || epoch <= 0 || !Number.isFinite(price) || price <= 0) continue;
            merged.set(epoch, price);
        }
        const ordered = [...merged.entries()].sort((a, b) => a[0] - b[0]).slice(-this.history_count);
        buffer.times = ordered.map(([epoch]) => epoch);
        buffer.prices = ordered.map(([, price]) => price);
        buffer.digits = extractDigits(buffer.prices, buffer.market.pip_size).digits;
        buffer.last_epoch = buffer.times.length ? buffer.times[buffer.times.length - 1] : 0;
        buffer.last_tick_at = buffer.last_epoch ? toMillis(buffer.last_epoch) : null;
        buffer.updated_at = Date.now();
        buffer.hydrated = buffer.prices.length > 0;
        if (buffer.hydrated) buffer.error = null;
        else if (!buffer.error) buffer.error = 'Deriv returned no ticks for this market.';
    }
 
    private handleMessage(data: Record<string, any>) {
        if (!data || data.msg_type !== 'tick' || !data.tick) return;
        const tick = data.tick as Record<string, any>;
        const symbol = String(tick.symbol ?? '');
        const buffer = this.buffers.get(symbol);
        if (!buffer) return;
        const epoch = Number(tick.epoch);
        const quote = Number(tick.quote);
        if (!Number.isFinite(epoch) || epoch <= 0 || !Number.isFinite(quote) || quote <= 0) return;
        // History and stream overlap: equal or older epochs are repeats.
        if (epoch <= buffer.last_epoch) return;
        const reported = Number(tick.pip_size);
        const pip_size = Number.isFinite(reported) && reported >= 0 ? reported : buffer.market.pip_size;
        const digit = extractLastDigit(quote, pip_size);
        if (digit === null) return;
 
        buffer.prices.push(quote);
        buffer.times.push(epoch);
        buffer.digits.push(digit);
        if (buffer.prices.length > this.history_count) {
            const cut = buffer.prices.length - this.history_count;
            buffer.prices = buffer.prices.slice(cut);
            buffer.times = buffer.times.slice(cut);
            buffer.digits = buffer.digits.slice(cut);
        }
        buffer.last_epoch = epoch;
        buffer.last_tick_at = toMillis(epoch);
        buffer.last_arrival_at = Date.now();
        buffer.updated_at = Date.now();
        buffer.hydrated = true;
        buffer.live = true;
        buffer.error = null;
        buffer.attempts = 0;
        buffer.next_attempt_at = 0;
        this.connection_error = null;
    }
 
    private ensureSubscriptions(markets: MarketInfo[]) {
        const api = this.api;
        if (!api) return;
        const now = Date.now();
        markets.forEach((market, index) => {
            const buffer = this.buffers.get(market.symbol);
            if (
                !buffer ||
                buffer.subscription_id ||
                buffer.subscribing ||
                now < buffer.next_attempt_at
            ) {
                return;
            }
            buffer.subscribing = true;
            buffer.attempts++;
            // A deferred request must not open a stream on a socket that has
            // since been replaced; the reconnect path subscribes again.
            void idle(80 * index).then(() => {
                if (this.api !== api) {
                    buffer.subscribing = false;
                    return;
                }
                void this.subscribeMarket(market.symbol);
            });
        });
    }
 
    private async subscribeMarket(symbol: string) {
        const api = this.api;
        const buffer = this.buffers.get(symbol);
        if (!api || !buffer) {
            if (buffer) buffer.subscribing = false;
            return;
        }
        try {
            const response = await withTimeout(api.send({ ticks: symbol, subscribe: 1 }), HISTORY_TIMEOUT_MS, 'ticks');
            const id = response?.subscription?.id;
            const current = this.buffers.get(symbol);
            if (!current) {
                if (id) api.send({ forget: id }).catch(() => undefined);
                return;
            }
            // The stream belongs to this symbol regardless of which refresh
            // was running when it opened, so its id is always kept.
            if (id) current.subscription_id = String(id);
            current.attempts = 0;
            current.next_attempt_at = 0;
            current.error = null;
        } catch (error) {
            // Another consumer may hold this stream; its ticks still reach us.
            const current = this.buffers.get(symbol);
            if (current) {
                const delay = Math.min(30000, 1000 * 2 ** Math.max(0, current.attempts - 1));
                current.next_attempt_at = Date.now() + delay;
                if (!current.live) current.error = `Live stream: ${errorText(error)}`;
            }
            this.scheduleRetry();
        } finally {
            const current = this.buffers.get(symbol);
            if (current) current.subscribing = false;
        }
    }
 
    private scheduleRetry() {
        if (this.retry_timer) return;
        this.retry_timer = setTimeout(() => {
            this.retry_timer = null;
            const retryable = [...this.buffers.values()]
                .filter(buffer => !buffer.subscription_id && buffer.market.is_open)
                .map(buffer => buffer.market);
            if (retryable.length) this.ensureSubscriptions(retryable);
        }, SUBSCRIPTION_RETRY_MS);
    }
 
    /**
     * A Deriv socket can stop answering without ever emitting `close`. The
     * watchdog probes the connection and re-subscribes quiet streams, so a
     * dropped session cannot pass as a market with no ticks.
     */
    private startWatchdog() {
        if (this.watchdog_timer) return;
        this.watchdog_timer = setInterval(() => void this.checkHealth(), WATCHDOG_MS);
    }
 
    private async checkHealth() {
        const api = this.api;
        if (!api || !this.buffers.size || this.checking) return;
        this.checking = true;
        try {
            const now = Date.now();
            // History arriving counts as a sign of life, so a scan in its
            // hydration phase is not mistaken for a silent socket.
            const newest = [...this.buffers.values()].reduce((latest, buffer) => {
                const seen = buffer.last_arrival_at ?? buffer.updated_at;
                return seen > latest ? seen : latest;
            }, 0);
            if (now - newest < STREAM_SILENCE_MS) {
                this.connection_error = null;
                this.ensureSubscriptions(
                    [...this.buffers.values()].filter(buffer => buffer.market.is_open).map(buffer => buffer.market)
                );
                return;
            }
            if (!(await this.probeConnection(api))) {
                this.reportConnectionLost('The trading connection stopped responding. Reconnecting…');
                return;
            }
            this.connection_error = null;
            const silent = [...this.buffers.values()].filter(buffer => {
                if (!buffer.market.is_open) return false;
                const last_seen = buffer.last_arrival_at ?? buffer.updated_at;
                return Date.now() - last_seen >= STREAM_SILENCE_MS;
            });
            silent.forEach(buffer => {
                if (buffer.subscription_id) {
                    api.send({ forget: buffer.subscription_id }).catch(() => undefined);
                    buffer.subscription_id = null;
                }
                buffer.live = false;
                buffer.attempts = 0;
                buffer.next_attempt_at = 0;
                if (!buffer.error) buffer.error = 'The tick stream went quiet; reconnecting…';
            });
            this.ensureSubscriptions(silent.map(buffer => buffer.market));
        } finally {
            this.checking = false;
        }
    }
 
    private async probeConnection(api: AnalyserApi): Promise<boolean> {
        const state = api.connection?.readyState;
        if (typeof state === 'number' && state !== 1) return false;
        try {
            // `ping` is not used anywhere else in the app, so it cannot be
            // confused with a request that is already in flight.
            await withTimeout(api.send({ ping: 1 }), PROBE_TIMEOUT_MS, 'ping');
            return true;
        } catch {
            return false;
        }
    }
 
    private reportConnectionLost(message: string) {
        this.connection_error = message;
        this.buffers.forEach(buffer => {
            if (!buffer.live) buffer.error = message;
        });
        const now = Date.now();
        if (now - this.connection_lost_at < RECONNECT_COOLDOWN_MS) return;
        this.connection_lost_at = now;
        this.on_connection_lost?.();
    }
 
    snapshot(symbol: string): MarketSnapshot | null {
        const buffer = this.buffers.get(symbol);
        if (!buffer) return null;
        return {
            symbol,
            name: buffer.market.name,
            pip_size: buffer.market.pip_size,
            prices: buffer.prices.slice(),
            times: buffer.times.slice(),
            digits: buffer.digits.slice(),
            last_tick_at: buffer.last_tick_at,
            last_epoch: buffer.last_epoch,
            hydrated: buffer.hydrated,
            live: this.isStreaming(buffer),
            last_arrival_at: buffer.last_arrival_at,
            updated_at: buffer.updated_at,
            error: buffer.error,
        };
    }
 
    lastEpoch(symbol: string): number {
        return this.buffers.get(symbol)?.last_epoch ?? 0;
    }
 
    /** Streaming means a tick was delivered recently, not once upon a time. */
    private isStreaming(buffer: FeedBuffer, now = Date.now()): boolean {
        return buffer.last_arrival_at !== null && now - buffer.last_arrival_at <= LIVE_WINDOW_MS;
    }
 
    marketStatus(symbol: string): SubscriptionDiagnostic | null {
        const buffer = this.buffers.get(symbol);
        if (!buffer) return null;
        return {
            symbol,
            name: buffer.market.name,
            subscription_id: buffer.subscription_id,
            live: this.isStreaming(buffer),
            ticks: buffer.prices.length,
            last_tick_at: buffer.last_tick_at,
            last_arrival_at: buffer.last_arrival_at,
            error: buffer.error,
        };
    }
 
    subscriptions(symbols?: string[]): SubscriptionDiagnostic[] {
        const list = symbols ?? [...this.buffers.keys()];
        return list
            .map(symbol => this.marketStatus(symbol))
            .filter((item): item is SubscriptionDiagnostic => item !== null);
    }
 
    status(): LiveStatus {
        const buffers = [...this.buffers.values()];
        const now = Date.now();
        return {
            markets: buffers.length,
            hydrated: buffers.filter(buffer => buffer.hydrated).length,
            live: buffers.filter(buffer => this.isStreaming(buffer, now)).length,
            failed: buffers.filter(buffer => !buffer.hydrated && buffer.error !== null).length,
            last_tick_at: buffers.reduce<number | null>(
                (latest, buffer) =>
                    buffer.last_tick_at !== null && (latest === null || buffer.last_tick_at > latest)
                        ? buffer.last_tick_at
                        : latest,
                null
            ),
        };
    }
 
    /** Forgets every stream this feed opened; buffers stay for an instant restart. */
    stop() {
        const api = this.api;
        if (api) {
            for (const buffer of this.buffers.values()) {
                if (buffer.subscription_id) {
                    api.send({ forget: buffer.subscription_id }).catch(() => undefined);
                    buffer.subscription_id = null;
                }
            }
        }
        this.detach();
    }
 
    private async runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
        let next = 0;
        const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
            for (;;) {
                const index = next++;
                if (index >= items.length) return;
                await worker(items[index]);
            }
        });
        await Promise.all(runners);
    }
}
 
const errorText = (error: unknown): string => {
    const api_error = (error as { error?: { message?: string } })?.error;
    if (api_error?.message) return api_error.message;
    if (error instanceof Error) return error.message;
    return 'Unexpected error';
};
 
/** Broker code and message, whether the socket rejected or resolved with one. */
const brokerError = (error: unknown): { code: string | null; message: string } => {
    const shape = error as
        | { error?: { code?: unknown; message?: unknown } | string; message?: unknown; code?: unknown }
        | null;
    const inner = shape?.error;
    if (inner && typeof inner === 'object') {
        return {
            code: inner.code === undefined || inner.code === null ? null : String(inner.code),
            message: String(inner.message ?? 'The broker rejected the proposal.'),
        };
    }
    if (typeof inner === 'string' && inner) return { code: null, message: inner };
    if (typeof shape?.message === 'string' && shape.message) {
        return { code: shape.code === undefined || shape.code === null ? null : String(shape.code), message: shape.message };
    }
    return { code: null, message: 'The proposal request failed without a broker message.' };
};
 
const quoteFailureKind = (code: string | null, message: string): QuoteFailureKind => {
    const text = `${code ?? ''} ${message}`.toLowerCase();
    if (/timed out|timeout|deadline/.test(text)) return 'timeout';
    if (/rate.?limit|too many requests|throttl/.test(text)) return 'rate_limit';
    if (/authoriz|authoris|\btoken\b|log ?in|permission|session|disabled for your account/.test(text)) {
        return 'authorization';
    }
    if (/network|socket|connection|disconnect|offline|econn|websocket/.test(text)) return 'connectivity';
    if (/not offered|unsupported|not available for this contract|contract type/.test(text)) {
        return 'unsupported_contract';
    }
    if (/closed|restricted|not allowed|trading is disabled|market is/.test(text)) return 'market_restriction';
    if (/invalid|barrier|duration|amount|currency|\bsymbol\b|stake|price/.test(text)) return 'invalid_parameters';
    return 'unknown';
};
 
const RETRYABLE: Record<QuoteFailureKind, boolean> = {
    authorization: false,
    invalid_parameters: false,
    unsupported_contract: false,
    market_restriction: false,
    rate_limit: true,
    timeout: true,
    connectivity: true,
    unknown: false,
};
 
const QUOTE_FAILURE_LABEL: Record<QuoteFailureKind, string> = {
    authorization: 'account authorization',
    invalid_parameters: 'invalid parameters',
    unsupported_contract: 'contract not offered',
    market_restriction: 'market restriction',
    rate_limit: 'rate limit',
    timeout: 'timeout',
    connectivity: 'connection',
    unknown: 'broker rejection',
};
 
/** The one line shown to the user; the raw code stays visible too. */
const describeQuoteFailure = (failure: QuoteFailure): string => {
    const code = failure.code ? ` (${failure.code})` : '';
    const subject = `${failure.symbol} · ${failure.contract}${failure.target === null ? '' : ` ${failure.target}`}`;
    return `Broker refused the proposal for ${subject}${code}: ${failure.message} [${QUOTE_FAILURE_LABEL[failure.kind]}]`;
};
 
const sanitizeRisk = (value: Partial<RiskSettings>): RiskSettings => {
    const number = (input: unknown, fallback: number, min: number, max: number): number => {
        const parsed = Number(input);
        if (!Number.isFinite(parsed)) return fallback;
        return Math.min(max, Math.max(min, parsed));
    };
    const merged = { ...DEFAULT_RISK, ...value };
    return {
        stake: number(merged.stake, DEFAULT_RISK.stake, 0.35, 1000),
        bulk_trades: Math.round(number(merged.bulk_trades, DEFAULT_RISK.bulk_trades, 1, 50)),
        martingale: number(merged.martingale, DEFAULT_RISK.martingale, 1, 10),
        martingale_after_losses: Math.round(
            number(merged.martingale_after_losses, DEFAULT_RISK.martingale_after_losses, 0, 50)
        ),
        duration_ticks: Math.round(number(merged.duration_ticks, DEFAULT_RISK.duration_ticks, 1, 10)),
        duration_mode: merged.duration_mode === 'manual' ? 'manual' : 'auto',
        take_profit: number(merged.take_profit, DEFAULT_RISK.take_profit, 0.01, 100000),
        stop_loss: number(merged.stop_loss, DEFAULT_RISK.stop_loss, 0.01, 100000),
        execution_mode: merged.execution_mode === 'automatic' ? 'automatic' : 'manual',
        use_entry_digit: merged.use_entry_digit !== false,
        auto_rescan: merged.auto_rescan === true,
        rescan_after: Math.round(number(merged.rescan_after, DEFAULT_RISK.rescan_after, 1, 100)),
        rescan_after_losses: Math.round(
            number(merged.rescan_after_losses, DEFAULT_RISK.rescan_after_losses, 0, 50)
        ),
        max_consecutive_losses: Math.round(
            number(merged.max_consecutive_losses, DEFAULT_RISK.max_consecutive_losses, 0, 50)
        ),
        max_trades: Math.round(number(merged.max_trades, DEFAULT_RISK.max_trades, 0, 1000)),
        max_session_minutes: Math.round(
            number(merged.max_session_minutes, DEFAULT_RISK.max_session_minutes, 0, 1440)
        ),
    };
};
 
const loadRisk = (): RiskSettings => {
    try {
        const raw = localStorage.getItem(RISK_KEY);
        return raw ? sanitizeRisk(JSON.parse(raw)) : { ...DEFAULT_RISK };
    } catch {
        return { ...DEFAULT_RISK };
    }
};
 
const saveRisk = (risk: RiskSettings) => {
    try {
        localStorage.setItem(RISK_KEY, JSON.stringify(risk));
    } catch {
        // Settings are still applied for this session.
    }
};
 
const TARGET_FAMILIES: ScanFamily[] = [
    'DIGITMATCH',
    'DIGITDIFF',
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITEVEN',
    'DIGITODD',
];
 
/**
 * Matches and Differs are family toggles that always analyse every digit;
 * Over and Under keep one barrier each, and only digits that can settle as a
 * win are kept. Older saved pins for Matches/Differs migrate to `all`.
 */
const sanitizeTargets = (value: unknown): ScanTargets => {
    const input = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const next: ScanTargets = {};
    for (const family of TARGET_FAMILIES) {
        const raw = input[family];
        if (raw === undefined || raw === null || raw === '') continue;
        if (scansEveryDigit(family) || isGroupFamily(family) || raw === 'all') {
            next[family] = 'all';
            continue;
        }
        const digit = Number(raw);
        if (!Number.isInteger(digit) || digit < 0 || digit > 9) continue;
        if (family === 'DIGITOVER' && digit > 8) continue;
        if (family === 'DIGITUNDER' && digit < 1) continue;
        next[family] = digit;
    }
    return next;
};
 
const loadTargets = (): ScanTargets => {
    try {
        const raw = localStorage.getItem(TARGETS_KEY);
        return raw ? sanitizeTargets(JSON.parse(raw)) : {};
    } catch {
        return {};
    }
};
 
const saveTargets = (targets: ScanTargets) => {
    try {
        localStorage.setItem(TARGETS_KEY, JSON.stringify(targets));
    } catch {
        // The pin is still applied for this session.
    }
};
 
const loadMethod = (): AnalysisMethod => {
    try {
        const saved = localStorage.getItem(METHOD_KEY);
        return saved === 'logic' || saved === 'parity' || saved === 'matches' || saved === 'over2' || saved === 'reset'
            ? saved
            : 'ai';
    } catch {
        return 'ai';
    }
};
 
const saveMethod = (method: AnalysisMethod) => {
    try {
        localStorage.setItem(METHOD_KEY, method);
    } catch {
        // The choice is still applied for this session.
    }
};
 
const loadLogic = (): LogicSettings => {
    try {
        const raw = localStorage.getItem(LOGIC_KEY);
        return raw ? sanitizeLogicSettings(JSON.parse(raw)) : defaultLogicSettings();
    } catch {
        return defaultLogicSettings();
    }
};
 
const saveLogic = (logic: LogicSettings) => {
    try {
        localStorage.setItem(LOGIC_KEY, JSON.stringify(logic));
    } catch {
        // The choice is still applied for this session.
    }
};
 
const loadMarketScope = (): MarketScope => {
    try {
        return sanitizeMarketScope(localStorage.getItem(MARKET_SCOPE_KEY));
    } catch {
        return DEFAULT_MARKET_SCOPE;
    }
};
 
const saveMarketScope = (scope: MarketScope) => {
    try {
        localStorage.setItem(MARKET_SCOPE_KEY, scope);
    } catch {
        // The choice is still applied for this session.
    }
};
 
const familyOfTargets = (targets: ScanTargets): FamilyScope => {
    const families = Object.keys(targets) as ScanFamily[];
    return families.length === 1 ? families[0] : 'ALL';
};
 
const marketRank = (market: MarketInfo): number => {
    const preferred = PREFERRED.indexOf(market.symbol);
    return preferred >= 0 ? preferred : 100;
};
 
/** Strongest edge any family found on this market; used to order quotes. */
const topEdge = (evaluation: MarketEvaluation): number =>
    Object.values(evaluation.by_family).reduce(
        (best, rows) => Math.max(best, rows[0]?.edge_prior ?? Number.NEGATIVE_INFINITY),
        Number.NEGATIVE_INFINITY
    );
 
type TradeLike = {
    type?: string;
    data?: Record<string, any> | string;
};
 
/** Completed and open contracts the running bot produced, oldest first. */
export const readBotTrades = (since: number | null): BotTrade[] => {
    if (typeof window === 'undefined') return [];
    const root = (window as unknown as { __rootStore?: { transactions?: { transactions?: TradeLike[] } } }).__rootStore;
    const transactions = root?.transactions?.transactions;
    if (!Array.isArray(transactions)) return [];
    const cutoff = since === null ? null : since - 10000;
    return transactions
        .filter(item => item?.type === 'contract' && item.data && typeof item.data === 'object')
        .map((item, index) => {
            const contract = item.data as Record<string, any>;
            const purchase = Number(contract.purchase_time ?? contract.date_start ?? 0);
            const purchase_ms = purchase > 1e12 ? purchase : purchase * 1000;
            const completed = Boolean(contract.is_completed) || ['won', 'lost', 'sold'].includes(String(contract.status ?? ''));
            const profit = Number(contract.profit);
            return {
                id: String(contract.contract_id ?? `trade_${index}`),
                stake: Number.isFinite(Number(contract.buy_price)) ? Number(contract.buy_price) : null,
                profit: completed && Number.isFinite(profit) ? profit : null,
                won: completed && Number.isFinite(profit) ? profit > 0 : null,
                completed,
                purchase_ms,
            };
        })
        .filter(trade => cutoff === null || trade.purchase_ms === 0 || trade.purchase_ms >= cutoff)
        // The run panel lists newest first; the monitor reads the newest as last.
        .sort((a, b) => a.purchase_ms - b.purchase_ms)
        .slice(-40)
        .map(({ purchase_ms, ...trade }) => trade);
};
 
/**
 * One trading session spanning rescans. `seen` holds every settled trade by
 * contract id so repeated socket messages can never be counted twice.
 */
type SessionContext = {
    started_at: number;
    family: FamilyScope;
    /** The session keeps the barriers it was started with on every rescan. */
    targets: ScanTargets;
    /** The session keeps the analysis method and rule settings it began with. */
    method: AnalysisMethod;
    logic: LogicSettings;
    auto: boolean;
    signal: BotSignal | null;
    /** Signals this session already traded, so a rescan never repeats one. */
    used: Set<string>;
    /** Session net at the moment the current bot segment started. */
    segment_base_net: number;
    seen: Map<string, BotTrade>;
    settled: number;
    rescan_cursor: number;
    /** Consecutive losses already charged to a loss-triggered rescan. */
    loss_rescan_base: number;
    rescans: number;
    rescanning: boolean;
    /** Automatic retries already spent on rescans that found no price. */
    rescan_retries: number;
    paused: boolean;
    /** Contracts that already existed when the session began. */
    ignore: Set<string>;
};
 
export class ScanAnalyserController {
    private state: ScanState;
    private listeners = new Set<() => void>();
    private feed = new LiveMarketFeed();
    private live_refreshing = false;
    private live_refresh_started = 0;
    private recovering = false;
    private recovered_at = 0;
    private reconnect_attempts = 0;
    private reconnect_after = 0;
    private live_epoch = new Map<string, number>();
    private last_stale_check = 0;
    private quote_times = new Map<string, number>();
    private bot_signature = '';
    private stop_requested = false;
    /** Automatic restarts in a row that settled no trade. */
    private auto_stop_streak = 0;
    private auto_stop_settled = -1;
    private rescan_retry_timer: ReturnType<typeof setTimeout> | null = null;
    private monitor_timer: ReturnType<typeof setInterval> | null = null;
    /** First poll that saw a non-open trading socket during a run. */
    private socket_lost_since = 0;
    private quote_calls = 0;
    private quote_failures = 0;
    private quote_failure: QuoteFailure | null = null;
    private last_quote_at: number | null = null;
    private last_quote_symbol: string | null = null;
    private session: SessionContext | null = null;
    /** Invalidates an in-flight automatic continuation when the user acts. */
    private continue_token = 0;
    /** Set when RESUME triggered the fresh analysis, so it may start the bot again. */
    private resume_requested = false;
 
    constructor() {
        this.feed.onConnectionLost(() => void this.recoverConnection());
        onRiskStop(notice => this.handleRiskStop(notice));
        const account = readAccount();
        const targets = loadTargets();
        const saved_risk = loadRisk();
        // Automatic trading is armed per session by the dashboard switch; a
        // reload must never restart a bot unattended from a saved preference.
        // Execution itself always follows the account that is connected.
        const risk: RiskSettings = {
            ...saved_risk,
            execution_mode: saved_risk.execution_mode === 'automatic' ? 'manual' : saved_risk.execution_mode,
        };
        this.state = {
            view: 'dashboard',
            family: familyOfTargets(targets),
            targets,
            analysis_method: loadMethod(),
            logic: loadLogic(),
            market_scope: loadMarketScope(),
            focus_symbol: null,
            markets: [],
            streams: { markets: 0, hydrated: 0, live: 0, failed: 0, last_tick_at: null },
            live_updated_at: null,
            scanning: false,
            replay_running: false,
            progress: null,
            result: null,
            last_decision: null,
            error: null,
            risk,
            risk_check: null,
            auto_confirmed: false,
            bot: idleBot(),
            demo: account.loginid
                ? { loginid: account.loginid, currency: account.currency, is_virtual: account.is_virtual }
                : null,
            balance: account.balance,
            signed_in: isSignedIn(),
            diagnostics: idleDiagnostics(),
        };
    }
 
    getState = (): ScanState => this.state;
 
    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };
 
    private set(partial: Partial<ScanState>) {
        // Every path that publishes a result also refreshes the dashboard copy
        // of the verdict, so the trigger under the analysis method stays true.
        const last_decision = partial.result ? partial.result.decision : this.state.last_decision;
        this.state = { ...this.state, last_decision, ...partial };
        this.listeners.forEach(listener => listener());
    }
 
    /** Socket and auth state exactly as the app exposes them. */
    private connectionInfo(): { ws_status: string; authorized: boolean | null } {
        const api = digitApi();
        const ready = (api as unknown as { connection?: { readyState?: number } } | null)?.connection?.readyState;
        const ws_status =
            ready === 1
                ? 'open'
                : ready === 0
                  ? 'connecting'
                  : ready === 2
                    ? 'closing'
                    : ready === 3
                      ? 'closed'
                      : api
                        ? 'unknown'
                        : 'disconnected';
        const flag = (api_base as unknown as { is_authorized?: unknown }).is_authorized;
        return { ws_status, authorized: typeof flag === 'boolean' ? flag : null };
    }
 
    /** Publishes diagnostics; subscriptions always reflect the live feed. */
    private publishDiagnostics(patch: Partial<ScanDiagnostics> = {}) {
        const previous = this.state.diagnostics;
        const symbols = patch.scan_symbols ?? previous.scan_symbols;
        this.set({
            diagnostics: {
                ...previous,
                ...this.connectionInfo(),
                connection_error: this.feed.connectionError(),
                ...patch,
                subscriptions: this.feed.subscriptions(symbols.length ? symbols : undefined),
            },
        });
    }
 
    // ── configuration ───────────────────────────────────────────────────
 
    setFamily(family: FamilyScope) {
        if (this.state.scanning) return;
        // The previous verdict described the old selection; keeping it while
        // the pins change shows a signal the user is no longer analysing.
        this.set({ family, last_decision: null, error: null });
    }
 
    /**
     * Includes a contract type in the scan, or removes it with null. Over and
     * Under carry the chosen barrier; Matches and Differs are normalised to
     * `all` because they score every digit. An empty set is the unconstrained
     * scan over every family and barrier.
     */
    setTarget(family: ScanFamily, target: number | 'all' | null) {
        if (this.state.scanning) return;
        const next = { ...this.state.targets };
        if (target === null) delete next[family];
        else next[family] = scansEveryDigit(family) ? 'all' : target;
        const targets = sanitizeTargets(next);
        saveTargets(targets);
        this.set({ targets, family: familyOfTargets(targets), last_decision: null, error: null });
    }
 
    /**
     * The top-two rule's entry gate is the most appearing digit, so it is not
     * optional: the bot must wait for it even if the user left the switch off.
     */
    private entryGateEnabled(): boolean {
        const method = this.session?.method ?? this.state.analysis_method;
        // Even/Odd is a group contract: there is no digit for the bot to wait
        // for, so MODE 2 never adds a digit gate.
        if (method === 'parity') return false;
        // MODE 4 builds its own Over 2 entry gate instead of a digit gate.
        if (method === 'over2') return false;
        // MODE 3 always waits for the most appearing digit before buying.
        if (method === 'matches') return true;
        return (
            this.state.risk.use_entry_digit ||
            (method === 'logic' && this.state.logic.DIGITMATCH === 'top_two')
        );
    }

    setAnalysisMethod(method: AnalysisMethod) {
        if (this.state.scanning) return;
        saveMethod(method);
        if (method === 'logic' || method === 'parity' || method === 'matches' || method === 'over2') {
            // The rule-engine sessions trade in segments: five runs per
            // segment, then a fresh analysis. A rescan setting the user
            // already customised is never overwritten.
            const risk = this.state.risk;
            if (!risk.auto_rescan && risk.rescan_after === DEFAULT_RISK.rescan_after) {
                this.setRisk({ auto_rescan: true, rescan_after: 5 });
            }
            if (this.state.logic.DIGITMATCH === 'top_two' && !this.state.risk.use_entry_digit) {
                this.setRisk({ use_entry_digit: true });
            }
        }
        // MODE 3's entry gate is the most appearing digit, so it is not optional.
        if (method === 'matches' && !this.state.risk.use_entry_digit) {
            this.setRisk({ use_entry_digit: true });
        }
        const focus_symbol =
            method === 'logic' &&
            this.state.logic.DIGITMATCH === 'top_two' &&
            this.state.focus_symbol &&
            !isOneSecondSymbol(this.state.focus_symbol)
                ? null
                : this.state.focus_symbol;
        this.set({ analysis_method: method, last_decision: null, error: null, focus_symbol });
    }
 
    /** Matches: all-digits vs most/least appearance. Differs: multilayer vs appearance. */
    setLogicMode(family: 'DIGITMATCH' | 'DIGITDIFF', mode: string) {
        if (this.state.scanning) return;
        const logic = sanitizeLogicSettings({
            ...this.state.logic,
            [family]: mode,
        });
        saveLogic(logic);
        const top_two = family === 'DIGITMATCH' && logic.DIGITMATCH === 'top_two';
        if (top_two && !this.state.risk.use_entry_digit) {
            this.setRisk({ use_entry_digit: true });
        }
        const focus_symbol =
            logic.DIGITMATCH === 'top_two' &&
            this.state.focus_symbol &&
            !isOneSecondSymbol(this.state.focus_symbol)
                ? null
                : this.state.focus_symbol;
        this.set({ logic, focus_symbol, error: null });
    }
 
    /**
     * MODE 3 chooses which of its two strategies run. Turning the last active
     * strategy off is ignored, so the mode always has something to scan.
     */
    setMode3Strategy(strategy: 'matches' | 'differs', on: boolean) {
        if (this.state.scanning) return;
        const logic = this.state.logic;
        if (!on && (strategy === 'matches' ? !logic.differs_on : !logic.matches_on)) return;
        const next = sanitizeLogicSettings({
            ...logic,
            [strategy === 'matches' ? 'matches_on' : 'differs_on']: on,
        });
        saveLogic(next);
        this.set({ logic: next, last_decision: null, error: null });
    }
 
    /**
     * MODE 2 runs three independent strategies; any subset may be enabled but
     * turning the last one off is ignored so the mode always scans.
     */
    setMode2Strategy(strategy: ParityStrategyId, on: boolean) {
        if (this.state.scanning) return;
        const logic = this.state.logic;
        const key =
            strategy === 'streak'
                ? 'parity_streak'
                : strategy === 'alternation'
                  ? 'parity_alternation'
                  : 'parity_reversal';
        if (!on) {
            const others =
                (strategy !== 'streak' && logic.parity_streak) ||
                (strategy !== 'alternation' && logic.parity_alternation) ||
                (strategy !== 'reversal' && logic.parity_reversal);
            if (!others) return;
        }
        if (logic[key] === on) return;
        const next = sanitizeLogicSettings({ ...logic, [key]: on });
        saveLogic(next);
        this.set({ logic: next, last_decision: null, error: null });
    }

    /** MODE 4 runs one chosen Over 2 mode (one, two or three), or one+two together. */
    setOver2Selection(selection: Over2Selection) {
        if (this.state.scanning) return;
        const flags = over2SelectionFlags(selection);
        const logic = this.state.logic;
        if (
            logic.over2_mode_one === flags.one &&
            logic.over2_mode_two === flags.two &&
            logic.over2_mode_three === flags.three
        )
            return;
        const next = sanitizeLogicSettings({
            ...logic,
            over2_mode_one: flags.one,
            over2_mode_two: flags.two,
            over2_mode_three: flags.three,
        });
        saveLogic(next);
        this.set({ logic: next, last_decision: null, error: null });
    }

    /** MODE 4 mode three runs the first run only (1) or the first then second (2). */
    setOver2ThreeRuns(runs: number) {
        if (this.state.scanning) return;
        const next = sanitizeLogicSettings({ ...this.state.logic, over2_three_runs: runs });
        if (next.over2_three_runs === this.state.logic.over2_three_runs) return;
        saveLogic(next);
        this.set({ logic: next, last_decision: null, error: null });
    }
 
    /** Restricts Matches/Differs to the chosen digits; empty analyses every digit. */
    setLogicDigits(family: 'DIGITMATCH' | 'DIGITDIFF', digits: number[]) {
        if (this.state.scanning) return;
        const logic = sanitizeLogicSettings({
            ...this.state.logic,
            digits: { ...this.state.logic.digits, [family]: digits },
        });
        saveLogic(logic);
        this.set({ logic, error: null });
    }
 
    /** Limits which markets a scan may cover; a focused market outside it is cleared. */
    setMarketScope(scope: MarketScope) {
        if (this.state.scanning) return;
        const next = sanitizeMarketScope(scope);
        if (next === this.state.market_scope) return;
        saveMarketScope(next);
        const focus = this.state.focus_symbol;
        const focus_symbol = focus && marketInScope(focus, next) ? focus : null;
        this.set({ market_scope: next, focus_symbol, error: null });
    }
 
    setRisk(patch: Partial<RiskSettings>) {
        const risk = sanitizeRisk({ ...this.state.risk, ...patch });
        const mode_changed = patch.execution_mode !== undefined && risk.execution_mode !== this.state.risk.execution_mode;
        // The automatic switch is the explicit opt-in: turning it on arms
        // automatic demo execution for this session, turning it off disarms it.
        const auto_confirmed = mode_changed ? risk.execution_mode === 'automatic' : this.state.auto_confirmed;
        saveRisk(risk);
        this.set({ risk, risk_check: null, auto_confirmed });
    }
 
    refreshAccount() {
        const account = readAccount();
        const demo = account.loginid
            ? { loginid: account.loginid, currency: account.currency, is_virtual: account.is_virtual }
            : null;
        const current = this.state.demo;
        const unchanged =
            current === demo ||
            (current !== null &&
                demo !== null &&
                current.loginid === demo.loginid &&
                current.currency === demo.currency &&
                current.is_virtual === demo.is_virtual);
        const signed_in = isSignedIn();
        // Live refreshes call this repeatedly; an unchanged account must not
        // re-render the panel, but a demo/live switch must be picked up.
        if (unchanged && this.state.balance === account.balance && this.state.signed_in === signed_in) return;
        this.set({ demo, balance: account.balance, signed_in });
    }
 
    // ── scanning ────────────────────────────────────────────────────────
 
    async startScan(
        family: FamilyScope = this.state.family,
        options: { session?: boolean } = {}
    ): Promise<ScanResult | null> {
        if (this.state.scanning) return this.state.result;
        if (this.state.bot.status === 'running' || this.state.bot.status === 'starting') return null;
        // A rescan keeps the running view and the session totals; a user scan
        // starts from a clean slate.
        const session_scan = options.session === true && this.session !== null;
        if (!session_scan) {
            this.session = null;
            this.resume_requested = false;
        }
        // A session keeps the barriers it started with; a fresh scan reads the
        // pins the user currently sees in the dashboard.
        const targets: ScanTargets = session_scan && this.session ? this.session.targets : this.state.targets;
        // The engine is fixed per session too, so a dashboard change midway
        // cannot mix AI-model and rule-based signals inside one session.
        const method: AnalysisMethod = session_scan && this.session ? this.session.method : this.state.analysis_method;
        const logic = session_scan && this.session ? this.session.logic : this.state.logic;
        // MODE 5 owns its scan pipeline; the digit engine never starts on it.
        if (method === 'reset') return this.state.result;
        // MODE 2 pins the engine to Even/Odd and MODE 3 to the Matches gap
        // rule, regardless of the dashboard pins.
        const engine_scope = engineScopeFor(method, family, targets, logic);
        const scan_family = engine_scope.family;
        const scan_targets = engine_scope.targets;
        const scan_logic = engine_scope.logic;
        const ones_only = topTwoMatchesOnly(method, scan_family, scan_logic, scan_targets);
        const api = digitApi();
        this.refreshAccount();
        if (!api) {
            this.publishDataFailure(scan_family, 'No trading connection. Open the app and sign in first.');
            if (session_scan) this.failSession('No trading connection, so the session was stopped.');
            return null;
        }
        if (!isSignedIn()) {
            this.publishDataFailure(scan_family, 'Sign in to your Deriv account to run the AI analysis.');
            if (session_scan) this.failSession('The account signed out, so the session was stopped.');
            return null;
        }
        const started_at = Date.now();
        this.set({
            view: session_scan ? 'running' : 'scanning',
            family,
            scanning: true,
            replay_running: false,
            result: session_scan ? this.state.result : null,
            error: null,
            risk_check: null,
            bot: session_scan
                ? { ...this.state.bot, phase: 'ANALYSING_AGAIN', message: 'Running a fresh analysis before the next trade…' }
                : { ...this.state.bot, phase: 'ANALYSING' },
            progress: {
                stage: 0,
                message: SCAN_STAGES[0],
                markets_done: 0,
                markets_total: 0,
                started_at,
            },
        });
 
        try {
            let markets = digitAnalyser.getState().markets;
            if (!markets.length) {
                await digitAnalyser.refreshMarkets();
                markets = digitAnalyser.getState().markets;
            }
            // MODE 3 discovers every open digit market; the other methods follow
            // the name-based scope.
            let universe = markets
                .filter(
                    market =>
                        market.is_open &&
                        (method === 'matches' ||
                            (ones_only
                                ? isOneSecondSymbol(market.symbol)
                                : marketInScope(market.symbol, this.state.market_scope)))
                )
                .slice()
                .sort((a, b) => marketRank(a) - marketRank(b) || a.symbol.localeCompare(b.symbol));
            if (!universe.length) {
                // An empty universe is a connection symptom, not a market
                // condition: the symbol list can only arrive over the socket.
                const ready = api.connection?.readyState;
                if (typeof ready === 'number' && ready === 0) {
                    this.publishDataFailure(
                        scan_family,
                        'The trading connection is still opening, so no live market data is available yet. Try again in a moment.'
                    );
                } else if (typeof ready !== 'number' || ready > 1) {
                    this.publishDataFailure(
                        scan_family,
                        'The trading connection is not open, so Deriv could not return the market list. Reconnecting…'
                    );
                    void this.recoverConnection();
                } else {
                    this.publishDataFailure(scan_family, 'Deriv returned no open market that supports digit contracts.');
                }
                if (session_scan) this.failSession('No open market supports digit contracts, so the session was stopped.');
                return null;
            }
            // MODE 3 measures the real tick cadence of every open digit market
            // and keeps only markets delivering a tick every 1.5 seconds or
            // faster. Flat indices stream every two seconds, so they are
            // excluded by measurement, not by their name.
            if (method === 'matches') {
                this.feed.attach(api);
                this.set({
                    progress: {
                        stage: 0,
                        message: `Measuring tick delivery on ${universe.length} markets…`,
                        markets_done: 0,
                        markets_total: universe.length,
                        started_at,
                    },
                });
                await this.feed.ensure(universe, { force: true });
                const measured = universe
                    .map(market => ({ market, times: this.feed.snapshot(market.symbol)?.times ?? [] }))
                    .filter(entry => isFastTickMarket(entry.times));
                universe = measured.map(entry => entry.market);
                if (!universe.length) {
                    this.publishDataFailure(
                        scan_family,
                        'No open digit market delivered ticks fast enough for MODE 3. It needs a measured tick every 1.5 seconds or faster; flat indices tick about once every two seconds.'
                    );
                    if (session_scan) {
                        this.failSession('No market delivers ticks fast enough for MODE 3, so the session was stopped.');
                    }
                    return null;
                }
                // Release the slow markets from the live feed before analysis.
                this.feed.setMarkets(universe);
                this.publishDiagnostics({ last_tick_at: this.feed.status().last_tick_at });
            }
            // A session rescan keeps looking across every market: the segment
            // already traded one market, and scanning only that market would
            // re-suggest the same signal. A manual scan follows the selector.
            // The top-two and MODE 3 rules ignore a market selection that does
            // not belong to their scanned universe.
            const requested = session_scan ? null : this.state.focus_symbol;
            const selected = !requested
                ? null
                : method === 'matches'
                  ? universe.some(market => market.symbol === requested)
                      ? requested
                      : null
                  : !ones_only || isOneSecondSymbol(requested)
                    ? requested
                    : null;
            const focus = selected ? universe.find(market => market.symbol === selected) ?? null : null;
            if (selected && !focus) {
                this.publishDataFailure(
                    scan_family,
                    `The selected market (${selected}) is not open for digit contracts right now. Choose another market.`
                );
                if (session_scan) this.failSession(`The selected market (${selected}) is no longer open, so the session was stopped.`);
                return null;
            }
            const scope = focus ? [focus] : universe;
            this.set({ markets: universe });
 
            this.feed.attach(api);
            this.set({
                progress: {
                    stage: 0,
                    message: focus
                        ? `Loading real tick history for ${focus.name} (${focus.symbol})…`
                        : `Loading real tick history for ${scope.length} markets…`,
                    markets_done: 0,
                    markets_total: scope.length,
                    started_at,
                },
            });
            this.publishDiagnostics({
                scope: focus ? 'single' : 'all',
                scan_symbols: scope.map(market => market.symbol),
                contract: scan_family,
                symbol: focus?.symbol ?? null,
                market_name: focus?.name ?? null,
                analysis_status: null,
                quote_status: 'idle',
                quote_requests: 0,
                quote_failures: 0,
                last_quote_at: null,
                last_quote_symbol: null,
                broker_error: null,
            });
 
            // A fresh scan always re-reads history so the analysis is built on
            // the latest 1000 real ticks, not on a buffer from an older scan.
            // MODE 3 hydrated the whole universe moments ago while measuring
            // delivery speed, so its scope is already fresh.
            if (method !== 'matches') await this.feed.ensure(scope, { force: true });
            // Every market in scope must contribute its own tick history. A
            // single dropped history request gets one retry before the analysis
            // begins, so one slow market cannot silently drop out of the scan.
            const short = scope.filter(market => {
                const snapshot = this.feed.snapshot(market.symbol);
                return !snapshot?.hydrated || snapshot.digits.length < 200;
            });
            if (short.length) {
                await new Promise(resolve => setTimeout(resolve, 150));
                await this.feed.retry(short, { force: true });
            }
            const collected_at = Date.now();
            this.set({ streams: this.feed.status() });
            this.publishDiagnostics({ last_tick_at: this.feed.status().last_tick_at });
 
            // Each report and sample comes from that market's own buffer, so no
            // market can be analysed with another market's prices or digits.
            const reports: MarketDataReport[] = [];
            const samples = new Map<string, ScanSample>();
            for (const market of scope) {
                const snapshot = this.feed.snapshot(market.symbol);
                const report = assessMarketHistory({
                    symbol: market.symbol,
                    name: market.name,
                    pip_size: market.pip_size,
                    prices: snapshot?.prices ?? [],
                    times: snapshot?.times ?? [],
                    received_at: snapshot?.last_arrival_at ?? (snapshot?.updated_at || null),
                    now: collected_at,
                });
                if (snapshot?.error && !snapshot.hydrated) {
                    report.status = 'NO_LIVE_DATA';
                    report.reason = snapshot.error;
                }
                reports.push(report);
                if (report.status === 'ANALYSIS_COMPLETE' && snapshot) {
                    samples.set(market.symbol, {
                        symbol: market.symbol,
                        name: market.name,
                        pip_size: market.pip_size,
                        digits: snapshot.digits,
                    });
                }
            }
            this.set({
                progress: {
                    stage: 1,
                    message: samples.size
                        ? `${samples.size} of ${scope.length} markets have sufficient live ticks.`
                        : 'Waiting for enough live ticks…',
                    markets_done: reports.length,
                    markets_total: scope.length,
                    started_at,
                },
            });
 
            // All four families on every eligible market, from one pass each.
            // In logic mode the rule engine reads each market's own digit
            // percentages and keeps the best evidence-only candidate even when
            // a rule is only near its conditions.
            const evaluations = new Map<string, MarketEvaluation>();
            const logic_failures: string[] = [];
            for (const market of scope) {
                const sample = samples.get(market.symbol);
                if (!sample) continue;
                if (method === 'logic' || method === 'parity' || method === 'matches' || method === 'over2') {
                    const logicResult = evaluateLogicMarket(sample, scan_family, scan_targets, scan_logic);
                    logicResult.failures.forEach(reason => logic_failures.push(reason));
                    evaluations.set(market.symbol, logicResult.evaluation);
                } else {
                    const aiEvaluation = evaluateMarket(sample, 'ALL', scan_targets, {
                        entry_horizon: this.state.risk.duration_ticks,
                        auto_duration: this.state.risk.duration_mode === 'auto',
                    });
                    // The live ensemble learns from the rule engine: rule-validated
                    // barriers are adopted, and the rule's reliability floor lifts the
                    // ensemble wherever it agrees, so an AI signal is never weaker
                    // than the rule signal on the same market.
                    const ruleEvaluation = evaluateLogicMarket(sample, scan_family, scan_targets, scan_logic, aiEvaluation.ensemble);
                    evaluations.set(market.symbol, fuseWithRuleEvidence(aiEvaluation, ruleEvaluation.evaluation));
                }
            }
            this.set({
                streams: this.feed.status(),
                progress: {
                    stage: 2,
                    message: `Evaluating digit behaviour on ${evaluations.size} markets…`,
                    markets_done: reports.length,
                    markets_total: scope.length,
                    started_at,
                },
            });
 
            this.quote_calls = 0;
            this.quote_failures = 0;
            this.quote_failure = null;
            this.last_quote_at = null;
            this.last_quote_symbol = null;
            this.quote_times.clear();
            const ordered: MarketEvaluation[] = [];
            const focused_evaluation = focus ? evaluations.get(focus.symbol) ?? null : null;
            if (focused_evaluation) ordered.push(focused_evaluation);
            [...evaluations.entries()]
                .filter(([symbol]) => symbol !== focus?.symbol)
                .sort((a, b) => topEdge(b[1]) - topEdge(a[1]))
                .forEach(([, evaluation]) => ordered.push(evaluation));
 
            // A chosen market is quoted there and nowhere else; with the whole
            // universe in scope each market contributes its best candidates, so
            // one market's refusal cannot take the others down with it. Quotes
            // are applied to the analysis afterwards: the signal itself never
            // depends on whether the broker answered.
            const quotes = new Map<string, ScanQuote>();
            const attempted = new Set<string>();
            const quoteKey = (item: { symbol: string; contract: string; target: number | null }) =>
                `${item.symbol}:${item.contract}:${item.target}`;
            for (const evaluation of ordered) {
                if (quotes.size >= QUOTE_BUDGET) break;
                const is_focus = evaluation === focused_evaluation;
                const remaining = QUOTE_BUDGET - quotes.size;
                const limit = is_focus ? Math.min(remaining, 3) : Math.min(remaining, 1);
                // Only the selected contract type is priced; a MATCHES scan must
                // never send DIGITOVER proposals for the same market.
                const shortlist = shortlistForQuote(
                    evaluation,
                    limit,
                    scan_family !== 'ALL' ? scan_family : undefined,
                    scan_targets
                ).filter(
                    item =>
                        (scan_family === 'ALL' || item.contract === scan_family) && matchesTargets(item, scan_targets)
                );
                for (const item of shortlist) {
                    if (attempted.has(quoteKey(item))) continue;
                    attempted.add(quoteKey(item));
                    const quote = await this.quote(api, item, this.state.risk);
                    if (quote) quotes.set(quoteKey(item), quote);
                }
                if (is_focus && focus) break;
            }
            const quote_error =
                !quotes.size && this.quote_calls > 0 && this.quote_failure
                    ? describeQuoteFailure(this.quote_failure)
                    : null;
 
            this.set({
                progress: {
                    stage: 3,
                    message: 'Ranking opportunities…',
                    markets_done: scope.length,
                    markets_total: scope.length,
                    started_at,
                },
            });
 
            // Every evaluated barrier competes, priced or not, so the verdict
            // is the model's own. A missing quote only lowers its tier.
            const analysed: ScanCandidate[] = [];
            ordered.forEach(evaluation => {
                analysed.push(
                    ...evaluation.candidates.filter(
                        item =>
                            (scan_family === 'ALL' || item.contract === scan_family) &&
                            matchesTargets(item, scan_targets)
                    )
                );
            });
            const mergeQuote = (candidate: ScanCandidate): ScanCandidate => {
                const quote = quotes.get(quoteKey(candidate));
                return quote ? withQuote(candidate, quote) : candidate;
            };
            const withQuotes = analysed.map(mergeQuote);
            const classifyAll = (list: ScanCandidate[]) =>
                list.map(candidate => classifySignal(candidate, evaluations.get(candidate.symbol)?.ensemble ?? null));
            let ranked = rankCandidates(classifyAll(attachEdgeSignificance(withQuotes)));
            const scopeRanked = (list: ScanCandidate[]) =>
                list.filter(
                    candidate =>
                        (scan_family === 'ALL' || candidate.contract === scan_family) &&
                        matchesTargets(candidate, scan_targets)
                );
            const pickBest = (list: ScanCandidate[]) => {
                const scoped = scopeRanked(list);
                const focused = focus ? scoped.filter(candidate => candidate.symbol === focus.symbol) : [];
                return selectSignal(focused.length ? focused : scoped);
            };
            let best = pickBest(ranked);
 
            // The strongest unpriced signal is worth one last request so the
            // results can show its live price without ever hiding the signal.
            if (best && !best.priced && !attempted.has(quoteKey(best))) {
                attempted.add(quoteKey(best));
                const quote = await this.quote(api, best, this.state.risk);
                if (quote) {
                    const key = quoteKey(best);
                    quotes.set(key, quote);
                    const upgraded = ranked.map(candidate =>
                        quoteKey(candidate) === key ? classifySignal(withQuote(candidate, quote), evaluations.get(candidate.symbol)?.ensemble ?? null) : candidate
                    );
                    ranked = rankCandidates(upgraded);
                    best = pickBest(ranked);
                }
            }
 
            const now = Date.now();
            const data = summariseScanData(reports, {
                markets_total: scope.length,
                has_result: Boolean(best),
                now,
                connection_error: this.feed.status().live === 0 ? this.feed.connectionError() : null,
            });
 
            let no_signal: string | null = null;
            if (!best && data.status === 'NO_VALID_SIGNAL') {
                no_signal =
                    (method === 'logic' || method === 'parity' || method === 'matches' || method === 'over2') && logic_failures.length
                        ? `${logic_failures[0]}${
                              logic_failures.length > 1
                                  ? ` (+${logic_failures.length - 1} more market${
                                        logic_failures.length > 2 ? 's' : ''
                                    } did not meet the rule)`
                                  : ''
                          }`
                        : hasTargets(scan_targets)
                          ? 'No market met the selected digit targets. Widen the targets or scan again.'
                          : 'The analysis found no tradable contract on the scanned market.';
            }
 
            const sample_map: Record<string, ScanSample> = {};
            samples.forEach((value, key) => {
                sample_map[key] = value;
            });

            const decision = buildDecision(best, { no_signal, screened: analysed.length });
 
            const board_symbol = focus?.symbol ?? best?.symbol ?? null;
            const board_market = board_symbol ? universe.find(market => market.symbol === board_symbol) ?? null : null;
            const streams = this.feed.status();
            this.live_epoch.clear();
            samples.forEach((_, symbol) => this.live_epoch.set(symbol, this.feed.lastEpoch(symbol)));
 
            const result: ScanResult = {
                ts: now,
                family: scan_family,
                targets: scan_targets,
                status: data.status,
                data,
                markets_scanned: data.markets_eligible,
                markets_total: scope.length,
                candidates: ranked,
                best,
                best_tier: best?.tier ?? null,
                families: familySummaries(ranked),
                reversion: best ? analyseReversion(sample_map[best.symbol]?.digits ?? []) : null,
                replay: null,
                no_signal,
                decision,
                elapsed_ms: now - started_at,
                quotes: this.quote_calls,
                quote_failures: this.quote_failures,
                signal_status: signalStatusOf(best),
                signal_id: best ? signalIdOf(best, now) : null,
                signal_expires_at: best ? now + SIGNAL_TTL_MS : null,
                quote_error,
                focus_symbol: board_symbol,
                focus_market: board_market,
                digit_board: board_symbol ? evaluations.get(board_symbol)?.ensemble.digit_board ?? [] : [],
                streams,
                live_updated_at: now,
                samples: sample_map,
            };
            this.publishDiagnostics({
                scope: focus ? 'single' : 'all',
                scan_symbols: scope.map(market => market.symbol),
                contract: scan_family,
                symbol: board_symbol,
                market_name: board_market?.name ?? null,
                analysis_status: data.status,
                quote_status: quotes.size ? 'quoted' : this.quote_calls ? 'failed' : 'idle',
                quote_requests: this.quote_calls,
                quote_failures: this.quote_failures,
                last_quote_at: this.last_quote_at,
                last_quote_symbol: this.last_quote_symbol,
                broker_error: this.quote_failure,
                last_tick_at: streams.last_tick_at,
            });
            if (session_scan) {
                this.set({
                    view: 'running',
                    scanning: false,
                    progress: null,
                    result,
                    error: null,
                    streams,
                    live_updated_at: now,
                });
                await this.applyRescanSignal(result);
                return result;
            }
            this.set({
                view: 'results',
                scanning: false,
                progress: null,
                result,
                error: null,
                streams,
                live_updated_at: now,
                bot: { ...this.state.bot, phase: best ? 'SIGNAL_READY' : 'IDLE' },
            });
            if (this.shouldAutoStart(result)) void this.runBot();
            return result;
        } catch (error) {
            const message = errorText(error);
            if (session_scan) {
                this.failSession(`The fresh analysis failed: ${message}`);
                return null;
            }
            this.set({
                scanning: false,
                progress: null,
                error: message,
                view: 'dashboard',
            });
            return null;
        }
    }
 
    /**
     * Chooses the market the focused analysis follows. Switching away from a
     * scanned market re-runs the analysis for the new selection, so the old
     * market's signal and quote can never be shown under the new symbol.
     */
    setFocusSymbol(symbol: string | null) {
        if (this.state.scanning) return;
        const ones_only = topTwoMatchesOnly(
            this.state.analysis_method,
            this.state.family,
            this.state.logic,
            this.state.targets
        );
        const next =
            symbol &&
            this.state.markets.some(
                market =>
                    market.symbol === symbol &&
                    (this.state.analysis_method === 'matches' ||
                        (ones_only
                            ? isOneSecondSymbol(market.symbol)
                            : marketInScope(market.symbol, this.state.market_scope)))
            )
                ? symbol
                : null;
        const changed = next !== this.state.focus_symbol;
        this.set({ focus_symbol: next, error: null });
        if (!changed || this.state.view !== 'results' || !this.state.result) return;
        const hydrated = next !== null && this.feed.snapshot(next)?.hydrated === true;
        if (next === null || !hydrated) {
            void this.startScan(this.state.family);
            return;
        }
        void this.refreshLive(true);
    }
 
    /** Loads the open digit markets so the selector can list them. */
    async loadMarkets(): Promise<MarketInfo[]> {
        let markets = digitAnalyser.getState().markets;
        if (!markets.length) {
            await digitAnalyser.refreshMarkets();
            markets = digitAnalyser.getState().markets;
        }
        const ones_only = topTwoMatchesOnly(
            this.state.analysis_method,
            this.state.family,
            this.state.logic,
            this.state.targets
        );
        const in_universe = (symbol: string): boolean =>
            this.state.analysis_method === 'matches'
                ? true
                : ones_only
                  ? isOneSecondSymbol(symbol)
                  : marketInScope(symbol, this.state.market_scope);
        const open = markets
            .filter(market => market.is_open && (!ones_only || isOneSecondSymbol(market.symbol)))
            .slice()
            .sort((a, b) => marketRank(a) - marketRank(b) || a.symbol.localeCompare(b.symbol));
        if (!open.length) return this.state.markets;
        const current = this.state.focus_symbol;
        const valid = current && open.some(market => market.symbol === current && in_universe(market.symbol)) ? current : null;
        // No symbol is chosen by default: the scan follows the all-markets
        // option until the user picks a specific market.
        this.set({ markets: open, focus_symbol: valid });
        return open;
    }
 
    /**
     * A silent socket never emits `close`, so the feed reports it. Reopening
     * the connection rehydrates real history and re-subscribes every market
     * the scan covered, instead of letting the panel go stale.
     */
    private async recoverConnection(): Promise<void> {
        if (this.recovering && Date.now() - this.recovered_at < 30000) return;
        // Deriv throttles repeated handshakes, so a failed recovery waits
        // longer each time instead of hammering the endpoint.
        if (Date.now() < this.reconnect_after) return;
        // Replacing the socket drops every contract subscription, so it must
        // wait for a running bot to finish rather than break its monitoring.
        if (this.session !== null || isBotRunning()) return;
        if (typeof (api_base as unknown as { init?: unknown }).init !== 'function') return;
        this.recovering = true;
        this.recovered_at = Date.now();
        try {
            await api_base.init(true);
            const api = digitApi();
            if (!api) return;
            this.feed.attach(api);
            const wanted = new Set(this.state.diagnostics.scan_symbols);
            const scope = this.state.markets.filter(
                market => market.is_open && (!wanted.size || wanted.has(market.symbol))
            );
            if (scope.length) await this.feed.ensure(scope, { force: true });
            this.set({ streams: this.feed.status() });
            this.publishDiagnostics(this.connectionInfo());
            if (this.state.view === 'results') void this.refreshLive(true);
        } catch (error) {
            this.set({ error: `Reconnecting failed: ${errorText(error)}` });
        } finally {
            this.recovering = false;
            // Ticks clear the backoff; a socket that stays silent stretches it.
            if (this.feed.status().live > 0) {
                this.reconnect_attempts = 0;
                this.reconnect_after = 0;
            } else {
                this.reconnect_attempts += 1;
                this.reconnect_after =
                    Date.now() + Math.min(120000, RECONNECT_COOLDOWN_MS * 2 ** (this.reconnect_attempts - 1));
            }
        }
    }
 
    /** Re-reads every scanned market's data condition from the live feed. */
    private reassessData(result: ScanResult, has_result = Boolean(result.best), now = Date.now()): ScanDataSummary {
        const streams = this.feed.status();
        const reports = result.data.markets.map(report => {
            const fresh = this.feed.snapshot(report.symbol);
            if (!fresh) return report;
            return assessMarketHistory({
                symbol: fresh.symbol,
                name: fresh.name,
                pip_size: fresh.pip_size,
                prices: fresh.prices,
                times: fresh.times,
                received_at: fresh.last_arrival_at ?? (fresh.updated_at || null),
                now,
            });
        });
        return summariseScanData(reports, {
            markets_total: result.markets_total,
            has_result,
            now,
            connection_error: streams.live === 0 ? this.feed.connectionError() : null,
            quote_error:
                !has_result && this.quote_failure && this.quote_calls > 0
                    ? describeQuoteFailure(this.quote_failure)
                    : null,
        });
    }
 
    /**
     * The markets a live refresh may read. A chosen market is the whole
     * refresh; "All markets" re-reads every market the scan covered, so the
     * signal can move to whichever market is strongest now.
     */
    private liveScope(result: ScanResult): MarketInfo[] {
        const by_symbol = new Map(this.state.markets.map(market => [market.symbol, market]));
        if (this.state.focus_symbol) {
            const market =
                by_symbol.get(this.state.focus_symbol) ??
                (result.focus_market?.symbol === this.state.focus_symbol ? result.focus_market : null);
            return market ? [market] : [];
        }
        const scanned = Object.keys(result.samples)
            .map(symbol => by_symbol.get(symbol) ?? null)
            .filter((market): market is MarketInfo => market !== null);
        if (scanned.length) return scanned;
        const fallback = result.focus_symbol ?? result.best?.symbol ?? null;
        const market = fallback
            ? by_symbol.get(fallback) ??
              (result.focus_market?.symbol === fallback ? result.focus_market : null)
            : null;
        return market ? [market] : [];
    }
 
    /**
     * Re-analyses the selector's scope from the live buffers and re-quotes the
     * signal only when its price has aged. Called by the results view while it
     * is open, so new ticks reach the model without a manual rescan. A single
     * chosen market stays that market; with "All markets" every scanned market
     * is re-read and re-ranked, so the signal is never pinned to the market of
     * the previous scan.
     */
    async refreshLive(force = false): Promise<void> {
        const state = this.state;
        const result = state.result;
        if (!result || state.scanning) return;
        if (this.live_refreshing) {
            if (Date.now() - this.live_refresh_started < LIVE_REFRESH_STALE_MS) return;
            // A request against a dead socket can hang; do not let it block
            // every later refresh on a recovered connection.
            this.live_refreshing = false;
        }
        this.set({ streams: this.feed.status() });
        if (this.feed.status().live > 0 && this.reconnect_attempts) {
            this.reconnect_attempts = 0;
            this.reconnect_after = 0;
        }
        const scope = this.liveScope(result);
        if (!scope.length) return;
        const api = digitApi();
        if (!api) return;
        this.feed.attach(api);
        this.refreshAccount();
        // A signed-out visitor must not keep getting fresh analysis from the
        // cached result that was produced while the account was connected.
        if (!isSignedIn()) return;
 
        // A reconnected socket has no buffers, and a newly added market was
        // never hydrated. Both are restored from this connection's history
        // before any analysis runs, so no stale tick can pass as live.
        const missing = scope.filter(market => this.feed.snapshot(market.symbol)?.hydrated !== true);
        if (missing.length) {
            await this.feed.retry(missing, { force: true });
            this.set({ streams: this.feed.status() });
        }
        const snapshots = new Map<string, MarketSnapshot>();
        for (const market of scope) {
            const snapshot = this.feed.snapshot(market.symbol);
            if (snapshot?.hydrated) snapshots.set(market.symbol, snapshot);
        }
 
        // Freshness is re-derived on every refresh, even when no new price has
        // arrived: the summary must follow the feed, so a stalled stream reads
        // as NO LIVE DATA instead of a frozen panel.
        const live_data = this.reassessData(result);
        this.set({
            result: { ...this.state.result!, data: live_data, status: live_data.status, streams: this.feed.status() },
            streams: this.feed.status(),
        });
        this.publishDiagnostics();
 
        // Hygiene runs even when no scope price is new: one quiet market must
        // be re-hydrated while the rest keep streaming.
        if (Date.now() - this.last_stale_check > HISTORY_REFRESH_MS) {
            this.last_stale_check = Date.now();
            void this.feed.refreshStale();
        }
        if (!snapshots.size) return;
 
        if (!force) {
            const advanced = [...snapshots.values()].some(
                snapshot => snapshot.last_epoch > (this.live_epoch.get(snapshot.symbol) ?? 0)
            );
            if (!advanced) return;
            if (state.live_updated_at !== null && Date.now() - state.live_updated_at < LIVE_REFRESH_MS) return;
        }
        if (!api) return;
 
        this.live_refreshing = true;
        this.live_refresh_started = Date.now();
        try {
            const family = state.family;
            // A live refresh inside a session must keep the engine, rule
            // settings and barriers the session began with.
            const targets = this.session?.targets ?? state.targets;
            const method = this.session?.method ?? state.analysis_method;
            const logic = this.session?.logic ?? state.logic;
            // MODE 2 and MODE 3 keep their fixed engine scope on every live
            // refresh, even if the dashboard pins were changed.
            const engine_scope = engineScopeFor(method, family, targets, logic);
            const scan_family = engine_scope.family;
            const scan_targets = engine_scope.targets;
            const scan_logic = engine_scope.logic;
            const quoteKey = (candidate: { symbol: string; contract: string; target: number | null }) =>
                `${candidate.symbol}:${candidate.contract}:${candidate.target}`;
            const samples = new Map<string, ScanSample>();
            const evaluations = new Map<string, MarketEvaluation>();
            for (const [symbol, snapshot] of snapshots) {
                const sample: ScanSample = {
                    symbol,
                    name: snapshot.name,
                    pip_size: snapshot.pip_size,
                    digits: snapshot.digits,
                };
                samples.set(symbol, sample);
                if (method === 'logic' || method === 'parity' || method === 'matches' || method === 'over2') {
                    evaluations.set(symbol, evaluateLogicMarket(sample, scan_family, scan_targets, scan_logic).evaluation);
                } else {
                    const aiEvaluation = evaluateMarket(sample, 'ALL', scan_targets, {
                        entry_horizon: this.state.risk.duration_ticks,
                        auto_duration: this.state.risk.duration_mode === 'auto',
                    });
                    const ruleEvaluation = evaluateLogicMarket(
                        sample,
                        scan_family,
                        scan_targets,
                        scan_logic,
                        aiEvaluation.ensemble
                    );
                    evaluations.set(symbol, fuseWithRuleEvidence(aiEvaluation, ruleEvaluation.evaluation));
                }
            }
            const ensembleFor = (symbol: string): EnsembleReport | null => {
                const fresh = evaluations.get(symbol);
                if (fresh) return fresh.ensemble;
                const stored = result.samples[symbol];
                return stored ? buildEnsemble(stored.digits) : null;
            };
 
            // Reuse every market's open quotes so a tick does not cost a
            // request; the best candidate is re-quoted below when its price
            // has aged.
            const previous = new Map<string, ScanCandidate>();
            result.candidates
                .filter(candidate => candidate.priced)
                .forEach(candidate => previous.set(quoteKey(candidate), candidate));
 
            // A market that was just focused has no quote yet. Without one it
            // would never reach the ranked list, so its strongest candidate is
            // quoted before ranking.
            const focus_evaluation = state.focus_symbol ? evaluations.get(state.focus_symbol) : undefined;
            if (state.focus_symbol && focus_evaluation) {
                const top = shortlistForQuote(
                    focus_evaluation,
                    1,
                    scan_family !== 'ALL' ? scan_family : undefined,
                    scan_targets
                )[0];
                const key = top ? quoteKey(top) : null;
                if (top && key && !previous.has(key)) {
                    const quote = await this.quote(api, top, state.risk);
                    if (quote) previous.set(key, withQuote(top, quote));
                }
            }
 
            const repriced: ScanCandidate[] = [];
            evaluations.forEach(evaluation => {
                evaluation.candidates.forEach(candidate => {
                    const old = previous.get(quoteKey(candidate));
                    repriced.push(
                        old && old.ask_price !== null && old.payout !== null
                            ? withQuote(candidate, { ask_price: old.ask_price, payout: old.payout })
                            : candidate
                    );
                });
            });
            // Markets outside the refresh scope keep their last analysis; the
            // scoped markets are replaced whole, so no stale candidate of a
            // refreshed market can compete with its new one.
            const refreshed = new Set(evaluations.keys());
            const others = result.candidates.filter(candidate => !refreshed.has(candidate.symbol));
            const merged = attachEdgeSignificance([...others, ...repriced]);
            const classified = merged.map(candidate =>
                classifySignal(candidate, ensembleFor(candidate.symbol))
            );
            let ranked = rankCandidates(classified);
            const scoped = ranked.filter(
                candidate =>
                    (scan_family === 'ALL' || candidate.contract === scan_family) &&
                    matchesTargets(candidate, scan_targets)
            );
            const focused_ranked = state.focus_symbol
                ? scoped.filter(candidate => candidate.symbol === state.focus_symbol)
                : [];
            let best = selectSignal(focused_ranked.length ? focused_ranked : scoped);
 
            if (best) {
                const key = quoteKey(best);
                const quoted_at = this.quote_times.get(key) ?? 0;
                if (!best.priced || Date.now() - quoted_at > 10000) {
                    const quote = await this.quote(api, best, state.risk);
                    if (quote) {
                        const fresh = classifySignal(withQuote(best, quote), ensembleFor(best.symbol));
                        ranked = ranked.map(candidate =>
                            candidate === best ? fresh : candidate
                        );
                        best = fresh;
                    }
                }
            }
            // A refused re-quote must not erase the analysis: the same candidate
            // stays visible without a price. On demo it remains runnable with a
            // warning; live execution stays blocked until a quote returns, and
            // the diagnostics panel carries the broker's own message.
            if (!best && this.quote_failure && result.best) {
                const previous_best = result.best;
                const fallback = merged.find(
                    candidate =>
                        candidate.symbol === previous_best.symbol &&
                        candidate.contract === previous_best.contract &&
                        candidate.target === previous_best.target
                );
                best = fallback ? classifySignal(fallback, ensembleFor(fallback.symbol)) : null;
            }
 
            const now = Date.now();
            // Every market's freshness comes from its own live buffer, so the
            // summary tracks the feed instead of the moment of the scan.
            const data = this.reassessData(result, Boolean(best), now);
            const board_symbol = state.focus_symbol ?? best?.symbol ?? result.focus_symbol ?? null;
            const market =
                (board_symbol ? this.state.markets.find(item => item.symbol === board_symbol) : null) ??
                (board_symbol && board_symbol === result.focus_market?.symbol ? result.focus_market : null);
            const board = board_symbol
                ? evaluations.get(board_symbol)?.ensemble.digit_board ?? result.digit_board
                : result.digit_board;
            snapshots.forEach((snapshot, symbol) => this.live_epoch.set(symbol, snapshot.last_epoch));
            const merged_samples = { ...result.samples };
            samples.forEach((sample, symbol) => {
                merged_samples[symbol] = sample;
            });
            this.set({
                result: {
                    ...result,
                    ts: now,
                    status: data.status,
                    data,
                    candidates: ranked.length ? ranked : classified,
                    best,
                    best_tier: best?.tier ?? null,
                    decision: decisionFor(result, best),
                    families: familySummaries(ranked),
                    signal_status: signalStatusOf(best),
                    signal_id: best ? signalIdOf(best, now) : null,
                    signal_expires_at: best ? now + SIGNAL_TTL_MS : null,
                    quote_error:
                        !best?.priced && this.quote_failure && this.quote_calls > 0
                            ? describeQuoteFailure(this.quote_failure)
                            : null,
                    digit_board: board,
                    focus_symbol: board_symbol,
                    focus_market: market,
                    samples: merged_samples,
                    streams: this.feed.status(),
                    live_updated_at: now,
                },
                streams: this.feed.status(),
                live_updated_at: now,
            });
            this.publishDiagnostics({
                symbol: board_symbol,
                market_name: market?.name ?? null,
                contract: scan_family,
                analysis_status: data.status,
                quote_status: best?.priced ? 'quoted' : this.quote_failure ? 'failed' : this.state.diagnostics.quote_status,
                quote_requests: this.quote_calls,
                quote_failures: this.quote_failures,
                last_quote_at: this.last_quote_at,
                last_quote_symbol: this.last_quote_symbol,
                broker_error: this.quote_failure,
                last_tick_at: this.feed.status().last_tick_at,
            });
            // A rule-engine signal that becomes valid on live ticks is started
            // by automatic mode without waiting for the next rescan.
            if (
                (method === 'logic' || method === 'parity' || method === 'matches' || method === 'over2') &&
                this.state.bot.status === 'idle' &&
                this.state.result &&
                this.shouldAutoStart(this.state.result)
            ) {
                void this.runBot();
            }
        } catch (error) {
            this.set({ error: `Live refresh failed: ${errorText(error)}` });
        } finally {
            this.live_refreshing = false;
        }
    }
 
    rescan() {
        return this.startScan(this.state.family);
    }
 
    /**
     * Replays the selected signal over the scanned market's own ticks. The
     * model is refitted on the earlier ticks only, so this is a real
     * walk-forward test rather than a curve fit.
     */
    async replay(): Promise<ReplayReport | null> {
        const result = this.state.result;
        const best = result?.best ?? null;
        if (!result || !best || this.state.replay_running) return result?.replay ?? null;
        const sample = result.samples[best.symbol];
        if (!sample) {
            this.set({ error: 'The tick history for this market is no longer available. Run the analysis again.' });
            return null;
        }
        this.set({ replay_running: true, error: null });
        await idle(30);
        try {
            const report = replayCandidate(sample, best);
            this.set({
                replay_running: false,
                result: report
                    ? { ...result, replay: report, decision: withReplayOutcome(result.decision, report) }
                    : result,
                error: report ? null : 'Not enough tick history to replay this signal.',
            });
            return report;
        } catch (error) {
            this.set({ replay_running: false, error: errorText(error) });
            return null;
        }
    }
 
    /** Publishes an explicit data-failure result instead of a generic scan error. */
    private publishDataFailure(family: FamilyScope, reason: string) {
        const data = summariseScanData([], { markets_total: 0, has_result: false, connection_error: reason });
        const result: ScanResult = {
            ts: Date.now(),
            family,
            targets: this.state.targets,
            status: 'NO_LIVE_DATA',
            data,
            markets_scanned: 0,
            markets_total: 0,
            candidates: [],
            best: null,
            best_tier: null,
            families: familySummaries([]),
            reversion: null,
            replay: null,
            no_signal: null,
            decision: buildDecision(null, { no_signal: reason, screened: 0 }),
            elapsed_ms: 0,
            quotes: 0,
            quote_failures: 0,
            signal_status: 'NONE',
            signal_id: null,
            signal_expires_at: null,
            quote_error: reason,
            focus_symbol: null,
            focus_market: null,
            digit_board: [],
            streams: this.feed.status(),
            live_updated_at: Date.now(),
            samples: {},
        };
        this.set({
            view: 'results',
            scanning: false,
            progress: null,
            result,
            error: null,
            diagnostics: {
                ...idleDiagnostics(),
                ...this.connectionInfo(),
                contract: family,
                analysis_status: 'NO_LIVE_DATA',
                last_tick_at: this.feed.status().last_tick_at,
            },
        });
    }
 
    /**
     * Requests a real proposal for exactly this candidate's symbol and barrier.
     * The broker's own code and message are kept on failure; transient
     * conditions are retried once, deterministic refusals are not.
     */
    private async quote(api: AnalyserApi, candidate: ScanCandidate, risk: RiskSettings): Promise<ScanQuote> {
        // A closed socket never answers a proposal; waiting out the timeout for
        // every candidate would freeze the scan for minutes. A reconnected
        // socket is used immediately, so a recovered scan can still be priced.
        const live = digitApi() ?? api;
        const ready = live.connection?.readyState;
        if (typeof ready === 'number' && ready !== 1) {
            this.quote_calls++;
            this.quote_failures++;
            this.quote_failure = this.recordQuoteFailure(
                candidate,
                new Error('The trading connection is not open, so the proposal was not requested.'),
                1
            );
            this.setQuoteDiagnostics('failed', candidate, this.quote_failure);
            return null;
        }
        const payload = {
            proposal: 1,
            amount: risk.stake,
            basis: 'stake',
            contract_type: candidate.contract,
            currency: this.state.demo?.currency ?? 'USD',
            underlying_symbol: candidate.symbol,
            duration: effectiveDuration(risk, candidate),
            duration_unit: 't',
            ...(candidate.target === null ? {} : { barrier: candidate.target }),
        };
        this.last_quote_symbol = candidate.symbol;
        let failure: QuoteFailure | null = null;
 
        for (let attempt = 1; attempt <= QUOTE_ATTEMPTS; attempt++) {
            this.quote_calls++;
            this.setQuoteDiagnostics('requesting', candidate, this.quote_failure);
            try {
                const response = await withTimeout(live.send(payload), QUOTE_TIMEOUT_MS, 'proposal');
                // Some transports resolve with an error payload instead of rejecting.
                if (response?.error) {
                    failure = this.recordQuoteFailure(candidate, response, attempt);
                } else {
                    const proposal = response?.proposal;
                    const ask_price = Number(proposal?.ask_price);
                    const payout = Number(proposal?.payout);
                    if (!Number.isFinite(ask_price) || !Number.isFinite(payout) || ask_price <= 0 || payout <= 0) {
                        failure = {
                            symbol: candidate.symbol,
                            contract: candidate.contract,
                            target: candidate.target,
                            code: 'EmptyProposal',
                            message: 'The proposal response did not include a positive ask_price and payout.',
                            kind: 'unknown',
                            attempts: attempt,
                            at: Date.now(),
                        };
                    } else {
                        this.quote_failure = null;
                        this.last_quote_at = Date.now();
                        this.quote_times.set(
                            `${candidate.symbol}:${candidate.contract}:${candidate.target}`,
                            this.last_quote_at
                        );
                        this.setQuoteDiagnostics('quoted', candidate, null);
                        return { ask_price, payout };
                    }
                }
            } catch (error) {
                failure = this.recordQuoteFailure(candidate, error, attempt);
            }
            if (!failure || !RETRYABLE[failure.kind] || attempt >= QUOTE_ATTEMPTS) break;
            await idle(QUOTE_RETRY_DELAY_MS * attempt);
        }
 
        this.quote_failures++;
        this.quote_failure = failure;
        this.setQuoteDiagnostics('failed', candidate, failure);
        return null;
    }
 
    private recordQuoteFailure(candidate: ScanCandidate, error: unknown, attempts: number): QuoteFailure {
        const { code, message } = brokerError(error);
        return {
            symbol: candidate.symbol,
            contract: candidate.contract,
            target: candidate.target,
            code,
            message,
            kind: quoteFailureKind(code, message),
            attempts,
            at: Date.now(),
        };
    }
 
    private setQuoteDiagnostics(
        status: ScanDiagnostics['quote_status'],
        candidate: ScanCandidate,
        failure: QuoteFailure | null
    ) {
        this.set({
            diagnostics: {
                ...this.state.diagnostics,
                ...this.connectionInfo(),
                symbol: candidate.symbol,
                market_name: candidate.market_name,
                quote_status: status,
                quote_requests: this.quote_calls,
                quote_failures: this.quote_failures,
                last_quote_symbol: candidate.symbol,
                broker_error: failure,
            },
        });
    }
 
    // ── execution ───────────────────────────────────────────────────────
 
    private riskContext(candidate: ScanCandidate | null) {
        const account = readAccount();
        return {
            balance: account.balance,
            is_demo: account.is_virtual,
            signal_age_ms: this.state.result ? Date.now() - this.state.result.ts : Number.POSITIVE_INFINITY,
            sample_size: candidate?.sample_size ?? 0,
            reliability: candidate?.reliability ?? 0,
        };
    }
 
    checkRisk(): RiskCheck {
        const check = this.previewRisk();
        this.set({ risk_check: check });
        return check;
    }
 
    /** Pure preview for rendering; runBot always re-validates. */
    previewRisk(): RiskCheck {
        const best = this.state.result?.best ?? null;
        return validateRisk(this.state.risk, best, this.riskContext(best));
    }
 
    /**
     * Automatic execution only starts when the dashboard switch is on. The
     * rule engine's Over/Under entry pattern is enforced by the bot's own
     * entry gate, so an automatic logic session may start while the analyser
     * is still waiting for the pattern instead of missing it.
     */
    private shouldAutoStart(result: ScanResult): boolean {
        const state = this.state;
        return (
            state.risk.execution_mode === 'automatic' &&
            state.auto_confirmed &&
            state.view === 'results' &&
            Boolean(result.best && (result.best.priced || isDigitStatsRule(result.best.logic?.mode))) &&
            // Automatic execution only runs validated edges; a NO TRADE
            // verdict stays a manual decision.
            result.decision.action === 'TRADE' &&
            state.bot.status !== 'running' &&
            state.bot.status !== 'starting'
        );
    }
 
    private beginSession(auto: boolean): SessionContext {
        this.auto_stop_streak = 0;
        this.auto_stop_settled = -1;
        // Store the engine scope the session really scans, so rescans keep the
        // same barriers (MODE 2 always swaps the pins for Even/Odd, MODE 3 for
        // the Matches gap rule on every digit).
        const scope = engineScopeFor(
            this.state.analysis_method,
            this.state.family,
            this.state.targets,
            this.state.logic
        );
        this.session = {
            started_at: Date.now(),
            family: scope.family,
            // Every rescan in this session keeps the barriers it began with.
            targets: scope.targets,
            method: this.state.analysis_method,
            logic: scope.logic,
            auto,
            signal: null,
            used: new Set(),
            segment_base_net: 0,
            seen: new Map(),
            settled: 0,
            rescan_cursor: 0,
            loss_rescan_base: 0,
            rescans: 0,
            rescanning: false,
            rescan_retries: 0,
            paused: false,
            // Contracts that settled before this session must never be counted.
            ignore: new Set(readBotTrades(null).map(trade => trade.id)),
        };
        return this.session;
    }
 
    /**
     * The bot's take-profit and stop-loss blocks read the engine's own session
     * total, so they receive the configured limits whole. The analyser keeps
     * monitoring session-wide totals separately and stops on the same limits.
     */
    private segmentLimits(session: SessionContext, candidate?: ScanCandidate | null) {
        const risk = this.state.risk;
        const until_rescan = risk.auto_rescan
            ? Math.max(1, risk.rescan_after - (session.settled - session.rescan_cursor))
            : MAX_RUNS;
        const until_max = risk.max_trades > 0 ? Math.max(1, risk.max_trades - session.settled) : MAX_RUNS;
        // The Differs lanes fix their own runs (2 by default); the segment
        // never trades more than the rule itself asks for.
        const until_candidate =
            candidate?.suggested_runs && candidate.suggested_runs > 0
                ? Math.max(1, candidate.suggested_runs - (session.settled - session.rescan_cursor))
                : MAX_RUNS;
        return {
            take_profit: cents(risk.take_profit),
            stop_loss: cents(risk.stop_loss),
            max_runs: Math.max(1, Math.min(MAX_RUNS, until_rescan, until_max, until_candidate)),
        };
    }
 
    /** The bot's own take-profit or stop-loss fired; end the session with it. */
    private handleRiskStop(notice: RiskStopNotice) {
        const status = this.state.bot.status;
        if (!this.session || (status !== 'running' && status !== 'starting')) return;
        // The bot stopped itself; collect the final settlement without letting
        // the poll relabel the stop as a generic engine stop.
        this.stop_requested = true;
        this.refreshBot();
        const session = this.session;
        if (!session) return;
        const profit = Number.isFinite(notice.profit) ? notice.profit : this.state.bot.net;
        const settled = Math.max(session.settled, this.state.bot.completed);
        // The bot's blocks read the engine's own total, which restarts with
        // every segment after a rescan. Only the session total decides whether
        // the configured limit was actually reached.
        const total = cents(session.segment_base_net + profit);
        const risk = this.state.risk;
        const reached =
            notice.kind === 'take_profit'
                ? total >= risk.take_profit - 1e-6
                : total <= -risk.stop_loss + 1e-6;
        if (reached) {
            this.endSession(notice.kind, this.stopMessage(notice.kind, settled, total));
            return;
        }
        const limit = cents(notice.kind === 'take_profit' ? risk.take_profit : -risk.stop_loss);
        const label = notice.kind === 'take_profit' ? 'take-profit' : 'stop-loss';
        const money = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
        void this.continueSession(
            `The bot's own ${label} limit stopped this segment at ${money(total)}, but the session limit is ${money(limit)}. ` +
                (session.auto || risk.execution_mode === 'automatic'
                    ? 'The session continues toward its configured limit.'
                    : 'Resume to continue toward the session limit.'),
            settled,
            total
        );
    }
 
    /**
     * Keeps a session alive after a segment-level stop (the bot's own breaker
     * or a false engine-stop reading) without ever crossing the session limits.
     * Automatic sessions restart with the current signal, or re-scan when it
     * has expired; manual sessions stay paused for the user.
     */
    private async continueSession(message: string, settled: number, net: number): Promise<void> {
        const session = this.session;
        if (!session) return;
        const token = ++this.continue_token;
        session.paused = true;
        this.bot_signature = '';
        this.set({
            bot: {
                ...this.state.bot,
                status: 'paused',
                phase: 'CHECKING_LIMITS',
                stop_reason: null,
                completed: settled,
                net,
                message,
            },
        });
        if (!(session.auto || this.state.risk.execution_mode === 'automatic')) return;
        // The engine's teardown has to finish before the next start is accepted.
        const deadline = Date.now() + 15000;
        while (isBotRunning() && Date.now() < deadline) await idle(200);
        if (this.session !== session || this.continue_token !== token) return;
        this.stop_requested = false;
        if (session.rescanning) return;
        const signal = session.signal;
        const candidate = signal ? this.locateSignalCandidate(signal) : null;
        // With automatic rescans the segment's signal is spent the moment the
        // engine stops: rebuilding the same market/prediction would trade one
        // opportunity twice and repeat the same signal in the build history.
        // The next segment must come from a fresh analysis, which scans every
        // market again and skips the contracts this session already used.
        // MODE 3 also re-analyses at every segment boundary so both the
        // Matches and Differs rules keep following the live digit percentages.
        // MODE 4 re-analyses at every boundary too, so every Over 2 strategy is
        // rebuilt from the market's own 1000 ticks.
        const refresh = this.state.risk.auto_rescan || session.method === 'matches' || session.method === 'over2';
        if (!refresh && signal && candidate && Date.now() - signal.ts <= SIGNAL_TTL_MS) {
            await this.launch(candidate as ScanCandidate, { auto: true });
            return;
        }
        if (this.session !== session || this.continue_token !== token) return;
        await this.rescanSession();
    }
 
    private locateSignalCandidate(signal: BotSignal): ScanCandidate | null {
        return (
            this.state.result?.candidates.find(
                candidate =>
                    candidate.symbol === signal.symbol &&
                    candidate.contract === signal.contract &&
                    candidate.target === signal.target
            ) ?? null
        );
    }
 
    /**
     * Consecutive settled losses in the live session. Restarts rebuild the bot,
     * so this streak is handed to the architect to keep the recovery stake.
     */
    private consecutiveLosses(): number {
        const session = this.session;
        if (!session) return 0;
        const settled = [...session.seen.values()].filter(trade => trade.won !== null);
        let streak = 0;
        for (let index = settled.length - 1; index >= 0; index--) {
            if (settled[index].won) break;
            streak++;
        }
        return streak;
    }

    /**
     * Re-quotes, re-validates and hands the exact signal to the architect bot.
     * Called for a first run, a resume and every rescan restart.
     */
    private async launch(candidate: ScanCandidate, options: { auto: boolean }): Promise<boolean> {
        const state = this.state;
        const result = state.result;
        if (!result) return false;
        const api = digitApi();
        if (!api) {
            this.set({ error: 'No trading connection. Open the app and sign in first.' });
            return false;
        }
 
        this.refreshAccount();
        const precheck = validateRisk(state.risk, candidate, this.riskContext(candidate));
        this.set({ risk_check: precheck, error: precheck.ok ? null : precheck.blocking.join(' ') });
        if (!precheck.ok) {
            this.set({
                bot: {
                    ...state.bot,
                    status: 'paused',
                    phase: 'SIGNAL_READY',
                    message: precheck.blocking[0] ?? 'The signal cannot be executed.',
                },
            });
            return false;
        }
 
        this.set({
            bot: {
                ...state.bot,
                status: 'starting',
                phase: 'BOT_READY',
                message: 'Re-quoting the signal before starting…',
                conversation_id: null,
            },
            error: null,
        });
 
        try {
            const quote = await this.quote(api, candidate, state.risk);
            // A refused re-quote limits confidence but does not stop a demo
            // run: the broker still prices the contract at purchase. Live
            // execution needs a fresh quote before real money is committed,
            // except for the digit-stats rules whose entry is decided by the
            // digits' own percentages rather than the payout.
            if (!quote && !this.riskContext(candidate).is_demo && !isDigitStatsRule(candidate.logic?.mode)) {
                throw new Error(
                    this.quote_failure
                        ? describeQuoteFailure(this.quote_failure)
                        : 'The broker did not return a fresh payout quote.'
                );
            }
            // Re-classify against the current model instead of trusting the
            // tier from the earlier scan moment.
            let refreshed: ScanCandidate = candidate;
            if (quote) {
                const sample = result.samples[candidate.symbol];
                const ensemble = sample ? buildEnsemble(sample.digits) : null;
                const reclassified = classifySignal(withQuote(candidate, quote), ensemble);
                // Re-quoting may downgrade a validated signal, never upgrade one.
                refreshed =
                    candidate.tier === 'validated' || reclassified.tier === 'validated'
                        ? reclassified
                        : { ...reclassified, tier: 'estimated' };
            }
            const check = validateRisk(state.risk, refreshed, this.riskContext(refreshed));
            if (!check.ok) throw new Error(check.blocking.join(' '));
 
            const markets = digitAnalyser.getState().markets;
            const market = markets.find(item => item.symbol === candidate.symbol) ?? null;
            const market_ref = marketRefFromInfo(market);
            if (!market_ref) throw new Error(`No market mapping is available for ${candidate.symbol}.`);
 
            const starting_new = this.session === null;
            const session = this.session ?? this.beginSession(options.auto);
            session.auto = options.auto;
            const carried = starting_new
                ? { wins: 0, losses: 0, net: 0, completed: 0 }
                : { wins: state.bot.wins, losses: state.bot.losses, net: state.bot.net, completed: state.bot.completed };
            session.segment_base_net = carried.net;
            const limits = this.segmentLimits(session, refreshed);
 
            const duration_ticks = effectiveDuration(state.risk, refreshed);
            // A restart mid-session must resume the recovery stake: the rebuilt
            // bot re-runs "Run once at start" and would otherwise trade the
            // base stake again, so martingale never fires after a segment stop.
            const carry_losses = this.consecutiveLosses();
            const carry_stake = carry_losses > 0 ? recoveryStake(state.risk, carry_losses) : undefined;
            const outcome = await syncArchitectSignal({
                symbol: candidate.symbol,
                market: market_ref,
                contract: candidate.contract,
                target: candidate.target,
                label: candidate.label,
                stake: state.risk.stake,
                bulk_trades: state.risk.bulk_trades,
                duration_ticks,
                max_runs: limits.max_runs,
                stop_loss: limits.stop_loss,
                take_profit: limits.take_profit,
                martingale: state.risk.martingale,
                martingale_after_losses: state.risk.martingale_after_losses,
                carry_stake,
                carry_losses: carry_losses > 0 ? carry_losses : undefined,
                probability: refreshed.probability,
                probability_low: refreshed.probability_low,
                quality: refreshed.tier,
                baseline: refreshed.sample_size,
                agreement: refreshed.stability,
                entry_digit: this.entryGateEnabled() ? refreshed.entry_digit : null,
                // MODE 4 builds the dedicated Over 2 gate; the bot re-checks
                // the exact statistics and entry trigger before every trade.
                entry_over2:
                    session.method === 'over2' && refreshed.logic?.mode === 'over2'
                        ? refreshed.logic.over2_lane?.id ?? null
                        : null,
                entry_over2_runs:
                    session.method === 'over2' &&
                    refreshed.logic?.mode === 'over2' &&
                    refreshed.logic.over2_lane?.id === 'M3'
                        ? (state.logic.over2_three_runs === 1 ? 1 : 2)
                        : undefined,
                // Logic sessions scan their entry once per segment, then trade
                // the remaining runs before the rescan rebuilds the bot.
                entry_scan: session.method === 'logic' ? 'once' : 'each_trade',
                // MODE 2 records which of the three strategies produced the bot.
                evidence:
                    session.method === 'parity' && refreshed.logic?.parity
                        ? `MODE 2 Even/Odd engine — ${refreshed.logic.parity.label}: ${refreshed.label} on ${
                              market_ref.display
                          }. ${refreshed.logic.parity.prediction.note} Even ${(
                              refreshed.logic.parity.even_share * 100
                          ).toFixed(2)}% / Odd ${(refreshed.logic.parity.odd_share * 100).toFixed(2)}% over the last ${
                              refreshed.logic.parity.window
                          } ticks; signal confidence ${(refreshed.logic.parity.confidence * 100).toFixed(
                              1
                          )}%; historical ${refreshed.logic.parity.out_of_sample.streak.note}`
                        : undefined,
                autorun: true,
                may_stop_running: false,
            });
 
            if (!outcome.ok || !outcome.running) throw new Error(outcome.message);
 
            const signal = botSignalOf(refreshed, result.ts, this.entryGateEnabled(), duration_ticks);
            session.used.add(signalKeyOf(refreshed));
            session.signal = signal;
            session.paused = false;
            this.bot_signature = '';
            this.stop_requested = false;
            this.socket_lost_since = 0;
            this.set({
                view: 'running',
                result: {
                    ...result,
                    best: refreshed,
                    decision: decisionFor(result, refreshed),
                    candidates: result.candidates.map(item =>
                        item.symbol === refreshed.symbol && item.contract === refreshed.contract && item.target === refreshed.target
                            ? refreshed
                            : item
                    ),
                },
                risk_check: check,
                bot: {
                    ...state.bot,
                    status: 'running',
                    phase: 'EXECUTING',
                    message: outcome.message,
                    started_at: Date.now(),
                    conversation_id: outcome.conversation_id,
                    trades: starting_new ? [] : state.bot.trades,
                    wins: carried.wins,
                    losses: carried.losses,
                    net: carried.net,
                    completed: carried.completed,
                    session_started_at: session.started_at,
                    stop_reason: null,
                    signal,
                    auto: options.auto,
                    rescan_after: state.risk.auto_rescan ? state.risk.rescan_after : 0,
                    runs_since_rescan: session.settled - session.rescan_cursor,
                    rescans: session.rescans,
                },
                error: null,
            });
            this.refreshBot();
            this.startMonitor();
            return true;
        } catch (error) {
            const message = errorText(error);
            this.failSession(message, message);
            return false;
        }
    }
 
    async runBot() {
        const state = this.state;
        const best = state.result?.best ?? null;
        if (!best || !state.result) return;
        if (state.bot.status === 'starting' || state.bot.status === 'running') return;
 
        const auto = state.risk.execution_mode === 'automatic';
        if (auto && !state.auto_confirmed) {
            this.set({
                error: 'Turn automatic trading on with the dashboard switch before the bot can start on its own.',
                bot: { ...state.bot, phase: 'SIGNAL_READY', message: 'Automatic execution is not armed.' },
            });
            return;
        }
        this.set({ bot: { ...state.bot, phase: 'SIGNAL_READY' }, error: null });
        await this.launch(best, { auto });
    }
 
    /** Pauses the engine but keeps the session, its totals and its signal. */
    pauseBot() {
        if (this.state.bot.status !== 'running') return;
        this.continue_token++;
        this.stop_requested = true;
        stopExecution();
        if (this.session) this.session.paused = true;
        this.bot_signature = '';
        this.set({
            bot: {
                ...this.state.bot,
                status: 'paused',
                phase: 'BOT_READY',
                message: 'Session paused. No further trades will be placed until you resume.',
            },
        });
    }
 
    /** Resumes with the same signal only while it is still valid. */
    async resumeBot() {
        const session = this.session;
        if (!session || this.state.bot.status !== 'paused' || session.rescanning) return;
        this.clearRescanRetry();
        const signal = session.signal;
        const result = this.state.result;
        const candidate = signal ? this.locateSignalCandidate(signal) : null;
        const stale = !signal || !result || !candidate || Date.now() - signal.ts > SIGNAL_TTL_MS;
        if (stale) {
            this.set({
                bot: {
                    ...this.state.bot,
                    phase: 'ANALYSING_AGAIN',
                    message: 'The signal is no longer valid. Running a fresh analysis before resuming…',
                },
            });
            this.resume_requested = true;
            await this.rescanSession();
            return;
        }
        await this.launch(candidate as ScanCandidate, { auto: session.auto || this.state.risk.execution_mode === 'automatic' });
    }
 
    stopBot() {
        if (this.state.bot.status === 'idle' || this.state.bot.status === 'stopped') return;
        this.endSession('user', 'Stopped by the user. No further trades will be placed.');
    }
 
    private endSession(reason: BotStopReason, message: string) {
        this.stop_requested = true;
        this.continue_token++;
        this.clearRescanRetry();
        this.stopMonitor();
        stopExecution();
        this.bot_signature = '';
        this.set({
            bot: {
                ...this.state.bot,
                status: 'stopped',
                phase: 'IDLE',
                stop_reason: reason,
                message,
            },
        });
        this.session = null;
    }
 
    /** An execution failure keeps the signal visible but stops the session. */
    private failSession(reason: string, message = reason) {
        this.stop_requested = true;
        this.continue_token++;
        this.clearRescanRetry();
        this.stopMonitor();
        stopExecution();
        this.bot_signature = '';
        this.set({
            bot: {
                ...this.state.bot,
                status: 'error',
                phase: 'IDLE',
                stop_reason: 'error',
                message,
            },
            error: reason,
        });
        this.session = null;
    }
 
    private pauseSession(reason: BotStopReason, message: string) {
        if (this.state.bot.status !== 'running') return;
        this.stop_requested = true;
        this.continue_token++;
        this.clearRescanRetry();
        stopExecution();
        if (this.session) this.session.paused = true;
        this.bot_signature = '';
        this.set({
            bot: {
                ...this.state.bot,
                status: 'paused',
                phase: reason === 'expired' ? 'ANALYSING_AGAIN' : 'BOT_READY',
                stop_reason: reason,
                message,
            },
        });
    }
 
    private stopMessage(reason: BotStopReason, settled: number, net: number): string {
        const money = `${net >= 0 ? '+' : ''}${net.toFixed(2)}`;
        if (reason === 'take_profit') {
            return `TAKE PROFIT REACHED — the session stopped after ${settled} settled trades with ${money} profit.`;
        }
        if (reason === 'stop_loss') {
            return `STOP LOSS REACHED — the session stopped after ${settled} settled trades at ${money}.`;
        }
        if (reason === 'max_losses') return `Maximum consecutive losses reached after ${settled} settled trades. The session stopped.`;
        if (reason === 'max_trades') return `The session trade cap of ${settled} trades was reached. The session stopped.`;
        if (reason === 'max_duration') return `The session time limit was reached after ${settled} settled trades. The session stopped.`;
        if (reason === 'logic_exit') return 'The market no longer meets the logic rule. The session stopped.';
        return 'The session stopped. No further trades will be placed.';
    }
 
    private limitBreach(
        session: SessionContext,
        settled: number,
        net: number,
        consecutive_losses: number,
        elapsed: number
    ): BotStopReason {
        if (!settled) return null;
        const risk = this.state.risk;
        if (net >= risk.take_profit) return 'take_profit';
        if (net <= -risk.stop_loss) return 'stop_loss';
        if (risk.max_consecutive_losses > 0 && consecutive_losses >= risk.max_consecutive_losses) return 'max_losses';
        if (risk.max_trades > 0 && settled >= risk.max_trades) return 'max_trades';
        if (risk.max_session_minutes > 0 && elapsed >= risk.max_session_minutes * 60000) return 'max_duration';
        return null;
    }
 
    private clearRescanRetry() {
        if (this.rescan_retry_timer) {
            clearTimeout(this.rescan_retry_timer);
            this.rescan_retry_timer = null;
        }
    }

    /** Keeps the session accounting current even when the analyser panel is closed. */
    private startMonitor() {
        if (this.monitor_timer) return;
        this.monitor_timer = setInterval(() => {
            const { bot } = this.state;
            if (!bot.started_at || bot.status === 'idle' || bot.status === 'stopped' || bot.status === 'error') return;
            this.refreshBot();
        }, MONITOR_MS);
    }

    private stopMonitor() {
        if (!this.monitor_timer) return;
        clearInterval(this.monitor_timer);
        this.monitor_timer = null;
    }
 
    private scheduleRescanRetry(session: SessionContext) {
        this.clearRescanRetry();
        this.rescan_retry_timer = setTimeout(() => {
            this.rescan_retry_timer = null;
            // The user may have stopped or replaced the session meanwhile.
            if (this.session !== session || session.rescanning) return;
            void this.rescanSession();
        }, RESCAN_RETRY_MS);
    }
 
    /** Stops the engine, re-analyses and resumes with the new signal. */
    private async rescanSession(): Promise<void> {
        const session = this.session;
        if (!session || session.rescanning || this.state.scanning) return;
        this.clearRescanRetry();
        session.rescanning = true;
        session.paused = true;
        this.stop_requested = true;
        stopExecution();
        this.bot_signature = '';
        this.set({
            bot: {
                ...this.state.bot,
                status: 'paused',
                phase: 'EVALUATING_RESCAN',
                message: `Paused after ${session.settled - session.rescan_cursor} settled trades. Running a fresh analysis…`,
            },
            error: null,
        });
        try {
            await this.startScan(session.family, { session: true });
        } finally {
            session.rescanning = false;
        }
    }
 
    /**
     * A rescan must offer a fresh opportunity, never just the contract the
     * segment traded again. A brand-new top signal keeps its place; a repeat
     * yields to another market, then to any candidate whose market/contract/
     * prediction was not used this session. A quoted alternative is preferred,
     * but an unpriced one still wins over repeating: the quote budget only
     * prices a handful of markets, and the broker prices at purchase. When the
     * analysis yields no unused candidate at all (for example a degraded
     * rescan where only the traded market re-hydrated), the rescan reports no
     * signal so the session retries or pauses instead of trading the same
     * prediction again.
     */
    private freshRescanSignal(result: ScanResult, session: SessionContext): ScanCandidate | null {
        const top = result.best;
        if (!top) return null;
        if (!session.used.has(signalKeyOf(top))) return top;
        // MODE 3 rebuilds its evidence on every rescan, so the same validated
        // rule on the same market is a new opportunity, not a stale repeat.
        if ((session.method === 'matches' || session.method === 'over2') && top.logic?.validated) return top;
        const fresh = result.candidates.filter(
            candidate =>
                (session.family === 'ALL' || candidate.contract === session.family) &&
                matchesTargets(candidate, session.targets) &&
                !session.used.has(signalKeyOf(candidate))
        );
        const other_market = fresh.filter(candidate => candidate.symbol !== top.symbol);
        return (
            other_market.find(candidate => candidate.priced) ??
            fresh.find(candidate => candidate.priced) ??
            other_market[0] ??
            fresh[0] ??
            null
        );
    }

    /** Applies a fresh analysis to the running session and restarts when safe. */
    private async applyRescanSignal(result: ScanResult): Promise<void> {
        const session = this.session;
        if (!session) return;
        session.rescans += 1;
        // refreshBot skips its merge while a scan runs, so a trade that
        // settled during the scan would leave the cursor behind and trigger
        // another rescan right after this one. Pull the totals in first.
        this.refreshBot();
        if (this.session !== session) return;
        // An automatic session only continues on a validated edge; a rescan
        // that returns NO TRADE pauses instead of trading a weak signal.
        const gated = session.auto && result.decision.action !== 'TRADE';
        const best = gated ? null : this.freshRescanSignal(result, session);
        // Demo runs may start on an unpriced signal: the broker prices the
        // contract at purchase. Live runs still need a fresh quote first.
        const demo_lenient = best !== null && this.riskContext(best).is_demo;
        if (!best || (!best.priced && !demo_lenient)) {
            session.signal = null;
            session.rescan_cursor = session.settled;
            const auto = session.auto || this.state.risk.execution_mode === 'automatic';
            if (auto && !gated && session.rescan_retries < MAX_RESCAN_RETRIES) {
                // Quoting can fail for a moment without the market being
                // unusable. An automatic session retries before it pauses.
                session.rescan_retries += 1;
                this.set({
                    view: 'results',
                    bot: {
                        ...this.state.bot,
                        status: 'paused',
                        phase: 'EVALUATING_RESCAN',
                        stop_reason: null,
                        signal: null,
                        rescans: session.rescans,
                        runs_since_rescan: 0,
                        message: `The rescan found no fresh signal. Retrying automatically (${session.rescan_retries}/${MAX_RESCAN_RETRIES})…`,
                    },
                });
                this.scheduleRescanRetry(session);
                return;
            }
            this.set({
                view: 'results',
                bot: {
                    ...this.state.bot,
                    status: 'paused',
                    phase: 'SIGNAL_READY',
                    stop_reason: null,
                    signal: null,
                    rescans: session.rescans,
                    runs_since_rescan: session.settled - session.rescan_cursor,
                    message: best
                        ? 'A fresh signal is ready, but the broker did not price it. Review the results and run the bot when a price is available.'
                        : gated
                          ? 'Automatic execution paused: the fresh analysis returned NO TRADE, so no weak signal was started.'
                          : result.best
                            ? 'The rescan found no new signal — the analysis only repeats a contract this session already traded. The session is paused.'
                            : 'The fresh analysis produced no tradable signal. The session is paused.',
                },
            });
            return;
        }
        session.rescan_retries = 0;
        session.signal = botSignalOf(
            best,
            result.ts,
            this.entryGateEnabled(),
            effectiveDuration(this.state.risk, best)
        );
        session.rescan_cursor = session.settled;
        const restart = session.auto || this.resume_requested || this.state.risk.execution_mode === 'automatic';
        this.resume_requested = false;
        if (!restart) {
            this.set({
                view: 'results',
                bot: {
                    ...this.state.bot,
                    status: 'paused',
                    phase: 'SIGNAL_READY',
                    // The monitor must show the market the rescan actually
                    // chose, not the one the previous segment traded.
                    signal: session.signal,
                    rescans: session.rescans,
                    runs_since_rescan: session.settled - session.rescan_cursor,
                    message: 'The signal was updated after the rescan. Run the bot to continue with the fresh signal.',
                },
            });
            return;
        }
        const ok = await this.launch(best, { auto: session.auto });
        if (ok) {
            this.set({
                bot: {
                    ...this.state.bot,
                    phase: 'EXECUTING',
                    rescans: session.rescans,
                    runs_since_rescan: 0,
                    message: 'Signal updated by the rescan. The bot resumed with the fresh signal.',
                },
            });
        }
    }
 
    /**
     * Reads the demo run panel's own transactions, the source of truth. Session
     * totals are merged by contract id, so a repeated message or a reconnect
     * can never count a trade twice.
     */
    refreshBot() {
        const bot = this.state.bot;
        if (!bot.started_at) return;
        if (this.state.scanning) return;
        const session = this.session;
        const segment = readBotTrades(bot.started_at);
        if (session) {
            segment.forEach(trade => {
                if (!session.ignore.has(trade.id)) session.seen.set(trade.id, trade);
            });
        }
        const pool = session ? [...session.seen.values()] : segment;
        const completed = pool.filter(trade => trade.won !== null);
        const wins = completed.filter(trade => trade.won).length;
        const losses = completed.length - wins;
        const net = completed.reduce((sum, trade) => sum + (trade.profit ?? 0), 0);
        const settled = completed.length;
        let consecutive_losses = 0;
        for (let index = pool.length - 1; index >= 0; index--) {
            const trade = pool[index];
            if (trade.won === null) continue;
            if (trade.won) break;
            consecutive_losses++;
        }
        const running = isBotRunning();
        const elapsed = Date.now() - bot.started_at;
 
        let status = bot.status;
        let phase = bot.phase;
        let message = bot.message;
        let stop_reason = bot.stop_reason;
 
        const new_settlements = session !== null && settled > session.settled;
        if (new_settlements) {
            session!.settled = settled;
            // A segment that settles a trade made progress; any future engine
            // stop starts a new restart streak.
            this.auto_stop_streak = 0;
            phase = 'TRADE_SETTLED';
            // Persist the settled totals before any limit check can end or
            // rescan the session, so the monitor never reports 0 completed runs
            // next to a take-profit, stop-loss or rescan message.
            this.set({
                bot: {
                    ...this.state.bot,
                    phase,
                    trades: pool.slice(-10),
                    wins,
                    losses,
                    net,
                    completed: settled,
                    session_started_at: session!.started_at,
                    rescan_after: this.state.risk.auto_rescan ? this.state.risk.rescan_after : 0,
                    runs_since_rescan: settled - session!.rescan_cursor,
                    rescans: session!.rescans,
                },
            });
            this.bot_signature = '';
        }
 
        // A logic session leaves the market only once it has actually traded and
        // the rule has since broken: the coldest digit joins the winning side,
        // becomes the most appearing digit, or the losing digits materially gain.
        // The check is scoped to the current segment (trades since the last
        // rescan): a freshly assigned signal has not traded yet, so evaluating it
        // against the previous segment's settlement would end the session before
        // it ever trades. It deliberately never fires before the segment's first
        // settlement, so a market still waiting for its entry pattern never
        // stops the bot.
        if (
            session &&
            (session.method === 'logic' ||
                session.method === 'parity' ||
                session.method === 'matches' ||
                session.method === 'over2') &&
            session.signal &&
            settled - session.rescan_cursor > 0
        ) {
            const snapshot = this.feed.snapshot(session.signal.symbol);
            if (snapshot?.hydrated && snapshot.digits.length >= 200) {
                const exit = logicExit(snapshot.digits, session.signal.contract, session.signal.target, {
                    matches_gap: session.method === 'matches',
                    differs_pair: session.method === 'matches',
                    over2_mode: session.method === 'over2' ? session.signal.over2_mode : null,
                    entry_digit: session.signal.entry_digit,
                    parity_strategy: session.method === 'parity' ? session.signal.parity_strategy : null,
                });
                if (exit.exit) {
                    // A rescan is already rotating to a fresh market; do not end
                    // the session that is in the middle of moving on.
                    if (session.rescanning) return;
                    const auto = session.auto || this.state.risk.execution_mode === 'automatic';
                    // An automatic session with auto-rescan rotates to another
                    // market on a rule break instead of ending the whole session.
                    // Ending here is what stopped the next generated signal from
                    // ever trading after the first segment settled.
                    if (auto && this.state.risk.auto_rescan && !this.stop_requested) {
                        this.set({
                            bot: {
                                ...this.state.bot,
                                phase: 'CHECKING_LIMITS',
                                message: `Rule broke (${exit.reason}) Re-scanning for a fresh market…`,
                            },
                        });
                        void this.rescanSession();
                        return;
                    }
                    this.endSession(
                        'logic_exit',
                        `RULE EXIT — ${exit.reason} Trading on ${session.signal.symbol} stopped; run a fresh analysis for a new market.`
                    );
                    return;
                }
            }
        }

        // A matches or MODE 4 session rechecks its rule immediately before the
        // segment's next purchase: while nothing is in flight, a setup whose
        // most/second digits or percentages no longer hold must not enter.
        if (
            session &&
            (session.method === 'matches' || session.method === 'over2') &&
            session.signal &&
            settled - session.rescan_cursor === 0 &&
            !session.rescanning &&
            !pool.some(trade => trade.won === null)
        ) {
            const snapshot = this.feed.snapshot(session.signal.symbol);
            if (snapshot?.hydrated && snapshot.digits.length >= 200) {
                const check =
                    session.method === 'over2'
                        ? over2EntryCheck(snapshot.digits, session.signal.over2_mode)
                        : session.signal.contract === 'DIGITDIFF'
                          ? differsEntryCheck(snapshot.digits, session.signal.target)
                          : matchesEntryCheck(snapshot.digits, session.signal.entry_digit, session.signal.target);
                if (!check.ok) {
                    const auto = session.auto || this.state.risk.execution_mode === 'automatic';
                    if (auto && this.state.risk.auto_rescan && !this.stop_requested) {
                        this.set({
                            bot: {
                                ...this.state.bot,
                                phase: 'CHECKING_LIMITS',
                                message: `Pre-entry revalidation failed (${check.reason}) Re-scanning for a fresh market…`,
                            },
                        });
                        void this.rescanSession();
                        return;
                    }
                    this.endSession(
                        'logic_exit',
                        `RULE EXIT — ${check.reason} No trade was placed on ${session.signal.symbol}; run a fresh analysis for a new market.`
                    );
                    return;
                }
            }
        }
 
        // Every new settlement is checked against the session limits before
        // anything else can start another trade.
        if (new_settlements && session) {
            const breach = this.limitBreach(session, settled, net, consecutive_losses, Date.now() - session.started_at);
            if (breach) {
                this.endSession(breach, this.stopMessage(breach, settled, net));
                return;
            }
            // A losing streak is its own rescan trigger: the signal may have
            // expired with the market, so a fresh analysis can be requested
            // before the run counter reaches its own threshold. The base keeps
            // the streak charged to the last loss-triggered rescan, so a long
            // streak re-analyses every N losses instead of on every settlement.
            if (consecutive_losses === 0) session.loss_rescan_base = 0;
            const losses_trigger =
                this.state.risk.rescan_after_losses > 0 &&
                consecutive_losses - session.loss_rescan_base >= this.state.risk.rescan_after_losses;
            if (
                !this.stop_requested &&
                this.state.risk.auto_rescan &&
                (settled - session.rescan_cursor >= this.state.risk.rescan_after || losses_trigger)
            ) {
                if (losses_trigger) session.loss_rescan_base = consecutive_losses;
                this.set({
                    bot: {
                        ...this.state.bot,
                        phase: 'CHECKING_LIMITS',
                        message: losses_trigger
                            ? `Re-scanning after ${consecutive_losses} consecutive losses…`
                            : 'Checking session limits before the rescan…',
                    },
                });
                void this.rescanSession();
                return;
            }
            message = `Trade settled. ${settled} completed this session, net ${net >= 0 ? '+' : ''}${net.toFixed(2)}.`;
        }
 
        const ws = this.connectionInfo().ws_status;
        if (running && ws !== 'open') {
            // A reconnect can dip the socket for a poll or two; only a
            // sustained loss means the bot can no longer trade safely.
            if (!this.socket_lost_since) this.socket_lost_since = Date.now();
            if (Date.now() - this.socket_lost_since >= DISCONNECT_GRACE_MS) {
                this.pauseSession(
                    'connection',
                    'The market connection dropped, so trading was paused. Verify the account and market before resuming.'
                );
                return;
            }
        } else {
            this.socket_lost_since = 0;
        }
 
        if (running && status === 'paused' && !this.stop_requested) {
            status = 'running';
            phase = 'EXECUTING';
            message = 'The bot is running.';
        } else if (!running && status === 'running' && elapsed > 5000 && !this.stop_requested) {
            const auto = session !== null && (session.auto || this.state.risk.execution_mode === 'automatic');
            if (auto && session) {
                // The engine stopping is a segment boundary, not a session
                // stop: an automatic session only ends on the session limits
                // or when the user stops it. Re-check the limits from the
                // latest totals before restarting.
                const breach = this.limitBreach(
                    session,
                    settled,
                    net,
                    consecutive_losses,
                    Date.now() - session.started_at
                );
                if (breach) {
                    this.endSession(breach, this.stopMessage(breach, settled, net));
                    return;
                }
                this.auto_stop_streak = settled === this.auto_stop_settled ? this.auto_stop_streak + 1 : 1;
                this.auto_stop_settled = settled;
                if (this.auto_stop_streak > AUTO_RESTART_LIMIT) {
                    this.pauseSession(
                        'engine',
                        'The bot kept stopping without completing a trade, so automatic restarts are paused. Check the account and the engine, then resume.'
                    );
                    return;
                }
                void this.continueSession(
                    'The bot stopped between segments. Restarting automatically…',
                    settled,
                    net
                );
                return;
            }
            // A manual session stays resumable so the user can re-validate the
            // signal instead of losing the totals.
            status = 'paused';
            phase = 'CHECKING_LIMITS';
            stop_reason = 'engine';
            message = 'The bot is no longer running. Review the limits and resume with a valid signal.';
            if (session) session.paused = true;
        }
 
        const signature = [
            status,
            phase,
            settled,
            wins,
            losses,
            net.toFixed(2),
            consecutive_losses,
            message,
            session?.rescans ?? 0,
            session ? settled - session.rescan_cursor : 0,
        ].join('|');
        if (signature === this.bot_signature) return;
        this.bot_signature = signature;
        this.set({
            bot: {
                ...this.state.bot,
                status,
                phase,
                message,
                stop_reason,
                trades: pool.slice(-10),
                wins,
                losses,
                net,
                completed: settled,
                session_started_at: session?.started_at ?? bot.session_started_at,
                rescan_after: this.state.risk.auto_rescan ? this.state.risk.rescan_after : 0,
                runs_since_rescan: session ? settled - session.rescan_cursor : 0,
                rescans: session?.rescans ?? bot.rescans,
            },
        });
    }
 
    // ── navigation ──────────────────────────────────────────────────────
 
    backToDashboard() {
        this.live_epoch.clear();
        this.quote_failure = null;
        this.session = null;
        this.clearRescanRetry();
        this.stopMonitor();
        this.resume_requested = false;
        this.stop_requested = false;
        this.socket_lost_since = 0;
        this.set({
            view: 'dashboard',
            result: null,
            progress: null,
            error: null,
            risk_check: null,
            replay_running: false,
            live_updated_at: null,
            bot: idleBot(),
            diagnostics: {
                ...idleDiagnostics(),
                ...this.connectionInfo(),
                contract: engineScopeFor(this.state.analysis_method, this.state.family, this.state.targets, this.state.logic).family,
            },
        });
        this.bot_signature = '';
    }
 
    backToResults() {
        if (this.state.result) {
            this.set({ view: 'results', error: null });
            return;
        }
        this.backToDashboard();
    }
 
    /** Leaving the running view stops only the bot this flow started. */
    leaveBot() {
        if (
            this.state.bot.status === 'running' ||
            this.state.bot.status === 'starting' ||
            this.state.bot.status === 'paused'
        ) {
            this.stop_requested = true;
            stopExecution();
        }
        this.backToDashboard();
    }
}
 
export const scanAnalyser = new ScanAnalyserController();