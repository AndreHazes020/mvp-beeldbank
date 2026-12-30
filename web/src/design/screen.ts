/**
 * Two questions about the visitor's screen that components ask:
 *
 *   useScreen()         'phone' or 'desktop'. A desktop is a window at least 900 px wide.
 *   useReducedMotion()  true when the visitor asked the system for less motion.
 *
 * App writes the answer of `useScreen()` on its outer element as `data-size`, and the frames on
 * the `/_design` page do the same, so a stylesheet tells the two layouts apart like this:
 *
 *   [data-size='desktop'] .my-part { ... }
 *
 * Use that instead of a media query: it is the one place where "desktop" is decided, and it
 * lets the design page show a phone layout on a wide screen.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';

export type ScreenSize = 'phone' | 'desktop';

/** A window this wide or wider (CSS pixels) gets the desktop layout. */
export const DESKTOP_MIN = 900;

const WIDE = `(min-width: ${DESKTOP_MIN}px)`;
const LESS_MOTION = '(prefers-reduced-motion: reduce)';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

function watch(query: string): (onChange: () => void) => () => void {
  return (onChange) => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
    const list = window.matchMedia(query);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  };
}

const watchWide = watch(WIDE);
const watchMotion = watch(LESS_MOTION);

/** The layout of the window right now, for code outside a component. */
export function screenSize(): ScreenSize {
  return matches(WIDE) ? 'desktop' : 'phone';
}

/**
 * A part of the page that should be laid out as on a phone (or a desktop) whatever the window
 * is: `<ScreenFrame.Provider value="phone">`. Only the design page uses it.
 */
export const ScreenFrame = createContext<ScreenSize | null>(null);

/** The layout to draw: 'phone' or 'desktop'. The component draws again when the window crosses 900 px. */
export function useScreen(): ScreenSize {
  const forced = useContext(ScreenFrame);
  const wide = useSyncExternalStore(watchWide, () => matches(WIDE), () => false);
  return forced ?? (wide ? 'desktop' : 'phone');
}

/** True when the visitor asked for less motion, for code outside a component (a map flight, a timer). */
export function reducedMotion(): boolean {
  return matches(LESS_MOTION);
}

/** The same inside a component. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(watchMotion, () => matches(LESS_MOTION), () => false);
}
