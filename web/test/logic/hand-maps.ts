/** The ten maps of the time bar as `maps.json` lists them, made by hand for the tests. */
import type { MapEntry, MapsFile } from '../../../shared/maps-config.ts';

const BOUNDS: [number, number, number, number] = [4.85, 52.34, 4.95, 52.4];

function city(id: MapEntry['id'], year: number, under: MapEntry['id'], live: boolean, minzoom: number): MapEntry {
  return {
    id,
    year,
    kind: 'city',
    name: { nl: `kaart van ${year}`, en: `map of ${year}` },
    credit: 'Amsterdam Time Machine',
    tiles: [live ? `https://tiles.example.invalid/${id}/{z}/{x}/{y}.png` : `/data/tiles/${id}/{z}/{x}/{y}.webp`],
    minzoom,
    maxzoom: live ? 20 : 17,
    bounds: BOUNDS,
    outline: `/data/tiles/outlines/${id}.geojson`,
    under,
    ...(live ? { frame: { tiles: [`/data/tiles/frame-${id}/{z}/{x}/{y}.webp`], minzoom: 12, maxzoom: 15, bounds: BOUNDS } } : {}),
    live,
    ok: true,
  };
}

function kadaster(year: 1815 | 1850 | 1965): MapEntry {
  return {
    id: `kadaster-${year}`,
    year,
    kind: 'kadaster',
    name: { nl: `kaart van ${year}`, en: `map of ${year}` },
    credit: 'Kadaster',
    tiles: [`/data/tiles/kadaster-${year}/{z}/{x}/{y}.webp`],
    minzoom: 10,
    maxzoom: 15,
    live: false,
    ok: true,
  };
}

export function handMaps(): MapEntry[] {
  return [
    city('berckenrode-1625', 1625, 'kadaster-1815', false, 11),
    city('debroen-1724', 1724, 'kadaster-1815', false, 11),
    kadaster(1815),
    kadaster(1850),
    city('loman-1876', 1876, 'kadaster-1850', false, 11),
    city('pw-1909', 1909, 'kadaster-1850', false, 11),
    city('pw-1943', 1943, 'kadaster-1850', true, 12),
    kadaster(1965),
    city('pw-1985', 1985, 'kadaster-1965', true, 12),
    { id: 'today', year: 2000, kind: 'today', name: { nl: 'kaart van nu', en: "today's map" }, credit: 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap', live: true, ok: true },
  ];
}

export function handMapsFile(): MapsFile {
  return { maps: handMaps() };
}
