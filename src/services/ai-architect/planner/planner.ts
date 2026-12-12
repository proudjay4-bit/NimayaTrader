import type { AnalysisRef, CapabilityRef, ContractRef, DurationRef, IndicatorRef, MarketRef, Modification, RiskRef, StrategyIR } from '../types';
import { BARRIER_VALUE, getContractOption, getContractRequirement } from '../blocks/contract-options';
 
export type PlanAction =
    | { type: 'question'; text: string }
    | { type: 'set_market'; market: MarketRef }
    | { type: 'set_contract'; contract: ContractRef }
    | { type: 'set_duration'; duration: { value: number; unit: 't' | 's' | 'm' | 'h' | 'd' } }
    | { type: 'set_stake'; stake: number }
    | { type: 'set_martingale'; factor: number }
    | { type: 'add_indicator'; indicator: IndicatorRef }
    | { type: 'add_analysis'; analysis: AnalysisRef }
    | { type: 'create_capability'; capability: CapabilityRef }
    | { type: 'set_risk'; risk: RiskRef }
    | { type: 'apply_modification'; modification: Modification }
    | { type: 'build_bot' }
    | { type: 'modify_bot' }
    | { type: 'explain_bot' }
    | { type: 'export_xml' }
    | { type: 'import_xml'; xml: string }
    | { type: 'test_demo' }
    | { type: 'stop_bot' };
 
export interface Plan {
    intent: StrategyIR['intent'];
    actions: PlanAction[];
    missing: string[];
    unsupported: string[];
    canProceed: boolean;
}
 
const PREDICTION_CONTRACTS = new Set(['DIGITUNDER', 'DIGITOVER', 'DIGITMATCH', 'DIGITDIFF']);
 
// Validate structured values as well as parser output: callers can pass a merged
// build IR to planStrategy before mutating the workspace or persisting a patch.
function validateValues(ir: StrategyIR): string[] {
    const errors: string[] = [];
    const positive = (value: unknown, label: string) => {
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
            errors.push(`${label} must be a positive finite number.`);
    };
    const factor = (value: unknown) => {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 1)
            errors.push('Martingale factor must be a finite number of at least 1.');
    };
    const martingale = (value: { factor?: number; after_losses?: number }) => {
        factor(value.factor);
        if (value.after_losses !== undefined) {
            if (!Number.isInteger(value.after_losses) || value.after_losses < 0 || value.after_losses > 50)
                errors.push('Martingale start delay must be a whole number from 0 to 50 losses.');
        }
    };
    const prediction = (value: unknown) => {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 9)
            errors.push('Prediction must be a whole digit from 0 to 9.');
    };
    const contract = (value: ContractRef) => {
        const requirement = getContractRequirement(value.tradeType, value.purchaseList);
        if (requirement?.kind === 'digit') {
            if (value.prediction === undefined) errors.push(`${requirement.label} needs a digit from ${requirement.min} to ${requirement.max}.`);
            else if (typeof value.prediction !== 'number' || !Number.isInteger(value.prediction) || value.prediction < requirement.min! || value.prediction > requirement.max!)
                errors.push(`${requirement.label} digit must be a whole digit from ${requirement.min} to ${requirement.max}.`);
        } else if (requirement?.kind === 'tick') {
            if (value.prediction === undefined) errors.push(`${requirement.label} needs a tick number from 0 to 9.`);
            else if (typeof value.prediction !== 'number' || !Number.isInteger(value.prediction) || value.prediction < 0 || value.prediction > 9)
                errors.push(`${requirement.label} tick number must be a whole digit from 0 to 9.`);
        } else if (requirement?.kind === 'barrier') {
            if (!value.barrier) errors.push(`${requirement.label} needs a barrier, for example +0.5 (offset) or an absolute price.`);
            else if (!BARRIER_VALUE.test(value.barrier)) errors.push(`${requirement.label} barrier must be a number such as +0.5 or 1234.56.`);
        } else if (requirement?.kind === 'range') {
            if (!value.barrier || !value.secondBarrier) errors.push(`${requirement.label} needs low and high barriers, for example -20 and +20.`);
            else if (!BARRIER_VALUE.test(value.barrier) || !BARRIER_VALUE.test(value.secondBarrier))
                errors.push(`${requirement.label} barriers must be numbers such as -20 and +20.`);
        } else if (requirement?.kind === 'multiplier') {
            positive(value.multiplier, 'Multiplier');
        } else if (requirement?.kind === 'growth') {
            positive(value.growthRate, 'Accumulator growth rate');
            if (value.growthRate !== undefined && (value.growthRate as number) > 100) errors.push('Accumulator growth rate must be 100% or less.');
        } else if (PREDICTION_CONTRACTS.has(value.purchaseList.toUpperCase()) || PREDICTION_CONTRACTS.has(value.contractType.toUpperCase())) {
            prediction(value.prediction);
        } else if (value.prediction !== undefined) prediction(value.prediction);
        // Leg params on non-main contracts still have to be well-formed.
        if (value.barrier && !BARRIER_VALUE.test(value.barrier)) errors.push(`Barrier ${value.barrier} must be a number such as +0.5 or 1234.56.`);
        if (value.secondBarrier && !BARRIER_VALUE.test(value.secondBarrier)) errors.push(`Second barrier ${value.secondBarrier} must be a number such as +0.5 or 1234.56.`);
        if (value.takeProfit !== undefined) positive(value.takeProfit, 'Contract take profit');
        if (value.stopLoss !== undefined) positive(value.stopLoss, 'Contract stop loss');
    };
    const duration = (value: DurationRef) => {
        positive(value.value, 'Duration');
        if (!['t', 's', 'm', 'h', 'd'].includes(value.unit)) errors.push('Duration unit must be ticks, seconds, minutes, hours, or days.');
        if (value.unit === 't' && !Number.isInteger(value.value)) errors.push('Tick duration must be a whole number.');
    };
    const risk = (value: RiskRef) => {
        if (value.stopLoss !== undefined) positive(value.stopLoss, 'Stop loss');
        if (value.takeProfit !== undefined) positive(value.takeProfit, 'Take profit');
        if (value.maxRuns !== undefined) {
            positive(value.maxRuns, 'Maximum runs');
            if (!Number.isSafeInteger(value.maxRuns)) errors.push('Maximum runs must be a safe whole number.');
        }
    };
    const capability = (value: CapabilityRef) => {
        if (value.slug === 'stop_loss' || value.slug === 'take_profit') positive(value.params.amount, value.slug === 'stop_loss' ? 'Stop loss' : 'Take profit');
        if (value.slug === 'reverse_martingale') {
            positive(value.params.base, 'Base stake');
            factor(value.params.factor);
        }
        const scan = (label: string) => {
            if (value.params.scan !== undefined && !['each_trade', 'once'].includes(String(value.params.scan)))
                errors.push(`${label} scan mode must be each trade or just once.`);
        };
        if (value.slug === 'entry_digit') {
            prediction(value.params.value);
            scan('Entry digit');
        }
        if (value.slug === 'entry_scanner') {
            const ticks = value.params.ticks;
            if (typeof ticks !== 'number' || !Number.isInteger(ticks) || ticks < 2 || ticks > 100)
                errors.push('Entry scanner ticks must be a whole number from 2 to 100.');
            scan('Entry scanner');
        }
        if (value.slug === 'entry_digit_pattern') {
            const ticks = value.params.ticks;
            const under = value.params.under;
            const above = value.params.above;
            const threshold = value.params.threshold;
            if (typeof ticks !== 'number' || !Number.isInteger(ticks) || ticks < 2 || ticks > 100)
                errors.push('Digit pattern window must be a whole number from 2 to 100.');
            if (typeof under !== 'number' || !Number.isInteger(under) || under < 0 || under > (ticks as number))
                errors.push('Digit pattern under count must be a whole number inside the window.');
            if (typeof above !== 'number' || !Number.isInteger(above) || above < 0 || above > (ticks as number))
                errors.push('Digit pattern above count must be a whole number inside the window.');
            if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 0 || threshold > 9)
                errors.push('Digit pattern threshold must be a whole digit from 0 to 9.');
            if (value.params.mode !== undefined && !['at_least', 'above'].includes(String(value.params.mode)))
                errors.push('Digit pattern above mode must be at least or strictly above.');
            scan('Digit pattern');
        }
        const barrierOk = (value: unknown) =>
            typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(value.trim());
        const leg = (contract: unknown, digit: unknown, barrier: unknown, barrier2: unknown, label: string) => {
            const option = getContractOption(contract);
            if (!option) {
                errors.push(`${label} contract must be one of the available contract types.`);
            } else if (option.param === 'digit') {
                if (typeof digit !== 'number' || !Number.isInteger(digit) || digit < option.min! || digit > option.max!)
                    errors.push(`${label} digit must be a whole digit from ${option.min} to ${option.max}.`);
            } else if (option.param === 'prediction') {
                if (digit !== undefined && digit !== '' && (typeof digit !== 'number' || !Number.isInteger(digit) || digit < 0 || digit > 9))
                    errors.push(`${label} selected tick must be a whole digit from 0 to 9.`);
            } else if (option.param === 'barrier') {
                if (!barrierOk(barrier)) errors.push(`${label} barrier must be a number such as +0.5 or 1234.56.`);
            } else if (option.param === 'range') {
                if (!barrierOk(barrier) || !barrierOk(barrier2))
                    errors.push(`${label} needs low and high barriers for ${option.label}.`);
            }
        };
        if (value.slug === 'dual_purchase') {
            leg(value.params.contract_a, value.params.digit_a, value.params.barrier_a, value.params.barrier2_a, 'First leg');
            leg(value.params.contract_b, value.params.digit_b, value.params.barrier_b, value.params.barrier2_b, 'Second leg');
            const split = value.params.split;
            if (typeof split !== 'number' || !Number.isFinite(split) || split < 10 || split > 90)
                errors.push('Dual purchase stake split must be between 10% and 90%.');
        }
        if (value.slug === 'bulk_purchase') {
            const count = value.params.count;
            if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 50)
                errors.push('Bulk size must be a whole number from 1 to 50.');
            // The bulk leg inherits the Trade parameters prediction when its own
            // digit is blank, so validate that digit.
            leg(
                value.params.contract,
                value.params.digit ?? ir.contract?.prediction,
                value.params.barrier,
                value.params.barrier2,
                'Bulk contract'
            );
        }
    };
 
    if (ir.stake !== undefined) positive(ir.stake, 'Stake');
    if (ir.duration) duration(ir.duration);
    if (ir.contract) contract(ir.contract);
    if (ir.hedge) {
        contract(ir.hedge.counterpart);
        const leg = ir.contract;
        const twin = ir.hedge.counterpart;
        if (
            leg &&
            leg.contractType === twin.contractType &&
            leg.prediction === twin.prediction &&
            leg.barrier === twin.barrier &&
            leg.secondBarrier === twin.secondBarrier
        ) {
            errors.push('The two twin legs must differ in contract type, digit or barriers.');
        }
    }
    if (ir.martingale && (ir.contract?.tradeType === 'multiplier' || ir.contract?.tradeType === 'accumulator')) {
        errors.push('Martingale is not supported with multiplier or accumulator trade options.');
    }
    if (ir.martingale) martingale(ir.martingale);
    risk(ir.risk);
    for (const cap of ir.capabilities) capability(cap);
    for (const modification of ir.modifications) {
        switch (modification.target) {
            case 'stake': positive(modification.value, 'Stake'); break;
            case 'prediction': prediction(modification.value); break;
            case 'martingale': factor(modification.value); break;
            case 'duration':
                if (modification.duration) duration(modification.duration);
                else positive(modification.value, 'Duration'); // Legacy value-only patches retain their existing unit.
                break;
            case 'contract':
                if (modification.contract) contract(modification.contract);
                else errors.push('Specify the replacement contract.');
                break;
            case 'risk': if (modification.risk) risk(modification.risk); break;
            case 'add_capability': if (modification.capability) capability(modification.capability); break;
            default: break;
        }
    }
    return [...new Set(errors)];
}
 
export function planStrategy(ir: StrategyIR): Plan {
    const actions: PlanAction[] = [];
    const missing = [...ir.missing];
    const unsupported = [...ir.unsupported];
    if (unsupported.length) return { intent: ir.intent, actions: [], missing, unsupported, canProceed: false };
    if (ir.intent === 'build' || ir.intent === 'modify') missing.push(...validateValues(ir));
 
    const ensureMarket = () => {
        if (ir.market) actions.push({ type: 'set_market', market: ir.market });
        else if (!missing.some(m => m.toLowerCase().includes('market') || m.toLowerCase().includes('symbol'))) {
            missing.push('Which market/symbol should the bot trade?');
        }
    };
 
    const ensureContract = () => {
        if (ir.contract) actions.push({ type: 'set_contract', contract: ir.contract });
        else if (!missing.some(m => m.toLowerCase().includes('contract') || m.toLowerCase().includes('trade type'))) {
            missing.push('What contract type should the bot trade? Even and Odd are contract types; Matches/Differs, Over/Under and Rise/Fall also work. Ask me to list every contract type.');
        }
    };
 
    switch (ir.intent) {
        case 'build': {
            ensureMarket();
            ensureContract();
            const noExpiry = ir.contract?.tradeType === 'multiplier' || ir.contract?.tradeType === 'accumulator';
            if (ir.duration) actions.push({ type: 'set_duration', duration: ir.duration });
            else if (!noExpiry) missing.push('What trade duration should the bot use (e.g. 5 ticks)?');
 
            if (ir.stake !== undefined) actions.push({ type: 'set_stake', stake: ir.stake });
            else missing.push('What stake amount should the bot use?');
 
            if (ir.martingale) actions.push({ type: 'set_martingale', factor: ir.martingale.factor });
 
            for (const indicator of ir.indicators) {
                actions.push({ type: 'add_indicator', indicator });
            }
            for (const analysis of ir.analysis) {
                actions.push({ type: 'add_analysis', analysis });
            }
            for (const capability of ir.capabilities) {
                actions.push({ type: 'create_capability', capability });
            }
            if (ir.risk && (ir.risk.stopLoss !== undefined || ir.risk.takeProfit !== undefined || ir.risk.maxRuns !== undefined)) {
                actions.push({ type: 'set_risk', risk: ir.risk });
            }
            actions.push({ type: 'build_bot' });
            break;
        }
        case 'modify': {
            if (ir.modifications.length === 0) {
                missing.push('What would you like to change about the current bot?');
            }
            for (const modification of ir.modifications) {
                if (modification.target === 'add_capability' && modification.capability) {
                    actions.push({ type: 'create_capability', capability: modification.capability });
                } else {
                    actions.push({ type: 'apply_modification', modification });
                }
            }
            actions.push({ type: 'modify_bot' });
            break;
        }
        case 'explain':
            actions.push({ type: 'explain_bot' });
            break;
        case 'export_xml':
            actions.push({ type: 'export_xml' });
            break;
        case 'import_xml': {
            // The parser should place the XML string somewhere; if not present, ask.
            const xml = (ir as any).xml as string | undefined;
            if (xml) actions.push({ type: 'import_xml', xml });
            else missing.push('Please paste the XML you want to import.');
            break;
        }
        case 'test':
            actions.push({ type: 'test_demo' });
            break;
        case 'stop':
            actions.push({ type: 'stop_bot' });
            break;
        case 'question':
        default:
            break;
    }
 
    const canProceed = missing.length === 0 && unsupported.length === 0 && actions.some(a => a.type !== 'question');
 
    return {
        intent: ir.intent,
        actions: canProceed ? actions : [],
        missing,
        unsupported,
        canProceed,
    };
}
 