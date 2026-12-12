import { useEffect } from 'react';
import { applyBrandFont, applyPrimaryColor } from '@/utils/apply-branding';
import {
    applyBrandFontFromConfig,
    applyDocumentTitle,
    applyFaviconFromLogo,
    applyPrimaryColorFromConfig,
    setFaviconHref,
} from '@/utils/document-branding';
import { setPreviewAppName, setPreviewLogo, setPreviewShowAppName } from '@/utils/live-branding-store';

/**
 * App Builder live-preview branding listener. Mounted only when
 * NEXT_PUBLIC_APP_BUILD === 'true' (the static preview served under
 * /bot/preview inside the App Builder iframe). The host sends
 * PREVIEW_BRANDING messages while the user edits branding; each field may be
 * null to clear back to the deploy-time configuration.
 *
 * PREVIEW_READY is posted once the app has finished booting so the host
 * (re)sends the current branding; messages that arrive earlier are replayed
 * from the live-branding stores by LogoMark.
 */

type TPreviewBrandingPayload = {
    appName?: string | null;
    logo?: string | null;
    showAppName?: boolean;
    primaryColor?: string | null;
    fontFamily?: string | null;
};

type TPreviewBrandingMessage = TPreviewBrandingPayload & {
    type?: string;
    payload?: TPreviewBrandingPayload;
};

const faviconTypeFor = (src: string): string => {
    if (src.startsWith('data:image/svg+xml')) return 'image/svg+xml';
    if (src.startsWith('data:image/webp')) return 'image/webp';
    if (src.startsWith('data:image/jpeg')) return 'image/jpeg';
    return 'image/png';
};

const applyPayload = (payload: TPreviewBrandingPayload): void => {
    if ('appName' in payload) {
        setPreviewAppName(payload.appName ?? null);
        if (payload.appName) document.title = payload.appName;
        else applyDocumentTitle();
    }
    if ('logo' in payload) {
        setPreviewLogo(payload.logo ?? null);
        if (payload.logo) setFaviconHref(payload.logo, faviconTypeFor(payload.logo));
        else applyFaviconFromLogo();
    }
    if (typeof payload.showAppName === 'boolean') {
        setPreviewShowAppName(payload.showAppName);
    }
    if ('primaryColor' in payload) {
        if (payload.primaryColor) applyPrimaryColor(payload.primaryColor);
        else applyPrimaryColorFromConfig();
    }
    if ('fontFamily' in payload) {
        if (payload.fontFamily) applyBrandFont(payload.fontFamily);
        else applyBrandFontFromConfig();
    }
};

const PreviewBranding = ({ uiReady }: { uiReady: boolean }) => {
    useEffect(() => {
        const onMessage = (event: MessageEvent<TPreviewBrandingMessage>) => {
            const data = event.data;
            if (!data || data.type !== 'PREVIEW_BRANDING') return;
            applyPayload(data.payload ?? data);
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, []);

    useEffect(() => {
        if (!uiReady) return;
        window.parent?.postMessage({ type: 'PREVIEW_READY' }, '*');
    }, [uiReady]);

    return null;
};

export default PreviewBranding;
