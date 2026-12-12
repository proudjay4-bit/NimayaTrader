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
    { label: 'Rise equals', value: 'CALLE', param: 'none' },
    { label: 'Fall equals', value: 'PUTE', param: 'none' },
    { label: 'Ends between', value: 'EXPIRYRANGE', param: 'range' },
    { label: 'Ends outside', value: 'EXPIRYMISS', param: 'range' },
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
    { label: 'Reset call', value: 'RESETCALL', param: 'none' },
    { label: 'Reset put', value: 'RESETPUT', param: 'none' },
    { label: 'Only ups', value: 'RUNHIGH', param: 'none' },
    { label: 'Only downs', value: 'RUNLOW', param: 'none' },
    { label: 'Call spread', value: 'CALLSPREAD', param: 'barrier' },
    { label: 'Put spread', value: 'PUTSPREAD', param: 'barrier' },
];
 
export const CONTRACT_DROPDOWN_OPTIONS: [string, string][] = CONTRACT_OPTIONS.map(option => [option.label, option.value]);
 
export function getContractOption(value: unknown): ContractOption | undefined {
    const code = String(value ?? '');
    return CONTRACT_OPTIONS.find(option => option.value === code);
}
 
export function contractLabel(value: unknown): string {
    return getContractOption(value)?.label ?? String(value ?? '');
}

export type ContractRequirementKind = 'none' | 'digit' | 'prediction' | 'barrier' | 'range' | 'tick' | 'multiplier' | 'growth';

export interface ContractRequirement {
    kind: ContractRequirementKind;
    label: string;
    min?: number;
    max?: number;
}

// Mandatory trade-options fields per trade type, using the same keys as the
// Trade Definition blocks (TRADETYPE_LIST + PURCHASE_LIST). CALL is barrier-free
// under callput but needs a barrier under higherlower, so the trade type is part
// of the key.
const CONTRACT_REQUIREMENTS: Record<string, ContractRequirement> = {
    'evenodd:DIGITEVEN': { kind: 'none', label: 'Even' },
    'evenodd:DIGITODD': { kind: 'none', label: 'Odd' },
    'matchesdiffers:DIGITMATCH': { kind: 'digit', label: 'Matches', min: 0, max: 9 },
    'matchesdiffers:DIGITDIFF': { kind: 'digit', label: 'Differs', min: 0, max: 9 },
    'overunder:DIGITOVER': { kind: 'digit', label: 'Over', min: 0, max: 8 },
    'overunder:DIGITUNDER': { kind: 'digit', label: 'Under', min: 1, max: 9 },
    'callput:CALL': { kind: 'none', label: 'Rise' },
    'callput:PUT': { kind: 'none', label: 'Fall' },
    'callputequal:CALLE': { kind: 'none', label: 'Rise Equals' },
    'callputequal:PUTE': { kind: 'none', label: 'Fall Equals' },
    'higherlower:CALL': { kind: 'barrier', label: 'Higher' },
    'higherlower:PUT': { kind: 'barrier', label: 'Lower' },
    'touchnotouch:ONETOUCH': { kind: 'barrier', label: 'Touch' },
    'touchnotouch:NOTOUCH': { kind: 'barrier', label: 'No Touch' },
    'endsinout:EXPIRYRANGE': { kind: 'range', label: 'Ends Between' },
    'endsinout:EXPIRYMISS': { kind: 'range', label: 'Ends Outside' },
    'staysinout:RANGE': { kind: 'range', label: 'Stays Between' },
    'staysinout:UPORDOWN': { kind: 'range', label: 'Goes Outside' },
    'asians:ASIANU': { kind: 'none', label: 'Asian Up' },
    'asians:ASIAND': { kind: 'none', label: 'Asian Down' },
    'highlowticks:TICKHIGH': { kind: 'tick', label: 'High Tick', min: 0, max: 9 },
    'highlowticks:TICKLOW': { kind: 'tick', label: 'Low Tick', min: 0, max: 9 },
    'runs:RUNHIGH': { kind: 'none', label: 'Only Ups' },
    'runs:RUNLOW': { kind: 'none', label: 'Only Downs' },
    'reset:RESETCALL': { kind: 'none', label: 'Reset Call' },
    'reset:RESETPUT': { kind: 'none', label: 'Reset Put' },
    'callputspread:CALLSPREAD': { kind: 'barrier', label: 'Call Spread' },
    'callputspread:PUTSPREAD': { kind: 'barrier', label: 'Put Spread' },
    'multiplier:MULTUP': { kind: 'multiplier', label: 'Multiplier Up' },
    'multiplier:MULTDOWN': { kind: 'multiplier', label: 'Multiplier Down' },
    'accumulator:ACCU': { kind: 'growth', label: 'Accumulator' },
};

export function getContractRequirement(tradeType: unknown, purchaseList: unknown): ContractRequirement | undefined {
    return CONTRACT_REQUIREMENTS[`${String(tradeType ?? '')}:${String(purchaseList ?? '')}`];
}

export const BARRIER_VALUE = /^[+-]?\d+(?:\.\d+)?$/;

export function isBarrierValue(value: unknown): value is string {
    return typeof value === 'string' && BARRIER_VALUE.test(value.trim());
}
 