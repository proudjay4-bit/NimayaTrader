import { classifyCandidate, evaluateMarket, SCAN_FAMILIES } from '@/services/digit-analyser/scan';
import { DEFAULT_LOGIC, evaluateLogicMarket, logicExit } from '@/services/digit-analyser/logic';
import { buildDecision } from '@/services/digit-analyser/decision';
import { DEFAULT_RISK, validateRisk } from '@/services/digit-analyser/risk';
import { CONTRACT_LABELS } from '@/services/digit-analyser/types';
import { strategyToXml } from '@/services/ai-architect/translator/xml-translator';
import type { StrategyIR } from '@/services/ai-architect/types';

let seed = 987654321;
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

const sample = (digits: number[]) => ({ symbol: 'R_100', name: 'Volatility 100', pip_size: 2, digits });

describe('six-family scan', () => {
    it('evaluates Every digit family including Even and Odd', () => {
        const evaluation = evaluateMarket(sample(parityDigits(800, 0.8)));
        expect(SCAN_FAMILIES).toHaveLength(6);
        for (const family of SCAN_FAMILIES) {
            expect(evaluation.by_family[family]).toBeDefined();
            expect(evaluation.by_family[family].length).toBeGreaterThan(0);
        }
    });

    it('ranks Even above Odd on an even-heavy market without a barrier digit', () => {
        const evaluation = evaluateMarket(sample(parityDigits(800, 0.8)));
        const even = evaluation.by_family.DIGITEVEN[0];
        const odd = evaluation.by_family.DIGITODD[0];
        expect(even.target).toBeNull();
        expect(odd.target).toBeNull();
        expect(even.label).toBe(CONTRACT_LABELS.DIGITEVEN);
        expect(even.probability).toBeGreaterThan(0.6);
        expect(odd.probability).toBeLessThan(0.4);
        expect(even.edge_prior).toBeGreaterThan(0);
    });

    it('agrees with the rule engine on a stable even majority', () => {
        const data = sample(parityDigits(800, 0.8));
        const { evaluation } = evaluateLogicMarket(data, 'ALL', undefined, {
            ...DEFAULT_LOGIC,
            DIGITDIFF: 'multilayer',
            DIGITMATCH: 'all_digits',
            digits: { DIGITMATCH: [], DIGITDIFF: [] },
        });
        const even = evaluation.by_family.DIGITEVEN[0];
        const odd = evaluation.by_family.DIGITODD[0];
        expect(even.logic?.validated).toBe(true);
        expect(even.logic?.mode).toBe('parity');
        expect(even.probability).toBeGreaterThan(0.7);
        expect(even.logic?.entry.armed).toBe(true);
        expect(odd.logic?.validated).toBe(false);
        expect(odd.probability).toBeLessThan(0.3);
    });

    it('scopes a pinned Even scan to that family only', () => {
        const data = sample(parityDigits(800, 0.8));
        const { evaluation } = evaluateLogicMarket(data, 'DIGITEVEN', { DIGITEVEN: 'all' }, {
            ...DEFAULT_LOGIC,
            DIGITDIFF: 'multilayer',
            DIGITMATCH: 'all_digits',
            digits: { DIGITMATCH: [], DIGITDIFF: [] },
        });
        expect(evaluation.candidates.every(candidate => candidate.contract === 'DIGITEVEN')).toBe(true);
        expect(evaluation.candidates.length).toBeGreaterThan(0);
    });

    it('MODE 2 keeps the scan on the Even/Odd groups whatever else is pinned', () => {
        const data = sample(parityDigits(800, 0.8));
        // The fixed scope the analyser passes for parity, even when the
        // dashboard's own pins still hold Match/Differs barriers.
        const { evaluation } = evaluateLogicMarket(data, 'ALL', { DIGITEVEN: 'all', DIGITODD: 'all' }, {
            ...DEFAULT_LOGIC,
            DIGITDIFF: 'multilayer',
            DIGITMATCH: 'all_digits',
            digits: { DIGITMATCH: [4], DIGITDIFF: [7] },
        });
        const contracts = [...new Set(evaluation.candidates.map(candidate => candidate.contract))].sort();
        expect(contracts).toEqual(['DIGITEVEN', 'DIGITODD']);
        const even = evaluation.by_family.DIGITEVEN[0];
        expect(even.logic?.mode).toBe('parity');
        expect(even.logic?.validated).toBe(true);
        expect(even.target).toBeNull();
    });

});

describe('top-two Matches rule', () => {
    const topTwoDigits = (most: number, mostCount: number, second: number, secondCount: number): number[] => {
        const others = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(digit => digit !== most && digit !== second);
        const digits = [...Array(mostCount).fill(most), ...Array(secondCount).fill(second)];
        for (let index = 0; digits.length < 1000; index++) digits.push(others[index % others.length]);
        return digits;
    };
    const logic = {
        ...DEFAULT_LOGIC,
        DIGITDIFF: 'multilayer' as const,
        DIGITMATCH: 'top_two' as const,
        digits: { DIGITMATCH: [], DIGITDIFF: [] },
    };

    it('targets the second most appearing digit and gates on the most appearing digit', () => {
        const data = sample(topTwoDigits(3, 113, 8, 110));
        const { evaluation } = evaluateLogicMarket(data, 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
        const candidate = evaluation.by_family.DIGITMATCH[0];
        expect(candidate.target).toBe(8);
        expect(candidate.entry_digit).toBe(3);
        expect(candidate.suggested_duration).toBe(1);
        expect(candidate.logic?.mode).toBe('top_two');
        expect(candidate.logic?.validated).toBe(true);
        expect(candidate.logic?.entry.gate_digit).toBe(3);
        expect(candidate.probability).toBeCloseTo(0.11, 3);
    });

    it('rejects the rule when the gap exceeds 0.3 percentage points', () => {
        const data = sample(topTwoDigits(3, 114, 8, 110));
        const { evaluation } = evaluateLogicMarket(data, 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
        const candidate = evaluation.by_family.DIGITMATCH[0];
        expect(candidate.logic?.validated).toBe(false);
        expect(candidate.logic?.entry.armed).toBe(false);
    });

    it('waits while two digits tie for the most appearing position', () => {
        const data = sample(topTwoDigits(3, 113, 8, 113));
        const { evaluation } = evaluateLogicMarket(data, 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
        const candidate = evaluation.by_family.DIGITMATCH[0];
        expect(candidate.logic?.validated).toBe(false);
        expect(candidate.logic?.checks.join(' ')).toMatch(/tied at 11\.30%.*waits for the market to settle/i);
    });

    it('waits when the second most appearing digit is tied with the third', () => {
        const tied = [...Array(113).fill(3), ...Array(110).fill(8), ...Array(110).fill(9)];
        const rest = [0, 1, 2, 4, 5, 6, 7];
        for (let index = 0; tied.length < 1000; index++) tied.push(rest[index % rest.length]);
        const { evaluation } = evaluateLogicMarket(sample(tied), 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
        const candidate = evaluation.by_family.DIGITMATCH[0];
        expect(candidate.target).toBe(8);
        expect(candidate.entry_digit).toBe(3);
        expect(candidate.logic?.validated).toBe(false);
        expect(candidate.logic?.checks.join(' ')).toMatch(/Digits 8 and 9 are tied at 11\.00%/);
    });

    it('ignores the payout quote when the rule is valid', () => {
        const data = sample(topTwoDigits(3, 113, 8, 110));
        const { evaluation } = evaluateLogicMarket(data, 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
        const quoted = {
            ...evaluation.by_family.DIGITMATCH[0],
            priced: true,
            payout: 8.3,
            ask_price: 1,
            break_even: 0.12,
            expected_value: -0.0837,
            edge_q: 0.9,
        };
        const classified = classifyCandidate(quoted, evaluation.ensemble);
        expect(classified.tier).toBe('validated');
        const decision = buildDecision(classified, { no_signal: null, screened: 1 });
        expect(decision.action).toBe('TRADE');
        expect(decision.checks.find(check => check.key === 'probability')?.ok).toBe(true);
        expect(decision.checks.find(check => check.key === 'ev')?.ok).toBe(true);
    });

    it('blocks execution on demo until the top two digits settle', () => {
        const data = sample(topTwoDigits(3, 113, 8, 113));
        const { evaluation } = evaluateLogicMarket(data, 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
        const context = {
            balance: 1000,
            is_demo: true,
            signal_age_ms: 1000,
            sample_size: 1000,
            reliability: 0.6,
        };
        const tied = validateRisk(DEFAULT_RISK, evaluation.by_family.DIGITMATCH[0], context);
        expect(tied.ok).toBe(false);
        expect(tied.blocking.join(' ')).toMatch(/top two digits are not settled/i);

        const stable = sample(topTwoDigits(3, 113, 8, 110));
        const settled = evaluateLogicMarket(stable, 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
        const ok = validateRisk(DEFAULT_RISK, settled.evaluation.by_family.DIGITMATCH[0], context);
        expect(ok.blocking.join(' ')).not.toMatch(/payout|break-even|expected value/i);
        expect(ok.ok).toBe(true);
    });

    it('executes on a connected real account without any live switch', () => {
        const settled = evaluateLogicMarket(sample(topTwoDigits(3, 113, 8, 110)), 'DIGITMATCH', { DIGITMATCH: 'all' }, logic);
        const real = {
            balance: 1000,
            is_demo: false,
            signal_age_ms: 1000,
            sample_size: 1000,
            reliability: 0.6,
        };
        const check = validateRisk(DEFAULT_RISK, settled.evaluation.by_family.DIGITMATCH[0], real);
        expect(check.blocking.join(' ')).not.toMatch(/live|real-account/i);
        expect(check.ok).toBe(true);
    });
});

describe('parity exits', () => {
    it('exits Even when the recent window flips odd, and Odd when it flips even', () => {
        const flipped_odd = [...parityDigits(400, 0.9), ...parityDigits(200, 0.02)];
        expect(logicExit(flipped_odd, 'DIGITEVEN', null).exit).toBe(true);
        expect(logicExit(flipped_odd, 'DIGITODD', null).exit).toBe(false);

        const flipped_even = [...parityDigits(400, 0.1), ...parityDigits(200, 0.98)];
        expect(logicExit(flipped_even, 'DIGITODD', null).exit).toBe(true);
        expect(logicExit(flipped_even, 'DIGITEVEN', null).exit).toBe(false);
    });

    it('still accepts digit targets for barrier contracts', () => {
        expect(logicExit(parityDigits(300, 0.5), 'DIGITMATCH', 5).exit).toBe(false);
    });
});

const digitIr = (): StrategyIR => ({
    intent: 'build',
    raw: 'even odd bot',
    market: { symbol: 'R_100', market: 'synthetic_index', submarket: 'random_index' },
    contract: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITEVEN', purchaseList: 'DIGITEVEN' },
    stake: 1,
    duration: { value: 1, unit: 't' },
    indicators: [],
    analysis: [],
    capabilities: [],
    risk: {},
    modifications: [],
    missing: [],
    unsupported: [],
});

describe('journal digit logging', () => {
    it('builds a notify journal line with the live tick and last digit for digit bots', () => {
        const xml = strategyToXml(digitIr());
        expect(xml).toContain('type="text_join"');
        expect(xml).toContain('journal_text');
        expect(xml).toContain('type="notify"');
        expect(xml).toContain('type="last_digit"');
        expect(xml).toContain('type="tick"');
        expect(xml).toContain('Last digit:');
        expect(xml).toContain('NOTIFICATION_SOUND');
    });

    it('leaves non-digit bots without the journal logger', () => {
        const xml = strategyToXml({
            ...digitIr(),
            contract: { category: 'callput', tradeType: 'risefall', contractType: 'CALL', purchaseList: 'CALL' },
        });
        expect(xml).not.toContain('type="notify"');
        expect(xml).not.toContain('journal_text');
    });

    it('chains notify into the purchase instead of attaching two next blocks', () => {
        const xml = strategyToXml({
            ...digitIr(),
            capabilities: [{ slug: 'entry_digit', params: { condition: 'even', value: 0, scan: 'each_trade' } }],
        });
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);

        // Blockly throws "Next statement is already connected." when a block
        // carries two <next> children, which silently rolls the workspace back
        // to the stale bot while the analyser signal says otherwise.
        for (const block of Array.from(doc.getElementsByTagName('block'))) {
            const nexts = Array.from(block.children).filter(child => child.tagName === 'next');
            expect(nexts.length).toBeLessThanOrEqual(1);
        }

        const notify = Array.from(doc.getElementsByTagName('block')).find(
            block => block.getAttribute('type') === 'notify'
        );
        const notifyNext = notify?.children[notify.children.length - 1];
        expect(notifyNext?.tagName).toBe('next');
        expect(notifyNext?.getElementsByTagName('block')[0]?.getAttribute('type')).toBe('controls_if');
    });
});
