/**
 * The list of images next to the map.
 *
 * On a phone it is a sheet that slides up over the map and stops at three rests:
 *
 *   low    the head (count line, filter chips) and the top of the first cards
 *   half   half of the room above the time bar
 *   full   everything up to the search field
 *
 * The visitor moves it by dragging its grip (the little bar and the head), by pressing the bar
 * (one rest up; from the top back to low), or with the arrow keys on the bar. At the low rest
 * the cards that peek out can be dragged too; from half up the list scrolls by itself. When the
 * keyboard reaches a card in the low sheet, the sheet comes up to half so the card can be seen.
 * A card that gets the focus is always brought into the part of the sheet that shows; the map
 * area behind the sheet never scrolls for it (see `.sheet-host` in components.css).
 *
 * On a desktop it is a panel beside the map: no rests, no handle, the list scrolls.
 *
 *   <Sheet label={t('layout.results')} head={<ResultsHead />}>
 *     <Results />
 *   </Sheet>
 *
 * The rest lives in a small store of its own, so another part of the app can read or set it:
 *
 *   useSheet.getState().setRest('low')       for example when a pin on the map is chosen
 *   const rest = useSheet((s) => s.rest)
 *
 * The element the sheet sits in must be positioned and have the class `sheet-host` (App's map
 * area has it): the rests are measured against that element.
 */
import { useEffect, useId, useRef, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { create } from 'zustand';
import { useScreen, type ScreenSize } from '../design/screen.ts';
import { useT } from '../i18n/index.ts';

export type SheetRest = 'low' | 'half' | 'full';

const ORDER: readonly SheetRest[] = ['low', 'half', 'full'];

/** The rest of the phone sheet, shared with the whole app. */
export const useSheet = create<{ rest: SheetRest; setRest(rest: SheetRest): void }>()((set) => ({
  rest: 'low',
  setRest: (rest) => set({ rest }),
}));

/** How much of the first cards shows under the head at the low rest, in pixels. */
const PEEK = 56;
/** The low rest never takes more than this share of the room. */
const LOW_MOST = 0.46;
/** Faster than this (pixels per millisecond) is a flick. */
const FLICK = 0.5;
/** A finger must move this far (pixels), and more up or down than sideways, before the sheet follows. */
const SLOP = 6;

/** How far the sheet is moved down at each rest, in pixels. Full is 0. */
export interface RestOffsets {
  low: number;
  half: number;
  full: number;
}

/**
 * The rest a drag ends on. `at` is how far down the sheet is when the finger lets go, `velocity`
 * its speed in pixels per millisecond (down is positive). A flick goes to the next rest in its
 * direction; a slow release goes to the nearest rest.
 */
export function restAfterDrag({ offsets, at, velocity }: { offsets: RestOffsets; at: number; velocity: number }): SheetRest {
  if (velocity < -FLICK) return at > offsets.half ? 'half' : 'full';
  if (velocity > FLICK) return at < offsets.half ? 'half' : 'low';
  let nearest: SheetRest = 'low';
  for (const rest of ORDER) {
    if (Math.abs(offsets[rest] - at) < Math.abs(offsets[nearest] - at)) nearest = rest;
  }
  return nearest;
}

function measure(sheet: HTMLElement): RestOffsets {
  const height = sheet.offsetHeight;
  const room = (sheet.offsetParent as HTMLElement | null)?.clientHeight ?? height;
  const grip = sheet.querySelector<HTMLElement>('.sheet-grip')?.offsetHeight ?? 0;
  const lowShown = Math.min(grip + PEEK, room * LOW_MOST);
  return { full: 0, half: Math.max(0, height - room * 0.5), low: Math.max(0, height - lowShown) };
}

export interface SheetProps {
  /** The name of this part of the page for screen readers. */
  label: string;
  /** What always shows at the top: the count line and the filter chips. */
  head?: ReactNode;
  /** The list. */
  children: ReactNode;
  /** False: the sheet is not there (nothing to list yet). Default true. */
  open?: boolean;
  /** Default: what the screen is (`useScreen()`). */
  mode?: ScreenSize;
  /** Steer the rest from outside. Default: the shared `useSheet` store. */
  rest?: SheetRest;
  /** Told about every change of rest. With `rest` given, nothing else changes it. */
  onRestChange?: (rest: SheetRest) => void;
}

interface Drag {
  pointer: number;
  startX: number;
  startY: number;
  startOffset: number;
  offsets: RestOffsets;
  moving: boolean;
  at: number;
  samples: { time: number; at: number }[];
}

export function Sheet({ label, head, children, open = true, mode, rest, onRestChange }: SheetProps) {
  const t = useT();
  const screen = useScreen();
  const layout = mode ?? screen;
  const stored = useSheet((s) => s.rest);
  const current = rest ?? stored;
  const bodyId = useId();
  const sheetRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const raisedForKeyboard = useRef(false);
  const phone = layout === 'phone';

  function change(next: SheetRest): void {
    if (next === current) return;
    if (rest === undefined) useSheet.getState().setRest(next);
    onRestChange?.(next);
  }

  function step(by: 1 | -1): void {
    const next = ORDER[Math.max(0, Math.min(ORDER.length - 1, ORDER.indexOf(current) + by))];
    change(next);
  }

  // The low rest shows the grip and a strip of the first cards: tell the stylesheet how high the grip is.
  useEffect(() => {
    const sheet = sheetRef.current;
    const grip = sheet?.querySelector<HTMLElement>('.sheet-grip');
    if (!open || !phone || sheet === null || grip == null || typeof ResizeObserver === 'undefined') return;
    const write = (): void => sheet.style.setProperty('--sheet-low', `${grip.offsetHeight + PEEK}px`);
    write();
    const observer = new ResizeObserver(write);
    observer.observe(grip);
    return () => observer.disconnect();
  }, [open, phone]);

  // Back at the low rest the list starts at its top again, so the first cards are the ones that peek out.
  useEffect(() => {
    if (phone && current === 'low' && bodyRef.current !== null) bodyRef.current.scrollTop = 0;
  }, [phone, current]);

  // The sheet has come up because the keyboard reached a card. That card may still lie in the
  // part of the sheet below the edge of the map (the last card, when walking backwards): bring
  // it into the part that shows. The stylesheet tells the list how much of it is hidden.
  useEffect(() => {
    if (!raisedForKeyboard.current) return;
    raisedForKeyboard.current = false;
    const focused = document.activeElement;
    if (!phone || current === 'low' || !(focused instanceof HTMLElement) || bodyRef.current?.contains(focused) !== true) return;
    // An old browser without this simply leaves the list where it is.
    if (typeof focused.scrollIntoView === 'function') focused.scrollIntoView({ block: 'nearest' });
  }, [phone, current]);

  if (!open) return null;

  if (!phone) {
    return (
      <section ref={sheetRef} className="sheet" data-mode="desktop" aria-label={label} data-slot="results">
        {head !== undefined && (
          <div className="sheet-head" data-slot="filters">
            {head}
          </div>
        )}
        <div ref={bodyRef} className="sheet-body">
          {children}
        </div>
      </section>
    );
  }

  function onPointerDown(event: PointerEvent<HTMLElement>): void {
    justDragged.current = false;
    const sheet = sheetRef.current;
    if (sheet === null || event.button !== 0 || drag.current !== null) return;
    const target = event.target as Element;
    const onGrip = target.closest('.sheet-grip') !== null;
    // At the low rest the list does not scroll, so the cards that peek out move the sheet too.
    if (!onGrip && current !== 'low') return;
    const offsets = measure(sheet);
    drag.current = {
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffset: offsets[current],
      offsets,
      moving: false,
      at: offsets[current],
      samples: [],
    };
  }

  function onPointerMove(event: PointerEvent<HTMLElement>): void {
    const d = drag.current;
    const sheet = sheetRef.current;
    if (d === null || sheet === null || event.pointerId !== d.pointer) return;
    const dx = event.clientX - d.startX;
    const dy = event.clientY - d.startY;
    if (!d.moving) {
      if (Math.abs(dy) < SLOP || Math.abs(dy) <= Math.abs(dx)) return;
      d.moving = true;
      sheet.setAttribute('data-dragging', 'true');
      try {
        sheet.setPointerCapture(d.pointer);
      } catch {
        // A browser that cannot hold on to the pointer still gets the moves that stay on the sheet.
      }
    }
    // A little give past the ends, so the sheet does not feel stuck to the glass.
    d.at = Math.max(-12, Math.min(d.offsets.low + 24, d.startOffset + dy));
    d.samples.push({ time: performance.now(), at: d.at });
    if (d.samples.length > 8) d.samples.shift();
    sheet.style.transform = `translateY(${Math.round(d.at)}px)`;
  }

  function onPointerEnd(event: PointerEvent<HTMLElement>): void {
    const d = drag.current;
    const sheet = sheetRef.current;
    if (d === null || event.pointerId !== d.pointer) return;
    drag.current = null;
    if (!d.moving || sheet === null) return;
    // The speed over the last tenth of a second; a finger that stood still before letting go has none.
    const now = performance.now();
    const recent = d.samples.filter((s) => now - s.time <= 100);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const velocity = first !== undefined && last !== undefined && last.time > first.time ? (last.at - first.at) / (last.time - first.time) : 0;
    sheet.style.transform = '';
    sheet.removeAttribute('data-dragging');
    try {
      sheet.releasePointerCapture(d.pointer);
    } catch {
      // Nothing was held.
    }
    justDragged.current = true;
    change(event.type === 'pointercancel' ? current : restAfterDrag({ offsets: d.offsets, at: d.at, velocity }));
  }

  // The click a browser sends after a drag is not a press on what happened to be under the finger.
  function onClickCapture(event: MouseEvent<HTMLElement>): void {
    if (!justDragged.current) return;
    justDragged.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function onHandleKey(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'ArrowUp') step(1);
    else if (event.key === 'ArrowDown') step(-1);
    else return;
    event.preventDefault();
  }

  function onBodyFocus(event: FocusEvent<HTMLDivElement>): void {
    if (current !== 'low') return;
    let byKeyboard = true;
    try {
      byKeyboard = event.target.matches(':focus-visible');
    } catch {
      // A browser that does not know the question: assume the keyboard.
    }
    if (!byKeyboard) return;
    raisedForKeyboard.current = true;
    change('half');
  }

  return (
    <section
      ref={sheetRef}
      className="sheet"
      data-mode="phone"
      data-rest={current}
      data-map-cover="bottom"
      data-slot="results"
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={onClickCapture}
    >
      <div className="sheet-grip">
        <button
          type="button"
          className="sheet-handle"
          aria-label={current === 'full' ? t('sheet.lower') : t('sheet.raise')}
          aria-expanded={current !== 'low'}
          aria-controls={bodyId}
          onClick={() => change(current === 'full' ? 'low' : ORDER[ORDER.indexOf(current) + 1])}
          onKeyDown={onHandleKey}
        >
          <span className="sheet-handle-bar" />
        </button>
        {head !== undefined && (
          <div className="sheet-head" data-slot="filters">
            {head}
          </div>
        )}
      </div>
      <div ref={bodyRef} id={bodyId} className="sheet-body" onFocus={onBodyFocus}>
        {children}
      </div>
    </section>
  );
}
