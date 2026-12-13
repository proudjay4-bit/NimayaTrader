import {
    addMessage,
    createConversation,
    getConversation,
    getConversations,
} from '@/services/ai-architect/conversations/manager';
import { isBotRunning, isDemoAccount, isLoggedIn, startExecution, stopExecution } from '@/services/ai-architect/execution/controller';
import { parseStrategy } from '@/services/ai-architect/nlu/parser';
import { resolveSymbolLive } from '@/services/ai-architect/knowledge/registries';
import { processUserMessage } from '@/services/ai-architect/orchestrator';
import { getCurrentXml } from '@/services/ai-architect/workspace/controller';
import type { MarketRef } from '@/services/ai-architect/types';
import type { ResetContractType } from './reset-strategy';
import { BASELINE_WINDOW, CONTRACT_LABELS, type DigitContract, type MarketInfo } from './types';
 
const CHATS_KEY = 'digit_analyser_architect_chats_v1';
 
/** Contract text the architect's lexicon recognises, digit and reset alike. */
const CONTRACT_TEXT: Record<DigitContract | ResetContractType, string> = {
    ...CONTRACT_LABELS,
    RESETCALL: 'Reset Call',
    RESETPUT: 'Reset Put',
};
 
const isResetContract = (contract: DigitContract | ResetContractType): contract is ResetContractType =>
    contract === 'RESETCALL' || contract === 'RESETPUT';
 
export type ArchitectSignalInput = {
    symbol: string;
    market: MarketRef | null;
    contract: DigitContract | ResetContractType;
    target: number | null;
    label: string;
    stake: number;
    duration_ticks: number;
    /** Copies bought per cycle in the architect-built bot; 1 keeps a single purchase. */
    bulk_trades?: number;
    max_runs: number;
    stop_loss: number;
    take_profit?: number;
    /** 1 means off; the architect applies classic martingale above 1. */
    martingale?: number;
    /** Consecutive losses before martingale starts; 1 (default) starts on the first loss. */
    martingale_after_losses?: number;
    /** Stake the rebuilt bot must trade with, set when a session restarts mid-streak. */
    carry_stake?: number;
    /** Consecutive losses the rebuilt bot must resume from. */
    carry_losses?: number;
    probability: number;
    probability_low: number;
    quality: string | null;
    baseline: number;
    agreement: number;
    /** Digit the bot waits for before buying; absent keeps legacy immediate entry. */
    entry_digit?: number | null;
    /** MODE 4 gate: the Over 2 strategy whose trigger the bot must wait for. */
    entry_over2?: 'M1' | 'M2' | 'M3' | null;
    /** MODE 4 mode three run plan: first run only (1) or first then second (2). */
    entry_over2_runs?: 1 | 2;
    /** Recheck the gate before every trade, or scan the entry only once. */
    entry_scan?: 'each_trade' | 'once';
    autorun: boolean;
    /** True only when the analyser started the running bot itself. */
    may_stop_running: boolean;
    /** Replaces the digit-oriented evidence message the architect chat records. */
    evidence?: string;
};
 
export type ArchitectSyncOutcome = {
    ok: boolean;
    status: 'ready' | 'running' | 'error' | 'skipped';
    message: string;
    conversation_id: string | null;
    built: boolean;
    running: boolean;
};
 
/** Resolve the Blockly market tuple from the analyser's live market list. */
export function marketRefFromInfo(info: MarketInfo | null | undefined): MarketRef | null {
    if (!info?.symbol) return null;
    const submarket = info.submarket || (info.market === 'synthetic_index' ? 'random_index' : '');
    if (info.market && submarket) {
        return {
            display: info.name || info.symbol,
            symbol: info.symbol,
            market: info.market,
            submarket,
        };
    }
    return resolveSymbolLive(info.symbol) ?? null;
}
 
const article = (label: string): string => (/^[aeiou]/i.test(label) ? 'an' : 'a');
 
/** Money is cent-precise; serialized limits must never carry float dust. */
const cents = (value: number): number => Number(value.toFixed(2));
 
const bulkCopies = (value: number | undefined): number =>
    typeof value === 'number' && Number.isInteger(value) && value > 1 && value <= 50 ? value : 1;

const martingaleDelay = (value: number | undefined): number =>
    typeof value === 'number' && Number.isInteger(value) && value > 1 && value <= 50 ? value : 0;
 
const validEntryDigit = (value: number | null | undefined): number | null =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 9 ? value : null;

/**
 * Recovery state for a rebuilt bot. Restarts happen between segments, so
 * without this the new bot's "Run once at start" would reset the stake and the
 * martingale would never act on the very next trade.
 */
const carryState = (input: ArchitectSignalInput): { stake: number; losses: number } | undefined => {
    const losses = input.carry_losses;
    const stake = input.carry_stake;
    if (typeof losses !== 'number' || !Number.isInteger(losses) || losses <= 0) return undefined;
    if (typeof stake !== 'number' || !Number.isFinite(stake) || stake <= 0) return undefined;
    return { stake: cents(stake), losses };
};
 
/**
 * Deterministic instruction consumed by the architect's own parser. Market is
 * passed structurally as an override, so symbols outside the text lexicon work.
 */
export function signalInstruction(input: ArchitectSignalInput): string {
    if (!input.market) throw new Error('No market mapping is available for the architect.');
    const contract = CONTRACT_TEXT[input.contract];
    const prediction = input.target === null ? '' : ` with prediction ${input.target}`;
    const bulk = bulkCopies(input.bulk_trades);
    const risk = [
        `stake ${cents(input.stake)}`,
        `duration ${input.duration_ticks} ${input.duration_ticks === 1 ? 'tick' : 'ticks'}`,
        ...(input.take_profit !== undefined ? [`take profit ${cents(input.take_profit)}`] : []),
        `stop loss ${cents(input.stop_loss)}`,
        `maximum trades ${Math.round(input.max_runs)}`,
        ...(bulk > 1 ? [`bulk trades ${bulk}`] : []),
        ...(input.martingale && input.martingale > 1
            ? [
                  `martingale factor ${cents(input.martingale)}${
                      martingaleDelay(input.martingale_after_losses) > 0
                          ? ` after ${martingaleDelay(input.martingale_after_losses)} losses`
                          : ''
                  }`,
              ]
            : []),
    ].join(', ');
    // The trailing clause becomes the architect's entry gate: the purchase
    // conditions block re-checks it on every tick, before every trade.
    const entry = validEntryDigit(input.entry_digit);
    const scan = input.entry_scan === 'once' ? 'scan the entry once' : 'scan each trade';
    const over2Mode =
        input.entry_over2 === 'M1'
            ? 'mode one'
            : input.entry_over2 === 'M2'
              ? 'mode two'
              : input.entry_over2 === 'M3'
                ? 'mode three'
                : null;
    const over2Runs =
        input.entry_over2 === 'M3'
            ? `, runs ${input.entry_over2_runs === 1 ? 1 : 2}`
            : '';
    const over2 = over2Mode ? `Over 2 ${over2Mode}${over2Runs}` : null;
    const gate = entry === null ? (over2 ? `, entry gate ${over2}, ${scan}` : '') : `, entry digit equals ${entry}, ${scan}`;
    const base = `Build ${article(contract)} ${contract} bot on ${input.market.display}${prediction}, ${risk}`;
    // Reset strategies have no digit-frequency analysis block and no digit
    // entry gate; the bot trades the reset contract on the session limits.
    return isResetContract(input.contract)
        ? `${base}.`
        : `${base}, digit frequency over the last ${BASELINE_WINDOW} ticks${gate}.`;
}
 
const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;

/**
 * Cross-checks the deterministic instruction against the locked signal by
 * parsing it back with the architect's own parser. The workspace is built from
 * this parse, so any divergence here is exactly the divergence the user would
 * see between the analyser card and the loaded bot.
 */
export function instructionMismatches(input: ArchitectSignalInput, instruction: string): string[] {
    const parsed = parseStrategy(instruction);
    // The orchestrator resolves the market structurally from live active_symbols
    // when it builds, so symbols outside the text lexicon (RDBULL, RDBEAR, …)
    // must be overridden here too instead of rejecting a valid build.
    if (parsed.intent === 'build' && input.market) parsed.market = input.market;
    const issues: string[] = [];
    const mismatch = (label: string, built: unknown, signal: unknown) => {
        if (built !== signal) {
            issues.push(`${label}: the architect reads ${String(built)} but the signal says ${String(signal)}.`);
        }
    };
    if (parsed.intent !== 'build') issues.push(`The instruction was read as "${parsed.intent}" instead of a bot build.`);
    if (parsed.unsupported.length) issues.push(...parsed.unsupported.map(item => `The architect rejected it: ${item}`));

    mismatch('Market', parsed.market?.symbol, input.market?.symbol);
    mismatch('Contract', parsed.contract?.purchaseList, input.contract);
    mismatch('Prediction', parsed.contract?.prediction, input.target ?? undefined);
    mismatch('Stake', parsed.stake, cents(input.stake));
    mismatch('Duration (ticks)', parsed.duration?.unit === 't' ? parsed.duration.value : undefined, input.duration_ticks);
    mismatch('Stop loss', parsed.risk.stopLoss, cents(input.stop_loss));
    mismatch('Take profit', parsed.risk.takeProfit, input.take_profit !== undefined ? cents(input.take_profit) : undefined);
    mismatch('Maximum trades', parsed.risk.maxRuns, Math.round(input.max_runs));

    const martingale = typeof input.martingale === 'number' && input.martingale > 1 ? cents(input.martingale) : undefined;
    mismatch('Martingale factor', parsed.martingale?.factor ?? undefined, martingale);
    mismatch('Martingale delay', parsed.martingale?.after_losses ?? 0, martingaleDelay(input.martingale_after_losses));

    const bulk = bulkCopies(input.bulk_trades);
    const bulkCap = (parsed.capabilities ?? []).find(cap => cap.slug === 'bulk_purchase');
    if (bulk > 1) {
        if (!bulkCap) issues.push(`Bulk trades: the signal buys ${bulk} copies but the instruction parsed none.`);
        else mismatch('Bulk copies', Number(bulkCap.params.count), bulk);
    } else if (bulkCap) {
        issues.push('Bulk trades: the instruction adds bulk buying but the signal is a single purchase.');
    }

    const entry = validEntryDigit(input.entry_digit);
    const gate = (parsed.capabilities ?? []).find(cap => cap.slug === 'entry_digit');
    if (entry === null) {
        if (gate) issues.push('Entry gate: the signal has no entry digit but the instruction still adds one.');
    } else if (!gate) {
        issues.push(`Entry gate: the signal waits for digit ${entry} but the instruction parsed no gate.`);
    } else {
        mismatch('Entry digit', Number(gate.params.value), entry);
        mismatch('Entry scan', String(gate.params.scan), input.entry_scan === 'once' ? 'once' : 'each_trade');
    }
    const over2Gate = (parsed.capabilities ?? []).find(cap => cap.slug === 'entry_over2');
    if (!input.entry_over2) {
        if (over2Gate) issues.push('Over 2 entry gate: the signal has no Over 2 strategy but the instruction still adds one.');
    } else if (!over2Gate) {
        issues.push('Over 2 entry gate: the signal waits for the Over 2 trigger but the instruction parsed no gate.');
    } else {
        mismatch(
            'Over 2 entry mode',
            String(over2Gate.params.mode),
            input.entry_over2 === 'M2' ? 'two' : input.entry_over2 === 'M3' ? 'three' : 'one'
        );
        if (input.entry_over2 === 'M3') {
            mismatch(
                'Over 2 runs',
                Number(over2Gate.params.runs),
                input.entry_over2_runs === 1 ? 1 : 2
            );
        }
    }
    return issues;
}
 
function evidenceText(input: ArchitectSignalInput): string {
    if (input.evidence) return input.evidence;
    const parts = [
        `Digits Intelligence signal: ${input.label} on ${input.market?.display ?? input.symbol}.`,
        `P(win) ${pct(input.probability)}; lower bound ${pct(input.probability_low)}.`,
        `Baseline ${input.baseline} ticks; window agreement ${pct(input.agreement)}.`,
    ];
    if (input.take_profit !== undefined) parts.push(`Take profit ${cents(input.take_profit)}.`);
    parts.push(`Stop loss ${cents(input.stop_loss)}.`);
    if (input.martingale && input.martingale > 1) {
        const delay = martingaleDelay(input.martingale_after_losses);
        parts.push(
            delay > 0
                ? `Martingale factor ${cents(input.martingale)} starts after ${delay} consecutive loss${
                      delay === 1 ? '' : 'es'
                  }.`
                : `Martingale factor ${cents(input.martingale)}.`
        );
    }
    const carry = carryState(input);
    if (carry) {
        parts.push(
            `Resuming after ${carry.losses} consecutive loss${carry.losses === 1 ? '' : 'es'} at a stake of ${cents(
                carry.stake
            )}.`
        );
    }
    const bulk = bulkCopies(input.bulk_trades);
    if (bulk > 1) {
        parts.push(
            `Bulk entry: every trade cycle buys ${bulk} copies of ${CONTRACT_LABELS[input.contract]}, each with an equal share of the ${cents(
                input.stake
            )} stake.`
        );
    }
    const entry = validEntryDigit(input.entry_digit);
    if (entry !== null) {
        parts.push(
            input.entry_scan === 'once'
                ? `Entry gate: the bot scans for the last digit ${entry} once, then trades the rest of the segment.`
                : `Entry gate: the bot waits until the last digit is ${entry} before placing a trade, and re-checks that gate before every trade.`
        );
    }
    if (input.entry_over2) {
        parts.push(
            input.entry_over2 === 'M3'
                ? `Over 2 mode three entry gate: the bot waits until the window touches two digits among 0, 1, 2, then buys on the first 5–9 digit, and ${
                      input.entry_over2_runs === 1
                          ? 'stops after that first run'
                          : 'buys the follow-up run on the next 0 or 1 before the cycle restarts'
                  }, revalidating the 1000-tick statistics before every purchase.`
                : input.entry_over2 === 'M2'
                  ? 'Over 2 mode two entry gate: the bot waits for 3+ consecutive upper ticks (0–4), then a lower tick (5–9), then the first return to 0–4, and revalidates the 1000-tick statistics before every purchase.'
                  : 'Over 2 mode one entry gate: the bot waits until the moving window touches two distinct digits among 0, 1, 2, and revalidates the 1000-tick statistics before every purchase.'
        );
    }
    if (input.quality) parts.push(`Evidence strength ${input.quality}.`);
    const account = isDemoAccount() ? 'the demo account' : 'the real account';
    parts.push(
        input.autorun
            ? `This bot was built and started on ${account}. The analyser re-syncs it when the locked signal changes.`
            : 'This bot was built but not started. Enable auto-run or press Run in the Bot Builder.'
    );
    return parts.join(' ');
}
 
function readChats(): Record<string, string> {
    try {
        const raw = localStorage.getItem(CHATS_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
        return {};
    }
}
 
function writeChats(chats: Record<string, string>) {
    try {
        localStorage.setItem(CHATS_KEY, JSON.stringify(chats));
    } catch {
        // The conversation still exists; only the symbol mapping is lost.
    }
}
 
/** One dedicated architect chat per market, never the user's other chats. */
function ensureConversation(symbol: string) {
    const chats = readChats();
    const stored = chats[symbol] ? getConversation(chats[symbol]) : null;
    if (stored) return stored;
    const title = `Digits Intelligence · ${symbol}`;
    const existing = getConversations().find(conversation => conversation.title === title);
    const conversation = existing ?? createConversation(title);
    chats[symbol] = conversation.id;
    writeChats(chats);
    return conversation;
}
 
function dispatchUpdate(id: string, select: boolean) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    window.dispatchEvent(new CustomEvent('ai-architect:conversation-updated', { detail: { id, select } }));
}
 
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
 
async function waitForBotStop(timeout_ms = 15000): Promise<boolean> {
    const started = Date.now();
    while (isBotRunning()) {
        if (Date.now() - started >= timeout_ms) return false;
        await wait(250);
    }
    return true;
}
 
const failure = (message: string, conversation_id: string | null = null): ArchitectSyncOutcome => ({
    ok: false,
    status: 'error',
    message,
    conversation_id,
    built: false,
    running: false,
});
 
/**
 * Builds (and optionally starts) the bot that mirrors a locked analyser
 * signal. Execution always follows the account that is connected, so a demo
 * or real session runs the same way. A bot the user started is never stopped.
 */
export async function syncArchitectSignal(input: ArchitectSignalInput): Promise<ArchitectSyncOutcome> {
    if (!input.market) return failure(`No market mapping is available for ${input.symbol}.`);
    if (!isLoggedIn()) return failure('Log in to let the AI Architect build and run the signal bot.');
    const demo = isDemoAccount();
 
    const conversation = ensureConversation(input.symbol);
 
    if (isBotRunning()) {
        if (!input.may_stop_running) {
            return {
                ok: false,
                status: 'skipped',
                message: 'A bot is already running; the signal was not applied so your bot stays untouched.',
                conversation_id: conversation.id,
                built: false,
                running: true,
            };
        }
        stopExecution();
        if (!(await waitForBotStop())) {
            return failure('The analyser bot did not stop in time, so the new signal was not applied.', conversation.id);
        }
    }
 
    let instruction: string;
    try {
        instruction = signalInstruction(input);
    } catch (error: any) {
        return failure(error?.message ?? String(error), conversation.id);
    }

    const drift = instructionMismatches(input, instruction);
    if (drift.length) {
        return failure(
            `The signal does not round-trip through the architect, so no mismatched bot was built. ${drift.join(' ')}`,
            conversation.id
        );
    }
 
    const bulk = bulkCopies(input.bulk_trades);
    if (input.stake / bulk < 0.35) {
        return failure(
            `Stake ${cents(input.stake)} split into ${bulk} contracts gives ${cents(
                input.stake / bulk
            )} each; the broker minimum is 0.35. Raise the stake or reduce bulk trades.`,
            conversation.id
        );
    }

    // The instruction is a complete profile, so it replaces whatever this
    // market's chat built before instead of patching it.
    const result = await processUserMessage(conversation, instruction, {
        market: input.market,
        authoritative: true,
        carry: carryState(input),
    });
    const updated = getConversation(conversation.id);
    if (!result.loadedXml || !updated?.xml) {
        return failure(`The architect did not build the bot: ${result.agentText}`, conversation.id);
    }
    // Never run a workspace that drifted from the XML the architect reported
    // (a failed or partial Blockly load used to leave the previous bot in
    // place while the analyser believed its new signal was applied).
    if (getCurrentXml() !== result.loadedXml) {
        return failure(
            'The workspace no longer matches the bot the architect just built, so the signal was not started. Rescan to rebuild it.',
            conversation.id
        );
    }
 
    addMessage(conversation.id, { role: 'agent', text: evidenceText(input) });
    dispatchUpdate(conversation.id, true);
 
    if (!input.autorun) {
        return {
            ok: true,
            status: 'ready',
            message: 'Bot built in the AI Architect. Auto-run is off, so it was not started.',
            conversation_id: conversation.id,
            built: true,
            running: false,
        };
    }
 
    const run = await startExecution();
    if (!run.ok) {
        return {
            ok: false,
            status: 'error',
            message: `Bot built, but execution did not start: ${run.message}`,
            conversation_id: conversation.id,
            built: true,
            running: false,
        };
    }
 
    return {
        ok: true,
        status: 'running',
        message: `Bot built in the AI Architect and started on ${demo ? 'the demo account' : 'the real account'}.`,
        conversation_id: conversation.id,
        built: true,
        running: true,
    };
}
 