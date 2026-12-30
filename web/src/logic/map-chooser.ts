/**
 * Which map belongs to a period, which maps lie under it, and which one is really on screen
 * (design rules 15 and 16).
 */
import type { MapEntry } from '../../../shared/maps-config.ts';
import type { Period } from '../store/types.ts';

/** Today's map as the app knows it without `maps.json`: what shows when that file did not load or holds no usable map. */
export const TODAY: MapEntry = {
  id: 'today',
  year: 2000,
  kind: 'today',
  name: { nl: 'kaart van nu', en: "today's map" },
  credit: '',
  live: true,
  ok: true,
};

/**
 * Rule 15: the newest usable map dated at or before the end of the period; for a period before
 * every map, the oldest usable one. Maps with `ok: false` are skipped. An empty list, or one
 * without a usable map, gives today's map.
 */
export function chooseMap(maps: MapEntry[], p: Period): MapEntry {
  let newest: MapEntry | undefined;
  let oldest: MapEntry | undefined;
  for (const map of maps) {
    if (!map.ok) continue;
    if (oldest === undefined || map.year < oldest.year) oldest = map;
    if (map.year <= p.to && (newest === undefined || map.year > newest.year)) newest = map;
  }
  return newest ?? oldest ?? TODAY;
}

/**
 * Rule 16: the maps to draw for `entry`, bottom first. Today's map always lies underneath; a
 * city map has the Kadaster map named in `under` between today's map and itself (it shows
 * outside the sheet). An under map that is missing or not ok is left out. The frame of a live
 * city map is not in this list: it belongs to the city map and is drawn right above it.
 */
export function layersFor(entry: MapEntry, maps: MapEntry[]): MapEntry['id'][] {
  const layers: MapEntry['id'][] = ['today'];
  if (entry.id === 'today') return layers;
  const under = underOf(entry, maps);
  if (under !== undefined) layers.push(under.id);
  layers.push(entry.id);
  return layers;
}

function underOf(entry: MapEntry, maps: MapEntry[]): MapEntry | undefined {
  if (entry.under === undefined) return undefined;
  const under = maps.find((m) => m.id === entry.under);
  return under !== undefined && under.ok ? under : undefined;
}

/**
 * The tile zoom the browser asks an old map for at a zoom of the map view. The map library
 * counts zoom for tiles of 512 px and the old maps have tiles of 256 px, so their tiles are one
 * zoom deeper; for pictures (raster tiles) it rounds to the nearest whole zoom.
 */
export function tileZoomAt(mapZoom: number): number {
  return Math.round(mapZoom + 1);
}

/** Whether anything of the map is drawn at this zoom of the view: nothing of a map shows below its lowest tile zoom. */
function drawnAt(entry: MapEntry, mapZoom: number): boolean {
  return entry.minzoom === undefined || tileZoomAt(mapZoom) >= entry.minzoom;
}

/**
 * The map that is really on screen when `entry` is chosen and the view is at `mapZoom`: the map
 * itself from its lowest zoom on, below that the map under it, and below that one's lowest zoom
 * today's map. Past its highest zoom a map stays (its last tiles are enlarged).
 */
export function shownAt(entry: MapEntry, maps: MapEntry[], mapZoom: number): MapEntry {
  if (entry.id === 'today' || drawnAt(entry, mapZoom)) return entry;
  const under = underOf(entry, maps);
  if (under !== undefined && drawnAt(under, mapZoom)) return under;
  return maps.find((m) => m.id === 'today' && m.ok) ?? TODAY;
}
