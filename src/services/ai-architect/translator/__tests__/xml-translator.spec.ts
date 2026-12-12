import { strategyToXml } from '../xml-translator';
import { validateXml } from '../../validation/validator';
import type { ContractRef, StrategyIR } from '../../types';

const market = { symbol: 'R_100', display: 'Volatility 100 Index', market: 'synthetic_index', submarket: 'random_index' };

function makeStrategy(overrides: Partial<StrategyIR> & { contract: ContractRef }): StrategyIR {
    return {
        intent: 'build',
        raw: '',
        market,
        stake: 1,
        duration: { value: 5, unit: 't' },
        indicators: [],
        analysis: [],
        capabilities: [],
        risk: {},
        modifications: [],
        missing: [],
        unsupported: [],
        ...overrides,
    };
}

function render(ir: StrategyIR): Document {
    return new DOMParser().parseFromString(strategyToXml(ir), 'application/xml');
}

function block(doc: Document, type: string): Element | undefined {
    return Array.from(doc.getElementsByTagName('block')).find(element => element.getAttribute('type') === type);
}

function fieldOf(element: Element | undefined, name: string): string {
    return Array.from(element?.children ?? []).find(child => child.localName === 'field' && child.getAttribute('name') === name)?.textContent ?? '';
}

function valueNumber(element: Element | undefined, input: string): string {
    const value = Array.from(element?.children ?? []).find(child => child.localName === 'value' && child.getAttribute('name') === input);
    const target =
        Array.from(value?.children ?? []).find(child => child.localName === 'block') ??
        Array.from(value?.children ?? []).find(child => child.localName === 'shadow');
    return fieldOf(target, 'NUM');
}

function valueBlock(element: Element | undefined, input: string): Element | undefined {
    const value = Array.from(element?.children ?? []).find(child => child.localName === 'value' && child.getAttribute('name') === input);
    return Array.from(value?.children ?? []).find(child => child.localName === 'block');
}

function seedOf(doc: Document, varName: string): Element | undefined {
    return Array.from(doc.querySelectorAll('block[type="variables_set"]')).find(element => fieldOf(element, 'VAR') === varName);
}

function seedNumber(doc: Document, varName: string): string {
    return valueNumber(seedOf(doc, varName), 'VALUE');
}

const higher: ContractRef = {
    category: 'callput',
    tradeType: 'higherlower',
    contractType: 'CALL',
    purchaseList: 'CALL',
    barrier: '+0.5',
};

describe('strategyToXml trade options', () => {
    it('emits a single offset barrier with its dropdown type', () => {
        const doc = render(makeStrategy({ contract: higher }));
        const options = block(doc, 'trade_definition_tradeoptions');
        const mutation = Array.from(options?.children ?? []).find(child => child.localName === 'mutation');
        expect(mutation?.getAttribute('has_first_barrier')).toBe('true');
        expect(mutation?.getAttribute('has_second_barrier')).toBe('false');
        expect(fieldOf(options, 'BARRIEROFFSETTYPE_LIST')).toBe('+');
        expect(valueNumber(options, 'BARRIEROFFSET')).toBe('0.5');
        expect(valueNumber(options, 'DURATION')).toBe('5');
    });

    it('emits two absolute barriers for an ends-between trade', () => {
        const contract: ContractRef = {
            category: 'inout',
            tradeType: 'endsinout',
            contractType: 'EXPIRYRANGE',
            purchaseList: 'EXPIRYRANGE',
            barrier: '1234',
            secondBarrier: '1236',
        };
        const doc = render(makeStrategy({ contract, duration: { value: 3, unit: 'm' } }));
        const options = block(doc, 'trade_definition_tradeoptions');
        const mutation = Array.from(options?.children ?? []).find(child => child.localName === 'mutation');
        expect(mutation?.getAttribute('has_first_barrier')).toBe('true');
        expect(mutation?.getAttribute('has_second_barrier')).toBe('true');
        expect(fieldOf(options, 'BARRIEROFFSETTYPE_LIST')).toBe('absolute');
        expect(fieldOf(options, 'SECONDBARRIEROFFSETTYPE_LIST')).toBe('absolute');
        expect(valueNumber(options, 'BARRIEROFFSET')).toBe('1234');
        expect(valueNumber(options, 'SECONDBARRIEROFFSET')).toBe('1236');
        expect(mutation?.getAttribute('has_prediction')).toBe('false');
    });

    it('keeps prediction for digit and tick contracts, read from the seeded variable', () => {
        const contract: ContractRef = {
            category: 'digits', tradeType: 'matchesdiffers', contractType: 'DIGITMATCH', purchaseList: 'DIGITMATCH', prediction: 7,
        };
        const doc = render(makeStrategy({ contract }));
        const options = block(doc, 'trade_definition_tradeoptions');
        const mutation = Array.from(options?.children ?? []).find(child => child.localName === 'mutation');
        expect(mutation?.getAttribute('has_prediction')).toBe('true');
        // PREDICTION is the seeded variable, not a literal: changing the digit in
        // "Run once at start" updates every consumer.
        expect(fieldOf(valueBlock(options, 'PREDICTION'), 'VAR')).toBe('prediction');
        expect(seedNumber(doc, 'prediction')).toBe('7');
    });

    it('composes multiplier options without a duration', () => {
        const contract: ContractRef = {
            category: 'multiplier', tradeType: 'multiplier', contractType: 'MULTUP', purchaseList: 'MULTUP',
            multiplier: 100, takeProfit: 50, stopLoss: 20,
        };
        const doc = render(makeStrategy({ contract, duration: undefined }));
        const options = block(doc, 'trade_definition_multiplier');
        expect(options).toBeDefined();
        expect(fieldOf(options, 'MULTIPLIERTYPE_LIST')).toBe('100');
        expect(valueNumber(options, 'AMOUNT')).toBe('1');
        expect(block(doc, 'trade_definition_tradeoptions')).toBeUndefined();

        const takeProfit = block(doc, 'multiplier_take_profit');
        const stopLoss = block(doc, 'multiplier_stop_loss');
        expect(valueNumber(takeProfit, 'AMOUNT')).toBe('50');
        expect(valueNumber(stopLoss, 'AMOUNT')).toBe('20');
        const statement = Array.from(options!.children).find(child => child.localName === 'statement' && child.getAttribute('name') === 'MULTIPLIER_PARAMS');
        expect(statement).toBeDefined();
    });

    it('composes accumulator options with a fractional growth rate and take profit', () => {
        const contract: ContractRef = {
            category: 'accumulator', tradeType: 'accumulator', contractType: 'ACCU', purchaseList: 'ACCU',
            growthRate: 3, takeProfit: 25,
        };
        const doc = render(makeStrategy({ contract, duration: undefined }));
        const options = block(doc, 'trade_definition_accumulator');
        expect(options).toBeDefined();
        expect(fieldOf(options, 'GROWTHRATE_LIST')).toBe('0.03');
        const takeProfit = block(doc, 'accumulator_take_profit');
        expect(valueNumber(takeProfit, 'AMOUNT')).toBe('25');
    });

    it('buys hedge twins together through the dual purchase block', () => {
        const doc = render(makeStrategy({
            contract: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITEVEN', purchaseList: 'DIGITEVEN' },
            hedge: { counterpart: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITODD', purchaseList: 'DIGITODD' } },
        }));
        const dual = block(doc, 'ai_dual_purchase');
        expect(dual).toBeDefined();
        expect(fieldOf(dual, 'CONTRACT_A')).toBe('DIGITEVEN');
        expect(fieldOf(dual, 'CONTRACT_B')).toBe('DIGITODD');
        expect(fieldOf(dual, 'SPLIT')).toBe('50');
        expect(block(doc, 'purchase')).toBeUndefined();
    });

    it('drives the bulk copy count from a seeded variable', () => {
        const doc = render(makeStrategy({
            contract: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER', prediction: 7 },
            capabilities: [{ slug: 'bulk_purchase', params: { count: 4 } }],
        }));
        const bulk = block(doc, 'ai_bulk_purchase');
        expect(bulk).toBeDefined();
        expect(fieldOf(bulk, 'CONTRACT')).toBe('DIGITUNDER');
        // The bulk digit stays blank so the block inherits the prediction,
        // which is the single input point for the AI's digit.
        expect(fieldOf(bulk, 'DIGIT')).toBe('');
        // The trade options prediction must be the same digit the bulk block buys.
        expect(fieldOf(valueBlock(block(doc, 'trade_definition_tradeoptions'), 'PREDICTION'), 'VAR')).toBe('prediction');
        expect(seedNumber(doc, 'prediction')).toBe('7');

        const countValue = Array.from(bulk!.children).find(child => child.localName === 'value' && child.getAttribute('name') === 'COUNT_VAR');
        const countGet = Array.from(countValue?.children ?? []).find(child => child.localName === 'block');
        expect(fieldOf(countGet, 'VAR')).toBe('bulk_count');

        expect(seedNumber(doc, 'bulk_count')).toBe('4');
        expect(block(doc, 'purchase')).toBeUndefined();
    });

    it('wraps the bulk purchase in a digit-pattern entry gate', () => {
        const doc = render(makeStrategy({
            contract: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER', prediction: 7 },
            capabilities: [
                {
                    slug: 'entry_digit_pattern',
                    params: { ticks: 3, under: 2, above: 1, threshold: 7, mode: 'at_least', scan: 'each_trade' },
                },
                { slug: 'bulk_purchase', params: { count: 4, contract: 'DIGITUNDER', digit: 7 } },
            ],
        }));
        const gate = block(doc, 'ai_entry_digit_pattern');
        expect(gate).toBeDefined();
        expect(fieldOf(gate, 'TICKS')).toBe('3');
        expect(fieldOf(gate, 'UNDER')).toBe('2');
        expect(fieldOf(gate, 'ABOVE')).toBe('1');
        expect(fieldOf(gate, 'THRESHOLD')).toBe('7');
        expect(fieldOf(gate, 'MODE')).toBe('at_least');
        // The threshold follows the seeded prediction so the digit is changed once.
        expect(fieldOf(valueBlock(gate, 'THRESHOLD_VAR'), 'VAR')).toBe('prediction');

        const controlsIfs = Array.from(doc.getElementsByTagName('block')).filter(
            element => element.getAttribute('type') === 'controls_if'
        );
        const gateIf = controlsIfs.find(element => {
            const ifValue = Array.from(element.children).find(child => child.localName === 'value' && child.getAttribute('name') === 'IF0');
            return Array.from(ifValue?.children ?? []).some(child => child.getAttribute('type') === 'ai_entry_digit_pattern');
        });
        expect(gateIf).toBeDefined();
        const doStatement = Array.from(gateIf!.children).find(child => child.localName === 'statement' && child.getAttribute('name') === 'DO0');
        expect(Array.from(doStatement?.children ?? []).some(child => child.getAttribute('type') === 'ai_bulk_purchase')).toBe(true);

        const bulk = block(doc, 'ai_bulk_purchase');
        const countValue = Array.from(bulk!.children).find(child => child.localName === 'value' && child.getAttribute('name') === 'COUNT_VAR');
        const countGet = Array.from(countValue?.children ?? []).find(child => child.localName === 'block');
        expect(fieldOf(countGet, 'VAR')).toBe('bulk_count');
    });
});

describe('single-source run-once wiring', () => {
    const digit: ContractRef = {
        category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER', prediction: 7,
    };

    it('seeds base_stake once and resets the stake variable to it', () => {
        const doc = render(makeStrategy({
            contract: digit,
            stake: 2,
            martingale: { factor: 2 },
            capabilities: [{ slug: 'bulk_purchase', params: { count: 4 } }],
        }));
        expect(seedNumber(doc, 'base_stake')).toBe('2');
        // stake is seeded from the base_stake variable, not a second literal.
        expect(fieldOf(valueBlock(seedOf(doc, 'stake'), 'VALUE'), 'VAR')).toBe('base_stake');
        // The win branch (and the initialization) both reset stake ← base_stake.
        const resets = Array.from(doc.querySelectorAll('block[type="variables_set"]')).filter(
            element => fieldOf(element, 'VAR') === 'stake' && fieldOf(valueBlock(element, 'VALUE'), 'VAR') === 'base_stake'
        );
        expect(resets.length).toBe(2);
    });

    it('wires a native over/under entry digit gate to the prediction', () => {
        const doc = render(makeStrategy({
            contract: digit,
            capabilities: [{ slug: 'entry_digit', params: { condition: 'under', value: 7, scan: 'each_trade' } }],
        }));
        const compares = Array.from(doc.querySelectorAll('block[type="logic_compare"]')).filter(
            element => fieldOf(element, 'OP') === 'LT'
        );
        expect(compares.some(element => fieldOf(valueBlock(element, 'B'), 'VAR') === 'prediction')).toBe(true);
    });

    it('wires a one-shot entry digit block to the prediction', () => {
        const doc = render(makeStrategy({
            contract: digit,
            capabilities: [{ slug: 'entry_digit', params: { condition: 'under', value: 7, scan: 'once' } }],
        }));
        const gate = block(doc, 'ai_entry_digit');
        expect(gate).toBeDefined();
        expect(fieldOf(valueBlock(gate, 'VALUE_VAR'), 'VAR')).toBe('prediction');
        expect(seedNumber(doc, 'prediction')).toBe('7');
    });
});

describe('generated xml round-trips through the structural validator', () => {
    // jsdom has no Blockly instance; register exactly the types the XML emits so
    // validateXml skips its unknown-block scan and checks structure and settings.
    function stubRegistry(xml: string) {
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        const types = Array.from(doc.querySelectorAll('block, shadow'))
            .map(node => node.getAttribute('type'))
            .filter((type): type is string => Boolean(type));
        (window as any).Blockly = { Blocks: Object.fromEntries(types.map(type => [type, {}])) };
    }

    const cases: Array<[string, StrategyIR]> = [
        ['offset barrier', makeStrategy({ contract: higher })],
        ['two absolute barriers', makeStrategy({
            contract: {
                category: 'inout', tradeType: 'endsinout', contractType: 'EXPIRYRANGE', purchaseList: 'EXPIRYRANGE',
                barrier: '1234', secondBarrier: '1236',
            },
            duration: { value: 3, unit: 'm' },
        })],
        ['prediction', makeStrategy({
            contract: { category: 'digits', tradeType: 'matchesdiffers', contractType: 'DIGITMATCH', purchaseList: 'DIGITMATCH', prediction: 7 },
        })],
        ['multiplier', makeStrategy({
            contract: { category: 'multiplier', tradeType: 'multiplier', contractType: 'MULTUP', purchaseList: 'MULTUP', multiplier: 100, takeProfit: 50, stopLoss: 20 },
            duration: undefined,
        })],
        ['accumulator', makeStrategy({
            contract: { category: 'accumulator', tradeType: 'accumulator', contractType: 'ACCU', purchaseList: 'ACCU', growthRate: 3, takeProfit: 25 },
            duration: undefined,
        })],
        ['hedge twins', makeStrategy({
            contract: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITEVEN', purchaseList: 'DIGITEVEN' },
            hedge: { counterpart: { category: 'digits', tradeType: 'evenodd', contractType: 'DIGITODD', purchaseList: 'DIGITODD' } },
        })],
        ['bulk count variable', makeStrategy({
            contract: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER', prediction: 7 },
            capabilities: [{ slug: 'bulk_purchase', params: { count: 4 } }],
        })],
        ['digit pattern gate + bulk', makeStrategy({
            contract: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER', prediction: 7 },
            capabilities: [
                {
                    slug: 'entry_digit_pattern',
                    params: { ticks: 3, under: 2, above: 1, threshold: 7, mode: 'at_least', scan: 'each_trade' },
                },
                { slug: 'bulk_purchase', params: { count: 4, contract: 'DIGITUNDER', digit: 7 } },
            ],
        })],
        ['full scaffold', makeStrategy({
            contract: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER', prediction: 7 },
            stake: 2,
            martingale: { factor: 2 },
            risk: { takeProfit: 10, stopLoss: 10 },
            capabilities: [
                {
                    slug: 'entry_digit_pattern',
                    params: { ticks: 3, under: 2, above: 1, threshold: 7, mode: 'at_least', scan: 'each_trade' },
                },
                { slug: 'bulk_purchase', params: { count: 4, contract: 'DIGITUNDER', digit: 7 } },
            ],
        })],
    ];

    it.each(cases)('%s', (_label, ir) => {
        const xml = strategyToXml(ir);
        stubRegistry(xml);
        const report = validateXml(xml);
        const errors = report.issues.filter(issue => issue.severity === 'error');
        expect(errors).toEqual([]);
    });

    it('rejects a bulk bot whose trade options prediction diverges from an explicit digit', () => {
        const ir = makeStrategy({
            contract: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER', prediction: 7 },
            capabilities: [{ slug: 'bulk_purchase', params: { count: 4 } }],
        });
        const doc = render(ir);
        const digitField = Array.from(block(doc, 'ai_bulk_purchase')!.children).find(
            child => child.localName === 'field' && child.getAttribute('name') === 'DIGIT'
        );
        digitField!.textContent = '6';
        const xml = new XMLSerializer().serializeToString(doc);
        stubRegistry(xml);
        const report = validateXml(xml);
        expect(report.issues.some(issue => /PREDICTION \(7\) must match the bulk purchase digit \(6\)/.test(issue.message))).toBe(true);
    });

    it('rejects a blank bulk digit when the trade options carry no prediction', () => {
        const ir = makeStrategy({
            contract: { category: 'digits', tradeType: 'overunder', contractType: 'DIGITUNDER', purchaseList: 'DIGITUNDER', prediction: 7 },
            capabilities: [{ slug: 'bulk_purchase', params: { count: 4 } }],
        });
        const xml = new XMLSerializer()
            .serializeToString(render(ir))
            .replace(/\s*<value name="PREDICTION">[\s\S]*?<\/value>/, '');
        stubRegistry(xml);
        const report = validateXml(xml);
        expect(
            report.issues.some(issue => /Trade options must set PREDICTION: the blank bulk digit inherits it/.test(issue.message))
        ).toBe(true);
    });
});
