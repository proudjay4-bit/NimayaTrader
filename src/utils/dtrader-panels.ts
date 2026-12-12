export type TDtraderPanel = 'positions' | 'reports';

const EVENT_NAME = 'host:dtrader-panel';

let pending_panel: TDtraderPanel | null = null;

export const requestDtraderPanel = (panel: TDtraderPanel) => {
    pending_panel = panel;
    window.dispatchEvent(new CustomEvent<TDtraderPanel>(EVENT_NAME, { detail: panel }));
};

export const consumePendingDtraderPanel = () => {
    const panel = pending_panel;
    pending_panel = null;
    return panel;
};

export const subscribeDtraderPanel = (handler: (panel: TDtraderPanel) => void) => {
    const listener = (event: Event) => handler((event as CustomEvent<TDtraderPanel>).detail);
    window.addEventListener(EVENT_NAME, listener);
    return () => window.removeEventListener(EVENT_NAME, listener);
};
