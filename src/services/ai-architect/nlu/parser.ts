import type { AnalysisRef, CapabilityRef, ContractRef, Intent, Modification, RiskRef, StrategyIR } from '../types';
import { extractCapabilities, maskEntryGateText } from '../blocks/capability-catalog';
import { getContractRequirement } from '../blocks/contract-options';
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
            ? tradeParameters(maskEntryGateText(text)).replace(
                  /\b(?:after\s+\d{1,2}\s*(?:consecutive\s+)?loss(?:es)?|\d{1,2}\s*(?:consecutive\s+)?loss(?:es)?\s+(?:before|then)\s+martingale)\b/gi,
                  ' '
              )
            : tradeParameters(maskEntryGateText(text));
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
    // Registering custom logic blocks: "register a block that...", "add a
    // logic block for...". A request that also names a bot/strategy is a build.
    if (
        /\b(?:register|define)\b[^.]*\b(?:block|logic|condition)\b/.test(t) ||
        (/\b(?:create|add|make|build)\b[^.]*\b(?:logic|condition|block)\b/.test(t) && !/\b(?:bot|strategy)\b/.test(t))
    )
        return 'define_block';
    // Discovering the toolbox: plural blocks, or the block library/catalog.
    if (
        /\b(?:list|show|what|which|all|available|enumerate|view)\b[^.]*\bblocks\b/.test(t) ||
        /\bblock\s+(?:library|catalog|catalogue|list)\b/.test(t)
    )
        return 'list_blocks';
    // One block in detail, by name or type id.
    if (
        /\b(?:explain|describe|show|view|what\s+does|how\s+does|what\s+is|tell\s+me\s+about)\b[^.]*\bblock\b/.test(t) ||
        /\b(?:explain|describe|show|view|tell\s+me\s+about)\b[^.]*\b(?:ai_[a-z_]+|trade_definition_[a-z_]+|[a-z]+_statement)\b/.test(t)
    )
        return 'explain_block';
    // Contract knowledge: every contract family, its mechanics and inputs.
    if (
        /\b(?:explain|describe|how\s+(?:does|do|is)|what\s+(?:is|are|does)|tell\s+me\s+about)\b[^.]*\bcontracts?\b/.test(t) ||
        /\bhow\s+(?:does|do)\b[^.]*\b(?:even|odd|rise|fall|higher|lower|touch|no\s*touch|match(?:es)?|differs?|over|under|ends?\s*in|ends?\s*out|stays?\s*in|goes?\s*out|asian|multiplier|accumulator)\b/.test(t) ||
        /\bwhat\s+(?:does|do)\s+(?:the\s+)?(?:even|odd|rise|fall|higher|lower|touch|no\s*touch|match(?:es)?|differs?|over|under)\b[^.]*\b(?:need|require|work)\b/.test(t)
    )
        return 'explain_contract';
    if (
        /\b(?:list|show|what|which|all|available|enumerate|view)\b[^.]*\bcontracts?\b/.test(t) ||
        /\bcontract\s+(?:types?|families|library|catalog|catalogue|list)\b/.test(t) ||
        /\bwhat\s+(?:contracts?|trade\s+types?)\b/.test(t)
    )
        return 'list_contracts';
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

// Barrier as written by the user: signed tokens are offsets (+0.5 / -0.5),
// unsigned tokens are absolute prices.
function extractBarrierToken(text: string, keyword: RegExp): string | undefined {
    const directed = new RegExp(`(?:${keyword.source})\\s*(?:barrier)?\\s*(?:at|of|=|:)?\\s*([+-]?\\d+(?:\\.\\d+)?)`, 'i');
    const match = text.match(directed);
    if (match) return match[1];
    const generic = new RegExp(`\\bbarriers?\\s*(?:at|of|=|:)?\\s*([+-]?\\d+(?:\\.\\d+)?)`, 'i');
    const fallback = text.match(generic);
    return fallback ? fallback[1] : undefined;
}

function extractAnyBarrier(text: string): string | undefined {
    return (
        extractBarrierToken(text, /\bbarrier\b/i) ??
        extractBarrierToken(text, /\b(?:higher|lower|touch|no[\s-]?touch|above|below|call\s*spread|put\s*spread)\b/i)
    );
}

function extractRangeBarriers(text: string): { low?: string; high?: string } {
    const between = text.match(/\bbetween\s*([+-]?\d+(?:\.\d+)?)\s*(?:and|to|-)\s*([+-]?\d+(?:\.\d+)?)/i);
    if (between) return orderRange(between[1], between[2]);
    const labelled = text.match(
        /\blow(?:er)?\s*(?:barrier)?\s*(?:at|of|=|:)?\s*([+-]?\d+(?:\.\d+)?)[^.!?\n]{0,80}\bhigh(?:er)?\s*(?:barrier)?\s*(?:at|of|=|:)?\s*([+-]?\d+(?:\.\d+)?)/i
    );
    if (labelled) return orderRange(labelled[1], labelled[2]);
    const pair = text.match(/\bbarriers?\s*([+-]?\d+(?:\.\d+)?)(?:\s*(?:and|,)\s*([+-]?\d+(?:\.\d+)?))?/i);
    if (pair) return pair[2] ? orderRange(pair[1], pair[2]) : { low: pair[1] };
    return {};
}

function orderRange(a: string, b: string): { low: string; high: string } {
    return Number(a) <= Number(b) ? { low: a, high: b } : { low: b, high: a };
}

function extractMultiplierValue(text: string): number | undefined {
    return extractNumber(text, [
        /\bmultiplier\s*(?:value|of|to|=|:)?\s*(\d{2,5})\b/i,
        /\bmultiplier\s*x\s*(\d{2,5})\b/i,
    ]);
}

function extractGrowthRate(text: string): number | undefined {
    return extractNumber(text, [
        /\bgrowth\s*rate\s*(?:of|to|=|:)?\s*(\d+(?:\.\d+)?)\s*%?/i,
        /\b(\d+(?:\.\d+)?)\s*%\s*(?:growth|accumulator)/i,
    ]);
}

interface TwinSide {
    category: string;
    tradeType: string;
    contractType: string;
    param: 'none' | 'digit' | 'barrier' | 'range' | 'tick';
    pattern: RegExp;
}

function twinSide(category: string, tradeType: string, contractType: string, param: TwinSide['param'], pattern: RegExp): TwinSide {
    return { category, tradeType, contractType, param, pattern };
}

// Contract pairs that hedge each other. Order matters: the spreads are checked
// before Rise/Fall so "call spread and put spread" never resolves to CALL/PUT.
const TWIN_GROUPS: { a: TwinSide; b: TwinSide }[] = [
    { a: twinSide('digits', 'evenodd', 'DIGITEVEN', 'none', /\beven\b/i), b: twinSide('digits', 'evenodd', 'DIGITODD', 'none', /\bodd\b/i) },
    { a: twinSide('digits', 'overunder', 'DIGITOVER', 'digit', /\b(?:over|above)\b/i), b: twinSide('digits', 'overunder', 'DIGITUNDER', 'digit', /\b(?:under|below)\b/i) },
    { a: twinSide('callput', 'higherlower', 'CALL', 'barrier', /\bhigher\b/i), b: twinSide('callput', 'higherlower', 'PUT', 'barrier', /\blower\b/i) },
    { a: twinSide('touchnotouch', 'touchnotouch', 'ONETOUCH', 'barrier', /\btouch\b/i), b: twinSide('touchnotouch', 'touchnotouch', 'NOTOUCH', 'barrier', /\bno[\s-]?touch\b/i) },
    {
        a: twinSide('inout', 'endsinout', 'EXPIRYRANGE', 'range', /\bends?\b[^.!?\n]{0,20}\b(?:in|between)\b/i),
        b: twinSide('inout', 'endsinout', 'EXPIRYMISS', 'range', /\bends?\b[^.!?\n]{0,20}\b(?:out|outside)\b/i),
    },
    {
        a: twinSide('inout', 'staysinout', 'RANGE', 'range', /\bstays?\b[^.!?\n]{0,20}\b(?:in|between|within)\b/i),
        b: twinSide('inout', 'staysinout', 'UPORDOWN', 'range', /\bgo(?:es)?\b[^.!?\n]{0,20}\b(?:out|outside)\b/i),
    },
    { a: twinSide('highlowticks', 'highlowticks', 'TICKHIGH', 'tick', /\bhigh(?:est)?\s*tick\b/i), b: twinSide('highlowticks', 'highlowticks', 'TICKLOW', 'tick', /\blow(?:est)?\s*tick\b/i) },
    {
        a: twinSide('runs', 'runs', 'RUNHIGH', 'none', /\b(?:only\s+ups?|run\s*high)\b/i),
        b: twinSide('runs', 'runs', 'RUNLOW', 'none', /\b(?:only\s+downs?|run\s*low)\b/i),
    },
    {
        a: twinSide('callputspread', 'callputspread', 'CALLSPREAD', 'barrier', /\bcall\s*spread\b|\bspread\s+up\b/i),
        b: twinSide('callputspread', 'callputspread', 'PUTSPREAD', 'barrier', /\bput\s*spread\b|\bspread\s+down\b/i),
    },
    {
        a: twinSide('asian', 'asians', 'ASIANU', 'none', /\basian\s+(?:up|call|rise)\b/i),
        b: twinSide('asian', 'asians', 'ASIAND', 'none', /\basian\s+(?:down|put|fall)\b/i),
    },
    {
        a: twinSide('reset', 'reset', 'RESETCALL', 'none', /\breset\s+(?:call|up)\b/i),
        b: twinSide('reset', 'reset', 'RESETPUT', 'none', /\breset\s+(?:put|down)\b/i),
    },
    { a: twinSide('callput', 'callput', 'CALL', 'none', /\b(?:rise|call|buy\s+up)\b/i), b: twinSide('callput', 'callput', 'PUT', 'none', /\b(?:fall|put|buy\s+down)\b/i) },
];

const HEDGE_WORDS = /\b(?:hedge[sd]?|both|twin|pair|simultaneous(?:ly)?|at\s+the\s+same\s+time|same\s+(?:run|cycle)|together|cover(?:ing)?|opposite)\b/i;

function firstMatch(re: RegExp, text: string): RegExpExecArray | null {
    return new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`).exec(text);
}

function legParams(ref: ContractRef, text: string): void {
    switch (ref.contractType) {
        case 'DIGITOVER':
            ref.prediction = extractNumber(text, [/\b(?:over|above)\s*(?:digit\s*)?([0-9])\b/i]);
            return;
        case 'DIGITUNDER':
            ref.prediction = extractNumber(text, [/\b(?:under|below)\s*(?:digit\s*)?([0-9])\b/i]);
            return;
        case 'CALL':
            ref.barrier = extractBarrierToken(text, /\b(?:higher|above)\b/i);
            return;
        case 'PUT':
            ref.barrier = extractBarrierToken(text, /\b(?:lower|below)\b/i);
            return;
        case 'ONETOUCH':
            ref.barrier = extractBarrierToken(text, /\btouch\b/i);
            return;
        case 'NOTOUCH':
            ref.barrier = extractBarrierToken(text, /\bno[\s-]?touch\b/i);
            return;
        case 'TICKHIGH':
            ref.prediction = extractNumber(text, [/\bhigh(?:est)?\s*tick\s*(?:number|digit|at|of|=|:)?\s*([0-9])\b/i]);
            return;
        case 'TICKLOW':
            ref.prediction = extractNumber(text, [/\blow(?:est)?\s*tick\s*(?:number|digit|at|of|=|:)?\s*([0-9])\b/i]);
            return;
        default:
            return;
    }
}

function legFromSide(side: TwinSide, text: string): ContractRef {
    const ref: ContractRef = {
        category: side.category,
        tradeType: side.tradeType,
        contractType: side.contractType,
        purchaseList: side.contractType,
    };
    if (side.param === 'range') {
        const range = extractRangeBarriers(text);
        if (range.low) ref.barrier = range.low;
        if (range.high) ref.secondBarrier = range.high;
    } else if (side.param !== 'none') {
        legParams(ref, text);
    }
    return ref;
}

function detectHedge(text: string): { main: ContractRef; counterpart: ContractRef; missing: string[] } | undefined {
    for (const group of TWIN_GROUPS) {
        const ma = firstMatch(group.a.pattern, text);
        const mb = firstMatch(group.b.pattern, text);
        if (!ma || !mb) continue;
        const start = Math.min(ma.index, mb.index);
        const end = Math.max(ma.index + ma[0].length, mb.index + mb[0].length);
        const between = text.slice(start, end);
        if (!HEDGE_WORDS.test(text) && !/\band\b|\bplus\b|&|\+/i.test(between)) continue;
        const first = ma.index <= mb.index ? group.a : group.b;
        const second = first === group.a ? group.b : group.a;
        const main = legFromSide(first, text);
        const counterpart = legFromSide(second, text);
        return {
            main,
            counterpart,
            missing: [
                ...contractSettingPrompts(main, 'First'),
                ...contractSettingPrompts(counterpart, 'Second'),
            ],
        };
    }
    return undefined;
}

// Mandatory trade options a contract cannot be bought without, phrased as the
// follow-up question the architect asks.
export function contractSettingPrompts(ref: ContractRef, label = ''): string[] {
    const requirement = getContractRequirement(ref.tradeType, ref.purchaseList);
    if (!requirement) return [];
    const prefix = label ? `${label} ` : '';
    const prompts: string[] = [];
    if (requirement.kind === 'digit' && ref.prediction === undefined) {
        prompts.push(`Which digit should the ${prefix}${requirement.label} contract use? (${requirement.min}-${requirement.max})`);
    }
    if (requirement.kind === 'tick' && ref.prediction === undefined) {
        prompts.push(`Which tick number (0-9) should the ${prefix}${requirement.label} contract compare?`);
    }
    if (requirement.kind === 'barrier' && !ref.barrier) {
        prompts.push(`What barrier should the ${prefix}${requirement.label} contract use? Give +0.5 for an offset above spot, -0.5 below, or an absolute price such as 1234.56.`);
    }
    if (requirement.kind === 'range' && (!ref.barrier || !ref.secondBarrier)) {
        prompts.push(`What low and high barriers should the ${prefix}${requirement.label} contract use? For example -20 and +20.`);
    }
    if (requirement.kind === 'multiplier' && ref.multiplier === undefined) {
        prompts.push('What multiplier should the contract use? For example 100.');
    }
    if (requirement.kind === 'growth' && ref.growthRate === undefined) {
        prompts.push('What accumulator growth rate (percent) should the contract use? For example 1%.');
    }
    return prompts;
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
    EXPIRYRANGE: { category: 'inout', tradeType: 'endsinout', needsPrediction: false },
    EXPIRYMISS: { category: 'inout', tradeType: 'endsinout', needsPrediction: false },
    CALL: { category: 'callput', tradeType: 'higherlower', needsPrediction: false },
    PUT: { category: 'callput', tradeType: 'higherlower', needsPrediction: false },
    ONETOUCH: { category: 'touchnotouch', tradeType: 'touchnotouch', needsPrediction: false },
    NOTOUCH: { category: 'touchnotouch', tradeType: 'touchnotouch', needsPrediction: false },
    RANGE: { category: 'inout', tradeType: 'staysinout', needsPrediction: false },
    UPORDOWN: { category: 'inout', tradeType: 'staysinout', needsPrediction: false },
    ASIANU: { category: 'asian', tradeType: 'asians', needsPrediction: false },
    ASIAND: { category: 'asian', tradeType: 'asians', needsPrediction: false },
    TICKHIGH: { category: 'highlowticks', tradeType: 'highlowticks', needsPrediction: true },
    TICKLOW: { category: 'highlowticks', tradeType: 'highlowticks', needsPrediction: true },
    CALLE: { category: 'callputequal', tradeType: 'callputequal', needsPrediction: false },
    PUTE: { category: 'callputequal', tradeType: 'callputequal', needsPrediction: false },
    RUNHIGH: { category: 'runs', tradeType: 'runs', needsPrediction: false },
    RUNLOW: { category: 'runs', tradeType: 'runs', needsPrediction: false },
    RESETCALL: { category: 'reset', tradeType: 'reset', needsPrediction: false },
    RESETPUT: { category: 'reset', tradeType: 'reset', needsPrediction: false },
    CALLSPREAD: { category: 'callputspread', tradeType: 'callputspread', needsPrediction: false },
    PUTSPREAD: { category: 'callputspread', tradeType: 'callputspread', needsPrediction: false },
};
 
function dualContractRef(cap: CapabilityRef): ContractRef | undefined {
    const contractType = String(cap.params.contract_a ?? '');
    const info = DUAL_CONTRACT_TRADE_TYPES[contractType];
    if (!info) return undefined;
    const ref: ContractRef = { category: info.category, tradeType: info.tradeType, contractType, purchaseList: contractType };
    if (info.needsPrediction) {
        const prediction = Number(cap.params.digit_a);
        if (!Number.isInteger(prediction) || prediction < 0 || prediction > 9) return undefined;
        ref.prediction = prediction;
    }
    const barrier = typeof cap.params.barrier_a === 'string' ? cap.params.barrier_a.trim() : '';
    const barrier2 = typeof cap.params.barrier2_a === 'string' ? cap.params.barrier2_a.trim() : '';
    if (barrier) ref.barrier = barrier;
    if (barrier2) ref.secondBarrier = barrier2;
    return ref;
}
 
// A bulk block buys the strategy's own contract repeatedly, so its fields take
// the trade definition contract and digit.
function applyContractToBulk(caps: CapabilityRef[], contract: ContractRef | undefined) {
    if (!contract) return;
    for (const cap of caps) {
        if (cap.slug !== 'bulk_purchase') continue;
        cap.params.contract = contract.contractType;
        if (contract.prediction !== undefined) cap.params.digit = contract.prediction;
        if (contract.barrier !== undefined) cap.params.barrier = contract.barrier;
        if (contract.secondBarrier !== undefined) cap.params.barrier2 = contract.secondBarrier;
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
    const parameters = tradeParameters(maskEntryGateText(text));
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
        const parameters = tradeParameters(maskEntryGateText(text));
        const hedge = detectHedge(parameters);
        if (hedge) {
            ir.contract = hedge.main;
            ir.hedge = { counterpart: hedge.counterpart };
            ir.missing.push(...hedge.missing);
        } else {
            const contract = extractContract(parameters);
            if (contract) {
                const requirement = getContractRequirement(contract.ref.tradeType, contract.ref.purchaseList);
                const ref: ContractRef = { ...contract.ref };
                if (requirement?.kind === 'digit' || requirement?.kind === 'tick' || contract.needsPrediction) {
                    const prediction = extractPrediction(parameters, true);
                    if (prediction !== undefined) ref.prediction = prediction;
                }
                if (requirement?.kind === 'barrier') {
                    const barrier = extractAnyBarrier(parameters);
                    if (barrier) ref.barrier = barrier;
                }
                if (requirement?.kind === 'range') {
                    const range = extractRangeBarriers(parameters);
                    if (range.low) ref.barrier = range.low;
                    if (range.high) ref.secondBarrier = range.high;
                }
                if (requirement?.kind === 'multiplier') {
                    const multiplier = extractMultiplierValue(parameters);
                    if (multiplier !== undefined) ref.multiplier = multiplier;
                }
                if (requirement?.kind === 'growth') {
                    const growthRate = extractGrowthRate(parameters);
                    if (growthRate !== undefined) ref.growthRate = growthRate;
                }
                ir.contract = ref;
                ir.missing.push(...contractSettingPrompts(ref));
            } else {
                ir.missing.push('Which contract type should the bot trade? Even and Odd are contract types; Matches/Differs, Over/Under and Rise/Fall also work. Ask me to list every contract type.');
            }
        }
        ir.stake = extractStake(parameters);
        const contractRisk = !!ir.contract && (ir.contract.tradeType === 'multiplier' || ir.contract.tradeType === 'accumulator');
        if (!contractRisk) {
            ir.martingale = (() => {
                const f = extractMartingale(parameters);
                if (f === undefined) return undefined;
                const delay = extractMartingaleDelay(parameters);
                return { factor: f, ...(delay !== undefined ? { after_losses: delay } : {}) };
            })();
        }
        ir.duration = extractDuration(parameters);
        ir.indicators = extractIndicators(text);
        const analysis = extractAnalysis(text);
        if (analysis) ir.analysis.push(analysis);
        const risk = extractRisk(text);
        if (contractRisk) {
            // Multiplier and accumulator take profit/stop loss are contract-level
            // exits routed through the trade options block, not session limits.
            if (ir.contract!.tradeType === 'multiplier') {
                if (risk.takeProfit !== undefined) ir.contract!.takeProfit = risk.takeProfit;
                if (risk.stopLoss !== undefined) ir.contract!.stopLoss = risk.stopLoss;
            } else if (risk.takeProfit !== undefined) {
                ir.contract!.takeProfit = risk.takeProfit;
            }
            if (risk.maxRuns !== undefined) ir.risk.maxRuns = risk.maxRuns;
        } else {
            ir.risk = risk;
        }
        ir.capabilities = extractCapabilities(text, { stake: ir.stake }).filter(usefulCapability);
        if (contractRisk) {
            ir.capabilities = ir.capabilities.filter(cap => cap.slug !== 'take_profit' && cap.slug !== 'stop_loss' && cap.slug !== 'reverse_martingale');
        }
        const dual = ir.capabilities.find(cap => cap.slug === 'dual_purchase');
        if (dual && !ir.hedge) {
            const dualContract = dualContractRef(dual);
            if (dualContract) ir.contract = dualContract;
        }
        applyContractToBulk(ir.capabilities, ir.contract);
    }
 
    return ir;
}