import {
    DEFAULT_LOGIC,
    evaluateLogicMarket,
    logicExit,
    over2EntryCheck,
    over2LaneStates,
    over2SelectionFlags,
    over2SelectionOf,
    sanitizeLogicSettings,
    type LogicSettings,
    type Over2Selection,
} from '@/services/digit-analyser/logic';

const sample = (digits: number[]) => ({ symbol: '1HZ100V', name: 'Volatility 100 (1s)', pip_size: 2, digits });

const MODE4_LOGIC: LogicSettings = {
    ...DEFAULT_LOGIC,
    over2: true,
};

const countsToDigits = (counts: number[]): number[] =>
    counts.flatMap((count, digit) => Array(Math.max(0, count)).fill(digit));

/** 1000 ticks: digits 0, 1, 2 at 8.5% and the most/second most > 2. */
const baseCounts = (): number[] => [85, 85, 85, 96, 96, 96, 96, 130, 135, 96];

/** Same cold digits, but the most appearing digit (7) is odd. */
const oddMostCounts = (): number[] => [85, 85, 85, 96, 96, 96, 96, 135, 130, 96];

const withTail = (counts: number[], tail: number[]): number[] => {
    const digits = countsToDigits(counts);
    for (let index = 0; index < tail.length; index++) {
        digits[digits.length - tail.length + index] = tail[index];
    }
    return digits;
};

const laneStates = (digits: number[]) =>
    Object.fromEntries(over2LaneStates(digits).map(lane => [lane.id, lane])) as Record<'M1' | 'M2', ReturnType<typeof over2LaneStates>[number]>;

describe('MODE 4 Over 2 statistics', () => {
    it('activates both lanes when the stats hold and the most digit is even', () => {
        const lanes = laneStates(countsToDigits(baseCounts()));
        expect(lanes.M1.active).toBe(true);
        expect(lanes.M2.active).toBe(true);
        expect(lanes.M1.cold_digits).toEqual([0, 1, 2]);
        expect(lanes.M2.most).toBe(8);
        expect(lanes.M2.second).toBe(7);
    });

    it('keeps mode two inactive when the most appearing digit is odd', () => {
        const lanes = laneStates(countsToDigits(oddMostCounts()));
        expect(lanes.M1.active).toBe(true);
        expect(lanes.M2.active).toBe(false);
    });

    it('requires at least two of digits 0, 1, 2 below 10%', () => {
        const counts = baseCounts();
        counts[0] = 85;
        counts[1] = 110;
        counts[2] = 110;
        counts[8] = 120;
        counts[7] = 125;
        const lanes = laneStates(countsToDigits(counts));
        expect(lanes.M1.cold_digits).toEqual([0]);
        expect(lanes.M1.active).toBe(false);
        expect(lanes.M1.entry_ready).toBe(false);
    });

    it('requires the second most appearing digit to beat 2', () => {
        // Most 3 (40%), second 1 (20%): the second most digit is not above 2.
        const counts = [80, 200, 80, 400, 120, 120, 0, 0, 0, 0];
        const lanes = laneStates(countsToDigits(counts));
        expect(lanes.M1.second).toBe(1);
        expect(lanes.M1.active).toBe(false);
    });
});

describe('MODE 4 Over 2 triggers', () => {
    it('mode one touches two distinct cold digits inside the trailing window', () => {
        const touched = laneStates(withTail(baseCounts(), [5, 6, 0, 1, 7]));
        expect(touched.M1.touched_cold).toEqual([0, 1]);
        expect(touched.M1.active).toBe(true);
        expect(touched.M1.entry_ready).toBe(true);

        const cold = laneStates(withTail(baseCounts(), [5, 6, 7, 8, 9]));
        expect(cold.M1.touched_cold).toEqual([]);
        expect(cold.M1.active).toBe(true);
        expect(cold.M1.entry_ready).toBe(false);
    });

    it('mode two fires only on the first return after 3 upper ticks and a lower tick', () => {
        const ready = laneStates(withTail(baseCounts(), [0, 1, 2, 5, 4]));
        expect(ready.M2.sequence.upper_run).toBe(1);
        expect(ready.M2.sequence.lower_run).toBe(1);
        expect(ready.M2.sequence.return_from).toBeGreaterThanOrEqual(3);
        expect(ready.M2.sequence.entry_ready).toBe(true);
        expect(ready.M2.entry_ready).toBe(true);
    });

    it('consumes the return once a second upper tick lands', () => {
        const consumed = laneStates(withTail(baseCounts(), [0, 1, 2, 5, 4, 3]));
        expect(consumed.M2.sequence.upper_run).toBe(2);
        expect(consumed.M2.sequence.entry_ready).toBe(false);
        expect(consumed.M2.entry_ready).toBe(false);
    });

    it('never fires without the full upper-lower-return structure', () => {
        const long_upper = laneStates(withTail(baseCounts(), [9, 9, 9, 9, 0, 1, 4]));
        expect(long_upper.M2.sequence.upper_run).toBe(3);
        expect(long_upper.M2.sequence.entry_ready).toBe(false);

        const short = laneStates(withTail(baseCounts(), [0, 1, 5, 4]));
        expect(short.M2.sequence.return_from).toBeLessThan(3);
        expect(short.M2.sequence.entry_ready).toBe(false);

        const still_lower = laneStates(withTail(baseCounts(), [0, 1, 2, 5]));
        expect(still_lower.M2.sequence.upper_run).toBe(0);
        expect(still_lower.M2.sequence.entry_ready).toBe(false);
    });

    it('reports the phase while the sequence is still building', () => {
        const confirmed = laneStates(withTail(baseCounts(), [0, 1, 2, 5]));
        expect(confirmed.M2.sequence.phase).toBe('lower confirmed');
        expect(confirmed.M2.sequence.entry_ready).toBe(false);
        const returning = laneStates(withTail(baseCounts(), [0, 1, 2, 5, 4]));
        expect(returning.M2.sequence.phase).toBe('returned');
    });
});

describe('MODE 4 selection', () => {
    it.each([
        ['one', true, false],
        ['two', false, true],
        ['both', true, true],
    ] as const)('maps the %s selection to its lane flags', (selection, one, two) => {
        const flags = over2SelectionFlags(selection);
        expect(flags).toEqual({ one, two });
        expect(over2SelectionOf({ over2_mode_one: one, over2_mode_two: two })).toBe(selection);
    });

    it('selects one mode alone without disturbing the other mode flag', () => {
        const only_two = over2SelectionFlags('two' satisfies Over2Selection);
        expect(only_two).toEqual({ one: false, two: true });
        const only_one = over2SelectionFlags('one');
        expect(only_one).toEqual({ one: true, two: false });
    });
});

describe('MODE 4 candidate selection', () => {
    const digits = withTail(baseCounts(), [0, 1, 2, 5, 4]);

    it('emits both Over 2 lanes when both strategies are on', () => {
        const { evaluation } = evaluateLogicMarket(sample(digits), 'ALL', undefined, MODE4_LOGIC);
        const candidates = evaluation.by_family.DIGITOVER.filter(item => item.logic?.mode === 'over2');
        expect(candidates).toHaveLength(2);
        expect(candidates.map(item => item.logic?.over2_lane?.id).sort()).toEqual(['M1', 'M2']);
        for (const candidate of candidates) {
            expect(candidate.contract).toBe('DIGITOVER');
            expect(candidate.target).toBe(2);
            expect(candidate.logic?.validated).toBe(true);
            expect(candidate.suggested_duration).toBe(1);
        }
        expect(candidates.find(item => item.logic?.over2_lane?.id === 'M1')?.suggested_runs).toBe(1);
        expect(candidates.find(item => item.logic?.over2_lane?.id === 'M2')?.suggested_runs).toBe(3);
    });

    it('emits only the selected lane when one strategy is off', () => {
        const only_two = evaluateLogicMarket(sample(digits), 'ALL', undefined, {
            ...MODE4_LOGIC,
            over2_mode_one: false,
        }).evaluation.by_family.DIGITOVER.filter(item => item.logic?.mode === 'over2');
        expect(only_two).toHaveLength(1);
        expect(only_two[0].logic?.over2_lane?.id).toBe('M2');

        const only_one = evaluateLogicMarket(sample(digits), 'ALL', undefined, {
            ...MODE4_LOGIC,
            over2_mode_two: false,
        }).evaluation.by_family.DIGITOVER.filter(item => item.logic?.mode === 'over2');
        expect(only_one).toHaveLength(1);
        expect(only_one[0].logic?.over2_lane?.id).toBe('M1');
    });

    it('preserves the selection flags when settings are sanitized', () => {
        const sanitized = sanitizeLogicSettings({
            ...MODE4_LOGIC,
            matches_on: false,
            differs_on: true,
            over2_mode_one: false,
            over2_mode_two: true,
        });
        expect(sanitized.matches_on).toBe(false);
        expect(sanitized.differs_on).toBe(true);
        expect(sanitized.over2_mode_one).toBe(false);
        expect(sanitized.over2_mode_two).toBe(true);
    });
});

describe('MODE 4 revalidation and exit', () => {
    it('revalidates the lane statistics immediately before a purchase', () => {
        expect(over2EntryCheck(withTail(baseCounts(), [0, 1, 2, 5, 4]), 'M1').ok).toBe(true);
        expect(over2EntryCheck(withTail(baseCounts(), [0, 1, 2, 5, 4]), 'M2').ok).toBe(true);
        const inactive = over2EntryCheck(countsToDigits(oddMostCounts()), 'M2');
        expect(inactive.ok).toBe(false);
        expect(inactive.reason).toMatch(/odd/);
    });

    it('exits the session when the lane statistics stop holding', () => {
        const holds = logicExit(withTail(baseCounts(), [0, 1, 2, 5, 4]), 'DIGITOVER', 2, { over2_mode: 'M1' });
        expect(holds.exit).toBe(false);
        const broken = logicExit(countsToDigits(oddMostCounts()), 'DIGITOVER', 2, { over2_mode: 'M2' });
        expect(broken.exit).toBe(true);
    });
});
