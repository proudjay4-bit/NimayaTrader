export const DIGIT_CONTRACTS = [
    'DIGITMATCH',
    'DIGITDIFF',
    'DIGITEVEN',
    'DIGITODD',
    'DIGITOVER',
    'DIGITUNDER',
] as const;
 
export type DigitContract = (typeof DIGIT_CONTRACTS)[number];
 
export const CONTRACT_LABELS: Record<DigitContract, string> = {
    DIGITMATCH: 'Matches',
    DIGITDIFF: 'Differs',
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
    DIGITOVER: 'Over',
    DIGITUNDER: 'Under',
};
 
export const WINDOW_CHOICES = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
 
/** Every analysis layer is rebuilt from this trailing window and then updated tick by tick. */
export const BASELINE_WINDOW = 1000;
 
export type DecisionThreshold = 'conservative' | 'experimental';
 
export type AnalyserConfig = {
    symbol: string;
    contract: DigitContract;
    /** Trailing sample used to estimate probabilities. */
    primary_window: number;
    /** Extra windows compared for stability. */
    windows: number[];
    duration_ticks: number;
    stake: number;
    /** Copies of the analysed contract the architect-built bot buys per cycle. */
    bulk_trades: number;
    barrier: number | 'auto';
    countdown_ticks: number;
    auto_lock: boolean;
    demo_execution: boolean;
    /** Explicit opt-in for placing locked entries on a real account. */
    live_execution: boolean;
    /** Build a Blockly bot in the AI Architect whenever a target locks. */
    architect_sync: boolean;
    /** Start the built bot on the demo account after it is built. */
    architect_autorun: boolean;
    threshold: DecisionThreshold;
    min_edge: number;
    min_observed: number;
    max_trades: number;
    max_loss: number;
    stop_after_losses: number;
};
 
export const DEFAULT_CONFIG: AnalyserConfig = {
    symbol: '',
    contract: 'DIGITMATCH',
    primary_window: BASELINE_WINDOW,
    windows: [100, 250, 500, 1000],
    duration_ticks: 5,
    stake: 10,
    bulk_trades: 1,
    barrier: 'auto',
    countdown_ticks: 2,
    auto_lock: true,
    demo_execution: false,
    live_execution: false,
    architect_sync: true,
    architect_autorun: true,
    threshold: 'conservative',
    min_edge: 0.01,
    min_observed: 200,
    max_trades: 10,
    max_loss: 20,
    stop_after_losses: 2,
};
 
export type MarketInfo = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
    market_name: string;
    pip_size: number;
    is_open: boolean;
};
 
export type ContractRange = {
    contract: DigitContract;
    min: number;
    max: number;
    unit: string;
};
 
export type TickRecord = {
    seq: number;
    symbol: string;
    quote: number;
    formatted: string;
    pip_size: number;
    digit: number;
    epoch: number;
    source: 'history' | 'live';
};
 
export type Integrity = {
    accepted: number;
    duplicates: number;
    out_of_order: number;
    invalid: number;
};
 
export type DigitRow = {
    digit: number;
    count: number;
    percent: number;
    /** Dirichlet-smoothed probability over the primary window. */
    probability: number;
    window_percent: Record<string, number>;
    gap: number | null;
    runs: number;
    max_streak: number;
    next_probabilities: number[];
    lift: number;
    agreement: number;
    ci_low: number;
    ci_high: number;
};
 
export type TransitionReport = {
    counts: number[][];
    probabilities: number[][];
    row_totals: number[];
};
 
export type SequenceRow = {
    sequence: string;
    samples: number;
    next: number[];
};
 
export type StreakReport = {
    last_digit: number | null;
    digit_run: number;
    parity: 'even' | 'odd' | null;
    parity_run: number;
    high_run: number;
    low_run: number;
    max_digit_run: number;
};
 
export type Candidate = {
    contract: DigitContract;
    /** Barrier / predicted digit; null for Even and Odd. */
    target: number | null;
    label: string;
    winning_digits: number[];
    probability: number;
    /** Conservative lower bound on the winning probability. */
    probability_low: number;
    probability_high: number;
    sample_size: number;
    agreement: number;
    payout: number | null;
    ask_price: number | null;
    break_even: number | null;
    expected_value: number | null;
    evidence: string[];
    priced: boolean;
};
 
export type ContractReport = {
    contract: DigitContract;
    candidates: Candidate[];
    best: Candidate | null;
    model_version: string;
    note: string;
};
 
export type VolatilityRegime = 'calm' | 'normal' | 'elevated';
 
export type WindowShares = { window: number; shares: number[] };
 
export type VolatilityReport = {
    short_vol: number;
    long_vol: number;
    ratio: number;
    regime: VolatilityRegime;
    return_std: number;
    avg_abs_return: number;
    /** Normalised Shannon entropy of the digit distribution (0..1). */
    entropy: number;
    distribution_variance: number;
    fano: number;
    /** Agreement of digit shares across the rolling windows (0..1). */
    stability: number;
    window_shares: WindowShares[];
    regime_samples: { calm: number; elevated: number };
    notes: string[];
};
 
export type CorrelationCell = {
    digit: number;
    share: number;
    up_share: number;
    down_share: number;
    up_lift: number;
    down_lift: number;
};
 
export type CorrelationReport = {
    cells: CorrelationCell[];
    /** Pearson correlation between the digit value and the tick return. */
    overall: number;
    /** Pearson correlation between the digit and the following return. */
    next: number;
    up_samples: number;
    down_samples: number;
    strongest: CorrelationCell | null;
    stable: boolean;
    notes: string[];
};
 
export type MappingTrigger = {
    predecessor: number;
    probability: number;
    count: number;
    lift: number;
};
 
export type MappingReport = {
    self_trigger: number[];
    row_samples: number[];
    strongest_follow: { from: number; to: number; probability: number; count: number }[];
    incoming: MappingTrigger[][];
    avoid_triggers: { digit: number; max_incoming: number; predecessor: number; self: number }[];
    /** How strongly each digit triggers any successor when it is the previous digit. */
    outgoing: { digit: number; max_outgoing: number; successor: number; self: number }[];
    notes: string[];
};
 
export type DominanceBucket = {
    index: number;
    start: number;
    end: number;
    shares: number[];
    dominant: number[];
    absent: number[];
};
 
export type DominanceDigitReport = {
    digit: number;
    share: number;
    lift: number;
    current_share: number;
    dominant_now: boolean;
    dominance_ratio: number;
    absence_ratio: number;
    dominance_streak: number;
    gap: number | null;
    max_gap: number;
    /** Mean change in share in the bucket after a dominant/absent bucket. */
    reversion: number;
};
 
export type DominanceReport = {
    most: DominanceDigitReport | null;
    least: DominanceDigitReport | null;
    buckets: DominanceBucket[];
    notes: string[];
};
 
export type VarianceReport = {
    count_variance: number;
    multinomial_variance: number;
    fano: number;
    chi_square: number;
    p_value: number;
    window_variance: number;
    gap_variance: number;
    stable: boolean;
    notes: string[];
};
 
export type LayerScore = { key: string; label: string; score: number; detail: string };
 
export type MatchCandidate = {
    digit: number;
    base_probability: number;
    transition_probability: number;
    regime_probability: number;
    direction_probability: number;
    blended_probability: number;
    probability_low: number;
    probability_high: number;
    count: number;
    gap: number | null;
    current_share: number;
    dominance_now: boolean;
    transition_lift: number;
    regime_lift: number;
    correlation_edge: number;
    quality: number;
    label: 'weak' | 'moderate' | 'strong';
    evidence: string[];
};
 
export type MatchReport = {
    baseline: number;
    leader: MatchCandidate | null;
    candidates: MatchCandidate[];
    quality: number;
    label: 'weak' | 'moderate' | 'strong';
    layers: LayerScore[];
    signal_ready: boolean;
    reasons: string[];
};
 
export type DiffCandidate = {
    digit: number;
    appear_probability: number;
    appear_low: number;
    appear_high: number;
    win_probability: number;
    win_low: number;
    win_high: number;
    self_trigger: number;
    strongest_predecessor: number;
    strongest_trigger: number;
    trigger_score: number;
    gap: number | null;
    evidence: string[];
};
 
export type DiffReport = {
    leader: DiffCandidate | null;
    candidates: DiffCandidate[];
    signal_ready: boolean;
    reasons: string[];
};
 
export type MultilayerReport = {
    window: number;
    requested_window: number;
    agreement: number;
    start_ts: number | null;
    end_ts: number | null;
    volatility: VolatilityReport;
    correlation: CorrelationReport;
    mapping: MappingReport;
    dominance: DominanceReport;
    variance: VarianceReport;
    match: MatchReport;
    diff: DiffReport;
};
 
export type ProposalState = {
    id: string;
    ask_price: number;
    payout: number;
    longcode: string;
    target: number | null;
    contract: DigitContract;
    ts: number;
} | null;
 
export type Decision =
    | { kind: 'no_signal'; reasons: string[]; candidate: Candidate | null }
    | { kind: 'signal'; reasons: string[]; candidate: Candidate };
 
export type AnalysisSnapshot = {
    version: number;
    ts: number;
    symbol: string;
    market_name: string;
    pip_size: number;
    sample_size: number;
    primary_window: number;
    /** Fixed trailing baseline used by every layer. */
    baseline_window: number;
    baseline_complete: boolean;
    layers: MultilayerReport;
    digits: DigitRow[];
    even_probability: number;
    odd_probability: number;
    transition: TransitionReport;
    sequences: SequenceRow[];
    streaks: StreakReport;
    uniformity: { chi_square: number; p_value: number };
    agreement: number;
    contract: DigitContract;
    /** Every contract model evaluated on the same evidence. */
    reports: Record<DigitContract, ContractReport>;
    report: ContractReport;
    decision: Decision;
    integrity: Integrity;
};
 
export const LOCK_STATES = [
    'IDLE',
    'ANALYSING',
    'CANDIDATE_FOUND',
    'VALIDATING',
    'TARGET_ACQUIRED',
    'TARGET_LOCKED',
    'COUNTDOWN',
    'READY_TO_EXECUTE',
    'EXECUTING',
    'CONTRACT_ACTIVE',
    'COMPLETED',
    'REJECTED',
    'LOCK_CANCELLED',
] as const;
 
export type LockState = (typeof LOCK_STATES)[number];
 
export type LockRecord = {
    id: string;
    state: LockState;
    symbol: string;
    contract: DigitContract;
    target: number | null;
    label: string;
    probability: number;
    probability_low: number;
    break_even: number | null;
    expected_value: number | null;
    stake: number;
    duration_ticks: number;
    countdown_ticks: number;
    entry_ticks_remaining: number;
    proposal: { id: string; ask_price: number; payout: number } | null;
    created_at: number;
    locked_at: number | null;
    model_version: string;
    snapshot_summary: {
        sample_size: number;
        agreement: number;
        digits: number[];
    };
    reason: string;
    cancelled_reason?: string;
};
 
export type Outcome = 'won' | 'lost' | 'paper_won' | 'paper_lost';
 
export type PerformanceRecord = {
    id: string;
    ts: number;
    symbol: string;
    market_name: string;
    contract: DigitContract;
    target: number | null;
    winning_digits: number[];
    predicted_probability: number;
    probability_low: number;
    break_even: number | null;
    expected_value: number | null;
    stake: number;
    payout: number | null;
    profit: number | null;
    expiry_digit: number;
    outcome: Outcome;
    mode: 'live' | 'demo' | 'paper';
    contract_id: number | null;
    proposal_id: string | null;
    model_version: string;
    sample_size: number;
    lock_id: string;
};
 
export type ActivityKind = 'info' | 'analysis' | 'signal' | 'lock' | 'demo' | 'error';
 
export type ActivityEntry = {
    id: string;
    ts: number;
    kind: ActivityKind;
    message: string;
};
 
export type DemoAccount = {
    loginid: string;
    currency: string;
    is_virtual: boolean;
};
 
export type SessionStats = {
    proposals: number;
    locks: number;
    cancelled: number;
    paper_tests: number;
    demo_trades: number;
    wins: number;
    losses: number;
    net: number;
    consecutive_losses: number;
};
 
export type AnalyserStatus = 'idle' | 'connecting' | 'running' | 'paused' | 'stopped' | 'error';
 
export type ArchitectSyncStatus = 'idle' | 'building' | 'ready' | 'running' | 'error' | 'skipped';
 
export type ArchitectSyncState = {
    status: ArchitectSyncStatus;
    message: string;
    conversation_id: string | null;
    last_at: number | null;
    /** The bot spec the architect last built from a signal. */
    spec: {
        symbol: string;
        contract: DigitContract;
        target: number | null;
        label: string;
        stake: number;
        duration_ticks: number;
        bulk_trades: number;
    } | null;
};
 
export type BacktestTrade = {
    index: number;
    expiry_index: number;
    contract: DigitContract;
    target: number | null;
    label: string;
    probability: number;
    probability_low: number;
    break_even: number;
    expiry_digit: number;
    won: boolean;
    profit: number;
};
 
export type BacktestReport = {
    symbol: string;
    contract: DigitContract;
    threshold: DecisionThreshold;
    payout_ratio: number;
    duration_ticks: number;
    stride: number;
    evaluations: number;
    signals: number;
    skipped: number;
    trades: BacktestTrade[];
    wins: number;
    losses: number;
    win_rate: number;
    expected_win_rate: number;
    profit: number;
    roi: number;
    max_drawdown: number;
    longest_loss_streak: number;
    model_version: string;
    note: string;
    ts: number;
};
 
export type AnalyserState = {
    status: AnalyserStatus;
    message: string;
    attached: boolean;
    config: AnalyserConfig;
    markets: MarketInfo[];
    contracts: ContractRange[];
    snapshot: AnalysisSnapshot | null;
    proposal: ProposalState;
    lock: LockRecord | null;
    performance: PerformanceRecord[];
    activity: ActivityEntry[];
    backtest: BacktestReport | null;
    demo: DemoAccount | null;
    architect: ArchitectSyncState;
    session: SessionStats;
    ticks_collected: number;
    buffered_ticks: number;
    last_tick_ts: number | null;
    busy: boolean;
};
 