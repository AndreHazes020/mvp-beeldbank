import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BagAddress } from '../src/geo/addresses.ts';
import { makeStreetIndex, type Street } from '../src/geo/streets.ts';
import { openJsonlWriter } from '../src/lib/files.ts';
import { distanceM } from '../src/lib/geo.ts';
import {
  ADDRESS_TEST,
  AddressImages,
  addressTest,
  buildingClass,
  collectAddresses,
  drawSamples,
  harvestNotes,
  indexParts,
  indexSummary,
  isWaitingForSize,
  mergeFacts,
  newImageCounter,
  renderMarkdown,
  runMeasure,
  stages,
  withMergeMarks,
  type MeasurePaths,
  type Step1Report,
  type TestAddress,
} from '../src/measure.ts';
import { WHY } from '../src/place/placement.ts';
import type { PlacedImage, Placement } from '../src/schema.ts';

// ---------------------------------------------------------------------------------------------
// Hand-made data

/** A spot in the middle of Amsterdam. Everything in these tests lies around it. */
const HERE: [number, number] = [4.9, 52.37];
const M_PER_DEGREE_LAT = 111_195.08;

/** The position `metres` north of `from`. */
function north(metres: number, from: [number, number] = HERE): [number, number] {
  return [from[0], from[1] + metres / M_PER_DEGREE_LAT];
}

const A_STREET = 'https://adamlink.nl/geo/street/a-straat/1';
const B_STREET = 'https://adamlink.nl/geo/street/b-straat/2';
const GONE_STREET = 'https://adamlink.nl/geo/street/gone/3';
const A_BAG = '0363300000000001';
const B_BAG = '0363300000000002';

function street(o: Partial<Street> & { uri: string; name: string }): Street {
  return { altNames: [], lines: [], ...o };
}

const STREETS = makeStreetIndex([
  street({ uri: A_STREET, name: 'A-straat', bagId: A_BAG }),
  street({ uri: B_STREET, name: 'B-straat', bagId: B_BAG }),
  street({ uri: GONE_STREET, name: 'Verdwenen steeg' }),
]);

function pin(at: [number, number], streetUris: string[] = []): Placement {
  return { precision: 'address', method: 'hisgis', lon: at[0], lat: at[1], streetUris };
}
function onStreet(uri: string, at: [number, number] = HERE): Placement {
  return { precision: 'street', method: 'street', lon: at[0], lat: at[1], streetUris: [uri] };
}
function inArea(at: [number, number], streetUris: string[] = []): Placement {
  return { precision: 'area', method: 'area', lon: at[0], lat: at[1], streetUris, areaKey: 'wd:Q1', areaName: 'Een buurt' };
}

let nextId = 0;
/** An image on the map, not for sale, unless told otherwise. */
function image(o: Partial<PlacedImage> = {}): PlacedImage {
  const source = o.source ?? 'saa';
  const sourceId = o.sourceId ?? String(++nextId);
  return {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    kind: 'photo',
    title: 'Een titel',
    makers: [],
    yearFrom: 1900,
    yearTo: 1900,
    rightsRaw: '',
    rightsOpen: false,
    credit: '',
    placeHints: [],
    onMap: true,
    group: 3,
    forSale: false,
    saleBlockedBy: ['not-open'],
    sensitive: false,
    sizes: [],
    frameKind: 'photo',
    ...o,
  };
}
/** An image that is for sale: open rights, a print file, sharp at the two smallest sizes. */
function forSale(o: Partial<PlacedImage> = {}): PlacedImage {
  return image({
    source: 'rijksmuseum',
    rightsRaw: 'https://creativecommons.org/publicdomain/mark/1.0/',
    rightsOpen: true,
    printUrl: 'https://example.org/full.jpg',
    width: 3000,
    height: 2000,
    group: 1,
    forSale: true,
    saleBlockedBy: [],
    sizes: ['20x30', '30x40'],
    ...o,
  });
}

function imagesOf(list: PlacedImage[]): AddressImages {
  const images = new AddressImages();
  for (const r of list) images.add(r);
  return images;
}

function address(o: Partial<BagAddress> & { id: string }): BagAddress {
  return { streetBagId: A_BAG, street: 'A-straat', number: '1', lon: HERE[0], lat: HERE[1], status: 'Naamgeving uitgegeven', ...o };
}

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'measure-test-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------

describe('the address rule: which images count for an address', () => {
  it('counts a pin for sale 100 m away as a print to offer', () => {
    const images = imagesOf([forSale({ placement: pin(north(100), [B_STREET]) })]);
    const c = images.countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.print).toEqual({ onStreet: 0, near: 1, total: 1 });
    expect(c.any).toEqual({ onStreet: 0, near: 1, total: 1 });
  });

  it('does not count a pin for sale 200 m away on another street', () => {
    const images = imagesOf([forSale({ placement: pin(north(200), [B_STREET]) })]);
    const c = images.countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.print.total).toBe(0);
    expect(c.any.total).toBe(0);
  });

  it('counts a street-level image for sale on the own street, however far its marker is', () => {
    const images = imagesOf([forSale({ placement: onStreet(A_STREET, north(2000)) })]);
    const c = images.countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.print).toEqual({ onStreet: 1, near: 0, total: 1 });
  });

  it('counts a pin for sale on the own street that lies farther than 150 m', () => {
    const images = imagesOf([forSale({ placement: pin(north(900), [A_STREET]) })]);
    expect(imagesOf([]).countsFor(HERE[0], HERE[1], [A_STREET]).print.total).toBe(0);
    expect(images.countsFor(HERE[0], HERE[1], [A_STREET]).print).toEqual({ onStreet: 1, near: 0, total: 1 });
  });

  it('does not count a street-level image of another street, even when its marker is 10 m away', () => {
    const images = imagesOf([forSale({ placement: onStreet(B_STREET, north(10)) })]);
    const c = images.countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.print.total).toBe(0);
    expect(c.any.total).toBe(0);
  });

  it('counts an image that is not for sale under "any image" only', () => {
    const images = imagesOf([image({ placement: pin(north(100)) }), image({ placement: onStreet(A_STREET) })]);
    const c = images.countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.print).toEqual({ onStreet: 0, near: 0, total: 0 });
    expect(c.any).toEqual({ onStreet: 1, near: 1, total: 2 });
  });

  it('never counts an image that is not on the map', () => {
    const images = imagesOf([
      forSale({ onMap: false, yearFrom: undefined, yearTo: undefined, placement: pin(north(20), [A_STREET]) }),
      forSale({ onMap: false, placement: undefined }),
    ]);
    const c = images.countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.any.total).toBe(0);
    expect(c.print.total).toBe(0);
  });

  it('never counts an area image: not by distance and not through a street it names', () => {
    const images = imagesOf([forSale({ placement: inArea(north(5)) }), forSale({ placement: inArea(north(5), [A_STREET]) })]);
    const c = images.countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.print).toEqual({ onStreet: 0, near: 0, total: 0 });
    expect(c.any).toEqual({ onStreet: 0, near: 0, total: 0 });
    expect(images.areaImagesLeftOut).toBe(2);
  });

  it('counts a pin at 150 m and not one at 151 m', () => {
    const at150 = north(149.99);
    const at151 = north(151);
    expect(distanceM(HERE[0], HERE[1], at150[0], at150[1])).toBeLessThanOrEqual(150);
    expect(distanceM(HERE[0], HERE[1], at151[0], at151[1])).toBeGreaterThan(150);
    expect(imagesOf([forSale({ placement: pin(at150) })]).countsFor(HERE[0], HERE[1], []).print.near).toBe(1);
    expect(imagesOf([forSale({ placement: pin(at151) })]).countsFor(HERE[0], HERE[1], []).print.near).toBe(0);
  });

  it('measures the 150 m in every direction, east and west too', () => {
    // 150 m east is about 0.00221 degrees of longitude at this latitude.
    const east: [number, number] = [HERE[0] + 0.0021, HERE[1]];
    const farEast: [number, number] = [HERE[0] + 0.0023, HERE[1]];
    expect(distanceM(HERE[0], HERE[1], east[0], east[1])).toBeLessThan(150);
    expect(distanceM(HERE[0], HERE[1], farEast[0], farEast[1])).toBeGreaterThan(150);
    const images = imagesOf([forSale({ placement: pin(east) }), forSale({ placement: pin(farEast) }), forSale({ placement: pin([HERE[0] - 0.0021, HERE[1]]) })]);
    expect(images.countsFor(HERE[0], HERE[1], []).print.near).toBe(2);
  });

  it('counts an image once in the total when it is both on the street and within 150 m', () => {
    const images = imagesOf([
      forSale({ placement: pin(north(50), [A_STREET]) }), // both
      forSale({ placement: pin(north(60), [B_STREET]) }), // near only
      forSale({ placement: onStreet(A_STREET) }), // street only
      forSale({ placement: pin(north(70), [A_STREET, A_STREET]) }), // the street named twice
    ]);
    const c = images.countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.print).toEqual({ onStreet: 3, near: 3, total: 4 });
  });

  it('uses only the 150 m rule for an address whose street is not in the street list', () => {
    const images = imagesOf([forSale({ placement: pin(north(100), [A_STREET]) }), forSale({ placement: onStreet(A_STREET) })]);
    expect(images.countsFor(HERE[0], HERE[1], []).print).toEqual({ onStreet: 0, near: 1, total: 1 });
  });

  it('counts an open image that waits for its pixel size only under "print or waiting"', () => {
    const waiting = image({ source: 'rijksmuseum', rightsRaw: 'x', rightsOpen: true, group: 1, saleBlockedBy: ['not-sharp'], placement: pin(north(100)) });
    const tooSmall = image({ source: 'rijksmuseum', rightsRaw: 'x', rightsOpen: true, group: 1, saleBlockedBy: ['not-sharp'], width: 300, height: 200, placement: pin(north(100)) });
    const c = imagesOf([waiting, tooSmall, forSale({ placement: onStreet(A_STREET) })]).countsFor(HERE[0], HERE[1], [A_STREET]);
    expect(c.print).toEqual({ onStreet: 1, near: 0, total: 1 });
    expect(c.printOrWaiting).toEqual({ onStreet: 1, near: 1, total: 2 });
    expect(c.any).toEqual({ onStreet: 1, near: 2, total: 3 });
  });

  it('can take more images after a first question', () => {
    const images = imagesOf([forSale({ placement: pin(north(10)) })]);
    expect(images.countsFor(HERE[0], HERE[1], []).print.near).toBe(1);
    images.add(forSale({ placement: pin(north(20)) }));
    expect(images.countsFor(HERE[0], HERE[1], []).print.near).toBe(2);
  });
});

describe('which addresses are tested', () => {
  it('sorts a building year into its class', () => {
    expect(buildingClass(1939)).toBe('before-1940');
    expect(buildingClass(1625)).toBe('before-1940');
    expect(buildingClass(1940)).toBe('1940-or-later');
    expect(buildingClass(2019)).toBe('1940-or-later');
    expect(buildingClass('unknown')).toBe('unknown-year');
    expect(buildingClass(undefined)).toBe('no-building');
  });

  /** 1,000 addresses along a line: the building year depends on the position. */
  function population(): BagAddress[] {
    const list: BagAddress[] = [];
    for (let i = 0; i < 1000; i++) {
      list.push(address({ id: `0363200000${String(i).padStart(6, '0')}`, number: String(i), lon: 4.8 + i / 10_000, status: i % 10 === 9 ? 'Naamgeving ingetrokken' : 'Naamgeving uitgegeven' }));
    }
    return list;
  }
  /** First 400 positions: built 1900. Next 400: built 1960. Then 100 with an unknown year and 100 without a building. */
  function yearAt(lon: number): number | 'unknown' | undefined {
    const i = Math.round((lon - 4.8) * 10_000);
    if (i < 400) return 1900;
    if (i < 800) return 1960;
    if (i < 900) return 'unknown';
    return undefined;
  }

  it('splits the addresses in use into "before 1940 with a known year" and everything else', async () => {
    const got = await collectAddresses(population(), yearAt);
    expect(got.population).toEqual({
      addresses: 1000,
      inUse: 900,
      notInUse: 100,
      perClass: { 'before-1940': 360, '1940-or-later': 360, 'unknown-year': 90, 'no-building': 90 },
      inWeesp: 0,
    });
    expect(got.prewar).toHaveLength(360);
    expect(got.rest).toHaveLength(540);
    expect(got.prewar.every((a) => a.building === 1900)).toBe(true);
    expect(new Set(got.rest.map((a) => a.building))).toEqual(new Set([1960, 'unknown', 'none']));
    expect([...got.prewar, ...got.rest].some((a) => a.id.endsWith('9'))).toBe(false); // withdrawn addresses are never tested
  });

  it('reads an async list of addresses as well', async () => {
    async function* later(): AsyncGenerator<BagAddress> {
      yield* population();
    }
    expect((await collectAddresses(later(), yearAt)).population.inUse).toBe(900);
  });

  it('counts the addresses on streets numbered by Weesp', async () => {
    const got = await collectAddresses([address({ id: '1' }), address({ id: '2', streetBagId: '0457300000000007' })], () => 1950);
    expect(got.population.inWeesp).toBe(1);
    expect(got.rest.map((a) => a.inWeesp)).toEqual([false, true]);
  });

  it('draws the same 400 addresses for the same seed', async () => {
    const got = await collectAddresses(population(), yearAt);
    const first = drawSamples(got);
    const second = drawSamples(got);
    expect(first).toEqual(second);
    expect(first.prewar).toHaveLength(200);
    expect(first.rest).toHaveLength(200);
    expect(new Set([...first.prewar, ...first.rest].map((a) => a.id)).size).toBe(400);
    expect(first.prewar.every((a) => a.building === 1900)).toBe(true);
  });

  it('draws the same addresses when the address file comes in another order', async () => {
    const straight = drawSamples(await collectAddresses(population(), yearAt));
    const turned = drawSamples(await collectAddresses(population().reverse(), yearAt));
    expect(turned).toEqual(straight);
  });

  it('draws other addresses for another seed, and uses seed 2026 and 200 addresses when not told', async () => {
    const got = await collectAddresses(population(), yearAt);
    expect(ADDRESS_TEST.seed).toBe(2026);
    expect(ADDRESS_TEST.perSample).toBe(200);
    expect(drawSamples(got, 200, 2026)).toEqual(drawSamples(got));
    expect(drawSamples(got, 200, 7).prewar.map((a) => a.id)).not.toEqual(drawSamples(got).prewar.map((a) => a.id));
  });

  it('takes every address when there are fewer than asked', async () => {
    const got = await collectAddresses(population().slice(0, 50), yearAt);
    const drawn = drawSamples(got);
    expect(drawn.prewar).toHaveLength(45);
    expect(drawn.rest).toHaveLength(0);
  });
});

describe('the address test', () => {
  const candidates: { prewar: TestAddress[]; rest: TestAddress[] } = {
    prewar: [
      // 100 m from a pin for sale
      { id: 'p1', street: 'A-straat', number: '1', streetBagId: A_BAG, lon: HERE[0], lat: HERE[1], building: 1900, inWeesp: false },
      // on a street nobody knows, far from everything
      { id: 'p2', street: 'Nieuwe laan', number: '2', streetBagId: '0363300000000099', lon: 4.95, lat: 52.3, building: 1920, inWeesp: false },
      // on B-straat (one street-level image, not for sale), far from every pin
      { id: 'p3', street: 'B-straat', number: '3', streetBagId: B_BAG, lon: 4.8, lat: 52.4, building: 1890, inWeesp: false },
    ],
    rest: [
      // on A-straat, far away: the street-level print on A-straat counts
      { id: 'r1', street: 'A-straat', number: '900', streetBagId: A_BAG, lon: 4.99, lat: 52.33, building: 1975, inWeesp: false },
      { id: 'r2', street: 'Nieuwe laan', number: '4', streetBagId: '0363300000000099', lon: 4.951, lat: 52.3, building: 'none', inWeesp: true },
    ],
  };
  const population = { addresses: 6, inUse: 5, notInUse: 1, perClass: { 'before-1940': 3, '1940-or-later': 1, 'unknown-year': 0, 'no-building': 1 }, inWeesp: 1 };
  const images = imagesOf([
    forSale({ placement: pin(north(100)) }),
    forSale({ placement: onStreet(A_STREET, north(3000)) }),
    image({ placement: onStreet(B_STREET, north(3000)) }),
    forSale({ placement: inArea([4.95, 52.3]) }), // right on top of p2 and r2: an area never counts
  ]);

  it('reports the share with a print and the share with any image, for both samples', () => {
    const result = addressTest({ ...candidates, population }, images, STREETS);
    expect(result.seed).toBe(2026);
    expect(result.nearM).toBe(150);
    expect(result.prewarBefore).toBe(1940);
    expect(result.population).toEqual(population);

    expect(result.prewar.candidates).toBe(3);
    expect(result.prewar.tested).toBe(3);
    expect(result.prewar.withPrint).toBe(1);
    expect(result.prewar.withAny).toBe(2);
    expect(result.prewar.sharePrint).toBeCloseTo(1 / 3, 6);
    expect(result.prewar.shareAny).toBeCloseTo(2 / 3, 6);
    expect(result.prewar.withPrintOrWaiting).toBe(1);
    expect(result.prewar.printVia).toEqual({ streetOnly: 0, nearOnly: 0, both: 1 });
    expect(result.prewar.anyVia).toEqual({ streetOnly: 1, nearOnly: 0, both: 1 });

    expect(result.rest.tested).toBe(2);
    expect(result.rest.withPrint).toBe(1);
    expect(result.rest.withAny).toBe(1);
    expect(result.rest.printVia).toEqual({ streetOnly: 1, nearOnly: 0, both: 0 });
    expect(result.rest.perClass).toEqual({ 'before-1940': 0, '1940-or-later': 1, 'unknown-year': 0, 'no-building': 1 });
    expect(result.rest.inWeesp).toBe(1);
    expect(result.areaImagesLeftOut).toBe(1);
  });

  it('also reports the addresses with a print within 150 m, leaving out prints elsewhere on the own street', async () => {
    // The plan's rule counts an image for sale anywhere on the own street. On a long street that
    // image can be far away, so the stricter count stands next to it.
    const images = imagesOf([
      forSale({ placement: onStreet(A_STREET) }), // somewhere on A-straat
      forSale({ placement: pin(north(100)) }), // an address 100 m north of HERE
    ]);
    const list = [
      address({ id: '0363200000000001', number: '1' }), // on A-straat and 100 m from the pin: both
      address({ id: '0363200000000002', number: '2', lat: 52.45 }), // on A-straat, far from the pin: street only
      address({ id: '0363200000000003', number: '3', streetBagId: B_BAG, street: 'B-straat', lat: north(60)[1] }), // B-straat, 40 m from the pin: near only
      address({ id: '0363200000000004', number: '4', streetBagId: B_BAG, street: 'B-straat', lat: 52.45 }), // nothing
    ];
    const test = addressTest(await collectAddresses(list, () => 1900), images, STREETS);
    expect(test.prewar).toMatchObject({ tested: 4, withPrint: 3, withPrintNear: 2, sharePrint: 0.75, sharePrintNear: 0.5 });
    expect(test.prewar.printVia).toEqual({ streetOnly: 1, nearOnly: 1, both: 1 });
    expect(test.rest).toMatchObject({ tested: 0, withPrintNear: 0, sharePrintNear: 0 });
  });

  it('lists every tested address with its counts and the street it was matched to', () => {
    const result = addressTest({ ...candidates, population }, images, STREETS);
    const byId = new Map([...result.prewar.addresses, ...result.rest.addresses].map((a) => [a.id, a]));
    expect(byId.size).toBe(5);
    expect(byId.get('p1')).toMatchObject({
      street: 'A-straat',
      number: '1',
      building: 1900,
      streetUris: [A_STREET],
      print: { onStreet: 1, near: 1, total: 2 },
      any: { onStreet: 1, near: 1, total: 2 },
      hasPrint: true,
      hasAny: true,
    });
    expect(byId.get('p2')).toMatchObject({ streetUris: [], print: { total: 0 }, any: { total: 0 }, hasPrint: false, hasAny: false });
    expect(byId.get('p3')).toMatchObject({ streetUris: [B_STREET], print: { total: 0 }, any: { onStreet: 1, near: 0, total: 1 }, hasPrint: false, hasAny: true });
    expect(byId.get('r1')).toMatchObject({ print: { onStreet: 1, near: 0, total: 1 }, hasPrint: true });
    expect(byId.get('r2')).toMatchObject({ building: 'none', inWeesp: true, hasAny: false });
  });

  it('says whether the checkpoint of 50 pre-war addresses with a print is reached', () => {
    const result = addressTest({ ...candidates, population }, images, STREETS);
    expect(result.checkpoint).toEqual({ needed: 50, have: 1, reached: false });

    const many: TestAddress[] = Array.from({ length: 60 }, (_, i) => ({ ...candidates.prewar[0], id: `m${i}` }));
    const good = addressTest({ prewar: many, rest: [], population }, images, STREETS);
    expect(good.checkpoint).toEqual({ needed: 50, have: 60, reached: true });
    expect(good.rest.sharePrint).toBe(0); // an empty sample gives 0, not "not a number"
  });

  it('also reports the most the print share can become when the missing pixel sizes are known', () => {
    const waiting = image({ source: 'rijksmuseum', rightsRaw: 'x', rightsOpen: true, group: 1, saleBlockedBy: ['not-sharp'], placement: pin([4.95, 52.3]) });
    const more = imagesOf([forSale({ placement: pin(north(100)) }), waiting]);
    const result = addressTest({ ...candidates, population }, more, STREETS);
    // p1 has a print; p2 has only the open image that waits for its pixel size
    expect(result.prewar).toMatchObject({ withPrint: 1, withPrintOrWaiting: 2, withAny: 2 });
    expect(result.prewar.sharePrintOrWaiting).toBeCloseTo(2 / 3, 6);
    const p2 = result.prewar.addresses.find((a) => a.id === 'p2');
    expect(p2).toMatchObject({ hasPrint: false, hasPrintOrWaiting: true, hasAny: true, printOrWaiting: { onStreet: 0, near: 1, total: 1 } });
    expect(result.checkpoint.have).toBe(1); // the checkpoint counts prints that can be offered now
  });

  it('tests at most 200 addresses per sample, the same ones every time', () => {
    const many: TestAddress[] = Array.from({ length: 500 }, (_, i) => ({ ...candidates.prewar[0], id: `m${String(i).padStart(3, '0')}` }));
    const one = addressTest({ prewar: many, rest: [], population }, images, STREETS);
    const two = addressTest({ prewar: [...many].reverse(), rest: [], population }, images, STREETS);
    expect(one.prewar.candidates).toBe(500);
    expect(one.prewar.tested).toBe(200);
    expect(one.prewar.addresses.map((a) => a.id)).toEqual(two.prewar.addresses.map((a) => a.id));
    // every one of them has a print: the share is of the 200 tested, not of the 500 there are
    expect(one.prewar.withPrint).toBe(200);
    expect(one.prewar.sharePrint).toBe(1);
    expect(one.prewar.sharePrintOrWaiting).toBe(1);
    expect(one.prewar.shareAny).toBe(1);
  });

  it('reaches the checkpoint with exactly 50 pre-war addresses with a print, and not with 49', () => {
    // copies of p1 (a print within 100 m) and of p2 (nothing but an area image)
    const withPrint = (n: number): TestAddress[] => Array.from({ length: n }, (_, i) => ({ ...candidates.prewar[0], id: `w${i}` }));
    const without = (n: number): TestAddress[] => Array.from({ length: n }, (_, i) => ({ ...candidates.prewar[1], id: `n${i}` }));
    const at50 = addressTest({ prewar: [...withPrint(50), ...without(150)], rest: [], population }, images, STREETS);
    expect(at50.prewar.tested).toBe(200);
    expect(at50.checkpoint).toEqual({ needed: 50, have: 50, reached: true });
    const at49 = addressTest({ prewar: [...withPrint(49), ...without(151)], rest: [], population }, images, STREETS);
    expect(at49.checkpoint).toEqual({ needed: 50, have: 49, reached: false });
  });
});

describe('counting the images', () => {
  const set: PlacedImage[] = [
    // archive: a photo with the mark on a street, a drawing without mark at an address, a photo without place, a map without date
    image({ source: 'saa', sourceId: 'a1', kind: 'photo', rightsRaw: 'Auteursrechtvrij', rightsOpen: true, group: 2, placement: onStreet(A_STREET) }),
    image({ source: 'saa', sourceId: 'a2', kind: 'drawing', rightsRaw: 'Stadsarchief Amsterdam', placement: pin(HERE, [A_STREET]) }),
    image({ source: 'saa', sourceId: 'a3', kind: 'photo', rightsRaw: 'Auteursrechtvrij', rightsOpen: true, group: 2, onMap: false }),
    image({ source: 'saa-monuments', sourceId: 'a4', kind: 'map', onMap: false, yearFrom: undefined, yearTo: undefined, placement: onStreet(B_STREET) }),
    // archive record joined to a Commons file: its rights line is the file's, not the archive's
    forSale({ source: 'saa', sourceId: 'a5', kind: 'photo', rightsRaw: 'Public domain', commonsPageId: 77, sizes: ['20x30', '30x40', '50x70'], placement: pin(HERE, [A_STREET]) }),
    // open collections
    forSale({ source: 'rijksmuseum', sourceId: 'r1', kind: 'print', placement: inArea(HERE) }),
    forSale({ source: 'rijksmuseum', sourceId: 'r2', kind: 'print', onMap: false, yearFrom: undefined, yearTo: undefined, placement: onStreet(A_STREET) }),
    image({ source: 'rijksmuseum', sourceId: 'r3', kind: 'photo', rightsRaw: 'x', rightsOpen: true, group: 1, saleBlockedBy: ['not-sharp', 'sensitive'], sensitive: true, placement: pin(HERE) }),
    image({ source: 'commons-saa', sourceId: 'c1', kind: 'other', onMap: false, placement: pin(HERE) }),
  ];

  function count(list: PlacedImage[]) {
    const counter = newImageCounter();
    for (const r of list) counter.add(r);
    return counter.finish();
  }

  it('counts place, date, map, precision, method, group, sale and sizes over all images', () => {
    const { images } = count(set);
    expect(images.all).toMatchObject({
      total: 9,
      withPlace: 8,
      withYear: 7,
      withPlaceAndYear: 6,
      onMap: 5,
      precision: { address: 4, street: 3, area: 1 },
      onMapPrecision: { address: 3, street: 1, area: 1 },
      method: { hisgis: 4, street: 3, area: 1 },
      group: { '1': 4, '2': 2, '3': 3 },
      onMapGroup: { '1': 3, '2': 1, '3': 1 },
      forSale: 3,
      forSaleOnMap: 2,
      forSaleOnMapPrecision: { address: 1, street: 0, area: 1 },
      sizesForSaleOnMap: { '20x30': 2, '30x40': 2, '50x70': 1, '70x100': 0 },
      sensitive: 1,
    });
    // every reason the schema knows has its count, also when it is 0
    expect(images.all.saleBlocksOnMap).toEqual({ 'not-open': 2, 'no-print-file': 0, 'not-sharp': 1, sensitive: 1, 'after-1945-unchecked': 0, 'maker-rights': 0, 'archive-names-holder': 0, 'setting-off': 0 });
    expect(images.all.offMapWhy).toEqual({ 'not a picture': 1, 'no place and no date': 0, 'no place': 1, 'no date': 2, other: 0 });
  });

  it('keeps the counts per source and per kind inside a source', () => {
    const { images } = count(set);
    expect(Object.keys(images.perSource)).toEqual(['saa', 'saa-monuments', 'rijksmuseum', 'commons-saa']);
    expect(images.perSource.saa.total).toBe(4);
    expect(images.perSource.saa.onMap).toBe(3);
    expect(images.perSource.saa.perKind.photo.total).toBe(3);
    expect(images.perSource.saa.perKind.drawing.onMap).toBe(1);
    expect(images.perSource.rijksmuseum.forSaleOnMap).toBe(1);
    expect(images.perSource.rijksmuseum.perKind.print.forSale).toBe(2);
    expect(images.perKind.photo.total).toBe(4);
    const sum = Object.values(images.perSource).reduce((n, s) => n + s.total, 0);
    expect(sum).toBe(images.all.total);
  });

  it('sums the archive records per kind; without merge statistics the mark is read from the rights line', () => {
    const { archive } = count(set);
    expect(archive.sources).toEqual(['saa', 'saa-monuments']);
    expect(archive.markFrom).toBe('rights line');
    // a5 was joined to a Commons file: its rights line is the Commons licence, so its mark is not known here
    expect(archive.all).toEqual({ records: 5, withPlace: 4, withYear: 4, withPlaceAndYear: 3, onMap: 3, withMark: 2, onMapWithMark: 1, joined: 1, markUnknown: 1 });
    expect(archive.perKind.photo).toEqual({ records: 3, withPlace: 2, withYear: 3, withPlaceAndYear: 2, onMap: 2, withMark: 2, onMapWithMark: 1, joined: 1, markUnknown: 1 });
    expect(archive.perKind.drawing).toMatchObject({ records: 1, onMap: 1, withMark: 0 });
    expect(archive.perKind.map).toMatchObject({ records: 1, withPlace: 1, withYear: 0, onMap: 0 });
    expect(archive.perSource['saa-monuments'].records).toBe(1);
    expect(archive.perSource.saa.records).toBe(4);
  });

  it('takes the mark counts from the merge statistics, which know the archive record of a joined image', () => {
    const marks = (withArchiveMark: number, onMapWithArchiveMark: number) => ({ withArchiveMark, onMapWithArchiveMark });
    const stats = {
      bySource: {
        saa: { ...marks(3, 2), byKind: { photo: marks(3, 2), drawing: marks(0, 0) } },
        'saa-monuments': { ...marks(0, 0), byKind: { map: marks(0, 0) } },
        rijksmuseum: { ...marks(0, 0), byKind: { print: marks(0, 0) } },
      },
    };
    const archive = withMergeMarks(count(set).archive, stats);
    expect(archive.markFrom).toBe('merge statistics');
    expect(archive.all).toEqual({ records: 5, withPlace: 4, withYear: 4, withPlaceAndYear: 3, onMap: 3, withMark: 3, onMapWithMark: 2, joined: 1, markUnknown: 0 });
    expect(archive.perKind.photo).toMatchObject({ withMark: 3, onMapWithMark: 2, markUnknown: 0 });
    expect(archive.perKind.drawing).toMatchObject({ withMark: 0, markUnknown: 0 });
    expect(archive.perSource.saa).toMatchObject({ withMark: 3, onMapWithMark: 2, markUnknown: 0 });
  });

  it('keeps its own mark counts when the merge statistics do not have them for every archive source and kind', () => {
    const own = count(set).archive;
    expect(withMergeMarks(own, null)).toEqual(own);
    expect(withMergeMarks(own, { bySource: { saa: { withArchiveMark: 3 } } })).toEqual(own);
    expect(withMergeMarks(own, { bySource: { saa: { withArchiveMark: 3, onMapWithArchiveMark: 2, byKind: { photo: { withArchiveMark: 3, onMapWithArchiveMark: 2 } } } } })).toEqual(own);
  });

  it('sums the images for sale on the map per source, with the sizes that pass', () => {
    const { forSale: sale } = count(set);
    expect(sale.all).toEqual({ onMap: 5, forSaleOnMap: 2, forSaleOffMap: 1, sizes: { '20x30': 2, '30x40': 2, '50x70': 1, '70x100': 0 }, precision: { address: 1, street: 0, area: 1 }, waitingForSizeOnMap: 0 });
    expect(sale.perSource.saa.forSaleOnMap).toBe(1);
    expect(sale.perSource.rijksmuseum).toMatchObject({ forSaleOnMap: 1, forSaleOffMap: 1 });
    expect(sale.perSource['saa-monuments'].forSaleOnMap).toBe(0);
  });

  it('counts open images that wait for the pixel size of their print file apart from the rest', () => {
    const open = { source: 'rijksmuseum', rightsRaw: 'x', rightsOpen: true, group: 1, printUrl: 'https://example.org/full.jpg' } as const;
    const { images, forSale: sale } = count([
      image({ ...open, saleBlockedBy: ['not-sharp'], placement: pin(HERE) }), // waiting, on the map
      image({ ...open, saleBlockedBy: ['not-sharp'], onMap: false }), // waiting, not on the map
      image({ ...open, saleBlockedBy: ['not-sharp'], width: 300, height: 200, placement: pin(HERE) }), // size known: really not sharp
      image({ ...open, saleBlockedBy: ['not-sharp', 'sensitive'], sensitive: true, placement: pin(HERE) }), // held back by another rule too
      image({ ...open, saleBlockedBy: ['no-print-file'], printUrl: undefined, placement: pin(HERE) }),
      image({ source: 'saa', saleBlockedBy: ['not-sharp'], group: 2, placement: pin(HERE) }), // not an open image
      forSale({ placement: pin(HERE) }),
    ]);
    expect(images.all.waitingForSize).toBe(2);
    expect(images.all.onMapWaitingForSize).toBe(1);
    expect(images.all.saleBlocksOnMap['not-sharp']).toBe(4);
    expect(sale.all.waitingForSizeOnMap).toBe(1);
    expect(sale.perSource.rijksmuseum.waitingForSizeOnMap).toBe(1);
    expect(sale.perSource.saa.waitingForSizeOnMap).toBe(0);
  });

  it('says which image waits for a pixel size', () => {
    expect(isWaitingForSize({ group: 1, forSale: false, saleBlockedBy: ['not-sharp'] })).toBe(true);
    expect(isWaitingForSize({ group: 1, forSale: false, saleBlockedBy: ['not-sharp'], width: 0, height: 0 })).toBe(true);
    expect(isWaitingForSize({ group: 1, forSale: false, saleBlockedBy: ['not-sharp'], width: 800, height: 600 })).toBe(false);
    expect(isWaitingForSize({ group: 1, forSale: false, saleBlockedBy: ['not-sharp', 'after-1945-unchecked'] })).toBe(false);
    expect(isWaitingForSize({ group: 1, forSale: true, saleBlockedBy: [] })).toBe(false);
    expect(isWaitingForSize({ group: 3, forSale: false, saleBlockedBy: ['not-open'] })).toBe(false);
  });

  it('counts the archive records of group 2 on the map that have no picture code', () => {
    const marked = (o: Partial<PlacedImage>): PlacedImage => image({ source: 'saa', rightsRaw: 'Auteursrechtvrij', rightsOpen: true, group: 2, saleBlockedBy: ['no-print-file'], placement: onStreet(A_STREET), ...o });
    const counter = newImageCounter();
    for (const r of [
      marked({ sourceId: 'code', archiveUuid: '696f352c-af02-8143-66c0-faeac638c8e6' }),
      marked({ sourceId: 'no-code', kind: 'postcard' }),
      marked({ sourceId: 'empty-code', archiveUuid: '' }),
      marked({ sourceId: 'off-map', onMap: false }), // not on the map: nobody would see the picture anyway
      image({ sourceId: 'group-3' }), // group 3 never shows a picture: its code is not looked at
      forSale({ sourceId: 'group-1', placement: onStreet(A_STREET) }),
    ]) {
      counter.add(r);
    }
    const got = counter.finish();
    expect(got.images.all.onMapGroup['2']).toBe(3);
    expect(got.images.all.onMapGroup2NoPictureCode).toBe(2);
    expect(got.images.perSource.saa.onMapGroup2NoPictureCode).toBe(2);
    expect(got.images.perSource.rijksmuseum.onMapGroup2NoPictureCode).toBe(0);
    expect(got.images.perKind.postcard.onMapGroup2NoPictureCode).toBe(1);
    expect(got.images.perKind.photo.onMapGroup2NoPictureCode).toBe(1);
  });

  it('counts the images for sale on the map whose picture comes from Commons', () => {
    const counter = newImageCounter();
    for (const r of [
      forSale({ source: 'saa', sourceId: 'joined', commonsPageId: 77, placement: onStreet(A_STREET) }),
      forSale({ source: 'saa', sourceId: 'joined-off-map', commonsPageId: 78, onMap: false }),
      image({ source: 'saa', sourceId: 'joined-not-for-sale', commonsPageId: 79, group: 1, saleBlockedBy: ['sensitive'], placement: onStreet(A_STREET) }),
      forSale({ source: 'rijksmuseum', sourceId: 'own', placement: onStreet(A_STREET) }),
    ]) {
      counter.add(r);
    }
    const got = counter.finish();
    expect(got.images.all).toMatchObject({ forSaleOnMap: 2, forSaleOnMapFromCommons: 1 });
    expect(got.images.perSource.saa).toMatchObject({ forSaleOnMap: 1, forSaleOnMapFromCommons: 1 });
    expect(got.images.perSource.rijksmuseum).toMatchObject({ forSaleOnMap: 1, forSaleOnMapFromCommons: 0 });
  });

  it('counts what the merged file holds of Commons', () => {
    expect(count(set).commonsInResult).toEqual({ joinedImages: 1, ownImages: 1 });
  });
});

describe('what the merge statistics say', () => {
  const stats = {
    read: { saa: 3, rijksmuseum: 2, 'commons-saa': 5, 'commons-na': 2, odd: 'x' },
    all: { total: 9, withPlace: 8, withYear: 7, onMap: 5, forSale: 3, forSaleOnMap: 2, unplaced: { 'no place': 1 }, placedBy: { 'linked street': 3 } },
    commons: { files: 5, withLicence: 4, open: 3, withPixelSize: 4, withImageNumber: 4, joined: 1, joinedTo: { saa: 1 }, ownImage: 2 },
    rijksmuseum: { read: 3, picturesShared: 1, samePictureDropped: 1 },
  };

  it('picks the counts this report shows, and only numbers', () => {
    const got = mergeFacts(stats);
    expect(got.read).toEqual({ saa: 3, rijksmuseum: 2, 'commons-saa': 5, 'commons-na': 2 });
    expect(got.commonsFilesRead).toBe(7);
    expect(got.commons).toEqual({ files: 5, withLicence: 4, open: 3, withPixelSize: 4, withImageNumber: 4, joined: 1, ownImage: 2 });
    expect(got.rijksmuseum).toEqual({ read: 3, picturesShared: 1, samePictureDropped: 1 });
    expect(got.unplaced).toEqual({ 'no place': 1 });
    expect(got.placedBy).toEqual({ 'linked street': 3 });
    expect(got.all).toEqual({ total: 9, withPlace: 8, withYear: 7, onMap: 5, forSale: 3, forSaleOnMap: 2 });
  });

  it('gives empty answers for a file of another shape', () => {
    for (const odd of [null, 'text', [], { all: 3, commons: [], read: null }]) {
      const got = mergeFacts(odd);
      expect(got.read).toEqual({});
      expect(got.commonsFilesRead).toBeNull();
      expect(got.commons).toBeNull();
      expect(got.rijksmuseum).toBeNull();
      expect(got.unplaced).toEqual({});
      expect(got.all).toEqual({});
    }
  });
});

describe('the index manifest', () => {
  const manifest = {
    pageSize: 1000,
    counts: { read: 1651, images: 1650, address: 1600, street: 30, area: 20, perGroup: { '1': 420 }, largestCell: [14, 1, 2, 900] },
    problems: { onMapWithoutPlace: 0, duplicateIds: 2 },
    parts: {
      'streets.json': { files: 1, bytes: 1000, gzipBytes: 300 },
      'cells/': { files: 12, bytes: 5000, gzipBytes: 900, entries: 4321, largest: { file: 'cells/14/1/2.json', bytes: 700, gzipBytes: 100, images: 400 } },
      'area/': { files: 0, bytes: 0, gzipBytes: 0, entries: 0, largest: null },
    },
    total: { files: 13, bytes: 6000, gzipBytes: 1200 },
  };

  it('reads the parts with their files, bytes, packed bytes and largest file', () => {
    expect(indexParts(manifest)).toEqual([
      { name: 'streets.json', files: 1, bytes: 1000, gzipBytes: 300 },
      { name: 'cells/', files: 12, bytes: 5000, gzipBytes: 900, entries: 4321, largest: { file: 'cells/14/1/2.json', bytes: 700, gzipBytes: 100 } },
      { name: 'area/', files: 0, bytes: 0, gzipBytes: 0, entries: 0 },
    ]);
  });

  it('sums the index: the total of the manifest, its counts and its problems', () => {
    const got = indexSummary(manifest);
    expect(got.total).toEqual({ files: 13, bytes: 6000, gzipBytes: 1200 });
    expect(got.counts).toEqual({ read: 1651, images: 1650, address: 1600, street: 30, area: 20 });
    expect(got.problems).toEqual({ onMapWithoutPlace: 0, duplicateIds: 2 });
    expect(got.manifest).toBe(manifest);
  });

  it('adds up the files the app loads when it opens: every part that is one file', () => {
    // streets.json is a list the app loads at the start; cells/ and area/ are folders it reads one file at a time
    expect(indexSummary(manifest).atStart).toEqual({ files: 1, bytes: 1000, gzipBytes: 300 });
    const two = { ...manifest, parts: { ...manifest.parts, 'points.json': { files: 1, bytes: 250, gzipBytes: 50 } } };
    expect(indexSummary(two).atStart).toEqual({ files: 2, bytes: 1250, gzipBytes: 350 });
    expect(indexSummary({}).atStart).toEqual({ files: 0, bytes: 0, gzipBytes: 0 });
  });

  it('adds the parts up when the manifest has no total', () => {
    const { total, ...rest } = manifest;
    expect(total.bytes).toBe(6000);
    expect(indexSummary(rest).total).toEqual({ files: 13, bytes: 6000, gzipBytes: 1200 });
  });

  it('gives no parts for something that is not a manifest', () => {
    expect(indexParts(null)).toEqual([]);
    expect(indexParts({ parts: 'x' })).toEqual([]);
    expect(indexParts([1, 2])).toEqual([]);
    expect(indexParts({ parts: { odd: 3, 'a.json': { bytes: 'many' } } })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The whole stage, on hand-made files

interface Fixture {
  paths: MeasurePaths;
  deps: Parameters<typeof runMeasure>[1];
}

describe('what is still being fetched', () => {
  const RIJKSMUSEUM_STATS = {
    harvests: [
      { dir: '/somewhere/data/raw/rijksmuseum/oai/all-edm', pages: 6956, done: false },
      { dir: '/somewhere/data/raw/rijksmuseum/oai/atlas-edm', pages: 371, done: true },
    ],
  };
  const COMMONS_STATS = { rows: 13416, files: 12955, listings: 10, listingsComplete: 8 };

  it('says in plain words that the Rijksmuseum download was not finished, with the pages it had', () => {
    const notes = harvestNotes(RIJKSMUSEUM_STATS, null, {});
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^The Rijksmuseum collection was still being downloaded when its records were read/);
    expect(notes[0]).toMatch(/6,956 pages of records had come in/);
    // the name of the download is a word of the pipeline: it is given as that, not as if the reader knows it
    expect(notes[0]).toMatch(/in the pipeline's folders this download is called "all-edm"/);
    expect(notes[0]).toMatch(/numbers so far/);
    expect(notes[0]).not.toMatch(/atlas-edm/);
    expect(notes[0]).not.toMatch(/somewhere/); // no path of this machine in the report
    expect(notes[0]).not.toMatch(/harvest|\bset\b/i);
  });

  it('says how many lists of Commons files were read to the end, and what such a list is', () => {
    const notes = harvestNotes(null, COMMONS_STATS, {});
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/one list of files at a time \(the files of one folder, or the files one search finds\)/);
    expect(notes[0]).toMatch(/8 of the 10 lists had been read to the end/);
    expect(notes[0]).toMatch(/numbers so far/);
    expect(notes[0]).not.toMatch(/listing/);
  });

  it('names the Commons sets that no file was read from, each as a name of its own', () => {
    const notes = harvestNotes(null, null, { saa: 3, 'commons-saa': 12902, 'commons-na': 0, 'commons-rce': 0, 'commons-other': 51 });
    expect(notes).toHaveLength(1);
    // Two names, kept apart: before, "Wikimedia Commons, Nationaal Archief and Wikimedia Commons, Rijksdienst ..." read as one run of names.
    expect(notes[0]).toBe(
      'No file has been read yet from 2 sets of files on Wikimedia Commons: the press photos of the Nationaal Archief; the photos of the Rijksdienst voor het Cultureel Erfgoed. They are not fetched yet and add nothing to this report.',
    );
    const one = harvestNotes(null, null, { 'commons-saa': 5, 'commons-rce': 0 });
    expect(one).toEqual(['No file has been read yet from 1 set of files on Wikimedia Commons: the photos of the Rijksdienst voor het Cultureel Erfgoed. It is not fetched yet and adds nothing to this report.']);
  });

  it('says nothing when everything is complete, and nothing about a file it cannot read', () => {
    const done = { harvests: [{ dir: 'x/all-edm', pages: 7000, done: true }] };
    expect(harvestNotes(done, { listings: 10, listingsComplete: 10 }, { 'commons-saa': 5, rijksmuseum: 9 })).toEqual([]);
    expect(harvestNotes(null, null, {})).toEqual([]);
    expect(harvestNotes('not an object', { listings: 'ten' }, {})).toEqual([]);
    // a source that is not a Commons set and delivered nothing is not this note's business
    expect(harvestNotes(null, null, { 'adamnet-am': 0 })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

async function writeJsonl(path: string, rows: unknown[]): Promise<void> {
  const writer = openJsonlWriter(path);
  for (const row of rows) await writer.write(row);
  await writer.close();
}

const PLACED: PlacedImage[] = [
  forSale({ source: 'rijksmuseum', sourceId: 'r1', kind: 'print', placement: pin(north(100), [GONE_STREET]) }),
  forSale({ source: 'saa', sourceId: 'a5', kind: 'photo', rightsRaw: 'Public domain', commonsPageId: 77, sizes: ['20x30'], placement: onStreet(A_STREET) }),
  image({ source: 'saa', sourceId: 'a1', kind: 'photo', rightsRaw: 'Auteursrechtvrij', rightsOpen: true, group: 2, saleBlockedBy: ['no-print-file'], placement: onStreet(B_STREET) }),
  image({ source: 'saa', sourceId: 'a2', kind: 'drawing', onMap: false }),
  forSale({ source: 'rijksmuseum', sourceId: 'r2', kind: 'print', placement: inArea(HERE) }),
  image({ source: 'commons-saa', sourceId: '9', kind: 'photo', rightsRaw: 'CC BY-SA 4.0', placement: pin(north(40)) }),
];

const ADDRESSES: BagAddress[] = [
  address({ id: '0363200000000001', number: '1' }), // before 1940, on A-straat, 100 m from the pin
  address({ id: '0363200000000002', number: '2', streetBagId: B_BAG, street: 'B-straat', lon: 4.8, lat: 52.4 }), // 1960, on B-straat
  address({ id: '0363200000000003', number: '3', streetBagId: '0363300000000099', street: 'Nieuwe laan', lon: 4.95, lat: 52.3 }), // no building, unknown street
  address({ id: '0363200000000004', number: '4', status: 'Naamgeving ingetrokken' }),
];

/** The statistics the merge stage would write for PLACED, in its own shape. */
const MERGE_STATS = {
  read: { saa: 3, rijksmuseum: 2, 'commons-saa': 3 },
  all: {
    total: 6,
    withPlace: 5,
    withYear: 6,
    onMap: 5,
    forSale: 3,
    forSaleOnMap: 3,
    unplaced: { 'no place': 1 },
    placedBy: { 'linked street': 2, 'address points': 2, 'wikidata area': 1 },
  },
  bySource: {
    saa: {
      total: 3,
      withArchiveMark: 2,
      onMapWithArchiveMark: 2,
      byKind: { photo: { total: 2, withArchiveMark: 2, onMapWithArchiveMark: 2 }, drawing: { total: 1, withArchiveMark: 0, onMapWithArchiveMark: 0 } },
    },
    rijksmuseum: { total: 2, withArchiveMark: 0, onMapWithArchiveMark: 0, byKind: { print: { total: 2, withArchiveMark: 0, onMapWithArchiveMark: 0 } } },
    'commons-saa': { total: 1, withArchiveMark: 0, onMapWithArchiveMark: 0, byKind: { photo: { total: 1, withArchiveMark: 0, onMapWithArchiveMark: 0 } } },
  },
  commons: {
    files: 3,
    withLicence: 3,
    open: 2,
    withPixelSize: 3,
    withImageNumber: 2,
    sameNumberDropped: 1,
    joined: 1,
    joinedTo: { saa: 1 },
    keptArchiveRights: 0,
    ownImage: 1,
    ownImageNoNumber: 1,
    ownImageNoArchiveRecord: 0,
    ownImageNotJoined: 0,
    yearsFromCommons: 0,
    placeFromCommons: 0,
  },
  rijksmuseum: { read: 2, picturesShared: 0, samePictureDropped: 0 },
};

const MANIFEST = {
  counts: { read: 6, notOnMap: 1, images: 5, address: 2, street: 2, area: 1, streets: 2, areas: 1, points: 2, cells: 1 },
  problems: { onMapWithoutPlace: 0, onMapWithoutYear: 0, duplicateIds: 0 },
  parts: {
    'streets.json': { files: 1, bytes: 123456, gzipBytes: 23456 },
    'cells/': { files: 3, bytes: 2000000, gzipBytes: 400000, entries: 2, largest: { file: 'cells/14/8414/5384.json', bytes: 1500000, gzipBytes: 300000, images: 2 } },
  },
  total: { files: 4, bytes: 2123456, gzipBytes: 423456 },
};

const MAPS = {
  checkedAt: '2026-12-30T00:37:26.108Z',
  maps: [
    { id: 'berckenrode', year: 1625, ok: true, status: 200, title: 'Balthasar Florisz. van Berckenrode', source: 'amsterdam-time-machine', note: '3 tiles at Dam square load (z14, z15, z16)' },
    { id: 'kadaster-1850', year: 1850, ok: false, status: 403, title: 'Kadaster 1850', source: 'kadaster', note: 'refused | twice' },
    { id: 'today', year: null, ok: true, status: 200, title: 'Today', source: 'openfreemap', note: '' },
  ],
};

async function fixture(o: { mergeStats?: unknown; manifest?: unknown; maps?: unknown } = {}): Promise<Fixture> {
  const root = tempDir();
  const paths: MeasurePaths = {
    root,
    placed: join(root, 'work', 'placed.jsonl.gz'),
    mergeStats: join(root, 'work', 'merge-stats.json'),
    manifest: join(root, 'out', 'index', 'manifest.json'),
    maps: join(root, 'out', 'report', 'maps.json'),
    outDir: join(root, 'out', 'report'),
  };
  mkdirSync(join(root, 'work'), { recursive: true });
  mkdirSync(join(root, 'out', 'index'), { recursive: true });
  mkdirSync(join(root, 'out', 'report'), { recursive: true });
  // File times as a real run leaves them: the merge first, then the index.
  const at = (path: string, seconds: number): void => {
    const time = new Date(Date.parse('2026-12-30T10:00:00Z') + seconds * 1000);
    utimesSync(path, time, time);
  };
  await writeJsonl(paths.placed, PLACED);
  at(paths.placed, 0);
  if (o.mergeStats !== undefined) {
    writeFileSync(paths.mergeStats, JSON.stringify(o.mergeStats));
    at(paths.mergeStats, 1);
  }
  if (o.manifest !== undefined) {
    writeFileSync(paths.manifest, JSON.stringify(o.manifest));
    at(paths.manifest, 30);
  }
  if (o.maps !== undefined) writeFileSync(paths.maps, JSON.stringify(o.maps));
  const deps = {
    streets: STREETS,
    yearAt: (lon: number): number | 'unknown' | undefined => (lon === HERE[0] ? 1900 : lon === 4.8 ? 1960 : undefined),
    addresses: ADDRESSES,
    now: () => new Date('2026-12-30T12:00:00Z'),
  };
  return { paths, deps };
}

const ALL_THERE = { mergeStats: MERGE_STATS, manifest: MANIFEST, maps: MAPS };

/**
 * Writes the statistics file of a normalize stage. A real run reads the records first and merges
 * them after that, so the file is a minute older than the merged file of the fixture unless told
 * otherwise. (Without a set time the file would carry the time of the test run.)
 */
function writeStats(path: string, value: unknown, secondsAfterMerge = -60): void {
  writeFileSync(path, JSON.stringify(value));
  const time = new Date(Date.parse('2026-12-30T10:00:00Z') + secondsAfterMerge * 1000);
  utimesSync(path, time, time);
}

describe('stage measure', () => {
  it('is offered as stage "measure"', () => {
    expect(Object.keys(stages)).toEqual(['measure']);
    expect(typeof stages.measure).toBe('function');
  });

  it('writes step1.json and step1.md from the files of the run', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const report = await runMeasure(paths, deps);

    const onDisk = JSON.parse(readFileSync(join(paths.outDir, 'step1.json'), 'utf8')) as Step1Report;
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(report)));
    expect(onDisk.madeAt).toBe('2026-12-30T12:00:00.000Z');

    // the merge statistics, the manifest and the map check are carried along whole
    expect(onDisk.mergeStats).toEqual(MERGE_STATS);
    expect(onDisk.maps).toEqual(MAPS);
    expect(onDisk.index?.manifest).toEqual(MANIFEST);
    expect(onDisk.index?.parts.map((p) => p.name)).toEqual(['streets.json', 'cells/']);
    expect(onDisk.index?.total).toEqual({ files: 4, bytes: 2123456, gzipBytes: 423456 });

    // counted in the merged file itself
    expect(onDisk.images.all).toMatchObject({ total: 6, withPlace: 5, withYear: 6, onMap: 5, forSale: 3 });
    expect(onDisk.forSale.all.forSaleOnMap).toBe(3);

    // the mark of the joined record a5 comes from the merge statistics
    expect(onDisk.archive.markFrom).toBe('merge statistics');
    expect(onDisk.archive.all).toMatchObject({ records: 3, onMap: 2, withMark: 2, onMapWithMark: 2, joined: 1, markUnknown: 0 });

    // Commons: what the merge read and did, next to what the merged file holds
    expect(onDisk.commons.filesRead).toBe(3);
    expect(onDisk.commons.counted).toMatchObject({ files: 3, withLicence: 3, open: 2, withPixelSize: 3, withImageNumber: 2, joined: 1, sameNumberDropped: 1, ownImage: 1 });
    expect(onDisk.commons.joinedImages).toBe(1);
    expect(onDisk.commons.ownImages).toBe(1);

    // address test: 1 pre-war address (a print through its street and through the pin), 2 others
    expect(onDisk.addressTest.population).toMatchObject({ addresses: 4, inUse: 3, notInUse: 1 });
    expect(onDisk.addressTest.prewar).toMatchObject({ candidates: 1, tested: 1, withPrint: 1, withAny: 1 });
    expect(onDisk.addressTest.prewar.addresses[0]).toMatchObject({ id: '0363200000000001', print: { onStreet: 1, near: 1, total: 2 }, any: { onStreet: 1, near: 2, total: 3 } });
    expect(onDisk.addressTest.rest).toMatchObject({ candidates: 2, tested: 2, withPrint: 0, withAny: 1 });
    expect(onDisk.addressTest.areaImagesLeftOut).toBe(1);

    expect(onDisk.lookups).toMatchObject({ streets: 3, streetsWithRegisterNumber: 2 });
    expect(onDisk.notes).toEqual([]);
    expect(onDisk.numbersSoFar).toBe(false);

    // what the report words need besides: the stricter count of the address test, the pictures, the first download
    expect(onDisk.addressTest.prewar).toMatchObject({ withPrintNear: 1, sharePrintNear: 1 });
    expect(onDisk.addressTest.rest).toMatchObject({ withPrintNear: 0, sharePrintNear: 0 });
    expect(onDisk.images.all).toMatchObject({ onMapGroup: { '1': 3, '2': 1, '3': 1 }, onMapGroup2NoPictureCode: 1, forSaleOnMapFromCommons: 1 });
    expect(onDisk.index?.atStart).toEqual({ files: 1, bytes: 123456, gzipBytes: 23456 });

    const md = readFileSync(join(paths.outDir, 'step1.md'), 'utf8');
    expect(md).toBe(renderMarkdown(report));
  });

  it('gives the same files on a second run', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    await runMeasure(paths, deps);
    const first = readFileSync(join(paths.outDir, 'step1.json'), 'utf8');
    const firstMd = readFileSync(join(paths.outDir, 'step1.md'), 'utf8');
    await runMeasure(paths, deps);
    expect(readFileSync(join(paths.outDir, 'step1.json'), 'utf8')).toBe(first);
    expect(readFileSync(join(paths.outDir, 'step1.md'), 'utf8')).toBe(firstMd);
  });

  it('goes on without merge statistics, index and map check, and says so', async () => {
    const { paths, deps } = await fixture();
    const report = await runMeasure(paths, deps);
    expect(report.mergeStats).toBeNull();
    expect(report.index).toBeNull();
    expect(report.maps).toBeNull();
    expect(report.commons).toMatchObject({ filesRead: null, counted: null, joinedImages: 1, ownImages: 1 });
    expect(report.archive.markFrom).toBe('rights line');
    expect(report.archive.all).toMatchObject({ withMark: 1, markUnknown: 1 });
    const notes = report.notes.join('\n');
    expect(notes).toMatch(/merge-stats\.json/);
    expect(notes).toMatch(/manifest\.json/);
    expect(notes).toMatch(/maps\.json/);
    expect(report.notes).toHaveLength(3);
    const md = readFileSync(join(paths.outDir, 'step1.md'), 'utf8');
    expect(md).toMatch(/not built yet/i);
    expect(md).not.toMatch(/undefined|NaN|\[object|null/);
    // the questions keep their place, also when there is nothing to show under them
    expect(md.split('\n').filter((line) => line.startsWith('## '))).toHaveLength(12);
  });

  it('reads the statistics of the two harvests when they are there, and says what is unfinished', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const withStats: MeasurePaths = { ...paths, rijksmuseumStats: join(paths.root, 'work', 'rijksmuseum-stats.json'), commonsStats: join(paths.root, 'work', 'commons-stats.json') };

    // the files are not there: no note, no error
    expect((await runMeasure(withStats, deps)).notes).toEqual([]);

    writeStats(withStats.rijksmuseumStats!, { harvests: [{ dir: 'raw/oai/all-edm', pages: 12, done: false }] });
    writeStats(withStats.commonsStats!, { listings: 3, listingsComplete: 2 });
    const report = await runMeasure(withStats, deps);
    expect(report.notes).toHaveLength(2);
    expect(report.notes[0]).toMatch(/"all-edm".*12 pages of records had come in/);
    expect(report.notes[1]).toMatch(/2 of the 3 lists had been read to the end/);
    expect(report.numbersSoFar).toBe(true);
    expect(renderMarkdown(report)).toMatch(/### Read this first\n\n- The Rijksmuseum collection was still being downloaded/);
  });

  it('says so when a source was read again after the merge: the numbers are those of the earlier reading', async () => {
    // The statistics say "finished", but they are newer than the merged file: they describe
    // records that are not in it. What the merged file holds may come from a half-finished download.
    const { paths, deps } = await fixture(ALL_THERE);
    const withStats: MeasurePaths = { ...paths, rijksmuseumStats: join(paths.root, 'work', 'rijksmuseum-stats.json'), commonsStats: join(paths.root, 'work', 'commons-stats.json') };
    writeStats(withStats.rijksmuseumStats!, { harvests: [{ dir: 'raw/oai/all-edm', pages: 99, done: true }] }, 3 * 3600 + 27 * 60);
    writeStats(withStats.commonsStats!, { listings: 3, listingsComplete: 3 });
    const report = await runMeasure(withStats, deps);
    expect(report.notes).toEqual([
      'The Rijksmuseum records were read again after the sources were merged (read on 2026-12-30 at 13:27 UTC, merged on 2026-12-30 at 10:00 UTC). ' +
        'This report counts what was merged, and cannot tell whether that earlier reading was complete. Run "npm run pipeline -- merge" again, then the stages "index" and "measure".',
    ]);
    // nobody can call these results final
    expect(report.numbersSoFar).toBe(true);
    expect(renderMarkdown(report)).toMatch(/\*\*These are numbers so far\.\*\* [^\n]*\n\n### Read this first\n\n- The Rijksmuseum records were read again/);

    // the same for the files of Commons; a file as old as the merge, or older, says nothing
    writeStats(withStats.rijksmuseumStats!, { harvests: [{ dir: 'raw/oai/all-edm', pages: 99, done: true }] }, 0);
    writeStats(withStats.commonsStats!, { listings: 3, listingsComplete: 3 }, 60);
    const commons = await runMeasure(withStats, deps);
    expect(commons.notes).toHaveLength(1);
    expect(commons.notes[0]).toMatch(/^The files of Wikimedia Commons were read again after the sources were merged \(read on 2026-12-30 at 10:01 UTC, merged on 2026-12-30 at 10:00 UTC\)\./);
    expect(commons.numbersSoFar).toBe(true);
  });

  it('does not call the numbers "so far" for a Commons set that is simply not fetched yet', async () => {
    const { paths, deps } = await fixture({ ...ALL_THERE, mergeStats: { ...MERGE_STATS, read: { ...MERGE_STATS.read, 'commons-rce': 0 } } });
    const report = await runMeasure(paths, deps);
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatch(/^No file has been read yet from 1 set of files on Wikimedia Commons/);
    expect(report.numbersSoFar).toBe(false);
  });

  it('stops with a clear message when the merged file is missing', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    rmSync(paths.placed);
    await expect(runMeasure(paths, deps)).rejects.toThrow(/placed\.jsonl\.gz.*merge/s);
  });

  it('warns when the index is older than the merged file', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const old = new Date('2026-12-01T00:00:00Z');
    utimesSync(paths.manifest, old, old);
    const report = await runMeasure(paths, deps);
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatch(/index.*older/i);
  });

  it('warns when the index holds another number of images than the merged file has on the map', async () => {
    const { paths, deps } = await fixture({ ...ALL_THERE, manifest: { ...MANIFEST, counts: { ...MANIFEST.counts, images: 4 } } });
    const report = await runMeasure(paths, deps);
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatch(/index holds 4 records.*5/);
  });

  it('warns when the index reports problems', async () => {
    const { paths, deps } = await fixture({ ...ALL_THERE, manifest: { ...MANIFEST, problems: { ...MANIFEST.problems, duplicateIds: 2 } } });
    const report = await runMeasure(paths, deps);
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatch(/duplicateIds: 2/);
  });

  it('warns when the merge statistics do not count the same as the merged file', async () => {
    const { paths, deps } = await fixture({ ...ALL_THERE, mergeStats: { ...MERGE_STATS, all: { ...MERGE_STATS.all, total: 7, onMap: 4 } } });
    const report = await runMeasure(paths, deps);
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatch(/merge-stats\.json/);
    expect(report.notes[0]).toMatch(/total 7 against 6/);
    expect(report.notes[0]).toMatch(/onMap 4 against 5/);
    // the tables keep the numbers counted in the merged file
    expect(report.images.all.total).toBe(6);
  });

  it('warns when the merge statistics are much older or newer than the merged file', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const old = new Date('2026-12-01T00:00:00Z');
    utimesSync(paths.mergeStats, old, old);
    const report = await runMeasure(paths, deps);
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatch(/merge-stats\.json.*another run/);
  });

  it('says so when the merge statistics have a shape it cannot compare', async () => {
    const { paths, deps } = await fixture({ ...ALL_THERE, mergeStats: { someOtherShape: true } });
    const report = await runMeasure(paths, deps);
    expect(report.mergeStats).toEqual({ someOtherShape: true });
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatch(/merge-stats\.json.*could not be compared/);
    expect(report.archive.markFrom).toBe('rights line');
  });

  it('stops on a file that is there but cannot be read as JSON', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    writeFileSync(paths.manifest, '{ half a file');
    await expect(runMeasure(paths, deps)).rejects.toThrow(/manifest\.json/);
  });
});

describe('step1.md', () => {
  async function markdown(): Promise<{ md: string; report: Step1Report }> {
    const { paths, deps } = await fixture(ALL_THERE);
    const report = await runMeasure(paths, deps);
    return { md: renderMarkdown(report), report };
  }
  /** The text from one heading up to the next one given. */
  function part(md: string, from: string, to?: string): string {
    const start = md.indexOf(from);
    expect(start, from).toBeGreaterThanOrEqual(0);
    const end = to === undefined ? md.length : md.indexOf(to, start);
    expect(end, to).toBeGreaterThan(start);
    return md.slice(start, end);
  }
  const short = (md: string): string => part(md, '## In short', '## 1.');

  it('has a heading and a table for every question of the data check', async () => {
    const { md } = await markdown();
    const headings = md.split('\n').filter((line) => line.startsWith('## '));
    expect(headings.map((h) => h.replace(/^## (\d+\. )?/, ''))).toEqual([
      'In short',
      'Can Wikimedia Commons be read?',
      'How many archive records have a place and a date?',
      'How many images for sale are on the map, and how sharp are they?',
      'How many addresses have something to show?',
      'All records, per source',
      'Why records are not on the map',
      'Why records on the map are not for sale',
      'How big is the index for the web app?',
      'Do the maps answer?',
      'Do streets, addresses and building years load?',
      'The addresses that were tested',
    ]);
    // every section after "In short" has at least one table
    const sections = md.split(/\n## /).slice(2);
    for (const section of sections) expect(section, section.split('\n')[0]).toMatch(/\n\|.*\|\n\|[-: |]+\|\n/);
  });

  // --- the points of the index audit, one test each -------------------------------------------

  it('puts the warning "numbers so far" above the results', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const withStats: MeasurePaths = { ...paths, rijksmuseumStats: join(paths.root, 'work', 'rijksmuseum-stats.json') };
    writeStats(withStats.rijksmuseumStats!, { harvests: [{ dir: 'raw/oai/all-edm', pages: 12, done: false }] });
    const top = short(renderMarkdown(await runMeasure(withStats, deps)));
    expect(top).toMatch(/^## In short\n\n\*\*These are numbers so far\.\*\* Not everything had been fetched and merged when this report was made\./);
    expect(top).toMatch(/\n### Read this first\n\n- The Rijksmuseum collection was still being downloaded/);
    expect(top).toMatch(/\n### The results so far\n\n- \*\*Records\.\*\* /);
    // the order a reader meets them in: warning, what is missing, then the results
    const order = ['These are numbers so far', '### Read this first', '### The results so far', '- **Records.**', '- **Address test.**'].map((text) => top.indexOf(text));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);

    // nothing missing: the results come straight away, and nothing is called "so far"
    const { md } = await markdown();
    expect(short(md)).toMatch(/^## In short\n\n- \*\*Records\.\*\* /);
    expect(md).not.toMatch(/so far|Read this first/);
  });

  it('keeps a note that is not about fetching above the results too, without calling them "so far"', async () => {
    const { paths, deps } = await fixture({ ...ALL_THERE, manifest: { ...MANIFEST, problems: { ...MANIFEST.problems, duplicateIds: 2 } } });
    const top = short(renderMarkdown(await runMeasure(paths, deps)));
    expect(top).toMatch(/^## In short\n\n### Read this first\n\n- The index build reports/);
    expect(top).toMatch(/\n### The results\n\n- \*\*Records\.\*\* /);
    expect(top).not.toMatch(/so far/);
  });

  it('gives the size of the index together with what opening the app downloads', async () => {
    const { md } = await markdown();
    // the whole index is never one download: the sentence says so, with the size of the files the app starts with
    expect(short(md)).toMatch(
      /- \*\*Index\.\*\* The index is the set of files the web app reads\. All of it together is 2\.1 MB in 4 files \(0\.4 MB packed, the way a web server sends it\), but no visitor downloads all of it: opening the app loads 1 file, 0\.1 MB \(0\.0 MB packed\), and after that only the files of the street or the piece of the map a visitor looks at\./,
    );
    expect(md).not.toMatch(/The index for the web app takes/);
    expect(md).not.toMatch(/The index is what the web app downloads to show the map\. It takes/);
    const section = part(md, '## 8.', '## 9.');
    expect(section).toMatch(/No visitor downloads all of it/);
    expect(section).toMatch(/These files list the streets, the areas, the address points and the map cells, with the number of records at each\./);
    expect(section).toMatch(/\| streets\.json \| 1 \| 123,456 \| 23,456 \| - \|\n\| cells\/ \| 3 \| 2,000,000 \| 400,000 \| 1,500,000 \|\n\| Loaded when the app opens \(streets\.json\) \| 1 \| 123,456 \| 23,456 \| - \|\n\| Whole index \| 4 \| 2,123,456 \| 423,456 \| - \|/);
    expect(section).toMatch(/The largest file that is loaded later is 1,500,000 bytes \(300,000 when packed\)\./);
  });

  it('gives both shares of the address test: own street or 150 m, and 150 m only', async () => {
    // a second pre-war address on A-straat, far from every pin: its only print is elsewhere on its own street
    const { paths, deps } = await fixture(ALL_THERE);
    const farOnStreet = address({ id: '0363200000000006', number: '6', lat: 52.45 });
    const report = await runMeasure(paths, { ...deps!, addresses: [...ADDRESSES, farOnStreet] });
    expect(report.addressTest.prewar).toMatchObject({ tested: 2, withPrint: 2, withPrintNear: 1 });
    const md = renderMarkdown(report);
    const top = short(md);
    expect(top).toMatch(/2 of 2 addresses in buildings from before 1940 have a print to offer \(100\.0%\), and 0 of 2 of all other addresses \(0\.0%\)\./);
    expect(top).toMatch(/This counts a print anywhere on the address's own street, however long that street is, or at an address within 150 m\./);
    expect(top).toMatch(/Counting only prints at an address within 150 m: 1 of 2 \(50\.0%\) and 0 of 2 \(0\.0%\)\./);
    expect(top).toMatch(/- \*\*Checkpoint\.\*\* .*The result is 2: the checkpoint is not reached\. With only prints within 150 m counted the result is 1\./);

    const section = part(md, '## 4.', '## 5.');
    expect(section).toMatch(/\| Sample \| Addresses to draw from \| Addresses tested \| With a print to offer \(own street or within 150 m\) \| With a print within 150 m \| /);
    expect(section).toMatch(/\| Buildings from before 1940 \| 2 \| 2 \| 2 \(100\.0%\) \| 1 \(50\.0%\) \| 2 \(100\.0%\) \| 2 \(100\.0%\) \|/);
    expect(section).toMatch(/\| All other addresses \| 2 \| 2 \| 0 \(0\.0%\) \| 0 \(0\.0%\) \| 0 \(0\.0%\) \| 1 \(50\.0%\) \|/);
    expect(section).toMatch(/"With a print within 150 m" leaves out the addresses whose only print is somewhere else on their own street/);
  });

  it('says whether the stricter count reaches the checkpoint as well', async () => {
    const result = (prewar: Partial<Step1Report['addressTest']['prewar']>, have: number): Step1Report['addressTest'] => {
      const base = JSON.parse(JSON.stringify(reportOf.addressTest)) as Step1Report['addressTest'];
      return { ...base, prewar: { ...base.prewar, tested: 200, ...prewar }, checkpoint: { needed: 50, have, reached: have >= 50 } };
    };
    const { report: reportOf } = await markdown();
    const both = renderMarkdown({ ...reportOf, addressTest: result({ withPrint: 171, withPrintNear: 132 }, 171) });
    expect(both).toMatch(/The result is 171: the checkpoint is reached\. With only prints within 150 m counted the result is 132, which reaches it too\./);
    const one = renderMarkdown({ ...reportOf, addressTest: result({ withPrint: 60, withPrintNear: 40 }, 60) });
    expect(one).toMatch(/The result is 60: the checkpoint is reached\. With only prints within 150 m counted the result is 40, which does not reach it\./);
  });

  it('says "records", and how many of them can show a picture', async () => {
    const { md } = await markdown();
    const head = part(md, '# Step 1', '## In short');
    expect(head).toMatch(/A \*\*record\*\* is one entry of a collection/);
    expect(head).toMatch(/A record is not yet a picture that the app can show\./);
    expect(head).toMatch(/A record is \*\*on the map\*\* when it has a place and a date and is a picture/);
    expect(head).toMatch(/Group 3: every other record\. It shows as a line of text/);
    // the words the page cannot do without are said once, in plain words
    expect(head).toMatch(/by the data scripts \(the "pipeline": the scripts that fetch the collections and merge them\)/);
    expect(head).toMatch(/Group 1: a record whose picture comes from the Rijksmuseum or from Wikimedia Commons, and whose page there says the picture is free of rights \(public domain, or the waiver CC0\)\./);
    expect(head).toMatch(/Below, an "open image" is a record of group 1\./);

    const top = short(md);
    expect(top).toMatch(/- \*\*Records\.\*\* After merging the sources \(a Commons file and its archive record become one record, and double records go out\) there are 6 records\. 5 \(83\.3%\) of them are on the map\./);
    // r1, a5 and r2 are open (group 1); a1 is an archive record with the mark; the Commons file 9 is not open
    expect(top).toMatch(
      /- \*\*Pictures\.\*\* A record on the map is not always a picture on the map\. Of the 5 records on the map, 3 \(60\.0%\) are in rights group 1: the app shows their picture\. 1 \(20\.0%\) is in group 2: the picture shows only when the setting "archive pictures" is on, and for 1 of them there is no picture code \(the part of the picture's address that the app needs\), so nothing can be loaded\. 1 \(20\.0%\) is in group 3: shown as a line of text\./,
    );

    // the index says with which value of the setting it was built
    const { paths, deps } = await fixture({ ...ALL_THERE, manifest: { ...MANIFEST, archivePictures: false } });
    const off = short(renderMarkdown(await runMeasure(paths, deps)));
    expect(off).toMatch(/only when the setting "archive pictures" is on \(it was off when the index was built\), and for 1 of them/);
    expect(top).toMatch(/- \*\*For sale\.\*\* 3 of the records on the map can be offered as a print\./);

    // no count of everything on the map is called a count of images
    expect(md).not.toMatch(/\d images\b(?! for sale)/);
    expect(md).not.toMatch(/\| Images/);
    expect(md).toMatch(/\| Source \| Records read \| Records after merging \| With a place \| With a date \| On the map \|/);
    expect(md).toMatch(/\| Group 1: open collection, public domain or CC0 \(picture shown\) \| Group 2: archive record with the 2018 mark \(picture only with the setting "archive pictures"\) \| Group 3: everything else \(a line of text\) \|/);
  });

  it('says that the archive records for sale show a copy from Commons, right under their table', async () => {
    const { md } = await markdown();
    const section = part(md, '## 3.', '## 4.');
    // a5 is the one archive record for sale: joined to the Commons file 77
    expect(section).toMatch(/\| Stadsarchief Amsterdam: image bank \| 2 \| 1 \|/);
    expect(section).toMatch(
      /For sale in the Stadsarchief rows: 1\. Each of these is an archive record that shows a copy from Wikimedia Commons: the picture and the print file come from Commons, the place and the date from the archive\. The archive's own pictures are not for sale\./,
    );
    const table = section.indexOf('| Source |');
    const line = section.indexOf('For sale in the Stadsarchief rows');
    expect(line).toBeGreaterThan(table);
    expect(section.slice(table, line).split('\n\n')).toHaveLength(2); // the table, then this line at once
  });

  it('gives every source one name of its own, without a comma that runs two names together', async () => {
    const { paths, deps } = await fixture({ ...ALL_THERE, mergeStats: { ...MERGE_STATS, read: { ...MERGE_STATS.read, 'commons-na': 0, 'commons-rce': 0, 'commons-other': 1 } } });
    await writeJsonl(paths.placed, [...PLACED, image({ source: 'commons-other', sourceId: '10', kind: 'print', onMap: false }), image({ source: 'saa-monuments', sourceId: 'm1' })]);
    const md = renderMarkdown(await runMeasure(paths, deps));
    for (const name of [
      'Stadsarchief Amsterdam: image bank',
      'Stadsarchief Amsterdam: Monumentenzorg photos',
      'Rijksmuseum',
      'Wikimedia Commons: copies of Stadsarchief images',
      'Wikimedia Commons: other files in the Stadsarchief folders',
    ]) {
      expect(part(md, '## 5.', '## 6.'), name).toContain(`| ${name} | `);
    }
    expect(md).not.toMatch(/Wikimedia Commons, (uploads|Nationaal|Rijksdienst|same)|Stadsarchief Amsterdam, /);
    expect(md).not.toMatch(/archive not named|uploads of the Stadsarchief/i);
    // the note about sets that are not fetched yet names each set once
    expect(short(md)).toMatch(/No file has been read yet from 2 sets of files on Wikimedia Commons: the press photos of the Nationaal Archief; the photos of the Rijksdienst voor het Cultureel Erfgoed\./);
    // the sets are introduced where they are first shown
    const section = part(md, '## 1.', '## 2.');
    expect(section).toMatch(/\| Set of files \| What it is \| Files read \|/);
    expect(section).toMatch(/\| Copies of Stadsarchief images \| Files in the folders of the Stadsarchief on Commons, and files that link to the archive, whose page names the archive \| 3 \|/);
    expect(section).toMatch(/\| Press photos of the Nationaal Archief \| Files of the Nationaal Archief on Commons, found by searching \| 0 \|/);
    expect(section).toMatch(/\| Other files in the Stadsarchief folders \| Files in the same folders whose page does not name the archive \| 1 \|/);
    expect(section).toMatch(/\| All sets \|  \| 4 \|/);
  });

  it('writes every share with one decimal, and large numbers with thousands separators', async () => {
    const { md } = await markdown();
    expect(md).toContain('2,123,456');
    expect(md).toContain('423,456');
    expect(md).toMatch(/\| 5 \(83\.3%\)/); // 5 of the 6 records are on the map
    const shares = md.match(/\d[\d.,]*%/g) ?? [];
    expect(shares.length).toBeGreaterThan(15);
    expect(shares.filter((share) => !/^\d+\.\d%$/.test(share))).toEqual([]);
    expect(md).toContain('(100.0%)');
    expect(md).toContain('(0.0%)');
    expect(part(md, '# Step 1', '## In short')).toMatch(/Every share is given with one decimal\./);
  });

  it('gives no share where there is nothing to take a share of', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const md = renderMarkdown(await runMeasure(paths, { ...deps!, yearAt: () => undefined }));
    // no pre-war address could be drawn: 0 of 0 is not 0%
    expect(short(md)).toMatch(/0 of 0 addresses in buildings from before 1940 have a print to offer, and /);
    expect(part(md, '## 4.', '## 5.')).toMatch(/\| Buildings from before 1940 \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \|/);
    expect(md).not.toMatch(/NaN|Infinity/);
  });

  it('explains the words of the pipeline where it uses them', async () => {
    const { md } = await markdown();
    // the seed of the draw
    expect(part(md, '## 4.', '## 5.')).toMatch(/The draw is random but repeatable: it starts from the fixed number 2026 \(the "seed"\), so every run tests the same addresses as long as the address register and the building years are the same\./);
    // "all other addresses" is not a part of town
    expect(part(md, '## 4.', '## 5.')).toMatch(/200 from all other addresses in use: buildings from 1940 or later, buildings without a known year and addresses without a finished building, anywhere in town\./);
    expect(md).not.toMatch(/rest of the city/i);
    // the archive records the pipeline works from, and the list kept by hand
    const commons = part(md, '## 1.', '## 2.');
    expect(commons).toMatch(/Wikimedia Commons, the media library of Wikipedia/);
    expect(commons).not.toMatch(/the archive copy|do-not-join/);
    // the mark, without the workings of the pipeline
    const archive = part(md, '## 2.', '## 3.');
    expect(archive).toMatch(/The mark is the line "Auteursrechtvrij" \(copyright-free\) that the archive put in its own record in 2018\. It is not a licence\./);
    expect(archive).toMatch(/A record that shows a picture from Commons is counted here by the archive's own line, not by the licence of the Commons file\./);
    expect(archive).not.toMatch(/the step that merges the sources/);
    // the reason "no print file" is not a technical one
    const sale = part(md, '## 7.', '## 8.');
    expect(sale).toMatch(/\| No file that may be printed: an archive record with only the 2018 mark, which is not a licence \(rights group 2\), or an open image without a print file \| 1 \|/);
    expect(sale).not.toMatch(/No print file that can be downloaded openly/);
    expect(sale).toMatch(/\| The picture comes from Commons, but the archive's own record names a rights holder and no death year on record shows that the work is free \| 0 \|/);
  });

  it('takes the part of the row "not sharp enough" out of the table and says it in a sentence', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const waiting = image({ source: 'rijksmuseum', sourceId: 'w1', rightsRaw: 'x', rightsOpen: true, group: 1, saleBlockedBy: ['not-sharp'], placement: pin([4.95, 52.3]) });
    await writeJsonl(paths.placed, [...PLACED, waiting]);
    const section = part(renderMarkdown(await runMeasure(paths, deps)), '## 7.', '## 8.');
    expect(section).not.toMatch(/\| Part of the row/);
    expect(section).toMatch(/\| Not sharp enough for the smallest size, or pixel size not known \| 1 \|/);
    expect(section).toMatch(/\| All records on the map that are not for sale \(each once\) \| 3 \|\n\nOf the 1 in the row "Not sharp enough for the smallest size, or pixel size not known", 1 is an open image held back only because the pixel size of its print file is not on record/);
  });

  it('says that group 2 holds archive records without a picture code', async () => {
    const { md, report } = await markdown();
    expect(report.images.all.onMapGroup2NoPictureCode).toBe(1);
    const section = part(md, '## 5.', '## 6.');
    expect(section).toMatch(/Group 2 on the map: 1\. Without a picture code: 1 \(100\.0%\)\./);
    expect(section).toMatch(/so nothing can be loaded for them, also when the setting "archive pictures" is on\. They show as text\. By kind: photo 1\./);

    // every record of group 2 has its code: one short line
    const { paths, deps } = await fixture(ALL_THERE);
    const a1 = { ...PLACED[2], archiveUuid: '696f352c-af02-8143-66c0-faeac638c8e6' };
    await writeJsonl(paths.placed, [...PLACED.slice(0, 2), a1, ...PLACED.slice(3)]);
    const withCode = part(renderMarkdown(await runMeasure(paths, deps)), '## 5.', '## 6.');
    expect(withCode).toMatch(/Group 2 on the map: 1\. Without a picture code: 0 \(0\.0%\)\./);
    expect(withCode).not.toMatch(/nothing can be loaded/);
  });

  it('counts the Commons files left out for a Rijksmuseum record, so the rows of what was done with the files add up', async () => {
    // 4 files: 1 joined, 1 smaller copy, 1 the same picture as a Rijksmuseum record (decision F9), 1 a record of its own
    const commons = { ...MERGE_STATS.commons, files: 4, sameAsRijksmuseum: 1 };
    const { paths, deps } = await fixture({ ...ALL_THERE, mergeStats: { ...MERGE_STATS, commons } });
    const section = part(renderMarkdown(await runMeasure(paths, deps)), '## 1.', '## 2.');
    expect(section).toMatch(/\| Left out: a larger file has the same image number \| 1 \|\n\| Left out: a Rijksmuseum record that is kept shows the same picture \(the file carries its object number\) \| 1 \|\n\| Kept as a record of its own \| 1 \|/);
    // merge statistics from before the decision have no such count: no row, as before
    const before = await fixture(ALL_THERE);
    expect(part(renderMarkdown(await runMeasure(before.paths, before.deps)), '## 1.', '## 2.')).not.toMatch(/Rijksmuseum record that is kept/);
  });

  it('names every reason for a record without a place in plain words', async () => {
    // every reason the placement step can give for "no place", each with a count of its own
    const reasons = [WHY.none, WHY.otherTown, WHY.noGeometry, WHY.several, WHY.ambiguous, WHY.outside, WHY.pointsRefused, WHY.kept, WHY.handCorrection];
    const unplaced = Object.fromEntries(reasons.map((why, i) => [why, 100 - i]));
    const { paths, deps } = await fixture({ ...ALL_THERE, mergeStats: { ...MERGE_STATS, all: { ...MERGE_STATS.all, unplaced } } });
    const section = part(renderMarkdown(await runMeasure(paths, deps)), '## 6.', '## 7.');
    // the two reasons of decisions F1 and F2
    expect(section).toMatch(/\| The only place named is the museum that keeps the object, not what the picture shows \| 93 \|/);
    expect(section).toMatch(/\| Taken off the map by hand: a correction in the list of hand corrections \| 92 \|/);
    expect(section).toMatch(/\| Too many address points are linked, or they lie too far apart, and nothing else names a place \| 94 \|/);
    // none of the reasons shows as the placement step's own short name
    for (const why of reasons) expect(section, why).not.toContain(`| ${why} |`);
  });

  it('says what a map cell is and why the folder holds more files than cells', async () => {
    const { md } = await markdown();
    // the fixture: 1 cell in 3 files
    const section = part(md, '## 8.', '## 9.');
    expect(section).toMatch(/\| Map cells with address records \| 1 \|/);
    expect(section).toMatch(/A map cell is a square piece of the map; the records at the addresses inside it are in one file of the folder cells\/\. The folder holds 3 files for 1 cell/);
  });

  it('says which records the row "with a small picture" counts, by the setting the index was built with', async () => {
    const sentence = (md: string): string => part(md, '## 8.', '## 9.').split('\n').find((line) => line.startsWith('The setting "archive pictures" was')) ?? '';
    const withCounts = (archivePictures: boolean, withPicture: number): unknown => ({ ...MANIFEST, archivePictures, counts: { ...MANIFEST.counts, forSale: 3, withPicture } });

    const off = await fixture({ ...ALL_THERE, manifest: withCounts(false, 3) });
    const mdOff = renderMarkdown(await runMeasure(off.paths, off.deps));
    // the row the sentence names is a row of the table above it, word for word
    expect(mdOff).toMatch(/\| Records with a small picture the app can show \| 3 \|/);
    expect(sentence(mdOff)).toBe('The setting "archive pictures" was off when the index was built, so the row "Records with a small picture the app can show" counts rights group 1 only.');

    const on = await fixture({ ...ALL_THERE, manifest: withCounts(true, 4) });
    const mdOn = renderMarkdown(await runMeasure(on.paths, on.deps));
    expect(mdOn).toMatch(/\| Records with a small picture the app can show \| 4 \|/);
    expect(sentence(mdOn)).toBe(
      'The setting "archive pictures" was on when the index was built, so the row "Records with a small picture the app can show" counts rights group 1 and the records of group 2 that have a picture code.',
    );

    // a manifest that does not say with which setting it was built, or does not count the row: no sentence
    const { md } = await markdown();
    expect(sentence(md)).toBe('');
    const silent = await fixture({ ...ALL_THERE, manifest: { ...MANIFEST, archivePictures: true } });
    expect(sentence(renderMarkdown(await runMeasure(silent.paths, silent.deps)))).toBe('');
  });

  it('says how the streets of the index are drawn, and where the images of a street that is not drawn show', async () => {
    const { md } = await markdown();
    expect(md).toMatch(/\| Streets with at least one record \| 2 \|\n\| Areas with at least one record \| 1 \|/); // the manifest of the fixture does not count it

    const counts = { ...MANIFEST.counts, streets: 5, streetsWithLine: 3, streetsAsPoint: 1, streetsWithoutShape: 1 };
    const { paths, deps } = await fixture({ ...ALL_THERE, manifest: { ...MANIFEST, counts } });
    const drawn = part(renderMarkdown(await runMeasure(paths, deps)), '## 8.', '## 9.');
    expect(drawn).toMatch(
      /\| Streets with at least one record \| 5 \|\n\| of those: drawn as a line \| 3 \|\n\| of those: drawn as a point, because the street list has no line for them \| 1 \|\n\| of those: not drawn, because no line and no place is known for them \| 1 \|\n/,
    );
    expect(drawn).toMatch(/A street is drawn as a point at the middle of its known addresses, or else at the place that Wikidata \(a public database\) gives it\./);
    expect(drawn).toMatch(/A street that is not drawn keeps its own list of records, found by the name of the street\. On the map each of those records shows at its own place: at its address, in its area, or on another street it names\./);
  });

  it('says when the maps were checked, and that a map on the Dutch grid cannot be shown as it is', async () => {
    const { md } = await markdown();
    expect(short(md)).toMatch(/- \*\*Maps\.\*\* 2 of 3 maps answered when they were checked, on 2026-12-30 at 00:37 UTC: their servers sent the map pieces that were asked for\.\n/);
    expect(md).not.toMatch(/maps load\b/);

    const kadaster = { id: 'kadaster-1815', year: 1815, ok: true, status: 200, title: 'Kadaster 1815', source: 'kadaster', grid: 'rd', note: '3 tiles at Dam square load (levels 7, 9, 11); Dutch grid, to be converted before a web map can show it; the CORS header repeats the Origin of the request' };
    const broken = { id: 'pw-1943', year: 1943, ok: true, status: 200, title: 'Publieke Werken', source: 'x', grid: 'xyz', note: '3 tiles at Dam square load (z12, z14, z16); second host: no answer (read ECONNRESET, 3 tries); tiles at the edge of the sheet that answer 403: 16 of 16' };
    const { paths, deps } = await fixture({ ...ALL_THERE, maps: { ...MAPS, maps: [...MAPS.maps, kadaster, broken] } });
    const more = renderMarkdown(await runMeasure(paths, deps));
    expect(short(more)).toMatch(
      /- \*\*Maps\.\*\* 4 of 5 maps answered when they were checked, on 2026-12-30 at 00:37 UTC: their servers sent the map pieces that were asked for\. 1 of them is drawn on the Dutch national grid: the app cannot show it as it is, it has to be converted first\./,
    );
    const section = part(more, '## 9.', '## 10.');
    expect(section).toMatch(/4 of 5 maps answered when they were checked, on 2026-12-30 at 00:37 UTC\. The check is not repeated when this report is made\./);
    expect(section).toMatch(/\n\n1 of the 5 maps is drawn on the Dutch national grid: its server answers, but the app cannot show it as it is, it has to be converted first\.\n/);
    expect(section).toMatch(/\| Map \| Year \| Answers \| What the check saw \|/);
    // the words of the check, each with its line
    expect(section).toMatch(/- A "z" with a number \(z14\) and a "level" \(level 7\) are zoom levels: /);
    expect(section).toMatch(/- "Dutch grid": /);
    expect(section).toMatch(/- "The CORS header repeats the Origin of the request": /);
    expect(section).toMatch(/- "ECONNRESET": /);
    expect(section).toMatch(/- "403": /);
    expect(section).toMatch(/- A "host" is a server/);
    // a word the check did not use is not explained
    expect(part(md, '## 9.', '## 10.')).not.toMatch(/ECONNRESET|CORS|Dutch|host/);
    expect(section).not.toMatch(/name one tile|"Style"/);
  });

  it('explains the tile numbers and the words of the check of today\'s map when a note uses them', async () => {
    // Two notes as the map check writes them on the real data.
    const second = { id: 'pw-1943', year: 1943, ok: true, status: 200, title: 'Publieke Werken', source: 'x', grid: 'xyz', note: '3 tiles at Dam square load (z12, z14, z16); second host images.example.org: fails (z12 2103/1346, z14 8414/5384: no answer)' };
    const today = { id: 'today', year: null, ok: true, status: 200, title: 'Today', source: 'y', grid: 'xyz', note: 'style, source description and 3 vector tiles at Dam square load (z12, z13, z14)' };
    const kadaster = { id: 'kadaster-1815', year: 1815, ok: true, status: 200, title: 'Kadaster 1815', source: 'kadaster', grid: 'rd', note: '3 tiles at Dam square load (levels 7, 9, 11); Dutch grid, to be converted before a web map can show it' };
    const { paths, deps } = await fixture({ ...ALL_THERE, maps: { ...MAPS, maps: [MAPS.maps[0], kadaster, second, today] } });
    const section = part(renderMarkdown(await runMeasure(paths, deps)), '## 9.', '## 10.');
    expect(section).toMatch(/- Two numbers with a slash behind a zoom level \(z12 2103\/1346\) name one tile: its column and its row at that level\./);
    expect(section).toMatch(
      /- "Style" and "source description": two small files that tell the app how to draw today's map and where to get its tiles\. "Vector tiles" hold the lines and shapes of the map, which the app draws itself; the tiles of the old maps are pictures\./,
    );
    // the tile numbers stand right under the zoom levels they belong to, before the other words
    expect(section).toMatch(/number their levels differently\.\n- Two numbers with a slash/);
    expect(section.indexOf('name one tile')).toBeLessThan(section.indexOf('- "Dutch grid"'));

    const { md } = await markdown();
    expect(part(md, '## 9.', '## 10.')).not.toMatch(/name one tile|"Style"|Vector tiles/);
  });

  it('names the columns of the address list for what they count: records, not pins', async () => {
    const { md } = await markdown();
    const list = part(md, '## 11.');
    expect(list).toMatch(/\| Address \| Building year \| For sale on its street \| For sale at addresses within 150 m \| Records on its street \| Records at addresses within 150 m \|/);
    expect(list).toMatch(/The columns count records, not markers on the map/);
    expect(list).not.toMatch(/Pins/);
    expect(list).toMatch(/### Buildings from before 1940 \(1 address\)/);
    expect(list).toMatch(/### All other addresses \(2 addresses\)/);
  });

  // --- what the report said before and still says ---------------------------------------------

  it('states the result of the address test and the checkpoint in plain words', async () => {
    const { md } = await markdown();
    expect(md).toMatch(/1 of 1 addresses in buildings from before 1940 have a print to offer/);
    expect(md).toMatch(/at least 50/);
    expect(md).toMatch(/not reached/i);
    expect(md).toMatch(/150 m/);
  });

  it('adds the most the print share can become only when open images wait for a pixel size', async () => {
    const { md, report } = await markdown();
    expect(report.images.all.onMapWaitingForSize).toBe(0);
    expect(md).not.toMatch(/become at most/);
    expect(md).not.toMatch(/more are open images without a pixel size/);

    const { paths, deps } = await fixture(ALL_THERE);
    const waiting = image({ source: 'rijksmuseum', sourceId: 'w1', rightsRaw: 'x', rightsOpen: true, group: 1, saleBlockedBy: ['not-sharp'], placement: pin([4.95, 52.3]) });
    await writeJsonl(paths.placed, [...PLACED, waiting]);
    const withWaiting = renderMarkdown(await runMeasure(paths, deps));
    expect(withWaiting).toMatch(/1 more are open images without a pixel size on record \(the width and height of the print file in pixels, which the sharpness rule needs\): they do not count as for sale until the size is known\./);
    expect(withWaiting).toMatch(/the first two numbers become at most 1 and 1\./);
  });

  it('gives the share with any record in the short summary too, for both samples', async () => {
    const { md } = await markdown();
    // 1 pre-war address, with a record; 2 others, 1 of them with a record
    expect(short(md)).toMatch(/Any record at all, for sale or not, shown as a picture or as a line of text: 1 of 1 \(100\.0%\) and 1 of 2 \(50\.0%\)\./);

    // a second pre-war address, on B-straat far from every pin: an image on its street, but none for sale
    const { paths, deps } = await fixture(ALL_THERE);
    const noPrint = address({ id: '0363200000000005', number: '5', streetBagId: B_BAG, street: 'B-straat', lat: 52.45 });
    const two = renderMarkdown(await runMeasure(paths, { ...deps!, addresses: [...ADDRESSES, noPrint] }));
    expect(two).toMatch(/1 of 2 addresses in buildings from before 1940 have a print to offer \(50\.0%\)/);
    expect(two).toMatch(/Any record at all, for sale or not, shown as a picture or as a line of text: 2 of 2 \(100\.0%\) and 1 of 2 \(50\.0%\)\./);
  });

  it('does not call the wider count of the address test a count of images: it counts records, also those that show as text', async () => {
    // The wider count takes every record on the map, and most records show as a line of text.
    // "With any image" read as "with a picture to look at", which the count does not say.
    const { md } = await markdown();
    expect(md).not.toMatch(/\bany image/i);
    const section = part(md, '## 4.', '## 5.');
    expect(section).toMatch(/It has \*\*any record\*\* when the same holds for any record on the map, for sale or not\. /);
    expect(section).toMatch(/Such a record can be one that shows as a line of text only \(rights group 3\), so this is not the number of addresses with a picture to look at\./);
    expect(section).toMatch(/\| With a print to offer when every missing pixel size passes \(at most\) \| With any record \|\n/);
    expect(section).toMatch(/\| Before 1940: any record \| 0 \| 0 \| 1 \| 0 \|/);
    expect(section).toMatch(/\| All other addresses: any record \| /);
  });

  it('calls an address without a standing building what it is: no finished building there', async () => {
    const { md } = await markdown();
    // the lookup knows buildings that stand or stood; a building that is planned or being built is not one of them
    expect(md).toMatch(/\| No finished building at the address point \(planned or being built, or no outline there\) \| 0 \| 1 \|/);
    expect(md).toMatch(/\| Addresses in use: no finished building at the address point \(planned or being built, or no outline there\) \| 1 \|/);
    expect(md).not.toMatch(/no building found/i);
  });

  it('marks an address in Weesp in the list, so its street is not taken for the Amsterdam street of that name', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const inWeesp = address({ id: '0457200000000009', number: '107', streetBagId: '0457300000000001', street: 'Achtergracht', lon: 5.04, lat: 52.3 });
    const md = renderMarkdown(await runMeasure(paths, { ...deps!, addresses: [...ADDRESSES, inWeesp] }));
    const list = md.slice(md.indexOf('The addresses that were tested'));
    expect(list).toMatch(/\| Achtergracht 107 \(Weesp\) \| no finished building \| 0 \| 0 \| 0 \| 0 \|/);
    expect(list).toMatch(/\| A-straat 1 \| 1900 \|/); // other addresses stay as they are
  });

  it('answers "do the lookups load" from what was loaded', async () => {
    const { md } = await markdown();
    expect(md).toMatch(/## 10\. Do streets, addresses and building years load\?\n\nYes\. /);

    // no building has a year: nothing can be drawn for the pre-war sample
    const { paths, deps } = await fixture(ALL_THERE);
    const report = await runMeasure(paths, { ...deps!, yearAt: () => undefined });
    expect(report.addressTest.prewar.tested).toBe(0);
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatch(/no address in use has a building year/);
    expect(report.notes[0]).toMatch(/address test/);
    const without = renderMarkdown(report);
    expect(without).toMatch(/## 10\. Do streets, addresses and building years load\?\n\nNot all of them: no address in use has a building year\./);
    expect(without).not.toMatch(/\nYes\. The address test above used all three/);
    expect(without).toMatch(/### Read this first/);
    // "0 of 0" is not a result: the checkpoint is not called "not reached"
    expect(without.match(/the checkpoint cannot be judged in this run/g)).toHaveLength(2);
    expect(without).not.toMatch(/checkpoint is (not )?reached/);
  });

  it('says so when the address register or the street list is empty', async () => {
    const { paths, deps } = await fixture(ALL_THERE);
    const noAddresses = await runMeasure(paths, { ...deps!, addresses: [] });
    expect(noAddresses.notes.join(' ')).toMatch(/today's address register has no address in use/);
    expect(noAddresses.notes.join(' ')).not.toMatch(/building year/); // one cause, said once
    const noStreets = await runMeasure(paths, { ...deps!, streets: makeStreetIndex([]) });
    expect(noStreets.notes.join(' ')).toMatch(/the street list is empty/);
    expect(renderMarkdown(noStreets)).toMatch(/Not all of them: the street list is empty\./);
  });

  it('lists the tested addresses with their counts', async () => {
    const { md } = await markdown();
    const list = md.slice(md.indexOf('The addresses that were tested'));
    expect(list).toMatch(/\| A-straat 1 \| 1900 \| 1 \| 1 \| 1 \| 2 \|/);
    expect(list).toMatch(/\| B-straat 2 \| 1960 \| 0 \| 0 \| 1 \| 0 \|/);
    expect(list).toMatch(/\| Nieuwe laan 3 \| no finished building \| 0 \| 0 \| 0 \| 0 \|/);
    expect(list).not.toMatch(/A-straat 4/); // withdrawn
  });

  it('shows the maps with yes or no, and keeps a bar in a note from breaking the table', async () => {
    const { md } = await markdown();
    expect(md).toMatch(/\| Balthasar Florisz\. van Berckenrode \| 1625 \| yes \|/);
    expect(md).toMatch(/\| Kadaster 1850 \| 1850 \| no \| refused \\\| twice \|/);
    expect(md).toMatch(/\| Today \| today \| yes \|/);
  });

  it('splits the Commons files that are a record of their own by set', async () => {
    const { md } = await markdown();
    // one set only: the total says it all
    expect(md).toMatch(/\| Commons files that are a record of their own, from all sets \| 1 \|\n\n/);

    const { paths, deps } = await fixture(ALL_THERE);
    await writeJsonl(paths.placed, [...PLACED, image({ source: 'commons-other', sourceId: '10', kind: 'print', onMap: false })]);
    const two = renderMarkdown(await runMeasure(paths, deps));
    expect(two).toMatch(/\| Commons files that are a record of their own, from all sets \| 2 \|\n\| of those: copies of Stadsarchief images \| 1 \|\n\| of those: other files in the Stadsarchief folders \| 1 \|\n/);
  });

  it('explains why more records carry the mark than rights group 2 holds', async () => {
    const { md } = await markdown();
    // a1 has the mark and its own picture: group 2. a5 has the mark and shows its Commons picture: group 1.
    const section = part(md, '## 2.', '## 3.');
    expect(section).toMatch(/Of the 2 records on the map with the mark, 1 is in rights group 2 of section 5\. The other 1 shows a picture from Commons and is counted there in the group of that picture\./);

    // without a joined record with the mark the two numbers are the same, and nothing needs explaining
    const oneMark = { total: 2, withArchiveMark: 1, onMapWithArchiveMark: 1 };
    const saa = { ...MERGE_STATS.bySource.saa, withArchiveMark: 1, onMapWithArchiveMark: 1, byKind: { ...MERGE_STATS.bySource.saa.byKind, photo: oneMark } };
    const { paths, deps } = await fixture({ ...ALL_THERE, mergeStats: { ...MERGE_STATS, bySource: { ...MERGE_STATS.bySource, saa } } });
    const same = renderMarkdown(await runMeasure(paths, deps));
    expect(same).not.toMatch(/is in rights group 2 of section 5/);
  });

  it('says what the numbers under the "no place" table are', async () => {
    const { md } = await markdown();
    // a2 is the one record without a place, and it is a picture: the rows and the sentence agree
    expect(md).toMatch(/Records without a place: 1\. The next table says why no place was found for them, as counted when the sources were merged\.\n/);
    expect(md).not.toMatch(/not a picture and (is|are) counted in its row/);

    const { paths, deps } = await fixture(ALL_THERE);
    const sheet = image({ source: 'saa', sourceId: 'a9', kind: 'other', onMap: false });
    await writeJsonl(paths.placed, [...PLACED, sheet]);
    const more = renderMarkdown(await runMeasure(paths, deps));
    expect(more).toMatch(
      /Records without a place: 2\. The next table says why no place was found for them, as counted when the sources were merged\. Of these 2, 1 is in the two "no place" rows of the table above \(0 \+ 1\)\. The other 1 is not a picture and is counted in its row "Not a picture \(an object or a text sheet\)"\./,
    );
  });

  it('says which records the rows for sharpness, 1940 to 1945 and unchecked images count', async () => {
    // An archive photo of 1943 that is not open: the sale rules stop at "not open", so the row for
    // the years 1940 to 1945 does not count it. The text under the table must say so, with the whole number.
    const { paths, deps } = await fixture(ALL_THERE);
    const war = image({ source: 'saa', sourceId: 'a7', yearFrom: 1943, yearTo: 1943, sensitive: true, placement: onStreet(B_STREET) });
    await writeJsonl(paths.placed, [...PLACED, war]);
    const md = renderMarkdown(await runMeasure(paths, deps));
    const section = part(md, '## 7.', '## 8.');
    expect(section).toMatch(/\| The years 1940 to 1945, or a sensitive subject \| 0 \|/);
    expect(section).toMatch(/is counted under that one reason only/);
    expect(section).toMatch(/count open images only \(rights group 1\)/);
    expect(section).toMatch(/Of all 7 records, on or off the map, 1 is from the years 1940 to 1945 or has a sensitive subject\./);
  });

  it('never prints a hole in the data as text', async () => {
    const { md } = await markdown();
    expect(md).not.toMatch(/undefined|NaN|\[object|null/);
    expect(md.endsWith('\n')).toBe(true);
  });
});
