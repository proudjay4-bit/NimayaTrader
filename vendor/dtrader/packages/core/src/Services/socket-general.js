import { getPropertyValue, getSocketURL, mapErrorMessage } from '@deriv/shared';
import { localize } from '@deriv-com/translations';

import { clearTokens } from './oauth';
import WS from './ws-methods';

import ServerTime from '_common/base/server_time';
import BinarySocket from '_common/base/socket_base';

let client_store, common_store;

// TODO: update commented statements to the corresponding functions from app
const BinarySocketGeneral = (() => {
    // Removed session management variables - not needed for trading app

    let responseTimeoutErrorTimer = null;
    let connection_error_attempts = 0;

    const onDisconnect = () => {
        clearTimeout(responseTimeoutErrorTimer);
        common_store.setIsSocketOpened(false);
    };

    const onConnectionError = () => {
        connection_error_attempts += 1;
        common_store.setIsSocketOpened(false);

        // Never clear active_loginid here: it is origin-shared storage owned by
        // the host app, and a transient network hiccup must not sign the host out.

        // Most failures are a reconnect against an already-consumed single-use
        // OTP URL. Re-authenticate for a fresh OTP and recover silently.
        if (connection_error_attempts <= 5 && typeof client_store?.reconnect === 'function') {
            client_store.reconnect().catch(() => {});
            return;
        }

        // Still failing after repeated attempts (server/network down): surface a
        // non-blocking notice and keep retrying in the background. The notice is
        // cleared automatically on the next successful connection (onOpen).
        common_store.setError(true, {
            message: localize('Connection failed. Retrying automatically…'),
        });
        setTimeout(() => {
            if (typeof client_store?.reconnect === 'function') {
                client_store.reconnect().catch(() => {});
            }
        }, 5000);
    };

    const onOpen = is_ready => {
        connection_error_attempts = 0;
        if (common_store.has_error) {
            common_store.setError(false, null);
        }

        responseTimeoutErrorTimer = setTimeout(() => {
            const expectedResponseTypes = WS?.get?.()?.expect_response_types || {};
            const pendingResponseTypes = Object.keys(expectedResponseTypes).filter(
                key => expectedResponseTypes[key].state === 'pending'
            );

            const error = new Error('deriv-api: no message received after 30s');
            error.userId = client_store?.loginid;

            // eslint-disable-next-line no-console
            console.error(error.message, { websocketUrl: getSocketURL(), pendingResponseTypes });
        }, 30000);

        if (is_ready) {
            ServerTime.init(() => common_store.setServerTime(ServerTime.get()));
            common_store.setIsSocketOpened(true);
        }
    };

    const onMessage = response => {
        clearTimeout(responseTimeoutErrorTimer);
        handleError(response);

        switch (response.msg_type) {
            case 'balance':
                if (response.balance && response.balance.loginid) {
                    if (!client_store.is_authorize) {
                        // First balance after (re)connect — use it as auth confirmation
                        authorizeAccount(response);
                    } else {
                        // Subsequent balance updates — just update the balance
                        ResponseHandlers.balanceActiveAccount(response);
                    }
                }
                break;
            // no default
        }
    };

    const setBalanceActiveAccount = obj_balance => {
        client_store.setBalanceActiveAccount(obj_balance);
    };

    const handleError = response => {
        const msg_type = response.msg_type;
        const error_code = getPropertyValue(response, ['error', 'code']);
        switch (error_code) {
            case 'WrongResponse':
                if (msg_type === 'balance') {
                    WS.forgetAll('balance').then(subscribeBalance);
                }
                break;
            case 'RateLimit':
                common_store.setError(true, {
                    message: localize('You have reached the rate limit of requests per second. Please try later.'),
                });
                break;
            case 'InvalidAppID':
                common_store.setError(true, { message: mapErrorMessage(response.error) });
                break;
            case 'DisabledClient':
                common_store.setError(true, { message: mapErrorMessage(response.error) });
                break;
            case 'AuthorizationRequired': {
                if (msg_type === 'buy') {
                    return;
                }
                client_store.logout();
                break;
            }
            case 'InvalidToken': {
                // Do NOT reload or hard-navigate: this runs inside the host app's
                // embedded trader, and navigating away would strand the whole host.
                // Clear the trader's session and let the host own re-authentication.
                clearTokens();
                client_store.logout().catch(() => {});
                break;
            }
            default:
                break;
        }
    };

    const init = store => {
        client_store = store.client;
        common_store = store.common;

        return {
            onDisconnect,
            onOpen,
            onMessage,
            onConnectionError,
        };
    };

    const subscribeBalance = () => {
        WS.subscribeBalance(ResponseHandlers.balanceActiveAccount);
    };

    const authorizeAccount = response => {
        // Balance response now contains authorization data
        // Transform if needed to match authorize format
        let authorize_data = response;

        // If response is balance format, transform to authorize format
        if (response.balance && !response.authorize) {
            // The v4 balance response only contains financial fields.
            // Fall back to active_loginid as user_id so active_user_id is never empty.
            const fallback_user_id =
                response.balance.user_id ||
                sessionStorage.getItem('active_loginid') ||
                localStorage.getItem('active_loginid') ||
                '';
            authorize_data = {
                authorize: {
                    loginid: response.balance.loginid,
                    balance: response.balance.balance,
                    currency: response.balance.currency,
                    email: response.balance.email || '',
                    landing_company_name: response.balance.landing_company_name || '',
                    country: response.balance.country || '',
                    user_id: fallback_user_id,
                    preferred_language: response.balance.preferred_language || '',
                },
            };
        }

        client_store.responseAuthorize(authorize_data);
        client_store.setIsAuthorize(true); // Set BEFORE anything that depends on it
        BinarySocket.sendBuffered(); // Now buffered calls see is_authorize = true
    };

    return {
        init,
        setBalanceActiveAccount,
        authorizeAccount,
    };
})();

export default BinarySocketGeneral;

const ResponseHandlers = (() => {
    const balanceActiveAccount = response => {
        if (!response.error) {
            const balance = response.balance?.balance || response.balance;
            if (balance !== undefined && balance !== null && balance !== '') {
                BinarySocketGeneral.setBalanceActiveAccount({
                    balance,
                    loginid: client_store?.loginid,
                });
            }
        }
    };

    return {
        balanceActiveAccount,
    };
})();
