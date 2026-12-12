import { buildDecision, withReplayOutcome } from '@/services/digit-analyser/decision';
import type { ReplayReport } from '@/services/digit-analyser/replay';
import {
    attachEdgeSignificance,
    classifyCandidate,
    evaluateMarket,
    rankCandidates,
    withQuote,
    type ScanCandidate,
} from '@/services/digit-analyser/scan';

let seed = 246813579;
const rand = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
};

const parityDigits = (count: number, p_even: number): number[] => {
    const digits: number[] = [];
    for (let index = 0; index < count; index++) {
        const even = rand() < p_even;
        digits.push((even ? 0 : 1) + 2 * Math.floor(rand() * 5));
    }
    return digits;
};

const evaluation = evaluateMarket({
    symbol: 'R_100',
    name: 'Volatility 100',
    pip_size: 2,
    digits: parityDigits(900, 0.8),
});

const even = evaluation.by_family.DIGITEVEN[0];

const classified = (payout: number, ask_price: number): ScanCandidate => {
    const [quoted] = attachEdgeSignificance([withQuote(even, { payout, ask_price })]);
    return classifyCandidate(quoted, evaluation.ensemble);
};

const replay = (over: Partial<ReplayReport>): ReplayReport => ({
    symbol: 'R_100',
    contract: 'DIGITEVEN',
    target: null,
    label: 'Even',
    train_size: 600,
    replay_size: 300,
    trades: [],
    evaluated: 60,
    wins: 36,
    losses: 24,
    hit_rate: 0.6,
    expected_probability: 0.8,
    calibration_gap: -0.2,
    ev_per_trade: 0.02,
    net: 1.2,
    roi: 0.02,
    max_drawdown: 0.05,
    longest_loss: 4,
    ask_price: 0.9,
    payout: 1.8,
    note: '',
    ts: Date.now(),
    ...over,
});

describe('decision trigger', () => {
    it('issues TRADE for a validated candidate with positive expected value', () => {
        const candidate = classified(1.8, 0.9);
        expect(candidate.tier).toBe('validated');
        const decision = buildDecision(candidate, { no_signal: null, screened: 6 });
        expect(decision.action).toBe('TRADE');
        expect(decision.tier).toBe('validated');
        expect(decision.oos).toBe('pending');
        expect(decision.checks.filter(check => check.ok === true).length).toBeGreaterThanOrEqual(5);
        expect(decision.triggers.join(' ')).toContain('Expected value');
        expect(decision.triggers.join(' ')).toContain('walk-forward replay');
    });

    it('treats rule-engine validation as satisfying the significance check', () => {
        const candidate = classified(1.8, 0.9);
        expect(candidate.edge_q ?? 1).toBeLessThanOrEqual(0.1);
        const rule_candidate = {
            ...candidate,
            tier: 'validated' as const,
            edge_q: 0.53,
            logic: { validated: true } as unknown as ScanCandidate['logic'],
        };
        const decision = buildDecision(rule_candidate, { no_signal: null, screened: 6 });
        expect(decision.action).toBe('TRADE');
        const significance = decision.checks.find(check => check.key === 'significance');
        expect(significance?.ok).toBe(true);
        expect(significance?.detail).toContain('Rule engine');
    });

    it('issues NO TRADE with the failing triggers when expected value is negative', () => {
        const candidate = classified(1.1, 0.95);
        expect(candidate.tier).not.toBe('validated');
        const decision = buildDecision(candidate, { no_signal: null, screened: 6 });
        expect(decision.action).toBe('NO_TRADE');
        expect(decision.headline).toContain('not validated');
        expect(decision.triggers.join(' ')).toContain('Expected value');
    });

    it('refuses a rule-validated signal that has not streamed the 200-tick minimum', () => {
        const rule_candidate = {
            ...classified(1.8, 0.9),
            sample_size: 70,
            tier: 'validated' as const,
            edge_q: 0.53,
            logic: { validated: true } as unknown as ScanCandidate['logic'],
        };
        const decision = buildDecision(rule_candidate, { no_signal: null, screened: 6 });
        expect(decision.action).toBe('NO_TRADE');
        expect(decision.headline).toContain('70 ticks');
        expect(decision.checks.find(check => check.key === 'sample')?.ok).toBe(false);
    });

    it('refuses a validated signal whose reliability is below the minimum', () => {
        const weak = { ...classified(1.8, 0.9), reliability: 0.3, tier: 'validated' as const };
        const decision = buildDecision(weak, { no_signal: null, screened: 6 });
        expect(decision.action).toBe('NO_TRADE');
        expect(decision.checks.find(check => check.key === 'reliability')?.ok).toBe(false);
    });

    it('never ranks a sub-minimum sample above a fully sampled signal', () => {
        const sampled = classified(1.8, 0.9);
        const fresh = { ...sampled, symbol: '1HZ90V', sample_size: 70, tier: 'validated' as const, score: 99 };
        expect(rankCandidates([fresh, sampled])[0]).toBe(sampled);
    });

    it('issues NO TRADE when no contract survived, naming the screened count', () => {
        const decision = buildDecision(null, { no_signal: null, screened: 14 });
        expect(decision.action).toBe('NO_TRADE');
        expect(decision.checks).toHaveLength(1);
        expect(decision.triggers[1]).toContain('14 contracts');
        expect(decision.oos).toBe('unavailable');
    });

    it('vetoes a TRADE when the walk-forward replay loses money', () => {
        const decision = buildDecision(classified(1.8, 0.9), { no_signal: null, screened: 6 });
        expect(decision.action).toBe('TRADE');
        const vetoed = withReplayOutcome(decision, replay({ ev_per_trade: -0.04, hit_rate: 0.45 }));
        expect(vetoed.action).toBe('NO_TRADE');
        expect(vetoed.oos).toBe('failed');
        expect(vetoed.headline).toContain('replay did not confirm');
        expect(vetoed.checks.find(check => check.key === 'oos')?.ok).toBe(false);
    });

    it('keeps TRADE when the replay confirms the edge on unseen ticks', () => {
        const decision = buildDecision(classified(1.8, 0.9), { no_signal: null, screened: 6 });
        const confirmed = withReplayOutcome(decision, replay({ ev_per_trade: 0.03 }));
        expect(confirmed.action).toBe('TRADE');
        expect(confirmed.oos).toBe('confirmed');
        expect(confirmed.triggers[0]).toContain('Out-of-sample replay confirmed');
    });

    it('never upgrades a NO TRADE verdict on replay alone', () => {
        const decision = buildDecision(classified(1.1, 0.95), { no_signal: null, screened: 6 });
        const replayed = withReplayOutcome(decision, replay({ ev_per_trade: 0.05 }));
        expect(replayed.action).toBe('NO_TRADE');
        expect(replayed.oos).toBe('confirmed');
    });

    it('withholds a replay verdict when too few unseen trades were evaluated', () => {
        const decision = buildDecision(classified(1.8, 0.9), { no_signal: null, screened: 6 });
        const small = withReplayOutcome(decision, replay({ evaluated: 5, ev_per_trade: 0.05 }));
        expect(small.oos).toBe('pending');
        expect(small.checks.find(check => check.key === 'oos')?.ok).toBeNull();
        expect(small.headline).toBe(decision.headline);
    });
});
