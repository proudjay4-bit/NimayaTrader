/**
 * The bot's own take-profit and stop-loss blocks decide from the engine's
 * session total. This channel reports the hit to the analyser that is
 * monitoring the session, so the monitor stops with the real reason.
 */
 
export type RiskStopKind = 'take_profit' | 'stop_loss';
 
export type RiskStopNotice = {
    kind: RiskStopKind;
    /** The bot's own session profit at the moment of the stop. */
    profit: number;
    /** The configured limit the profit crossed. */
    threshold: number;
};
 
type Listener = (notice: RiskStopNotice) => void;
 
const listeners = new Set<Listener>();
 
export function onRiskStop(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
 
export function notifyRiskStop(notice: RiskStopNotice): void {
    for (const listener of [...listeners]) {
        try {
            listener(notice);
        } catch {
            // A monitor failure must never prevent the bot from stopping.
        }
    }
}
 