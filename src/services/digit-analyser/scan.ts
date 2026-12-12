import { winningDigits } from './contracts';
import { buildEnsemble, probabilityInterval, type EnsembleReport, type RegimeLabel } from './ensemble';
import { analyseReversion, type ReversionReport } from './mean-reversion';
import { bhAdjust, DEFAULT_Q, proportionTest } from './stat-engine';
import { tail, wilsonInterval } from './stats';
import { CONTRACT_LABELS, type DigitContract } from './types';
 
export type ScanSample = {
    symbol: string;
    name: string;
    pip_size: number;
    digits: number[];
};
 
export type ScanQuote = { ask_price: number; payout: number } | null;
 
/** The six analysis families the scanner evaluates on every market. */
export const SCAN_FAMILIES = [
    'DIGITMATCH',
    'DIGITDIFF',
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITEVEN',
    'DIGITODD',
] as const;
export type ScanFamily = (typeof SCAN_FAMILIES)[number];
export type FamilyScope = 'ALL' | ScanFamily;

/** Families that win or lose on a digit group rather than a barrier digit. */
export const isGroupFamily = (contract: DigitContract): boolean =>
    contract === 'DIGITEVEN' || contract === 'DIGITODD';
 
/**
 * A family is in scope when present. Over and Under carry the one barrier the
 * user chose; Matches and Differs always carry `all` because their evidence is
 * judged on every digit, not on one pre-selected digit. Even and Odd have no
 * target digit, so they also carry `all`; the digit group defines the contract.
 * Empty means every family and every barrier, which is the unconstrained scan.
 */
export type ScanTarget = number | 'all';
export type ScanTargets = Partial<Record<ScanFamily, ScanTarget>>;
 
/** Families whose candidates are always evaluated for every digit. */
export const scansEveryDigit = (contract: ScanFamily): boolean =>
    contract === 'DIGITMATCH' || contract === 'DIGITDIFF';
 
export const hasTargets = (targets: ScanTargets | null | undefined): boolean =>
    Boolean(targets && Object.keys(targets).length > 0);
 
export const matchesTargets = (candidate: Pick<ScanCandidate, 'contract' | 'target'>, targets?: ScanTargets): boolean => {
    if (!hasTargets(targets)) return true;
    const pinned = targets![candidate.contract];
    if (pinned === undefined) return false;
    return pinned === 'all' || pinned === candidate.target;
};
 
/**
 * `validated` clears every evidence gate and survives multiple-comparison
 * correction; `estimated` is the best priced opportunity the scan found.
 */
export type QualityTier = 'validated' | 'estimated' | 'unpriced';
 
/** How the model picked the digit the bot waits for before buying. */
export type EntryBasis = 'winning_frequency' | 'diff_transition' | 'logic_rule';
 
/** Why the analysis suggested a contract duration. */
export type DurationBasis = 'diff_transition' | 'model_stability';
 
export type EntryPlan = {
    digit: number;
    basis: EntryBasis;
    /** Appearances of the entry digit with the full horizon observed. */
    support: number | null;
    /** Share of those appearances where the differs target settled within the horizon. */
    rate: number | null;
    /** 95% upper bound of `rate`; a smaller bound means a safer entry. */
    safety: number | null;
    /** Ticks inspected after the entry digit, matching the contract duration. */
    horizon: number | null;
    /** True only when the transition evidence clears support and correction gates. */
    verified: boolean;
};
 
export type ScanCandidate = {
    symbol: string;
    market_name: string;
    contract: DigitContract;
    /** Barrier / predicted digit; null for Even and Odd, which have no digit target. */
    target: number | null;
    label: string;
    probability: number;
    probability_low: number;
    probability_high: number;
    /** Uniform probability of the same winning set; the fairness reference. */
    baseline: number;
    /** Estimated probability minus the uniform baseline for the same group. */
    edge_prior: number;
    sample_size: number;
    regime: RegimeLabel;
    reliability: number;
    brier: number;
    favourite_digit: number;
    /**
     * Digit the bot waits for before buying. It always satisfies the contract;
     * for Differs it is the safest verified transition when one exists.
     */
    entry_digit: number;
    /** Evidence behind the entry digit. */
    entry_basis?: EntryBasis;
    entry_support?: number | null;
    entry_rate?: number | null;
    entry_safety?: number | null;
    entry_horizon?: number | null;
    entry_verified?: boolean;
    /** Contract duration the analysis recommends for this candidate, 1–10 ticks. */
    suggested_duration: number;
    /** Runs the analysis recommends for one segment, when the rule fixes them. */
    suggested_runs?: number;
    /** Evidence behind the suggested duration. */
    duration_basis: DurationBasis;
    last_digit: number | null;
    stability: number;
    /** z-score of the observed win rate against the uniform baseline. */
    z: number;
    p_value: number;
    q_value: number;
    significant: boolean;
    /** z-score and p-value of the observed win rate against break-even (one-sided). */
    edge_z: number | null;
    edge_p: number | null;
    /** Break-even p-value after false-discovery correction across the scan. */
    edge_q: number | null;
    tier: QualityTier;
    /** Why the candidate is not validated; empty for a validated signal. */
    quality_reasons: string[];
    payout: number | null;
    ask_price: number | null;
    break_even: number | null;
    expected_value: number | null;
    priced: boolean;
    score: number;
    /** Rule-engine evidence when the scan ran in AI logic mode. */
    logic?: import('./logic').LogicCandidateEvidence;
};
 
export type FamilySummary = { contract: ScanFamily; best: ScanCandidate | null };
 
export type MarketEvaluation = {
    candidates: ScanCandidate[];
    by_family: Record<ScanFamily, ScanCandidate[]>;
    ensemble: EnsembleReport;
    reversion: ReversionReport;
};
 
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
 
const emptyFamilies = (): Record<ScanFamily, ScanCandidate[]> => ({
    DIGITMATCH: [],
    DIGITDIFF: [],
    DIGITOVER: [],
    DIGITUNDER: [],
    DIGITEVEN: [],
    DIGITODD: [],
});
 
/** Barriers that can actually settle as a win; strict comparison excludes 9/0. */
export const barrierTargets = (contract: DigitContract): number[] => {
    if (contract === 'DIGITOVER') return DIGITS.filter(digit => digit <= 8);
    if (contract === 'DIGITUNDER') return DIGITS.filter(digit => digit >= 1);
    return DIGITS;
};
 
export const contractProbability = (
    distribution: number[],
    contract: DigitContract,
    target: number
): { probability: number; digits: number[] } => {
    const digits = winningDigits(contract, target);
    const probability = digits.reduce((sum, digit) => sum + (distribution[digit] ?? 0), 0);
    return { probability, digits };
};
 
/** The highest-probability digit among the barrier's winning digits. */
const bestWinningDigit = (digits: number[], distribution: number[], fallback: number): number =>
    digits.length
        ? digits.reduce(
              (best, digit) => ((distribution[digit] ?? 0) > (distribution[best] ?? 0) ? digit : best),
              digits[0]
          )
        : fallback;
 
/** Non-overlapping appearances an entry digit needs before it can be verified. */
export const MIN_ENTRY_SUPPORT = 15;
/** Horizon used when the caller does not pass the contract duration. */
export const DEFAULT_ENTRY_HORIZON = 5;
/** Stricter false-discovery rate for claiming an entry digit is safe. */
const ENTRY_Q = 0.05;
 
const entryHorizon = (value: number | undefined): number => {
    const rounded = Math.round(Number(value));
    if (!Number.isFinite(rounded)) return DEFAULT_ENTRY_HORIZON;
    return Math.max(1, Math.min(10, rounded));
};
 
/**
 * How long the model trusts its own estimate. A stable, agreeing ensemble is
 * allowed a longer horizon; a divergent one is kept short because the edge is a
 * next-tick estimate that decays with every extra tick.
 */
export const suggestedDurationFromStability = (stability: number): number =>
    stability >= 0.7 ? 5 : stability >= 0.5 ? 3 : 1;
 
/**
 * Differs entry gate. A digit is a safe entry only if, when it appeared, the
 * excluded digit stayed away for the whole contract horizon. Candidates need
 * real support, a 95% upper bound below the chance level and significance after
 * correcting for testing nine digits, so a lucky cold digit is not sold as
 * proof. When none clears those gates the most frequent winning digit is used
 * and the plan is explicitly marked unverified.
 */
export const diffEntryPlan = (
    target: number,
    history: number[],
    distribution: number[],
    horizon: number = DEFAULT_ENTRY_HORIZON
): EntryPlan => {
    const ticks = entryHorizon(horizon);
    const chance = 1 - Math.pow(0.9, ticks);
    const stats = DIGITS.filter(digit => digit !== target).map(digit => {
        let support = 0;
        let hits = 0;
        let cursor = 0;
        for (let index = 0; index + ticks < history.length; index++) {
            if (history[index] !== digit || index < cursor) continue;
            // Count non-overlapping windows so the test sees independent cases.
            cursor = index + ticks;
            support++;
            for (let step = 1; step <= ticks; step++) {
                if (history[index + step] === target) {
                    hits++;
                    break;
                }
            }
        }
        return {
            digit,
            support,
            hits,
            rate: support ? hits / support : null,
            safety: support ? wilsonInterval(hits, support).high : null,
            p_value: support ? proportionTest(hits, support, chance, 'less').p_value : 1,
        };
    });
    const adjustment = bhAdjust(stats.map(stat => stat.p_value), ENTRY_Q);
    const verified = stats
        .filter(
            (stat, index) =>
                stat.support >= MIN_ENTRY_SUPPORT &&
                stat.safety !== null &&
                stat.safety < chance &&
                adjustment.significant[index]
        )
        .sort(
            (a, b) =>
                (a.safety as number) - (b.safety as number) ||
                b.support - a.support ||
                (distribution[b.digit] ?? 0) - (distribution[a.digit] ?? 0) ||
                a.digit - b.digit
        );
    const chosen = verified[0] ?? null;
    const winning = DIGITS.filter(digit => digit !== target);
    const fallback = bestWinningDigit(winning, distribution, winning[0]);
    const picked = chosen ?? stats.find(stat => stat.digit === fallback) ?? stats[0];
    return {
        digit: chosen?.digit ?? fallback,
        basis: chosen ? 'diff_transition' : 'winning_frequency',
        support: picked?.support ?? null,
        rate: picked?.rate ?? null,
        safety: picked?.safety ?? null,
        horizon: ticks,
        verified: Boolean(chosen),
    };
};
 
const frequencyEntryPlan = (digits: number[], distribution: number[], fallback: number): EntryPlan => ({
    digit: bestWinningDigit(digits, distribution, fallback),
    basis: 'winning_frequency',
    support: null,
    rate: null,
    safety: null,
    horizon: null,
    verified: false,
});
 
const buildFamilyCandidates = (
    sample: ScanSample,
    contract: ScanFamily,
    distribution: number[],
    ensemble: EnsembleReport,
    tested: number[],
    targets?: number[],
    horizon?: number,
    auto_duration?: boolean
): ScanCandidate[] => {
    // Even and Odd have no barrier digit: one candidate per market covers the
    // whole group. Matches, Differs, Over and Under keep their barrier logic.
    const barriers: (number | null)[] = isGroupFamily(contract)
        ? [null]
        : targets?.length
          ? targets
          : barrierTargets(contract);
    const stability = Math.max(
        0,
        Math.min(1, 0.6 * ensemble.agreement + 0.4 * (1 - ensemble.regime.divergence / 0.25))
    );
    const suggested = suggestedDurationFromStability(stability);
    // In auto mode the differs transition is tested at the suggested horizon,
    // so the entry proof and the contract duration describe the same window.
    const entry_horizon = auto_duration ? suggested : horizon;
    const candidates = barriers.map((target): ScanCandidate => {
        const digits = winningDigits(contract, target);
        const probability = digits.reduce((sum, digit) => sum + (distribution[digit] ?? 0), 0);
        const baseline = digits.length / 10;
        const interval = probabilityInterval(probability, ensemble.sample_size);
        const wins = tested.reduce((sum, digit) => sum + (digits.includes(digit) ? 1 : 0), 0);
        const test = proportionTest(wins, tested.length || 1, baseline, 'two-sided');
        const entry =
            contract === 'DIGITDIFF' && target !== null
                ? diffEntryPlan(target, sample.digits, distribution, entry_horizon)
                : frequencyEntryPlan(digits, distribution, ensemble.favourite_digit);
        return {
            symbol: sample.symbol,
            market_name: sample.name || sample.symbol,
            contract,
            target,
            label: target === null ? CONTRACT_LABELS[contract] : `${CONTRACT_LABELS[contract]} ${target}`,
            probability,
            probability_low: interval.low,
            probability_high: interval.high,
            baseline,
            edge_prior: probability - baseline,
            sample_size: ensemble.sample_size,
            regime: ensemble.regime.label,
            reliability: ensemble.reliability,
            brier: ensemble.brier,
            favourite_digit: ensemble.favourite_digit,
            entry_digit: entry.digit,
            entry_basis: entry.basis,
            entry_support: entry.support,
            entry_rate: entry.rate,
            entry_safety: entry.safety,
            entry_horizon: entry.horizon,
            entry_verified: entry.verified,
            suggested_duration: suggested,
            duration_basis:
                contract === 'DIGITDIFF' && auto_duration && entry.verified ? 'diff_transition' : 'model_stability',
            last_digit: ensemble.last_digit,
            stability,
            z: test.z,
            p_value: test.p_value,
            q_value: test.p_value,
            significant: false,
            edge_z: null,
            edge_p: null,
            edge_q: null,
            tier: 'unpriced',
            quality_reasons: [],
            payout: null,
            ask_price: null,
            break_even: null,
            expected_value: null,
            priced: false,
            score: Number.NEGATIVE_INFINITY,
        };
    });
 
    // Correct within the family: ten barriers are separate hypotheses, so an
    // unadjusted p-value would flag one by chance about half the time.
    const adjustment = bhAdjust(candidates.map(candidate => candidate.p_value));
    candidates.forEach((candidate, index) => {
        candidate.q_value = adjustment.p_adjusted[index];
        candidate.significant = adjustment.significant[index];
    });
 
    // Every family is ranked by how far its estimate sits from the fair price
    // of the same winning set, never by the raw share of a wide group.
    candidates.sort((a, b) => {
        if (b.edge_prior !== a.edge_prior) return b.edge_prior - a.edge_prior;
        return b.probability - a.probability;
    });
    return candidates;
};
 
/**
 * Evaluates Matches, Differs, Over and Under on the same tick history. One
 * ensemble feeds all families so the comparison is like for like. When targets
 * are pinned, only those contract types are evaluated; Over and Under keep the
 * chosen barrier, while Matches and Differs still score every digit.
 */
export type EvaluateOptions = {
    /** Contract duration used as the differs entry-safety horizon. */
    entry_horizon?: number;
    /** Let the analysis pick the horizon from its own evidence instead. */
    auto_duration?: boolean;
};
 
export const evaluateMarket = (
    sample: ScanSample,
    family: FamilyScope = 'ALL',
    targets?: ScanTargets,
    options: EvaluateOptions = {}
): MarketEvaluation => {
    const ensemble = buildEnsemble(sample.digits);
    const by_family = emptyFamilies();
    if (!sample.digits.length) {
        return { candidates: [], by_family, ensemble, reversion: analyseReversion([]) };
    }
 
    const tested = tail(sample.digits, Math.max(1, ensemble.sample_size));
    const scoped = family === 'ALL' ? [...SCAN_FAMILIES] : [family];
    const families: ScanFamily[] = hasTargets(targets)
        ? scoped.filter(contract => targets?.[contract] !== undefined)
        : scoped;
    const candidates: ScanCandidate[] = [];
    for (const contract of families) {
        const pinned = targets?.[contract];
        const barriers = typeof pinned === 'number' ? [pinned] : undefined;
        const rows = buildFamilyCandidates(
            sample,
            contract,
            ensemble.distribution,
            ensemble,
            tested,
            barriers,
            options.entry_horizon,
            options.auto_duration
        );
        by_family[contract] = rows;
        candidates.push(...rows);
    }
    return { candidates, by_family, ensemble, reversion: analyseReversion(sample.digits) };
};
 
export const withQuote = (candidate: ScanCandidate, quote: ScanQuote): ScanCandidate => {
    if (!quote || !(quote.payout > 0) || !(quote.ask_price > 0)) return candidate;
    const break_even = quote.ask_price / quote.payout;
    const expected_value = candidate.probability * quote.payout - quote.ask_price;
    const ratio = expected_value / quote.ask_price;
    // `probability` is a rate, so it is scaled back to the equivalent win count
    // over the same sample before testing it against break-even.
    const edge = proportionTest(candidate.probability * candidate.sample_size, candidate.sample_size, break_even, 'greater');
    return {
        ...candidate,
        payout: quote.payout,
        ask_price: quote.ask_price,
        break_even,
        expected_value,
        priced: true,
        // The rule engine ranks by how safely the rule holds, not by the
        // broker's payout, so a quote must not reshuffle its markets.
        score: candidate.entry_basis === 'logic_rule' ? candidate.score : ratio + 0.02 * candidate.reliability + 0.01 * candidate.stability,
        edge_z: edge.z,
        edge_p: edge.p_value,
        edge_q: edge.p_value,
        tier: 'estimated',
    };
};
 
export type GateOptions = {
    min_samples: number;
    min_reliability: number;
    min_edge: number;
};
 
export const DEFAULT_GATE: GateOptions = {
    min_samples: 200,
    min_reliability: 0.45,
    min_edge: 0,
};
 
export type GateResult = { ok: boolean; reasons: string[] };
 
export const candidateGate = (
    candidate: ScanCandidate,
    ensemble: EnsembleReport,
    options: GateOptions = DEFAULT_GATE
): GateResult => {
    const reasons: string[] = [];
    if (ensemble.abstain_reason) reasons.push(ensemble.abstain_reason);
    if (candidate.sample_size < options.min_samples) {
        reasons.push(`Only ${candidate.sample_size} ticks; ${options.min_samples} are required.`);
    }
    if (candidate.reliability < options.min_reliability) {
        reasons.push(
            `Model reliability ${(candidate.reliability * 100).toFixed(1)}% is below the ${(
                options.min_reliability * 100
            ).toFixed(1)}% minimum.`
        );
    }
    // The top-two, matches-gap and Differs pair rules are decided by the
    // digits' own percentages, so the payout quote neither validates nor
    // refuses them.
    const stats_rule =
        candidate.logic?.mode === 'top_two' ||
        candidate.logic?.mode === 'matches_gap' ||
        candidate.logic?.mode === 'differs_pairs' ||
        candidate.logic?.mode === 'over2';
    if (!stats_rule) {
        if (!candidate.priced || candidate.break_even === null) {
            reasons.push('No live payout quote is available for this market.');
        } else {
            if (candidate.probability <= candidate.break_even + options.min_edge) {
                reasons.push(
                    `Estimated ${(candidate.probability * 100).toFixed(2)}% does not exceed break-even ${(
                        candidate.break_even * 100
                    ).toFixed(2)}%.`
                );
            }
            if (candidate.expected_value === null || candidate.expected_value <= 0) {
                reasons.push('Expected value is not positive at the quoted price.');
            }
        }
    }
    return { ok: reasons.length === 0, reasons };
};
 
/**
 * Benjamini-Hochberg across every priced candidate in the scan. The scanner
 * tests dozens of barriers, so this is what stops a lucky market being sold as
 * a validated edge.
 */
export const attachEdgeSignificance = (candidates: ScanCandidate[], q = DEFAULT_Q): ScanCandidate[] => {
    const priced = candidates.filter(candidate => candidate.priced && candidate.edge_p !== null);
    if (!priced.length) return candidates;
    const adjustment = bhAdjust(priced.map(candidate => candidate.edge_p as number), q);
    const adjusted = new Map<ScanCandidate, number>();
    priced.forEach((candidate, index) => adjusted.set(candidate, adjustment.p_adjusted[index]));
    return candidates.map(candidate =>
        adjusted.has(candidate) ? { ...candidate, edge_q: adjusted.get(candidate) as number } : candidate
    );
};
 
export const classifyCandidate = (
    candidate: ScanCandidate,
    ensemble: EnsembleReport | null,
    options: GateOptions = DEFAULT_GATE,
    q = DEFAULT_Q
): ScanCandidate => {
    const stats_rule =
        candidate.logic?.mode === 'top_two' ||
        candidate.logic?.mode === 'matches_gap' ||
        candidate.logic?.mode === 'differs_pairs' ||
        candidate.logic?.mode === 'over2';
    if (!candidate.priced && !stats_rule) return { ...candidate, tier: 'unpriced' };
    const gate = ensemble
        ? candidateGate(candidate, ensemble, options)
        : { ok: false, reasons: ['No model output was produced for this market.'] };
    const significant = stats_rule
        ? Boolean(candidate.logic?.validated)
        : candidate.edge_q !== null && candidate.edge_q <= q;
    const quality_reasons = gate.reasons.slice();
    if (gate.ok && !significant) {
        quality_reasons.push(
            stats_rule
                ? candidate.logic?.mode === 'differs_pairs'
                    ? 'The Differs pair rule is not active yet: the most appearing digit is outside the lane range or the pair is tied.'
                    : candidate.logic?.mode === 'over2'
                      ? 'The Over 2 strategy is not active yet: at least two of digits 0, 1, 2 must sit below 10% together with the mode’s most-digit condition.'
                      : 'The top-two digits are not settled on a unique most and second most appearing digit yet.'
                : 'The measured edge is not significant after correcting for every market and barrier tested.'
        );
    }
    return {
        ...candidate,
        tier: gate.ok && significant ? 'validated' : 'estimated',
        quality_reasons,
    };
};
 
/** Best candidate of each family from an already ranked list. */
export const familySummaries = (candidates: ScanCandidate[]): FamilySummary[] =>
    SCAN_FAMILIES.map(contract => ({
        contract,
        best: candidates.find(candidate => candidate.contract === contract) ?? null,
    }));
 
/**
 * Quotes at most one target per family, strongest family first, so all four
 * families are analysed but the quote budget stays bounded. A focused family
 * is always quoted first.
 */
export const shortlistForQuote = (
    evaluation: MarketEvaluation,
    limit = 3,
    focus?: ScanFamily,
    targets?: ScanTargets
): ScanCandidate[] => {
    const tops = SCAN_FAMILIES.map(contract => evaluation.by_family[contract][0])
        .filter((candidate): candidate is ScanCandidate => Boolean(candidate))
        .filter(candidate => matchesTargets(candidate, targets))
        .sort((a, b) => b.edge_prior - a.edge_prior);
    const ordered = focus
        ? [...tops.filter(candidate => candidate.contract === focus), ...tops.filter(candidate => candidate.contract !== focus)]
        : tops;
    return ordered.slice(0, Math.max(1, limit));
};
 
const TIER_RANK: Record<QualityTier, number> = { validated: 0, estimated: 1, unpriced: 2 };
 
/**
 * Validated first, then the strongest priced opportunity, then the strongest
 * evidence-only candidate. Priced candidates are preferred when equal, but a
 * signal is still returned when every quote failed: proposal availability must
 * never hide the analysis, only block execution.
 */
export const rankCandidates = (candidates: ScanCandidate[]): ScanCandidate[] =>
    candidates
        .slice()
        .sort((a, b) => {
            // A market that has not streamed the evidence minimum can never
            // outrank a fully sampled one: it would become the best signal and
            // then be refused by the risk gate, blocking RUN BOT entirely.
            const a_sampled = a.sample_size >= DEFAULT_GATE.min_samples;
            const b_sampled = b.sample_size >= DEFAULT_GATE.min_samples;
            if (a_sampled !== b_sampled) return a_sampled ? -1 : 1;
            if (TIER_RANK[a.tier] !== TIER_RANK[b.tier]) return TIER_RANK[a.tier] - TIER_RANK[b.tier];
            if (a.priced !== b.priced) return a.priced ? -1 : 1;
            if (b.score !== a.score) return b.score - a.score;
            if (b.probability_low !== a.probability_low) return b.probability_low - a.probability_low;
            return b.edge_prior - a.edge_prior;
        });
 
/** The best candidate, validated when one exists. */
export const selectSignal = (ranked: ScanCandidate[]): ScanCandidate | null => ranked[0] ?? null;
 
/**
 * Signal strength is an evidence decision, not a broker decision. A validated
 * candidate is a full signal; anything else that was analysed is a weak signal
 * and stays visible even when no proposal could price it.
 */
export type SignalStatus = 'VALID' | 'WEAK' | 'NONE';
 
export const signalStatusOf = (best: ScanCandidate | null): SignalStatus =>
    best ? (best.tier === 'validated' ? 'VALID' : 'WEAK') : 'NONE';