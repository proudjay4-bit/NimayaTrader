import { useEffect } from 'react';
import clsx from 'clsx';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { digitAnalyser, type AnalyserApi } from '@/services/digit-analyser/controller';
import { AnalyserWorkspace } from './analyser/analyser-workspace';
import { LabelPairedArrowUpRightSmRegularIcon } from '@deriv/quill-icons/LabelPaired';
import { localize } from '@deriv-com/translations';
import './ai-floating-assistant.scss';
 
const AiFloatingAssistant = observer(() => {
    const { dashboard } = useStore() ?? {};
    const is_open = dashboard?.is_ai_floating_open === true;
 
    // The analyser lives outside the panel: it keeps collecting and analysing
    // ticks while the panel is closed or the user navigates to another tab.
    useEffect(() => {
        const attach = () => {
            const api = (api_base as unknown as { api?: AnalyserApi }).api;
            if (api) digitAnalyser.attach(api);
        };
        attach();
        const timer = window.setInterval(attach, 2000);
        return () => window.clearInterval(timer);
    }, []);
 
    return (
        <div className={clsx('ai-floating', { 'ai-floating--beside-architect': dashboard?.is_ai_panel_open })}>
            {!is_open && (
                <button
                    type='button'
                    className='ai-floating__launcher'
                    onClick={() => dashboard?.setAIFloatingOpen(true)}
                    aria-expanded={false}
                    aria-controls='ai-floating-panel'
                    data-testid='ai-floating-launcher'
                >
                    <span className='ai-floating__pulse' aria-hidden='true' />
                    <span className='ai-floating__label'>{localize('ROOT DIGIT AI')}</span>
                    <LabelPairedArrowUpRightSmRegularIcon />
                </button>
            )}
 
            {is_open && (
                <aside
                    id='ai-floating-panel'
                    className='ai-floating__panel'
                    role='dialog'
                    aria-label={localize('ROOT DIGIT AI analysis')}
                    data-testid='ai-floating-panel'
                >
                    <AnalyserWorkspace
                        onClose={() => dashboard?.setAIFloatingOpen(false)}
                        onMinimize={() => dashboard?.setAIFloatingOpen(false)}
                    />
                </aside>
            )}
        </div>
    );
});
 
export default AiFloatingAssistant;
 