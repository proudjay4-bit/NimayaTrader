import { isDemoAccount as isDemoLoginId } from '@/utils/account-helpers';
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
 
 