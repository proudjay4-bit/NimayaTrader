import type { ChatMessage, Conversation, StrategyIR, ValidationReport } from '../types';
 
const STORAGE_KEY = 'ai_architect_conversations_v1';
let unsavedConversations: Conversation[] | null = null;
let persistenceWarning: string | null = null;
 
export function getConversationPersistenceWarning(): string | null {
    return persistenceWarning;
}
 
function generateId(): string {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}
 
function readConversations(): Conversation[] {
    if (unsavedConversations) return JSON.parse(JSON.stringify(unsavedConversations));
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}
 
function writeConversations(conversations: Conversation[]) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
        unsavedConversations = null;
        persistenceWarning = null;
    } catch {
        unsavedConversations = JSON.parse(JSON.stringify(conversations));
        persistenceWarning = 'Chat storage is unavailable or full. Changes are kept only in this session; export your XML before closing.';
    }
}
 
export function createConversation(title = 'New Chat'): Conversation {
    const now = Date.now();
    const conversation: Conversation = {
        id: generateId(),
        title,
        created: now,
        updated: now,
        messages: [],
        xml: null,
        strategy: null,
        customBlocks: [],
        validation: null,
    };
    const conversations = readConversations();
    conversations.unshift(conversation);
    writeConversations(conversations);
    return conversation;
}
 
export function getConversations(): Conversation[] {
    return readConversations().sort((a, b) => b.updated - a.updated);
}
 
export function getConversation(id: string): Conversation | null {
    return readConversations().find(c => c.id === id) ?? null;
}
 
export function updateConversation(id: string, patch: Partial<Conversation>): Conversation | null {
    const conversations = readConversations();
    const index = conversations.findIndex(c => c.id === id);
    if (index === -1) return null;
    const updated = { ...conversations[index], ...patch, updated: Date.now() };
    conversations[index] = updated;
    writeConversations(conversations);
    return updated;
}
 
export function addMessage(
    id: string,
    message: Omit<ChatMessage, 'id' | 'ts'>,
    opts?: { xml?: string | null; strategy?: StrategyIR | null; validation?: ValidationReport | null }
): Conversation | null {
    const conversation = getConversation(id);
    if (!conversation) return null;
    const newMessage: ChatMessage = {
        ...message,
        id: generateId(),
        ts: Date.now(),
    };
    const messages = [...conversation.messages, newMessage];
    return updateConversation(id, {
        messages,
        xml: opts?.xml !== undefined ? opts.xml : conversation.xml,
        strategy: opts?.strategy !== undefined ? opts.strategy : conversation.strategy,
        validation: opts?.validation !== undefined ? opts.validation : conversation.validation,
    });
}
 
export function renameConversation(id: string, title: string): Conversation | null {
    return updateConversation(id, { title });
}
 
export function deleteConversation(id: string): boolean {
    const conversations = readConversations().filter(c => c.id !== id);
    writeConversations(conversations);
    return true;
}
 