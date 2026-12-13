import { instructionMismatches, signalInstruction, type ArchitectSignalInput } from '../architect-sync';

const signal = (overrides: Partial<ArchitectSignalInput> = {}): ArchitectSignalInput => ({
    symbol: '1HZ75V',
    market: {
        symbol: '1HZ75V',
        display: 'Volatility 75 (1s) Index',
        market: 'synthetic_index',
        submarket: 'random_index',
    },
    contract: 'DIGITEVEN',
    target: null,
    label: 'Even',
    stake: 0.35,
    duration_ticks: 1,
    bulk_trades: 1,
    max_runs: 5,
    stop_loss: 10,
    take_profit: 5,
    martingale: 0,
    martingale_after_losses: 0,
    probability: 0.53,
    probability_low: 0.52,
    quality: 'strong',
    baseline: 1000,
    agreement: 0.9,
    entry_digit: 2,
    entry_scan: 'each_trade',
    autorun: false,
    may_stop_running: false,
    ...overrides,
});

describe('signal instruction fidelity', () => {
    it('round-trips an Even signal with its entry digit', () => {
        const input = signal();
        expect(instructionMismatches(input, signalInstruction(input))).toEqual([]);
    });

    it.each(['DIGITODD', 'DIGITEVEN'] as const)('round-trips the %s contract', contract => {
        const input = signal({ contract, label: contract });
        expect(instructionMismatches(input, signalInstruction(input))).toEqual([]);
    });

    it.each([
        ['DIGITOVER', 2],
        ['DIGITUNDER', 7],
        ['DIGITMATCH', 4],
        ['DIGITDIFF', 9],
    ] as const)('round-trips %s with prediction %d', (contract, target) => {
        const input = signal({ contract, target });
        expect(instructionMismatches(input, signalInstruction(input))).toEqual([]);
    });

    it('round-trips a one-shot entry scan', () => {
        const input = signal({ entry_scan: 'once' });
        expect(instructionMismatches(input, signalInstruction(input))).toEqual([]);
    });

    it('round-trips the top-two Matches rule with a separate entry gate', () => {
        const input = signal({
            contract: 'DIGITMATCH',
            target: 3,
            label: 'Matches 3',
            entry_digit: 2,
            entry_scan: 'once',
            duration_ticks: 1,
        });
        const instruction = signalInstruction(input);
        expect(instruction).toContain('prediction 3');
        expect(instruction).toContain('entry digit equals 2');
        expect(instruction).toContain('duration 1 tick');
        expect(instructionMismatches(input, instruction)).toEqual([]);
    });

    it('round-trips martingale with its loss delay', () => {
        const input = signal({ martingale: 2.1, martingale_after_losses: 3 });
        expect(instructionMismatches(input, signalInstruction(input))).toEqual([]);
    });

    it.each(['RESETCALL', 'RESETPUT'] as const)('round-trips a %s bot without a digit analysis clause', contract => {
        const input = signal({
            contract,
            target: null,
            label: contract === 'RESETCALL' ? 'Reset Call' : 'Reset Put',
            duration_ticks: 5,
            entry_digit: null,
            entry_scan: undefined,
            martingale: 2,
            martingale_after_losses: 1,
        });
        const instruction = signalInstruction(input);
        expect(instruction).toContain('duration 5 ticks');
        expect(instruction).not.toContain('digit frequency');
        expect(instructionMismatches(input, instruction)).toEqual([]);
    });

    it.each([
        ['M1', 'mode one'],
        ['M2', 'mode two'],
    ] as const)('round-trips the %s entry gate', (mode, phrase) => {
        const input = signal({ contract: 'DIGITOVER', target: 2, label: 'Over 2', entry_digit: null, entry_over2: mode });
        const instruction = signalInstruction(input);
        expect(instruction).toContain(`entry gate Over 2 ${phrase}`);
        expect(instruction).toContain('scan each trade');
        expect(instructionMismatches(input, instruction)).toEqual([]);
    });

    it.each([
        [2, 'runs 2'],
        [1, 'runs 1'],
    ] as const)('round-trips the mode three gate with %i run(s)', (runs, phrase) => {
        const input = signal({
            contract: 'DIGITOVER',
            target: 2,
            label: 'Over 2',
            entry_digit: null,
            entry_over2: 'M3',
            entry_over2_runs: runs,
        });
        const instruction = signalInstruction(input);
        expect(instruction).toContain(`entry gate Over 2 mode three, ${phrase}`);
        expect(instruction).toContain('scan each trade');
        expect(instructionMismatches(input, instruction)).toEqual([]);
    });

    it('reports a mode three run-plan mismatch', () => {
        const input = signal({
            contract: 'DIGITOVER',
            target: 2,
            label: 'Over 2',
            entry_digit: null,
            entry_over2: 'M3',
            entry_over2_runs: 2,
        });
        const wrong = signalInstruction(
            signal({
                contract: 'DIGITOVER',
                target: 2,
                label: 'Over 2',
                entry_digit: null,
                entry_over2: 'M3',
                entry_over2_runs: 1,
            })
        );
        expect(instructionMismatches(input, wrong).join(' ')).toContain('Over 2 runs');
    });

    it('reports a missing Over 2 entry gate', () => {
        const input = signal({ contract: 'DIGITOVER', target: 2, label: 'Over 2', entry_digit: null, entry_over2: 'M2' });
        const plain = signalInstruction(signal({ contract: 'DIGITOVER', target: 2, label: 'Over 2', entry_digit: null }));
        expect(instructionMismatches(input, plain).join(' ')).toContain('Over 2 entry gate');
    });

    it('round-trips bulk purchases', () => {
        const input = signal({ stake: 4, bulk_trades: 4 });
        expect(instructionMismatches(input, signalInstruction(input))).toEqual([]);
    });

    it('reports a contract mismatch instead of trusting the instruction', () => {
        const even = signal();
        const under = signal({ contract: 'DIGITUNDER', target: 3, label: 'Under' });
        const issues = instructionMismatches(even, signalInstruction(under));
        expect(issues.join(' ')).toContain('Contract');
    });

    it('reports an entry-digit mismatch', () => {
        const input = signal({ entry_digit: 6 });
        const wrong = signalInstruction(signal({ entry_digit: 2 }));
        const issues = instructionMismatches(input, wrong);
        expect(issues.join(' ')).toContain('Entry digit');
    });
});
