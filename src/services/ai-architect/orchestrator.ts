import { addMessage, getConversation, updateConversation } from './conversations/manager';
import type { ActivityEntry, CapabilityRef, Conversation, MarketRef, Modification, StrategyIR } from './types';
import { parseStrategy } from './nlu/parser';
import { planStrategy } from './planner/planner';
import { ensureCapabilityBlocks } from './blocks/capabilities';
import { getCapabilityDef, isNativeCapability, normalizeStrategyCapabilities, withDefaultRiskScaffold } from './blocks/capability-catalog';
import { getAiBlockSpec, getAiBlockSpecs, registerPersistedAiBlocks } from './blocks/custom-block-engine';
import { registerUserLogicBlock } from './blocks/user-blocks';
import { CONTRACT_REGISTRY, describeContractRegistry, findContractByText, getBlockRegistry, getContractKnowledge } from './knowledge/registries';
import { applyModification, getCurrentXml, highlightBlockByType, loadStrategyIntoWorkspace, loadXmlIntoWorkspace } from './workspace/controller';
import { validateWorkspace } from './validation/validator';
import { isBotRunning, startExecution, stopExecution } from './execution/controller';
 
export interface OrchestratorResult {
    conversation: Conversation;
    agentText: string;
    activity: { kind: string; message: string }[];
    loadedXml?: string;
}
 
let workspaceOwner: string | null = null;
let ownedXml = '';
 
function withoutLayout(xml: string): string {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    doc.querySelectorAll('block').forEach(block => {
        for (const attribute of ['x', 'y', 'collapsed']) block.removeAttribute(attribute);
    });
    return new XMLSerializer().serializeToString(doc);
}
 
function captureOwnedWorkspace() {
    if (!workspaceOwner) return;
    const xml = getCurrentXml();
    // Disposing the builder empties Blockly; keep the saved bot available for restoration.
    if (!xml || !new DOMParser().parseFromString(xml, 'application/xml').querySelector('block')) {
        workspaceOwner = null;
        ownedXml = '';
        return;
    }
    if (xml !== ownedXml && getConversation(workspaceOwner)) {
        const layoutOnly = withoutLayout(xml) === withoutLayout(ownedXml);
        updateConversation(workspaceOwner, layoutOnly ? { xml } : { xml, strategy: null, validation: null });
        ownedXml = xml;
    }
}
 
function registerXmlCapabilities(xml: string) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) return;
    // User-registered blocks may not be loaded yet (fresh page, another tab);
    // restore them before Blockly is asked to deserialize the saved bot.
    registerPersistedAiBlocks();
    const slugs = new Set(Array.from(doc.querySelectorAll('block')).map(block => block.getAttribute('type') ?? '')
        .filter(type => type.startsWith('ai_')).map(type => type.slice(3)));
    // Old saved bots may still contain ai_ blocks for capabilities that new
    // builds compose natively, so every ai_ slug in the XML must be available
    // before Blockly loads it.
    ensureCapabilityBlocks([...slugs].filter(slug => getCapabilityDef(slug)).map(slug => ({ slug, params: {} })));
}
 
export async function activateConversation(conversation: Conversation): Promise<void> {
    if (isBotRunning()) throw new Error('Stop the running bot before switching or changing strategies.');
    captureOwnedWorkspace();
    if (workspaceOwner === conversation.id) return;
    const current = getConversation(conversation.id) ?? conversation;
    if (current.xml) {
        registerXmlCapabilities(current.xml);
        const restored = await loadXmlIntoWorkspace(current.xml);
        if (!restored.ok) throw new Error(`Could not restore this chat's bot: ${restored.error}`);
        ownedXml = getCurrentXml();
        workspaceOwner = current.id;
    } else {
        workspaceOwner = null;
        ownedXml = '';
    }
}
 
function describeStrategy(ir: StrategyIR): string {
    const parts: string[] = [];
    if (ir.market) parts.push(`Market: ${ir.market.display ?? ir.market.symbol}`);
    if (ir.contract) {
        const known = getContractKnowledge(ir.contract.purchaseList);
        const extras: string[] = [];
        if (ir.contract.prediction !== undefined) extras.push(`digit/tick ${ir.contract.prediction}`);
        if (ir.contract.barrier !== undefined) extras.push(`barrier ${ir.contract.barrier}`);
        if (ir.contract.secondBarrier !== undefined) extras.push(`second barrier ${ir.contract.secondBarrier}`);
        if (ir.contract.multiplier !== undefined) extras.push(`multiplier x${ir.contract.multiplier}`);
        if (ir.contract.growthRate !== undefined) extras.push(`growth ${ir.contract.growthRate}%`);
        if (ir.contract.takeProfit !== undefined) extras.push(`take profit ${ir.contract.takeProfit}`);
        if (ir.contract.stopLoss !== undefined) extras.push(`stop loss ${ir.contract.stopLoss}`);
        parts.push(`Contract: ${known?.label ?? ir.contract.purchaseList}${extras.length ? ` (${extras.join(', ')})` : ''}`);
    }
    if (ir.hedge) {
        const twin = getContractKnowledge(ir.hedge.counterpart.purchaseList);
        parts.push(`Hedge: buys ${twin?.label ?? ir.hedge.counterpart.purchaseList} alongside the main contract every cycle (dual purchase)`);
    }
    if (ir.stake !== undefined) parts.push(`Stake: ${ir.stake}`);
    if (ir.duration) parts.push(`Duration: ${ir.duration.value} ${ir.duration.unit}`);
    if (ir.martingale) parts.push(`Martingale factor: ${ir.martingale.factor}`);
    if (ir.capabilities?.length) parts.push(`AI blocks: ${ir.capabilities.map(c => getCapabilityDef(c.slug)?.displayName ?? c.slug).join(', ')}`);
    if (ir.indicators.length || ir.analysis.length) parts.push('Standalone analysis blocks are not automatic entry conditions.');
    return parts.join(' | ') || 'No strategy details parsed.';
}

function describeBlockRegistry(): string {
    const registry = getBlockRegistry();
    if (!registry.length) {
        const specs = getAiBlockSpecs().map(spec => `• ${spec.displayName} [${spec.type}] — ${spec.description}`);
        return [
            'Blockly is still loading, so only the AI blocks are known right now:',
            ...specs,
            'Open the Bot Builder workspace and ask again for the full native catalogue.',
        ].join('\n');
    }
    const groups = new Map<string, string[]>();
    for (const block of registry) {
        const group = block.category || (block.isAi ? 'AI Blocks' : 'Other');
        const shape = block.output ? `returns ${block.output}` : block.hasPrevious ? 'statement' : 'block';
        groups.set(group, [...(groups.get(group) ?? []), `• ${block.displayName} [${block.type}] — ${shape}`]);
    }
    const sections = [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([group, items]) => `${group}\n${items.join('\n')}`);
    return [
        `Workspace blocks: ${registry.length} in ${groups.size} categories.`,
        ...sections,
        'Ask "explain the <block name>" for its inputs, fields and connection rules.',
    ].join('\n\n');
}

function blockMatchScore(block: { type: string; displayName: string }, lower: string): number {
    const type = block.type.toLowerCase();
    const name = block.displayName.toLowerCase();
    if (lower.includes(type)) return type.length + 20;
    if (name && lower.includes(name)) return name.length + 10;
    const tokens = lower.match(/[a-z_]{3,}/g) ?? [];
    let score = 0;
    for (const token of tokens) {
        if (type === token) score += 10;
        else if (type.startsWith(token) || type.includes(`_${token}`)) score += 3;
        else if (name.split(/\s+/).some(word => word === token)) score += 4;
    }
    return score;
}

function explainBlockByText(text: string): string {
    const registry = getBlockRegistry();
    if (!registry.length) return 'Blockly is still loading, so I cannot inspect that block yet. Open the Bot Builder workspace and ask again.';
    const lower = text.toLowerCase();
    const ranked = registry
        .map(block => ({ block, score: blockMatchScore(block, lower) }))
        .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (!best || best.score < 3) {
        const suggestions = ranked
            .filter(entry => entry.block.isAi)
            .slice(0, 8)
            .map(entry => `• ${entry.block.displayName} [${entry.block.type}]`);
        return [
            'I could not identify that block. Use its name or type id, for example "explain the last_digit block".',
            suggestions.length ? `AI blocks you can ask about:\n${suggestions.join('\n')}` : '',
        ]
            .filter(Boolean)
            .join('\n');
    }
    const block = best.block;
    const spec = block.isAi ? getAiBlockSpec(block.type) : undefined;
    const lines = [
        `${block.displayName} [${block.type}]`,
        block.category ? `Category: ${block.category}` : '',
        block.description || spec?.description || '',
        block.message ? `Shape: ${block.message}` : '',
        block.output ? `Output: ${block.output}` : block.hasPrevious ? 'Statement block: connects above and below other stack blocks.' : 'No output connection.',
        block.hasPrevious ? 'Connections: previous (top) and next (bottom) statement slots.' : '',
        block.mutable ? 'Supports mutations: extra clauses/inputs can be added at runtime.' : '',
    ];
    if (block.inputs.length) {
        lines.push(
            `Inputs: ${block.inputs
                .map(input => `${input.name} (${input.type}${input.check ? `, accepts ${String(input.check)}` : ''})`)
                .join('; ')}`
        );
    }
    if (block.fields.length) {
        lines.push(
            `Fields: ${block.fields
                .map(field => `${field.name} (${field.type}${field.options?.length ? `: ${field.options.slice(0, 12).join(', ')}` : ''})`)
                .join('; ')}`
        );
    }
    if (spec) {
        lines.push(`Purpose: ${spec.purpose}`, `Usage: ${spec.usage}`, `Example: ${spec.example}`);
    }
    return lines.filter(Boolean).join('\n');
}

function explainContractByText(text: string): string {
    const contract = findContractByText(text);
    if (!contract) {
        const suggestions = CONTRACT_REGISTRY.slice(0, 10).map(entry => `• ${entry.label} [${entry.id}]`);
        return [
            'I could not identify that contract type. Try "explain the Even contract" or "how does Touch work".',
            `Contract families I know:\n${suggestions.join('\n')}`,
        ].join('\n');
    }
    const support = contract.buildAsTrade
        ? 'Build support: yes — it can drive the bot\'s main trade definition and be bought as a multi-contract leg.'
        : contract.buildAsLeg
          ? 'Build support: available as a leg in the dual/bulk buy-together blocks; not as the main trade definition.'
          : 'Build support: not composable in the bot builder; it is offered in dtrader with its own controls.';
    return [
        `${contract.label} [${contract.id}${contract.id !== contract.code ? ` · buys ${contract.code}` : ''}]`,
        `Family: ${contract.family} (trade type ${contract.tradeType}, category ${contract.category})`,
        `Needs: ${contract.needs === 'nothing' ? 'no extra input' : contract.needs}`,
        `Requirement: ${contract.requirement}`,
        `How it works: ${contract.mechanics}`,
        `Duration: ${contract.duration}`,
        support,
        contract.notes ? `Note: ${contract.notes}` : '',
    ]
        .filter(Boolean)
        .join('\n');
}
 
function mergeCapabilities(base: CapabilityRef[], patch: CapabilityRef[]): CapabilityRef[] {
    return [...new Map([...base, ...patch].map(cap => [cap.slug, cap])).values()];
}
 
function mergeStrategy(base: StrategyIR, patch: StrategyIR): StrategyIR {
    const riskPatch = Object.fromEntries(Object.entries(patch.risk ?? {}).filter(([, value]) => value !== undefined));
    return normalizeStrategyCapabilities({
        ...base, intent: 'build', raw: patch.raw,
        market: patch.market ?? base.market,
        contract: patch.contract ?? base.contract,
        hedge: patch.hedge ?? base.hedge,
        stake: patch.stake ?? base.stake,
        duration: patch.duration ?? base.duration,
        martingale: patch.martingale ?? base.martingale,
        indicators: patch.indicators.length ? patch.indicators : base.indicators,
        analysis: patch.analysis.length ? patch.analysis : base.analysis,
        capabilities: mergeCapabilities(base.capabilities ?? [], patch.capabilities ?? []),
        risk: { ...base.risk, ...riskPatch }, modifications: [], missing: [],
        unsupported: [...new Set([...base.unsupported, ...patch.unsupported])],
    });
}
 
function applyModificationsToStrategy(base: StrategyIR, mods: Modification[]): StrategyIR {
    const next: StrategyIR = { ...base, risk: { ...base.risk }, intent: 'build', modifications: [], missing: [] };
    for (const m of mods) {
        switch (m.target) {
            case 'stake':
                next.stake = Number(m.value);
                next.capabilities = (next.capabilities ?? []).map(cap => cap.slug === 'reverse_martingale'
                    ? { ...cap, params: { ...cap.params, base: next.stake! } } : cap);
                break;
            case 'duration': next.duration = m.duration ?? { value: Number(m.value), unit: next.duration?.unit ?? 't' }; break;
            case 'prediction': if (next.contract) next.contract = { ...next.contract, prediction: Number(m.value) }; break;
            case 'symbol': if (m.market) next.market = m.market; break;
            case 'contract': if (m.contract) next.contract = m.contract; break;
            case 'martingale': next.martingale = { ...next.martingale, factor: Number(m.value) }; break;
            case 'risk':
                if (m.risk) next.risk = { ...next.risk, ...Object.fromEntries(Object.entries(m.risk).filter(([, v]) => v !== undefined)) };
                break;
            case 'add_indicator':
                if (m.indicator) next.indicators = [...next.indicators.filter(i => i.name !== m.indicator!.name), m.indicator];
                break;
            case 'add_analysis':
                if (m.analysis) next.analysis = [...next.analysis.filter(a => a.kind !== m.analysis!.kind), m.analysis];
                break;
            case 'add_capability':
                if (m.capability) {
                    next.capabilities = mergeCapabilities(next.capabilities ?? [], [m.capability]);
                    const keys: Record<string, 'takeProfit' | 'stopLoss' | 'maxRuns'> = { take_profit: 'takeProfit', stop_loss: 'stopLoss', max_runs: 'maxRuns' };
                    const key = keys[m.capability.slug];
                    if (key) next.risk[key] = Number(m.capability.params[key === 'maxRuns' ? 'count' : 'amount']);
                }
                break;
        }
    }
    return normalizeStrategyCapabilities(next);
}
 
function resolveAnswer(base: StrategyIR, text: string): string {
    const pending = planStrategy({ ...base, missing: [] }).missing;
    if (pending.length !== 1 || !/^\d+(?:\.\d+)?$/.test(text.trim())) return text;
    if (/prediction/i.test(pending[0])) return `prediction ${text.trim()}`;
    if (/stake/i.test(pending[0])) return `stake ${text.trim()}`;
    return text;
}
 
export async function processUserMessage(
    conversation: Conversation,
    text: string,
    opts?: { market?: MarketRef; authoritative?: boolean; carry?: { stake: number; losses: number } }
): Promise<OrchestratorResult> {
    const activity: Pick<ActivityEntry, 'kind' | 'message'>[] = [];
    if (parseStrategy(text).intent === 'stop') {
        const result = stopExecution();
        addMessage(conversation.id, { role: 'user', text });
        activity.push({ kind: result.ok ? 'execute' : 'error', message: result.message });
        const updated = addMessage(conversation.id, { role: 'agent', text: result.message });
        return { conversation: updated ?? conversation, agentText: result.message, activity };
    }
    let strategy = conversation.strategy;
    let xml = conversation.xml;
    let validation = conversation.validation;
    let loadedXml: string | undefined;
    let agentText = '';
    let createdBlockTypes: string[] = [];
    let originalXml = '';
    let mutationStarted = false;
    try {
        await activateConversation(conversation);
        conversation = getConversation(conversation.id) ?? conversation;
        strategy = conversation.strategy;
        xml = conversation.xml;
        validation = conversation.validation;
        const parsed = parseStrategy(strategy ? resolveAnswer(strategy, text) : text);
        // Machine callers (Digits Intelligence) resolve the market from live
        // active_symbols, which covers symbols the text lexicon does not know.
        if (opts?.market && parsed.intent === 'build') parsed.market = opts.market;
        const intent = parsed.intent;
        let candidate = parsed;
        if (intent === 'build') {
            // A machine instruction (Digits Intelligence) states the whole
            // profile, so it replaces the previous strategy instead of merging
            // into it. Merging kept stale fields such as an old bulk size or an
            // entry gate the new signal had turned off.
            candidate = opts?.authoritative
                ? normalizeStrategyCapabilities(parsed)
                : strategy
                  ? mergeStrategy(strategy, parsed)
                  : normalizeStrategyCapabilities(parsed);
            if (!opts?.authoritative && strategy && /\bprediction\s+\d\b/i.test(parsed.raw) && !parsed.contract && strategy.contract) {
                candidate.contract = { ...strategy.contract, prediction: Number(parsed.raw.match(/prediction\s+(\d)\b/i)![1]) };
            }
        } else if (intent === 'modify' && strategy) {
            candidate = applyModificationsToStrategy(strategy, parsed.modifications);
            candidate.unsupported = [...new Set([...strategy.unsupported, ...parsed.unsupported])];
            candidate.missing = parsed.missing;
        }
        // Every built bot carries stake, martingale, take profit and stop loss;
        // explicit values from the request already merged above.
        if (intent === 'build') candidate = withDefaultRiskScaffold(candidate);
        // The analyser hands over its live losing streak so a rebuilt bot
        // resumes the recovery stake instead of resetting it.
        if (intent === 'build' && opts?.carry) {
            candidate = { ...candidate, carry: { stake: opts.carry.stake, losses: opts.carry.losses } };
        } else if (candidate.carry) {
            // Recovery state belongs to one analyser rebuild; a later chat edit
            // must not resurrect an old session's stake and loss counter.
            candidate = { ...candidate, carry: undefined };
        }
        const plan = planStrategy(candidate);
        activity.push({ kind: 'parse', message: `Parsed intent: ${intent}` });
        activity.push({ kind: 'plan', message: `Plan has ${plan.actions.length} actions, ${plan.missing.length} missing.` });
        if (plan.missing.length || plan.unsupported.length) {
            agentText = [...plan.missing, ...plan.unsupported.map(item => `Not supported: ${item}. No bot changes were applied.`)].join('\n\n');
            if (intent === 'build' && !conversation.xml) strategy = { ...candidate, missing: plan.missing };
        } else if (intent === 'build' || (intent === 'modify' && strategy)) {
            originalXml = getCurrentXml();
            // Capabilities that map onto native/utility blocks are composed by the
            // translator; only the ones needing engine helpers are registered.
            const registered = (candidate.capabilities ?? []).filter(cap => !isNativeCapability(cap));
            const results = ensureCapabilityBlocks(registered);
            if (results.length !== new Set(registered.map(c => c.slug)).size) throw new Error('A requested capability could not be registered. The bot was not changed.');
            createdBlockTypes = results.map(r => r.spec.type);
            for (const result of results) activity.push({
                kind: result.created ? 'block_create' : 'block_register',
                message: `${result.created ? 'Created and registered' : 'Reused'} AI block "${result.spec.displayName}" (${result.spec.type}).`,
            });
            mutationStarted = true;
            const result = loadStrategyIntoWorkspace(candidate);
            if (!result.ok) throw new Error(result.error ?? 'Failed to load bot.');
            const checked = validateWorkspace();
            if (!checked.ok) throw new Error(checked.issues.filter(i => i.severity === 'error').map(i => i.message).join('\n'));
            strategy = { ...candidate, intent: 'build', modifications: [], missing: [] };
            validation = checked;
            xml = getCurrentXml(); loadedXml = xml;
            workspaceOwner = conversation.id; ownedXml = xml;
            activity.push({ kind: 'xml', message: intent === 'build' ? 'Generated and loaded bot XML.' : 'Rebuilt the bot with your changes.' });
            activity.push({ kind: 'validate', message: 'Workspace validation passed.' });
            if (highlightBlockByType('before_purchase')) activity.push({ kind: 'workspace', message: 'Highlighted before_purchase block.' });
            agentText = [...results.map(r => `${r.created ? 'Created and registered' : 'Using'} block: ${r.spec.displayName}.`), intent === 'build' ? 'Built bot from your instructions.' : 'Modified existing bot.'].join('\n');
            if (intent === 'build') agentText += '\nSafety scaffold seeded as editable variables: stake, martingale, take profit and stop loss.';
            if (candidate.indicators.length || candidate.analysis.length) agentText += '\nAnalysis blocks are standalone; they do not control purchases unless connected to an entry condition.';
        } else if (intent === 'import_xml') {
            originalXml = getCurrentXml();
            const action = plan.actions.find(a => a.type === 'import_xml');
            if (!action || action.type !== 'import_xml') throw new Error('Please provide bot XML to import.');
            registerXmlCapabilities(action.xml);
            mutationStarted = true;
            const result = await loadXmlIntoWorkspace(action.xml);
            if (!result.ok) throw new Error(result.error ?? 'Import failed.');
            xml = getCurrentXml(); loadedXml = xml; strategy = null;
            validation = validateWorkspace(); workspaceOwner = conversation.id; ownedXml = xml;
            activity.push({ kind: 'xml', message: 'Imported and validated XML into this conversation.' });
            agentText = 'Imported XML. Previous strategy assumptions were cleared; simple field edits remain available.';
        } else if (intent === 'list_blocks') {
            agentText = describeBlockRegistry();
            activity.push({ kind: 'registry', message: `Listed ${getBlockRegistry().length} workspace blocks.` });
        } else if (intent === 'explain_block') {
            agentText = explainBlockByText(text);
            activity.push({ kind: 'registry', message: 'Explained a workspace block.' });
        } else if (intent === 'define_block') {
            const defined = registerUserLogicBlock(text);
            agentText = defined.message;
            activity.push({
                kind: defined.ok ? 'block_create' : 'error',
                message: defined.ok ? `Registered logic block ${defined.spec?.displayName} (${defined.spec?.type}).` : defined.message,
            });
        } else if (intent === 'list_contracts') {
            agentText = describeContractRegistry();
            activity.push({ kind: 'registry', message: `Listed ${CONTRACT_REGISTRY.length} contract types.` });
        } else if (intent === 'explain_contract') {
            agentText = explainContractByText(text);
            activity.push({ kind: 'registry', message: 'Explained a contract type.' });
        } else {
            if (!xml) throw new Error('This chat has no bot yet. Build or import a bot first.');
            if (intent === 'modify') {
                const supported = new Set(['stake', 'duration', 'prediction', 'symbol', 'contract']);
                if (parsed.modifications.some(m => !supported.has(m.target))) throw new Error('This imported or manually edited bot has no build description. Only field edits are supported; describe a new bot for structural changes.');
                originalXml = getCurrentXml(); mutationStarted = true;
                for (const mod of parsed.modifications) {
                    const result = applyModification(mod);
                    if (!result.ok) throw new Error(result.message);
                    activity.push({ kind: 'workspace', message: result.message });
                }
                const checked = validateWorkspace();
                if (!checked.ok) throw new Error(checked.issues.filter(i => i.severity === 'error').map(i => i.message).join('\n'));
                validation = checked; xml = getCurrentXml(); ownedXml = xml; loadedXml = xml;
                agentText = 'Modified and validated this chat\'s bot.';
            } else if (intent === 'test') {
                const result = await startExecution({ risk: strategy?.risk });
                agentText = result.message;
                activity.push({ kind: result.ok ? 'execute' : 'error', message: result.message });
            } else if (intent === 'export_xml') {
                xml = getCurrentXml(); agentText = 'Here is this chat\'s bot XML.';
            } else if (intent === 'explain') {
                agentText = strategy ? describeStrategy(strategy) : 'This bot was imported or manually edited. Export its XML to inspect the actual blocks; no previous build description is being assumed.';
            } else agentText = 'Describe a bot to build, a field to change, or ask to export or test it.';
        }
    } catch (error: any) {
        if (mutationStarted && originalXml && getCurrentXml() !== originalXml) {
            const restored = await loadXmlIntoWorkspace(originalXml);
            if (!restored.ok) activity.push({ kind: 'error', message: `Workspace restoration failed: ${restored.error}. The saved bot XML is unchanged.` });
        }
        strategy = conversation.strategy; xml = conversation.xml; validation = conversation.validation; loadedXml = undefined;
        agentText = `Request not applied: ${error?.message ?? String(error)}`;
        activity.push({ kind: 'error', message: agentText });
    }
    const parsedIntent = parseStrategy(text).intent;
    const userUpdated = addMessage(conversation.id, { role: 'user', text }, { strategy, xml, validation });
    if (!userUpdated) throw new Error('Conversation not found.');
    if (createdBlockTypes.length) updateConversation(conversation.id, { customBlocks: [...new Set([...conversation.customBlocks, ...createdBlockTypes])] });
    const final = addMessage(conversation.id, {
        role: 'agent', text: agentText,
        xml: parsedIntent === 'export_xml' && !activity.some(a => a.kind === 'error') ? xml ?? undefined : undefined,
        activity: activity.map(a => ({ ...a, id: `${Date.now()}-${Math.random()}`, ts: Date.now() })),
    }, { strategy, xml, validation });
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('ai-architect:conversation-updated', { detail: { id: conversation.id } }));
    }
    return { conversation: final ?? userUpdated, agentText, activity, loadedXml };
}
 
export function setConversationTitle(conversation: Conversation, text: string): Conversation {
    return updateConversation(conversation.id, { title: text.split('\n')[0].slice(0, 40) || 'Chat' }) ?? conversation;
}
 