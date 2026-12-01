import {
    addMessage,
    createConversation,
    getConversation,
    getConversations,
} from '@/services/ai-architect/conversations/manager';
import { isBotRunning, isDemoAccount, isLoggedIn, startDemoExecution, stopExecution } from '@/services/ai-architect/execution/controller';
import { resolveSymbolLive } from '@/services/ai-architect/knowledge/registries';
import { processUserMessage } from '@/services/ai-architect/orchestrator';
import type { MarketRef } from '@/services/ai-architect/types';
import { BASELINE_WINDOW, CONTRACT_LABELS, type DigitContract, type MarketInfo } from './types';
 
const CHATS_KEY = 'digit_analyser_architect_chats_v1';
 
export type ArchitectSignalInput = {
    symbol: string;
    market: MarketRef | null;
    contract: DigitContract;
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
    probability: number;
    probability_low: number;
    quality: string | null;
    baseline: number;
    agreement: number;
    /** Digit the bot waits for before buying; absent keeps legacy immediate entry. */
    entry_digit?: number | null;
    /** Recheck the gate before every trade, or scan the entry only once. */
    entry_scan?: 'each_trade' | 'once';
    autorun: boolean;
    /** Explicit opt-in for placing this bot's trades on a real account. */
    allow_live?: boolean;
    /** True only when the analyser started the running bot itself. */
    may_stop_running: boolean;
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
 * Deterministic instruction consumed by the architect's own parser. Market is
 * passed structurally as an override, so symbols outside the text lexicon work.
 */
export function signalInstruction(input: ArchitectSignalInput): string {
    if (!input.market) throw new Error('No market mapping is available for the architect.');
    const contract = CONTRACT_LABELS[input.contract];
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
    const gate = entry === null ? '' : `, entry digit equals ${entry}, ${scan}`;
    return `Build ${article(contract)} ${contract} bot on ${input.market.display}${prediction}, ${risk}, digit frequency over the last ${BASELINE_WINDOW} ticks${gate}.`;
}
 
const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;
 
function evidenceText(input: ArchitectSignalInput): string {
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
    if (input.quality) parts.push(`Evidence strength ${input.quality}.`);
    const account = input.allow_live ? 'the real account' : 'the demo account';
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
 * signal. Demo accounts run on request; real accounts need the explicit
 * allow_live opt-in. A bot the user started is never stopped.
 */
export async function syncArchitectSignal(input: ArchitectSignalInput): Promise<ArchitectSyncOutcome> {
    if (!input.market) return failure(`No market mapping is available for ${input.symbol}.`);
    if (!isLoggedIn()) return failure('Log in to let the AI Architect build and run the signal bot.');
    const demo = isDemoAccount();
    if (!demo && input.allow_live !== true) {
        return failure('Real-account execution is off. Turn on the live trading switch to build and run this signal on your real account.');
    }
 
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
    const result = await processUserMessage(conversation, instruction, { market: input.market, authoritative: true });
    const updated = getConversation(conversation.id);
    if (!result.loadedXml || !updated?.xml) {
        return failure(`The architect did not build the bot: ${result.agentText}`, conversation.id);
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
 
    const run = await startDemoExecution({ allowLive: input.allow_live === true });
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
 