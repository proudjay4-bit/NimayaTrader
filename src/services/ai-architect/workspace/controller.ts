import type { Modification, RiskRef, StrategyIR } from '../types';
import { strategyToXml } from '../translator/xml-translator';
import { validateXml, validateWorkspace } from '../validation/validator';
 
export interface WorkspaceLoadResult {
    ok: boolean;
    error?: string;
    loadedXml?: string;
}
 
function getWorkspace(): any | null {
    return (window as any).Blockly?.derivWorkspace ?? null;
}
 
function setFieldValue(workspace: any, blockType: string, fieldName: string, value: string) {
    const block = workspace.getAllBlocks().find((b: any) => b.type === blockType);
    if (block) {
        const field = block.getField(fieldName);
        if (field) field.setValue(value);
    }
}
 
function setShadowNumber(workspace: any, blockType: string, inputName: string, value: number): boolean {
    const block = workspace.getAllBlocks().find((b: any) => b.type === blockType);
    if (!block) return false;
    const input = block.getInput(inputName);
    if (!input) return false;
    const target = input.connection?.targetBlock?.();
    if (target && target.getField?.('NUM')) {
        target.setFieldValue(String(value), 'NUM');
        return true;
    }
    return false;
}
 
export function getCurrentXml(): string {
    const workspace = getWorkspace();
    if (!workspace) return '';
    const dom = (window as any).Blockly.Xml.workspaceToDom(workspace);
    return (window as any).Blockly.Xml.domToPrettyText(dom);
}
 
// New bots leave the bulk DIGIT blank so the block inherits the trade options
// PREDICTION at runtime. Older XML still carries an explicit bulk DIGIT; the
// trade options block creates its own default prediction shadow (1) when the
// mutation declares one and the XML deserializer only records <shadow> values
// via setShadowDom, so align the live PREDICTION input with that legacy digit.
function reconcileTradeOptionsPrediction(workspace: any) {
    const blocks = workspace.getAllBlocks();
    const bulk = blocks.find((b: any) => b.type === 'ai_bulk_purchase');
    const options = blocks.find((b: any) => b.type === 'trade_definition_tradeoptions');
    if (!bulk || !options) return;
    // A blank bulk digit must inherit the prediction untouched (Number('') is 0).
    const raw = String(bulk.getFieldValue?.('DIGIT') ?? '').trim();
    if (!/^\d$/.test(raw)) return;
    const input = options.getInput('PREDICTION');
    const target = input?.connection?.targetBlock?.();
    if (target?.getField?.('NUM')) target.setFieldValue(raw, 'NUM');
}

export function loadStrategyIntoWorkspace(ir: StrategyIR): WorkspaceLoadResult {
    try {
        const xml = strategyToXml(ir);
        return loadXmlIntoWorkspace(xml, ir.risk);
    } catch (e: any) {
        return { ok: false, error: e?.message ?? String(e) };
    }
}
 
// Synchronous shared import/build path. Never clear a workspace before validation
// and snapshotting, and restore the snapshot if Blockly rejects or alters the load.
export function loadXmlIntoWorkspace(xml: string, risk?: RiskRef): WorkspaceLoadResult {
    const workspace = getWorkspace();
    if (!workspace) return { ok: false, error: 'Workspace not available.' };
    const validation = validateXml(xml, risk);
    if (!validation.ok) return { ok: false, error: validation.issues.map(issue => issue.message).join(' ') };
    const Blockly = (window as any).Blockly;
    try {
        const dom = Blockly.utils?.xml?.textToDom
            ? Blockly.utils.xml.textToDom(xml)
            : new DOMParser().parseFromString(xml, 'application/xml').documentElement;
        const snapshot = Blockly.Xml.workspaceToDom(workspace).cloneNode(true);
        const previousGroup = Blockly.Events.getGroup?.() ?? false;
        Blockly.Events.setGroup(`dbot-load${Date.now()}`);
        try {
            Blockly.Xml.clearWorkspaceAndLoadFromXml(dom, workspace);
            reconcileTradeOptionsPrediction(workspace);
            workspace.cleanUp();
            const loadedXml = getCurrentXml();
            const loadedValidation = validateXml(loadedXml, risk);
            if (!loadedValidation.ok) throw new Error(loadedValidation.issues.map(issue => issue.message).join(' '));
            return { ok: true, loadedXml };
        } catch (e: any) {
            try {
                Blockly.Xml.clearWorkspaceAndLoadFromXml(snapshot, workspace);
            } catch (rollbackError: any) {
                throw new Error(`${e?.message ?? String(e)}; workspace restoration failed: ${rollbackError?.message ?? String(rollbackError)}`);
            }
            throw e;
        } finally {
            Blockly.Events.setGroup(previousGroup);
        }
    } catch (e: any) {
        return { ok: false, error: e?.message ?? String(e) };
    }
}
 
export function highlightBlock(blockId: string): boolean {
    const workspace = getWorkspace();
    if (!workspace) return false;
    const block = workspace.getBlockById(blockId);
    if (!block) return false;
    workspace.centerOnBlock(blockId, true);
    block.select();
    return true;
}
 
export function highlightBlockByType(blockType: string): boolean {
    const workspace = getWorkspace();
    if (!workspace) return false;
    const block = workspace.getAllBlocks().find((b: any) => b.type === blockType);
    if (!block) return false;
    return highlightBlock(block.id);
}
 
export function applyModification(mod: Modification): { ok: boolean; message: string } {
    const workspace = getWorkspace();
    if (!workspace) return { ok: false, message: 'Workspace not available.' };
 
    switch (mod.target) {
        case 'stake': {
            const stake = Number(mod.value);
            if (!Number.isFinite(stake) || stake <= 0) return { ok: false, message: 'Invalid stake value.' };
            const tradeOptions = workspace.getAllBlocks().find((b: any) => b.type === 'trade_definition_tradeoptions');
            if (!tradeOptions) return { ok: false, message: 'Trade options block not found.' };
            const amountTarget = tradeOptions.getInput('AMOUNT')?.connection?.targetBlock?.();
            if (amountTarget && amountTarget.type === 'variables_get') {
                // Martingale: the stake is a variable seeded once at start; the
                // base stake may itself live in `base_stake`, so follow the
                // initialization chain and update the numeric assignment.
                const varName = amountTarget.getFieldValue('VAR');
                let updated = 0;
                for (const b of workspace.getAllBlocks()) {
                    if (b.type !== 'variables_set' || b.getFieldValue('VAR') !== varName) continue;
                    const valueBlock = b.getInput('VALUE')?.connection?.targetBlock?.();
                    if (valueBlock && valueBlock.type === 'math_number' && valueBlock.getField('NUM')) {
                        valueBlock.setFieldValue(String(stake), 'NUM');
                        updated += 1;
                    } else if (valueBlock && valueBlock.type === 'variables_get') {
                        const source = valueBlock.getFieldValue('VAR');
                        for (const seed of workspace.getAllBlocks()) {
                            if (seed.type !== 'variables_set' || seed.getFieldValue('VAR') !== source) continue;
                            const seedValue = seed.getInput('VALUE')?.connection?.targetBlock?.();
                            if (seedValue?.type === 'math_number' && seedValue.getField('NUM')) {
                                seedValue.setFieldValue(String(stake), 'NUM');
                                updated += 1;
                            }
                        }
                    }
                }
                if (updated === 0) return { ok: false, message: 'Could not locate the base stake assignment.' };
                return { ok: true, message: `Base stake updated to ${stake} (Martingale, ${updated} assignment(s)).` };
            }
            if (!setShadowNumber(workspace, 'trade_definition_tradeoptions', 'AMOUNT', stake)) {
                return { ok: false, message: 'Could not update the stake value.' };
            }
            return { ok: true, message: `Stake updated to ${stake}.` };
        }
        case 'duration': {
            const value = Number(mod.value);
            if (!Number.isFinite(value) || value <= 0) return { ok: false, message: 'Invalid duration value.' };
            if (!setShadowNumber(workspace, 'trade_definition_tradeoptions', 'DURATION', value)) {
                return { ok: false, message: 'Could not update the duration value.' };
            }
            if (mod.duration) setFieldValue(workspace, 'trade_definition_tradeoptions', 'DURATIONTYPE_LIST', mod.duration.unit);
            return { ok: true, message: `Duration updated to ${value}${mod.duration ? ` ${mod.duration.unit}` : ''}.` };
        }
        case 'symbol': {
            const market = mod.market;
            if (!market) return { ok: false, message: 'No market provided for symbol change.' };
            setFieldValue(workspace, 'trade_definition_market', 'MARKET_LIST', market.market);
            setFieldValue(workspace, 'trade_definition_market', 'SUBMARKET_LIST', market.submarket);
            setFieldValue(workspace, 'trade_definition_market', 'SYMBOL_LIST', market.symbol);
            return { ok: true, message: `Symbol updated to ${market.display ?? market.symbol}.` };
        }
        case 'contract': {
            const contract = mod.contract;
            if (!contract) return { ok: false, message: 'No contract details provided.' };
            setFieldValue(workspace, 'trade_definition_tradetype', 'TRADETYPECAT_LIST', contract.category);
            setFieldValue(workspace, 'trade_definition_tradetype', 'TRADETYPE_LIST', contract.tradeType);
            setFieldValue(workspace, 'trade_definition_contracttype', 'TYPE_LIST', contract.contractType);
            setFieldValue(workspace, 'purchase', 'PURCHASE_LIST', contract.purchaseList);
            return { ok: true, message: `Contract updated to ${contract.purchaseList}.` };
        }
        case 'prediction': {
            const prediction = Number(mod.value);
            if (Number.isNaN(prediction)) return { ok: false, message: 'Invalid prediction value.' };
            // Changing prediction on an existing non-prediction contract requires rebuilding.
            const tradeOptions = workspace.getAllBlocks().find((b: any) => b.type === 'trade_definition_tradeoptions');
            if (!tradeOptions) return { ok: false, message: 'Trade options block not found.' };
            const mutation = tradeOptions.mutationToDom?.() ?? tradeOptions.domToMutation?.();
            if (mutation) {
                mutation.setAttribute('has_prediction', 'true');
                tradeOptions.domToMutation?.(mutation);
            }
            const predictionTarget = tradeOptions.getInput('PREDICTION')?.connection?.targetBlock?.();
            if (predictionTarget?.type === 'variables_get') {
                // New bots read the seeded prediction variable: update its seed
                // so trade options, the bulk leg and the entry gates follow.
                const varName = predictionTarget.getFieldValue('VAR');
                let updated = 0;
                for (const b of workspace.getAllBlocks()) {
                    if (b.type !== 'variables_set' || b.getFieldValue('VAR') !== varName) continue;
                    const valueBlock = b.getInput('VALUE')?.connection?.targetBlock?.();
                    if (valueBlock && valueBlock.type === 'math_number' && valueBlock.getField('NUM')) {
                        valueBlock.setFieldValue(String(prediction), 'NUM');
                        updated += 1;
                    }
                }
                if (updated === 0) return { ok: false, message: 'Could not locate the prediction seed assignment.' };
                return { ok: true, message: `Prediction updated to ${prediction}; trade options and entry gates follow it.` };
            }
            setShadowNumber(workspace, 'trade_definition_tradeoptions', 'PREDICTION', prediction);
            return { ok: true, message: `Prediction updated to ${prediction}.` };
        }
        case 'martingale': {
            // Martingale is not a single built-in block; it is a management strategy.
            // For now we record the intent and apply via a reusable block if available.
            return {
                ok: false,
                message: 'Martingale modification requires adding the management strategy block manually or rebuilding the bot.',
            };
        }
        case 'add_analysis': {
            if (!mod.analysis) return { ok: false, message: 'No analysis provided.' };
            return { ok: true, message: `Analysis ${mod.analysis.kind} (${mod.analysis.ticks} ticks) added by rebuilding the bot.` };
        }
        case 'add_indicator': {
            if (!mod.indicator) return { ok: false, message: 'No indicator provided.' };
            return { ok: true, message: `Indicator ${mod.indicator.name}(${mod.indicator.period}) added by rebuilding the bot.` };
        }
        case 'risk': {
            if (!mod.risk) return { ok: false, message: 'No risk settings provided.' };
            return { ok: false, message: 'Risk changes require rebuilding the native after_purchase risk blocks before execution.' };
        }
        default:
            return { ok: false, message: `Unsupported modification target: ${(mod as any).target}` };
    }
}
 
export function workspaceHasErrors(): string[] {
    return validateWorkspace().issues.filter(issue => issue.severity === 'error').map(issue => issue.message);
}
 