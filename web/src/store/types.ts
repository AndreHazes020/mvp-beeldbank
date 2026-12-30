/**
 * The words the whole app shares: what a place is, what a period is, what the store holds.
 * They live in this small file (without any code that runs) so that the pure logic under
 * `src/logic/` can use them without pulling in the store. `store.ts` hands every name here on:
 * import from `store/store.ts` or from here, it is the same thing.
 */
import type { MapEntry } from '../../../shared/maps-config.ts';

export type Lang = 'nl' | 'en';

export type Place =
  | { type: 'address'; label: string; lon: number; lat: number; streetSlug?: string; houseNumber?: string }
  | { type: 'street'; slug: string }
  | { type: 'area'; slug: string }
  | { type: 'hood'; code: string } // a CBS neighbourhood
  | { type: 'spot'; label: string; lon: number; lat: number }; // a well-known place, a pin, or "my location": an address without a street

/** Whole years, from < to. */
export interface Period {
  from: number;
  to: number;
}

/** `photosOnly`: kind photo or postcard. */
export interface Filters {
  saleOnly: boolean;
  photosOnly: boolean;
}

/** How far "near this address" reaches, in metres (design rule 7). */
export type Radius = 150 | 300 | 450 | 600;
export const RADII: readonly Radius[] = [150, 300, 450, 600];

export interface AppState {
  lang: Lang;
  place: Place | null;
  /** Default `{ from: 1900, to: 1925 }`. */
  period: Period;
  /** The address carried a period when the page opened. */
  periodFromLink: boolean;
  /** Rule 7; `setPlace` resets it to 150; growth ignores period and filters. */
  radiusM: Radius;
  filters: Filters;
  /** The image page that is open. */
  imageId: string | null;
  /** Ids of the cards in the order shown (results writes, the image page steps through). */
  groupIds: string[];
  /** A timeline place or a card that is pointed at or focused. */
  hover: { place?: number; imageId?: string } | null;
  /** The map really on screen (after zoom limits and fall-back). */
  mapShown: MapEntry['id'] | null;
  intro: 'idle' | 'drift' | 'playing' | 'done';
  /** The visitor has used anything; ends the drift for good. */
  touched: boolean;
  setLang(l: Lang): void;
  setPlace(p: Place | null): void;
  setPeriod(p: Period): void;
  setRadius(r: Radius): void;
  setFilters(f: Partial<Filters>): void;
  openImage(id: string | null): void;
  setGroupIds(ids: string[]): void;
  setHover(h: AppState['hover']): void;
  setMapShown(id: MapEntry['id'] | null): void;
  setIntro(i: AppState['intro']): void;
  touch(): void;
}

/** The first year the time bar reaches. */
export const PERIOD_MIN = 1550;
/** The last year the time bar reaches: the current year. */
export const PERIOD_MAX: number = new Date().getFullYear();
/** The period a first visit starts on: 25 years wide (design rule 14). */
export const DEFAULT_PERIOD: Period = { from: 1900, to: 1925 };
/** The time bar moves and resizes in steps of this many years. */
export const PERIOD_STEP = 5;
