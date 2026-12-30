import { describe, expect, expectTypeOf, it } from 'vitest';
import * as shared from '../../../shared/index-format.ts';
import {
  CELL_LIMIT,
  CELL_MAX_ZOOM,
  CELL_MIN_ZOOM,
  KINDS,
  PAGE_SIZE,
  imageBucket,
  type FrameKind,
  type IndexArea,
  type IndexCell,
  type IndexImage,
  type IndexManifest,
  type IndexPoint,
  type IndexStreet,
  type Kind,
  type SizeCode,
  type SourceId,
} from '../../../shared/index-format.ts';
import * as build from '../../src/index-build.ts';
import type * as schema from '../../src/schema.ts';

describe('imageBucket', () => {
  // The expected values were computed apart from this code, with a few lines of Python
  // (FNV-1a, 32 bits, over the UTF-8 bytes; the first three of the eight hex digits).
  it('gives the published FNV-1a values for the usual test words', () => {
    expect(imageBucket('')).toBe('811'); // 811c9dc5
    expect(imageBucket('a')).toBe('e40'); // e40c292c
    expect(imageBucket('foobar')).toBe('bf9'); // bf9cf968
  });

  it('is stable: three ids of the index keep their bucket', () => {
    expect(imageBucket('saa:PRKBB00080000003')).toBe('5fd'); // 5fd42056
    expect(imageBucket('rijksmuseum:200921691')).toBe('2f7'); // 2f77fdce
    expect(imageBucket('commons-saa:47956930')).toBe('2b6'); // 2b6c3a22
  });

  it('keeps ids of the other sources in place too', () => {
    expect(imageBucket('saa-monuments:BMAB00008000062_001')).toBe('4d4');
    expect(imageBucket('adamnet-nha:5c303f5d-04c3-de97-ac8c-4ae0bb94135e')).toBe('fda');
    expect(imageBucket('adamnet-am:3537')).toBe('f17');
    expect(imageBucket('adamnet-iisg:1000859')).toBe('665');
  });

  it('hashes the UTF-8 bytes of an id with other letters', () => {
    expect(imageBucket('commons-other:Vijzelstraat – café')).toBe('3ce'); // 3cef56ba
    // A character outside the basic plane is four UTF-8 bytes (f0 9f 97 ba), not two halves of three bytes each.
    expect(imageBucket('x:\u{1F5FA}')).toBe(imageBucket('x:\uD83D\uDDFA'));
    expect(imageBucket('x:\u{1F5FA}')).not.toBe(imageBucket('x:\uD83D'));
  });

  it('always gives three lower-case hex digits, also when the hash starts with zeros', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20_000; i++) {
      const bucket = imageBucket(`saa:${i}`);
      expect(bucket).toMatch(/^[0-9a-f]{3}$/);
      seen.add(bucket);
    }
    // 20,000 ids over 4,096 buckets: nearly every bucket is used (a perfect spread would use
    // about 4,065; this hash uses 3,972 on these ids), and some start with 0.
    expect(seen.size).toBeGreaterThan(3900);
    expect([...seen].some((b) => b.startsWith('00'))).toBe(true);
  });

  it('spreads ids evenly enough: no bucket holds more than three times its share', () => {
    const counts = new Map<string, number>();
    const total = 200_000;
    for (let i = 0; i < total; i++) {
      const bucket = imageBucket(`commons-saa:${47_000_000 + i * 7}`);
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    expect(Math.max(...counts.values())).toBeLessThan((total / 4096) * 3);
  });
});

describe('the constants and types of the index', () => {
  it('names the nine kinds in the order the timeline file stores them', () => {
    expect([...KINDS]).toEqual(['photo', 'postcard', 'print', 'map', 'poster', 'drawing', 'building-drawing', 'painting', 'other']);
  });

  it('keeps the limits of the files', () => {
    expect({ PAGE_SIZE, CELL_LIMIT, CELL_MIN_ZOOM, CELL_MAX_ZOOM }).toEqual({ PAGE_SIZE: 1000, CELL_LIMIT: 1500, CELL_MIN_ZOOM: 14, CELL_MAX_ZOOM: 17 });
  });

  it('is what the index builder still offers under its old names', () => {
    expect(build.PAGE_SIZE).toBe(shared.PAGE_SIZE);
    expect(build.CELL_LIMIT).toBe(shared.CELL_LIMIT);
    expect(build.CELL_MIN_ZOOM).toBe(shared.CELL_MIN_ZOOM);
    expect(build.CELL_MAX_ZOOM).toBe(shared.CELL_MAX_ZOOM);
    // Checked by the type check, not at run time: the builder's types are the shared ones.
    expectTypeOf<build.IndexImage>().toEqualTypeOf<IndexImage>();
    expectTypeOf<build.IndexStreet>().toEqualTypeOf<IndexStreet>();
    expectTypeOf<build.IndexArea>().toEqualTypeOf<IndexArea>();
    expectTypeOf<build.IndexPoint>().toEqualTypeOf<IndexPoint>();
    expectTypeOf<build.IndexCell>().toEqualTypeOf<IndexCell>();
    expectTypeOf<build.IndexManifest>().toEqualTypeOf<IndexManifest>();
    expectTypeOf<build.PartSize>().toEqualTypeOf<shared.PartSize>();
    expectTypeOf<build.FolderSize>().toEqualTypeOf<shared.FolderSize>();
  });

  it('uses the same sources, kinds, frame kinds and sizes as the records of the pipeline', () => {
    // Checked by the type check: when one side gains a value the other has to follow.
    expectTypeOf<SourceId>().toEqualTypeOf<schema.SourceId>();
    expectTypeOf<Kind>().toEqualTypeOf<schema.Kind>();
    expectTypeOf<FrameKind>().toEqualTypeOf<schema.FrameKind>();
    expectTypeOf<SizeCode>().toEqualTypeOf<schema.SizeCode>();
  });

  it('has room for the fields the app needs: licence, date wording, Commons page and slugs', () => {
    const image: IndexImage = {
      id: 'commons-saa:47956930', s: 'commons-saa', k: 'photo', fk: 'photo', t: 'Lindengracht 93', y: [1895, 1895], p: [4.88412, 52.37966],
      pr: 'a', st: [2843], g: 1, fs: true, sn: false, c: 'Jacob Olie, Stadsarchief Amsterdam',
      l: 'Public domain', dt: 'ca. 1895', cp: 47956930,
    };
    const street: IndexStreet = { id: 7, uri: 'https://adamlink.nl/geo/street/aakstraat/7', name: 'Aakstraat', n: 1, streetLevel: 1, sale: 0, decades: { '1930': 1 }, slug: 'aakstraat-7' };
    const area: IndexArea = { id: 1, key: 'wd:Q1', name: 'IJ', lon: 4.9, lat: 52.38, n: 1, sale: 0, decades: {}, slug: 'ij' };
    expect([image.l, image.dt, image.cp, street.slug, area.slug]).toEqual(['Public domain', 'ca. 1895', 47956930, 'aakstraat-7', 'ij']);
    // All of them are optional for now: an index written before they existed still fits the types.
    expectTypeOf<IndexImage['l']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<IndexImage['dt']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<IndexImage['cp']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<IndexStreet['slug']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<IndexArea['slug']>().toEqualTypeOf<string | undefined>();
  });
});
