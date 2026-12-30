import { describe, expect, it } from 'vitest';
import {
  FLAG,
  KINDS,
  groupOf,
  makeFlags,
  readTimeline,
  writeTimeline,
  type Timeline,
  type TimelinePlace,
} from '../../../shared/timeline-format.ts';
import { seededRandom } from '../../src/lib/rng.ts';

type Image = TimelinePlace['images'][number];

const image = (yearFrom: number, yearTo: number, flags: number = FLAG.primary | (1 << FLAG.groupShift), kind = 0): Image => ({ yearFrom, yearTo, flags, kind });

/** A position with exactly five decimals, as the index writes it (`Math.round(v * 1e5) / 1e5`). */
const fiveDecimals = (units: number): number => Math.round(units) / 1e5;

/** Turns what was read back into the shape that was written. */
function placesOf(t: Timeline): TimelinePlace[] {
  const places: TimelinePlace[] = [];
  for (let i = 0; i < t.nPlaces; i++) {
    const images: Image[] = [];
    for (let j = t.first[i]; j < t.first[i + 1]; j++) images.push({ yearFrom: t.yearFrom[j], yearTo: t.yearTo[j], flags: t.flags[j], kind: t.kind[j] });
    places.push({ lon: t.lon[i], lat: t.lat[i], type: t.type[i] as 0 | 1 | 2, ref: t.ref[i], images });
  }
  return places;
}

/** Hand-made places around the centre of Amsterdam. */
function somePlaces(n: number, seed: number, imagesPerPlace: (i: number, random: () => number) => number): TimelinePlace[] {
  const random = seededRandom(seed);
  const places: TimelinePlace[] = [];
  for (let i = 0; i < n; i++) {
    const images: Image[] = [];
    const count = imagesPerPlace(i, random);
    for (let j = 0; j < count; j++) {
      const from = 1550 + Math.floor(random() * 470);
      const group = (1 + Math.floor(random() * 3)) as 1 | 2 | 3;
      images.push({
        yearFrom: from,
        yearTo: from + Math.floor(random() * 30),
        flags: makeFlags({ sale: group === 1 && random() < 0.5, sensitive: random() < 0.05, group, picture: group !== 3, primary: random() < 0.9 }),
        kind: Math.floor(random() * KINDS.length),
      });
    }
    places.push({
      // 4.75000 … 5.05000 and 52.28000 … 52.44000: inside the span the file allows.
      lon: fiveDecimals(475_000 + Math.floor(random() * 30_001)),
      lat: fiveDecimals(5_228_000 + Math.floor(random() * 16_001)),
      type: (i % 3) as 0 | 1 | 2,
      ref: Math.floor(random() * 6000),
      images,
    });
  }
  return places;
}

describe('writeTimeline and readTimeline', () => {
  it('give back every place and every image, with positions exactly equal to the 5-decimal inputs', () => {
    const places = somePlaces(2000, 7, (_i, random) => Math.floor(random() * 6));
    const back = placesOf(readTimeline(writeTimeline(places)));
    expect(back).toHaveLength(places.length);
    for (let i = 0; i < places.length; i++) {
      // toBe, not toBeCloseTo: the very same number, so a place can be matched to `IndexImage.p`.
      expect(back[i].lon).toBe(places[i].lon);
      expect(back[i].lat).toBe(places[i].lat);
    }
    expect(back).toEqual(places);
  });

  it('gives back positions that are awkward as binary numbers', () => {
    // Read from text, as the app reads them from the index files.
    const positions: [number, number][] = JSON.parse('[[4.89123,52.37001],[4.9,52.3],[4.88412,52.37966],[5.00001,52.29999],[4.72877,52.43121],[4.9041,52.3676],[5.07,52.34999]]');
    const places = positions.map(([lon, lat], i): TimelinePlace => ({ lon, lat, type: 0, ref: i, images: [image(1900, 1900)] }));
    const t = readTimeline(writeTimeline(places));
    expect([...t.lon]).toEqual(positions.map((p) => p[0]));
    expect([...t.lat]).toEqual(positions.map((p) => p[1]));
    // And equal to what the index builder's own rounding gives.
    for (let i = 0; i < positions.length; i++) expect(t.lon[i]).toBe(Math.round(positions[i][0] * 1e5) / 1e5);
  });

  it('rounds a position with more decimals to five', () => {
    const t = readTimeline(writeTimeline([{ lon: 4.891234567, lat: 52.370006, type: 0, ref: 0, images: [] }, { lon: 4.9, lat: 52.38, type: 0, ref: 0, images: [] }]));
    expect([t.lon[0], t.lat[0]]).toEqual([4.89123, 52.37001]);
  });

  it('keeps two address places at one position with different streets', () => {
    const places: TimelinePlace[] = [
      { lon: 4.89123, lat: 52.37001, type: 0, ref: 2190, images: [image(1890, 1895), image(1920, 1920)] },
      { lon: 4.89123, lat: 52.37001, type: 0, ref: 902, images: [image(1650, 1700)] },
      { lon: 4.89123, lat: 52.37001, type: 0, ref: 0, images: [image(1930, 1930)] },
      { lon: 4.89123, lat: 52.37001, type: 1, ref: 2190, images: [image(1900, 1910)] },
    ];
    const t = readTimeline(writeTimeline(places));
    expect(t.nPlaces).toBe(4);
    expect([...t.ref]).toEqual([2190, 902, 0, 2190]);
    expect([...t.type]).toEqual([0, 0, 0, 1]);
    expect([...t.lon]).toEqual([4.89123, 4.89123, 4.89123, 4.89123]);
    expect([...t.first]).toEqual([0, 2, 3, 4, 5]);
    expect(placesOf(t)).toEqual(places);
  });

  it('keeps the places and the images in the order given', () => {
    const places: TimelinePlace[] = [
      { lon: 4.9, lat: 52.37, type: 2, ref: 3, images: [image(1700, 1750, makeFlags({ sale: true, sensitive: false, group: 1, picture: true, primary: true }), 2)] },
      { lon: 4.88, lat: 52.36, type: 0, ref: 12, images: [] },
      { lon: 4.91, lat: 52.38, type: 1, ref: 12, images: [image(1943, 1943, makeFlags({ sale: false, sensitive: true, group: 2, picture: true, primary: false }), 0), image(2001, 2001, makeFlags({ sale: false, sensitive: false, group: 3, picture: false, primary: true }), 8)] },
    ];
    const t = readTimeline(writeTimeline(places));
    expect(t.nPlaces).toBe(3);
    expect(t.nImages).toBe(3);
    expect(t.first).toHaveLength(4);
    expect([...t.first]).toEqual([0, 1, 1, 3]); // the second place has no images
    expect([...t.yearFrom]).toEqual([1700, 1943, 2001]);
    expect([...t.yearTo]).toEqual([1750, 1943, 2001]);
    expect([...t.kind]).toEqual([2, 0, 8]);
    expect([...t.flags]).toEqual([FLAG.sale | 4 | FLAG.picture | FLAG.primary, FLAG.sensitive | 8 | FLAG.picture, 12 | FLAG.primary]);
  });

  it('writes and reads a timeline without places', () => {
    const bytes = writeTimeline([]);
    expect(bytes).toHaveLength(44);
    const t = readTimeline(bytes);
    expect(t.nPlaces).toBe(0);
    expect(t.nImages).toBe(0);
    expect([...t.first]).toEqual([0]);
    expect(t.lon).toHaveLength(0);
    expect(t.yearFrom).toHaveLength(0);
  });

  it('accepts the years 0 and 65,535, every kind and a street number of 2³² − 1', () => {
    const places: TimelinePlace[] = [{ lon: 4.9, lat: 52.37, type: 1, ref: 2 ** 32 - 1, images: KINDS.map((_k, kind) => image(0, 65535, 4, kind)) }];
    expect(placesOf(readTimeline(writeTimeline(places)))).toEqual(places);
  });
});

describe('the bytes of the file', () => {
  const places: TimelinePlace[] = [
    { lon: 4.89123, lat: 52.37001, type: 0, ref: 2190, images: [image(1890, 1895, 0x35, 1), image(1920, 1921, 0x28, 7)] },
    { lon: 4.89125, lat: 52.37, type: 1, ref: 70000, images: [image(1650, 1700, 0x04, 2)] },
  ];
  const bytes = writeTimeline(places);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  it('has 44 bytes of header, 16 per place and 6 per image', () => {
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.byteLength).toBe(44 + 2 * 16 + 3 * 6);
  });

  it('starts with TLN1, the two counts and the box, little-endian', () => {
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('TLN1');
    expect(view.getUint32(4, true)).toBe(2);
    expect(view.getUint32(8, true)).toBe(3);
    expect([12, 20, 28, 36].map((at) => view.getFloat64(at, true))).toEqual([4.89123, 52.37, 4.89125, 52.37001]);
  });

  it('stores west and south as whole multiples of 0.00001', () => {
    const many = writeTimeline(somePlaces(500, 3, () => 1));
    const v = new DataView(many.buffer);
    for (const at of [12, 20, 28, 36]) {
      const value = v.getFloat64(at, true);
      expect(value).toBe(Math.round(value * 1e5) / 1e5);
    }
  });

  it('stores a place as x, y, type, three empty bytes, street or area number, count', () => {
    // First place: 0 units east and 1 unit north of the corner.
    expect([view.getUint16(44, true), view.getUint16(46, true), view.getUint8(48), view.getUint8(49), view.getUint16(50, true), view.getUint32(52, true), view.getUint32(56, true)]).toEqual([0, 1, 0, 0, 0, 2190, 2]);
    // Second place: 2 units east, 0 north.
    expect([view.getUint16(60, true), view.getUint16(62, true), view.getUint8(64), view.getUint8(65), view.getUint16(66, true), view.getUint32(68, true), view.getUint32(72, true)]).toEqual([2, 0, 1, 0, 0, 70000, 1]);
  });

  it('stores an image as first year, last year, flags, kind, in the order of the places', () => {
    const at = 44 + 2 * 16;
    const read = (o: number) => [view.getUint16(o, true), view.getUint16(o + 2, true), view.getUint8(o + 4), view.getUint8(o + 5)];
    expect(read(at)).toEqual([1890, 1895, 0x35, 1]);
    expect(read(at + 6)).toEqual([1920, 1921, 0x28, 7]);
    expect(read(at + 12)).toEqual([1650, 1700, 0x04, 2]);
  });

  it('is the same on a second run', () => {
    expect(Buffer.from(writeTimeline(places)).equals(Buffer.from(bytes))).toBe(true);
  });

  it('is byte for byte what another program writes from the description of the format', () => {
    // Made apart from this code with Python's struct.pack('<…'), so the layout is pinned down
    // from outside: header, the two places, the three images.
    expect(Buffer.from(bytes).toString('hex')).toBe(
      '544c4e31' + '02000000' + '03000000' +
      '38dbdc989e901340' + '8fc2f5285c2f4a40' + '713d0ad7a3901340' + 'b398d87c5c2f4a40' +
      '0000' + '0100' + '00' + '00' + '0000' + '8e080000' + '02000000' +
      '0200' + '0000' + '01' + '00' + '0000' + '70110100' + '01000000' +
      '6207' + '6707' + '35' + '01' +
      '8007' + '8107' + '28' + '07' +
      '7206' + 'a406' + '04' + '02',
    );
  });
});

describe('what the writer refuses', () => {
  const at = (lon: number, lat: number): TimelinePlace => ({ lon, lat, type: 0, ref: 0, images: [] });

  it('throws when the places span more than 65,535 units from west to east', () => {
    expect(() => writeTimeline([at(4.5, 52.37), at(fiveDecimals(450_000 + 65_535), 52.37)])).not.toThrow();
    expect(() => writeTimeline([at(4.5, 52.37), at(fiveDecimals(450_000 + 65_536), 52.37)])).toThrow(/65,?535/);
  });

  it('throws when the places span more than 65,535 units from south to north', () => {
    expect(() => writeTimeline([at(4.9, 52), at(4.9, fiveDecimals(5_200_000 + 65_535))])).not.toThrow();
    expect(() => writeTimeline([at(4.9, 52), at(4.9, fiveDecimals(5_200_000 + 65_536))])).toThrow(/65,?535/);
  });

  it('reads the widest span back exactly', () => {
    const places = [at(4.5, 52), at(fiveDecimals(450_000 + 65_535), fiveDecimals(5_200_000 + 65_535))];
    const t = readTimeline(writeTimeline(places));
    expect([t.lon[1], t.lat[1]]).toEqual([5.15535, 52.65535]);
  });

  it('throws when a place holds more than 2³² − 1 images', () => {
    // No real list can be that long, so a stand-in that only claims the length.
    const tooMany = { length: 2 ** 32 } as unknown as Image[];
    expect(() => writeTimeline([{ lon: 4.9, lat: 52.37, type: 0, ref: 0, images: tooMany }])).toThrow(/images/);
  });

  it('throws when all places together hold more than 2³² − 1 images', () => {
    const half = { length: 2 ** 31 } as unknown as Image[];
    expect(() => writeTimeline([{ ...at(4.9, 52.37), images: half }, { ...at(4.9, 52.37), images: half }])).toThrow(/images/);
  });

  it('throws on a position that is not a number or not on earth', () => {
    expect(() => writeTimeline([at(Number.NaN, 52.37)])).toThrow(/place 0/);
    expect(() => writeTimeline([at(4.9, Number.POSITIVE_INFINITY)])).toThrow(/place 0/);
    expect(() => writeTimeline([at(4.9, 52.37), at(181, 52.37)])).toThrow(/place 1/);
    expect(() => writeTimeline([at(4.9, 91)])).toThrow(/place 0/);
  });

  it('throws on a type, street number, year, flags or kind that does not fit its bytes', () => {
    const one = (patch: Partial<TimelinePlace>, img?: Partial<Image>): TimelinePlace[] => [
      { lon: 4.9, lat: 52.37, type: 0, ref: 1, images: img ? [{ ...image(1900, 1910), ...img }] : [], ...patch },
    ];
    expect(() => writeTimeline(one({}, {}))).not.toThrow();
    expect(() => writeTimeline(one({ type: 3 as unknown as 0 }))).toThrow(/type/);
    expect(() => writeTimeline(one({ ref: -1 }))).toThrow(/ref/);
    expect(() => writeTimeline(one({ ref: 2 ** 32 }))).toThrow(/ref/);
    expect(() => writeTimeline(one({ ref: 1.5 }))).toThrow(/ref/);
    expect(() => writeTimeline(one({}, { yearFrom: -50 }))).toThrow(/year/);
    expect(() => writeTimeline(one({}, { yearTo: 65536 }))).toThrow(/year/);
    expect(() => writeTimeline(one({}, { yearFrom: 1900.5 }))).toThrow(/year/);
    expect(() => writeTimeline(one({}, { yearFrom: Number.NaN }))).toThrow(/year/);
    expect(() => writeTimeline(one({}, { flags: 256 }))).toThrow(/flags/);
    expect(() => writeTimeline(one({}, { flags: -1 }))).toThrow(/flags/);
    expect(() => writeTimeline(one({}, { kind: KINDS.length }))).toThrow(/kind/);
    expect(() => writeTimeline(one({}, { kind: -1 }))).toThrow(/kind/);
  });

  it('throws on an image without a rights group in its flags', () => {
    expect(() => writeTimeline([{ lon: 4.9, lat: 52.37, type: 0, ref: 1, images: [image(1900, 1900, FLAG.sale | FLAG.primary)] }])).toThrow(/group/);
  });

  it('says which place and which image is wrong', () => {
    const places: TimelinePlace[] = [
      { lon: 4.9, lat: 52.37, type: 0, ref: 1, images: [image(1900, 1900)] },
      { lon: 4.9, lat: 52.37, type: 0, ref: 1, images: [image(1900, 1900), image(1900, 70000)] },
    ];
    expect(() => writeTimeline(places)).toThrow(/place 1.*image 1/s);
  });
});

describe('what the reader refuses', () => {
  const good = writeTimeline([{ lon: 4.9, lat: 52.37, type: 0, ref: 1, images: [image(1900, 1900), image(1910, 1910)] }]);

  it('throws on a file that does not start with TLN1', () => {
    const other = good.slice();
    other[3] = '2'.charCodeAt(0);
    expect(() => readTimeline(other)).toThrow(/TLN1/);
    expect(() => readTimeline(new TextEncoder().encode('<!doctype html><html><head><title>Not found</title></head></html>'))).toThrow(/TLN1/);
  });

  it('throws on a file that is cut short or too long', () => {
    expect(() => readTimeline(good.slice(0, good.length - 1))).toThrow(/bytes/);
    expect(() => readTimeline(good.slice(0, 20))).toThrow(/bytes/);
    expect(() => readTimeline(new Uint8Array(0))).toThrow(/bytes/);
    const longer = new Uint8Array(good.length + 6);
    longer.set(good);
    expect(() => readTimeline(longer)).toThrow(/bytes/);
  });

  it('throws when the counts of the places do not add up to the number of images', () => {
    const other = good.slice();
    new DataView(other.buffer).setUint32(44 + 12, 1, true); // the place now claims one image of the two
    expect(() => readTimeline(other)).toThrow(/images/);
  });

  it('reads an ArrayBuffer, a Uint8Array and a part of a larger buffer alike', () => {
    const expected = placesOf(readTimeline(good));
    expect(placesOf(readTimeline(good.buffer))).toEqual(expected);
    // As Node hands out a small file: a view somewhere inside a larger block of memory, at an odd offset.
    const block = new Uint8Array(good.length + 64);
    block.set(good, 13);
    expect(placesOf(readTimeline(block.subarray(13, 13 + good.length)))).toEqual(expected);
    expect(placesOf(readTimeline(Buffer.from(good)))).toEqual(expected);
  });
});

describe('flags', () => {
  it('has the bits of the file format', () => {
    expect(FLAG).toEqual({ sale: 1, sensitive: 2, groupShift: 2, picture: 16, primary: 32 });
  });

  it('makeFlags packs and groupOf unpacks', () => {
    expect(makeFlags({ sale: false, sensitive: false, group: 1, picture: false, primary: false })).toBe(0b000100);
    expect(makeFlags({ sale: true, sensitive: false, group: 1, picture: true, primary: true })).toBe(0b110101);
    expect(makeFlags({ sale: false, sensitive: true, group: 2, picture: true, primary: false })).toBe(0b011010);
    expect(makeFlags({ sale: false, sensitive: false, group: 3, picture: false, primary: true })).toBe(0b101100);
    for (const group of [1, 2, 3] as const) {
      for (const bits of [0, FLAG.sale, FLAG.sensitive | FLAG.picture, FLAG.sale | FLAG.sensitive | FLAG.picture | FLAG.primary]) {
        expect(groupOf(bits | (group << FLAG.groupShift))).toBe(group);
      }
    }
  });

  it('names the same kinds as the index', () => {
    expect(KINDS.indexOf('photo')).toBe(0);
    expect(KINDS.indexOf('postcard')).toBe(1);
    expect(KINDS).toHaveLength(9);
  });
});

describe('speed', () => {
  it('reads a timeline of 50,000 places and 300,000 images in under 50 ms', () => {
    const places = somePlaces(50_000, 11, () => 6);
    const bytes = writeTimeline(places);
    expect(bytes.byteLength).toBe(44 + 50_000 * 16 + 300_000 * 6);

    // Five reads, each on its own copy of the bytes. A machine that is busy with other work can
    // stall a single read, so the middle one of the five has to be under the limit.
    const times: number[] = [];
    let t: Timeline | undefined;
    for (let run = 0; run < 5; run++) {
      const copy = bytes.slice().buffer;
      const start = performance.now();
      t = readTimeline(copy);
      times.push(performance.now() - start);
    }
    const sorted = [...times].sort((a, b) => a - b);
    console.log(`readTimeline, 50,000 places and 300,000 images (${bytes.byteLength} bytes): first read ${times[0].toFixed(1)} ms, middle of five ${sorted[2].toFixed(1)} ms, best ${sorted[0].toFixed(1)} ms`);
    expect(sorted[2]).toBeLessThan(50);

    expect(t!.nPlaces).toBe(50_000);
    expect(t!.nImages).toBe(300_000);
    expect(t!.first[50_000]).toBe(300_000);
    // Spot checks, so that a fast but wrong reader does not pass.
    for (const i of [0, 1, 24_999, 49_999]) {
      expect(t!.lon[i]).toBe(places[i].lon);
      expect(t!.lat[i]).toBe(places[i].lat);
      expect(t!.ref[i]).toBe(places[i].ref);
      const j = t!.first[i] + 5;
      expect([t!.yearFrom[j], t!.yearTo[j], t!.flags[j], t!.kind[j]]).toEqual([places[i].images[5].yearFrom, places[i].images[5].yearTo, places[i].images[5].flags, places[i].images[5].kind]);
    }
  });
});
