import { act, render, screen } from '@testing-library/react';
import {
    clampFloatingPosition,
    loadFloatingPosition,
    useFloatingPanelDrag,
} from '../use-floating-panel-drag';

const PANEL_ID = 'drag-test-panel';
const STORAGE_KEY = `floating-panel:${PANEL_ID}`;

const TestPanel = ({ active = true }: { active?: boolean }) => {
    const drag = useFloatingPanelDrag(PANEL_ID, active);
    return (
        <div id={PANEL_ID} data-testid='panel' style={{ position: 'fixed', right: 20, bottom: 20 }}>
            <header
                data-testid='handle'
                onPointerDown={drag.onPointerDown}
                onPointerMove={drag.onPointerMove}
                onPointerUp={drag.onPointerUp}
                onPointerCancel={drag.onPointerCancel}
            >
                <button type='button' data-testid='header-button'>
                    x
                </button>
            </header>
        </div>
    );
};

const setViewport = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
};

const pointer = (element: HTMLElement, type: string, x: number, y: number) => {
    act(() => {
        element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }));
    });
};

const stubRect = (element: HTMLElement, rect: { left: number; top: number; width: number; height: number }) => {
    jest.spyOn(element, 'getBoundingClientRect').mockReturnValue({
        ...rect,
        x: rect.left,
        y: rect.top,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        toJSON: () => ({}),
    } as DOMRect);
};

describe('floating panel drag', () => {
    beforeEach(() => {
        window.localStorage.clear();
        setViewport(1000, 800);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('clamps a saved position into the viewport', () => {
        expect(clampFloatingPosition({ width: 380, height: 480 }, { left: -40, top: 5000 })).toEqual({
            left: 8,
            top: 312,
        });
        expect(clampFloatingPosition({ width: 380, height: 480 }, { left: 612, top: 312 })).toEqual({
            left: 612,
            top: 312,
        });
    });

    it('ignores corrupt stored positions', () => {
        window.localStorage.setItem(STORAGE_KEY, 'not json');
        expect(loadFloatingPosition(PANEL_ID)).toBeNull();
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ left: 'a', top: 3 }));
        expect(loadFloatingPosition(PANEL_ID)).toBeNull();
    });

    it('restores a saved position when the panel appears', () => {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ left: 120, top: 90 }));
        render(<TestPanel />);
        const panel = screen.getByTestId('panel');
        expect(panel.style.left).toBe('120px');
        expect(panel.style.top).toBe('90px');
    });

    it('moves the panel with the pointer and persists the drop position', () => {
        render(<TestPanel />);
        const panel = screen.getByTestId('panel');
        const handle = screen.getByTestId('handle');
        stubRect(panel, { left: 200, top: 100, width: 380, height: 480 });

        pointer(handle, 'pointerdown', 250, 150);
        expect(panel.style.left).toBe('200px');
        expect(panel.style.top).toBe('100px');

        pointer(handle, 'pointermove', 300, 200);
        expect(panel.style.left).toBe('250px');
        expect(panel.style.top).toBe('150px');

        pointer(handle, 'pointerup', 300, 200);
        expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({ left: 250, top: 150 });
        // A move after the drop must not keep dragging.
        pointer(handle, 'pointermove', 500, 500);
        expect(panel.style.left).toBe('250px');
    });

    it('keeps the panel fully on screen while dragging', () => {
        render(<TestPanel />);
        const panel = screen.getByTestId('panel');
        const handle = screen.getByTestId('handle');
        stubRect(panel, { left: 200, top: 100, width: 380, height: 480 });

        pointer(handle, 'pointerdown', 250, 150);
        pointer(handle, 'pointermove', 9999, 9999);
        expect(panel.style.left).toBe('612px');
        expect(panel.style.top).toBe('312px');
    });

    it('does not drag from the header controls', () => {
        render(<TestPanel />);
        const panel = screen.getByTestId('panel');
        const handle = screen.getByTestId('handle');
        const button = screen.getByTestId('header-button');
        stubRect(panel, { left: 200, top: 100, width: 380, height: 480 });

        pointer(button, 'pointerdown', 250, 150);
        pointer(handle, 'pointermove', 300, 200);

        expect(panel.style.left).toBe('');
        expect(panel.style.top).toBe('');
        expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    });
});
