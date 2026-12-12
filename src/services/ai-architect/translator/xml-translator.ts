import type { CapabilityRef, ContractRef, IndicatorRef, MarketRef, StrategyIR } from '../types';
import { getCapabilityDef, isNativeCapability, normalizeStrategyCapabilities } from '../blocks/capability-catalog';
 
function createField(doc: XMLDocument, name: string, value: string): Element {
    const field = doc.createElement('field');
    field.setAttribute('name', name);
    field.textContent = value;
    return field;
}
 
function createShadowNumber(doc: XMLDocument, num: number, type = 'math_number_positive'): Element {
    const shadow = doc.createElement('shadow');
    shadow.setAttribute('type', type);
    const field = doc.createElement('field');
    field.setAttribute('name', 'NUM');
    field.textContent = String(num);
    shadow.appendChild(field);
    return shadow;
}
 
function createValueNumber(doc: XMLDocument, name: string, num: number): Element {
    const value = doc.createElement('value');
    value.setAttribute('name', name);
    value.appendChild(createShadowNumber(doc, num));
    return value;
}

// Trade options pre-create their own default shadow (prediction 1, barrier 1)
// and this Blockly fork applies XML <shadow> values only through setShadowDom,
// so a shadow never replaces that connected default. Emitting a real block is
// the only form that loads with the requested value.
function createBlockNumber(doc: XMLDocument, num: number, type = 'math_number_positive'): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', type);
    const field = doc.createElement('field');
    field.setAttribute('name', 'NUM');
    field.textContent = String(num);
    block.appendChild(field);
    return block;
}
 
function createVariablesGet(doc: XMLDocument, varName: string): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'variables_get');
    block.appendChild(createField(doc, 'VAR', varName));
    return block;
}
 
function createVariablesSet(doc: XMLDocument, varName: string, valueBlock: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'variables_set');
    block.appendChild(createField(doc, 'VAR', varName));
    const value = doc.createElement('value');
    value.setAttribute('name', 'VALUE');
    value.appendChild(valueBlock);
    block.appendChild(value);
    return block;
}
 
function createMathNumber(doc: XMLDocument, num: number): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'math_number');
    block.appendChild(createField(doc, 'NUM', String(num)));
    return block;
}
 
function createMathArithmetic(doc: XMLDocument, op: string, a: Element, b: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'math_arithmetic');
    block.appendChild(createField(doc, 'OP', op));
    const valueA = doc.createElement('value');
    valueA.setAttribute('name', 'A');
    valueA.appendChild(createShadowNumber(doc, 1, 'math_number'));
    valueA.appendChild(a);
    block.appendChild(valueA);
    const valueB = doc.createElement('value');
    valueB.setAttribute('name', 'B');
    valueB.appendChild(createShadowNumber(doc, 1, 'math_number'));
    valueB.appendChild(b);
    block.appendChild(valueB);
    return block;
}
 
function appendNext(doc: XMLDocument, parent: Element, child: Element): void {
    const next = doc.createElement('next');
    next.appendChild(child);
    parent.appendChild(next);
}
 
// Serialise a requested capability as a registered AI block, writing the parsed
// parameter values into its fields so the generated bot uses the user's numbers.
function createCapabilityBlock(doc: XMLDocument, cap: CapabilityRef): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', `ai_${cap.slug}`);
    const def = getCapabilityDef(cap.slug);
    const spec = def?.buildSpec(cap.params);
    if (spec) {
        for (const arg of spec.args0) {
            if (String(arg.type).startsWith('field_') && arg.name) {
                block.appendChild(createField(doc, arg.name, String(spec.defaults?.[arg.name] ?? arg.value ?? '')));
            }
        }
    }
    return block;
}
 
function createLogicAnd(doc: XMLDocument, a: Element, b: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'logic_operation');
    block.appendChild(createField(doc, 'OP', 'AND'));
    const valueA = doc.createElement('value');
    valueA.setAttribute('name', 'A');
    valueA.appendChild(a);
    block.appendChild(valueA);
    const valueB = doc.createElement('value');
    valueB.setAttribute('name', 'B');
    valueB.appendChild(b);
    block.appendChild(valueB);
    return block;
}
 
function createValue(doc: XMLDocument, name: string, child: Element): Element {
    const value = doc.createElement('value');
    value.setAttribute('name', name);
    value.appendChild(child);
    return value;
}

function createLogicOp(doc: XMLDocument, op: 'AND' | 'OR', a: Element, b: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'logic_operation');
    block.appendChild(createField(doc, 'OP', op));
    block.appendChild(createValue(doc, 'A', a));
    block.appendChild(createValue(doc, 'B', b));
    return block;
}

function createLogicOr(doc: XMLDocument, a: Element, b: Element): Element {
    return createLogicOp(doc, 'OR', a, b);
}

function createLogicNegate(doc: XMLDocument, inner: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'logic_negate');
    block.appendChild(createValue(doc, 'BOOL', inner));
    return block;
}

function createLogicCompare(doc: XMLDocument, op: string, a: Element, b: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'logic_compare');
    block.appendChild(createField(doc, 'OP', op));
    block.appendChild(createValue(doc, 'A', a));
    block.appendChild(createValue(doc, 'B', b));
    return block;
}

function createTotalProfit(doc: XMLDocument): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'total_profit');
    return block;
}

function createTotalRuns(doc: XMLDocument): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'total_runs');
    return block;
}

function createLastDigit(doc: XMLDocument): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'last_digit');
    return block;
}

function createText(doc: XMLDocument, value: string): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'text');
    block.appendChild(createField(doc, 'TEXT', value));
    return block;
}

function createTextStatement(doc: XMLDocument, value: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'text_statement');
    block.appendChild(createValue(doc, 'TEXT', value));
    return block;
}

// Digit bots journal the live tick and its last digit every cycle, so the
// Journal panel shows the same digits the entry gate is judging instead of
// only the contract results. Returns the chain unlinked: the caller owns the
// <next> connection, otherwise appendNext here plus appendNext by the caller
// would give one block two <next> children and Blockly would reject the load.
function buildJournalLogger(doc: XMLDocument): Element[] {
    const join = doc.createElement('block');
    join.setAttribute('type', 'text_join');
    join.appendChild(createField(doc, 'VARIABLE', 'journal_text'));
    const stack = doc.createElement('statement');
    stack.setAttribute('name', 'STACK');
    stack.appendChild(
        chainStatements(doc, [
            createTextStatement(doc, createText(doc, 'Last tick:')),
            createTextStatement(doc, createTick(doc)),
            createTextStatement(doc, createText(doc, 'Last digit:')),
            createTextStatement(doc, createLastDigit(doc)),
        ])
    );
    join.appendChild(stack);

    const notify = doc.createElement('block');
    notify.setAttribute('type', 'notify');
    notify.appendChild(createField(doc, 'NOTIFICATION_TYPE', 'info'));
    notify.appendChild(createField(doc, 'NOTIFICATION_SOUND', 'silent'));
    const message = doc.createElement('value');
    message.setAttribute('name', 'MESSAGE');
    message.appendChild(createVariablesGet(doc, 'journal_text'));
    notify.appendChild(message);

    return [join, notify];
}

function createTick(doc: XMLDocument): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'tick');
    return block;
}

function createContractCheck(doc: XMLDocument, result: 'win' | 'loss'): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'contract_check_result');
    block.appendChild(createField(doc, 'CHECK_RESULT', result));
    return block;
}

// Negate any numeric block so a stop-loss can be compared against total profit,
// which is negative while the session is losing.
function createNegate(doc: XMLDocument, inner: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'math_single');
    block.appendChild(createField(doc, 'OP', 'NEG'));
    block.appendChild(createValue(doc, 'NUM', inner));
    return block;
}

function createNegateNumber(doc: XMLDocument, num: number): Element {
    return createNegate(doc, createMathNumber(doc, num));
}

function createMathChange(doc: XMLDocument, varName: string, delta: number): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'math_change');
    block.appendChild(createField(doc, 'VAR', varName));
    const value = doc.createElement('value');
    value.setAttribute('name', 'DELTA');
    value.appendChild(createShadowNumber(doc, delta, 'math_number'));
    block.appendChild(value);
    return block;
}

function createMathNumberProperty(doc: XMLDocument, property: string, numberBlock: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'math_number_property');
    block.appendChild(createValue(doc, 'NUMBER_TO_CHECK', numberBlock));
    block.appendChild(createField(doc, 'PROPERTY', property));
    return block;
}

function createControlsIf(doc: XMLDocument, condition: Element, doBlock: Element, elseBlock?: Element): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'controls_if');
    if (elseBlock) {
        const mutation = doc.createElement('mutation');
        mutation.setAttribute('else', '1');
        block.appendChild(mutation);
    }
    block.appendChild(createValue(doc, 'IF0', condition));
    const doStatement = doc.createElement('statement');
    doStatement.setAttribute('name', 'DO0');
    doStatement.appendChild(doBlock);
    block.appendChild(doStatement);
    if (elseBlock) {
        const elseStatement = doc.createElement('statement');
        elseStatement.setAttribute('name', 'ELSE');
        elseStatement.appendChild(elseBlock);
        block.appendChild(elseStatement);
    }
    return block;
}

function createTradeAgain(doc: XMLDocument): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'trade_again');
    return block;
}

function chainStatements(doc: XMLDocument, blocks: Element[]): Element {
    for (let i = 0; i < blocks.length - 1; i++) appendNext(doc, blocks[i], blocks[i + 1]);
    return blocks[0];
}

// An entry gate the translator can express with a native tick-analysis block.
// A one-shot entry digit still needs the registered latch block, so it keeps
// falling back to createCapabilityBlock. Digit gates read the seeded prediction
// variable so adjusting the digit once updates the trade and the entry alike;
// window, counts, mode and scan stay independent fields.
function createEntryGate(doc: XMLDocument, cap: CapabilityRef, ir: StrategyIR): Element {
    const usesPrediction = hasVariable(ir, 'prediction');
    if (cap.slug === 'entry_digit_pattern') {
        const block = createCapabilityBlock(doc, cap);
        if (usesPrediction) block.appendChild(createValue(doc, 'THRESHOLD_VAR', createVariablesGet(doc, 'prediction')));
        return block;
    }
    if (cap.slug !== 'entry_digit') return createCapabilityBlock(doc, cap);
    const condition = String(cap.params.condition ?? 'even');
    const usesValue = condition === 'over' || condition === 'under' || condition === 'equals';
    if (cap.params.scan === 'once') {
        const block = createCapabilityBlock(doc, cap);
        if (usesValue && usesPrediction) block.appendChild(createValue(doc, 'VALUE_VAR', createVariablesGet(doc, 'prediction')));
        return block;
    }
    const value = Math.min(9, Math.max(0, Math.round(Number(cap.params.value ?? 0))));
    const digit = createLastDigit(doc);
    if (condition === 'even' || condition === 'odd') {
        return createMathNumberProperty(doc, condition === 'odd' ? 'ODD' : 'EVEN', digit);
    }
    const op = condition === 'over' ? 'GT' : condition === 'under' ? 'LT' : 'EQ';
    const operand = usesPrediction ? createVariablesGet(doc, 'prediction') : createMathNumber(doc, value);
    return createLogicCompare(doc, op, digit, operand);
}
 
function capabilitiesByPlacement(ir: StrategyIR, placement: string): CapabilityRef[] {
    return (ir.capabilities ?? []).filter(c => getCapabilityDef(c.slug)?.placement === placement);
}
 
function reverseMartingaleCap(ir: StrategyIR): CapabilityRef | undefined {
    return (ir.capabilities ?? []).find(c => c.slug === 'reverse_martingale');
}

// Base stake that any stake variable must return to after a reset. Reverse
// martingale carries its own base; classic martingale uses the trade stake.
function martingaleBase(ir: StrategyIR): number {
    const reverse = reverseMartingaleCap(ir);
    const raw = Number(reverse ? reverse.params.base : ir.stake);
    if (Number.isFinite(raw) && raw > 0) return raw;
    return ir.stake ?? 1;
}
 
function buildTradeOptionsChain(doc: XMLDocument, market: MarketRef, contract: ContractRef): Element {
    const marketBlock = doc.createElement('block');
    marketBlock.setAttribute('type', 'trade_definition_market');
    marketBlock.setAttribute('deletable', 'false');
    marketBlock.setAttribute('movable', 'false');
    marketBlock.appendChild(createField(doc, 'MARKET_LIST', market.market));
    marketBlock.appendChild(createField(doc, 'SUBMARKET_LIST', market.submarket));
    marketBlock.appendChild(createField(doc, 'SYMBOL_LIST', market.symbol));
 
    const tradeTypeBlock = doc.createElement('block');
    tradeTypeBlock.setAttribute('type', 'trade_definition_tradetype');
    tradeTypeBlock.setAttribute('deletable', 'false');
    tradeTypeBlock.setAttribute('movable', 'false');
    tradeTypeBlock.appendChild(createField(doc, 'TRADETYPECAT_LIST', contract.category));
    tradeTypeBlock.appendChild(createField(doc, 'TRADETYPE_LIST', contract.tradeType));
 
    const contractTypeBlock = doc.createElement('block');
    contractTypeBlock.setAttribute('type', 'trade_definition_contracttype');
    contractTypeBlock.setAttribute('deletable', 'false');
    contractTypeBlock.setAttribute('movable', 'false');
    contractTypeBlock.appendChild(createField(doc, 'TYPE_LIST', contract.contractType));
 
    const candleIntervalBlock = doc.createElement('block');
    candleIntervalBlock.setAttribute('type', 'trade_definition_candleinterval');
    candleIntervalBlock.setAttribute('deletable', 'false');
    candleIntervalBlock.setAttribute('movable', 'false');
    candleIntervalBlock.appendChild(createField(doc, 'CANDLEINTERVAL_LIST', '60'));
 
    const restartBuySellBlock = doc.createElement('block');
    restartBuySellBlock.setAttribute('type', 'trade_definition_restartbuysell');
    restartBuySellBlock.setAttribute('deletable', 'false');
    restartBuySellBlock.setAttribute('movable', 'false');
    restartBuySellBlock.appendChild(createField(doc, 'TIME_MACHINE_ENABLED', 'FALSE'));
 
    const restartOnErrorBlock = doc.createElement('block');
    restartOnErrorBlock.setAttribute('type', 'trade_definition_restartonerror');
    restartOnErrorBlock.setAttribute('deletable', 'false');
    restartOnErrorBlock.setAttribute('movable', 'false');
    restartOnErrorBlock.appendChild(createField(doc, 'RESTARTONERROR', 'TRUE'));
 
    appendNext(doc, restartBuySellBlock, restartOnErrorBlock);
    appendNext(doc, candleIntervalBlock, restartBuySellBlock);
    appendNext(doc, contractTypeBlock, candleIntervalBlock);
    appendNext(doc, tradeTypeBlock, contractTypeBlock);
    appendNext(doc, marketBlock, tradeTypeBlock);
 
    return marketBlock;
}
 
interface BarrierParts {
    type: '+' | '-' | 'absolute';
    value: number;
}

// Signed barriers are offsets from spot; unsigned barriers are absolute prices.
// The block stores the dropdown type and a positive number separately.
function splitBarrier(raw: string | number | undefined): BarrierParts | undefined {
    if (raw === undefined || raw === null) return undefined;
    const text = String(raw).trim();
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(text)) return undefined;
    const value = Math.abs(Number(text));
    if (!Number.isFinite(value)) return undefined;
    if (text.startsWith('+')) return { type: '+', value };
    if (text.startsWith('-')) return { type: '-', value };
    return { type: 'absolute', value };
}

// Text keeps growth as a percentage (3 for 3%); the block expects a fraction.
function growthRateFraction(percent: number): string {
    const fraction = percent >= 1 ? percent / 100 : percent;
    return String(Math.round(fraction * 10000) / 10000);
}

function buildExitBlock(doc: XMLDocument, type: string, amount: number): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', type);
    block.appendChild(createField(doc, 'CURRENCY_LIST', 'USD'));
    block.appendChild(createValueNumber(doc, 'AMOUNT', amount));
    return block;
}

function buildAmountInput(doc: XMLDocument, amount: number): Element {
    const value = doc.createElement('value');
    value.setAttribute('name', 'AMOUNT');
    value.appendChild(createShadowNumber(doc, amount));
    return value;
}

function buildMultiplierOptions(doc: XMLDocument, ir: StrategyIR): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'trade_definition_multiplier');
    block.appendChild(createField(doc, 'MULTIPLIERTYPE_LIST', String(ir.contract?.multiplier ?? 100)));
    block.appendChild(createField(doc, 'CURRENCY_LIST', 'USD'));
    block.appendChild(createField(doc, 'AMOUNT_LIMITS', ''));
    block.appendChild(buildAmountInput(doc, ir.stake ?? 1));

    const exits: Element[] = [];
    if (ir.contract?.takeProfit) {
        exits.push(buildExitBlock(doc, 'multiplier_take_profit', ir.contract.takeProfit));
    }
    if (ir.contract?.stopLoss) {
        exits.push(buildExitBlock(doc, 'multiplier_stop_loss', ir.contract.stopLoss));
    }
    if (exits.length) {
        const statement = doc.createElement('statement');
        statement.setAttribute('name', 'MULTIPLIER_PARAMS');
        statement.appendChild(chainStatements(doc, exits));
        block.appendChild(statement);
    }
    return block;
}

function buildAccumulatorOptions(doc: XMLDocument, ir: StrategyIR): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'trade_definition_accumulator');
    block.appendChild(createField(doc, 'GROWTHRATE_LIST', growthRateFraction(ir.contract?.growthRate ?? 1)));
    block.appendChild(createField(doc, 'CURRENCY_LIST', 'USD'));
    block.appendChild(buildAmountInput(doc, ir.stake ?? 1));

    if (ir.contract?.takeProfit) {
        const statement = doc.createElement('statement');
        statement.setAttribute('name', 'ACCUMULATOR_PARAMS');
        statement.appendChild(buildExitBlock(doc, 'accumulator_take_profit', ir.contract.takeProfit));
        block.appendChild(statement);
    }
    return block;
}

function buildTradeOptionsBlock(doc: XMLDocument, ir: StrategyIR): Element {
    const contract = ir.contract;
    if (contract?.tradeType === 'multiplier') return buildMultiplierOptions(doc, ir);
    if (contract?.tradeType === 'accumulator') return buildAccumulatorOptions(doc, ir);

    const block = doc.createElement('block');
    block.setAttribute('type', 'trade_definition_tradeoptions');
 
    const barriers = [contract?.barrier, contract?.secondBarrier]
        .map(splitBarrier)
        .filter((barrier): barrier is BarrierParts => barrier !== undefined);
    const needsPrediction = contract?.prediction !== undefined;

    const mutation = doc.createElement('mutation');
    mutation.setAttribute('has_first_barrier', String(barriers.length > 0));
    mutation.setAttribute('has_second_barrier', String(barriers.length > 1));
    mutation.setAttribute('has_prediction', String(needsPrediction));
    block.appendChild(mutation);
 
    block.appendChild(createField(doc, 'DURATIONTYPE_LIST', ir.duration?.unit ?? 't'));
    block.appendChild(createField(doc, 'CURRENCY_LIST', 'USD'));
    const barrierFields = ['BARRIEROFFSETTYPE_LIST', 'SECONDBARRIEROFFSETTYPE_LIST'];
    barriers.forEach((barrier, index) => {
        block.appendChild(createField(doc, barrierFields[index], barrier.type));
    });
 
    if (ir.duration) {
        block.appendChild(createValueNumber(doc, 'DURATION', ir.duration.value));
    }
    if (ir.stake !== undefined) {
        // Both martingale styles drive a single stake variable seeded in INITIALIZATION.
        if (reverseMartingaleCap(ir) || ir.martingale) {
            const amountValue = doc.createElement('value');
            amountValue.setAttribute('name', 'AMOUNT');
            amountValue.appendChild(createShadowNumber(doc, ir.stake));
            amountValue.appendChild(createVariablesGet(doc, 'stake'));
            block.appendChild(amountValue);
        } else {
            block.appendChild(createValueNumber(doc, 'AMOUNT', ir.stake));
        }
    }
    if (needsPrediction) {
        // The seeded prediction variable is the single place the digit lives;
        // changing it updates trade options, the bulk leg and the entry gates.
        const prediction =
            hasVariable(ir, 'prediction') ? createVariablesGet(doc, 'prediction') : createBlockNumber(doc, contract!.prediction!);
        block.appendChild(createValue(doc, 'PREDICTION', prediction));
    }
    const barrierInputs = ['BARRIEROFFSET', 'SECONDBARRIEROFFSET'];
    barriers.forEach((barrier, index) => {
        block.appendChild(createValue(doc, barrierInputs[index], createBlockNumber(doc, barrier.value)));
    });
 
    const limits = doc.createElement('field');
    limits.setAttribute('name', 'AMOUNT_LIMITS');
    block.appendChild(limits);
 
    return block;
}
 
function buildBeforePurchase(doc: XMLDocument, ir: StrategyIR): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'before_purchase');
    block.setAttribute('x', '0');
    block.setAttribute('y', '576');
 
    // The dual/bulk block owns every purchase for the cycle, so the native
    // single purchase is replaced rather than stacked (two purchase steps
    // would race).
    const dual = (ir.capabilities ?? []).find(c => c.slug === 'dual_purchase');
    const bulk = (ir.capabilities ?? []).find(c => c.slug === 'bulk_purchase');
    const multi = dual ?? bulk;
    let purchase: Element;
    if (multi) {
        // A bulk block always repeats the strategy's own contract, so fill any
        // leg field the capability did not carry. Its digit stays blank on
        // purpose: the bulk leg inherits the Trade parameters prediction, which
        // is the single place the AI writes the digit.
        const resolved =
            multi.slug === 'bulk_purchase' && ir.contract
                ? {
                      slug: multi.slug,
                      params: {
                          ...multi.params,
                          contract: multi.params.contract ?? ir.contract.contractType,
                          digit: '',
                          barrier: multi.params.barrier ?? ir.contract.barrier,
                          barrier2: multi.params.barrier2 ?? ir.contract.secondBarrier,
                      },
                  }
                : multi;
        purchase = createCapabilityBlock(doc, resolved);
        if (resolved.slug === 'bulk_purchase') {
            // Drive the copy count from the seeded variable so it is editable
            // once at start, matching the "trades to take" knob concept.
            purchase.appendChild(createValue(doc, 'COUNT_VAR', createVariablesGet(doc, 'bulk_count')));
        }
    } else {
        purchase = doc.createElement('block');
        purchase.setAttribute('type', 'purchase');
        purchase.appendChild(createField(doc, 'PURCHASE_LIST', ir.contract?.purchaseList ?? ''));
    }
 
    const entries = capabilitiesByPlacement(ir, 'entry_gate');
    let stackChild: Element = purchase;
    if (entries.length) {
        let condition = createEntryGate(doc, entries[0], ir);
        for (let i = 1; i < entries.length; i++) {
            condition = createLogicAnd(doc, condition, createEntryGate(doc, entries[i], ir));
        }
        const controlsIf = doc.createElement('block');
        controlsIf.setAttribute('type', 'controls_if');
        const ifValue = doc.createElement('value');
        ifValue.setAttribute('name', 'IF0');
        ifValue.appendChild(condition);
        controlsIf.appendChild(ifValue);
        const doStatement = doc.createElement('statement');
        doStatement.setAttribute('name', 'DO0');
        doStatement.appendChild(purchase);
        controlsIf.appendChild(doStatement);
        stackChild = controlsIf;
    }
 
    const statement = doc.createElement('statement');
    statement.setAttribute('name', 'BEFOREPURCHASE_STACK');
    statement.appendChild(
        ir.contract?.category === 'digits'
            ? chainStatements(doc, [...buildJournalLogger(doc), stackChild])
            : stackChild
    );
    block.appendChild(statement);
 
    return block;
}
 
function buildDuringPurchase(doc: XMLDocument): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'during_purchase');
    block.setAttribute('x', '720');
    block.setAttribute('y', '0');
 
    const controlsIf = doc.createElement('block');
    controlsIf.setAttribute('type', 'controls_if');
    const value = doc.createElement('value');
    value.setAttribute('name', 'IF0');
    const checkSell = doc.createElement('block');
    checkSell.setAttribute('type', 'check_sell');
    value.appendChild(checkSell);
    controlsIf.appendChild(value);
 
    const statement = doc.createElement('statement');
    statement.setAttribute('name', 'DURING_PURCHASE_STACK');
    statement.appendChild(controlsIf);
    block.appendChild(statement);
 
    return block;
}
 
function riskLimit(value: number | undefined): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

// `fromVar` seeds a variable by copying another seeded variable instead of a
// literal, so the stake can return to the base stake without a second number.
type NativeVariable = { name: string; seed: number; fromVar?: string };

// Every setting the bot needs is seeded once in "Run once at start" so the
// block stack reads named variables instead of scattered literals.
function bulkCount(ir: StrategyIR): number | undefined {
    const bulk = (ir.capabilities ?? []).find(cap => cap.slug === 'bulk_purchase');
    if (!bulk) return undefined;
    const raw = Math.round(Number(bulk.params.count ?? 1));
    return Number.isFinite(raw) ? Math.min(50, Math.max(1, raw)) : 1;
}

/**
 * Recovery state carried into a rebuild. The analyser restarts the bot between
 * segments, so the seeded stake must resume the live losing streak instead of
 * dropping back to the base stake and losing the martingale.
 */
function carrySeed(ir: StrategyIR): { stake: number; losses: number } | null {
    const carry = ir.carry;
    if (!carry) return null;
    const stake = carry.stake;
    const losses = carry.losses;
    if (typeof stake !== 'number' || !Number.isFinite(stake) || stake <= 0) return null;
    if (typeof losses !== 'number' || !Number.isInteger(losses) || losses <= 0) return null;
    return { stake, losses };
}

function nativeVariables(ir: StrategyIR): NativeVariable[] {
    const reverse = reverseMartingaleCap(ir);
    const classic = !!ir.martingale && !reverse;
    const carry = classic ? carrySeed(ir) : null;
    const vars: NativeVariable[] = [];
    if (reverse || classic) {
        const base = martingaleBase(ir);
        vars.push({ name: 'base_stake', seed: base });
        vars.push({ name: 'stake', seed: carry ? carry.stake : base, fromVar: carry ? undefined : 'base_stake' });
        const factor = Number((classic ? ir.martingale!.factor : reverse!.params.factor) ?? 2);
        vars.push({ name: 'martingale', seed: Number.isFinite(factor) && factor > 0 ? factor : 2 });
    }
    if (classic) vars.push({ name: 'losses', seed: carry ? carry.losses : 0 });
    // The prediction is the single source of the traded digit: trade options and
    // digit entry gates read this variable instead of repeating the number.
    const prediction = ir.contract?.prediction;
    if (typeof prediction === 'number' && Number.isFinite(prediction)) {
        vars.push({ name: 'prediction', seed: prediction });
    }
    const bulk = bulkCount(ir);
    if (bulk !== undefined) vars.push({ name: 'bulk_count', seed: bulk });
    const takeProfit = riskLimit(ir.risk?.takeProfit);
    const stopLoss = riskLimit(ir.risk?.stopLoss);
    const maxRuns = riskLimit(ir.risk?.maxRuns);
    if (takeProfit !== undefined) vars.push({ name: 'take_profit', seed: takeProfit });
    if (stopLoss !== undefined) vars.push({ name: 'stop_loss', seed: stopLoss });
    if (maxRuns !== undefined) vars.push({ name: 'max_runs', seed: maxRuns });
    return vars;
}

function hasVariable(ir: StrategyIR, name: string): boolean {
    return nativeVariables(ir).some(v => v.name === name);
}

// Compose take profit, stop loss and max trades from native total_profit /
// total_runs comparisons against the seeded limit variables. Returns a negated
// "any limit hit" condition so the after-purchase stack keeps trading only
// while the session is inside limits.
function buildSessionStopGuard(doc: XMLDocument, ir: StrategyIR): Element | null {
    const parts: Element[] = [];
    const takeProfit = riskLimit(ir.risk?.takeProfit);
    const stopLoss = riskLimit(ir.risk?.stopLoss);
    const maxRuns = riskLimit(ir.risk?.maxRuns);
    if (takeProfit !== undefined) {
        const operand = hasVariable(ir, 'take_profit') ? createVariablesGet(doc, 'take_profit') : createMathNumber(doc, takeProfit);
        parts.push(createLogicCompare(doc, 'GTE', createTotalProfit(doc), operand));
    }
    if (stopLoss !== undefined) {
        const operand = hasVariable(ir, 'stop_loss') ? createNegate(doc, createVariablesGet(doc, 'stop_loss')) : createNegateNumber(doc, stopLoss);
        parts.push(createLogicCompare(doc, 'LTE', createTotalProfit(doc), operand));
    }
    if (maxRuns !== undefined) {
        const operand = hasVariable(ir, 'max_runs') ? createVariablesGet(doc, 'max_runs') : createMathNumber(doc, maxRuns);
        parts.push(createLogicCompare(doc, 'GTE', createTotalRuns(doc), operand));
    }
    if (!parts.length) return null;
    let condition = parts[0];
    for (let i = 1; i < parts.length; i++) condition = createLogicOr(doc, condition, parts[i]);
    return createLogicNegate(doc, condition);
}

// Consecutive losses required before classic martingale multiplies the stake;
// 1 (the default) is enough to trigger recovery after a single loss.
function martingaleAfterLosses(ir: StrategyIR): number {
    const raw = ir.martingale?.after_losses;
    return typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;
}

// Stake progression expressed with variables instead of a registered block:
// classic martingale multiplies after every loss and resets on a win, keeping a
// running loss counter; reverse martingale does the opposite.
function buildStakeUpdate(doc: XMLDocument, ir: StrategyIR): Element | null {
    const reverse = reverseMartingaleCap(ir);
    const classic = !!ir.martingale && !reverse;
    if (!classic && !reverse) return null;
    const win = createContractCheck(doc, 'win');
    const scale = () =>
        createVariablesSet(doc, 'stake', createMathArithmetic(doc, 'MULTIPLY', createVariablesGet(doc, 'stake'), createVariablesGet(doc, 'martingale')));

    if (reverse) {
        return createControlsIf(doc, win, scale(), createVariablesSet(doc, 'stake', createVariablesGet(doc, 'base_stake')));
    }

    // Reset to the seeded base stake rather than a duplicated literal.
    const winSet = createVariablesSet(doc, 'stake', createVariablesGet(doc, 'base_stake'));
    appendNext(doc, winSet, createVariablesSet(doc, 'losses', createMathNumber(doc, 0)));

    const increment = createMathChange(doc, 'losses', 1);
    const after = martingaleAfterLosses(ir);
    if (after > 1) {
        // Wait until the loss streak reaches the configured threshold before
        // multiplying; 1 (default) needs no gate and reacts to a single loss.
        const recovered = createControlsIf(
            doc,
            createLogicCompare(doc, 'GTE', createVariablesGet(doc, 'losses'), createMathNumber(doc, after)),
            scale()
        );
        appendNext(doc, increment, recovered);
    } else {
        appendNext(doc, increment, scale());
    }
    return createControlsIf(doc, win, winSet, increment);
}

function buildAfterPurchase(doc: XMLDocument, ir: StrategyIR): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'after_purchase');
    block.setAttribute('x', '720');
    block.setAttribute('y', '248');

    // Continue into the next cycle only while inside session limits.
    const continueBlocks: Element[] = [];
    const update = buildStakeUpdate(doc, ir);
    if (update) continueBlocks.push(update);
    continueBlocks.push(createTradeAgain(doc));
    const continueHead = chainStatements(doc, continueBlocks);

    const guard = buildSessionStopGuard(doc, ir);
    const head = guard ? createControlsIf(doc, guard, continueHead) : continueHead;

    const riskBlocks = capabilitiesByPlacement(ir, 'after_purchase')
        .filter(cap => !isNativeCapability(cap))
        .map(c => createCapabilityBlock(doc, c));
    const statement = doc.createElement('statement');
    statement.setAttribute('name', 'AFTERPURCHASE_STACK');
    statement.appendChild(chainStatements(doc, [...riskBlocks, head]));
    block.appendChild(statement);

    return block;
}
 
function buildIndicatorBlock(doc: XMLDocument, indicator: IndicatorRef, y: number): Element {
    const blockType = `${indicator.name}_statement`;
    const block = doc.createElement('block');
    block.setAttribute('type', blockType);
    block.setAttribute('x', '0');
    block.setAttribute('y', String(y));

    block.appendChild(createField(doc, 'VARIABLE', indicator.name));

    const statement = doc.createElement('statement');
    statement.setAttribute('name', 'STATEMENT');

    const inputList = doc.createElement('block');
    inputList.setAttribute('type', 'input_list');
    const inputListValue = doc.createElement('value');
    inputListValue.setAttribute('name', 'INPUT_LIST');
    const tickList = doc.createElement('block');
    tickList.setAttribute('type', 'ticks');
    inputListValue.appendChild(tickList);
    inputList.appendChild(inputListValue);

    const period = doc.createElement('block');
    period.setAttribute('type', 'period');
    const periodValue = doc.createElement('value');
    periodValue.setAttribute('name', 'PERIOD');
    periodValue.appendChild(createShadowNumber(doc, indicator.period, 'math_number'));
    period.appendChild(periodValue);

    appendNext(doc, inputList, period);
    statement.appendChild(inputList);
    block.appendChild(statement);

    return block;
}
 
function buildAnalysisBlock(doc: XMLDocument, ticks: number, y: number): Element {
    const block = doc.createElement('block');
    block.setAttribute('type', 'ai_digit_frequency');
    block.setAttribute('x', '400');
    block.setAttribute('y', String(y));
    block.appendChild(createField(doc, 'TICKS', String(ticks)));
    return block;
}
 
export function strategyToXml(ir: StrategyIR): string {
    ir = normalizeStrategyCapabilities(ir);
    // A namespaced document plus an explicit xmlns would serialize duplicate attributes.
    const doc = document.implementation.createDocument(null, 'xml', null);
    const root = doc.documentElement;
    root.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    root.setAttribute('collection', 'false');
    root.setAttribute('is_dbot', 'true');
 
    const nativeVars = nativeVariables(ir);
    const declared = nativeVars.map(variable => variable.name);
    // The journal logger joins its message into this variable before notifying.
    if (ir.contract?.category === 'digits') declared.push('journal_text');
    const variables = doc.createElement('variables');
    for (const name of declared) {
        const node = doc.createElement('variable');
        node.setAttribute('type', '');
        node.setAttribute('id', `ai_${name}_var`);
        node.textContent = name;
        variables.appendChild(node);
    }
    root.appendChild(variables);
 
    // Multiplier and accumulator options have no expiry; duration is optional there.
    const needsDuration = ir.contract?.tradeType !== 'multiplier' && ir.contract?.tradeType !== 'accumulator';
    if (!ir.market || !ir.contract || (needsDuration && !ir.duration) || ir.stake === undefined) {
        throw new Error('Incomplete strategy: market, contract, duration and stake are required.');
    }
 
    const tradeDefinition = doc.createElement('block');
    tradeDefinition.setAttribute('type', 'trade_definition');
    tradeDefinition.setAttribute('x', '0');
    tradeDefinition.setAttribute('y', '0');
 
    const tradeOptionsStatement = doc.createElement('statement');
    tradeOptionsStatement.setAttribute('name', 'TRADE_OPTIONS');
    tradeOptionsStatement.appendChild(buildTradeOptionsChain(doc, ir.market, ir.contract));
    tradeDefinition.appendChild(tradeOptionsStatement);
 
    const submarketStatement = doc.createElement('statement');
    submarketStatement.setAttribute('name', 'SUBMARKET');
    submarketStatement.appendChild(buildTradeOptionsBlock(doc, ir));
    tradeDefinition.appendChild(submarketStatement);
 
    if (nativeVars.length) {
        // Seed every setting once at start so the first trade and the stop
        // guard read consistent values from named variables. `fromVar` entries
        // copy an earlier seed (base_stake) instead of repeating its literal.
        const initStatement = doc.createElement('statement');
        initStatement.setAttribute('name', 'INITIALIZATION');
        const seeds = nativeVars.map(v =>
            createVariablesSet(doc, v.name, v.fromVar ? createVariablesGet(doc, v.fromVar) : createMathNumber(doc, v.seed))
        );
        initStatement.appendChild(chainStatements(doc, seeds));
        tradeDefinition.appendChild(initStatement);
    }
 
    root.appendChild(tradeDefinition);
    root.appendChild(buildDuringPurchase(doc));
    root.appendChild(buildAfterPurchase(doc, ir));
 
    root.appendChild(buildBeforePurchase(doc, ir));
 
    let indicatorY = 800;
    for (const indicator of ir.indicators) {
        root.appendChild(buildIndicatorBlock(doc, indicator, indicatorY));
        indicatorY += 200;
    }
 
    let analysisY = 800;
    for (const analysis of ir.analysis) {
        if (analysis.kind === 'digit_frequency') {
            root.appendChild(buildAnalysisBlock(doc, analysis.ticks, analysisY));
            analysisY += 100;
        }
    }
 
    const serializer = new XMLSerializer();
    return serializer.serializeToString(doc);
}
 