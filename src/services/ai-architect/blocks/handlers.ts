import { MessageTypes } from '@/external/bot-skeleton/constants/messages';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';
import { notifyRiskStop } from '../execution/risk-notifications';
import { contractLabel, getContractOption } from './contract-options';
import { computeDigitFrequency } from './digit-frequency';
 
export type AiHandler = (engine: any, params: Record<string, any>) => any | Promise<any>;
 
const handlers = new Map<string, AiHandler>();
 
export function registerAiHandler(name: string, fn: AiHandler) {
    handlers.set(name, fn);
}
 
export function getAiHandler(name: string): AiHandler | undefined {
    return handlers.get(name);
}
 
export function listAiHandlers(): string[] {
    return [...handlers.keys()];
}
 
// Analysis reports go to the run panel's Journal tab. 'silent' matches the
// notification default, so JournalStore.playAudio skips playback.
const JOURNAL_CLASS = 'journal__text--info';
const JOURNAL_SOUND = 'silent';
const DIGIT_SCAN_WINDOW = 25;
 
const reportedAnalysis = new WeakMap<object, Map<string, string>>();
 
// Repeats of the same result (e.g. several percentage reads in one tick)
// would only add noise; a new tick changes the message and logs again.
function reportAnalysis(engine: any, key: string, message: string) {
    try {
        if (engine && typeof engine === 'object') {
            let seen = reportedAnalysis.get(engine);
            if (!seen) {
                seen = new Map();
                reportedAnalysis.set(engine, seen);
            }
            if (seen.get(key) === message) return;
            seen.set(key, message);
        }
        globalObserver.emit('ui.log.notify', {
            message,
            className: JOURNAL_CLASS,
            sound: JOURNAL_SOUND,
            message_type: MessageTypes.NOTIFY,
        });
    } catch {
        // Reporting must never interrupt trading.
    }
}
 
function describeDigitCondition(condition: string, value: number): string {
    switch (condition) {
        case 'even':
        case 'odd':
            return condition;
        case 'over':
        case 'under':
        case 'equals':
            return `${condition} ${Number.isFinite(value) ? value : '?'}`;
        default:
            return condition;
    }
}
 
async function recentDigits(engine: any, count: number): Promise<number[]> {
    try {
        if (typeof engine?.getTicks !== 'function' || typeof engine?.getLastDigitsFromList !== 'function') return [];
        const quotes = await engine.getTicks();
        if (!Array.isArray(quotes) || !quotes.length) return [];
        const digits = engine.getLastDigitsFromList(quotes);
        if (!Array.isArray(digits)) return [];
        return digits.filter(digit => Number.isInteger(digit) && digit >= 0 && digit <= 9).slice(-count);
    } catch {
        return [];
    }
}
 
function quoteText(engine: any, quote: number): string {
    try {
        const pip = Number(engine?.getPipSize?.());
        if (Number.isInteger(pip) && pip >= 0 && pip <= 8) return quote.toFixed(pip);
    } catch {
        // Fall back to the raw quote below.
    }
    return String(quote);
}
 
function finiteNumber(value: unknown): number {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return NaN;
    const number = Number(value);
    return Number.isFinite(number) ? number : NaN;
}
 
function validDigit(value: unknown): number {
    const digit = finiteNumber(value);
    return Number.isInteger(digit) && digit >= 0 && digit <= 9 ? digit : NaN;
}
 
function matchesDigit(digit: number, condition: string, value: number): boolean {
    switch (condition) {
        case 'even':
            return digit % 2 === 0;
        case 'odd':
            return digit % 2 === 1;
        case 'over':
            return digit > value;
        case 'under':
            return digit < value;
        case 'equals':
            return digit === value;
        default:
            return false;
    }
}
 
// Latest settled contract of the running trade engine, if one is available.
// Used by entry gates that re-arm based on win/loss streaks.
function settledOutcome(engine: any): { id: string; outcome: 'win' | 'loss' | 'draw' } | null {
    const contract = engine?.data?.contract;
    if (!contract) return null;
    const finished =
        contract.is_sold === 1 ||
        contract.is_sold === true ||
        (contract.is_sold === undefined && ['sold', 'won', 'lost'].includes(contract.status));
    if (!finished) return null;
    const id = contract.contract_id;
    const validId = (typeof id === 'string' && id.length > 0) || (typeof id === 'number' && Number.isFinite(id));
    if (!validId) return null;
    const sell = finiteNumber(contract.sell_price);
    const buy = finiteNumber(contract.buy_price);
    if (!(sell >= 0) || !(buy >= 0)) return null;
    return { id: String(id), outcome: sell > buy ? 'win' : sell < buy ? 'loss' : 'draw' };
}
 
registerAiHandler('digit_frequency', async (engine, params) => {
    const ticks = finiteNumber(params.ticks === undefined ? 1000 : params.ticks);
    if (!Number.isInteger(ticks) || ticks < 1 || ticks > 5000) {
        throw new RangeError('Tick count must be an integer from 1 to 5000.');
    }
    const digit = validDigit(params.digit === undefined ? 0 : params.digit);
    if (params.pick === 'percentage' && !Number.isFinite(digit)) return 0;
    const result = await engine.getDigitFrequency(ticks);
    if (result && Array.isArray(result.percentages)) {
        const breakdown = result.percentages.map((pct: number, index: number) => `${index}: ${pct.toFixed(1)}%`).join(' | ');
        const hot = result.percentages[result.most_frequent] ?? 0;
        const cold = result.percentages[result.least_frequent] ?? 0;
        reportAnalysis(
            engine,
            `digit_frequency:${ticks}`,
            `AI digit analysis (last ${ticks} ticks, ${result.total} samples) | ${breakdown} | hot ${result.most_frequent} (${hot.toFixed(
                1
            )}%) | cold ${result.least_frequent} (${cold.toFixed(1)}%)`
        );
    }
    switch (params.pick) {
        case 'most_frequent':
            return result.most_frequent;
        case 'least_frequent':
            return result.least_frequent;
        case 'counts':
            return result.counts;
        case 'percentage':
            return result.percentages[digit] ?? 0;
        case 'percentages':
        default:
            return result.percentages;
    }
});
 
registerAiHandler('last_digit', async engine => {
    const digit = validDigit(await engine.getLastDigit());
    if (!Number.isFinite(digit)) throw new RangeError('No valid last digit is available.');
    return digit;
});
 
registerAiHandler('tick_direction', async (engine, params) => {
    const dir = await engine.checkDirection(params.direction === 'fall' ? 'fall' : 'rise');
    return dir ? 1 : 0;
});
 
const stopRequests = new WeakMap<object, Promise<boolean>>();
 
function isSettled(engine: any): boolean {
    return !engine.contractId && engine.isSold !== false;
}
 
async function stopEngine(engine: any, reason: string): Promise<boolean> {
    if (!isSettled(engine)) return false;
    const pending = stopRequests.get(engine);
    if (pending) return pending;
    const request = (async () => {
        // Lazy loading avoids the DBot -> interpreter -> handlers initialization cycle.
        const { default: dbot } = await import('@/external/bot-skeleton/scratch/dbot');
        if (dbot.interpreter?.bot.tradeEngine !== engine) return false;
        try {
            globalObserver.emit('ui.log.error', reason);
        } catch {
            // Logging must not prevent a stop.
        }
        // Settled DBot.stopBot calls terminateSession without multiplier UI confirmation.
        await dbot.stopBot();
        return true;
    })();
    stopRequests.set(engine, request);
    try {
        const stopped = await request;
        if (!stopped) stopRequests.delete(engine);
        return stopped;
    } catch (error) {
        stopRequests.delete(engine);
        throw error;
    }
}
 
// The bot decides from its own session total, then tells the monitoring
// analyser, which stops the session with the same reason.
registerAiHandler('take_profit', async (engine, params) => {
    const threshold = finiteNumber(params.amount);
    const profit = finiteNumber(engine.sessionProfit);
    if (threshold > 0 && profit >= threshold) {
        const stopped = await stopEngine(engine, `Take profit reached: profit ${profit} >= ${threshold}. Stopping bot.`);
        if (stopped) notifyRiskStop({ kind: 'take_profit', profit, threshold });
        return stopped;
    }
    return false;
});
 
registerAiHandler('stop_loss', async (engine, params) => {
    const threshold = finiteNumber(params.amount);
    const profit = finiteNumber(engine.sessionProfit);
    if (threshold > 0 && profit <= -threshold) {
        const stopped = await stopEngine(engine, `Stop loss reached: profit ${profit} <= -${threshold}. Stopping bot.`);
        if (stopped) notifyRiskStop({ kind: 'stop_loss', profit, threshold });
        return stopped;
    }
    return false;
});
 
registerAiHandler('max_runs', async (engine, params) => {
    const count = finiteNumber(params.count);
    const runs = finiteNumber(engine.sessionRuns);
    // sessionRuns increments on purchase, so only evaluate it after settlement.
    if (Number.isInteger(count) && count > 0 && Number.isInteger(runs) && runs >= count) {
        return stopEngine(engine, `Maximum runs reached: ${runs} >= ${count}. Stopping bot.`);
    }
    return false;
});
 
interface ReverseMartingaleState {
    stake: number;
    lastContractId: string | null;
    base: number;
    factor: number;
    max: number;
}
 
const reverseMartingaleSessions = new WeakMap<object, { runs: number; blocks: Map<string, ReverseMartingaleState> }>();
 
registerAiHandler('reverse_martingale', (engine, params) => {
    const base = finiteNumber(params.base === undefined ? 1 : params.base);
    const factor = finiteNumber(params.factor === undefined ? 2 : params.factor);
    const max = finiteNumber(params.max === undefined ? base * factor ** 6 : params.max);
    if (!(base > 0) || !(factor >= 1) || !(max >= base)) {
        throw new RangeError('Reverse martingale requires a positive base, factor >= 1 and a finite cap >= base.');
    }
    if (typeof params.blockId !== 'string' || !params.blockId) return base;
    const runs = finiteNumber(engine.sessionRuns);
    let session = reverseMartingaleSessions.get(engine);
    if (!session || runs < session.runs) {
        session = { runs, blocks: new Map() };
        reverseMartingaleSessions.set(engine, session);
    }
    session.runs = runs;
    let state = session.blocks.get(params.blockId);
    if (!state || state.base !== base || state.factor !== factor || state.max !== max) {
        state = { stake: base, lastContractId: null, base, factor, max };
        session.blocks.set(params.blockId, state);
    }
    const contract = engine.data?.contract;
    const id = contract?.contract_id;
    const finished = contract && (
        contract.is_sold === 1 || contract.is_sold === true ||
        (contract.is_sold === undefined && ['sold', 'won', 'lost'].includes(contract.status))
    );
    const validId = (typeof id === 'string' && id.length > 0) || (typeof id === 'number' && Number.isFinite(id));
    if (runs === 0 && validId) state.lastContractId = String(id);
    if (runs !== 0 && finished && validId && String(id) !== state.lastContractId) {
        const sell = finiteNumber(contract.sell_price);
        const buy = finiteNumber(contract.buy_price);
        if (sell >= 0 && buy >= 0) {
            state.stake = sell > buy ? Math.min(state.stake * factor, max) : base;
            state.lastContractId = String(id);
        }
    }
    return state.stake;
});
 
interface EntryScannerState {
    direction: 'rise' | 'fall';
    ticks: number;
    latched: boolean;
}
 
const entryScannerSessions = new WeakMap<object, { runs: number; blocks: Map<string, EntryScannerState> }>();
const entryDigitSessions = new WeakMap<object, { runs: number; blocks: Map<string, EntryDigitState> }>();
 
// Shared per-engine session bookkeeping for one-shot entry latches. A new bot
// run restarts sessionRuns, which invalidates every latch from the old run.
function scanSession<T>(
    sessions: WeakMap<object, { runs: number; blocks: Map<string, T> }>,
    engine: any
): { runs: number; blocks: Map<string, T> } {
    const runs = finiteNumber(engine.sessionRuns);
    let session = sessions.get(engine);
    if (!session || (Number.isFinite(runs) && runs < session.runs)) {
        session = { runs: Number.isFinite(runs) ? runs : 0, blocks: new Map() };
        sessions.set(engine, session);
    }
    if (Number.isFinite(runs)) session.runs = runs;
    return session;
}
 
function scanInstance(value: unknown): string {
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}
 
registerAiHandler('entry_scanner', async (engine, params) => {
    const count = finiteNumber(params.ticks === undefined ? 3 : params.ticks);
    if (!Number.isInteger(count) || count < 2 || count > 4999) return false;
    if (params.direction !== undefined && !['rise', 'fall'].includes(params.direction)) return false;
    const direction = params.direction === 'fall' ? 'fall' : 'rise';
    const scan = params.scan === 'once' ? 'once' : 'each_trade';
    const instance = scanInstance(params.blockId);
    const latchable = scan === 'once' && instance !== '' && engine && typeof engine === 'object';
 
    let state: EntryScannerState | undefined;
    if (latchable) {
        const session = scanSession(entryScannerSessions, engine);
        state = session.blocks.get(instance);
        if (!state || state.direction !== direction || state.ticks !== count) {
            state = { direction, ticks: count, latched: false };
            session.blocks.set(instance, state);
        }
        if (state.latched) {
            reportAnalysis(
                engine,
                `entry_scanner:${direction}:${count}:once:${instance}`,
                `AI entry scanner | ${direction === 'rise' ? 'up' : 'down'} ${count}-tick entry already locked in — scanning once`
            );
            return true;
        }
    }
 
    const quotes: unknown[] = await engine.getTickHistory(count + 1);
    if (!Array.isArray(quotes) || quotes.length < count + 1) return false;
    let matched = true;
    for (let i = quotes.length - count; i < quotes.length; i++) {
        const current = finiteNumber(quotes[i]);
        const previous = finiteNumber(quotes[i - 1]);
        if (!Number.isFinite(current) || !Number.isFinite(previous)) return false;
        if (direction === 'rise' ? current <= previous : current >= previous) matched = false;
    }
    if (state && matched) state.latched = true;
    const window = quotes.slice(-(count + 1)).map(quote => quoteText(engine, finiteNumber(quote)));
    reportAnalysis(
        engine,
        `entry_scanner:${direction}:${count}:${scan}:${instance}`,
        `AI entry scanner | scan ${scan === 'once' ? 'once' : 'each trade'} | last ${count} ticks ${
            direction === 'rise' ? 'up' : 'down'
        }: ${window.join(' → ')} → ${
            matched ? `<strong>matched — placing trade</strong>${scan === 'once' ? ' (locked in)' : ''}` : 'no match — waiting'
        }`
    );
    return matched;
});
 
interface EntryDigitState {
    condition: string;
    value: number;
    latched: boolean;
}
 
registerAiHandler('entry_digit', async (engine, params) => {
    const condition = String(params.condition ?? 'even');
    // A wired VALUE_VAR (the seeded prediction) wins so the digit lives in one place.
    const fromVariable = validDigit(params.value_var);
    const value = Number.isFinite(fromVariable) ? fromVariable : validDigit(params.value === undefined ? 0 : params.value);
    const scan = params.scan === 'once' ? 'once' : 'each_trade';
    const instance = scanInstance(params.blockId);
    const latchable = scan === 'once' && instance !== '' && engine && typeof engine === 'object';
 
    let state: EntryDigitState | undefined;
    if (latchable) {
        const session = scanSession(entryDigitSessions, engine);
        state = session.blocks.get(instance);
        if (!state || state.condition !== condition || state.value !== value) {
            state = { condition, value, latched: false };
            session.blocks.set(instance, state);
        }
        if (state.latched) {
            reportAnalysis(
                engine,
                `entry_digit:${condition}:${value}:once:${instance}`,
                `AI entry digit scan | ${describeDigitCondition(condition, value)} entry already locked in — scanning once`
            );
            return true;
        }
    }
 
    const digit = validDigit(await engine.getLastDigit());
    if (!Number.isFinite(digit)) return false;
    const matched = matchesDigit(digit, condition, value);
    if (state && matched) state.latched = true;
 
    const window = await recentDigits(engine, DIGIT_SCAN_WINDOW);
    const recent = window.length ? `last ${window.length} digits: ${window.join(' ')} | ` : '';
    reportAnalysis(
        engine,
        `entry_digit:${condition}:${value}:${scan}:${instance}`,
        `AI entry digit scan | scan ${scan === 'once' ? 'once' : 'each trade'} | ${recent}current digit ${digit} | ${describeDigitCondition(
            condition,
            value
        )} → ${matched ? `<strong>matched — placing trade</strong>${scan === 'once' ? ' (locked in)' : ''}` : 'no match — waiting'}`
    );
    return matched;
});
 
interface EntryDigitPatternState {
    ticks: number;
    under: number;
    above: number;
    threshold: number;
    mode: 'at_least' | 'above';
    latched: boolean;
}

const entryDigitPatternSessions = new WeakMap<object, { runs: number; blocks: Map<string, EntryDigitPatternState> }>();

function digitPatternText(state: { ticks: number; under: number; above: number; threshold: number; mode: string }): string {
    const aboveSide = state.mode === 'above' ? 'above' : 'at or above';
    return `${state.under} of last ${state.ticks} digits under ${state.threshold}, ${state.above} ${aboveSide} ${state.threshold}`;
}

registerAiHandler('entry_digit_pattern', async (engine, params) => {
    const ticks = finiteNumber(params.ticks === undefined ? 3 : params.ticks);
    const under = finiteNumber(params.under === undefined ? 2 : params.under);
    const above = finiteNumber(params.above === undefined ? 1 : params.above);
    // A wired THRESHOLD_VAR (the seeded prediction) wins so the digit lives in one place.
    const fromVariable = finiteNumber(params.threshold_var);
    const threshold =
        Number.isInteger(fromVariable) && fromVariable >= 0 && fromVariable <= 9
            ? fromVariable
            : finiteNumber(params.threshold === undefined ? 7 : params.threshold);
    if (!Number.isInteger(ticks) || ticks < 2 || ticks > 100) {
        throw new RangeError('Digit pattern window must be a whole number from 2 to 100.');
    }
    if (!Number.isInteger(under) || under < 0 || under > ticks) {
        throw new RangeError('Digit pattern under count must be a whole number inside the window.');
    }
    if (!Number.isInteger(above) || above < 0 || above > ticks) {
        throw new RangeError('Digit pattern above count must be a whole number inside the window.');
    }
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 9) {
        throw new RangeError('Digit pattern threshold must be a whole digit from 0 to 9.');
    }
    const mode: 'at_least' | 'above' = params.mode === 'above' ? 'above' : 'at_least';
    const scan = params.scan === 'once' ? 'once' : 'each_trade';
    const instance = scanInstance(params.blockId);
    const latchable = scan === 'once' && instance !== '' && engine && typeof engine === 'object';
    const stateParts = { ticks, under, above, threshold, mode };

    let state: EntryDigitPatternState | undefined;
    if (latchable) {
        const session = scanSession(entryDigitPatternSessions, engine);
        state = session.blocks.get(instance);
        if (
            !state ||
            state.ticks !== ticks ||
            state.under !== under ||
            state.above !== above ||
            state.threshold !== threshold ||
            state.mode !== mode
        ) {
            state = { ...stateParts, latched: false };
            session.blocks.set(instance, state);
        }
        if (state.latched) {
            reportAnalysis(
                engine,
                `entry_digit_pattern:${ticks}:${under}:${above}:${threshold}:${mode}:once:${instance}`,
                `AI digit pattern | ${digitPatternText(stateParts)} entry already locked in — scanning once`
            );
            return true;
        }
    }

    let digits: number[] = [];
    if (typeof engine?.getTickHistory === 'function' && typeof engine?.getLastDigitsFromList === 'function') {
        const quotes = await engine.getTickHistory(ticks);
        if (Array.isArray(quotes) && quotes.length >= ticks) {
            digits = engine
                .getLastDigitsFromList(quotes)
                .filter((digit: unknown) => Number.isInteger(digit) && (digit as number) >= 0 && (digit as number) <= 9);
        }
    }
    if (digits.length < ticks) return false;

    const underHits = digits.filter(digit => digit < threshold).length;
    const aboveHits = digits.filter(digit => (mode === 'above' ? digit > threshold : digit >= threshold)).length;
    const matched = underHits >= under && aboveHits >= above;
    if (state && matched) state.latched = true;
    reportAnalysis(
        engine,
        `entry_digit_pattern:${ticks}:${under}:${above}:${threshold}:${mode}:${scan}:${instance}`,
        `AI digit pattern | scan ${scan === 'once' ? 'once' : 'each trade'} | last ${ticks} digits: ${digits.join(' ')} | ${digitPatternText(
            stateParts
        )} → ${matched ? `<strong>matched — placing trade</strong>${scan === 'once' ? ' (locked in)' : ''}` : 'no match — waiting'}`
    );
    return matched;
});

// MODE 4 gate: re-derives the exact Over 2 statistics and lane trigger from
// the live tick stream on every evaluation, so the bot validates immediately
// before every purchase instead of trusting the scan snapshot.
const OVER2_GATE_WINDOW = 1000;
const OVER2_GATE_COLD = [0, 1, 2];
const OVER2_GATE_FLOOR = 0.1;
const OVER2_GATE_UPPER_MAX = 4;
const OVER2_GATE_UPPER_RUN = 3;
const OVER2_GATE_TOUCH = 5;

interface Over2GateState {
    mode: 'one' | 'two' | 'three';
    /** Mode three run plan this state was built for. */
    runs: 1 | 2;
    /** Mode one: the current cold-touch window already bought; wait for it to clear. */
    latched: boolean;
    /** Mode three: the follow-up run already executed for the first-run signal. */
    followup_done: boolean;
}

const over2GateSessions = new WeakMap<object, { runs: number; blocks: Map<string, Over2GateState> }>();

async function over2GateDigits(engine: any): Promise<number[]> {
    try {
        if (typeof engine?.getTickHistory === 'function' && typeof engine?.getLastDigitsFromList === 'function') {
            const quotes = await engine.getTickHistory(OVER2_GATE_WINDOW);
            if (Array.isArray(quotes) && quotes.length) {
                const digits = engine
                    .getLastDigitsFromList(quotes)
                    .filter((digit: unknown) => Number.isInteger(digit) && (digit as number) >= 0 && (digit as number) <= 9);
                if (digits.length >= 30) return digits.slice(-OVER2_GATE_WINDOW);
            }
        }
    } catch {
        // Fall back to the shared recent-digits reader below.
    }
    return recentDigits(engine, OVER2_GATE_WINDOW);
}

function over2GateRead(digits: number[], mode: 'one' | 'two' | 'three') {
    const window = Math.min(digits.length, OVER2_GATE_WINDOW);
    const counts = new Array(10).fill(0);
    for (const digit of digits.slice(-window)) counts[digit] += 1;
    const share = (digit: number) => (window ? counts[digit] / window : 0);
    const ranked = counts
        .map((count, digit) => ({ digit, count }))
        .sort((a, b) => b.count - a.count || a.digit - b.digit);
    const cold = OVER2_GATE_COLD.filter(digit => share(digit) < OVER2_GATE_FLOOR);
    // Mode three needs the top two digits in 4–9; modes one and two need > 2
    // (and mode two an even most digit).
    const active =
        window >= 30 &&
        cold.length >= 2 &&
        (mode === 'three'
            ? ranked[0].digit >= 4 && ranked[1].digit >= 4
            : ranked[0].digit > 2 && ranked[1].digit > 2 && (mode === 'one' || ranked[0].digit % 2 === 0));
    const touched = [...new Set(digits.slice(-OVER2_GATE_TOUCH).filter(digit => digit <= 2))].sort((a, b) => a - b);
    let index = digits.length - 1;
    let upper = 0;
    while (index >= 0 && digits[index] <= OVER2_GATE_UPPER_MAX) {
        upper += 1;
        index -= 1;
    }
    let lower = 0;
    while (index >= 0 && digits[index] > OVER2_GATE_UPPER_MAX) {
        lower += 1;
        index -= 1;
    }
    let base = 0;
    while (index >= 0 && digits[index] <= OVER2_GATE_UPPER_MAX) {
        base += 1;
        index -= 1;
    }
    // Fires only on the first upper tick after the lower confirmation.
    const sequenceReady = upper === 1 && lower >= 1 && base >= OVER2_GATE_UPPER_RUN;
    // Mode three first run: two distinct cold touches among 0, 1, 2, then the
    // first 5–9 digit, which must be the newest tick to fire.
    let coldTouches = 0;
    const coldTouched: number[] = [];
    let firstReady = false;
    for (let at = 0; at < digits.length; at++) {
        const digit = digits[at];
        firstReady = false;
        if (coldTouches < 2) {
            if (digit <= 2 && !coldTouched.includes(digit)) {
                coldTouches += 1;
                coldTouched.push(digit);
            }
            continue;
        }
        if (digit >= 5) {
            firstReady = at === digits.length - 1;
            coldTouches = 0;
            coldTouched.length = 0;
        }
    }
    const lastDigit = digits.length ? digits[digits.length - 1] : null;
    const followupReady = lastDigit === 0 || lastDigit === 1;
    return {
        window,
        share,
        cold,
        most: ranked[0].digit,
        second: ranked[1].digit,
        active,
        touched,
        sequenceReady,
        upper,
        lower,
        base,
        coldTouches,
        coldTouched,
        firstReady,
        followupReady,
    };
}

registerAiHandler('entry_over2', async (engine, params) => {
    const mode: 'one' | 'two' | 'three' =
        params.mode === 'three' ? 'three' : params.mode === 'two' ? 'two' : 'one';
    const runs: 1 | 2 = mode === 'three' && Number(params.runs) === 1 ? 1 : 2;
    const instance = scanInstance(params.blockId);
    const stateful = instance !== '' && engine && typeof engine === 'object';
    let state: Over2GateState | undefined;
    if (stateful) {
        const session = scanSession(over2GateSessions, engine);
        state = session.blocks.get(instance);
        if (!state || state.mode !== mode || state.runs !== runs) {
            state = { mode, runs, latched: false, followup_done: false };
            session.blocks.set(instance, state);
        }
    }

    const digits = await over2GateDigits(engine);
    const label = mode === 'one' ? 'mode one' : mode === 'two' ? 'mode two' : 'mode three';
    if (digits.length < 30) {
        reportAnalysis(
            engine,
            `entry_over2:${mode}:${instance}`,
            `AI Over 2 ${label} gate | waiting for at least 30 ticks (${digits.length} available)`
        );
        return false;
    }

    const read = over2GateRead(digits, mode);
    const runsSoFar = finiteNumber(engine.sessionRuns);
    const runsCount = Number.isFinite(runsSoFar) ? runsSoFar : 0;
    // Mode one buys on the touch; the latch holds until the moving window
    // clears so one touch event can never open back-to-back contracts.
    if (mode === 'one' && state?.latched && read.touched.length < 2) state.latched = false;
    let trigger = false;
    if (mode === 'three') {
        if (runsCount === 0) {
            // First run: only the newest tick may complete the cold-touch → 5–9 sequence.
            trigger = read.firstReady;
        } else if (runs >= 2 && !state?.followup_done) {
            // Second run: one 0 or 1 after the first purchase, never repeated.
            trigger = read.followupReady;
        }
        if (trigger && state) {
            if (runsCount === 0) state.followup_done = false;
            else state.followup_done = true;
        }
    } else {
        trigger = mode === 'one' ? read.touched.length >= 2 && !state?.latched : read.sequenceReady;
        if (mode === 'one' && trigger && state) state.latched = true;
    }

    const stats = `most ${read.most} (${(read.share(read.most) * 100).toFixed(2)}%), second ${read.second} (${(
        read.share(read.second) * 100
    ).toFixed(2)}%), 0/1/2 below 10%: ${read.cold.join(', ') || 'none'} (${read.cold.length}/3)`;
    const progress =
        mode === 'one'
            ? `cold touches in last ${OVER2_GATE_TOUCH} ticks: ${read.touched.join(', ') || 'none'} (${read.touched.length}/2)`
            : mode === 'two'
              ? `upper run ${read.upper}, lower run ${read.lower}, prior upper ${read.base} (need 3 upper → 1 lower → return)`
              : `cold touches ${read.coldTouches}${
                    read.coldTouched.length ? ` (${read.coldTouched.join(', ')})` : ''
                } (need 2 → 5–9), ${runsCount === 0 ? 'first run due on the next 5–9 digit' : runs >= 2 && !state?.followup_done ? 'second run due on 0 or 1' : 'waiting'} | runs ${runsCount}/${runs}`;
    reportAnalysis(
        engine,
        `entry_over2:${mode}:${instance}`,
        `AI Over 2 ${label} gate | stats ${read.active ? 'active' : 'inactive'} | ${stats} | ${progress} → ${
            read.active && trigger ? '<strong>trigger fired — placing Over 2 trade</strong>' : 'waiting'
        }`
    );
    return read.active && trigger;
});

interface EntryDigitRescanState {
    condition: string;
    value: number;
    wins: number;
    losses: number;
    latched: boolean;
    winStreak: number;
    lossStreak: number;
    lastContractId: string | null;
}
 
const entryDigitRescanSessions = new WeakMap<object, { runs: number; blocks: Map<string, EntryDigitRescanState> }>();
 
function streakText(count: number, target: number): string {
    return `${count}/${target || 'off'}`;
}
 
registerAiHandler('entry_digit_rescan', async (engine, params) => {
    const condition = String(params.condition ?? 'even');
    const value = validDigit(params.value === undefined ? 0 : params.value);
    const wins = finiteNumber(params.wins === undefined ? 3 : params.wins);
    const losses = finiteNumber(params.losses === undefined ? 2 : params.losses);
    if (!Number.isInteger(wins) || wins < 0 || wins > 100) {
        throw new RangeError('Re-scan wins must be a whole number from 0 to 100.');
    }
    if (!Number.isInteger(losses) || losses < 0 || losses > 100) {
        throw new RangeError('Re-scan losses must be a whole number from 0 to 100.');
    }
    const instance = scanInstance(params.blockId);
    const stateful = instance !== '' && engine && typeof engine === 'object';
 
    let state: EntryDigitRescanState | undefined;
    let rearmed: 'wins' | 'losses' | null = null;
    if (stateful) {
        const session = scanSession(entryDigitRescanSessions, engine);
        state = session.blocks.get(instance);
        const settled = settledOutcome(engine);
        if (
            !state ||
            state.condition !== condition ||
            state.value !== value ||
            state.wins !== wins ||
            state.losses !== losses
        ) {
            // A settlement that predates this configuration is adopted, not counted.
            state = {
                condition,
                value,
                wins,
                losses,
                latched: false,
                winStreak: 0,
                lossStreak: 0,
                lastContractId: settled ? settled.id : null,
            };
            session.blocks.set(instance, state);
        }
        if (settled && settled.id !== state.lastContractId) {
            state.lastContractId = settled.id;
            if (settled.outcome === 'win') {
                state.winStreak += 1;
                state.lossStreak = 0;
            } else if (settled.outcome === 'loss') {
                state.lossStreak += 1;
                state.winStreak = 0;
            } else {
                state.winStreak = 0;
                state.lossStreak = 0;
            }
            if (state.latched && wins > 0 && state.winStreak >= wins) rearmed = 'wins';
            else if (state.latched && losses > 0 && state.lossStreak >= losses) rearmed = 'losses';
            if (rearmed) {
                state.latched = false;
                state.winStreak = 0;
                state.lossStreak = 0;
            }
        }
        if (state.latched) {
            reportAnalysis(
                engine,
                `entry_digit_rescan:${condition}:${value}:${wins}:${losses}:locked:${instance}`,
                `AI entry digit re-scan | ${describeDigitCondition(condition, value)} entry locked in | win streak ${streakText(
                    state.winStreak,
                    wins
                )} | loss streak ${streakText(state.lossStreak, losses)}`
            );
            return true;
        }
    }
 
    const digit = validDigit(await engine.getLastDigit());
    if (!Number.isFinite(digit)) return false;
    const matched = matchesDigit(digit, condition, value);
    if (state && matched) state.latched = true;
 
    const window = await recentDigits(engine, DIGIT_SCAN_WINDOW);
    const recent = window.length ? `last ${window.length} digits: ${window.join(' ')} | ` : '';
    const rearm =
        rearmed === 'wins'
            ? `re-armed after ${wins} consecutive win${wins === 1 ? '' : 's'} | `
            : rearmed === 'losses'
              ? `re-armed after ${losses} consecutive loss${losses === 1 ? '' : 'es'} | `
              : '';
    reportAnalysis(
        engine,
        `entry_digit_rescan:${condition}:${value}:${wins}:${losses}:${instance}`,
        `AI entry digit re-scan | ${rearm}${recent}current digit ${digit} | ${describeDigitCondition(condition, value)} → ${
            matched ? `<strong>matched — placing trade</strong>${state ? ' (locked in)' : ''}` : 'no match — waiting'
        } | win streak ${streakText(state?.winStreak ?? 0, wins)} | loss streak ${streakText(state?.lossStreak ?? 0, losses)}`
    );
    return matched;
});
 
async function trendStreak(engine: any, count: number, trend: 'rise' | 'fall'): Promise<boolean> {
    const quotes: unknown[] = await engine.getTickHistory(count + 1);
    if (!Array.isArray(quotes) || quotes.length < count + 1) return false;
    for (let index = quotes.length - count; index < quotes.length; index++) {
        const current = finiteNumber(quotes[index]);
        const previous = finiteNumber(quotes[index - 1]);
        if (!Number.isFinite(current) || !Number.isFinite(previous)) return false;
        if (trend === 'rise' ? current <= previous : current >= previous) return false;
    }
    return true;
}

// Generic evaluator behind user-registered logic blocks. The block carries the
// rule as flat params, so new blocks need no new code — only a new spec.
registerAiHandler('custom_condition', async (engine, params) => {
    const kind = String(params.kind ?? '');
    const value = finiteNumber(params.value);
    const streak = Math.min(100, Math.max(1, Math.round(finiteNumber(params.streak ?? 1)) || 1));
    let matched = false;
    let detail = '';
    if (kind === 'digit_equals' || kind === 'parity' || kind === 'digit_over' || kind === 'digit_under') {
        const digits = await recentDigits(engine, Math.min(streak, 100));
        const complete = digits.length === Math.min(streak, 100);
        const test = (digit: number) =>
            kind === 'digit_equals'
                ? digit === value
                : kind === 'parity'
                  ? digit % 2 === (String(params.parity) === 'odd' ? 1 : 0)
                  : kind === 'digit_over'
                    ? digit > value
                    : digit < value;
        matched = complete && digits.every(test);
        detail = `last ${digits.length} digit${digits.length === 1 ? '' : 's'} ${digits.join(' ')} | rule ${kind}${
            kind === 'parity' ? ` ${String(params.parity)}` : ` ${value}`
        }`;
    } else if (kind === 'streak_trend') {
        const trend = String(params.trend) === 'fall' ? 'fall' : 'rise';
        matched = await trendStreak(engine, streak, trend);
        detail = `${streak} consecutive ${trend === 'rise' ? 'rising' : 'falling'} ticks`;
    } else if (kind === 'profit_at_least') {
        const profit = finiteNumber(engine.sessionProfit);
        matched = Number.isFinite(profit) && profit >= value;
        detail = `session profit ${profit} >= ${value}`;
    } else if (kind === 'runs_at_least') {
        const runs = finiteNumber(engine.sessionRuns);
        matched = Number.isFinite(runs) && runs >= value;
        detail = `settled runs ${runs} >= ${value}`;
    } else if (kind === 'balance_at_least' || kind === 'balance_below') {
        const balance = finiteNumber(await engine.getBalance?.('NUM'));
        matched = Number.isFinite(balance) && (kind === 'balance_at_least' ? balance >= value : balance < value);
        detail = `balance ${balance} ${kind === 'balance_at_least' ? '>=' : '<'} ${value}`;
    }
    reportAnalysis(
        engine,
        `custom_condition:${kind}:${value}:${streak}:${String(params.parity ?? '')}:${String(params.trend ?? '')}:${String(
            params.blockId ?? ''
        )}`,
        `AI custom condition | ${detail || 'rule unknown'} → ${matched ? '<strong>matched — placing trade</strong>' : 'no match — waiting'}`
    );
    return matched;
});

const BARRIER_PATTERN = /^[+-]?\d+(?:\.\d+)?$/;const BULK_LIMIT = 50;
 
interface AiLeg {
    contract_type: string;
    prediction?: number;
    barrier?: string;
    barrier2?: string;
}
 
function barrierText(value: unknown, label: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    const text = String(value).trim();
    if (!text) return undefined;
    if (!BARRIER_PATTERN.test(text)) {
        throw new RangeError(`${label} barrier must be a number such as +0.5 or 1234.56.`);
    }
    return text;
}
 
// Resolves one purchase leg from the block fields. Digit contracts need a digit
// (their own field or the inherited Trade parameters prediction), barrier
// contracts need a barrier (absolute or offset), and in/out contracts need both
// barriers.
function resolveLeg(
    contract: unknown,
    digit: unknown,
    barrier: unknown,
    barrier2: unknown,
    label: string,
    inheritPrediction?: number
): AiLeg {
    const option = getContractOption(contract);
    if (!option) throw new RangeError(`${label} contract must be one of the available contract types.`);
    const leg: AiLeg = { contract_type: option.value };
 
    if (option.param === 'digit') {
        const explicit = digit !== undefined && digit !== null && String(digit).trim() !== '';
        const prediction = explicit ? validDigit(digit) : validDigit(inheritPrediction);
        if (!Number.isFinite(prediction) || prediction < option.min! || prediction > option.max!) {
            const source = explicit
                ? ''
                : ` (the Trade parameters prediction has none; set the digit or the prediction)`;
            throw new RangeError(
                `${label} digit must be a whole digit from ${option.min} to ${option.max} for ${option.label}${source}.`
            );
        }
        leg.prediction = prediction;
    } else if (option.param === 'prediction') {
        if (digit !== undefined && digit !== null && String(digit).trim() !== '') {
            const prediction = validDigit(digit);
            if (!Number.isFinite(prediction)) {
                throw new RangeError(`${label} selected tick must be a whole digit from 0 to 9 for ${option.label}.`);
            }
            leg.prediction = prediction;
        }
    } else if (option.param === 'barrier') {
        const value = barrierText(barrier, label);
        if (value === undefined) {
            throw new RangeError(`${label} needs a barrier for ${option.label}, for example +0.5 or an absolute price.`);
        }
        leg.barrier = value;
    } else if (option.param === 'range') {
        const low = barrierText(barrier, label);
        const high = barrierText(barrier2, label);
        if (low === undefined || high === undefined) {
            throw new RangeError(`${label} needs low and high barriers for ${option.label}.`);
        }
        if (/^\d+(?:\.\d+)?$/.test(low) && /^\d+(?:\.\d+)?$/.test(high) && Number(low) >= Number(high)) {
            throw new RangeError(`${label} low barrier must be below its high barrier.`);
        }
        leg.barrier = low;
        leg.barrier2 = high;
    }
    return leg;
}
 
function describeLeg(leg: AiLeg): string {
    const label = contractLabel(leg.contract_type);
    if (leg.prediction !== undefined) return `${label} ${leg.prediction}`;
    if (leg.barrier !== undefined && leg.barrier2 !== undefined) return `${label} ${leg.barrier} / ${leg.barrier2}`;
    if (leg.barrier !== undefined) return `${label} ${leg.barrier}`;
    return label;
}
 
registerAiHandler('dual_purchase', async (engine, params) => {
    const legA = resolveLeg(params.contract_a, params.digit_a, params.barrier_a, params.barrier2_a, 'First leg');
    const legB = resolveLeg(params.contract_b, params.digit_b, params.barrier_b, params.barrier2_b, 'Second leg');
    const identical =
        legA.contract_type === legB.contract_type &&
        legA.prediction === legB.prediction &&
        legA.barrier === legB.barrier &&
        legA.barrier2 === legB.barrier2;
    if (identical) {
        throw new RangeError('The two contracts must differ; adjust a contract type, digit, or barrier.');
    }
    const split = finiteNumber(params.split === undefined ? 50 : params.split);
    if (!Number.isFinite(split) || split < 10 || split > 90) {
        throw new RangeError('First-leg stake share must be between 10% and 90%.');
    }
    if (typeof engine?.purchaseMultiple !== 'function') {
        throw new Error('This bot engine does not support buying two contracts in one cycle.');
    }
    const bought = await engine.purchaseMultiple([legA, legB], split);
    if (Array.isArray(bought) && bought.length) {
        reportAnalysis(
            engine,
            `dual_purchase:${legA.contract_type}${legA.prediction ?? ''}${legA.barrier ?? ''}:${legB.contract_type}${legB.prediction ?? ''}${legB.barrier ?? ''}:${split}:${params.blockId ?? ''}`,
            `AI dual purchase | ${describeLeg(legA)} (${split}% of stake) + ${describeLeg(legB)} (${100 -
                split}%) placed together.`
        );
    }
    return true;
});
 
registerAiHandler('bulk_purchase', async (engine, params) => {
    // A wired COUNT_VAR wins so the cycle size can be edited as a start variable.
    const fromVariable = finiteNumber(params.count_var);
    const count =
        Number.isInteger(fromVariable) && fromVariable >= 1 && fromVariable <= BULK_LIMIT
            ? fromVariable
            : finiteNumber(params.count === undefined ? 1 : params.count);
    if (!Number.isInteger(count) || count < 1 || count > BULK_LIMIT) {
        throw new RangeError(`Bulk size must be a whole number from 1 to ${BULK_LIMIT}.`);
    }
    // The Trade parameters prediction is the single source of the digit: a blank
    // bulk DIGIT inherits it, so the AI only has to input the digit once.
    const inheritedPrediction = finiteNumber(engine?.tradeOptions?.prediction);
    const leg = resolveLeg(params.contract, params.digit, params.barrier, params.barrier2, 'Bulk', inheritedPrediction);
    if (typeof engine?.purchaseBulk !== 'function') {
        throw new Error('This bot engine does not support bulk purchases.');
    }
    const bought = await engine.purchaseBulk(leg.contract_type, count, leg.prediction, leg.barrier, leg.barrier2);
    if (Array.isArray(bought) && bought.length) {
        reportAnalysis(
            engine,
            `bulk_purchase:${leg.contract_type}:${leg.prediction ?? ''}:${leg.barrier ?? ''}:${leg.barrier2 ?? ''}:${count}:${params.blockId ?? ''}`,
            `AI bulk purchase | ${count} × ${describeLeg(leg)} placed together (${bought.length} filled).`
        );
    }
    return true;
});
 
export { computeDigitFrequency };