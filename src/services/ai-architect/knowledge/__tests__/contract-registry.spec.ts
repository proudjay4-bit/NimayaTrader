import {
    CONTRACT_REGISTRY,
    describeContractRegistry,
    findContractByText,
    getContractKnowledge,
} from '../registries';
import { CONTRACT_OPTIONS } from '../../blocks/contract-options';

describe('contract knowledge registry', () => {
    it('covers every contract code offered by the multi-contract blocks', () => {
        const known = new Set(CONTRACT_REGISTRY.map(entry => entry.code));
        for (const option of CONTRACT_OPTIONS) {
            expect(known.has(option.value)).toBe(true);
        }
    });

    it('documents even and odd as contract types that need no barrier digit', () => {
        const even = getContractKnowledge('DIGITEVEN');
        const odd = getContractKnowledge('DIGITODD');
        expect(even).toMatchObject({ label: 'Even', category: 'digits', tradeType: 'evenodd', needs: 'nothing' });
        expect(odd).toMatchObject({ label: 'Odd', category: 'digits', tradeType: 'evenodd', needs: 'nothing' });
        expect(even?.mechanics).toContain('0, 2, 4, 6 or 8');
        expect(odd?.mechanics).toContain('1, 3, 5, 7 or 9');
        expect(even?.notes?.toLowerCase()).toContain('entry condition');
    });

    it('requires a digit for matches/differs/over/under and barriers for touch/in-out', () => {
        for (const id of ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER']) {
            expect(getContractKnowledge(id)?.needs).toBe('a digit');
        }
        expect(getContractKnowledge('ONETOUCH')?.needs).toBe('a barrier');
        expect(getContractKnowledge('EXPIRYRANGE')?.needs).toBe('two barriers');
        expect(getContractKnowledge('RANGE')?.needs).toBe('two barriers');
    });

    it('every entry explains mechanics, requirements and duration', () => {
        for (const entry of CONTRACT_REGISTRY) {
            expect(entry.mechanics.length).toBeGreaterThan(20);
            expect(entry.requirement.length).toBeGreaterThan(10);
            expect(entry.duration.length).toBeGreaterThan(5);
        }
    });

    it('resolves free-text questions to the right contract', () => {
        expect(findContractByText('explain the even contract')?.id).toBe('DIGITEVEN');
        expect(findContractByText('how does the touch contract work')?.id).toBe('ONETOUCH');
        expect(findContractByText('how does no touch work')?.id).toBe('NOTOUCH');
        expect(findContractByText('what does differs need')?.id).toBe('DIGITDIFF');
        expect(findContractByText('explain the multiplier contract')?.id).toBe('MULTIPLIER');
    });

    it('resolves labels and codes through getContractKnowledge', () => {
        expect(getContractKnowledge('even')?.id).toBe('DIGITEVEN');
        expect(getContractKnowledge('DIGITUNDER')?.label).toBe('Under');
        expect(getContractKnowledge('Higher')?.code).toBe('CALL');
    });

    it('describes the full catalogue with families and support status', () => {
        const text = describeContractRegistry();
        expect(text).toContain(`Contract types: ${CONTRACT_REGISTRY.length}`);
        expect(text).toContain('Even [DIGITEVEN]');
        expect(text).toContain('Multipliers');
        expect(text).toContain('explain the Even contract');
    });
});
