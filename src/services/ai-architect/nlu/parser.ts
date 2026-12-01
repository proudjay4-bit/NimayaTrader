import type { AnalysisRef, CapabilityRef, ContractRef, Intent, Modification, RiskRef, StrategyIR } from '../types';
import { extractCapabilities } from '../blocks/capability-catalog';
import {
    CONTRACT_LEXICON,
    INDICATOR_LEXICON,
    UNIMPLEMENTED_INDICATORS,
    resolveMarketFromText,
} from './lexicon';
 
// Keep signs and non-finite values intact so validation can reject them instead
// of silently turning a negative limit into a positive one.
const NUM = '([+-]?(?:Infinity|NaN|(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?))(?!\\w|\\.\\d)';
 
// These clauses describe gates, analysis, or limits, not trade parameters.
const AUXILIARY = /\b(?:stop\s*loss(?:\s+(?:amount|limit))?|take\s*profit(?:\s+(?:amount|target))?|max(?:imum)?\s*(?:runs|trades)|bulk\s*(?:trades?|purchases?)(?:\s*(?:of|:|=)?\s*\d{1,2})?|entry\s*(?:point\s*)?(?:scanner|digit|signal)|digit\s*entry|enter\s*(?:when|on|if)\s*(?:the\s*)?(?:last\s*)?digit|scan\s*(?:for\s*)?entry|scanner|digit\s*frequency|frequency\s*(?:of|for)\s*(?:every|each|all|the)?\s*digits?|percentage\s*occurrence|most\s*frequent|least\s*frequent|rsi|ema|sma|bb|bollinger|macd|relative strength|exponential moving average|simple moving average)\b/i;
const CORE_PARAMETER = /\b(?:stake|amount|duration|martingale|factor|multiplier|prediction|contract|trade(?:s)?|buy|volatility|symbol|market)\b/i;
 
function tradeParameters(text: string): string {
    // A field boundary lets "entry digit under 3, stake 1, duration 5 ticks"
    // retain the explicit trade fields, without interpreting "under 3" as a contract.
    return text
        .split(/[,;\n]|\band\b(?!\s+(?:also\s+)?set\s+it\b)/i)
        .map(clause => {
            let remaining = clause;
            let result = '';
            let auxiliary = AUXILIARY.exec(remaining);
            while (auxiliary) {
                result += remaining.slice(0, auxiliary.index);
                const rest = remaining.slice(auxiliary.index + auxiliary[0].length);
                const nextField = CORE_PARAMETER.exec(rest);
                if (!nextField) return result;
                remaining = rest.slice(nextField.index);
                auxiliary = AUXILIARY.exec(remaining);
            }
            return result + remaining;
        })
        .join(' ')
        // A lookback is not a contract duration, even without an analysis keyword.
        .replace(/\b(?:last|recent|past)\s+[\d,]+\s*ticks?\b/gi, ' ');
}
 
function extractUnsupportedRules(text: string): string[] {
    const unsupported: string[] = [];
    if (/\b(?:remove|delete|disable|turn\s+off)\b/i.test(text)) {
        unsupported.push('Removing or disabling strategy features is not supported. No changes were applied; remove the feature in the workspace instead.');
    }
    if (/\btrailing[\s-]+(?:stop|loss)\b/i.test(text)) {
        unsupported.push('Trailing stops are not supported. Use a fixed session stop loss instead, or implement the rule manually.');
    }
    const indicatorNames = INDICATOR_LEXICON.flatMap(entry => entry.patterns.map(pattern => pattern.source)).join('|');
    const comparison = '(?:above|below|over|under|threshold|greater|less|higher|lower|reaches?|exceeds?|overbought|oversold|between|equals?)\\b|[<>=]';
    // Keep a contract's "Under 7" separate from a request to display RSI.
    const indicatorCondition = new RegExp(`(?:${indicatorNames})[^,;\\n]*?(?:${comparison})`, 'i');
    const hasIndicatorCondition = text.split(/\band\b|\bwith\b|\btrade(?:s)?\b/i).some(clause => indicatorCondition.test(clause));
    if (hasIndicatorCondition || (extractIndicators(text).length && /\bcross\w*\b/i.test(text))) {
        unsupported.push('Indicator threshold and crossing conditions are not supported. Indicators can be displayed, but cannot yet drive trade entry; configure the condition manually.');
    } else {
        // "after N losses" is a martingale delay, not an entry condition; drop it
        // before scanning for the words that describe a trade gate, but only when
        // the request is actually about martingale.
        const parameters = /\bmartingale\b/i.test(text)
            ? tradeParameters(text).replace(
                  /\b(?:after\s+\d{1,2}\s*(?:consecutive\s+)?loss(?:es)?|\d{1,2}\s*(?:consecutive\s+)?loss(?:es)?\s+(?:before|then)\s+martingale)\b/gi,
                  ' '
              )
            : tradeParameters(text);
        if (/\b(?:when|if|unless|until|after|before|only\s+(?:on|once)|based\s+on)\b|[<>]=?/i.test(parameters)) {
            unsupported.push('This trading condition is not supported. Use an entry digit gate or a consecutive-tick entry scanner, or configure the condition manually. An unconditional bot will not be generated.');
        }
    }
    return unsupported;
}
 
function detectIntent(text: string): Intent {
    const t = text.toLowerCase();
    if (/^\s*(?:```xml\s*)?(?:<\?xml[^>]*>\s*)?<(?:xml|block)\b/i.test(text)) return 'import_xml';
    if (/\b(generate|export|show|output|give|download|save)\b[^.]*\bxml\b/.test(t) || /\bxml\b[^.]*\b(export|download)\b/.test(t))
        return 'export_xml';
    if (/\b(import|load|inspect|check|fix|correct)\b[^.]*\bxml\b/.test(t) || /\bxml\b[^.]*\b(import|inspect)\b/.test(t))
        return 'import_xml';
    if (/\b(?:stop|halt)\s+(?:the\s+)?(?:bot|trading|it)\b/.test(t)) return 'stop';
    // "in the same run" describes one trade cycle, not an execution request.
    if (/(?<!same\s)\b(test|run|execute|start)\b/.test(t) && /\b(bot|strategy|it|demo)\b/.test(t)) return 'test';
    if (/\b(explain|describe|what does|how does|what is|summari[sz]e)\b/.test(t)) return 'explain';
    if (/\b(build|create|generate)\b[^.]*\b(bot|strategy)\b/.test(t)) return 'build';
    if (/\b(change|update|set|switch|modify|replace|increase|decrease|add|remove|delete|disable|turn off)\b/.test(t)) return 'modify';
    return 'build';
}
 
function extractNumber(text: string, patterns: RegExp[]): number | undefined {
    for (const re of patterns) {
        const m = text.match(re);
        if (m) {
            const raw = (m[1] ?? '').replace(/,/g, '');
            const n = parseFloat(raw);
            return n;
        }
    }
    return undefined;
}
 
function extractStake(text: string): number | undefined {
    return extractNumber(text, [
        new RegExp(`\\bstake\\s*(?:of|to|=|:)?\\s*\\$?${NUM}`, 'i'),
        new RegExp(`\\bamount\\s*(?:of|to|=|:)?\\s*\\$?${NUM}`, 'i'),
        new RegExp(`\\$${NUM}\\b`, 'i'),
        new RegExp(`${NUM}\\s*(?:usd|dollars?)\\b`, 'i'),
    ]);
}
 
function extractMartingale(text: string): number | undefined {
    return extractNumber(text, [
        new RegExp(`\\bmartingale\\s*(?:factor|multiplier)?\\s*(?:of|to|=|:)?\\s*${NUM}`, 'i'),
        new RegExp(`\\b(?:factor|multiplier)\\s*(?:of|to|=|:)?\\s*${NUM}`, 'i'),
    ]);
}

// "martingale factor 2 after 3 losses" delays the multiplier until the third
// consecutive loss; the phrase is parsed separately so the streak count is not
// mistaken for the factor.
function extractMartingaleDelay(text: string): number | undefined {
    return extractNumber(text, [
        new RegExp(`\\bafter\\s+(\\d{1,2})\\s*(?:consecutive\\s+)?loss(?:es)?`, 'i'),
        new RegExp(`\\b(\\d{1,2})\\s*(?:consecutive\\s+)?loss(?:es)?\\s+(?:before|then)\\s+martingale`, 'i'),
    ]);
}
 
function extractDuration(text: string): { value: number; unit: 't' | 's' | 'm' | 'h' | 'd' } | undefined {
    const m = text.match(new RegExp(`${NUM}\\s*(ticks?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\\b`, 'i'));
    if (!m) return undefined;
    const value = parseFloat(m[1]);
    const word = m[2].toLowerCase();
    let unit: 't' | 's' | 'm' | 'h' | 'd' = 't';
    if (word.startsWith('tick')) unit = 't';
    else if (word.startsWith('sec')) unit = 's';
    else if (word.startsWith('min')) unit = 'm';
    else if (word.startsWith('h')) unit = 'h';
    else if (word.startsWith('day')) unit = 'd';
    return { value, unit };
}
 
function extractContract(text: string): { ref: ContractRef; needsPrediction: boolean } | undefined {
    const t = text.toLowerCase();
    for (const entry of CONTRACT_LEXICON) {
        if (entry.patterns.some(re => re.test(t))) {
            return { ref: { ...entry.ref }, needsPrediction: entry.needsPrediction };
        }
    }
    return undefined;
}
 
// A dual purchase is described by its capability; the trade definition still
// needs one contract, so the first leg provides it.
const DUAL_CONTRACT_TRADE_TYPES: Record<string, { category: string; tradeType: string; needsPrediction: boolean }> = {
    DIGITOVER: { category: 'digits', tradeType: 'overunder', needsPrediction: true },
    DIGITUNDER: { category: 'digits', tradeType: 'overunder', needsPrediction: true },
    DIGITMATCH: { category: 'digits', tradeType: 'matchesdiffers', needsPrediction: true },
    DIGITDIFF: { category: 'digits', tradeType: 'matchesdiffers', needsPrediction: true },
    DIGITEVEN: { category: 'digits', tradeType: 'evenodd', needsPrediction: false },
    DIGITODD: { category: 'digits', tradeType: 'evenodd', needsPrediction: false },
    EXPIRYRANGE: { category: 'inout', tradeType: 'endsinout', needsPrediction: true },
    EXPIRYMISS: { category: 'inout', tradeType: 'endsinout', needsPrediction: true },
    CALL: { category: 'callput', tradeType: 'higherlower', needsPrediction: false },
    PUT: { category: 'callput', tradeType: 'higherlower', needsPrediction: false },
    ONETOUCH: { category: 'touchnotouch', tradeType: 'touchnotouch', needsPrediction: false },
    NOTOUCH: { category: 'touchnotouch', tradeType: 'touchnotouch', needsPrediction: false },
    RANGE: { category: 'inout', tradeType: 'staysinout', needsPrediction: false },
    UPORDOWN: { category: 'inout', tradeType: 'staysinout', needsPrediction: false },
    ASIANU: { category: 'asian', tradeType: 'asians', needsPrediction: false },
    ASIAND: { category: 'asian', tradeType: 'asians', needsPrediction: false },
    TICKHIGH: { category: 'highlowticks', tradeType: 'highlowticks', needsPrediction: false },
    TICKLOW: { category: 'highlowticks', tradeType: 'highlowticks', needsPrediction: false },
};
 
function dualContractRef(cap: CapabilityRef): ContractRef | undefined {
    const contractType = String(cap.params.contract_a ?? '');
    const info = DUAL_CONTRACT_TRADE_TYPES[contractType];
    if (!info) return undefined;
    if (!info.needsPrediction) {
        return { category: info.category, tradeType: info.tradeType, contractType, purchaseList: contractType };
    }
    const prediction = Number(cap.params.digit_a);
    if (!Number.isInteger(prediction) || prediction < 0 || prediction > 9) return undefined;
    return { category: info.category, tradeType: info.tradeType, contractType, purchaseList: contractType, prediction };
}
 
// A bulk block buys the strategy's own contract repeatedly, so its fields take
// the trade definition contract and digit.
function applyContractToBulk(caps: CapabilityRef[], contract: ContractRef | undefined) {
    if (!contract) return;
    for (const cap of caps) {
        if (cap.slug !== 'bulk_purchase') continue;
        cap.params.contract = contract.contractType;
        if (contract.prediction !== undefined) cap.params.digit = contract.prediction;
    }
}
 
// A dual pattern matched without two usable legs must not reach the planner.
function usefulCapability(cap: CapabilityRef): boolean {
    return cap.slug !== 'dual_purchase' || !!cap.params.contract_a;
}
 
function extractPrediction(text: string, needsPrediction: boolean): number | undefined {
    if (!needsPrediction) return undefined;
    const n = extractNumber(text, [
        new RegExp(`\\bprediction\\s*(?:digit)?\\s*(?:of|to|=|:)?\\s*${NUM}`, 'i'),
        new RegExp(`\\b(?:under|over|above|below|match(?:es)?|differ(?:s)?|digit)\\s*(?:of|to|=|:)?\\s*${NUM}`, 'i'),
    ]);
    return n;
}
 
function extractAnalysis(text: string): AnalysisRef | undefined {
    const t = text.toLowerCase();
    const mentions =
        /digit\s*frequency|frequency\s*(?:of|for)\s*(?:every|each|all|the)?\s*digits?|percentage\s*occurrence|most\s*frequent|least\s*frequent/.test(
            t
        );
    if (!mentions) return undefined;
    const ticks =
        extractNumber(text, [/(?:last|recent|past)\s*([\d,]+)\s*ticks?/i]) ??
        extractNumber(text, [/([\d,]+)\s*ticks?/i]) ??
        1000;
    return { kind: 'digit_frequency', ticks: Math.max(1, Math.round(ticks)) };
}
 
function extractIndicators(text: string) {
    const t = text.toLowerCase();
    const found = [];
    for (const entry of INDICATOR_LEXICON) {
        if (entry.patterns.some(re => re.test(t))) {
            const period =
                extractNumber(text, [new RegExp(`\\b${entry.name}\\s*(?:period)?\\s*(?:of|to|=|:)?\\s*(\\d+)`, 'i')]) ??
                extractNumber(text, [/period\s*(?:of|to|=|:)?\s*(\d+)/i]) ??
                entry.defaultPeriod;
            found.push({ name: entry.name, period, input: 'ticks' as const });
        }
    }
    return found;
}
 
function extractUnsupportedIndicators(text: string): string[] {
    const t = text.toLowerCase();
    return UNIMPLEMENTED_INDICATORS.filter(name => new RegExp(`\\b${name}\\b`, 'i').test(t));
}
 
function extractRisk(text: string): RiskRef {
    const risk: RiskRef = {};
    const fields: [keyof RiskRef, string][] = [
        ['stopLoss', 'stop\\s*loss(?:\\s+(?:amount|limit))?'],
        ['takeProfit', 'take\\s*profit(?:\\s+(?:amount|target))?'],
        ['maxRuns', 'max(?:imum)?\\s*(?:runs|trades)'],
    ];
    for (const [key, label] of fields) {
        const value = extractNumber(text, [
            new RegExp(`\\b${label}\\s*(?:and\\s+(?:also\\s+)?set\\s+it\\s*)?(?:of|to|=|:|at)?\\s*\\$?${NUM}`, 'i'),
        ]);
        // A partial patch must not erase other existing limits on object spread.
        if (value !== undefined) risk[key] = value;
    }
    return risk;
}
 
function extractModifications(text: string): Modification[] {
    const mods: Modification[] = [];
    const parameters = tradeParameters(text);
    const stake = extractStake(parameters);
    if (stake !== undefined && /\b(stake|amount)\b/i.test(parameters)) mods.push({ target: 'stake', value: stake });
    const mart = extractMartingale(parameters);
    if (mart !== undefined) mods.push({ target: 'martingale', value: mart });
    const dur = extractDuration(parameters);
    if (dur) mods.push({ target: 'duration', value: dur.value, duration: dur });
    // Resolve a contract replacement from the destination clause, not lexicon order.
    const destinations = parameters.split(/\b(?:to|with)\b/i).slice(1).reverse();
    const destination = destinations.find(part => extractContract(part));
    const contractSource = destination ?? parameters;
    const contract = extractContract(contractSource);
    let resolvedContract: ContractRef | undefined;
    if (contract) {
        const prediction = extractPrediction(contractSource, contract.needsPrediction);
        resolvedContract = { ...contract.ref, prediction };
        mods.push({ target: 'contract', contract: resolvedContract });
        if (prediction !== undefined) mods.push({ target: 'prediction', value: prediction });
    } else if (/\bprediction\b/i.test(parameters)) {
        const prediction = extractPrediction(parameters, true);
        if (prediction !== undefined) mods.push({ target: 'prediction', value: prediction });
    }
    // For "X to Y" symbol switches, prefer the market named after "to".
    const toSplit = text.split(/\bto\b/i);
    const marketSource = toSplit.length > 1 ? toSplit[toSplit.length - 1] : text;
    const market = resolveMarketFromText(marketSource) ?? resolveMarketFromText(text);
    if (market && /\b(volatility|symbol|market|index|r_\d+)\b/i.test(text)) mods.push({ target: 'symbol', market });
    const analysis = extractAnalysis(text);
    if (analysis) mods.push({ target: 'add_analysis', analysis });
    for (const ind of extractIndicators(text)) mods.push({ target: 'add_indicator', indicator: ind });
    const caps = extractCapabilities(text, { stake }).filter(usefulCapability);
    applyContractToBulk(caps, resolvedContract);
    for (const cap of caps) mods.push({ target: 'add_capability', capability: cap });
    const risk = extractRisk(text);
    if (risk.stopLoss !== undefined || risk.takeProfit !== undefined || risk.maxRuns !== undefined)
        mods.push({ target: 'risk', risk });
    return mods;
}
 
export function parseStrategy(text: string): StrategyIR {
    const intent = detectIntent(text);
    if (intent === 'build' || intent === 'modify') text = text.replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');
    const ir: StrategyIR = {
        intent,
        raw: text,
        indicators: [],
        analysis: [],
        capabilities: [],
        risk: {},
        modifications: [],
        missing: [],
        unsupported: [],
    };
 
    if (intent === 'build' || intent === 'modify') {
        ir.unsupported = [...extractUnsupportedIndicators(text), ...extractUnsupportedRules(text)];
        // Do not materialise additions for removal or unsupported condition requests.
        if (ir.unsupported.length) return ir;
    }
 
    if (intent === 'modify') {
        ir.modifications = extractModifications(text);
        if (!ir.modifications.length) ir.missing.push('No recognisable change was detected. Describe what to change (stake, symbol, contract, prediction, martingale, duration).');
        return ir;
    }
 
    if (intent === 'import_xml') {
        const xmlMatch = text.match(/<xml[\s\S]*?<\/xml>/i) ?? text.match(/<block[\s\S]*?<\/block>/i);
        (ir as any).xml = xmlMatch ? xmlMatch[0] : text;
        return ir;
    }
 
    if (intent === 'build') {
        ir.market = resolveMarketFromText(text);
        const parameters = tradeParameters(text);
        const contract = extractContract(parameters);
        if (contract) {
            const prediction = extractPrediction(parameters, contract.needsPrediction);
            ir.contract = { ...contract.ref, prediction };
            if (contract.needsPrediction && prediction === undefined)
                ir.missing.push('Which prediction digit (0-9) should the contract use?');
        } else {
            ir.missing.push('Which contract type should the bot trade (e.g. Under 7, Over 2, Matches, Differs, Even, Odd, Rise, Fall)?');
        }
        ir.stake = extractStake(parameters);
        ir.martingale = (() => {
            const f = extractMartingale(parameters);
            if (f === undefined) return undefined;
            const delay = extractMartingaleDelay(parameters);
            return { factor: f, ...(delay !== undefined ? { after_losses: delay } : {}) };
        })();
        ir.duration = extractDuration(parameters);
        ir.indicators = extractIndicators(text);
        const analysis = extractAnalysis(text);
        if (analysis) ir.analysis.push(analysis);
        ir.risk = extractRisk(text);
        ir.capabilities = extractCapabilities(text, { stake: ir.stake }).filter(usefulCapability);
        const dual = ir.capabilities.find(cap => cap.slug === 'dual_purchase');
        if (dual) ir.contract = dualContractRef(dual) ?? ir.contract;
        applyContractToBulk(ir.capabilities, ir.contract);
    }
 
    return ir;
}