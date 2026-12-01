import type { ContractMode, TradeType } from '../types';

export type ContractModeOption = {
    value: ContractMode;
    label: string;
    /** Which side of the trade panel the action button is rendered on. */
    tone: 'primary' | 'secondary';
};

export const CONTRACT_MODE_OPTIONS: Record<TradeType, ContractModeOption[]> = {
    'matches-differs': [
        { value: 'DIGITMATCH', label: 'Matches', tone: 'primary' },
        { value: 'DIGITDIFF', label: 'Differs', tone: 'secondary' },
    ],
    'over-under': [
        { value: 'DIGITOVER', label: 'Over', tone: 'primary' },
        { value: 'DIGITUNDER', label: 'Under', tone: 'secondary' },
    ],
    'even-odd': [
        { value: 'DIGITEVEN', label: 'Even', tone: 'primary' },
        { value: 'DIGITODD', label: 'Odd', tone: 'secondary' },
    ],
};

export const TRADE_TYPE_ORDER: TradeType[] = ['matches-differs', 'over-under', 'even-odd'];

export const TRADE_TYPE_LABELS: Record<TradeType, string> = {
    'matches-differs': 'Matches/Differs',
    'over-under': 'Over/Under',
    'even-odd': 'Even/Odd',
};

/** Even/Odd contracts have no barrier, so no prediction digit is involved. */
export const isDigitMode = (mode: ContractMode) => mode !== 'DIGITEVEN' && mode !== 'DIGITODD';
