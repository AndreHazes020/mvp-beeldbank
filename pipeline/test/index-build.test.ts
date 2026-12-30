import fsp from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { makeStreetIndex, type Street } from '../src/geo/streets.ts';
import {
  CELL_LIMIT,
  CELL_MAX_ZOOM,
  CELL_MIN_ZOOM,
  PAGE_SIZE,
  buildIndex,
  loadStreetPlaces,
  runIndex,
  stages,
  streetIdOf,
  streetPlaceFrom,
  summaryLines,
  writeIndex,
  type IndexArea,
  type IndexCell,
  type IndexImage,
  type IndexManifest,
  type IndexOptions,
  type IndexPoint,
  type IndexStreet,
} from '../src/index-build.ts';
import { openJsonlWriter } from '../src/lib/files.ts';
import { lonLatToTile } from '../src/lib/geo.ts';
import { seededRandom } from '../src/lib/rng.ts';
import { makeAddressBook, placeRecord, type PlaceContext } from '../src/place/placement.ts';
import type { ImageRecord, PlacedImage, Placement } from '../src/schema.ts';

// ---------------------------------------------------------------------------------------------
// Hand-made streets and images

const URI = {
  keizersgracht: 'https://adamlink.nl/geo/street/keizersgracht/2190',
  dam: 'https://adamlink.nl/geo/street/dam/902',
  kalverstraat: 'https://adamlink.nl/geo/street/kalverstraat/2158',
  /** A street the list draws as one point. */
  beursplein: 'https://adamlink.nl/geo/street/beursplein/416',
  /** A street the list has no shape for at all. */
  achterom: 'https://adamlink.nl/geo/street/achterom/7',
  /** A street no image is on. */
  leeg: 'https://adamlink.nl/geo/street/lege-steeg/5000',
};

const STREETS: Street[] = [
  {
    uri: URI.keizersgracht,
    name: 'Keizersgracht',
    altNames: ['Keysersgraft'],
    since: 1612,
    lines: [
      [
        [4.88701234567, 52.36501234567],
        [4.8870123461, 52.3650123461], // the same position once rounded
        [4.88801234, 52.36601234],
      ],
      [
        [4.889, 52.367],
        [4.89, 52.368],
      ],
    ],
  },
  { uri: URI.dam, name: 'Dam', altNames: [], lines: [[[4.8925, 52.373], [4.8935, 52.3732]]] },
  { uri: URI.kalverstraat, name: 'Kalverstraat', altNames: [], since: 1393, until: 2030, lines: [[[4.8918, 52.3722], [4.8915, 52.3695]]] },
  { uri: URI.beursplein, name: 'Beursplein', altNames: [], lines: [], point: [4.89612345678, 52.37412345678] },
  { uri: URI.achterom, name: 'Achterom', altNames: [], lines: [] },
  { uri: URI.leeg, name: 'Lege Steeg', altNames: [], lines: [[[4.9, 52.37], [4.901, 52.371]]] },
];
const streets = makeStreetIndex(STREETS);

const K467: [number, number] = [4.8870536, 52.3659280];
const DAM: [number, number] = [4.8932, 52.3731];

function address(p: [number, number], streetUris: string[] = [], extra: Partial<Placement> = {}): Placement {
  return { precision: 'address', method: 'hisgis', lon: p[0], lat: p[1], streetUris, ...extra };
}
function onStreet(p: [number, number], streetUris: string[]): Placement {
  return { precision: 'street', method: 'street', lon: p[0], lat: p[1], streetUris };
}
function inArea(key: string | undefined, name: string | undefined, p: [number, number], streetUris: string[] = []): Placement {
  return { precision: 'area', method: 'area', lon: p[0], lat: p[1], streetUris, areaKey: key, areaName: name };
}

let serial = 0;
/** An image that is on the map and for sale, unless told otherwise. */
function image(o: Partial<PlacedImage> = {}): PlacedImage {
  serial++;
  const sourceId = o.sourceId ?? String(900000 + serial);
  const source = o.source ?? 'rijksmuseum';
  return {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    kind: 'photo',
    title: `Gezicht ${sourceId}`,
    makers: [],
    yearFrom: 1900,
    yearTo: 1900,
    rightsRaw: 'https://creativecommons.org/publicdomain/mark/1.0/',
    rightsOpen: true,
    credit: 'Rijksmuseum',
    thumbUrl: `https://iiif.example.org/${sourceId}/full/400,/0/default.jpg`,
    printUrl: `https://iiif.example.org/${sourceId}/full/max/0/default.jpg`,
    width: 5000,
    height: 4000,
    placeHints: [{ type: 'text', field: 'title', text: 'not part of the index' }],
    placement: address(K467, [URI.keizersgracht]),
    onMap: true,
    group: 1,
    forSale: true,
    saleBlockedBy: [],
    sensitive: false,
    sizes: ['20x30', '30x40'],
    frameKind: 'photo',
    ...o,
  };
}

/** An archive record without a picture of its own: group 3, not for sale. */
function archiveRecord(o: Partial<PlacedImage> = {}): PlacedImage {
  return image({
    source: 'saa',
    rightsRaw: 'Stadsarchief Amsterdam',
    rightsOpen: false,
    credit: 'Stadsarchief Amsterdam',
    thumbUrl: undefined,
    printUrl: undefined,
    width: undefined,
    height: undefined,
    group: 3,
    forSale: false,
    saleBlockedBy: ['not-open'],
    sizes: [],
    ...o,
  });
}

// ---------------------------------------------------------------------------------------------
// Reading what was built

interface Built {
  files: Map<string, string>;
  manifest: IndexManifest;
  json<T>(path: string): T;
  /** Every page of one street, area or cell, in order. */
  pages(base: string): IndexImage[][];
  ids(base: string): string[];
  streets: IndexStreet[];
  areas: IndexArea[];
  points: IndexPoint[];
  cells: IndexCell[];
}

async function build(images: PlacedImage[], opts: IndexOptions = { archivePictures: false }): Promise<Built> {
  const files = new Map<string, string>();
  const manifest = await buildIndex(images, streets, opts, (path, text) => {
    if (files.has(path)) throw new Error(`${path} was written twice`);
    files.set(path, text);
  });
  const json = <T>(path: string): T => {
    const text = files.get(path);
    if (text === undefined) throw new Error(`${path} was not written; there are: ${[...files.keys()].slice(0, 30).join(', ')}`);
    return JSON.parse(text) as T;
  };
  const pages = (base: string): IndexImage[][] => {
    const all: IndexImage[][] = [];
    for (let page = 1; files.has(pageName(base, page)); page++) all.push(json<IndexImage[]>(pageName(base, page)));
    return all;
  };
  return {
    files,
    manifest,
    json,
    pages,
    ids: (base) => pages(base).flat().map((i) => i.id),
    streets: json<IndexStreet[]>('streets.json'),
    areas: json<IndexArea[]>('areas.json'),
    points: json<IndexPoint[]>('points.json'),
    cells: json<IndexCell[]>('cells.json'),
  };
}

function pageName(base: string, page: number): string {
  return page === 1 ? `${base}.json` : `${base}.${page}.json`;
}

const streetFile = (uri: string): string => `street/${streetIdOf(uri)}`;
const cellFile = (c: IndexCell): string => `cells/${c[0]}/${c[1]}/${c[2]}`;

/** Edges of a map tile, in degrees. */
function tileBox(z: number, x: number, y: number): { west: number; east: number; north: number; south: number } {
  const n = 2 ** z;
  const lat = (row: number): number => (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n))) * 180) / Math.PI;
  return { west: (x / n) * 360 - 180, east: ((x + 1) / n) * 360 - 180, north: lat(y), south: lat(y + 1) };
}

/** `count` positions inside the tile, away from its edges, the same on every run. */
function positionsIn(z: number, x: number, y: number, count: number, seed: number): [number, number][] {
  const box = tileBox(z, x, y);
  const random = seededRandom(seed);
  const out: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    out.push([box.west + (box.east - box.west) * (0.05 + 0.9 * random()), box.south + (box.north - box.south) * (0.05 + 0.9 * random())]);
  }
  return out;
}

function shuffled<T>(items: T[], seed: number): T[] {
  const random = seededRandom(seed);
  const pool = items.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

// ---------------------------------------------------------------------------------------------

describe('the limits', () => {
  it('are the ones of the plan', () => {
    expect(PAGE_SIZE).toBe(1000);
    expect(CELL_LIMIT).toBe(1500);
    expect(CELL_MIN_ZOOM).toBe(14);
    expect(CELL_MAX_ZOOM).toBe(17);
  });

  it('offers the stage "index"', () => {
    expect(Object.keys(stages)).toEqual(['index']);
    expect(typeof stages.index).toBe('function');
  });
});

describe('streetIdOf', () => {
  it('is the number at the end of the street address, so it stays the same from run to run', () => {
    expect(streetIdOf('https://adamlink.nl/geo/street/keizersgracht/2190')).toBe(2190);
    expect(streetIdOf('https://adamlink.nl/geo/street/aaf-bouberstraat/4')).toBe(4);
  });

  it('is nothing for an address without such a number', () => {
    expect(streetIdOf('https://adamlink.nl/geo/street/keizersgracht')).toBeUndefined();
    expect(streetIdOf('https://adamlink.nl/geo/street/keizersgracht/0')).toBeUndefined();
    expect(streetIdOf('https://adamlink.nl/geo/street/keizersgracht/21x')).toBeUndefined();
    expect(streetIdOf('')).toBeUndefined();
  });

  it('refuses a street list in which two streets would get the same number', async () => {
    const twice = makeStreetIndex([
      { uri: 'https://adamlink.nl/geo/street/a/12', name: 'A', altNames: [], lines: [] },
      { uri: 'https://adamlink.nl/geo/street/b/12', name: 'B', altNames: [], lines: [] },
    ]);
    await expect(buildIndex([], twice, { archivePictures: false }, () => {})).rejects.toThrow(/12/);
  });

  it('refuses a street list with an address that has no number', async () => {
    const odd = makeStreetIndex([{ uri: 'https://example.org/street/a', name: 'A', altNames: [], lines: [] }]);
    await expect(buildIndex([], odd, { archivePictures: false }, () => {})).rejects.toThrow(/example\.org\/street\/a/);
  });
});

describe('one image in the files', () => {
  it('carries the short field names of the plan and leaves out what is absent', async () => {
    const olie = archiveRecord({
      sourceId: '010005000555',
      title: 'Keizersgracht 467',
      description: 'A long description that is not part of the index',
      makers: ['Jacob Olie'],
      makerDeathYear: 1905,
      yearFrom: 1894,
      yearTo: 1896,
      dateText: '1894-01-01/1896-12-31',
      rightsRaw: 'Auteursrechtvrij',
      rightsOpen: true,
      licenseShort: 'CC0',
      recordUrl: 'http://beeldbank.amsterdam.nl/afbeelding/010005000555',
      archiveImageNumber: '010005000555',
      archiveUuid: '696f352c-af02-8143-66c0-faeac638c8e6',
      placement: address(K467, [URI.keizersgracht], { houseNumber: '467', pointCount: 1, spreadM: 0 }),
      group: 2,
    });
    const b = await build([olie]);
    expect(b.pages(streetFile(URI.keizersgracht))).toEqual([
      [
        {
          id: 'saa:010005000555',
          s: 'saa',
          k: 'photo',
          fk: 'photo',
          t: 'Keizersgracht 467',
          m: ['Jacob Olie'],
          y: [1894, 1896],
          p: [4.88705, 52.36593],
          pr: 'a',
          st: [2190],
          g: 2,
          fs: false,
          sn: false,
          c: 'Stadsarchief Amsterdam',
          u: 'http://beeldbank.amsterdam.nl/afbeelding/010005000555',
          an: '010005000555',
          au: '696f352c-af02-8143-66c0-faeac638c8e6',
        },
      ],
    ]);
  });

  it('carries picture, print file, pixel size and sizes of an image for sale', async () => {
    const r = image({ sourceId: '200100872', kind: 'drawing', frameKind: 'drawing', sensitive: true, recordUrl: 'https://id.rijksmuseum.nl/200100872' });
    const b = await build([r]);
    const [entry] = b.pages(streetFile(URI.keizersgracht))[0];
    expect(entry).toEqual({
      id: 'rijksmuseum:200100872',
      s: 'rijksmuseum',
      k: 'drawing',
      fk: 'drawing',
      t: 'Gezicht 200100872',
      y: [1900, 1900],
      p: [4.88705, 52.36593],
      pr: 'a',
      st: [2190],
      g: 1,
      fs: true,
      sz: ['20x30', '30x40'],
      sn: true,
      th: 'https://iiif.example.org/200100872/full/400,/0/default.jpg',
      pu: 'https://iiif.example.org/200100872/full/max/0/default.jpg',
      w: 5000,
      h: 4000,
      c: 'Rijksmuseum',
      u: 'https://id.rijksmuseum.nl/200100872',
    });
  });

  it('writes the same entry in the cell as in the street file', async () => {
    const b = await build([image()]);
    expect(b.cells).toHaveLength(1);
    expect(b.pages(cellFile(b.cells[0]))).toEqual(b.pages(streetFile(URI.keizersgracht)));
  });

  it('uses the one known year for both ends', async () => {
    const b = await build([image({ sourceId: 'a', yearFrom: 1880, yearTo: undefined }), image({ sourceId: 'b', yearFrom: undefined, yearTo: 1925 })]);
    const byId = new Map(b.pages(streetFile(URI.keizersgracht))[0].map((i) => [i.id, i.y]));
    expect(byId.get('rijksmuseum:a')).toEqual([1880, 1880]);
    expect(byId.get('rijksmuseum:b')).toEqual([1925, 1925]);
  });

  it('writes the earlier year first, also when the record has them the other way round', async () => {
    const b = await build([image({ sourceId: 'turned', yearFrom: 1925, yearTo: 1900 })]);
    expect(b.pages(streetFile(URI.keizersgracht))[0][0].y).toEqual([1900, 1925]);
    expect(b.points).toEqual([[4.88705, 52.36593, 1, 1, 1, 1900, 1925]]);
    expect(b.streets[0].decades).toEqual({ '1900': 1, '1910': 1, '1920': 1 });
  });

  it('leaves out a small picture whose address is not https', async () => {
    const b = await build([
      image({ sourceId: 'plain', thumbUrl: 'http://images.example.org/542_3.JPG' }),
      image({ sourceId: 'safe', thumbUrl: 'https://images.example.org/542_3.JPG' }),
      image({ sourceId: 'odd', thumbUrl: 'HTTPS://images.example.org/x.jpg' }),
      image({ sourceId: 'none', thumbUrl: undefined }),
    ]);
    const byId = new Map(b.pages(streetFile(URI.keizersgracht))[0].map((i) => [i.id, i]));
    expect(byId.get('rijksmuseum:plain')).not.toHaveProperty('th');
    expect(byId.get('rijksmuseum:safe')!.th).toBe('https://images.example.org/542_3.JPG');
    expect(byId.get('rijksmuseum:odd')!.th).toBe('HTTPS://images.example.org/x.jpg');
    expect(byId.get('rijksmuseum:none')).not.toHaveProperty('th');
    // The print file is not loaded by the visitor's browser: it stays as the record has it.
    expect(byId.get('rijksmuseum:plain')!.pu).toBe('https://iiif.example.org/plain/full/max/0/default.jpg');
    // "With a picture" means a small picture the browser can load. A print file alone is not one.
    expect(b.points).toEqual([[4.88705, 52.36593, 4, 4, 2, 1900, 1900]]);
    expect(b.manifest.counts.withPicture).toBe(2);
  });

  it('gives no picture address for an image of group 3, which shows as a line of text only', async () => {
    const inCopyright = image({
      sourceId: 'inc',
      rightsRaw: 'https://rightsstatements.org/vocab/InC/1.0/',
      rightsOpen: false,
      group: 3,
      forSale: false,
      saleBlockedBy: ['not-open'],
    });
    const b = await build([inCopyright]);
    const [entry] = b.pages(streetFile(URI.keizersgracht))[0];
    expect(entry.g).toBe(3);
    // The sizes say how large the print file can be printed: without that file they say nothing.
    for (const key of ['th', 'pu', 'w', 'h', 'sz']) expect(entry).not.toHaveProperty(key);
    expect(b.points).toEqual([[4.88705, 52.36593, 1, 0, 0, 1900, 1900]]);
  });
});

describe('images that are not on the map', () => {
  it('are nowhere', async () => {
    const hidden = [
      image({ sourceId: 'HIDDEN-undated', onMap: false, yearFrom: undefined, yearTo: undefined }),
      image({ sourceId: 'HIDDEN-unplaced', onMap: false, placement: undefined }),
      image({ sourceId: 'HIDDEN-street', onMap: false, placement: onStreet(DAM, [URI.dam]) }),
      image({ sourceId: 'HIDDEN-area', onMap: false, placement: inArea('wd:Q1', 'Het IJ', [4.9, 52.38]) }),
    ];
    const b = await build([...hidden, image({ sourceId: 'shown' })]);
    for (const [path, text] of b.files) expect(text, path).not.toContain('HIDDEN');
    expect(b.streets.map((s) => s.name)).toEqual(['Keizersgracht']);
    expect(b.areas).toEqual([]);
    expect(b.points).toHaveLength(1);
    expect(b.manifest.counts).toMatchObject({ read: 5, notOnMap: 4, images: 1 });
  });

  it('gives empty lists, and no detail files, when nothing is on the map', async () => {
    const b = await build([image({ onMap: false })]);
    expect(b.streets).toEqual([]);
    expect(b.areas).toEqual([]);
    expect(b.points).toEqual([]);
    expect(b.cells).toEqual([]);
    expect(b.json<{ type: string; features: unknown[] }>('streets.geojson')).toEqual({ type: 'FeatureCollection', features: [] });
    expect([...b.files.keys()].sort()).toEqual(['areas.json', 'cells.json', 'manifest.json', 'points.json', 'streets.geojson', 'streets.json']);
  });

  it('counts and leaves out a record that says it is on the map but has no place or no year', async () => {
    const b = await build([
      image({ sourceId: 'BROKEN-place', placement: undefined }),
      image({ sourceId: 'BROKEN-position', placement: address([Number.NaN, 52.37], [URI.dam]) }),
      image({ sourceId: 'BROKEN-precision', placement: { ...address(DAM, [URI.dam]), precision: 'toString' as 'address' } }),
      image({ sourceId: 'BROKEN-year', yearFrom: undefined, yearTo: undefined }),
      image({ sourceId: 'fine' }),
    ]);
    for (const [path, text] of b.files) expect(text, path).not.toContain('BROKEN');
    expect(b.manifest.problems).toMatchObject({ onMapWithoutPlace: 3, onMapWithoutYear: 1 });
    expect(b.manifest.counts).toMatchObject({ read: 5, images: 1 });
  });

  it('keeps the first of two records with one id and counts the other', async () => {
    const b = await build([image({ sourceId: 'same', title: 'First' }), image({ sourceId: 'same', title: 'Second' })]);
    expect(b.pages(streetFile(URI.keizersgracht))[0].map((i) => i.t)).toEqual(['First']);
    expect(b.manifest.problems.duplicateIds).toBe(1);
    expect(b.manifest.counts.images).toBe(1);
  });
});

describe('street files', () => {
  it('puts an image that is linked to two streets in both street files', async () => {
    const corner = image({ sourceId: 'corner', placement: address(DAM, [URI.dam, URI.kalverstraat]) });
    const view = archiveRecord({ sourceId: 'view', placement: onStreet([4.8930012, 52.3731049], [URI.kalverstraat, URI.dam]) });
    const b = await build([corner, view]);
    expect(b.ids(streetFile(URI.dam)).sort()).toEqual(['rijksmuseum:corner', 'saa:view']);
    expect(b.ids(streetFile(URI.kalverstraat)).sort()).toEqual(['rijksmuseum:corner', 'saa:view']);
    const entries = b.pages(streetFile(URI.dam))[0];
    expect(entries.find((i) => i.id === 'rijksmuseum:corner')).toMatchObject({ pr: 'a', st: [902, 2158] });
    // The street the image is shown on comes first, as in the record.
    expect(entries.find((i) => i.id === 'saa:view')).toMatchObject({ pr: 's', st: [2158, 902], p: [4.893, 52.3731] });
    expect(b.streets.map((s) => [s.id, s.n])).toEqual([
      [902, 2],
      [2158, 2],
    ]);
  });

  it('writes an image once in the file of a street that its record names twice', async () => {
    const b = await build([
      image({ sourceId: 'pin', placement: address(DAM, [URI.dam, URI.kalverstraat, URI.dam]) }),
      archiveRecord({ sourceId: 'view', placement: onStreet(DAM, [URI.dam, URI.dam]) }),
    ]);
    expect(b.ids(streetFile(URI.dam)).sort()).toEqual(['rijksmuseum:pin', 'saa:view']);
    expect(b.pages(streetFile(URI.dam))[0].find((i) => i.id === 'rijksmuseum:pin')!.st).toEqual([902, 2158]);
    expect(b.pages(streetFile(URI.dam))[0].find((i) => i.id === 'saa:view')!.st).toEqual([902]);
    expect(b.streets.map((s) => [s.id, s.n, s.streetLevel])).toEqual([
      [902, 2, 1],
      [2158, 1, 0],
    ]);
    expect(b.manifest.parts['street/'].entries).toBe(3);
  });

  it('holds the address pins on the street and the street-level images, but only address pins are in cells and points', async () => {
    const pin = image({ sourceId: 'pin', placement: address(DAM, [URI.dam]) });
    const view = image({ sourceId: 'view', placement: onStreet(DAM, [URI.dam]) });
    const b = await build([pin, view]);
    expect(b.ids(streetFile(URI.dam)).sort()).toEqual(['rijksmuseum:pin', 'rijksmuseum:view']);
    expect(b.cells.map((c) => c[3])).toEqual([1]);
    expect(b.ids(cellFile(b.cells[0]))).toEqual(['rijksmuseum:pin']);
    expect(b.points).toEqual([[4.8932, 52.3731, 1, 1, 1, 1900, 1900]]);
  });

  it('cuts a street of 2,300 images into three pages', async () => {
    const many: PlacedImage[] = [];
    for (let i = 0; i < 2300; i++) many.push(archiveRecord({ sourceId: `k${String(i).padStart(4, '0')}`, yearFrom: 1850 + (i % 100), yearTo: 1850 + (i % 100), placement: onStreet(DAM, [URI.kalverstraat]) }));
    const b = await build(many);
    const pages = b.pages('street/2158');
    expect(pages.map((p) => p.length)).toEqual([1000, 1000, 300]);
    expect([...b.files.keys()].filter((f) => f.startsWith('street/')).sort()).toEqual(['street/2158.2.json', 'street/2158.3.json', 'street/2158.json']);
    expect(new Set(pages.flat().map((i) => i.id)).size).toBe(2300);
    // The pages follow each other in the one sorted order.
    const years = pages.flat().map((i) => i.y[0]);
    expect(years).toEqual([...years].sort((a, b) => a - b));
    expect(b.streets).toMatchObject([{ id: 2158, n: 2300 }]);
  });

  it('writes one page for exactly 1,000 images', async () => {
    const many: PlacedImage[] = [];
    for (let i = 0; i < 1000; i++) many.push(archiveRecord({ placement: onStreet(DAM, [URI.dam]) }));
    const b = await build(many);
    expect(b.pages('street/902').map((p) => p.length)).toEqual([1000]);
    expect(b.files.has('street/902.2.json')).toBe(false);
  });

  it('skips a street address that is not in the street list, and counts it', async () => {
    const unknown = 'https://adamlink.nl/geo/street/weg/9999';
    const b = await build([
      image({ sourceId: 'pin', placement: address(DAM, [unknown, URI.dam]) }),
      image({ sourceId: 'LOST', placement: onStreet(DAM, [unknown]) }),
    ]);
    expect(b.pages(streetFile(URI.dam))[0]).toMatchObject([{ id: 'rijksmuseum:pin', st: [902] }]);
    expect(b.files.has('street/9999.json')).toBe(false);
    // A street-level image can only be shown on its street: without one it is left out.
    for (const [path, text] of b.files) expect(text, path).not.toContain('LOST');
    expect(b.manifest.problems).toMatchObject({ unknownStreetLinks: 2, streetImagesWithoutStreet: 1 });
    expect(b.manifest.counts.images).toBe(1);
  });

  it('keeps an address pin that has no street at all', async () => {
    const b = await build([image({ sourceId: 'free', placement: address(DAM, []) })]);
    expect(b.streets).toEqual([]);
    expect(b.points).toHaveLength(1);
    const [entry] = b.pages(cellFile(b.cells[0]))[0];
    expect(entry.id).toBe('rijksmuseum:free');
    expect(entry).not.toHaveProperty('st');
  });
});

describe('the order of images in a file', () => {
  it('is: for sale, then group 1, group 2, group 3, and within those the oldest first', async () => {
    const at = (o: Partial<PlacedImage>): PlacedImage => image({ placement: address(DAM, [URI.dam]), ...o });
    const list = [
      at({ sourceId: 'g3-1880', group: 3, forSale: false, yearFrom: 1880, yearTo: 1880 }),
      at({ sourceId: 'g2-1700', group: 2, forSale: false, yearFrom: 1700, yearTo: 1700 }),
      at({ sourceId: 'g1-shown-1650', group: 1, forSale: false, yearFrom: 1650, yearTo: 1650 }),
      at({ sourceId: 'sale-1920', yearFrom: 1920, yearTo: 1920 }),
      at({ sourceId: 'sale-1890-1899', yearFrom: 1890, yearTo: 1899 }),
      at({ sourceId: 'sale-1890-1891', yearFrom: 1890, yearTo: 1891 }),
      at({ sourceId: 'g2-1600', group: 2, forSale: false, yearFrom: 1600, yearTo: 1600 }),
      at({ sourceId: 'g3-1500', group: 3, forSale: false, yearFrom: 1500, yearTo: 1500 }),
      at({ sourceId: 'sale-1920-b', yearFrom: 1920, yearTo: 1920 }),
      // The same first year: the shorter span first, whatever the ids are.
      at({ sourceId: 'sale-1905-a-long', yearFrom: 1905, yearTo: 1915 }),
      at({ sourceId: 'sale-1905-z-short', yearFrom: 1905, yearTo: 1906 }),
    ];
    const expected = [
      'rijksmuseum:sale-1890-1891',
      'rijksmuseum:sale-1890-1899',
      'rijksmuseum:sale-1905-z-short',
      'rijksmuseum:sale-1905-a-long',
      'rijksmuseum:sale-1920',
      'rijksmuseum:sale-1920-b',
      'rijksmuseum:g1-shown-1650',
      'rijksmuseum:g2-1600',
      'rijksmuseum:g2-1700',
      'rijksmuseum:g3-1500',
      'rijksmuseum:g3-1880',
    ];
    for (const seed of [1, 2, 3]) {
      const b = await build(shuffled(list, seed));
      expect(b.ids(streetFile(URI.dam))).toEqual(expected);
      expect(b.ids(cellFile(b.cells[0]))).toEqual(expected);
    }
  });

  it('is the same in an area file', async () => {
    const ij = (o: Partial<PlacedImage>): PlacedImage => image({ placement: inArea('wd:Q1', 'Het IJ', [4.9, 52.38]), ...o });
    const b = await build([
      ij({ sourceId: 'g3', group: 3, forSale: false, yearFrom: 1600, yearTo: 1600 }),
      ij({ sourceId: 'sale-1900' }),
      ij({ sourceId: 'sale-1850', yearFrom: 1850, yearTo: 1850 }),
    ]);
    expect(b.ids('area/1')).toEqual(['rijksmuseum:sale-1850', 'rijksmuseum:sale-1900', 'rijksmuseum:g3']);
  });
});

describe('streets.json', () => {
  it('lists the streets with at least one image, with their years, counts and decades', async () => {
    const b = await build([
      image({ sourceId: 'a', yearFrom: 1894, yearTo: 1894, placement: address(K467, [URI.keizersgracht]) }),
      archiveRecord({ sourceId: 'b', yearFrom: 1898, yearTo: 1903, placement: onStreet(K467, [URI.keizersgracht]) }),
      archiveRecord({ sourceId: 'c', yearFrom: 1650, yearTo: 1650, placement: onStreet(DAM, [URI.kalverstraat]) }),
    ]);
    expect(b.streets).toEqual([
      { id: 2158, uri: URI.kalverstraat, name: 'Kalverstraat', since: 1393, until: 2030, n: 1, streetLevel: 1, sale: 0, decades: { '1650': 1 } },
      // An image counts in every decade its years touch: that is when it shows on the time bar.
      { id: 2190, uri: URI.keizersgracht, name: 'Keizersgracht', since: 1612, n: 2, streetLevel: 1, sale: 1, decades: { '1890': 2, '1900': 1 } },
    ]);
    expect(b.streets.some((s) => s.name === 'Lege Steeg')).toBe(false);
  });

  it('says how many street-level images are shown on the street first: those are behind the marker of the street', async () => {
    const b = await build([
      image({ placement: address(DAM, [URI.dam]) }),
      image({ placement: address(K467, [URI.dam, URI.keizersgracht]) }),
      image({ placement: onStreet(DAM, [URI.dam]) }),
      // Shown on the Dam, and in the file of the Kalverstraat too: it counts for the Dam only.
      image({ placement: onStreet(DAM, [URI.dam, URI.kalverstraat]) }),
      image({ placement: inArea('wd:Q208387', 'Het IJ', [4.9, 52.38], [URI.dam]) }),
    ]);
    expect(b.streets.map((s) => [s.name, s.n, s.streetLevel])).toEqual([
      ['Dam', 5, 2],
      ['Kalverstraat', 1, 0],
      ['Keizersgracht', 1, 0],
    ]);
  });

  it('counts every street-level image for exactly one street, so the numbers add up to the street-level images', async () => {
    const b = await build([
      image({ placement: onStreet(DAM, [URI.dam, URI.kalverstraat, URI.keizersgracht]) }),
      image({ placement: onStreet(DAM, [URI.kalverstraat, URI.dam]) }),
      image({ placement: onStreet(K467, [URI.keizersgracht]) }),
      image({ placement: onStreet(K467, [URI.keizersgracht, URI.keizersgracht, URI.dam]) }),
      image({ placement: address(DAM, [URI.dam, URI.kalverstraat]) }),
    ]);
    expect(b.streets.map((s) => [s.name, s.n, s.streetLevel])).toEqual([
      ['Dam', 4, 1],
      ['Kalverstraat', 3, 1],
      ['Keizersgracht', 3, 2],
    ]);
    expect(b.streets.reduce((sum, s) => sum + s.streetLevel, 0)).toBe(b.manifest.counts.street);
    // What the app sees agrees: an image counts for the street that comes first in its `st`.
    for (const s of b.streets) {
      expect(b.pages(`street/${s.id}`).flat().filter((i) => i.pr === 's' && i.st![0] === s.id), s.name).toHaveLength(s.streetLevel);
    }
  });

  it('counts a street-level image for the first street that is in the street list', async () => {
    const unknown = 'https://adamlink.nl/geo/street/weg/9999';
    const b = await build([image({ placement: onStreet(DAM, [unknown, URI.dam, URI.kalverstraat]) })]);
    expect(b.pages(streetFile(URI.dam))[0]).toMatchObject([{ pr: 's', st: [902, 2158] }]);
    expect(b.streets.map((s) => [s.name, s.streetLevel])).toEqual([
      ['Dam', 1],
      ['Kalverstraat', 0],
    ]);
  });

  it('sorts by id', async () => {
    const b = await build([
      image({ placement: onStreet(DAM, [URI.kalverstraat]) }),
      image({ placement: onStreet(DAM, [URI.dam]) }),
      image({ placement: onStreet(K467, [URI.keizersgracht]) }),
      image({ placement: onStreet(DAM, [URI.beursplein]) }),
    ]);
    expect(b.streets.map((s) => s.id)).toEqual([416, 902, 2158, 2190]);
  });
});

describe('streets.geojson', () => {
  interface Feature { type: string; id: number; properties: { id: number }; geometry: { type: string; coordinates: any } }
  const features = (b: Built): Feature[] => b.json<{ type: string; features: Feature[] }>('streets.geojson').features;

  it('holds the lines of the streets with images, rounded to 6 decimals', async () => {
    const b = await build([image({ placement: onStreet(K467, [URI.keizersgracht]) }), image({ placement: onStreet(DAM, [URI.dam]) })]);
    expect(b.json<{ type: string }>('streets.geojson').type).toBe('FeatureCollection');
    expect(features(b)).toEqual([
      { type: 'Feature', id: 902, properties: { id: 902 }, geometry: { type: 'MultiLineString', coordinates: [[[4.8925, 52.373], [4.8935, 52.3732]]] } },
      {
        type: 'Feature',
        id: 2190,
        properties: { id: 2190 },
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            // Two positions that are one after rounding are written once.
            [[4.887012, 52.365012], [4.888012, 52.366012]],
            [[4.889, 52.367], [4.89, 52.368]],
          ],
        },
      },
    ]);
  });

  it('draws a street that the list knows as a point as that point', async () => {
    const b = await build([image({ placement: onStreet([4.8961235, 52.3741235], [URI.beursplein]) })]);
    expect(features(b)).toEqual([{ type: 'Feature', id: 416, properties: { id: 416 }, geometry: { type: 'Point', coordinates: [4.896123, 52.374123] } }]);
  });

  // Decision D9 knows two positions for a street without a line: the middle of its known addresses,
  // else where Wikidata puts it. The builder is handed them as `streetPlace` and draws nothing else.
  const achteromAt = (place: [number, number]): IndexOptions => ({ archivePictures: false, streetPlace: (street) => (street.uri === URI.achterom ? place : undefined) });

  it('draws a street without a line as a point at the place it is given, rounded to 6 decimals', async () => {
    const b = await build(
      [image({ placement: onStreet([4.9001, 52.3701], [URI.achterom]) }), image({ placement: onStreet(DAM, [URI.dam]) })],
      achteromAt([4.90011234567, 52.37011234567]),
    );
    expect(features(b).find((f) => f.id === 7)).toEqual({ type: 'Feature', id: 7, properties: { id: 7 }, geometry: { type: 'Point', coordinates: [4.900112, 52.370112] } });
    expect(b.manifest.counts).toMatchObject({ streets: 2, streetsWithLine: 1, streetsAsPoint: 1, streetsWithoutShape: 0 });
  });

  it('draws such a street at the place it is given, wherever its images were put', async () => {
    // The place of a street is a fact about the street. The images in its file do not move it:
    // not its own street-level images, not its address pins, not images shown on another street.
    const b = await build(
      [
        image({ placement: onStreet([4.9555, 52.3555], [URI.achterom]) }),
        image({ placement: address([4.9002, 52.3702], [URI.achterom]) }),
        image({ placement: address([4.9002, 52.3702], [URI.achterom]) }),
        image({ placement: onStreet(DAM, [URI.dam, URI.achterom]) }),
      ],
      achteromAt([4.9001, 52.3701]),
    );
    expect(features(b).find((f) => f.id === 7)!.geometry).toEqual({ type: 'Point', coordinates: [4.9001, 52.3701] });
  });

  it('does not draw a street without a line at an address pin, also not the pin of an image that names the street first', async () => {
    // Before, the busiest address pin in the file of the street stood in for the street. On the
    // real data that pin was often the pin of another street, kilometres away.
    const images = [
      image({ placement: address([4.9002, 52.3702], [URI.achterom]) }),
      image({ placement: address([4.9002, 52.3702], [URI.achterom]) }),
      image({ placement: address([4.9004, 52.3704], [URI.achterom, URI.dam]) }),
      image({ placement: address(DAM, [URI.dam, URI.achterom]) }),
    ];
    for (const opts of [{ archivePictures: false }, { archivePictures: false, streetPlace: () => undefined }] satisfies IndexOptions[]) {
      const b = await build(images, opts);
      expect(features(b).map((f) => f.id)).toEqual([902]);
      expect(b.manifest.counts).toMatchObject({ streets: 2, streetsWithLine: 1, streetsAsPoint: 0, streetsWithoutShape: 1 });
      // The street is still listed and has its file, and its images keep their own pins.
      expect(b.streets.find((s) => s.id === 7)).toMatchObject({ name: 'Achterom', n: 4, streetLevel: 0 });
      expect(b.ids('street/7')).toHaveLength(4);
      expect(b.points.map((p) => [p[0], p[1], p[2]])).toEqual([
        [4.8932, 52.3731, 1],
        [4.9002, 52.3702, 2],
        [4.9004, 52.3704, 1],
      ]);
    }
  });

  it('does not draw a street without a line at the place of its own street-level images when no place is given', async () => {
    // Without the lookups of decision D9 the builder knows no place for the street. It does not
    // work one out from the images: that would be a guess.
    const b = await build([image({ placement: onStreet([4.9001, 52.3701], [URI.achterom]) }), image({ placement: onStreet([4.9001, 52.3701], [URI.achterom]) })]);
    expect(features(b)).toEqual([]);
    expect(b.streets).toMatchObject([{ id: 7, n: 2, streetLevel: 2 }]);
    expect(b.manifest.counts).toMatchObject({ streets: 1, streetsWithLine: 0, streetsAsPoint: 0, streetsWithoutShape: 1 });
  });

  it('gives no shape to a street without a line or a point that no place is known for', async () => {
    // These images are shown on the Dam and the Keizersgracht. Their positions are places on those
    // streets: they do not say where the Achterom is, so the Achterom is not drawn anywhere.
    const b = await build([image({ placement: onStreet(DAM, [URI.dam, URI.achterom]) }), image({ placement: onStreet(K467, [URI.keizersgracht, URI.achterom]) }), image({ placement: onStreet(DAM, [URI.dam, URI.achterom]) })]);
    expect(features(b).map((f) => f.id)).toEqual([902, 2190]);
    // The street is still listed and still has its file: its images can be found by its name.
    // None of them is shown on it first, so none is behind a marker of this street.
    expect(b.streets.find((s) => s.id === 7)).toMatchObject({ name: 'Achterom', n: 3, streetLevel: 0 });
    expect(b.ids('street/7')).toHaveLength(3);
    expect(b.manifest.counts).toMatchObject({ streets: 3, streetsWithLine: 2, streetsAsPoint: 0, streetsWithoutShape: 1 });
  });

  it('does not take the place of an area image for the place of a street without shape', async () => {
    const b = await build([image({ placement: inArea('wd:Q208387', 'Het IJ', [4.9, 52.38], [URI.achterom]) })]);
    expect(features(b)).toEqual([]);
    expect(b.manifest.counts).toMatchObject({ streets: 1, streetsWithLine: 0, streetsAsPoint: 0, streetsWithoutShape: 1 });
  });

  it('asks for a place only when the street list has no line and no point', async () => {
    const asked: string[] = [];
    const b = await build(
      [image({ placement: onStreet(DAM, [URI.dam]) }), image({ placement: onStreet([4.8961235, 52.3741235], [URI.beursplein]) }), image({ placement: onStreet([4.9001, 52.3701], [URI.achterom]) })],
      {
        archivePictures: false,
        streetPlace: (street) => {
          asked.push(street.name);
          return [4.95, 52.35];
        },
      },
    );
    expect(asked).toEqual(['Achterom']);
    expect(features(b).map((f) => [f.id, f.geometry.type])).toEqual([
      [7, 'Point'],
      [416, 'Point'],
      [902, 'MultiLineString'],
    ]);
    // The point of the street list stays what it is.
    expect(features(b).find((f) => f.id === 416)!.geometry.coordinates).toEqual([4.896123, 52.374123]);
  });

  it('does not draw a street at a place that is not a position', async () => {
    const views = [image({ placement: onStreet([4.9001, 52.3701], [URI.achterom]) })];
    for (const place of [[Number.NaN, 52.37], [4.9], [4.9, Number.POSITIVE_INFINITY], 'here', null]) {
      const b = await build(views, { archivePictures: false, streetPlace: () => place as unknown as [number, number] });
      expect(features(b), JSON.stringify(place)).toEqual([]);
      expect(b.manifest.counts.streetsWithoutShape).toBe(1);
    }
  });
});

describe('the place of a street without a line (decision D9)', () => {
  const achterom = STREETS.find((s) => s.uri === URI.achterom)!;
  const withItem = (wikidata: string | undefined): Street => ({ ...achterom, wikidata });
  const noAddresses = { centre: () => undefined };
  const items = new Map<string, [number, number]>([
    ['Q111', [4.9011, 52.3711]],
    ['Q222', [5.3, 52.1]], // outside Amsterdam
  ]);

  it('is the middle of the known addresses of the street', () => {
    const asked: string[] = [];
    const place = streetPlaceFrom(
      {
        centre: (uri) => {
          asked.push(uri);
          return [4.9002, 52.3702];
        },
      },
      items,
    );
    expect(place(withItem('Q111'))).toEqual([4.9002, 52.3702]);
    expect(asked).toEqual([URI.achterom]);
  });

  it('is the position Wikidata gives the street when no address of it is known', () => {
    const place = streetPlaceFrom(noAddresses, items);
    expect(place(withItem('Q111'))).toEqual([4.9011, 52.3711]);
    // The street list writes the item as `Q…`; a whole address or small letters mean the same item.
    expect(place(withItem('http://www.wikidata.org/entity/Q111'))).toEqual([4.9011, 52.3711]);
    expect(place(withItem('q111'))).toEqual([4.9011, 52.3711]);
  });

  it('is nothing when neither is known', () => {
    const place = streetPlaceFrom(noAddresses, items);
    expect(place(withItem(undefined))).toBeUndefined();
    expect(place(withItem('Q999'))).toBeUndefined();
    expect(place(withItem('no item'))).toBeUndefined();
  });

  it('never lies outside Amsterdam: such a middle gives way to Wikidata, such an item to nothing', () => {
    const farAddresses = { centre: (): [number, number] => [5.3, 52.1] };
    expect(streetPlaceFrom(farAddresses, items)(withItem('Q111'))).toEqual([4.9011, 52.3711]);
    expect(streetPlaceFrom(farAddresses, items)(withItem('Q222'))).toBeUndefined();
    expect(streetPlaceFrom(noAddresses, items)(withItem('Q222'))).toBeUndefined();
    // the edges of the box are inside
    expect(streetPlaceFrom({ centre: (): [number, number] => [4.72, 52.27] }, items)(withItem(undefined))).toEqual([4.72, 52.27]);
    expect(streetPlaceFrom({ centre: (): [number, number] => [5.11, 52.44] }, items)(withItem(undefined))).toEqual([5.11, 52.44]);
    expect(streetPlaceFrom({ centre: (): [number, number] => [5.1101, 52.44] }, items)(withItem(undefined))).toBeUndefined();
    expect(streetPlaceFrom({ centre: (): [number, number] => [4.9, 52.2699] }, items)(withItem(undefined))).toBeUndefined();
  });

  it('skips a middle or an item that is not a position', () => {
    const broken = { centre: () => [Number.NaN, 52.37] as [number, number] };
    expect(streetPlaceFrom(broken, items)(withItem('Q111'))).toEqual([4.9011, 52.3711]);
    expect(streetPlaceFrom(noAddresses, new Map([['Q111', [4.9] as unknown as [number, number]]]))(withItem('Q111'))).toBeUndefined();
  });
});

describe('the place of a street without a line and the placement step', () => {
  // The builder repeats the two lookups of decision D9 that the placement step keeps to itself
  // (`streetPosition` in place/placement.ts). This test holds the two together: an image that is
  // linked to such a street and to nothing else is put where the street is drawn. When the
  // placement step changes where it puts such an image, this fails and `streetPlaceFrom` must follow.
  const ST = 'https://adamlink.nl/geo/street/';
  const list: Street[] = [
    { uri: `${ST}kromme-gang/8`, name: 'Kromme Gang', altNames: [], lines: [] }, // addresses in a historical table
    { uri: `${ST}weg-pad/9`, name: 'Weg Pad', altNames: [], lines: [], wikidata: 'Q111' }, // no address: Wikidata
    { uri: `${ST}nieuw-hof/10`, name: 'Nieuw Hof', altNames: [], lines: [], bagId: '0363300000000010', wikidata: 'Q111' }, // addresses in today's register go before Wikidata
    { uri: `${ST}verre-laan/11`, name: 'Verre Laan', altNames: [], lines: [], wikidata: 'Q111' }, // addresses outside Amsterdam: Wikidata
    { uri: `${ST}buiten-pad/12`, name: 'Buiten Pad', altNames: [], lines: [], wikidata: 'Q222' }, // Wikidata outside Amsterdam: nothing
    { uri: `${ST}nergens-steeg/13`, name: 'Nergens Steeg', altNames: [], lines: [] }, // neither
  ];
  const index = makeStreetIndex(list);
  const book = makeAddressBook(
    {
      hist: {
        [list[0].uri]: { '1': [[1876, 4.9, 52.37]], '3': [[1876, 4.9002, 52.3702]], '5': [[1909, 4.9004, 52.3704]], '7': [[1909, 4.9009, 52.3708]] },
        [list[3].uri]: { '1': [[1909, 5.3, 52.1]] },
      },
      register: { '0363300000000010': { '2': [4.91, 52.36], '4': [4.9102, 52.3602], '6': [4.9106, 52.3603] } },
    },
    index,
  );
  const wikidataCoords = new Map<string, [number, number]>([
    ['Q111', [4.9011, 52.3711]],
    ['Q222', [5.3, 52.1]],
  ]);
  const ctx: PlaceContext = {
    streets: index,
    geocoder: { hisgisPoint: () => undefined, byStreetNumber: () => undefined },
    buildings: { yearAt: () => undefined, adamlinkBuilding: () => undefined, byName: () => [] },
    wikidataCoords,
    addresses: book,
  };
  const linkedTo = (street: Street, n: number): ImageRecord => ({
    id: `saa:D9-${n}`,
    source: 'saa',
    sourceId: `D9-${n}`,
    kind: 'photo',
    title: 'Gezicht',
    makers: [],
    rightsRaw: '',
    rightsOpen: false,
    credit: 'Test',
    yearFrom: 1900,
    yearTo: 1900,
    placeHints: [{ type: 'adamlink-street', uri: street.uri }],
  });

  it('draws the street where the placement step puts an image that is linked to it', async () => {
    const place = streetPlaceFrom(book, wikidataCoords);
    const drawn: string[] = [];
    const placed: PlacedImage[] = [];
    list.forEach((street, n) => {
      const at = place(street);
      const { placement } = placeRecord(linkedTo(street, n), ctx);
      if (at === undefined) {
        // No place for the street: the image is off the map, so no marker is missed.
        expect(placement, street.name).toBeUndefined();
        return;
      }
      expect(placement, street.name).toMatchObject({ precision: 'street', streetUris: [street.uri] });
      expect([placement!.lon, placement!.lat].map((v) => Number(v.toFixed(6))), street.name).toEqual(at.map((v) => Number(v.toFixed(6))));
      drawn.push(street.name);
      placed.push(image({ placement: placement! }));
    });
    // every kind of place was met: two from addresses, two from Wikidata, two without a place
    expect(drawn).toEqual(['Kromme Gang', 'Weg Pad', 'Nieuw Hof', 'Verre Laan']);
    expect(place(list[0])).toEqual([4.9003, 52.3703]);
    expect(place(list[2])).toEqual([4.9102, 52.3602]);
    expect(place(list[3])).toEqual([4.9011, 52.3711]);

    // and in the files: the image of each street lies at the point of that street
    const files = new Map<string, string>();
    await buildIndex(placed, index, { archivePictures: false, streetPlace: place }, (path, text) => {
      files.set(path, text);
    });
    const points = (JSON.parse(files.get('streets.geojson')!) as { features: { id: number; geometry: { type: string; coordinates: [number, number] } }[] }).features;
    expect(points.map((f) => [f.id, f.geometry.type])).toEqual([
      [8, 'Point'],
      [9, 'Point'],
      [10, 'Point'],
      [11, 'Point'],
    ]);
    for (const f of points) {
      const [shown] = JSON.parse(files.get(`street/${f.id}.json`)!) as IndexImage[];
      expect(shown.p, `street ${f.id}`).toEqual(f.geometry.coordinates.map((v) => Number(v.toFixed(5))));
    }
  });
});

describe('loadStreetPlaces', () => {
  const made: string[] = [];
  afterAll(async () => {
    for (const dir of made) await fsp.rm(dir, { recursive: true, force: true });
  });

  /** A folder with the three lookup files of `build:geo` that the places are read from. */
  async function geoDirs(files: { hist?: unknown; register?: unknown; wikidata?: unknown }): Promise<{ raw: string; scout: string; work: string }> {
    const work = await fsp.mkdtemp(join(os.tmpdir(), 'index-places-'));
    made.push(work);
    if (files.hist !== undefined) await fsp.writeFile(join(work, 'hist-addresses.json'), JSON.stringify(files.hist));
    if (files.register !== undefined) await fsp.writeFile(join(work, 'bag-numbers.json'), JSON.stringify(files.register));
    if (files.wikidata !== undefined) await fsp.writeFile(join(work, 'wikidata-coords.json'), JSON.stringify(files.wikidata));
    return { raw: join(work, 'no-raw'), scout: join(work, 'no-scout'), work };
  }

  const noLine: Street[] = [
    { uri: URI.achterom, name: 'Achterom', altNames: [], lines: [] },
    { uri: 'https://adamlink.nl/geo/street/kromme-gang/8', name: 'Kromme Gang', altNames: [], lines: [], wikidata: 'Q111' },
    { uri: 'https://adamlink.nl/geo/street/weg-pad/9', name: 'Weg Pad', altNames: [], lines: [] },
  ];

  it('reads the address tables and the Wikidata positions of build:geo', async () => {
    const list = makeStreetIndex(noLine);
    const dirs = await geoDirs({
      // street -> house number -> rows of [year of the table, lon, lat]
      hist: { [URI.achterom]: { '1': [[1876, 4.9, 52.37]], '3': [[1876, 4.9002, 52.3702]], '5': [[1909, 4.9004, 52.3704]] } },
      register: {},
      wikidata: { Q111: [4.9011, 52.3711] },
    });
    const place = await loadStreetPlaces(list, dirs);
    expect(place(noLine[0])).toEqual([4.9002, 52.3702]); // the middle of its three addresses
    expect(place(noLine[1])).toEqual([4.9011, 52.3711]); // no address: Wikidata
    expect(place(noLine[2])).toBeUndefined(); // neither
  });

  it('says which stage to run when the address tables are missing', async () => {
    const dirs = await geoDirs({});
    await expect(loadStreetPlaces(makeStreetIndex(noLine), dirs)).rejects.toThrow(/hist-addresses\.json is missing.*build:geo/);
  });
});

describe('points.json', () => {
  it('groups address pins by their position rounded to 5 decimals', async () => {
    const b = await build([
      image({ sourceId: 'a', yearFrom: 1894, yearTo: 1896, placement: address([4.8870536, 52.365928], [URI.keizersgracht]) }),
      archiveRecord({ sourceId: 'b', yearFrom: 1850, yearTo: 1850, placement: address([4.8870499, 52.3659312], [URI.keizersgracht]) }),
      archiveRecord({ sourceId: 'c', yearFrom: 1920, yearTo: 1931, placement: address([4.8870461, 52.3659349], []) }),
      image({ sourceId: 'd', forSale: false, saleBlockedBy: ['not-sharp'], sizes: [], yearFrom: 1700, yearTo: 1700, placement: address([4.88712, 52.36601], [URI.keizersgracht]) }),
    ]);
    expect(b.points).toEqual([
      // lon, lat, images, for sale, with a picture, first year, last year
      [4.88705, 52.36593, 3, 1, 1, 1850, 1931],
      [4.88712, 52.36601, 1, 0, 1, 1700, 1700],
    ]);
    // Every image carries exactly the position of its pin.
    for (const entry of b.pages(cellFile(b.cells[0]))[0]) expect(b.points.some((p) => p[0] === entry.p[0] && p[1] === entry.p[1])).toBe(true);
  });

  it('sorts the pins from west to east, then south to north', async () => {
    const b = await build([
      image({ placement: address([4.9, 52.37], []) }),
      image({ placement: address([4.88, 52.38], []) }),
      image({ placement: address([4.88, 52.36], []) }),
    ]);
    expect(b.points.map((p) => [p[0], p[1]])).toEqual([
      [4.88, 52.36],
      [4.88, 52.38],
      [4.9, 52.37],
    ]);
  });

  it('counts an archive picture only when the setting "archive pictures" is on and the record has a picture code', async () => {
    const marked = (o: Partial<PlacedImage>): PlacedImage => archiveRecord({ group: 2, rightsRaw: 'Auteursrechtvrij', rightsOpen: true, placement: address(DAM, [URI.dam]), ...o });
    const list = [
      marked({ sourceId: 'with-code', archiveUuid: '696f352c-af02-8143-66c0-faeac638c8e6' }),
      marked({ sourceId: 'without-code' }),
      archiveRecord({ sourceId: 'group-3', archiveUuid: 'c0e149a6-b378-bcb4-09e3-845ee2b1c6e1', placement: address(DAM, [URI.dam]) }),
    ];
    const off = await build(list, { archivePictures: false });
    expect(off.points).toEqual([[4.8932, 52.3731, 3, 0, 0, 1900, 1900]]);
    expect(off.manifest.archivePictures).toBe(false);
    expect(off.manifest.counts.withPicture).toBe(0);
    const on = await build(list, { archivePictures: true });
    expect(on.points).toEqual([[4.8932, 52.3731, 3, 0, 1, 1900, 1900]]);
    expect(on.manifest.archivePictures).toBe(true);
    expect(on.manifest.counts.withPicture).toBe(1);
  });
});

describe('cells', () => {
  const tile14 = lonLatToTile(DAM[0], DAM[1], 14);

  it('keeps a zoom-14 tile of 1,500 images whole and splits one of 1,501', async () => {
    const spots = positionsIn(14, tile14.x, tile14.y, 1501, 7);
    const whole = await build(spots.slice(0, 1500).map((p) => archiveRecord({ placement: address(p) })));
    expect(whole.cells).toEqual([[14, tile14.x, tile14.y, 1500]]);
    expect(whole.pages(`cells/14/${tile14.x}/${tile14.y}`).map((p) => p.length)).toEqual([1500]);

    const split = await build(spots.map((p) => archiveRecord({ placement: address(p) })));
    expect(split.cells.every((c) => c[0] === 15)).toBe(true);
    expect(split.cells.length).toBeGreaterThan(1);
    expect(split.cells.reduce((sum, c) => sum + c[3], 0)).toBe(1501);
    expect(split.files.has(`cells/14/${tile14.x}/${tile14.y}.json`)).toBe(false);
  });

  it('splits 3,200 images in one zoom-14 tile into children, none above 1,500 unless at zoom 17', async () => {
    // 1,200 spread over the tile, and 2,000 packed into one zoom-17 tile in its middle.
    const crowded = lonLatToTile(DAM[0], DAM[1], 17);
    const spots = [...positionsIn(14, tile14.x, tile14.y, 1200, 11), ...positionsIn(17, crowded.x, crowded.y, 2000, 12)];
    const list = spots.map((p, i) => archiveRecord({ sourceId: `c${i}`, yearFrom: 1800 + (i % 150), yearTo: 1800 + (i % 150), placement: address(p) }));
    const b = await build(list);

    expect(b.cells.length).toBeGreaterThan(4);
    expect(b.cells.reduce((sum, c) => sum + c[3], 0)).toBe(3200);
    for (const [z, x, y, n] of b.cells) {
      expect(z).toBeGreaterThan(14);
      expect(z).toBeLessThanOrEqual(17);
      expect(n).toBeGreaterThan(0);
      if (z < 17) expect(n).toBeLessThanOrEqual(1500);
      // Every leaf lies inside the one zoom-14 tile.
      expect([x >> (z - 14), y >> (z - 14)]).toEqual([tile14.x, tile14.y]);
    }
    const full = b.cells.find((c) => c[0] === 17 && c[1] === crowded.x && c[2] === crowded.y)!;
    expect(full[3]).toBeGreaterThanOrEqual(2000);

    // No leaf lies inside another leaf, and the list is sorted by zoom, column, row.
    const names = new Set(b.cells.map((c) => `${c[0]}/${c[1]}/${c[2]}`));
    for (const [z, x, y] of b.cells) for (let up = 1; z - up >= 14; up++) expect(names.has(`${z - up}/${x >> up}/${y >> up}`)).toBe(false);
    expect(b.cells).toEqual([...b.cells].sort((a, c) => a[0] - c[0] || a[1] - c[1] || a[2] - c[2]));

    // Every image is in exactly one cell: the leaf that holds its position.
    const seen = new Map<string, string>();
    for (const cell of b.cells) {
      const entries = b.pages(cellFile(cell)).flat();
      expect(entries).toHaveLength(cell[3]);
      for (const entry of entries) {
        expect(seen.has(entry.id)).toBe(false);
        seen.set(entry.id, cellFile(cell));
        const tile = lonLatToTile(entry.p[0], entry.p[1], cell[0]);
        expect([tile.x, tile.y]).toEqual([cell[1], cell[2]]);
      }
    }
    expect(seen.size).toBe(3200);

    // The cell files are exactly the ones cells.json names.
    const cellFiles = [...b.files.keys()].filter((f) => f.startsWith('cells/')).map((f) => f.replace(/(\.\d+)?\.json$/, ''));
    expect(new Set(cellFiles)).toEqual(new Set(b.cells.map(cellFile)));
    expect(b.manifest.counts.cellsPerZoom).toEqual(Object.fromEntries([15, 16, 17].map((z) => [String(z), b.cells.filter((c) => c[0] === z).length]).filter(([, n]) => n !== 0)));
  });

  it('files an image in the cell of its rounded position, the one the app works out from p', async () => {
    // A position just west of the edge between two zoom-14 tiles that rounds to a position east of that edge.
    let found: { lon: number; rounded: number; west: number } | undefined;
    for (let x = tile14.x; found === undefined && x < tile14.x + 200; x++) {
      const edge = tileBox(14, x, tile14.y).east;
      const rounded = Math.ceil(edge * 1e5) / 1e5;
      const lon = rounded - 0.000004;
      if (lon < edge && lonLatToTile(lon, DAM[1], 14).x === x && lonLatToTile(rounded, DAM[1], 14).x === x + 1) found = { lon, rounded, west: x };
    }
    expect(found).toBeDefined();
    const b = await build([image({ placement: address([found!.lon, DAM[1]]) })]);
    const [entry] = b.pages(cellFile(b.cells[0]))[0];
    expect(entry.p).toEqual([found!.rounded, DAM[1]]);
    expect(b.cells).toEqual([[14, found!.west + 1, tile14.y, 1]]);
    expect(b.points).toEqual([[found!.rounded, DAM[1], 1, 1, 1, 1900, 1900]]);
  });

  it('cuts a zoom-17 tile that still holds more than 1,500 images into files of 1,500', async () => {
    const list: PlacedImage[] = [];
    for (let i = 0; i < 3200; i++) list.push(archiveRecord({ sourceId: `p${String(i).padStart(4, '0')}`, yearFrom: 1700 + (i % 250), yearTo: 1700 + (i % 250), placement: address(DAM) }));
    const b = await build(list);
    const tile17 = lonLatToTile(DAM[0], DAM[1], 17);
    expect(b.cells).toEqual([[17, tile17.x, tile17.y, 3200]]);
    const pages = b.pages(`cells/17/${tile17.x}/${tile17.y}`);
    expect(pages.map((p) => p.length)).toEqual([1500, 1500, 200]);
    const years = pages.flat().map((i) => i.y[0]);
    expect(years).toEqual([...years].sort((a, c) => a - c));
    expect(b.points).toEqual([[4.8932, 52.3731, 3200, 0, 0, 1700, 1949]]);
  });
});

describe('areas', () => {
  const IJ: [number, number] = [4.9012345, 52.3812345];
  const JORDAAN: [number, number] = [4.88, 52.375];

  it('lists each area once, with a number, its key, name, position, counts and decades', async () => {
    const b = await build([
      image({ sourceId: 'ij-1', yearFrom: 1650, yearTo: 1650, placement: inArea('wd:Q208387', 'Het IJ', IJ) }),
      archiveRecord({ sourceId: 'ij-2', yearFrom: 1885, yearTo: 1910, placement: inArea('wd:Q208387', 'Het IJ', IJ) }),
      archiveRecord({ sourceId: 'jordaan', yearFrom: 1925, yearTo: 1925, placement: inArea('https://adamlink.nl/geo/district/jordaan/22', 'Jordaan', JORDAAN) }),
    ]);
    expect(b.areas).toEqual([
      { id: 1, key: 'https://adamlink.nl/geo/district/jordaan/22', name: 'Jordaan', lon: 4.88, lat: 52.375, n: 1, sale: 0, decades: { '1920': 1 } },
      { id: 2, key: 'wd:Q208387', name: 'Het IJ', lon: 4.90123, lat: 52.38123, n: 2, sale: 1, decades: { '1650': 1, '1880': 1, '1890': 1, '1900': 1, '1910': 1 } },
    ]);
    expect(b.manifest.counts).toMatchObject({ images: 3, area: 3, address: 0, street: 0, areas: 2 });
  });

  it('writes the images of an area with pr "r" and the area number, and keeps them out of points and cells', async () => {
    const b = await build([
      image({ sourceId: 'ij', placement: inArea('wd:Q208387', 'Het IJ', IJ) }),
      image({ sourceId: 'pin', placement: address(DAM, [URI.dam]) }),
    ]);
    expect(b.pages('area/1')).toMatchObject([[{ id: 'rijksmuseum:ij', pr: 'r', ar: [1], p: [4.90123, 52.38123] }]]);
    expect(b.pages('area/1')[0][0]).not.toHaveProperty('st');
    expect(b.points).toEqual([[4.8932, 52.3731, 1, 1, 1, 1900, 1900]]);
    expect(b.cells.map((c) => c[3])).toEqual([1]);
    expect(b.ids(cellFile(b.cells[0]))).toEqual(['rijksmuseum:pin']);
    expect(b.ids(streetFile(URI.dam))).toEqual(['rijksmuseum:pin']);
    expect(b.pages(streetFile(URI.dam))[0][0]).not.toHaveProperty('ar');
  });

  it('cuts an area of 2,300 images into three pages of at most 1,000', async () => {
    const list: PlacedImage[] = [];
    for (let i = 0; i < 2300; i++) list.push(archiveRecord({ placement: inArea('wd:Q208387', 'Het IJ', IJ) }));
    const b = await build(list);
    expect(b.pages('area/1').map((p) => p.length)).toEqual([1000, 1000, 300]);
    expect(b.areas).toMatchObject([{ id: 1, n: 2300 }]);
    expect(b.points).toEqual([]);
    expect(b.cells).toEqual([]);
  });

  it('also files an area image under a street it is linked to', async () => {
    const b = await build([image({ sourceId: 'both', placement: inArea('wd:Q208387', 'Het IJ', IJ, [URI.dam]) })]);
    expect(b.pages('area/1')[0]).toMatchObject([{ id: 'rijksmuseum:both', pr: 'r', ar: [1], st: [902] }]);
    expect(b.ids(streetFile(URI.dam))).toEqual(['rijksmuseum:both']);
    expect(b.points).toEqual([]);
  });

  it('takes the name and the position most of the images give, when they differ', async () => {
    const b = await build([
      image({ placement: inArea('wd:Q208387', 'IJ', [4.95, 52.39]) }),
      image({ placement: inArea('wd:Q208387', 'Het IJ', IJ) }),
      image({ placement: inArea('wd:Q208387', 'Het IJ', IJ) }),
    ]);
    expect(b.areas).toMatchObject([{ id: 1, key: 'wd:Q208387', name: 'Het IJ', lon: 4.90123, lat: 52.38123, n: 3 }]);
  });

  it('makes a key from the name, or else from the position, for an area image without a key, and counts it', async () => {
    const b = await build([
      image({ sourceId: 'named', placement: inArea(undefined, 'Buiksloot', [4.92, 52.4]) }),
      image({ sourceId: 'bare', placement: inArea(undefined, undefined, [4.93, 52.41]) }),
    ]);
    expect(b.areas.map((a) => [a.key, a.name])).toEqual([
      ['at:4.93,52.41', ''],
      ['name:Buiksloot', 'Buiksloot'],
    ]);
    expect(b.manifest.problems.areaImagesWithoutKey).toBe(2);
  });
});

describe('the same input', () => {
  const mixed = (): PlacedImage[] => {
    serial = 5000;
    const tile = lonLatToTile(DAM[0], DAM[1], 14);
    const list: PlacedImage[] = positionsIn(14, tile.x, tile.y, 1700, 21).map((p, i) =>
      i % 3 === 0 ? image({ yearFrom: 1870 + (i % 60), yearTo: 1875 + (i % 60), placement: address(p, [URI.dam]) }) : archiveRecord({ yearFrom: 1870 + (i % 60), yearTo: 1870 + (i % 60), placement: address(p, [URI.kalverstraat, URI.dam]) }),
    );
    for (let i = 0; i < 40; i++) list.push(archiveRecord({ placement: onStreet(K467, [URI.keizersgracht]) }));
    for (let i = 0; i < 40; i++) list.push(image({ placement: inArea(i % 2 ? 'wd:Q208387' : 'wd:Q478', i % 2 ? 'Het IJ' : 'Amstel', [4.9 + (i % 2) / 100, 52.38]) }));
    list.push(image({ onMap: false }));
    return list;
  };

  it('gives the same files, byte for byte, whatever the order of the input', async () => {
    const first = await build(mixed());
    const again = await build(mixed());
    const mixedUp = await build(shuffled(mixed(), 99));
    expect([...again.files.keys()].sort()).toEqual([...first.files.keys()].sort());
    expect([...mixedUp.files.keys()].sort()).toEqual([...first.files.keys()].sort());
    for (const [path, text] of first.files) {
      expect(again.files.get(path) === text, path).toBe(true);
      expect(mixedUp.files.get(path) === text, path).toBe(true);
    }
  });

  it('accepts a stream of images as well as a list', async () => {
    const list = mixed();
    async function* stream(): AsyncGenerator<PlacedImage> {
      for (const r of list) yield r;
    }
    const fromList = await build(list);
    const files = new Map<string, string>();
    await buildIndex(stream(), streets, { archivePictures: false }, (path, text) => void files.set(path, text));
    expect(files).toEqual(fromList.files);
  });
});

describe('manifest.json', () => {
  it('gives the counts, and the bytes of each part plain and gzipped', async () => {
    const tile = lonLatToTile(DAM[0], DAM[1], 14);
    const list: PlacedImage[] = positionsIn(14, tile.x, tile.y, 1600, 31).map((p, i) =>
      i % 4 === 0 ? image({ placement: address(p, [URI.dam]) }) : archiveRecord({ group: i % 4 === 1 ? 2 : 3, placement: address(p, [URI.dam, URI.kalverstraat]) }),
    );
    for (let i = 0; i < 30; i++) list.push(archiveRecord({ yearFrom: 1650, yearTo: 1650, placement: onStreet(K467, [URI.keizersgracht]) }));
    for (let i = 0; i < 20; i++) list.push(image({ yearFrom: 1650, yearTo: 1650, placement: inArea('wd:Q208387', 'Het IJ', [4.9, 52.38]) }));
    list.push(image({ onMap: false }));
    const b = await build(list);
    const m = b.manifest;

    expect(b.json<IndexManifest>('manifest.json')).toEqual(m);
    expect(m).toMatchObject({ pageSize: 1000, cellLimit: 1500, cellMinZoom: 14, cellMaxZoom: 17, archivePictures: false });
    expect(m.counts).toMatchObject({
      read: 1651,
      notOnMap: 1,
      images: 1650,
      address: 1600,
      street: 30,
      area: 20,
      forSale: 420,
      withPicture: 420,
      perGroup: { '1': 420, '2': 400, '3': 830 },
      streets: 3,
      streetsWithLine: 3,
      streetsAsPoint: 0,
      streetsWithoutShape: 0,
      areas: 1,
      points: b.points.length,
      cells: b.cells.length,
      decades: { '1650': 50, '1900': 1600 },
    });
    expect(m.problems).toEqual({ onMapWithoutPlace: 0, onMapWithoutYear: 0, duplicateIds: 0, unknownStreetLinks: 0, streetImagesWithoutStreet: 0, areaImagesWithoutKey: 0 });

    // One file parts.
    const size = (text: string): { bytes: number; gzipBytes: number } => ({ bytes: Buffer.byteLength(text), gzipBytes: gzipSync(Buffer.from(text)).length });
    for (const name of ['streets.json', 'streets.geojson', 'points.json', 'cells.json', 'areas.json']) {
      expect(m.parts[name], name).toEqual({ files: 1, ...size(b.files.get(name)!) });
    }
    // Folder parts: every file under the folder, and the largest of them.
    let totalFiles = 5;
    let totalBytes = 0;
    let totalGzip = 0;
    for (const name of ['streets.json', 'streets.geojson', 'points.json', 'cells.json', 'areas.json']) {
      totalBytes += m.parts[name].bytes;
      totalGzip += m.parts[name].gzipBytes;
    }
    for (const folder of ['cells/', 'street/', 'area/']) {
      const inFolder = [...b.files].filter(([path]) => path.startsWith(folder));
      const sizes = inFolder.map(([path, text]) => ({ file: path, ...size(text), images: (JSON.parse(text) as unknown[]).length }));
      const largest = sizes.reduce((a, c) => (c.bytes > a.bytes ? c : a));
      expect(m.parts[folder], folder).toEqual({
        files: inFolder.length,
        bytes: sizes.reduce((sum, s) => sum + s.bytes, 0),
        gzipBytes: sizes.reduce((sum, s) => sum + s.gzipBytes, 0),
        entries: sizes.reduce((sum, s) => sum + s.images, 0),
        largest,
      });
      totalFiles += inFolder.length;
      totalBytes += m.parts[folder].bytes;
      totalGzip += m.parts[folder].gzipBytes;
    }
    expect(m.parts['street/'].entries).toBe(400 + 1200 * 2 + 30);
    expect(m.parts['cells/'].entries).toBe(1600);
    expect(m.parts['area/'].entries).toBe(20);
    // The total is every file but the manifest itself.
    expect(m.total).toEqual({ files: totalFiles, bytes: totalBytes, gzipBytes: totalGzip });
    expect(b.files.size).toBe(totalFiles + 1);
    expect(m.counts.largestCell).toEqual([...b.cells].sort((a, c) => c[3] - a[3])[0]);
  });

  it('has empty folder parts when there is nothing to write', async () => {
    const b = await build([]);
    expect(b.manifest.parts['cells/']).toEqual({ files: 0, bytes: 0, gzipBytes: 0, entries: 0, largest: null });
    expect(b.manifest.counts).toMatchObject({ read: 0, images: 0, largestCell: null });
  });
});

describe('summaryLines', () => {
  it('names the counts, every part with its sizes, the largest files and the total', async () => {
    const list: PlacedImage[] = [];
    for (let i = 0; i < 1200; i++) list.push(archiveRecord({ placement: address(DAM, [URI.dam]) }));
    list.push(image({ placement: inArea('wd:Q208387', 'Het IJ', [4.9, 52.38]) }), image({ onMap: false }));
    const b = await build(list);
    const lines = summaryLines(b.manifest);
    const all = lines.join('\n');
    expect(all).toContain('read 1202 placed images, 1 not on the map, 1201 in the index');
    expect(all).toContain('1200 address, 0 street, 1 area');
    expect(all).toContain('archive pictures off');
    expect(all).toContain('streets 1 (1 with a line, 0 as a point, 0 without a shape)');
    expect(all).toMatch(/zoom 14: 1\b/);
    const tile = lonLatToTile(DAM[0], DAM[1], 14);
    expect(all).toContain(`largest 14/${tile.x}/${tile.y} with 1200 images`);
    for (const part of Object.keys(b.manifest.parts)) expect(lines.some((line) => line.startsWith(part)), part).toBe(true);
    expect(lines.find((line) => line.startsWith('street/'))).toContain('largest street/902.json: 1000 images');
    expect(lines.find((line) => line.startsWith('total'))).toContain(`${b.manifest.total.files} files`);
    // Sizes are in kB of 1,000 bytes, one decimal.
    const cells = b.manifest.parts['cells/'];
    expect(cells.bytes).toBeGreaterThan(100_000);
    expect(lines.find((line) => line.startsWith('cells/'))).toContain(` ${(cells.bytes / 1000).toFixed(1)} kB plain`);
    expect(lines.find((line) => line.startsWith('cells/'))).toContain(` ${(cells.gzipBytes / 1000).toFixed(1)} kB gzip`);
    // Nothing is wrong with this input, so no line about problems.
    expect(all).not.toContain('problems');
  });

  it('adds a line about problems when there are any', async () => {
    const b = await build([image({ placement: undefined }), image({ sourceId: 'twice' }), image({ sourceId: 'twice' })]);
    expect(summaryLines(b.manifest).at(-1)).toBe('problems: onMapWithoutPlace 1, duplicateIds 1');
  });
});

describe('writeIndex', () => {
  const tmpDirs: string[] = [];
  afterAll(async () => {
    for (const dir of tmpDirs) await fsp.rm(dir, { recursive: true, force: true });
  });

  async function workDir(): Promise<string> {
    const dir = await fsp.mkdtemp(join(os.tmpdir(), 'index-build-'));
    tmpDirs.push(dir);
    return dir;
  }

  async function writePlaced(path: string, list: PlacedImage[]): Promise<void> {
    const writer = openJsonlWriter(path);
    for (const r of list) await writer.write(r);
    await writer.close();
  }

  async function listFiles(dir: string, under = ''): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await fsp.readdir(join(dir, under), { withFileTypes: true })) {
      const rel = under === '' ? entry.name : `${under}/${entry.name}`;
      if (entry.isDirectory()) out.push(...(await listFiles(dir, rel)));
      else out.push(rel);
    }
    return out.sort();
  }

  const sample = (): PlacedImage[] => [
    image({ sourceId: 'pin', placement: address(DAM, [URI.dam]) }),
    archiveRecord({ sourceId: 'view', placement: onStreet(K467, [URI.keizersgracht]) }),
    image({ sourceId: 'ij', placement: inArea('wd:Q208387', 'Het IJ', [4.9, 52.38]) }),
    image({ sourceId: 'hidden', onMap: false }),
  ];

  it('reads the placed images and writes the files of the index into the folder', async () => {
    const dir = await workDir();
    const placedPath = join(dir, 'placed.jsonl.gz');
    const outDir = join(dir, 'out', 'index');
    await writePlaced(placedPath, sample());
    const manifest = await writeIndex({ placedPath, outDir, streets, archivePictures: false });

    const tile = lonLatToTile(DAM[0], DAM[1], 14);
    expect(await listFiles(outDir)).toEqual(
      ['area/1.json', 'areas.json', 'cells.json', `cells/14/${tile.x}/${tile.y}.json`, 'manifest.json', 'points.json', 'street/2190.json', 'street/902.json', 'streets.geojson', 'streets.json'].sort(),
    );
    expect(JSON.parse(await fsp.readFile(join(outDir, 'manifest.json'), 'utf8'))).toEqual(manifest);
    expect(manifest.counts).toMatchObject({ read: 4, images: 3 });
    expect(manifest.parts['street/'].files).toBe(2);
    expect(JSON.parse(await fsp.readFile(join(outDir, 'street/902.json'), 'utf8'))).toMatchObject([{ id: 'rijksmuseum:pin' }]);
    // What is on disk is what the manifest measured.
    expect((await fsp.stat(join(outDir, 'points.json'))).size).toBe(manifest.parts['points.json'].bytes);
    // Nothing is left beside the folder.
    expect(await fsp.readdir(join(dir, 'out'))).toEqual(['index']);
  });

  it('gives byte-identical files on a second run, and removes files of an earlier run that no longer belong', async () => {
    const dir = await workDir();
    const placedPath = join(dir, 'placed.jsonl.gz');
    const outDir = join(dir, 'index');
    await writePlaced(placedPath, [...sample(), archiveRecord({ sourceId: 'old', placement: onStreet(DAM, [URI.kalverstraat]) })]);
    await writeIndex({ placedPath, outDir, streets, archivePictures: false });
    expect(await listFiles(outDir)).toContain('street/2158.json');

    await writePlaced(placedPath, sample());
    await writeIndex({ placedPath, outDir, streets, archivePictures: false });
    const names = await listFiles(outDir);
    expect(names).not.toContain('street/2158.json');
    const first = new Map<string, Buffer>();
    for (const name of names) first.set(name, await fsp.readFile(join(outDir, name)));

    await writeIndex({ placedPath, outDir, streets, archivePictures: false });
    expect(await listFiles(outDir)).toEqual(names);
    for (const name of names) expect((await fsp.readFile(join(outDir, name))).equals(first.get(name)!), name).toBe(true);
  });

  it('clears away what a run that was killed left beside the folder', async () => {
    const dir = await workDir();
    const placedPath = join(dir, 'placed.jsonl.gz');
    const outDir = join(dir, 'index');
    await writePlaced(placedPath, sample());
    await fsp.mkdir(join(dir, 'index.tmp', 'street'), { recursive: true });
    await fsp.writeFile(join(dir, 'index.tmp', 'street', '77777.json'), '[]');
    await fsp.mkdir(join(dir, 'index.old'), { recursive: true });
    await fsp.writeFile(join(dir, 'index.old', 'points.json'), '[]');
    await writeIndex({ placedPath, outDir, streets, archivePictures: false });
    expect((await fsp.readdir(dir)).sort()).toEqual(['index', 'placed.jsonl.gz']);
    expect(await listFiles(outDir)).not.toContain('street/77777.json');
  });

  it('hands the place of a street without a line on to the builder', async () => {
    const dir = await workDir();
    const placedPath = join(dir, 'placed.jsonl.gz');
    await writePlaced(placedPath, [image({ placement: onStreet([4.9001, 52.3701], [URI.achterom]) })]);
    const shapes = async (outDir: string): Promise<unknown[]> => (JSON.parse(await fsp.readFile(join(outDir, 'streets.geojson'), 'utf8')) as { features: { geometry: unknown }[] }).features.map((f) => f.geometry);

    const without = await writeIndex({ placedPath, outDir: join(dir, 'a'), streets, archivePictures: false });
    expect(without.counts).toMatchObject({ streetsAsPoint: 0, streetsWithoutShape: 1 });
    expect(await shapes(join(dir, 'a'))).toEqual([]);

    const withPlace = await writeIndex({ placedPath, outDir: join(dir, 'b'), streets, archivePictures: false, streetPlace: () => [4.9001, 52.3701] });
    expect(withPlace.counts).toMatchObject({ streetsAsPoint: 1, streetsWithoutShape: 0 });
    expect(await shapes(join(dir, 'b'))).toEqual([{ type: 'Point', coordinates: [4.9001, 52.3701] }]);
  });

  it('says which stage to run when the placed images are missing, and leaves an earlier index in place', async () => {
    const dir = await workDir();
    const placedPath = join(dir, 'placed.jsonl.gz');
    const outDir = join(dir, 'index');
    await writePlaced(placedPath, sample());
    await writeIndex({ placedPath, outDir, streets, archivePictures: false });
    const before = await listFiles(outDir);

    await expect(writeIndex({ placedPath: join(dir, 'nothing.jsonl.gz'), outDir, streets, archivePictures: false })).rejects.toThrow(/merge/);
    expect(await listFiles(outDir)).toEqual(before);
  });

  it('leaves an earlier index in place when the input cannot be read to the end', async () => {
    const dir = await workDir();
    const placedPath = join(dir, 'placed.jsonl.gz');
    const outDir = join(dir, 'index');
    await writePlaced(placedPath, sample());
    await writeIndex({ placedPath, outDir, streets, archivePictures: false });
    const before = await listFiles(outDir);
    const manifestBefore = await fsp.readFile(join(outDir, 'manifest.json'));

    const whole = await fsp.readFile(placedPath);
    const cut = join(dir, 'cut.jsonl.gz');
    await fsp.writeFile(cut, whole.subarray(0, whole.length - 20));
    await expect(writeIndex({ placedPath: cut, outDir, streets, archivePictures: false })).rejects.toThrow();
    expect(await listFiles(outDir)).toEqual(before);
    expect((await fsp.readFile(join(outDir, 'manifest.json'))).equals(manifestBefore)).toBe(true);
    expect((await fsp.readdir(dir)).sort()).toEqual(['cut.jsonl.gz', 'index', 'placed.jsonl.gz']);
  });
});

describe('runIndex, the work of the stage', () => {
  const made: string[] = [];
  afterAll(async () => {
    for (const dir of made) await fsp.rm(dir, { recursive: true, force: true });
  });

  it('reads the street list and the places of streets without a line from the files of build:geo', async () => {
    const dir = await fsp.mkdtemp(join(os.tmpdir(), 'index-stage-'));
    made.push(dir);
    const kromme = 'https://adamlink.nl/geo/street/kromme-gang/8';
    const weg = 'https://adamlink.nl/geo/street/weg-pad/9';
    const list: Street[] = [
      ...STREETS,
      { uri: kromme, name: 'Kromme Gang', altNames: [], lines: [], wikidata: 'Q111' },
      { uri: weg, name: 'Weg Pad', altNames: [], lines: [] },
    ];
    const geo = join(dir, 'geo');
    await fsp.mkdir(geo);
    await fsp.writeFile(join(geo, 'streets.json'), JSON.stringify(list));
    await fsp.writeFile(join(geo, 'hist-addresses.json'), JSON.stringify({ [URI.achterom]: { '1': [[1876, 4.9, 52.37]], '3': [[1876, 4.9002, 52.3702]], '5': [[1909, 4.9004, 52.3704]] } }));
    await fsp.writeFile(join(geo, 'bag-numbers.json'), '{}');
    await fsp.writeFile(join(geo, 'wikidata-coords.json'), JSON.stringify({ Q111: [4.9011, 52.3711] }));
    const placedPath = join(dir, 'placed.jsonl.gz');
    const writer = openJsonlWriter(placedPath);
    for (const r of [
      image({ placement: onStreet([4.9002, 52.3702], [URI.achterom]) }),
      image({ placement: onStreet([4.9011, 52.3711], [kromme]) }),
      image({ placement: address([4.95, 52.35], [weg]) }),
      image({ placement: onStreet(DAM, [URI.dam]) }),
    ]) {
      await writer.write(r);
    }
    await writer.close();

    const outDir = join(dir, 'index');
    const manifest = await runIndex({ placedPath, outDir, archivePictures: false, dirs: { raw: join(dir, 'no-raw'), scout: join(dir, 'no-scout'), work: geo } });
    expect(manifest.counts).toMatchObject({ images: 4, streets: 4, streetsWithLine: 1, streetsAsPoint: 2, streetsWithoutShape: 1 });
    const features = (JSON.parse(await fsp.readFile(join(outDir, 'streets.geojson'), 'utf8')) as { features: { id: number; geometry: { type: string; coordinates: unknown } }[] }).features;
    expect(features.map((f) => [f.id, f.geometry.type, f.geometry.type === 'Point' ? f.geometry.coordinates : null])).toEqual([
      [7, 'Point', [4.9002, 52.3702]], // the middle of its three addresses
      [8, 'Point', [4.9011, 52.3711]], // no address: where Wikidata puts it
      [902, 'MultiLineString', null],
      // Weg Pad (9) has neither: no feature, although an address pin names it
    ]);
    expect(JSON.parse(await fsp.readFile(join(outDir, 'manifest.json'), 'utf8'))).toEqual(manifest);
  });
});
