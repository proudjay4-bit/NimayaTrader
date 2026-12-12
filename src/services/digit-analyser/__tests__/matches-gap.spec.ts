import { isFastTickMarket, tickIntervalSeconds } from '@/services/digit-analyser/data-status';
import { evaluateLogicMarket, matchesEntryCheck, DEFAULT_LOGIC, type LogicSettings } from '@/services/digit-analyser/logic';

const sample = (digits: number[]) => ({ symbol: '1HZ100V', name: 'Volatility 100 (1s)', pip_size: 2, digits });

const logic: LogicSettings = {
    ...DEFAULT_LOGIC,
    DIGITDIFF: 'multilayer',
    DIGITMATCH: 'matches_gap',
    digits: { DIGITMATCH: [], DIGITDIFF: [] },
};

/** 1000 ticks with an exact count for the first three digits and an even spread below them. */
const buildDigits = (
    most: number,
    mostCount: number,
    second: number,
    secondCount: number,
    third: number,
    thirdCount: number
): number[] => {
    const others = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(digit => digit !== most && digit !== second && digit !== third);
    const digits = [
        ...Array(mostCount).fill(most),
        ...Array(secondCount).fill(second),
        ...Array(thirdCount).fill(third),
    ];
    while (digits.length < 1000) digits.push(others[(digits.length - mostCount - secondCount - thirdCount) % others.length]);
    return digits;
};

const evaluate = (digits: number[]) => {
    const { evaluation } = evaluateLogicMarket(sample(digits), 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
    return evaluation.by_family.DIGITMATCH[0];
};

describe('MODE 3 matches gap rule', () => {
    it('trades the most appearing digit into the second most with a 1-tick duration', () => {
        // 11.6% vs 11.4% => gap 0.20 points, inside 0.10–0.30.
        const candidate = evaluate(buildDigits(3, 116, 8, 114, 5, 100));
        expect(candidate.logic?.mode).toBe('matches_gap');
        expect(candidate.logic?.validated).toBe(true);
        expect(candidate.entry_digit).toBe(3);
        expect(candidate.target).toBe(8);
        expect(candidate.suggested_duration).toBe(1);
        expect(candidate.logic?.entry.gate_digit).toBe(3);
        expect(candidate.logic?.checks.join(' ')).toMatch(/0\.10–0\.30-point range/);
    });

    it('accepts both inclusive boundaries: 0.10 and 0.30 points', () => {
        const at_min = evaluate(buildDigits(3, 116, 8, 115, 5, 100));
        expect(at_min.logic?.validated).toBe(true);
        const at_max = evaluate(buildDigits(3, 117, 8, 114, 5, 100));
        expect(at_max.logic?.validated).toBe(true);
    });

    it('rejects a gap above 0.30 points', () => {
        // 11.8% vs 11.4% => gap 0.40 points.
        const candidate = evaluate(buildDigits(3, 118, 8, 114, 5, 100));
        expect(candidate.logic?.validated).toBe(false);
        expect(candidate.logic?.entry.armed).toBe(false);
        expect(candidate.logic?.checks.join(' ')).toMatch(/above 0\.30 points/);
    });

    it('rejects a tied top pair instead of guessing the most appearing digit', () => {
        const candidate = evaluate(buildDigits(3, 115, 8, 115, 5, 100));
        expect(candidate.logic?.validated).toBe(false);
        expect(candidate.logic?.checks.join(' ')).toMatch(/tied at 11\.50%.*waits for the market to settle/i);
    });

    it('revalidates the exact entry, target and gap before a purchase', () => {
        const digits = buildDigits(3, 116, 8, 114, 5, 100);
        expect(matchesEntryCheck(digits, 3, 8)).toEqual({ ok: true, reason: null });
        expect(matchesEntryCheck(digits, 8, 3).ok).toBe(false);
        expect(matchesEntryCheck(buildDigits(3, 118, 8, 114, 5, 100), 3, 8).reason).toMatch(/widened past 0\.30/);
        expect(matchesEntryCheck(digits, null, 8).ok).toBe(false);
    });
});

describe('MODE 3 measured tick speed', () => {
    it('measures one-second and two-second delivery', () => {
        const one_second = Array.from({ length: 31 }, (_, index) => 1700000000 + index);
        const two_seconds = Array.from({ length: 31 }, (_, index) => 1700000000 + index * 2);
        expect(tickIntervalSeconds(one_second)).toBeCloseTo(1, 5);
        expect(tickIntervalSeconds(two_seconds)).toBeCloseTo(2, 5);
        expect(isFastTickMarket(one_second)).toBe(true);
        expect(isFastTickMarket(two_seconds)).toBe(false);
    });

    it('does not treat a short or flat buffer as measured', () => {
        expect(tickIntervalSeconds([1700000000, 1700000001, 1700000002])).toBeNull();
        expect(isFastTickMarket([1700000000, 1700000001, 1700000002])).toBe(false);
        expect(isFastTickMarket(Array(31).fill(1700000000))).toBe(false);
    });
});
