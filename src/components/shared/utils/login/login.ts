// @ts-nocheck — vendored bot code with known upstream type gaps; see AGENTS.md
import { generateOAuthURL } from '../config';

/**
 * Starts the Deriv OAuth login flow. Delegates URL generation (PKCE, CSRF,
 * referral attribution, language) to the shared config helper so every entry
 * point produces the same authorize URL.
 */
export const redirectToLogin = async (): Promise<void> => {
    const oauth_url = await generateOAuthURL();
    if (oauth_url) window.location.replace(oauth_url);
};

/** Starts the Deriv OAuth sign-up flow (same authorize endpoint, registration prompt). */
export const redirectToSignUp = async (): Promise<void> => {
    const oauth_url = await generateOAuthURL('registration');
    if (oauth_url) window.location.replace(oauth_url);
};
