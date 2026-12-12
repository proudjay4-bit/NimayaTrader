import { parseStrategy } from '../parser';

describe('hedge and contract setting extraction', () => {
    it('detects both even and odd as a twin hedge', () => {
        const ir = parseStrategy('build a bot that buys both even and odd on volatility 100 index stake 1 duration 5 ticks');
        expect(ir.intent).toBe('build');
        expect(ir.contract?.purchaseList).toBe('DIGITEVEN');
        expect(ir.hedge?.counterpart.purchaseList).toBe('DIGITODD');
        expect(ir.missing).not.toEqual(expect.arrayContaining([expect.stringContaining('digit')]));
    });

    it('detects higher and lower twins and keeps their barriers', () => {
        const ir = parseStrategy(
            'build a bot that buys both higher and lower with barriers +0.5 and -0.5 on volatility 100 index stake 1 duration 5 ticks'
        );
        expect(ir.hedge).toBeDefined();
        expect([ir.contract?.purchaseList, ir.hedge?.counterpart.purchaseList].sort()).toEqual(['CALL', 'PUT']);
        expect(ir.contract?.barrier).toMatch(/^[+-]?[\d.]+$/);
    });

    it('asks for the multiplier value when a multiplier bot has none', () => {
        const ir = parseStrategy('build a multiplier bot on volatility 100 index stake 1');
        expect(ir.contract?.tradeType).toBe('multiplier');
        expect(ir.contract?.multiplier).toBeUndefined();
        expect(ir.missing.join(' ')).toMatch(/multiplier/i);
    });

    it('reads the multiplier value and never asks for a duration', () => {
        const ir = parseStrategy('build a multiplier 500 bot on volatility 100 index stake 1');
        expect(ir.contract?.multiplier).toBe(500);
        expect(ir.missing.join(' ')).not.toMatch(/duration/i);
    });

    it('reads the accumulator growth rate', () => {
        const ir = parseStrategy('build an accumulator bot with growth rate 3% on volatility 100 index stake 1');
        expect(ir.contract?.tradeType).toBe('accumulator');
        expect(ir.contract?.growthRate).toBe(3);
        expect(ir.missing.join(' ')).not.toMatch(/growth rate/i);
    });

    it('parses an Under 7 bulk bot with identical trades per cycle', () => {
        const ir = parseStrategy(
            'build an under 7 bulk bot on volatility 25 (1s) index: stake 10, martingale 2, prediction 7, buy 4 identical under contracts per cycle, take profit 100'
        );
        expect(ir.intent).toBe('build');
        expect(ir.market?.symbol).toBe('1HZ25V');
        expect(ir.contract?.purchaseList).toBe('DIGITUNDER');
        expect(ir.contract?.prediction).toBe(7);
        expect(ir.stake).toBe(10);
        expect(ir.martingale?.factor).toBe(2);
        expect(ir.risk.takeProfit).toBe(100);
        const bulk = ir.capabilities.find(cap => cap.slug === 'bulk_purchase');
        expect(bulk).toBeDefined();
        expect(bulk?.params.count).toBe(4);
        expect(bulk?.params.contract).toBe('DIGITUNDER');
    });

    it('waits for a digit pattern gate then bulk buys the Under contract', () => {
        const ir = parseStrategy(
            'make it that the bot that waits for 2 digits under 7 and 1 above and takes multiple identical under 7 trades simultaneously (configurable count).'
        );
        expect(ir.intent).toBe('build');
        expect(ir.hedge).toBeUndefined();
        expect(ir.contract?.purchaseList).toBe('DIGITUNDER');
        expect(ir.contract?.prediction).toBe(7);
        const gate = ir.capabilities.find(cap => cap.slug === 'entry_digit_pattern');
        expect(gate).toBeDefined();
        expect(gate?.params).toMatchObject({
            ticks: 3,
            under: 2,
            above: 1,
            threshold: 7,
            mode: 'at_least',
            scan: 'each_trade',
        });
        const bulk = ir.capabilities.find(cap => cap.slug === 'bulk_purchase');
        expect(bulk).toBeDefined();
        expect(bulk?.params.count).toBe(4);
        expect(bulk?.params.contract).toBe('DIGITUNDER');
        expect(bulk?.params.digit).toBe(7);
    });
});
