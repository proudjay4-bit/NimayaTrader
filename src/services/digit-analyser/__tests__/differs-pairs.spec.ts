import {
    DIFFERS_DURATION,
    DIFFERS_LANES,
    DIFFERS_RUNS,
    differsEntryCheck,
    differsLaneStates,
    evaluateLogicMarket,
    logicExit,
    DEFAULT_LOGIC,
} from '@/services/digit-analyser/logic';
import { classifyCandidate } from '@/services/digit-analyser/scan';
import { buildDecision } from '@/services/digit-analyser/decision';
import { DEFAULT_RISK, validateRisk } from '@/services/digit-analyser/risk';
import type { LogicSettings } from '@/services/digit-analyser/logic';

const MODE3_LOGIC: LogicSettings = {
    ...DEFAULT_LOGIC,
    DIGITMATCH: 'matches_gap',
    DIGITDIFF: 'differs_pairs',
    digits: { DIGITMATCH: [], DIGITDIFF: [] },
};

const MODE3_TARGETS = { DIGITMATCH: 'all' as const, DIGITDIFF: 'all' as const };

const countsToDigits = (counts: number[]): number[] =>
    counts.flatMap((count, digit) => Array(Math.max(0, count)).fill(digit));

/** Most appearing 0 (13%); 4 is the colder digit of 3/4. */
const lane1Counts = (): number[] => [130, 95, 95, 97, 93, 91, 89, 105, 105, 100];

/** Most appearing 8 (14%); 5 is the colder digit of 5/6. */
const lane2Counts = (): number[] => [95, 95, 95, 96, 94, 96, 100, 95, 140, 94];

/** Most appearing 5 sits outside both activation ranges. */
const inactiveCounts = (): number[] => [90, 90, 90, 95, 95, 140, 95, 95, 105, 105];

const evaluate = (digits: number[]) =>
    evaluateLogicMarket(
        { symbol: 'R_100', name: 'Volatility 100', pip_size: 2, digits },
        'ALL',
        MODE3_TARGETS,
        MODE3_LOGIC
    ).evaluation;

const laneOf = (digits: number[], id: 'S1' | 'S2') =>
    differsLaneStates(digits).find(lane => lane.id === id)!;

describe('MODE 3 Differs lanes', () => {
    it('fixes the two lane pairs and defaults', () => {
        expect(DIFFERS_LANES.map(lane => ({ id: lane.id, pair: lane.pair, active: lane.active_when }))).toEqual([
            { id: 'S1', pair: [3, 4], active: [0, 1, 2] },
            { id: 'S2', pair: [5, 6], active: [7, 8, 9] },
        ]);
        expect(DIFFERS_DURATION).toBe(2);
        expect(DIFFERS_RUNS).toBe(2);
    });

    it('activates lane S1 only while the most appearing digit is 0, 1 or 2', () => {
        const active = laneOf(countsToDigits(lane1Counts()), 'S1');
        expect(active.active).toBe(true);
        expect(active.most).toBe(0);
        expect(active.tie).toBe(false);
        expect(active.target).toBe(4);

        const inactive = laneOf(countsToDigits(lane2Counts()), 'S1');
        expect(inactive.active).toBe(false);
        expect(inactive.most).toBe(8);
    });

    it('activates lane S2 only while the most appearing digit is 7, 8 or 9', () => {
        const active = laneOf(countsToDigits(lane2Counts()), 'S2');
        expect(active.active).toBe(true);
        expect(active.most).toBe(8);
        expect(active.target).toBe(5);
        expect(active.pair_shares[0]).toBeCloseTo(0.096, 3);
        expect(active.pair_shares[1]).toBeCloseTo(0.1, 3);

        const inactive = laneOf(countsToDigits(lane1Counts()), 'S2');
        expect(inactive.active).toBe(false);
        expect(inactive.most).toBe(0);
    });

    it('always targets the lower appearing digit of the pair', () => {
        const flipped = lane1Counts();
        flipped[3] = 93;
        flipped[4] = 97;
        expect(laneOf(countsToDigits(flipped), 'S1').target).toBe(3);

        const flipped2 = lane2Counts();
        flipped2[5] = 101;
        flipped2[6] = 95;
        expect(laneOf(countsToDigits(flipped2), 'S2').target).toBe(6);
    });

    it('skips a lane whose pair is tied', () => {
        const tied = lane1Counts();
        tied[3] = 95;
        tied[4] = 95;
        const lane = laneOf(countsToDigits(tied), 'S1');
        expect(lane.tie).toBe(true);
        expect(lane.target).toBeNull();

        const { evaluation } = evaluateLogicMarket(
            { symbol: 'R_100', name: 'Volatility 100', pip_size: 2, digits: countsToDigits(tied) },
            'ALL',
            MODE3_TARGETS,
            MODE3_LOGIC
        );
        const candidate = evaluation.by_family.DIGITDIFF.find(item => item.logic?.differs_lane?.id === 'S1');
        expect(candidate?.logic?.validated).toBe(false);
        expect(candidate?.target).toBeNull();
        expect(candidate?.logic?.checks.join(' ')).toMatch(/tied/i);
    });

    it('emits one two-tick, two-run candidate per lane with the target as entry gate', () => {
        const digits = countsToDigits([...lane1Counts().slice(0, 9), 99]);
        digits.push(0);
        digits.push(4);
        const evaluation = evaluate(digits);
        expect(evaluation.by_family.DIGITDIFF).toHaveLength(2);
        const lane1 = evaluation.by_family.DIGITDIFF.find(item => item.logic?.differs_lane?.id === 'S1')!;
        expect(lane1.contract).toBe('DIGITDIFF');
        expect(lane1.target).toBe(4);
        expect(lane1.entry_digit).toBe(4);
        expect(lane1.logic?.entry.gate_digit).toBe(4);
        expect(lane1.logic?.validated).toBe(true);
        expect(lane1.logic?.differs_lane?.entry_ready).toBe(true);
        expect(lane1.suggested_duration).toBe(2);
        expect(lane1.suggested_runs).toBe(2);
    });

    it('revalidates activation and the lower target immediately before entry', () => {
        const digits = countsToDigits(lane1Counts());
        expect(differsEntryCheck(digits, 4).ok).toBe(true);
        // A lane whose pair tied no longer has a lower target.
        const tied = lane1Counts();
        tied[3] = 95;
        tied[4] = 95;
        expect(differsEntryCheck(countsToDigits(tied), 4).ok).toBe(false);
        // The activation range is part of the revalidation.
        expect(differsEntryCheck(countsToDigits(inactiveCounts()), 4).ok).toBe(false);
        // A target outside both pairs is refused.
        expect(differsEntryCheck(digits, 8).ok).toBe(false);
    });

    it('keeps scanning Matches and both Differs lanes together', () => {
        const evaluation = evaluate(countsToDigits(lane1Counts()));
        const contracts = [...new Set(evaluation.candidates.map(candidate => candidate.contract))].sort();
        expect(contracts).toEqual(['DIGITDIFF', 'DIGITMATCH']);
        const lanes = evaluation.by_family.DIGITDIFF.map(item => item.logic?.differs_lane?.id).sort();
        expect(lanes).toEqual(['S1', 'S2']);
    });

    it('exits the lane when activation or the target breaks', () => {
        const active = countsToDigits(lane1Counts());
        expect(logicExit(active, 'DIGITDIFF', 4, { differs_pair: true }).exit).toBe(false);
        const broke = countsToDigits(inactiveCounts());
        expect(logicExit(broke, 'DIGITDIFF', 4, { differs_pair: true }).exit).toBe(true);
    });

    it('classifies a validated lane as TRADE without a payout quote', () => {
        const evaluation = evaluate(countsToDigits(lane1Counts()));
        const lane = evaluation.by_family.DIGITDIFF.find(item => item.logic?.differs_lane?.id === 'S1')!;
        const classified = classifyCandidate(lane, evaluation.ensemble);
        expect(classified.tier).toBe('validated');
        const decision = buildDecision(classified, { no_signal: null, screened: 1 });
        expect(decision.action).toBe('TRADE');
        expect(decision.headline).toMatch(/Differs pair rule validated/);
    });

    it('runs a validated lane without a live quote and blocks an inactive one', () => {
        const context = {
            balance: 1000,
            is_demo: false,
            signal_age_ms: 1000,
            sample_size: 1000,
            reliability: 0.6,
        };
        const evaluation = evaluate(countsToDigits(lane1Counts()));
        const lane = evaluation.by_family.DIGITDIFF.find(item => item.logic?.differs_lane?.id === 'S1')!;
        const ok = validateRisk(DEFAULT_RISK, lane, context);
        expect(ok.blocking.join(' ')).not.toMatch(/payout|break-even|expected value/i);
        expect(ok.ok).toBe(true);

        const inactive = evaluate(countsToDigits(inactiveCounts())).by_family.DIGITDIFF[0];
        const blocked = validateRisk(DEFAULT_RISK, inactive, context);
        expect(blocked.ok).toBe(false);
        expect(blocked.blocking.join(' ')).toMatch(/Differs strategy is not active/i);
    });
});
