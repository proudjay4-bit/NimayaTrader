import { registerAiBlock, getAiBlockSpec, type AiBlockSpec } from './custom-block-engine';

export type LogicKind =
    | 'digit_equals'
    | 'parity'
    | 'digit_over'
    | 'digit_under'
    | 'streak_trend'
    | 'profit_at_least'
    | 'runs_at_least'
    | 'balance_at_least'
    | 'balance_below';

export interface LogicRule {
    kind: LogicKind;
    /** Threshold for digit and money rules. */
    value?: number;
    /** Consecutive ticks/digits the rule requires; 1 by default. */
    streak?: number;
    parity?: 'even' | 'odd';
    trend?: 'rise' | 'fall';
}

const COUNT = /(\d{1,3})\s*(?:consecutive\s+)?(?:even|odd)\s*digits?/i;
const LAST_DIGITS_PARITY = /(?:last\s+)?(\d{1,3})\s*digits?\s+(?:are|is)\s+(even|odd)\b/i;
const PARITY_STREAK = /(even|odd)\s+streak\s+(?:of|>=)?\s*(\d{1,3})/i;
const SINGLE_PARITY = /\b(?:last\s+)?digit\s*(?:is|are)\s+(even|odd)\b/i;
const DIGIT_EQUALS = /\b(?:last\s+)?digit\s*(?:is|equals?|=|:)\s*(\d)\b/i;
const DIGIT_OVER = /\bdigit\s*(?:is\s*)?(?:over|above|greater\s+than|higher\s+than|>=?|>)\s*(\d)\b/i;
const DIGIT_UNDER = /\bdigit\s*(?:is\s*)?(?:under|below|less\s+than|<=?|<)\s*(\d)\b/i;
const TREND = /(\d{1,3})\s*(?:consecutive\s+)?(rising|increasing|going\s+up|falling|decreasing|going\s+down)\s*ticks?/i;
const TREND_ALT = /(\d{1,3})\s*ticks?\s+(?:in\s+a\s+row\s+)?(rising|increasing|up|falling|decreasing|down)\b/i;
const PROFIT = /\b(?:session\s+)?profit\s+(?:is\s+)?(?:at\s+least|>=|above|over|reaches?|hits?)\s*(\d+(?:\.\d+)?)/i;
const RUNS = /\b(?:at\s+least|>=|after)\s*(\d{1,4})\s*(?:settled\s+)?(?:trades|runs)\b/i;
const BALANCE_AT_LEAST = /\bbalance\s+(?:is\s+)?(?:at\s+least|>=|above|over|reaches?)\s*(\d+(?:\.\d+)?)/i;
const BALANCE_BELOW = /\bbalance\s+(?:is\s+)?(?:below|under|less\s+than|<)\s*(\d+(?:\.\d+)?)/i;

function clamp01to9(value: number): number {
    return Math.min(9, Math.max(0, Math.round(value)));
}

/** Reads one trading rule out of a natural-language request. */
export function parseLogicRule(text: string): LogicRule | null {
    const streakMatch = COUNT.exec(text);
    if (streakMatch) {
        const parity = /\beven\b/i.test(streakMatch[0]) ? 'even' : 'odd';
        return { kind: 'parity', parity, streak: Math.min(100, Math.max(1, Number(streakMatch[1]))) };
    }
    const lastDigits = LAST_DIGITS_PARITY.exec(text);
    if (lastDigits) {
        return { kind: 'parity', parity: lastDigits[2].toLowerCase() as 'even' | 'odd', streak: Math.max(1, Number(lastDigits[1])) };
    }
    const parityStreak = PARITY_STREAK.exec(text);
    if (parityStreak) {
        return { kind: 'parity', parity: parityStreak[1].toLowerCase() as 'even' | 'odd', streak: Math.max(1, Number(parityStreak[2])) };
    }
    const single = SINGLE_PARITY.exec(text);
    if (single) return { kind: 'parity', parity: single[1].toLowerCase() as 'even' | 'odd', streak: 1 };
    const equals = DIGIT_EQUALS.exec(text);
    if (equals) return { kind: 'digit_equals', value: clamp01to9(Number(equals[1])), streak: 1 };
    const over = DIGIT_OVER.exec(text);
    if (over) return { kind: 'digit_over', value: clamp01to9(Number(over[1])), streak: 1 };
    const under = DIGIT_UNDER.exec(text);
    if (under) return { kind: 'digit_under', value: clamp01to9(Number(under[1])), streak: 1 };
    const trend = TREND.exec(text) ?? TREND_ALT.exec(text);
    if (trend) {
        const rising = /ris|increas|up/i.test(trend[2]);
        return { kind: 'streak_trend', trend: rising ? 'rise' : 'fall', streak: Math.min(100, Math.max(2, Number(trend[1]))) };
    }
    const profit = PROFIT.exec(text);
    if (profit) return { kind: 'profit_at_least', value: Number(profit[1]) };
    const runs = RUNS.exec(text);
    if (runs) return { kind: 'runs_at_least', value: Number(runs[1]) };
    const balanceBelow = BALANCE_BELOW.exec(text);
    if (balanceBelow) return { kind: 'balance_below', value: Number(balanceBelow[1]) };
    const balance = BALANCE_AT_LEAST.exec(text);
    if (balance) return { kind: 'balance_at_least', value: Number(balance[1]) };
    return null;
}

function ruleTitle(rule: LogicRule): string {
    switch (rule.kind) {
        case 'digit_equals':
            return `Last digit is ${rule.value}`;
        case 'parity':
            return `${rule.streak && rule.streak > 1 ? `${rule.streak} ` : ''}${rule.parity} digits`;
        case 'digit_over':
            return `Last digit over ${rule.value}`;
        case 'digit_under':
            return `Last digit under ${rule.value}`;
        case 'streak_trend':
            return `${rule.streak} ${rule.trend === 'rise' ? 'rising' : 'falling'} ticks`;
        case 'profit_at_least':
            return `Profit at least ${rule.value}`;
        case 'runs_at_least':
            return `At least ${rule.value} runs`;
        case 'balance_at_least':
            return `Balance at least ${rule.value}`;
        case 'balance_below':
            return `Balance below ${rule.value}`;
        default:
            return 'Custom condition';
    }
}

function requestedName(text: string): string | null {
    const match = /(?:call\s+it|called|name\s+it|named|name)\s+["']?([a-z][\w \-]{2,38}?)(?=\s+(?:for|when|if|that|which|to)\b|[,.;]|$)/i.exec(
        text
    );
    const name = match?.[1]?.trim();
    return name ? name.replace(/\b\w/g, letter => letter.toUpperCase()) : null;
}

function slugOf(name: string): string {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || 'condition';
}

function numberField(rule: LogicRule): boolean {
    return rule.kind !== 'parity' && rule.kind !== 'streak_trend';
}

function buildUserSpec(name: string, type: string, rule: LogicRule): AiBlockSpec {
    const numeric = numberField(rule);
    const initialValue = rule.value ?? (rule.kind === 'profit_at_least' ? 1 : 0);
    const message0 = numeric ? `${name}: %1` : `${name}: last %1 digits`;
    const args0 = numeric
        ? [{ type: 'field_number', name: 'VALUE', value: initialValue, min: rule.kind.startsWith('balance') ? 0 : -1000000, max: 1000000, precision: 0.01 }]
        : [{ type: 'field_number', name: 'STREAK', value: rule.streak ?? 1, min: 1, max: 100, precision: 1 }];
    return {
        type,
        displayName: name,
        description: `${ruleTitle(rule)}. Registered by you; evaluated by the AI Architect's custom-condition engine.`,
        purpose: 'User-defined entry/logic gate.',
        usage: 'Connect the Boolean output into an entry condition or use it in a controls-if. Numeric parts are editable on the block.',
        example: name,
        message0,
        args0,
        output: 'Boolean',
        handler: 'custom_condition',
        paramMap: {
            kind: { literal: rule.kind },
            parity: { literal: rule.parity ?? null },
            trend: { literal: rule.trend ?? null },
            streak: rule.kind === 'parity' || rule.kind === 'streak_trend' ? { field: 'STREAK', numeric: true } : { literal: rule.streak ?? 1 },
            value: numeric ? { field: 'VALUE', numeric: true } : { literal: rule.value ?? null },
        },
        defaults: numeric ? { VALUE: initialValue } : { STREAK: rule.streak ?? 1 },
    };
}

/**
 * Registers a user-defined logic block. The rule is stored in the spec, so
 * registration, persistence and toolbox availability follow the same path as
 * the built-in AI blocks and the block auto-restores on the next page load.
 */
export function registerUserLogicBlock(text: string): { ok: boolean; message: string; spec?: AiBlockSpec } {
    const rule = parseLogicRule(text);
    if (!rule) {
        return {
            ok: false,
            message:
                'I could not read a rule from that request. Supported requests: "register a block called Seven Gate for when the last digit is 7", "a block for 3 consecutive even digits", "a block for 4 rising ticks", "a block for profit at least 5", "a block for at least 10 runs", "a block for balance below 20".',
        };
    }
    const name = requestedName(text) ?? ruleTitle(rule);
    const base = `ai_user_${slugOf(name)}`;
    let type = base;
    let suffix = 2;
    while (getAiBlockSpec(type) || (window as any).Blockly?.Blocks?.[type]) {
        type = `${base}_${suffix++}`;
    }
    const spec = buildUserSpec(name, type, rule);
    if (!registerAiBlock(spec, { persist: true })) {
        return {
            ok: false,
            message: `The block "${name}" could not be registered. Make sure the Bot Builder workspace is open and the AI Blocks category is loaded, then ask again.`,
        };
    }
    return {
        ok: true,
        spec,
        message: [
            `Registered new logic block "${name}" (${type}).`,
            `Rule: ${ruleTitle(rule)}.`,
            'It is now in the AI Blocks category. Dragging it into Before purchase as the entry condition makes the bot buy only when the rule is true; the numeric part is editable on the block.',
            'The block is saved and will re-register automatically on the next load.',
        ].join('\n'),
    };
}
