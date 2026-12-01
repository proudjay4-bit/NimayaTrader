import { api_base } from '@/external/bot-skeleton';
import { runAnalysis } from '@/services/ai-architect/analysis/analyst';
 
export interface AnalysisChatMessage {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    ts: number;
    error?: boolean;
}
 
const STORAGE_KEY = 'ai_analysis_chat_v1';
const LEGACY_STORAGE_KEY = 'ai_floating_analysis_v1';
const MAX_MESSAGES = 60;
 
let message_counter = 0;
const nextId = () => `${Date.now()}-${++message_counter}`;
 
function isMessage(value: unknown): value is AnalysisChatMessage {
    const message = value as AnalysisChatMessage;
    return (
        !!message &&
        typeof message.id === 'string' &&
        (message.role === 'user' || message.role === 'assistant') &&
        typeof message.text === 'string' &&
        typeof message.ts === 'number'
    );
}
 
function loadMessages(): AnalysisChatMessage[] {
    try {
        const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY) ?? '[]';
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(isMessage).slice(-MAX_MESSAGES) : [];
    } catch {
        return [];
    }
}
 
let messages: AnalysisChatMessage[] = loadMessages();
let pending = false;
const listeners = new Set<() => void>();
 
function emit() {
    listeners.forEach(listener => listener());
}
 
function persist() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
    } catch {
        // Storage may be unavailable; the conversation still works for this session.
    }
}
 
export function subscribeAnalysisChat(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
 
export function getAnalysisMessages(): AnalysisChatMessage[] {
    return messages;
}
 
export function isAnalysisPending(): boolean {
    return pending;
}
 
function appendMessage(role: 'user' | 'assistant', text: string, error?: boolean) {
    messages = [...messages, { id: nextId(), role, text, ts: Date.now(), error }].slice(-MAX_MESSAGES);
    persist();
    emit();
}
 
export function clearAnalysisChat() {
    if (pending) return;
    messages = [];
    persist();
    emit();
}
 
export interface AnalysisChatContext {
    symbol?: string | null;
}
 
export async function sendAnalysisMessage(text: string, context: AnalysisChatContext = {}): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || pending) return;
    pending = true;
    appendMessage('user', trimmed);
 
    const symbol = context.symbol ?? null;
    const pip_size = symbol ? (api_base as any).pip_sizes?.[symbol] : undefined;
    const api = api_base.api;
    try {
        const answer = await runAnalysis(trimmed, {
            symbol,
            pipSize: typeof pip_size === 'number' ? pip_size : undefined,
            send: api ? payload => Promise.resolve(api.send(payload)) : undefined,
        });
        appendMessage('assistant', answer);
    } catch (error: any) {
        appendMessage('assistant', error?.message ?? String(error), true);
    } finally {
        pending = false;
        emit();
    }
}
 