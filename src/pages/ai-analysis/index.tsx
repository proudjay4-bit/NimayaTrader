import { useEffect } from 'react';
import AiAnalysisChat from '@/components/ai-analysis-chat/ai-analysis-chat';
import { api_base } from '@/external/bot-skeleton';
import './ai-analysis.scss';

const AiAnalysis = () => {
    // Direct loads of this route bypass the dashboard shell, so the socket would
    // never be opened. Open it once here unless it is already connected.
    useEffect(() => {
        if (!api_base.api) void api_base.init().catch(() => undefined);
    }, []);

    return (
        <main className='ai-analysis'>
            <div className='ai-analysis__inner'>
                <AiAnalysisChat variant='page' />
            </div>
        </main>
    );
};

export default AiAnalysis;
