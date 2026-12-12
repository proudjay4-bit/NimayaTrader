import { DEFAULT_RISK, recoveryStake, type RiskSettings } from '@/services/digit-analyser/risk';
import { signalInstruction, instructionMismatches, type ArchitectSignalInput } from '@/services/digit-analyser/architect-sync';
import { strategyToXml } from '@/services/ai-architect/translator/xml-translator';
import type { StrategyIR } from '@/services/ai-architect/types';

const risk = (patch: Partial<RiskSettings> = {}): RiskSettings => ({ ...DEFAULT_RISK, ...patch });

const digitIr = (patch: Partial<StrategyIR> = {}): StrategyIR => ({
    intent: 'build',
    raw: 'matches bot',
    market: { symbol: 'R_10', market: 'synthetic_index', submarket: 'random_index' },
    contract: { category: 'digits', tradeType: 'matchdiff', contractType: 'DIGITMATCH', purchaseList: 'DIGITMATCH', prediction: 7 },
    stake: 3.5,
    duration: { value: 5, unit: 't' },
    martingale: { factor: 2 },
    indicators: [],
    analysis: [],
    capabilities: [],
    risk: { takeProfit: 10, stopLoss: 10, maxRuns: 50 },
    modifications: [],
    missing: [],
    unsupported: [],
    ...patch,
});

const fieldValue = (block: Element, name: string): string | null =>
    Array.from(block.children).find(child => child.tagName === 'field' && child.getAttribute('name') === name)?.textContent ?? null;

const seedsOf = (doc: Document, name: string): Element[] =>
    Array.from(doc.getElementsByTagName('block')).filter(
        block => block.getAttribute('type') === 'variables_set' && fieldValue(block, 'VAR') === name
    );

const seededNumber = (block: Element): string | null => {
    const value = Array.from(block.children).find(child => child.tagName === 'value');
    const num = value ? Array.from(value.getElementsByTagName('field')).find(field => field.getAttribute('name') === 'NUM') : null;
    return num?.textContent ?? null;
};

const seededFromVar = (block: Element): string | null => {
    const get = Array.from(block.getElementsByTagName('block')).find(block => block.getAttribute('type') === 'variables_get');
    return get ? fieldValue(get, 'VAR') : null;
};

const parse = (xml: string): Document => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    return doc;
};

describe('recovery stake after a losing streak', () => {
    it('multiplies on the first loss when the delay is 1', () => {
        const settings = risk({ stake: 3.5, martingale: 2, martingale_after_losses: 1 });
        expect(recoveryStake(settings, 1)).toBe(7);
        expect(recoveryStake(settings, 2)).toBe(14);
        expect(recoveryStake(settings, 0)).toBe(3.5);
    });

    it('waits for the configured delay before the first multiplication', () => {
        const settings = risk({ stake: 2, martingale: 3, martingale_after_losses: 3 });
        expect(recoveryStake(settings, 2)).toBe(2);
        expect(recoveryStake(settings, 3)).toBe(6);
        expect(recoveryStake(settings, 4)).toBe(18);
    });

    it('never escalates when martingale is off', () => {
        expect(recoveryStake(risk({ stake: 5, martingale: 1 }), 6)).toBe(5);
    });
});

describe('carrying the streak into a rebuilt bot', () => {
    it('seeds the stake and loss counter from the live session', () => {
        const doc = parse(strategyToXml(digitIr({ carry: { stake: 14, losses: 2 } })));
        const stake = seedsOf(doc, 'stake')[0];
        expect(seededNumber(stake)).toBe('14');
        expect(seededFromVar(stake)).toBeNull();
        // The base stake stays the real base so a win resets to it.
        expect(seededNumber(seedsOf(doc, 'base_stake')[0])).toBe('3.5');
        expect(seededNumber(seedsOf(doc, 'losses')[0])).toBe('2');
    });

    it('keeps the base stake seeding when nothing is carried', () => {
        const doc = parse(strategyToXml(digitIr()));
        expect(seededFromVar(seedsOf(doc, 'stake')[0])).toBe('base_stake');
        expect(seededNumber(seedsOf(doc, 'losses')[0])).toBe('0');
    });

    it('still resets the stake to the base stake after a win', () => {
        const doc = parse(strategyToXml(digitIr({ carry: { stake: 14, losses: 2 } })));
        const resets = seedsOf(doc, 'stake').filter(seed => seededFromVar(seed) === 'base_stake');
        expect(resets.length).toBe(1);
    });

    it('ignores a carry without classic martingale', () => {
        const xml = strategyToXml(digitIr({ martingale: undefined, carry: { stake: 14, losses: 2 } }));
        expect(xml).not.toContain('base_stake');
        expect(xml).not.toContain('>martingale<');
    });
});

describe('analyser signal with a carried streak', () => {
    const input = (patch: Partial<ArchitectSignalInput> = {}): ArchitectSignalInput => ({
        symbol: 'R_10',
        market: { display: 'Volatility 10 Index', symbol: 'R_10', market: 'synthetic_index', submarket: 'random_index' },
        contract: 'DIGITMATCH',
        target: 7,
        label: 'Matches 7',
        stake: 3.5,
        bulk_trades: 1,
        duration_ticks: 5,
        max_runs: 50,
        stop_loss: 10,
        take_profit: 10,
        martingale: 2,
        martingale_after_losses: 1,
        probability: 0.12,
        probability_low: 0.1,
        quality: 'validated',
        baseline: 1000,
        agreement: 0.8,
        entry_digit: null,
        entry_scan: 'each_trade',
        autorun: true,
        may_stop_running: false,
        ...patch,
    });

    it('keeps the instruction identical when recovery state is carried', () => {
        expect(signalInstruction(input({ carry_stake: 7, carry_losses: 1 }))).toBe(signalInstruction(input()));
    });

    it('round-trips a market outside the text lexicon', () => {
        const signal = input({
            symbol: 'RDBULL',
            market: { display: 'Bull Market Index', symbol: 'RDBULL', market: 'indices', submarket: 'random_index' },
        });
        expect(instructionMismatches(signal, signalInstruction(signal))).toEqual([]);
    });
});
