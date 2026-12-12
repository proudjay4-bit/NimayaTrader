export type Intent =
    | 'build'
    | 'modify'
    | 'import_xml'
    | 'export_xml'
    | 'test'
    | 'stop'
    | 'explain'
    | 'list_blocks'
    | 'explain_block'
    | 'define_block'
    | 'list_contracts'
    | 'explain_contract'
    | 'question';

export interface MarketRef {
    symbol: string;
    display?: string;
    market?: string;
    submarket?: string;
}

export interface ContractRef {
    category: string;
    tradeType: string;
    contractType: string;
    purchaseList: string;
    prediction?: number;
    /**
     * Barrier as an absolute price ("1234.56") or a signed offset ("+0.5" /
     * "-0.5"). Higher/Lower, Touch, Ends, Stays and Spread contracts need it.
     */
    barrier?: string;
    /** Second barrier for two-barrier contracts (Ends/Stays between-outside). */
    secondBarrier?: string;
    /** Multiplier value for MULTUP/MULTDOWN. */
    multiplier?: number;
    /** Contract-level take profit in account currency (Multiplier/Accumulator). */
    takeProfit?: number;
    /** Contract-level stop loss in account currency (Multiplier only). */
    stopLoss?: number;
    /** Accumulator growth rate in percent. */
    growthRate?: number;
}

export interface HedgeRef {
    /** The twin leg bought alongside the main contract in the same cycle. */
    counterpart: ContractRef;
}

export interface DurationRef {
    value: number;
    unit: 't' | 's' | 'm' | 'h' | 'd';
}

export interface MartingaleRef {
    factor: number;
    /** Consecutive losses before the multiplier starts; absent or 1 (default) starts on the first loss. */
    after_losses?: number;
}

export interface IndicatorRef {
    name: string;
    period: number;
    input: 'ticks';
}

export interface AnalysisRef {
    kind: 'digit_frequency';
    ticks: number;
}

export interface RiskRef {
    stopLoss?: number;
    takeProfit?: number;
    maxRuns?: number;
}

export interface CapabilityRef {
    slug: string;
    params: Record<string, any>;
}

export type ModificationTarget =
    | 'stake'
    | 'duration'
    | 'prediction'
    | 'symbol'
    | 'contract'
    | 'martingale'
    | 'risk'
    | 'add_indicator'
    | 'add_analysis'
    | 'add_capability';

export interface Modification {
    target: ModificationTarget;
    value?: number;
    duration?: DurationRef;
    market?: MarketRef;
    contract?: ContractRef;
    risk?: RiskRef;
    indicator?: IndicatorRef;
    analysis?: AnalysisRef;
    capability?: CapabilityRef;
}

export interface StrategyIR {
    intent: Intent;
    raw: string;
    market?: MarketRef;
    contract?: ContractRef;
    hedge?: HedgeRef;
    stake?: number;
    duration?: DurationRef;
    martingale?: MartingaleRef;
    /** Live session state seeded into the bot when the analyser rebuilds it. */
    carry?: { stake: number; losses: number };
    indicators: IndicatorRef[];
    analysis: AnalysisRef[];
    capabilities: CapabilityRef[];
    risk: RiskRef;
    modifications: Modification[];
    missing: string[];
    unsupported: string[];
}

export interface ValidationIssue {
    severity: 'error' | 'warning';
    message: string;
    blockType?: string;
}

export interface ValidationReport {
    ok: boolean;
    issues: ValidationIssue[];
    checkedAt: number;
}

export interface ActivityEntry {
    id: string;
    kind: string;
    message: string;
    ts: number;
}

export interface ChatMessage {
    id: string;
    ts: number;
    role: 'user' | 'agent';
    text: string;
    xml?: string;
    activity?: ActivityEntry[];
}

export interface Conversation {
    id: string;
    title: string;
    created: number;
    updated: number;
    messages: ChatMessage[];
    xml: string | null;
    strategy: StrategyIR | null;
    customBlocks: string[];
    validation: ValidationReport | null;
}
