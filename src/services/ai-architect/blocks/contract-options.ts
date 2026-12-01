export type ContractParamKind = 'digit' | 'barrier' | 'range' | 'prediction' | 'none';
 
export interface ContractOption {
    label: string;
    value: string;
    param: ContractParamKind;
    min?: number;
    max?: number;
}
 
// Contract codes accepted by the multi-contract blocks. Legs are proposed
// directly, so every contract type that the platform can offer for the chosen
// symbol can be bought as a leg.
export const CONTRACT_OPTIONS: ContractOption[] = [
    { label: 'Over', value: 'DIGITOVER', param: 'digit', min: 0, max: 8 },
    { label: 'Under', value: 'DIGITUNDER', param: 'digit', min: 1, max: 9 },
    { label: 'Matches', value: 'DIGITMATCH', param: 'digit', min: 0, max: 9 },
    { label: 'Differs', value: 'DIGITDIFF', param: 'digit', min: 0, max: 9 },
    { label: 'Even', value: 'DIGITEVEN', param: 'none' },
    { label: 'Odd', value: 'DIGITODD', param: 'none' },
    { label: 'Ends in', value: 'EXPIRYRANGE', param: 'digit', min: 0, max: 9 },
    { label: 'Ends out', value: 'EXPIRYMISS', param: 'digit', min: 0, max: 9 },
    { label: 'Higher', value: 'CALL', param: 'barrier' },
    { label: 'Lower', value: 'PUT', param: 'barrier' },
    { label: 'Touch', value: 'ONETOUCH', param: 'barrier' },
    { label: 'No touch', value: 'NOTOUCH', param: 'barrier' },
    { label: 'Stays in', value: 'RANGE', param: 'range' },
    { label: 'Goes out', value: 'UPORDOWN', param: 'range' },
    { label: 'Asian up', value: 'ASIANU', param: 'none' },
    { label: 'Asian down', value: 'ASIAND', param: 'none' },
    { label: 'High tick', value: 'TICKHIGH', param: 'prediction' },
    { label: 'Low tick', value: 'TICKLOW', param: 'prediction' },
];
 
export const CONTRACT_DROPDOWN_OPTIONS: [string, string][] = CONTRACT_OPTIONS.map(option => [option.label, option.value]);
 
export function getContractOption(value: unknown): ContractOption | undefined {
    const code = String(value ?? '');
    return CONTRACT_OPTIONS.find(option => option.value === code);
}
 
export function contractLabel(value: unknown): string {
    return getContractOption(value)?.label ?? String(value ?? '');
}
 