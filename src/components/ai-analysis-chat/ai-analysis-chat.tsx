import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import clsx from 'clsx';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { ANALYSIS_HELP, symbolFromXml } from '@/services/ai-architect/analysis/analyst';
import { getCurrentXml } from '@/services/ai-architect/workspace/controller';
import {
    clearAnalysisChat,
    getAnalysisMessages,
    isAnalysisPending,
    sendAnalysisMessage,
    subscribeAnalysisChat,
} from './analysis-chat-store';
import { LabelPairedXmarkSmRegularIcon } from '@deriv/quill-icons';
import { localize } from '@deriv-com/translations';
import './ai-analysis-chat.scss';
 
interface AiAnalysisChatProps {
    variant: 'page' | 'panel';
    onClose?: () => void;
}
 
function formatTime(ts: number): string {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
 
const AiAnalysisChat = ({ variant, onClose }: AiAnalysisChatProps) => {
    const { dashboard } = useStore() ?? {};
    const { connectionStatus } = useApiBase();
    const messages = useSyncExternalStore(subscribeAnalysisChat, getAnalysisMessages);
    const is_processing = useSyncExternalStore(subscribeAnalysisChat, isAnalysisPending);
    const [input, setInput] = useState('');
    const messages_end_ref = useRef<HTMLDivElement>(null);
 
    const symbol = dashboard?.bot_builder_symbol || symbolFromXml(getCurrentXml());
    const is_connected = connectionStatus === CONNECTION_STATUS.OPENED;
 
    useEffect(() => {
        const anchor = messages_end_ref.current;
        if (anchor && typeof anchor.scrollIntoView === 'function') {
            anchor.scrollIntoView({ behavior: 'smooth', block: 'end' });
        }
    }, [messages, is_processing]);
 
    const send = () => {
        const text = input.trim();
        if (!text || is_processing) return;
        setInput('');
        void sendAnalysisMessage(text, { symbol });
    };
 
    const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            send();
        }
    };
 
    return (
        <section className={clsx('ai-analysis-chat', `ai-analysis-chat--${variant}`)} aria-label={localize('AI Analysis')}>
            <header className='ai-analysis-chat__header'>
                <div className='ai-analysis-chat__heading'>
                    <span className='ai-analysis-chat__title'>{localize('AI Analysis')}</span>
                    <span className='ai-analysis-chat__status'>
                        <span
                            className={clsx('ai-analysis-chat__dot', {
                                'ai-analysis-chat__dot--online': is_connected,
                            })}
                            aria-hidden='true'
                        />
                        {is_connected
                            ? `${localize('Live market data connected')}${symbol ? ` · ${symbol}` : ''}`
                            : localize('Waiting for the Deriv connection')}
                    </span>
                </div>
                <div className='ai-analysis-chat__actions'>
                    <button
                        type='button'
                        className='ai-analysis-chat__action'
                        onClick={clearAnalysisChat}
                        disabled={is_processing || messages.length === 0}
                    >
                        {localize('Clear')}
                    </button>
                    {onClose && (
                        <button
                            type='button'
                            className='ai-analysis-chat__action ai-analysis-chat__action--icon'
                            onClick={onClose}
                            aria-label={localize('Close AI analysis')}
                        >
                            <LabelPairedXmarkSmRegularIcon />
                        </button>
                    )}
                </div>
            </header>
 
            <div className='ai-analysis-chat__messages' role='log' aria-live='polite'>
                {messages.length === 0 && (
                    <div className='ai-analysis-chat__hint'>
                        <strong>
                            {variant === 'page'
                                ? localize('Your workspace bot and live market')
                                : localize('Floating analysis AI')}
                        </strong>
                        <p>
                            {localize(
                                'Ask about the bot in the workspace or about live market digits. Everything is computed by this app\u2019s own engine.'
                            )}
                        </p>
                        <pre className='ai-analysis-chat__hint-examples'>{ANALYSIS_HELP}</pre>
                    </div>
                )}
                {messages.map(message => (
                    <div
                        key={message.id}
                        className={clsx('ai-analysis-chat__message', `ai-analysis-chat__message--${message.role}`, {
                            'ai-analysis-chat__message--error': message.error,
                        })}
                    >
                        <div className='ai-analysis-chat__message-text'>{message.text}</div>
                        <div className='ai-analysis-chat__message-time'>{formatTime(message.ts)}</div>
                    </div>
                ))}
                {is_processing && (
                    <div className='ai-analysis-chat__message ai-analysis-chat__message--assistant ai-analysis-chat__message--pending'>
                        {localize('Analysing...')}
                    </div>
                )}
                <div ref={messages_end_ref} />
            </div>
 
            <div className='ai-analysis-chat__composer'>
                <textarea
                    className='ai-analysis-chat__input'
                    value={input}
                    onChange={event => setInput(event.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={localize('Ask for analysis...')}
                    rows={2}
                    disabled={is_processing}
                    aria-label={localize('Analysis request')}
                />
                <button
                    type='button'
                    className='ai-analysis-chat__send'
                    onClick={send}
                    disabled={is_processing || !input.trim()}
                >
                    {is_processing ? localize('Analysing...') : localize('Send')}
                </button>
            </div>
        </section>
    );
};
 
export default AiAnalysisChat;
 