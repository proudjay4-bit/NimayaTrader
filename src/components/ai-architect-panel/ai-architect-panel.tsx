import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { observer } from 'mobx-react-lite';
import { useFloatingPanelDrag } from '@/components/floating-panel/use-floating-panel-drag';
import { useStore } from '@/hooks/useStore';
import {
    createConversation,
    getConversation,
    getConversationPersistenceWarning,
    getConversations,
} from '@/services/ai-architect/conversations/manager';
import { activateConversation, processUserMessage, setConversationTitle } from '@/services/ai-architect/orchestrator';
import type { ChatMessage } from '@/services/ai-architect/types';
import { LabelPairedXmarkSmRegularIcon } from '@deriv/quill-icons';
import { localize } from '@deriv-com/translations';
import './ai-architect-panel.scss';

const EXAMPLES = [
    'Build a bot on R_100 that buys Over 2 with stake 0.35',
    'Under 7 on volatility 75, stake 1, take profit 10 stop loss 5',
    'Add a martingale with factor 2',
    'Explain this bot',
];

function formatTime(ts: number): string {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const MessageBubble = ({ message }: { message: ChatMessage }) => (
    <div className={clsx('ai-architect-message', `ai-architect-message--${message.role}`)}>
        <div className='ai-architect-message__text'>{message.text}</div>
        {message.activity && message.activity.length > 0 && (
            <ul className='ai-architect-message__activity'>
                {message.activity.map(entry => (
                    <li key={entry.id} className={`ai-architect-message__activity--${entry.kind}`}>
                        {entry.message}
                    </li>
                ))}
            </ul>
        )}
        <div className='ai-architect-message__time'>{formatTime(message.ts)}</div>
    </div>
);

const AiArchitectPanel = observer(() => {
    const { dashboard } = useStore() ?? {};
    const is_open = dashboard?.is_ai_panel_open === true;

    const [conversations, setConversations] = useState(() => getConversations());
    const [active_id, setActiveId] = useState<string | null>(null);
    const [input, setInput] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const end_ref = useRef<HTMLDivElement>(null);
    const drag = useFloatingPanelDrag('ai-architect-panel', is_open);

    const refresh = () => setConversations(getConversations());

    useEffect(() => {
        if (!is_open) return;
        refresh();
    }, [is_open]);

    useEffect(() => {
        const handler = () => refresh();
        window.addEventListener('ai-architect:conversation-updated', handler);
        return () => window.removeEventListener('ai-architect:conversation-updated', handler);
    }, []);

    const active = useMemo(
        () => (active_id ? getConversation(active_id) : null),
        // Recompute whenever the stored list changes so the active chat reflects fresh messages.
        [active_id, conversations]
    );

    useEffect(() => {
        const anchor = end_ref.current;
        if (anchor && typeof anchor.scrollIntoView === 'function') {
            anchor.scrollIntoView({ behavior: 'smooth', block: 'end' });
        }
    }, [active?.messages.length, pending]);

    const send = async () => {
        const text = input.trim();
        if (!text || pending) return;
        setInput('');
        setError(null);
        setPending(true);
        try {
            let conversation = active;
            if (!conversation) {
                conversation = createConversation(text.slice(0, 40) || 'New Chat');
                setActiveId(conversation.id);
            } else if (conversation.messages.length === 0) {
                conversation = setConversationTitle(conversation, text);
            }
            await processUserMessage(conversation, text);
            refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setPending(false);
        }
    };

    const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            void send();
        }
    };

    const selectConversation = async (id: string) => {
        if (pending) return;
        setActiveId(id);
        setError(null);
        const conversation = getConversation(id);
        if (conversation) {
            try {
                await activateConversation(conversation);
            } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
            }
        }
    };

    const startNewChat = () => {
        setActiveId(null);
        setInput('');
        setError(null);
    };

    if (!is_open) return null;

    const warning = getConversationPersistenceWarning();

    return (
        <aside id='ai-architect-panel' className='ai-architect' role='dialog' aria-label={localize('AI Architect')}>
            <header
                className='ai-architect__header'
                onPointerDown={drag.onPointerDown}
                onPointerMove={drag.onPointerMove}
                onPointerUp={drag.onPointerUp}
                onPointerCancel={drag.onPointerCancel}
            >
                <div className='ai-architect__brand'>
                    <span className='ai-architect__logo' aria-hidden='true'>
                        AI
                    </span>
                    <div className='ai-architect__titles'>
                        <strong>{localize('AI Architect')}</strong>
                        <span className='ai-architect__status'>
                            <span className='ai-architect__dot' aria-hidden='true' />
                            {localize('Describe a bot in plain language')}
                        </span>
                    </div>
                </div>
                <div className='ai-architect__actions'>
                    <select
                        className='ai-architect__chats'
                        value={active_id ?? ''}
                        onChange={event => event.target.value && void selectConversation(event.target.value)}
                        disabled={pending}
                        aria-label={localize('Conversations')}
                    >
                        <option value=''>{localize('New chat')}</option>
                        {conversations.map(conversation => (
                            <option key={conversation.id} value={conversation.id}>
                                {conversation.title}
                            </option>
                        ))}
                    </select>
                    <button
                        type='button'
                        className='ai-architect__icon'
                        onClick={startNewChat}
                        aria-label={localize('New chat')}
                        disabled={pending}
                    >
                        +
                    </button>
                    <button
                        type='button'
                        className='ai-architect__icon'
                        onClick={() => dashboard?.setAIPanelOpen(false)}
                        aria-label={localize('Close AI Architect')}
                    >
                        <LabelPairedXmarkSmRegularIcon />
                    </button>
                </div>
            </header>

            {warning && <div className='ai-architect__banner'>{warning}</div>}

            <div className='ai-architect__messages' role='log' aria-live='polite'>
                {(!active || active.messages.length === 0) && (
                    <div className='ai-architect__hint'>
                        <strong>{localize('Build or change a bot by describing it.')}</strong>
                        <p>
                            {localize(
                                'Everything is generated by this app\u2019s own rule engine and loaded into the Bot Builder workspace.'
                            )}
                        </p>
                        <ul>
                            {EXAMPLES.map(example => (
                                <li key={example}>
                                    <button type='button' onClick={() => setInput(example)}>
                                        {example}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
                {active?.messages.map(message => <MessageBubble key={message.id} message={message} />)}
                {pending && (
                    <div className='ai-architect-message ai-architect-message--agent ai-architect-message--pending'>
                        {localize('Working on your bot...')}
                    </div>
                )}
                <div ref={end_ref} />
            </div>

            {error && <div className='ai-architect__banner ai-architect__banner--error'>{error}</div>}

            <div className='ai-architect__composer'>
                <textarea
                    className='ai-architect__input'
                    value={input}
                    onChange={event => setInput(event.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder={localize('e.g. Build a bot that buys Under 7 on R_100')}
                    rows={2}
                    disabled={pending}
                    aria-label={localize('Bot description')}
                />
                <button
                    type='button'
                    className='ai-architect__send'
                    onClick={() => void send()}
                    disabled={pending || !input.trim()}
                >
                    {pending ? localize('Working...') : localize('Build')}
                </button>
            </div>
        </aside>
    );
});

export default AiArchitectPanel;
