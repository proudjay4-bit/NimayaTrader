import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

/**
 * Shared drag behaviour for the AI popups. Every panel keeps its own position
 * (persisted per panel id) so two open panels never have to share one anchor.
 */

export type FloatingPosition = { left: number; top: number };

export type FloatingPanelDrag = {
    dragging: boolean;
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

export const EDGE_MARGIN = 8;
const STORAGE_PREFIX = 'floating-panel:';
const INTERACTIVE = 'button, input, select, textarea, a, [data-no-drag]';

// Panels stack by most-recent interaction. Fixed elements create their own
// stacking context, so an inline z-index is enough even when two panels overlap.
let top_z_index = 1000;

const storage = (): Storage | null => {
    try {
        return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
    } catch {
        return null;
    }
};

export const loadFloatingPosition = (panel_id: string): FloatingPosition | null => {
    try {
        const raw = storage()?.getItem(STORAGE_PREFIX + panel_id);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<FloatingPosition>;
        if (typeof parsed.left !== 'number' || typeof parsed.top !== 'number') return null;
        if (!Number.isFinite(parsed.left) || !Number.isFinite(parsed.top)) return null;
        return { left: parsed.left, top: parsed.top };
    } catch {
        return null;
    }
};

export const saveFloatingPosition = (panel_id: string, position: FloatingPosition): void => {
    try {
        storage()?.setItem(STORAGE_PREFIX + panel_id, JSON.stringify(position));
    } catch {
        // Private mode or a full quota: the position then lasts only this session.
    }
};

export const clampFloatingPosition = (
    size: { width: number; height: number },
    position: FloatingPosition
): FloatingPosition => {
    const max_left = Math.max(EDGE_MARGIN, window.innerWidth - size.width - EDGE_MARGIN);
    const max_top = Math.max(EDGE_MARGIN, window.innerHeight - size.height - EDGE_MARGIN);
    return {
        left: Math.round(Math.min(max_left, Math.max(EDGE_MARGIN, position.left))),
        top: Math.round(Math.min(max_top, Math.max(EDGE_MARGIN, position.top))),
    };
};

const panelSize = (panel: HTMLElement) => {
    const rect = panel.getBoundingClientRect();
    return { width: rect.width || panel.offsetWidth, height: rect.height || panel.offsetHeight };
};

const applyPosition = (panel: HTMLElement, position: FloatingPosition): FloatingPosition => {
    const clamped = clampFloatingPosition(panelSize(panel), position);
    // The panels have an explicit width/height, so with a fixed position the
    // inline left/top win and any class-anchored right/bottom are ignored.
    panel.style.left = `${clamped.left}px`;
    panel.style.top = `${clamped.top}px`;
    return clamped;
};

const raiseAboveSiblings = (panel: HTMLElement) => {
    top_z_index += 1;
    panel.style.zIndex = String(top_z_index);
};

export const useFloatingPanelDrag = (panel_id: string, active = true, persist = true): FloatingPanelDrag => {
    const [dragging, setDragging] = useState(false);
    const dragging_ref = useRef(false);
    const offset = useRef({ x: 0, y: 0 });

    // Restore the last dragged position when the panel appears, then keep it on
    // screen after a window resize so a saved spot can never strand the panel.
    useEffect(() => {
        if (!active) return;
        const panel = document.getElementById(panel_id);
        if (!panel) return;
        const saved = persist ? loadFloatingPosition(panel_id) : null;
        if (saved) applyPosition(panel, saved);

        const handleResize = () => {
            if (!panel.style.left) return;
            applyPosition(panel, { left: parseFloat(panel.style.left), top: parseFloat(panel.style.top) });
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [panel_id, active, persist]);

    const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
        const target = event.target as HTMLElement;
        if (target.closest(INTERACTIVE)) return;
        const panel = document.getElementById(panel_id);
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        raiseAboveSiblings(panel);
        // Pin the current (CSS-anchored) spot before the first move so the
        // panel cannot jump when right/bottom switch to left/top.
        offset.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        panel.style.left = `${rect.left}px`;
        panel.style.top = `${rect.top}px`;
        try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
            // Synthetic or already-released pointer; the drag still tracks.
        }
        dragging_ref.current = true;
        setDragging(true);
    };

    const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
        if (!dragging_ref.current) return;
        const panel = document.getElementById(panel_id);
        if (!panel) return;
        const clamped = clampFloatingPosition(panelSize(panel), {
            left: event.clientX - offset.current.x,
            top: event.clientY - offset.current.y,
        });
        panel.style.left = `${clamped.left}px`;
        panel.style.top = `${clamped.top}px`;
    };

    const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
        try {
            event.currentTarget.releasePointerCapture?.(event.pointerId);
        } catch {
            // Nothing was captured (synthetic or already lost pointer).
        }
        if (!dragging_ref.current) return;
        dragging_ref.current = false;
        setDragging(false);
        if (!persist) return;
        const panel = document.getElementById(panel_id);
        if (!panel?.style.left) return;
        saveFloatingPosition(panel_id, {
            left: parseFloat(panel.style.left),
            top: parseFloat(panel.style.top),
        });
    };

    return {
        dragging,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel: onPointerUp,
    };
};
