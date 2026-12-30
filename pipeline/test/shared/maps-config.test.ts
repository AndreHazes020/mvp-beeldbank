import { describe, expect, expectTypeOf, it } from 'vitest';
import type { MapEntry, MapsFile } from '../../../shared/maps-config.ts';

/**
 * `shared/maps-config.ts` holds types only, so most of this file is checked by the type check
 * (`npm run typecheck`): a maps.json of the agreed shape has to fit the types, and a wrong one
 * must not.
 */

/** A file as stage `maps:config` writes it: ten maps, oldest first, today last. The addresses are made up. */
const example: MapsFile = {
  maps: [
    {
      id: 'berckenrode-1625', year: 1625, kind: 'city', name: { nl: 'kaart van 1625', en: 'map of 1625' }, credit: 'Balthasar Florisz. van Berckenrode',
      tiles: ['/data/tiles/berckenrode-1625/{z}/{x}/{y}.webp'], minzoom: 11, maxzoom: 17, bounds: [4.87, 52.36, 4.92, 52.39],
      outline: '/data/tiles/outlines/berckenrode-1625.geojson', under: 'kadaster-1815', live: false, ok: true,
    },
    { id: 'debroen-1724', year: 1724, kind: 'city', name: { nl: 'kaart van 1724', en: 'map of 1724' }, credit: 'Gerrit de Broen', under: 'kadaster-1815', live: false, ok: false, reason: 'no tiles on disk' },
    { id: 'kadaster-1815', year: 1815, kind: 'kadaster', name: { nl: 'kaart van 1815', en: 'map of 1815' }, credit: 'Kadaster', tiles: ['/data/tiles/kadaster-1815/{z}/{x}/{y}.webp'], minzoom: 10, maxzoom: 15, live: false, ok: true },
    { id: 'kadaster-1850', year: 1850, kind: 'kadaster', name: { nl: 'kaart van 1850', en: 'map of 1850' }, credit: 'Kadaster', live: false, ok: true },
    { id: 'loman-1876', year: 1876, kind: 'city', name: { nl: 'kaart van 1876', en: 'map of 1876' }, credit: 'Buurtatlas Loman', under: 'kadaster-1850', live: false, ok: true },
    { id: 'pw-1909', year: 1909, kind: 'city', name: { nl: 'kaart van 1909', en: 'map of 1909' }, credit: 'Dienst der Publieke Werken', under: 'kadaster-1850', live: false, ok: true },
    {
      id: 'pw-1943', year: 1943, kind: 'city', name: { nl: 'kaart van 1943', en: 'map of 1943' }, credit: 'Dienst der Publieke Werken',
      tiles: ['https://tiles.example/1943/{z}/{x}/{y}.png'], minzoom: 12, maxzoom: 17, bounds: [4.75, 52.3, 5.02, 52.43], under: 'kadaster-1850',
      frame: { tiles: ['/data/tiles/frame-pw-1943/{z}/{x}/{y}.webp'], minzoom: 12, maxzoom: 15, bounds: [4.75, 52.3, 5.02, 52.43] },
      live: true, ok: true,
    },
    { id: 'kadaster-1965', year: 1965, kind: 'kadaster', name: { nl: 'kaart van 1965', en: 'map of 1965' }, credit: 'Kadaster', live: false, ok: true },
    { id: 'pw-1985', year: 1985, kind: 'city', name: { nl: 'kaart van 1985', en: 'map of 1985' }, credit: 'Dienst Openbare Werken', under: 'kadaster-1965', live: true, ok: true },
    { id: 'today', year: 2000, kind: 'today', name: { nl: 'kaart van nu', en: "today's map" }, credit: 'OpenStreetMap', live: true, ok: true },
  ],
  buildings: {
    tiles: ['/data/tiles/buildings/{z}/{x}/{y}.pbf'], minzoom: 10, maxzoom: 15, layer: 'b',
    sheets: ['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909', 'pw-1943', 'pw-1985'],
  },
};

describe('the shape of maps.json', () => {
  it('fits a file with the ten maps and the buildings', () => {
    expect(example.maps).toHaveLength(10);
    expect(example.maps.map((m) => m.year)).toEqual([...example.maps.map((m) => m.year)].sort((a, b) => a - b));
    expect(example.maps.at(-1)?.id).toBe('today');
    // Read back from text, as the app gets it.
    const read: MapsFile = JSON.parse(JSON.stringify(example));
    expect(read).toEqual(example);
  });

  it('knows exactly these ten maps', () => {
    expectTypeOf<MapEntry['id']>().toEqualTypeOf<
      'berckenrode-1625' | 'debroen-1724' | 'kadaster-1815' | 'kadaster-1850' | 'loman-1876' | 'pw-1909' | 'pw-1943' | 'kadaster-1965' | 'pw-1985' | 'today'
    >();
    expectTypeOf<MapEntry['kind']>().toEqualTypeOf<'city' | 'kadaster' | 'today'>();
    expectTypeOf<MapEntry['under']>().toEqualTypeOf<MapEntry['id'] | undefined>();
  });

  it('asks for id, year, kind, both names, credit, live and ok, and leaves the rest optional', () => {
    const smallest: MapEntry = { id: 'today', year: 2000, kind: 'today', name: { nl: 'kaart van nu', en: "today's map" }, credit: '', live: true, ok: true };
    expect(Object.keys(smallest).sort()).toEqual(['credit', 'id', 'kind', 'live', 'name', 'ok', 'year']);
    // @ts-expect-error a map needs a name in both languages
    const oneName: MapEntry = { ...smallest, name: { nl: 'kaart van nu' } };
    // @ts-expect-error an unknown map id
    const unknown: MapEntry = { ...smallest, id: 'kadaster-1900' };
    // @ts-expect-error the box is four numbers: west, south, east, north
    const shortBox: MapEntry = { ...smallest, bounds: [4.7, 52.3, 5.1] };
    expect([oneName, unknown, shortBox]).toHaveLength(3);
  });

  it('lets a file leave the buildings out, and names their layer b', () => {
    const without: MapsFile = { maps: [] };
    expect(without.buildings).toBeUndefined();
    expectTypeOf<NonNullable<MapsFile['buildings']>['layer']>().toEqualTypeOf<'b'>();
    expectTypeOf<NonNullable<MapsFile['buildings']>['sheets']>().toEqualTypeOf<MapEntry['id'][]>();
    expectTypeOf<NonNullable<MapEntry['frame']>>().toEqualTypeOf<{ tiles: string[]; minzoom: number; maxzoom: number; bounds: [number, number, number, number] }>();
  });
});
