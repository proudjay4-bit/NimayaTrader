import { useEffect, useRef } from 'react';
import clsx from 'clsx';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { type AnalyserApi, digitAnalyser } from '@/services/digit-analyser/controller';
import { resetAnalyser } from '@/services/digit-analyser/reset-controller';
import { LabelPairedArrowUpRightSmRegularIcon } from '@deriv/quill-icons/LabelPaired';
import { localize } from '@deriv-com/translations';
import { AnalyserWorkspace } from './analyser/analyser-workspace';
import './ai-floating-assistant.scss';
 
const AiFloatingAssistant = observer(() => {
    const { dashboard } = useStore() ?? {};
    const is_open = dashboard?.is_ai_floating_open === true;
    const floating_el = useRef<HTMLDivElement>(null);

    // The trader tab docks its purchase sheet at the bottom of the viewport on
    // mobile; keep the launcher above the sheet so it never sits on the Buy
    // button, and let it settle back when the trader tab unmounts.
    useEffect(() => {
        const floating = floating_el.current;
        if (!floating) return;
        const update = () => {
            const mobile = window.matchMedia('(max-width: 768px)').matches;
            const sheet = mobile ? document.querySelector<HTMLElement>('.trade-params__container') : null;
            const rect = sheet?.getBoundingClientRect();
            const is_bottom_sheet =
                !!rect && getComputedStyle(sheet!).position === 'fixed' && rect.top > window.innerHeight * 0.5;
            if (is_bottom_sheet) {
                floating.style.setProperty('--ai-floating-bottom', `${Math.round(window.innerHeight - rect.top + 8)}px`);
            } else {
                floating.style.removeProperty('--ai-floating-bottom');
            }
        };
        update();
        const timer = window.setInterval(update, 500);
        window.addEventListener('resize', update);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener('resize', update);
        };
    }, []);
 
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

    // If the previous session reloaded because Deriv stopped delivering tick
    // history, reopen the panel and resume the same analysis once the trading
    // connection is back. Runs on every load; a no-op without a resume record.
    useEffect(() => {
        let timer = 0;
        const attempt = () => {
            if (resetAnalyser.resumeIfRequested() === 'started') {
                dashboard?.setAIFloatingOpen(true);
                window.clearInterval(timer);
            }
        };
        attempt();
        timer = window.setInterval(attempt, 2000);
        return () => window.clearInterval(timer);
    }, [dashboard]);
 
    return (
        <>
            <div
                ref={floating_el}
                className={clsx('ai-floating', { 'ai-floating--beside-architect': dashboard?.is_ai_panel_open })}
            >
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
                        <span className='ai-floating__label'>{localize('NIMAYA AI')}</span>
                        <LabelPairedArrowUpRightSmRegularIcon height='12px' width='12px' />
                    </button>
                )}
            </div>

            {/* Rendered beside the launcher container, not inside it: fixed
                elements inherit their parent stacking context, and the panel
                must be able to rise above the AI Architect panel when dragged. */}
            {is_open && (
                <aside
                    id='ai-floating-panel'
                    className={clsx('ai-floating__panel', {
                        'ai-floating__panel--beside-architect': dashboard?.is_ai_panel_open,
                    })}
                    role='dialog'
                    aria-label={localize('NIMAYA AI analysis')}
                    data-testid='ai-floating-panel'
                >
                    <AnalyserWorkspace
                        onClose={() => dashboard?.setAIFloatingOpen(false)}
                        onMinimize={() => dashboard?.setAIFloatingOpen(false)}
                    />
                </aside>
            )}
        </>
    );
});
 
export default AiFloatingAssistant;
 