import { isDemoAccount as isDemoLoginId } from '@/utils/account-helpers';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import type { RiskRef } from '../types';
import { validateWorkspace } from '../validation/validator';
 
export interface ExecutionResult {
    ok: boolean;
    message: string;
    isDemo: boolean;
}
 
function getRootStore(): any | null {
    return (window as any).__rootStore ?? null;
}
 
function getRunPanel(): any | null {
    return getRootStore()?.run_panel ?? null;
}
 
function getClient(): any | null {
    return getRootStore()?.core?.client ?? null;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Stopping a bot is asynchronous and `dbot.runBot()` silently returns while a
 * stop is in flight (`api_base.is_stopping`). A rescan that stops the old
 * engine and then starts the next one can race that teardown, so wait for it
 * to clear before asking the engine to start.
 */
async function waitForStopClear(timeout_ms = 8000): Promise<boolean> {
    const started = Date.now();
    while (api_base?.is_stopping) {
        if (Date.now() - started >= timeout_ms) return false;
        await wait(100);
    }
    return true;
}
 
export function isDemoAccount(): boolean {
    const client = getClient();
    if (client?.is_virtual === true) return true;
    // The account list can lag behind the active login; the login id itself
    // identifies demo accounts, so a demo run is never mistaken for live.
    return isDemoLoginId(String(client?.loginid ?? ''));
}
 
export function isLoggedIn(): boolean {
    const client = getClient();
    return client?.is_logged_in === true;
}
 
export function isBotRunning(): boolean {
    // The run panel clears its own flag on bot-ready and stop paths while the
    // engine can still be opening contracts, so dbot is the authoritative flag.
    const store = getRootStore();
    return store?.run_panel?.is_running === true || store?.dbot?.is_bot_running === true;
}
 
export async function startDemoExecution(opts?: { allowLive?: boolean; risk?: RiskRef }): Promise<ExecutionResult> {
    const runPanel = getRunPanel();
    if (!runPanel) {
        return { ok: false, message: 'Run panel not available.', isDemo: false };
    }
 
    if (!isLoggedIn()) {
        return { ok: false, message: 'You must be logged in to run a bot.', isDemo: false };
    }
 
    const demo = isDemoAccount();
    // Demo execution stays the default; real money needs an explicit opt-in
    // from the caller (the analyser's live switch), never a default flag.
    if (!demo && opts?.allowLive !== true) {
        return {
            ok: false,
            message:
                'Live trading needs explicit confirmation. Turn on the live trading switch to run this bot on your real account.',
            isDemo: false,
        };
    }
 
    if (!(await waitForStopClear())) {
        return { ok: false, message: 'The previous bot is still stopping. Try again in a moment.', isDemo: demo };
    }

    if (isBotRunning()) {
        return { ok: false, message: 'A bot is already running. Stop it first.', isDemo: demo };
    }
 
    const validation = validateWorkspace(opts?.risk);
    if (!validation.ok) {
        return { ok: false, message: validation.issues.map(issue => issue.message).join(' '), isDemo: demo };
    }
 
    try {
        // The run panel reports actual engine startup, not merely a button click.
        // Demo runs keep the virtual-account guard; live runs pass through the
        // explicit confirmation above and start on the real account.
        const started = await runPanel.onRunButtonClick(demo ? { demoOnly: true } : undefined);
        if (started !== true) {
            return { ok: false, message: 'Execution did not start: the run panel refused or could not start the bot.', isDemo: demo };
        }
        // onRunButtonClick reports a click, not engine startup. If a stop was
        // still settling, runBot() no-ops while the run panel shows running;
        // treat that as a real failure so the caller retries instead of
        // believing the freshly-built signal is trading.
        if (getRootStore()?.dbot?.is_bot_running !== true) {
            try {
                runPanel.stopBot();
            } catch {
                // Nothing started, so there is nothing else to reset.
            }
            return {
                ok: false,
                message: 'Execution did not start: the engine was still stopping. Retry in a moment.',
                isDemo: demo,
            };
        }
        const loginid = getClient()?.loginid;
        return {
            ok: true,
            message: demo
                ? 'Demo execution started.'
                : `Live execution started${loginid ? ` on ${loginid}` : ' on the real account'}.`,
            isDemo: demo,
        };
    } catch (e: any) {
        return { ok: false, message: `Failed to start execution: ${e?.message ?? String(e)}`, isDemo: demo };
    }
}
 
export function stopExecution(): ExecutionResult {
    const runPanel = getRunPanel();
    if (!runPanel) {
        return { ok: false, message: 'Run panel not available.', isDemo: isDemoAccount() };
    }
    try {
        runPanel.stopBot();
        return { ok: true, message: 'Stop requested. Any open contract will finish before shutdown.', isDemo: isDemoAccount() };
    } catch (e: any) {
        return { ok: false, message: `Failed to stop: ${e?.message ?? String(e)}`, isDemo: isDemoAccount() };
    }
}
 
 