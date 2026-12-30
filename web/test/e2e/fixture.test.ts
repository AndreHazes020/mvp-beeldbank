// @vitest-environment node
//
// The made-up data of the browser checks (e2e/make-fixture.mjs), read through the app's own
// loaders: the fixture is only useful when every loader takes it and the numbers agree.
//
// This file is type-checked with the app, which knows nothing of Node: the fixture's own
// helper reads the files, so no Node module is imported here.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HOME, IMAGES, makeFixtureInTemp, STREETS } from '../../e2e/make-fixture.mjs';
import {
  cellsCovering,
  loadAppManifest,
  loadAreaPage,
  loadAreas,
  loadCell,
  loadCellIndex,
  loadHoods,
  loadImage,
  loadIndexManifest,
  loadMaps,
  loadPrices,
  loadSettings,
  loadSpots,
  loadStreetLines,
  loadStreetPage,
  loadStreets,
  loadStreetsAll,
  loadTimeline,
  resetLoaders,
} from '../../src/data/loaders.ts';
import { DEFAULT_SETTINGS } from '../../src/data/settings.ts';
import { bboxAround, distanceM } from '../../src/logic/geo.ts';
import { chooseMap } from '../../src/logic/map-chooser.ts';
import { countInPeriod, decadeCounts } from '../../src/logic/period.ts';
import { growRadius, placesOf } from '../../src/logic/places.ts';
import type { Place } from '../../src/store/types.ts';

let made: ReturnType<typeof makeFixtureInTemp>;

const ALL = { saleOnly: false, photosOnly: false };

beforeAll(() => {
  made = makeFixtureInTemp();
  // The app asks for /data/...: answer from the folder, 404 for a file that is not there.
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const path = new URL(String(input instanceof Request ? input.url : input), 'http://app.test').pathname;
    const bytes = path.startsWith('/data/') ? made.read(path.slice('/data/'.length)) : undefined;
    return bytes === undefined ? new Response('not found', { status: 404 }) : new Response(bytes);
  });
  resetLoaders();
});

afterAll(() => {
  vi.unstubAllGlobals();
  resetLoaders();
  made.remove();
});

describe('the fixture', () => {
  it('writes the same bytes every time', () => {
    const again = makeFixtureInTemp();
    try {
      for (const file of ['app/timeline.bin', 'index/streets.json', 'index/street/11.json', 'maps.json', 'tiles/pw-1909/tile.png', 'app/manifest.json']) {
        const first = made.read(file);
        const second = again.read(file);
        expect(first, file).toBeDefined();
        expect(second !== undefined && first !== undefined && second.length === first.length && second.every((byte, i) => byte === first[i]), file).toBe(true);
      }
      expect(again.read('index/street/999999.json')).toBeUndefined();
    } finally {
      again.remove();
    }
  });

  it('is read by every loader of the app', async () => {
    expect((await loadIndexManifest()).counts.images).toBe(IMAGES.length);
    expect(Object.keys(await loadAppManifest()).length).toBeGreaterThan(0);
    expect((await loadStreets()).map((s) => s.id)).toEqual([11, 12, 13, 15, 16]);
    expect((await loadAreas()).map((a) => a.slug)).toEqual(['jordaan']);
    expect((await loadStreetsAll()).length).toBe(STREETS.length);
    expect((await loadStreetLines()).size).toBe(STREETS.length);
    expect((await loadSpots()).length).toBe(3);
    expect((await loadHoods()).features.length).toBe(3);
    expect((await loadCellIndex()).length).toBeGreaterThan(0);
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
    expect((await loadPrices()).sizes['20x30']).toEqual({ mat: 100, plain: 90 });
  });

  it('has the ten maps, and the chooser picks from them as from the real list', async () => {
    const file = await loadMaps();
    expect(file.maps.map((m) => m.id)).toEqual(['berckenrode-1625', 'debroen-1724', 'kadaster-1815', 'kadaster-1850', 'loman-1876', 'pw-1909', 'pw-1943', 'kadaster-1965', 'pw-1985', 'today']);
    expect(chooseMap(file.maps, { from: 1900, to: 1925 }).id).toBe('pw-1909');
    expect(chooseMap(file.maps, { from: 1975, to: 2000 }).id).toBe('today');
  });

  it('holds every image once by its id, the same as in the lists', async () => {
    const pages = new Map<string, unknown>();
    for (const street of await loadStreets()) for (const image of await loadStreetPage(street.id, 1)) pages.set(image.id, image);
    for (const area of await loadAreas()) for (const image of await loadAreaPage(area.id, 1)) pages.set(image.id, image);
    expect(pages.size).toBe(IMAGES.length);
    for (const image of IMAGES) {
      expect(await loadImage(image.id), image.id).toEqual(image);
      expect(pages.get(image.id), image.id).toEqual(image);
    }
    expect(await loadImage('saa:not-there')).toBeUndefined();
  });

  it('carries the example of design rule 6: 40, 120 and 200 m on the street, 90 m on another', async () => {
    const at = (title: string): [number, number] => IMAGES.find((image) => image.t.startsWith(title))?.p ?? [0, 0];
    expect(Math.abs(distanceM(HOME, at('Markt op de Lindengracht')) - 40)).toBeLessThan(1.5);
    expect(Math.abs(distanceM(HOME, at('Lindengracht 131')) - 120)).toBeLessThan(1.5);
    expect(Math.abs(distanceM(HOME, at('Lindengracht 165')) - 200)).toBeLessThan(1.5);
    expect(Math.abs(distanceM(HOME, at('Brouwersgracht 204')) - 90)).toBeLessThan(1.5);

    const cells = await loadCellIndex();
    const near: string[] = [];
    for (const [z, x, y] of cellsCovering(cells, bboxAround(HOME, 150))) {
      for (const image of await loadCell(z, x, y)) if (distanceM(HOME, image.p) <= 150) near.push(image.id);
    }
    expect(near.length).toBe(12);
  });

  it('has a timeline that counts what the lists hold', async () => {
    const timeline = await loadTimeline();
    expect(timeline.nPlaces).toBe(made.places);
    // One street-level image lies on two streets: it is stored under both and counted once.
    expect(timeline.nImages).toBe(IMAGES.length + 1);
    const everywhere = placesOf(timeline, null, 150, {}).all;
    const count = countInPeriod(timeline, everywhere, null, ALL, DEFAULT_SETTINGS, { primaryOnly: true });
    expect(count.all).toBe(IMAGES.length);
    expect(count.sale).toBe(IMAGES.filter((image) => image.fs).length);

    const home: Place = { type: 'address', label: 'Lindengracht 93', lon: HOME[0], lat: HOME[1], streetSlug: 'lindengracht-11' };
    const places = placesOf(timeline, home, 150, { streetId: 11 });
    const onStreet = IMAGES.filter((image) => image.st?.[0] === 11 || image.st?.includes(11));
    const nearOther = IMAGES.filter((image) => image.pr === 'a' && image.st?.[0] === 12);
    expect(countInPeriod(timeline, places.all, null, ALL, DEFAULT_SETTINGS).all).toBe(onStreet.length + nearOther.length);
    expect(countInPeriod(timeline, places.near, null, ALL, DEFAULT_SETTINGS).all).toBe(12);
    expect(growRadius(timeline, home, { streetId: 11 })).toBe(150);

    // The long gap between the prints and the first photos shows as empty decades.
    const decades = decadeCounts(timeline, everywhere, ALL, { primaryOnly: true });
    expect(decades.get(1890)).toBeGreaterThan(0);
    expect(decades.get(1820) ?? 0).toBe(0);
  });
});
