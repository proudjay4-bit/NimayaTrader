import {
    evenOddCandidates,
    evenOddExit,
    PARITY_STRATEGY_LABELS,
    type ParityEvidence,
} from '@/services/digit-analyser/even-odd';
import { DEFAULT_LOGIC, evaluateLogicMarket } from '@/services/digit-analyser/logic';
import { classifyCandidate, withQuote } from '@/services/digit-analyser/scan';
import { buildDecision } from '@/services/digit-analyser/decision';

let seed = 20261213;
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

const alternating = (count: number): number[] => Array.from({ length: count }, (_, index) => index % 2);

const reversedRuns = (runs: number): number[] =>
    Array.from({ length: runs }, (_, index) => {
        const side = index % 2;
        return [side, side, side, side];
    }).flat();

const sample = (digits: number[]) => ({ symbol: 'R_100', name: 'Volatility 100', pip_size: 2, digits });
const settings = { ...DEFAULT_LOGIC };
const bothSides = { DIGITEVEN: 'all' as const, DIGITODD: 'all' as const };

const analyse = (digits: number[], overrides: Partial<typeof DEFAULT_LOGIC> = {}) =>
    evaluateLogicMarket(sample(digits), 'ALL', bothSides, { ...settings, ...overrides }).evaluation;

const parityOf = (candidate: { logic?: { parity?: ParityEvidence } }): ParityEvidence => {
    const evidence = candidate.logic?.parity;
    if (!evidence) throw new Error('candidate carries no MODE 2 evidence');
    return evidence;
};

describe('MODE 2 Even/Odd engine', () => {
    it('validates a developing even streak with digit support and a streak-end duration', () => {
        const data = [...parityDigits(800, 0.82), 0, 4, 6];
        const evaluation = analyse(data);
        const even = evaluation.by_family.DIGITEVEN[0];
        const evidence = parityOf(even);
        expect(even.target).toBeNull();
        expect(even.logic?.mode).toBe('parity');
        expect(even.logic?.validated).toBe(true);
        expect(evidence.strategy).toBe('streak');
        expect(evidence.side).toBe('even');
        expect(evidence.prediction.next_parity).toBe('even');
        expect(evidence.streak.length).toBeGreaterThanOrEqual(3);
        expect(evidence.streak.continuation).toBeGreaterThan(0.55);
        expect(even.suggested_duration).toBeGreaterThanOrEqual(1);
        expect(even.probability).toBeGreaterThan(0.6);
        expect(evidence.out_of_sample.streak.rate).toBeGreaterThan(0.52);
        expect(evidence.strategies).toHaveLength(3);
        expect(evidence.strategies.map(state => state.id)).toEqual(['streak', 'alternation', 'reversal']);
    });

    it('keeps a side with no strategy as evidence only, never validated', () => {
        const evaluation = analyse([...parityDigits(800, 0.82), 0, 4, 6]);
        const odd = evaluation.by_family.DIGITODD[0];
        expect(odd).toBeDefined();
        expect(odd.logic?.validated).toBe(false);
        expect(odd.probability).toBeLessThan(0.3);
        expect(odd.logic?.entry.armed).toBe(false);
    });

    it('activates the alternation strategy only while parity keeps switching', () => {
        const evaluation = analyse(alternating(600));
        const even = evaluation.by_family.DIGITEVEN[0];
        const evidence = parityOf(even);
        expect(evidence.strategy).toBe('alternation');
        expect(evidence.alternation.active).toBe(true);
        expect(evidence.alternation.recent_rate).toBeGreaterThan(0.9);
        expect(even.logic?.validated).toBe(true);
        expect(even.suggested_duration).toBe(1);
    });

    it('buys the opposite parity after four identical ticks and keys the exact window', () => {
        const data = reversedRuns(200);
        const odd_four = [...data, 1, 3, 5, 7];
        const evaluation = analyse(odd_four);
        const even = evaluation.by_family.DIGITEVEN[0];
        const evidence = parityOf(even);
        expect(evidence.strategy).toBe('reversal');
        expect(evidence.side).toBe('even');
        expect(evidence.four_run).toBe('odd');
        expect(evidence.window_key).not.toBeNull();
        expect(even.logic?.validated).toBe(true);
        expect(evidence.out_of_sample.reversal.rate).toBeGreaterThan(0.52);

        // The same four-tick window is one signal; a new tick is a new window.
        const repeat = parityOf(analyse(odd_four).by_family.DIGITEVEN[0]);
        expect(repeat.window_key).toBe(evidence.window_key);
        const next_tick = parityOf(analyse([...odd_four, 9]).by_family.DIGITEVEN[0]);
        expect(next_tick.window_key).not.toBe(evidence.window_key);
    });

    it('does not treat a streak ending as proof the opposite parity is due', () => {
        const data = [...parityDigits(900, 0.5), 0, 0, 0, 0];
        const evaluation = analyse(data);
        const odd = evaluation.by_family.DIGITODD[0];
        expect(odd.logic?.validated).toBe(false);
        expect(odd.quality_reasons.join(' ')).not.toMatch(/due|guaranteed/i);
        const evidence = parityOf(odd);
        expect(['reversal', 'streak']).toContain(evidence.strategy);
        expect(evidence.strategies.find(state => state.id === 'reversal')?.validated).toBe(false);
    });

    it('runs each strategy independently and honours the switches', () => {
        const data = alternating(600);
        const candidates = evenOddCandidates(sample(data), { streak: false, alternation: true, reversal: false });
        const strategies = parityOf(candidates[0]).strategies;
        expect(strategies.find(state => state.id === 'streak')?.enabled).toBe(false);
        expect(strategies.find(state => state.id === 'alternation')?.enabled).toBe(true);
        expect(strategies.find(state => state.id === 'reversal')?.enabled).toBe(false);
        expect(strategies.find(state => state.id === 'alternation')?.active).toBe(true);

        const disabled = evenOddCandidates(sample(data), { streak: false, alternation: false, reversal: false });
        expect(disabled.every(candidate => candidate.logic?.validated === false)).toBe(true);
    });

    it('still prices the signal: a quote below break-even refuses the trade', () => {
        const evaluation = analyse([...parityDigits(800, 0.82), 0, 4, 6]);
        const candidate = evaluation.by_family.DIGITEVEN[0];
        const cheap = classifyCandidate(withQuote(candidate, { ask_price: 1, payout: 1.1 }), evaluation.ensemble);
        expect(cheap.tier).not.toBe('validated');
        const refused = buildDecision(cheap, { no_signal: null, screened: 2 });
        expect(refused.action).toBe('NO_TRADE');
        expect(refused.checks.find(check => check.key === 'probability')?.ok).toBe(false);
        expect(refused.checks.find(check => check.key === 'ev')?.ok).toBe(false);

        const good = classifyCandidate(withQuote(candidate, { ask_price: 1, payout: 2.4 }), evaluation.ensemble);
        expect(good.tier).toBe('validated');
        const decision = buildDecision(good, { no_signal: null, screened: 2 });
        expect(decision.action).toBe('TRADE');
        expect(decision.checks.find(check => check.key === 'probability')?.ok).toBe(true);
        expect(decision.checks.find(check => check.key === 'ev')?.ok).toBe(true);
    });

    it('exits each strategy on its own condition', () => {
        const streak = [...parityDigits(400, 0.8), 0, 2, 4];
        expect(evenOddExit(streak, 'DIGITEVEN', 'streak').exit).toBe(false);
        expect(evenOddExit(streak, 'DIGITODD', 'streak').exit).toBe(true);

        const alternating_digits = alternating(300);
        expect(evenOddExit(alternating_digits, 'DIGITEVEN', 'alternation').exit).toBe(false);
        expect(evenOddExit([...alternating_digits.slice(0, -1), alternating_digits[alternating_digits.length - 1]], 'DIGITEVEN', 'alternation').exit).toBe(
            false
        );
        const broken = [...alternating(299), 0];
        expect(evenOddExit(broken, 'DIGITEVEN', 'alternation').exit).toBe(true);

        expect(evenOddExit(streak, 'DIGITEVEN', 'reversal').exit).toBe(true);
        expect(PARITY_STRATEGY_LABELS.reversal).toMatch(/reversal/i);
    });
});
