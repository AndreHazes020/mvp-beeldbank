/**
 * The one map of the page, for every feature that draws on it.
 *
 * The map feature creates the map (`fadeDuration: 0`), waits for its style, adds the four slot
 * layers (`slots.ts`) and then calls `registerMap(map)`. From that moment `useMap()` gives the
 * map to components and `whenMapReady()` resolves: whoever gets the map may add sources and
 * layers at once.
 *
 * The map library is large. It is not part of the first script of the page: it is fetched right
 * after the shell, and only through `loadMapLibrary()` or through the map feature (which App
 * loads lazily). So every other file writes `import type { ... } from 'maplibre-gl'`, never a
 * plain import of it, and gets the library itself, when it needs more than the map object, from
 * `await loadMapLibrary()`.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { useSyncExternalStore } from 'react';
import { LoadError } from '../data/fetch.ts';

let current: MapLibreMap | null = null;
const listeners = new Set<() => void>();
let waiting: ((map: MapLibreMap) => void)[] = [];

/**
 * Makes the map known to the rest of the app. Call it when the map is ready for layers: style
 * loaded, slot layers added. `null` takes it away again (when the map feature unmounts).
 */
export function registerMap(map: MapLibreMap | null): void {
  current = map;
  if (map !== null) {
    const resolve = waiting;
    waiting = [];
    for (const done of resolve) done(map);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The map inside a component: null until it is ready. The component draws again when that changes. */
export function useMap(): MapLibreMap | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** The map, as soon as it is ready. */
export function whenMapReady(): Promise<MapLibreMap> {
  if (current !== null) return Promise.resolve(current);
  return new Promise((resolve) => {
    waiting.push(resolve);
  });
}

let library: Promise<typeof import('maplibre-gl')> | undefined;

/**
 * The map library, fetched once, together with its own stylesheet. It also tells the library
 * where its worker script is, which a built page needs before the first map is made (without
 * it, vector and GeoJSON layers fail with "Worker failed to load"). Rejects with a `LoadError` (`what: 'map-library'`) when the script
 * cannot be fetched; a later call tries again.
 */
export function loadMapLibrary(): Promise<typeof import('maplibre-gl')> {
  if (library === undefined) {
    const loading = Promise.all([
      import('maplibre-gl'),
      import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
      import('maplibre-gl/dist/maplibre-gl.css'),
    ]).then(
      ([lib, worker]) => {
        lib.setWorkerUrl(worker.default);
        return lib;
      },
      () => {
        if (library === loading) library = undefined;
        throw new LoadError('map-library');
      },
    );
    library = loading;
  }
  return library;
}

export interface MapPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The room the interface takes from the map right now, in pixels per side: for `fitBounds` and
 * `flyTo`, so that a place lands in the part of the map that is really visible (beside the
 * panel, above the sheet).
 *
 * It is measured on the page: the element marked `data-map-area` is the map, and every element
 * marked `data-map-cover="top|right|bottom|left"` covers the map from that side (App marks the
 * search field, the sheet or panel, and the time bar). No side takes more than half of the map:
 * with the sheet pulled all the way up there is still a view to fit a place in.
 */
export function mapPadding(): MapPadding {
  const padding: MapPadding = { top: 0, right: 0, bottom: 0, left: 0 };
  if (typeof document === 'undefined') return padding;
  const area = document.querySelector('[data-map-area]')?.getBoundingClientRect();
  if (area === undefined || area.width <= 0 || area.height <= 0) return padding;
  for (const el of document.querySelectorAll('[data-map-cover]')) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const side = el.getAttribute('data-map-cover');
    if (side === 'top') padding.top = Math.max(padding.top, rect.bottom - area.top);
    else if (side === 'bottom') padding.bottom = Math.max(padding.bottom, area.bottom - rect.top);
    else if (side === 'left') padding.left = Math.max(padding.left, rect.right - area.left);
    else if (side === 'right') padding.right = Math.max(padding.right, area.right - rect.left);
  }
  const clamp = (value: number, most: number): number => Math.round(Math.max(0, Math.min(value, most)));
  padding.top = clamp(padding.top, area.height / 2);
  padding.bottom = clamp(padding.bottom, area.height / 2);
  padding.left = clamp(padding.left, area.width / 2);
  padding.right = clamp(padding.right, area.width / 2);
  return padding;
}
