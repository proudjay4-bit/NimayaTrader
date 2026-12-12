import { removeCookies } from '@deriv/shared';

import WS from './ws-methods';

import { clearTokens } from './oauth';
import SocketCache from '_common/base/socket_cache';

/**
 * Log out via WebSocket { logout: 1 } message (v4), then clear all local state.
 * The function name is kept as requestRestLogout for backward compatibility with
 * client-store.js which calls it directly.
 */
export const requestRestLogout = async () => {
    // Clear local auth state FIRST: a purchase must never be authorizable from a
    // stale session, even if the socket is down and the server call below cannot
    // be delivered (the previous order could hang or throw before cleanup ran).
    clearTokens();

    // Clear all other auth-related storage
    removeCookies('affiliate_token', 'affiliate_tracking', 'onfido_token', 'gclid', 'utm_data');
    localStorage.removeItem('closed_toast_notifications');
    localStorage.removeItem('config.account1');
    localStorage.removeItem('config.tokens');
    localStorage.removeItem('verification_code.system_email_change');
    localStorage.removeItem('verification_code.request_email');
    localStorage.removeItem('new_email.system_email_change');
    localStorage.removeItem('active_loginid');
    localStorage.removeItem('active_user_id');
    localStorage.removeItem('current_account');

    // Write cross-tab logout sentinel — initStore.js storage listener picks this up
    localStorage.setItem('logout_event', String(Date.now()));

    SocketCache.clear();
    Object.keys(sessionStorage)
        .filter(key => key !== 'trade_store')
        .forEach(key => sessionStorage.removeItem(key));

    try {
        // Best effort: v4 invalidates the session server-side on { logout: 1 }.
        // Bounded so a dead socket cannot block teardown.
        const server_logout = WS.logout?.() ?? WS.send?.({ logout: 1 });
        await Promise.race([server_logout, new Promise(resolve => setTimeout(resolve, 2000))]);
    } catch (e) {
        // Already disconnected — local cleanup above is what matters.
    }

    return { logout: 1 };
};
