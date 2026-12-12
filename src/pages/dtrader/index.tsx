// @ts-nocheck — host for the vendored Deriv dtrader-template (see vendor/dtrader).
// Replicates packages/core/src/App/app.jsx bootstrap with a MemoryRouter so the
// full DTrader (routes, header, trade UI, reports) mounts inside this tab.
import React, { useEffect, useState } from 'react';
import ChunkLoader from '@/components/loader/chunk-loader';
import { generateOAuthURL } from '@/components/shared';
import { initFormErrorMessages, setUrlLanguage, setWebsocket } from '@deriv/shared';
import { APIProvider } from '@deriv/api';
import { StoreProvider, useStore } from '@deriv/stores';
import { Loading } from '@deriv/components';
import { BreakpointProvider } from '@deriv-com/quill-ui';
import { getInitialLanguage, initializeI18n, TranslationProvider } from '@deriv-com/translations';
import { MemoryRouter, useHistory } from 'react-router-dom';
import { isDemoAccount } from '@/utils/account-helpers';
import { consumePendingDtraderPanel, subscribeDtraderPanel, TDtraderPanel } from '@/utils/dtrader-panels';

import { FORM_ERROR_MESSAGES } from '../../../vendor/dtrader/packages/core/src/Constants/form-error-messages';
import WS from '../../../vendor/dtrader/packages/core/src/Services/ws-methods';

import './dtrader-embed.scss';

const getHostDarkMode = () => {
    const stored = window.localStorage.getItem('theme');
    if (stored === 'dark') return true;
    if (stored === 'light') return false;
    return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false;
};

// The vendored trader keeps its OAuth access token in sessionStorage (`auth_info`)
// while the host app keeps it in localStorage. Mirror the host session so the
// trader logs in as the same user without its own OAuth round-trip. The host
// writes `expires_at` in seconds while the trader compares it against
// `Date.now()` in milliseconds, so normalize it here — otherwise the trader
// treats the token as expired, wipes it, and asks the user to log in again.
const bridgeHostAuth = () => {
    try {
        const raw_auth_info = window.localStorage.getItem('auth_info');
        if (raw_auth_info) {
            const auth_info = JSON.parse(raw_auth_info);
            if (typeof auth_info.expires_at === 'number' && auth_info.expires_at < 1e12) {
                auth_info.expires_at *= 1000;
            }
            if (typeof auth_info.expires_at === 'number' && Date.now() >= auth_info.expires_at) {
                window.sessionStorage.removeItem('auth_info');
            } else {
                window.sessionStorage.setItem('auth_info', JSON.stringify(auth_info));
            }
        } else {
            window.sessionStorage.removeItem('auth_info');
        }

        const active_loginid = window.localStorage.getItem('active_loginid');
        if (active_loginid && active_loginid !== 'null') {
            window.sessionStorage.setItem('active_loginid', active_loginid);
        } else {
            window.sessionStorage.removeItem('active_loginid');
        }
    } catch {
        // storage unavailable — trader will run logged out
    }
};

// The vendored ui-store persists `is_dark_mode_on` under `ui_store` and applies
// the body theme class from its own constructor. That would repaint this dark
// host light the moment the trader mounts, so seed the persisted value first.
const seedVendorTheme = () => {
    try {
        const raw = window.localStorage.getItem('ui_store');
        const ui_store = raw ? JSON.parse(raw) : {};
        const is_dark = getHostDarkMode();
        if (ui_store.is_dark_mode_on !== is_dark) {
            ui_store.is_dark_mode_on = is_dark;
            window.localStorage.setItem('ui_store', JSON.stringify(ui_store));
        }
    } catch {
        // ignore — post-mount sync still applies the host theme
    }
};

// Module-level sync handles: the vendored store outlives tab mounts, so these
// are installed once instead of from a React effect (which would stack observers).
let theme_observer: MutationObserver | null = null;
let account_sync_timer: number | null = null;

const syncThemeWithHost = (root_store: any) => {
    const is_dark = getHostDarkMode();
    if (root_store.ui.is_dark_mode_on !== is_dark) {
        root_store.ui.setDarkMode(is_dark);
    }
    if (theme_observer) return;
    // Keep both directions in sync: the host theme switcher updates the body
    // class the trader has to follow, and the trader's own Theme menu has to
    // persist the host's `theme` key so the choice survives a reload.
    theme_observer = new MutationObserver(() => {
        const dark = document.body.classList.contains('theme--dark');
        if (window.localStorage.getItem('theme') !== (dark ? 'dark' : 'light')) {
            window.localStorage.setItem('theme', dark ? 'dark' : 'light');
        }
        root_store.ui.setDarkMode(dark);
    });
    theme_observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
};

// Host auth lives in localStorage while the trader keeps its own session in
// sessionStorage and an already-authorized WebSocket. Mirror host logout and
// account switches continuously instead of only at store creation — otherwise
// the trader keeps its socket authorized (and can still buy) after the host
// logs out or the token expires while the page stays open.
const syncSessionWithHost = (root_store: any) => {
    if (account_sync_timer) return;
    account_sync_timer = window.setInterval(() => {
        const host_auth_info = window.localStorage.getItem('auth_info');
        const host_loginid = window.localStorage.getItem('active_loginid');
        const host_logged_in = !!host_auth_info && !!host_loginid && host_loginid !== 'null';
        const client = root_store.client;

        if (!host_logged_in) {
            const has_trader_session = !!sessionStorage.getItem('auth_info') || !!client.loginid;
            if (has_trader_session) {
                root_store.ui.closeSidebarFlyout();
                // client.logout() never rejects: it clears the trader's tokens,
                // resets its stores and reconnects the socket unauthenticated.
                client.logout().catch((error: Error) => {
                    console.error('[dtrader] failed to end trader session:', error);
                });
            }
            return;
        }

        if (!client.loginid || client.loginid === host_loginid) return;
        client.switchAccount(host_loginid);
        // The trader infers demo accounts from a `DEM` prefix; our demo ids are
        // `DOT`/`VRTC`, so restore the host's own classification afterwards.
        window.localStorage.setItem('account_type', isDemoAccount(host_loginid) ? 'demo' : 'real');
    }, 1500);
};

let storePromise: Promise<any> | null = null;
let oauth_bridge_installed = false;

// The trader's own login/sign-up helpers point Deriv's OAuth redirect at the
// template's domain (`dtrader-template.pages.dev`), which never returns the
// user here, and its sign-up only opens the Deriv home page. Claim those
// requests and run the host's OAuth flow instead, so the trader uses the same
// registered redirect (and referral/language params) as the bot builder.
const installOAuthBridge = () => {
    if (oauth_bridge_installed) return;
    oauth_bridge_installed = true;
    window.addEventListener('host:dtrader-oauth', (event: Event) => {
        event.preventDefault();
        const { prompt } = (event as CustomEvent<{ prompt?: 'registration' }>).detail ?? {};
        generateOAuthURL(prompt)
            .then(url => {
                if (url) window.location.replace(url);
                else console.error('[dtrader] failed to build the OAuth URL');
            })
            .catch(error => console.error('[dtrader] OAuth redirect failed:', error));
    });
};

// Created once at module scope. Creating it per render hands TranslationProvider
// a brand-new i18next instance on every pass, whose language load re-renders the
// host and re-creates the instance — an endless translations fetch loop.
let i18nInstance: ReturnType<typeof initializeI18n> | null = null;
const getI18nInstance = () => {
    if (!i18nInstance) {
        i18nInstance = initializeI18n({ cdnUrl: process.env.TRANSLATIONS_CDN_URL || '' });
    }
    return i18nInstance;
};

const ensureRootStore = () => {
    if (!storePromise) {
        storePromise = (async () => {
            installOAuthBridge();
            bridgeHostAuth();
            seedVendorTheme();
            const { default: initStore } = await import(
                /* webpackChunkName: "dtrader-core" */ '../../../vendor/dtrader/packages/core/src/App/initStore'
            );
            const AppContent = (
                await import(
                    /* webpackChunkName: "dtrader-core" */ '../../../vendor/dtrader/packages/core/src/App/AppContent'
                )
            ).default;
            const AppNotificationMessages = (
                await import(
                    /* webpackChunkName: "dtrader-core" */ '../../../vendor/dtrader/packages/core/src/App/Containers/app-notification-messages.jsx'
                )
            ).default;
            // The reports pages render `ui.notification_messages_ui` directly; the
            // vendored entry passes this component into initStore, so mirror that.
            const root_store = await initStore(AppNotificationMessages);
            syncThemeWithHost(root_store);
            syncSessionWithHost(root_store);
            return { root_store, AppContent };
        })().catch(error => {
            // A failed chunk fetch must not poison the cached promise: allow the
            // Retry button (and tab revisits) to re-run the initialization.
            storePromise = null;
            throw error;
        });
    }
    return storePromise;
};

// Host navigation (side rail / mobile menu) drives the trader's own positions
// flyout and reports route through a DOM event, so the panels still come from
// the shared vendored store instead of being re-implemented in the host.
const DTraderPanelListener = () => {
    const root_store = useStore() as any;
    const history = useHistory();

    React.useEffect(() => {
        const ui = root_store.ui;
        // After a purchase the trader opens its own Positions drawer by default
        // (it only does so when nothing cancels `dtrader:open-positions-drawer`).
        // Reports must stay a manual choice from the side rail, so do not intercept.
        const open_panel = (panel: TDtraderPanel) => {
            if (panel === 'positions') {
                if (history.location.pathname !== '/') history.push('/');
                ui.setSidebarFlyout('positions');
                return;
            }
            ui.closeSidebarFlyout();
            if (history.location.pathname !== '/reports') history.push('/reports');
        };

        const pending_panel = consumePendingDtraderPanel();
        if (pending_panel) open_panel(pending_panel);
        else ui.closeSidebarFlyout();
        const unsubscribe = subscribeDtraderPanel(open_panel);

        return () => {
            unsubscribe();
        };
    }, [root_store, history]);

    return null;
};

const DTraderProviders = ({ root_store, AppContent }: any) => {
    const i18nInstance = getI18nInstance();
    const language = root_store.client.preferred_language ?? getInitialLanguage();

    useEffect(() => {
        sessionStorage.removeItem('redirect_url');
        setUrlLanguage(language);
        initFormErrorMessages(FORM_ERROR_MESSAGES);
        root_store.common.setPlatform();
        setWebsocket(WS);
        import('@deriv-com/smartcharts-champion/dist/smartcharts.css');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const platform_passthrough = {
        root_store,
        WS,
        i18nInstance,
        language,
    };

    return (
        <MemoryRouter initialEntries={[`/${window.location.search}`]}>
            <StoreProvider store={root_store}>
                <DTraderPanelListener />
                <BreakpointProvider>
                    <APIProvider>
                        <TranslationProvider defaultLang={language} i18nInstance={i18nInstance}>
                            <React.Suspense fallback={<Loading />}>
                                <AppContent passthrough={platform_passthrough} />
                            </React.Suspense>
                        </TranslationProvider>
                    </APIProvider>
                </BreakpointProvider>
            </StoreProvider>
        </MemoryRouter>
    );
};

const DTraderPage = () => {
    const [state, setState] = useState<{ ready?: { root_store: any; AppContent: any }; error?: Error }>({});
    const [embed_height, setEmbedHeight] = useState<number | null>(null);
    const embed_ref = React.useRef<HTMLDivElement>(null);

    useEffect(() => {
        let cancelled = false;
        ensureRootStore()
            .then(ready => {
                if (!cancelled) setState({ ready });
            })
            .catch(error => {
                if (!cancelled) setState({ error });
            });
        return () => {
            cancelled = true;
        };
    }, []);

    // The vendored layout is built for a standalone page (100vh), but here it lives
    // in the host tab area below the header/tab bar and above the bot drawer.
    // Measure the space the host actually gives us and pin the trader to it.
    useEffect(() => {
        const el = embed_ref.current;
        if (!el) return;
        const main_el = el.closest('.main') as HTMLElement | null;
        const update = () => {
            const top = el.getBoundingClientRect().top;
            const bottom = main_el ? main_el.getBoundingClientRect().bottom : window.innerHeight;
            setEmbedHeight(Math.max(0, Math.round(bottom - top)));
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(main_el ?? document.body);
        // The bot drawer resizes/squeezes the tab area itself; re-measure on both.
        observer.observe(el);
        return () => observer.disconnect();
    }, [state.ready]);

    if (state.error) {
        return (
            <div className='dtrader-host-error'>
                <p>Failed to load dtrader: {String(state.error?.message || state.error)}</p>
                <button
                    type='button'
                    onClick={() => {
                        setState({});
                        ensureRootStore()
                            .then(ready => setState({ ready }))
                            .catch(error => setState({ error }));
                    }}
                >
                    Retry
                </button>
            </div>
        );
    }
    return (
        <div
            className='dtrader-embed'
            ref={embed_ref}
            style={embed_height ? { height: `${embed_height}px` } : undefined}
        >
            {state.ready ? (
                <DTraderProviders root_store={state.ready.root_store} AppContent={state.ready.AppContent} />
            ) : (
                <ChunkLoader message='Please wait, loading dtrader...' />
            )}
        </div>
    );
};

export default DTraderPage;
