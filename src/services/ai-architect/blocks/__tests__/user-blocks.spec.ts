import { parseLogicRule } from '../user-blocks';

describe('user logic block parsing', () => {
    it('reads a single-digit equality rule', () => {
        expect(parseLogicRule('register a block for when the last digit is 7')).toEqual({
            kind: 'digit_equals',
            value: 7,
            streak: 1,
        });
    });

    it('reads a consecutive-parity streak', () => {
        expect(parseLogicRule('a block for 3 consecutive even digits')).toEqual({
            kind: 'parity',
            parity: 'even',
            streak: 3,
        });
    });

    it('reads a relative parity streak', () => {
        expect(parseLogicRule('last 4 digits are odd')).toEqual({ kind: 'parity', parity: 'odd', streak: 4 });
    });

    it('reads digit over and under rules', () => {
        expect(parseLogicRule('when the digit is over 5')).toEqual({ kind: 'digit_over', value: 5, streak: 1 });
        expect(parseLogicRule('when the digit is under 2')).toEqual({ kind: 'digit_under', value: 2, streak: 1 });
    });

    it('reads trend streaks', () => {
        expect(parseLogicRule('a block for 4 rising ticks')).toEqual({ kind: 'streak_trend', trend: 'rise', streak: 4 });
        expect(parseLogicRule('5 falling ticks in a row')).toEqual({ kind: 'streak_trend', trend: 'fall', streak: 5 });
    });

    it('reads money and run thresholds', () => {
        expect(parseLogicRule('a block for profit at least 5')).toEqual({ kind: 'profit_at_least', value: 5 });
        expect(parseLogicRule('a block for at least 10 runs')).toEqual({ kind: 'runs_at_least', value: 10 });
        expect(parseLogicRule('a block for balance below 20')).toEqual({ kind: 'balance_below', value: 20 });
        expect(parseLogicRule('balance above 100')).toEqual({ kind: 'balance_at_least', value: 100 });
    });

    it('returns null for rules it cannot express', () => {
        expect(parseLogicRule('a block that uses RSI crossing 70')).toBeNull();
    });
});
