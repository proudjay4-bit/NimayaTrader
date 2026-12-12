import { computeDigitFrequency, digitsFromQuotes } from '../blocks/digit-frequency';
import { getCapabilityDef } from '../blocks/capability-catalog';
import { DEFAULT_MARKET, marketFromSymbol, resolveMarketFromText } from '../nlu/lexicon';
import { getCurrentXml } from '../workspace/controller';
 
export type AnalysisIntent = 'bot' | 'digits' | 'help';
 
export interface AnalysisRequest {
    intent: AnalysisIntent;
    symbol?: string;
    ticks: number;
    prediction?: number;
}
 
export interface AnalysisContext {
    symbol?: string | null;
    pipSize?: number | null;
    send?: (payload: Record<string, unknown>) => Promise<any>;
}
 
export const DEFAULT_TICKS = 200;
const MIN_TICKS = 20;
const MAX_TICKS = 5000;
const TICK_TIMEOUT_MS = 15000;
 
const EXPLICIT_BOT = /\b(?:my|current|this|the)\s+bot\b|\bstrategy\b|\bworkspace\b/i;
const BOT_TERMS = /\bentry\s+(?:condition|logic|gate)\b|\bblocks?\b|\bstake\b|\bmartingale\b|\bduration\b/i;
const DIGIT_TERMS = /\b(?:digit|digits|even|odd|frequency|distribution|ticks?|tick\s+history)\b/i;
const OVER_UNDER_TERMS = /\b(?:over|under|above|below)\s+\d\b/i;
const ANALYSIS_VERB = /^\s*(?:analyse|analyze|analysis|check|inspect|review)\b/i;
 
function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}
 
function exactSymbol(text: string): string | undefined {
    const match = text.match(/\b(1HZ\d{1,3}V|R_\d{1,3})\b/i);
    return match ? match[1].toUpperCase() : undefined;
}
 
export function parseAnalysisRequest(text: string): AnalysisRequest {
    const ticks_match =
        text.match(/\b(\d{1,6})\s*(?:ticks?|samples?|digits?|points?)\b/i) || text.match(/\blast\s+(\d{1,6})\b/i);
    const prediction_match = text.match(
        /\b(?:digit|over|under|above|below|equal|equals|match(?:es)?)\s+(\d)\b/i
    );
    const market = resolveMarketFromText(text) ?? marketFromSymbol(exactSymbol(text) ?? '');
    const request: AnalysisRequest = {
        intent: 'help',
        ticks: clamp(ticks_match ? Number(ticks_match[1]) : DEFAULT_TICKS, MIN_TICKS, MAX_TICKS),
    };
    if (market) request.symbol = market.symbol;
    if (prediction_match) request.prediction = Number(prediction_match[1]);
    if (EXPLICIT_BOT.test(text)) request.intent = 'bot';
    else if (DIGIT_TERMS.test(text) || OVER_UNDER_TERMS.test(text)) request.intent = 'digits';
    else if (BOT_TERMS.test(text)) request.intent = 'bot';
    else if (ANALYSIS_VERB.test(text)) request.intent = 'digits';
    return request;
}
 
export const ANALYSIS_HELP = [
    'I analyse using this app\'s own engine and live Deriv data — no external AI.',
    '',
    'Bot in the workspace:',
    '• "Analyse my bot"',
    '• "Explain the current workspace"',
    '',
    'Live market digits:',
    '• "Analyse digit frequency on Volatility 100 over the last 500 ticks"',
    '• "Even vs odd on R_50 for 200 ticks"',
    '• "Over 6 on Volatility 75, 300 ticks"',
].join('\n');
 
function parseXml(xml: string): XMLDocument | null {
    try {
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        return doc.querySelector('parsererror') ? null : doc;
    } catch {
        return null;
    }
}
 
function fieldText(doc: XMLDocument, name: string): string {
    const fields = Array.from(doc.querySelectorAll(`field[name="${name}"]`));
    const found = fields.find(field => (field.textContent ?? '').trim());
    return found?.textContent?.trim() ?? '';
}
 
function numberUnder(doc: XMLDocument, name: string): string {
    const direct = fieldText(doc, name);
    if (direct) return direct;
    const value = Array.from(doc.querySelectorAll(`value[name="${name}"]`))[0];
    return value?.querySelector('field[name="NUM"]')?.textContent?.trim() ?? '';
}
 
export function symbolFromXml(xml: string): string {
    if (!xml.trim()) return '';
    const doc = parseXml(xml);
    if (!doc) return '';
    return fieldText(doc, 'SYMBOL_LIST') || fieldText(doc, 'SYMBOL');
}
 
const DURATION_UNITS: Record<string, string> = { t: 'ticks', s: 'seconds', m: 'minutes', h: 'hours', d: 'days' };
 
export function describeWorkspaceXml(xml: string): string {
    if (!xml.trim()) {
        return 'No bot is loaded in the workspace yet. Build or import a bot, then ask me to analyse it.';
    }
    const doc = parseXml(xml);
    if (!doc) return 'The workspace XML could not be read, so there is nothing reliable to analyse.';
    const blocks = Array.from(doc.querySelectorAll('block'));
    if (!blocks.length) {
        return 'The workspace is empty. Build or import a bot, then ask me to analyse it.';
    }
 
    const types = blocks.map(block => block.getAttribute('type') ?? '').filter(Boolean);
    const ai_types = [...new Set(types.filter(type => type.startsWith('ai_')))];
    const symbol = fieldText(doc, 'SYMBOL_LIST') || fieldText(doc, 'SYMBOL');
    const trade_type = fieldText(doc, 'TRADETYPE_LIST');
    const contract_type = fieldText(doc, 'TYPE_LIST');
    const prediction = numberUnder(doc, 'PREDICTION');
    const duration_value = numberUnder(doc, 'DURATION');
    const duration_unit = fieldText(doc, 'DURATIONTYPE_LIST');
    const stake = numberUnder(doc, 'AMOUNT');
    const if_blocks = types.filter(type => type === 'controls_if').length;
    const notify_blocks = types.filter(type => type === 'notify').length;
    const logs_last_digit = Array.from(doc.querySelectorAll('block[type="notify"]')).some(notify =>
        Array.from(notify.getElementsByTagNameNS('*', 'block')).some(inner => inner.getAttribute('type') === 'last_digit')
    );
 
    const lines = [
        `Workspace analysis — ${blocks.length} blocks (${ai_types.length} AI block${ai_types.length === 1 ? '' : 's'})`,
        '',
    ];
    lines.push(`Market: ${symbol || 'not set'}`);
    const contract = [trade_type, contract_type].filter(Boolean).join(' / ');
    lines.push(`Contract: ${contract || 'not set'}${prediction ? `, prediction ${prediction}` : ''}`);
    lines.push(
        `Duration: ${duration_value ? `${duration_value} ${DURATION_UNITS[duration_unit] ?? duration_unit}` : 'not set'}`
    );
    lines.push(`Stake: ${stake || 'not set'}`);
    if (ai_types.length) {
        lines.push('', 'AI blocks:');
        for (const type of ai_types) {
            const def = getCapabilityDef(type.slice(3));
            lines.push(`• ${def?.displayName ?? type} (${type})`);
        }
    } else {
        lines.push('', 'AI blocks: none.');
    }
    lines.push('', `Entry gate: ${if_blocks ? `${if_blocks} if-block${if_blocks === 1 ? '' : 's'}` : 'no if-block'}.`);
    lines.push(
        notify_blocks
            ? `Journal: ${notify_blocks} notify message${notify_blocks === 1 ? '' : 's'} per cycle${
                  logs_last_digit ? ', including the live last digit' : ' (no last-digit logging)'
              }.`
            : 'Journal: no notify block, so the Journal shows only contract results, not market digits.'
    );
    return lines.join('\n');
}
 
export interface DigitSummaryOptions {
    display: string;
    symbol: string;
    ticks: number;
    prediction?: number;
}
 
export function summarizeDigits(digits: number[], options: DigitSummaryOptions): string {
    const freq = computeDigitFrequency(digits);
    if (!freq.total) return `No valid digits were found in the last ${options.ticks} ticks for ${options.symbol}.`;
 
    const counts = freq.counts;
    const total = freq.total;
    const percent = (value: number) => `${((value / total) * 100).toFixed(1)}%`;
    const even = counts.reduce((sum, count, digit) => (digit % 2 === 0 ? sum + count : sum), 0);
    const least_count = counts[freq.least_frequent];
 
    const lines = [`Live digit analysis — ${options.display} (${options.symbol})`, `Ticks analysed: ${total}`, '', 'Distribution:'];
    for (let row = 0; row < 10; row += 5) {
        lines.push(
            Array.from({ length: 5 }, (_, offset) => row + offset)
                .map(digit => `${digit}: ${freq.percentages[digit].toFixed(1)}%`)
                .join(' | ')
        );
    }
    lines.push('', `Even: ${percent(even)} | Odd: ${percent(total - even)}`);
    if (options.prediction !== undefined && options.prediction >= 0 && options.prediction <= 9) {
        const prediction = options.prediction;
        const over = counts.reduce((sum, count, digit) => (digit > prediction ? sum + count : sum), 0);
        const under = counts.reduce((sum, count, digit) => (digit < prediction ? sum + count : sum), 0);
        lines.push(
            `Digit ${prediction}: ${percent(counts[prediction])} | Over ${prediction}: ${percent(over)} | Under ${prediction}: ${percent(under)}`
        );
    }
    lines.push(
        '',
        `Most frequent: ${freq.most_frequent} (${percent(counts[freq.most_frequent])}) | Least frequent: ${freq.least_frequent} (${percent(
            least_count
        )})`
    );
    if (total < 100) {
        lines.push('', 'Small sample: synthetic index ticks are random, so treat these shares as noisy.');
    }
    return lines.join('\n');
}
 
async function fetchTicks(
    send: (payload: Record<string, unknown>) => Promise<any>,
    symbol: string,
    count: number
): Promise<number[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Tick history for ${symbol} timed out.`)), TICK_TIMEOUT_MS);
    });
    try {
        const response = await Promise.race([
            send({ ticks_history: symbol, end: 'latest', start: 1, count, style: 'ticks' }),
            timeout,
        ]);
        if (response?.error) throw new Error(response.error.message ?? `Tick history for ${symbol} failed.`);
        const prices = response?.history?.prices;
        return Array.isArray(prices) ? prices.map(Number).filter(Number.isFinite) : [];
    } finally {
        if (timer) clearTimeout(timer);
    }
}
 
export async function runAnalysis(text: string, context: AnalysisContext = {}): Promise<string> {
    const request = parseAnalysisRequest(text);
    if (request.intent === 'bot') return describeWorkspaceXml(getCurrentXml());
    if (request.intent === 'help') return ANALYSIS_HELP;
    if (!context.send) {
        throw new Error('Live market data is not available yet — the Deriv connection is still opening. Try again once the bot builder shows a connected socket.');
    }
    const symbol = [request.symbol, context.symbol, symbolFromXml(getCurrentXml()), DEFAULT_MARKET.symbol].find(
        candidate => typeof candidate === 'string' && candidate.trim()
    ) as string;
    const display = marketFromSymbol(symbol)?.display ?? symbol;
    const prices = await fetchTicks(context.send, symbol, request.ticks);
    if (!prices.length) {
        throw new Error(`Deriv returned no tick history for ${symbol}. Check the market name and your connection.`);
    }
    const pipSize = Number.isInteger(context.pipSize) && (context.pipSize as number) >= 0 ? (context.pipSize as number) : 2;
    const digits = digitsFromQuotes(prices, pipSize);
    return summarizeDigits(digits, { display, symbol, ticks: prices.length, prediction: request.prediction });
}
 