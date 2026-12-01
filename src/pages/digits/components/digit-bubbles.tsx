import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import classNames from 'classnames';
import type { DigitStats } from '../types';

type TDigitBubbles = {
    digitStats: DigitStats;
    selectedDigit: number;
    onDigitSelect: (digit: number) => void;
    lastDigit: number | null;
    /** Changes on every tick so the touch pulse restarts even for the same digit. */
    tickKey: string | number | null;
    digitSelectable: boolean;
};

type TCursor = {
    x: number;
    y: number;
    digit: number;
    seq: number;
    tickKey: string | number | null;
};

const HAND_PATH = 'M5 3l14 8-6.6 1.7L9.9 21z';

export const DigitBubbles = ({
    digitStats,
    selectedDigit,
    onDigitSelect,
    lastDigit,
    tickKey,
    digitSelectable,
}: TDigitBubbles) => {
    const grid_ref = useRef<HTMLDivElement>(null);
    const bubble_refs = useRef<Array<HTMLButtonElement | null>>([]);
    const [cursor, setCursor] = useState<TCursor | null>(null);

    const max_pct = Math.max(...digitStats.percentages);
    const min_pct = Math.min(...digitStats.percentages);

    const updateCursor = useCallback(() => {
        if (lastDigit === null) return;
        const grid = grid_ref.current;
        const bubble = bubble_refs.current[lastDigit];
        if (!grid || !bubble) return;

        const grid_rect = grid.getBoundingClientRect();
        const bubble_rect = bubble.getBoundingClientRect();
        const x = bubble_rect.left - grid_rect.left + bubble_rect.width / 2;
        const y = bubble_rect.top - grid_rect.top + bubble_rect.height / 2;

        setCursor(previous => {
            if (previous && previous.x === x && previous.y === y && previous.tickKey === tickKey) {
                return previous;
            }
            return { x, y, digit: lastDigit, seq: (previous?.seq ?? 0) + 1, tickKey };
        });
    }, [lastDigit, tickKey]);

    useLayoutEffect(() => {
        updateCursor();
    }, [updateCursor, digitStats.percentages]);

    useEffect(() => {
        window.addEventListener('resize', updateCursor);
        return () => window.removeEventListener('resize', updateCursor);
    }, [updateCursor]);

    return (
        <div className='digit-bubbles'>
            <div className='digit-bubbles__grid' ref={grid_ref}>
                {digitStats.percentages.map((percentage, digit) => {
                    const is_selected = digitSelectable && digit === selectedDigit;
                    const is_highest = digitStats.totalTicks > 0 && percentage === max_pct;
                    const is_lowest = digitStats.totalTicks > 0 && percentage === min_pct && !is_highest;
                    const is_touched = cursor?.digit === digit;

                    return (
                        <div className='digit-bubbles__item' key={digit}>
                            <button
                                ref={element => {
                                    bubble_refs.current[digit] = element;
                                }}
                                type='button'
                                className={classNames('digit-bubbles__bubble', {
                                    'digit-bubbles__bubble--selected': is_selected,
                                })}
                                disabled={!digitSelectable}
                                aria-pressed={is_selected}
                                aria-label={`Digit ${digit}, ${percentage.toFixed(1)} percent`}
                                onClick={() => onDigitSelect(digit)}
                            >
                                <span className='digit-bubbles__digit'>{digit}</span>
                                <span
                                    className={classNames('digit-bubbles__bar', {
                                        'digit-bubbles__bar--high': is_highest,
                                        'digit-bubbles__bar--low': is_lowest,
                                    })}
                                />
                                <span
                                    className={classNames('digit-bubbles__pct', {
                                        'digit-bubbles__pct--high': is_highest,
                                        'digit-bubbles__pct--low': is_lowest,
                                    })}
                                >
                                    {percentage.toFixed(1)}%
                                </span>
                                {is_touched && cursor && (
                                    <span key={cursor.seq} className='digit-bubbles__ripple' aria-hidden='true' />
                                )}
                            </button>
                            {is_selected && <span className='digit-bubbles__marker' aria-hidden='true' />}
                        </div>
                    );
                })}

                {cursor && (
                    <span
                        className='digit-cursor'
                        style={{ left: `${cursor.x}px`, top: `${cursor.y}px` }}
                        aria-hidden='true'
                    >
                        <svg className='digit-cursor__hand' viewBox='0 0 24 24' width='20' height='20'>
                            <path d={HAND_PATH} />
                        </svg>
                        <span key={cursor.seq} className='digit-cursor__pulse' />
                    </span>
                )}
            </div>
        </div>
    );
};
