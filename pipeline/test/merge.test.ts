import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeStreetIndex } from '../src/geo/streets.ts';
import { openJsonlWriter, readJsonl } from '../src/lib/files.ts';
import {
  NOT_A_PICTURE,
  NOT_PLACED,
  NO_DATE,
  SOURCE_ORDER,
  type MergeContext,
  type MergeStats,
  bestFilePerNumber,
  finishImage,
  joinCommons,
  loadDoNotJoin,
  loadMergeContext,
  mergeRecords,
  placeWith,
  runMerge,
  stages,
  summaryLines,
} from '../src/merge.ts';
import { WHY, loadPlaceContext, placeRecord, type PlaceContext } from '../src/place/placement.ts';
import type { ImageRecord, PlacedImage, Placement, Settings, SourceId } from '../src/schema.ts';

// The placement step itself stays real. Only its loader and `placeRecord` are watched, so a test
// can give the loader hand-made lookups and see what the merge passes on.
vi.mock('../src/place/placement.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/place/placement.ts')>();
  return { ...real, loadPlaceContext: vi.fn(real.loadPlaceContext), placeRecord: vi.fn(real.placeRecord) };
});

// ---------------------------------------------------------------------------------------------
// Hand-made records and a stand-in for the placement step

const SETTINGS: Settings = { name: 'Working title', archivePhotosForSale: true, archivePictures: false, contactEmail: '' };
const PUBLIC_DOMAIN_MARK = 'https://creativecommons.org/publicdomain/mark/1.0/';
const KEIZERSGRACHT = 'https://adamlink.nl/geo/street/keizersgracht/2194';

const AT_DAM: Placement = { precision: 'address', method: 'building', lon: 4.8914, lat: 52.3731, streetUris: [] };
const ON_KEIZERSGRACHT: Placement = { precision: 'street', method: 'street', lon: 4.887, lat: 52.366, streetUris: [KEIZERSGRACHT] };
const IN_THE_IJ: Placement = { precision: 'area', method: 'area', lon: 4.9, lat: 52.383, streetUris: [], areaKey: 'wd:Q1653', areaName: 'IJ' };

/** Places a record by the words in its text hints, so a test can see whose hints were used. */
function fakePlace(r: ImageRecord): { placement?: Placement; why: string } {
  const text = r.placeHints.map((h) => (h.type === 'text' ? h.text : '')).join(' | ');
  if (/\bDam\b/.test(text)) return { placement: AT_DAM, why: 'text: title' };
  if (/\bKeizersgracht\b/.test(text)) return { placement: ON_KEIZERSGRACHT, why: 'linked street' };
  if (/\bIJ\b/.test(text)) return { placement: IN_THE_IJ, why: 'wikidata area' };
  if (/\bHaarlem\b/.test(text)) return { why: WHY.otherTown };
  if (/ en /.test(text)) return { why: 'several places' };
  return { why: 'no place' };
}

function context(over: Partial<MergeContext> = {}): MergeContext {
  return { place: fakePlace, settings: SETTINGS, sensitiveWords: ['razzia'], handChecked: new Set<string>(), ...over };
}

function record(source: SourceId, sourceId: string, over: Partial<ImageRecord> = {}): ImageRecord {
  const title = over.title ?? 'Stadsgezicht';
  return {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    kind: 'photo',
    title,
    makers: [],
    rightsRaw: '',
    rightsOpen: false,
    credit: 'Test',
    placeHints: [{ type: 'text', field: 'title', text: title }],
    ...over,
  };
}

/** An archive record with the 2018 mark, dated 1890, the way the Adamlink source writes it. */
function archive(sourceId: string, over: Partial<ImageRecord> = {}): ImageRecord {
  return record('saa', sourceId, {
    title: 'Dam met het Paleis',
    makers: ['Jacob Olie'],
    yearFrom: 1890,
    yearTo: 1890,
    dateText: '1890-01-01/1890-12-31',
    rightsRaw: 'Auteursrechtvrij',
    rightsOpen: true,
    licenseShort: 'CC0',
    credit: 'Stadsarchief Amsterdam, Collectie Jacob Olie',
    recordUrl: `http://beeldbank.amsterdam.nl/afbeelding/${sourceId}`,
    archiveImageNumber: sourceId,
    archiveUuid: 'c0e149a6-b378-bcb4-09e3-845ee2b1c6e1',
    ...over,
  });
}

/** A Commons copy of an archive image: public domain, 6000 x 4000, undated. */
function commonsFile(pageId: number, imageNumber: string | undefined, over: Partial<ImageRecord> = {}): ImageRecord {
  const title = over.title ?? `Jacob Olie, Afb ${imageNumber ?? 'zonder nummer'}`;
  return record('commons-saa', String(pageId), {
    title,
    makers: ['Olie, Jacob'],
    rightsRaw: 'Public domain',
    rightsOpen: true,
    licenseShort: 'Public domain',
    credit: 'Olie, Jacob, via Wikimedia Commons',
    recordUrl: `https://commons.wikimedia.org/wiki/File:${pageId}.jpg`,
    thumbUrl: `https://commons.wikimedia.org/wiki/Special:FilePath/${pageId}.jpg?width=500`,
    printUrl: `https://upload.wikimedia.org/wikipedia/commons/a/aa/${pageId}.jpg`,
    width: 6000,
    height: 4000,
    archiveImageNumber: imageNumber,
    archiveUuid: 'ffffffff-0000-0000-0000-000000000000',
    ...over,
  });
}

/** A Rijksmuseum print in the public domain, 5000 x 4000, dated 1890. */
function rijks(sourceId: string, over: Partial<ImageRecord> = {}): ImageRecord {
  return record('rijksmuseum', sourceId, {
    kind: 'print',
    title: 'Gezicht op de Dam',
    yearFrom: 1890,
    yearTo: 1890,
    rightsRaw: PUBLIC_DOMAIN_MARK,
    rightsOpen: true,
    licenseShort: 'Public domain',
    credit: 'Rijksmuseum',
    recordUrl: `https://id.rijksmuseum.nl/${sourceId}`,
    thumbUrl: `https://iiif.micr.io/img${sourceId}/full/400,/0/default.jpg`,
    printUrl: `https://iiif.micr.io/img${sourceId}/full/max/0/default.jpg`,
    width: 5000,
    height: 4000,
    ...over,
  });
}

async function run(inputs: Partial<Record<SourceId, ImageRecord[]>>, ctx: MergeContext = context()): Promise<{ images: PlacedImage[]; stats: MergeStats }> {
  const images: PlacedImage[] = [];
  const readers = Object.fromEntries(Object.entries(inputs).map(([source, list]) => [source, () => list]));
  const stats = await mergeRecords(readers, ctx, (image) => {
    images.push(image);
  });
  return { images, stats };
}

// ---------------------------------------------------------------------------------------------

describe('join of a Commons file and its archive record (design rule 3)', () => {
  it('keeps the archive title and takes the Commons pixel size', async () => {
    const a = archive('010005000406');
    const f = commonsFile(111, '010005000406');
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] });

    expect(images).toHaveLength(1);
    const image = images[0];
    // From the archive record.
    expect(image.id).toBe('saa:010005000406');
    expect(image.source).toBe('saa');
    expect(image.sourceId).toBe('010005000406');
    expect(image.kind).toBe('photo');
    expect(image.title).toBe('Dam met het Paleis');
    expect(image.makers).toEqual(['Jacob Olie']);
    expect([image.yearFrom, image.yearTo]).toEqual([1890, 1890]);
    expect(image.dateText).toBe('1890-01-01/1890-12-31');
    expect(image.placeHints).toEqual(a.placeHints);
    expect(image.recordUrl).toBe('http://beeldbank.amsterdam.nl/afbeelding/010005000406');
    expect(image.archiveImageNumber).toBe('010005000406');
    expect(image.archiveUuid).toBe('c0e149a6-b378-bcb4-09e3-845ee2b1c6e1');
    // From the Commons file.
    expect([image.width, image.height]).toEqual([6000, 4000]);
    expect(image.printUrl).toBe(f.printUrl);
    expect(image.thumbUrl).toBe(f.thumbUrl);
    expect(image.rightsRaw).toBe('Public domain');
    expect(image.rightsOpen).toBe(true);
    expect(image.licenseShort).toBe('Public domain');
    expect(image.commonsPageId).toBe(111);
    expect(image.credit).toBe('Stadsarchief Amsterdam, Collectie Jacob Olie, via Wikimedia Commons');
    // And what follows from the two together.
    expect(image.placement).toEqual(AT_DAM);
    expect(image.onMap).toBe(true);
    expect(image.group).toBe(1);
    expect(image.forSale).toBe(true);
    expect(image.saleBlockedBy).toEqual([]);
    expect(image.sizes).toEqual(['20x30', '30x40', '50x70', '70x100']);
    expect(image.frameKind).toBe('photo');

    expect(stats.commons).toMatchObject({ files: 1, withImageNumber: 1, joined: 1, keptArchiveRights: 0, sameNumberDropped: 0, ownImage: 0 });
    expect(stats.bySource.saa?.joinedCommons).toBe(1);
    expect(stats.bySource['commons-saa']?.total).toBe(0); // the file is part of the archive image now
  });

  it('takes every picture field from the file, also an empty one', () => {
    const joined = joinCommons(archive('010005000406', { licenseShort: 'CC0' }), commonsFile(111, '010005000406', { licenseShort: undefined, thumbUrl: undefined }));
    expect(joined.record.licenseShort).toBeUndefined();
    expect(joined.record.thumbUrl).toBeUndefined();
    expect('licenseShort' in joined.record).toBe(false);
    expect(joined.usesFile).toBe(true);
    expect(joined.commonsPageId).toBe(111);
  });

  it('two files for one number keep the larger', async () => {
    const small = commonsFile(5, '010005000406', { width: 2000, height: 1500 });
    const large = commonsFile(6, '010005000406', { width: 6000, height: 4500 });
    for (const files of [[small, large], [large, small]]) {
      const { images, stats } = await run({ saa: [archive('010005000406')], 'commons-saa': files });
      expect(images).toHaveLength(1);
      expect(images[0].commonsPageId).toBe(6);
      expect([images[0].width, images[0].height]).toEqual([6000, 4500]);
      expect(images[0].printUrl).toBe(large.printUrl);
      expect(stats.commons).toMatchObject({ files: 2, joined: 1, sameNumberDropped: 1, ownImage: 0 });
    }
  });

  it('of two files of the same size the one uploaded first counts, and a file without a size loses', () => {
    const picked = bestFilePerNumber([commonsFile(64261876, 'A'), commonsFile(9028976, 'A'), commonsFile(7, 'B', { width: undefined, height: undefined }), commonsFile(8, 'B', { width: 10, height: 10 })]);
    expect(picked.best.get('A')?.sourceId).toBe('9028976');
    expect(picked.best.get('B')?.sourceId).toBe('8');
    expect(picked.dropped).toEqual(new Set(['commons-saa:64261876', 'commons-saa:7']));
  });

  it('leaves files of other sets and files without a number alone', () => {
    const other = record('commons-other', '41', { archiveImageNumber: 'A', width: 9000, height: 9000 });
    const picked = bestFilePerNumber([other, commonsFile(5, 'A'), commonsFile(6, undefined), commonsFile(7, '')]);
    expect([...picked.best.keys()]).toEqual(['A']);
    expect(picked.best.get('A')?.id).toBe('commons-saa:5');
    expect(picked.dropped.size).toBe(0);
  });

  it('an open file counts before a larger file that is not open', () => {
    const open = commonsFile(5, 'A', { width: 2000, height: 1500 });
    const closed = commonsFile(6, 'A', { width: 9000, height: 6000, rightsRaw: 'CC BY 4.0', rightsOpen: false, licenseShort: 'CC BY 4.0' });
    expect(bestFilePerNumber([closed, open]).best.get('A')?.sourceId).toBe('5');
  });

  it('an archive record without year joined to a Commons file dated 1895 is on the map in 1895', async () => {
    const a = archive('010005000406', { yearFrom: undefined, yearTo: undefined, dateText: undefined });
    const f = commonsFile(111, '010005000406', { yearFrom: 1895, yearTo: 1895, dateText: '1895' });
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] });
    expect(images).toHaveLength(1);
    expect([images[0].yearFrom, images[0].yearTo]).toEqual([1895, 1895]);
    expect(images[0].dateText).toBe('1895');
    expect(images[0].onMap).toBe(true);
    expect(stats.commons.yearsFromCommons).toBe(1);
    expect(stats.bySource.saa).toMatchObject({ total: 1, withYear: 1, onMap: 1 });
  });

  it('a dated archive record keeps its own years', async () => {
    const f = commonsFile(111, '010005000406', { yearFrom: 1900, yearTo: 1910, dateText: 'ca. 1905' });
    const { images, stats } = await run({ saa: [archive('010005000406')], 'commons-saa': [f] });
    expect([images[0].yearFrom, images[0].yearTo, images[0].dateText]).toEqual([1890, 1890, '1890-01-01/1890-12-31']);
    expect(stats.commons.yearsFromCommons).toBe(0);
  });

  it('an archive record that cannot be placed takes the place of the Commons file', async () => {
    const a = archive('010005000406', { title: 'Stadsgezicht', placeHints: [{ type: 'text', field: 'title', text: 'Stadsgezicht' }] });
    const f = commonsFile(111, '010005000406', { placeHints: [{ type: 'text', field: 'category', text: 'Keizersgracht' }] });
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] });
    expect(images[0].placement).toEqual(ON_KEIZERSGRACHT);
    expect(images[0].onMap).toBe(true);
    expect(images[0].placeHints).toEqual(a.placeHints); // the record keeps the archive's hints
    expect(stats.commons.placeFromCommons).toBe(1);
    expect(stats.all.placedBy).toEqual({ 'linked street': 1 });
  });

  it('the file name and the description of the file do not place an archive record', async () => {
    // The description on Commons is the archive's own text. A street in it is often not where the
    // image is: the address of a publisher, a landmark on a map of the whole city.
    const a = archive('010005000406', { kind: 'map', title: 'Kaart van Amsterdam', placeHints: [{ type: 'text', field: 'title', text: 'Kaart van Amsterdam' }] });
    const f = commonsFile(111, '010005000406', {
      title: 'Kaart met de Dam, Afb 010005000406',
      placeHints: [
        { type: 'text', field: 'title', text: 'Kaart met de Dam, Afb 010005000406' },
        { type: 'text', field: 'description', text: 'Kaart van Amsterdam. Uitgegeven door Hendrik de Leth op de Dam' },
      ],
    });
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] });
    expect(images[0].placement).toBeUndefined();
    expect(images[0].onMap).toBe(false);
    expect(images[0].commonsPageId).toBe(111); // still joined: the picture is the file's
    expect(stats.commons.placeFromCommons).toBe(0);
    expect(stats.all.unplaced).toEqual({ 'no place': 1 });
  });

  it('does not ask for a place a second time when the file adds nothing to go by', () => {
    let asked = 0;
    const place = (r: ImageRecord) => {
      asked++;
      return fakePlace(r);
    };
    const a = archive('010005000406', { title: 'Stadsgezicht', placeHints: [] });
    const f = commonsFile(111, '010005000406'); // its only hint is its file name
    const done = finishImage(joinCommons(a, f).record, context({ place }), { fallback: f });
    expect(done.image.placement).toBeUndefined();
    expect(done.why).toBe('no place');
    expect(asked).toBe(1);
  });

  it('coordinates, categories and the place line of the file do', () => {
    const a = archive('010005000406', { title: 'Stadsgezicht', placeHints: [] });
    const seen: ImageRecord[] = [];
    const place = (r: ImageRecord) => {
      seen.push(r);
      return fakePlace(r);
    };
    const f = commonsFile(111, '010005000406', {
      placeHints: [
        { type: 'coords', lon: 4.89, lat: 52.37, of: 'object' },
        { type: 'text', field: 'category', text: 'Dam' },
        { type: 'text', field: 'place-label', text: 'Nieuwezijds Voorburgwal' },
        { type: 'text', field: 'title', text: 'Bestandsnaam' },
        { type: 'text', field: 'description', text: 'Beschrijving' },
      ],
    });
    const done = finishImage(joinCommons(a, f).record, context({ place }), { joinedCommons: true, commonsPageId: 111, fallback: f });
    expect(done.placeFromFallback).toBe(true);
    expect(done.image.placement).toEqual(AT_DAM);
    expect(seen[1].placeHints).toEqual(f.placeHints.slice(0, 3));
    expect(f.placeHints).toHaveLength(5); // the file's own record is left as it was
  });

  it('an archive record that shows another town stays off the map, whatever the file says', async () => {
    const a = archive('010005000406', { title: 'Kerkstraat te Haarlem', placeHints: [{ type: 'text', field: 'place-label', text: 'Haarlem' }] });
    const f = commonsFile(111, '010005000406', { placeHints: [{ type: 'text', field: 'category', text: 'Keizersgracht' }] });
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] });
    expect(images[0].placement).toBeUndefined();
    expect(images[0].onMap).toBe(false);
    expect(stats.commons.placeFromCommons).toBe(0);
    expect(stats.all.unplaced).toEqual({ [WHY.otherTown]: 1 });

    const outside = finishImage(joinCommons(a, f).record, context({ place: (r) => (r.source === 'saa' ? { why: WHY.outside } : fakePlace(r)) }), { fallback: f });
    expect(outside.image.placement).toBeUndefined();
    expect(outside.why).toBe(WHY.outside);
  });

  it('an archive record that a hand correction keeps off the map stays off, whatever the file says (decision F1: applied last)', async () => {
    const a = archive('010005000406', { title: 'Stadsgezicht', placeHints: [] });
    const f = commonsFile(111, '010005000406', { placeHints: [{ type: 'text', field: 'category', text: 'Keizersgracht' }] });
    const asked: string[] = [];
    const place = (r: ImageRecord) => {
      asked.push(r.id);
      return r.source === 'saa' ? { why: WHY.handCorrection } : fakePlace(r);
    };
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] }, context({ place }));
    expect(images).toHaveLength(1);
    expect(images[0].placement).toBeUndefined();
    expect(images[0].onMap).toBe(false);
    expect(images[0].commonsPageId).toBe(111); // still joined: the picture is the file's
    expect(stats.commons.placeFromCommons).toBe(0);
    expect(stats.all.unplaced).toEqual({ [WHY.handCorrection]: 1 });
    expect(asked).toEqual(['saa:010005000406']); // the file is not asked for a place

    // the same for a record whose only place is where the object is kept (decision F2)
    const kept = finishImage(joinCommons(a, f).record, context({ place: (r) => (r.source === 'saa' ? { why: WHY.kept } : fakePlace(r)) }), { fallback: f });
    expect(kept.image.placement).toBeUndefined();
    expect(kept.why).toBe(WHY.kept);
    expect(kept.placeFromFallback).toBe(false);
  });

  it('an archive record that can be placed keeps its own place', async () => {
    const f = commonsFile(111, '010005000406', { placeHints: [{ type: 'text', field: 'category', text: 'Keizersgracht' }] });
    const { images, stats } = await run({ saa: [archive('010005000406')], 'commons-saa': [f] });
    expect(images[0].placement).toEqual(AT_DAM);
    expect(stats.commons.placeFromCommons).toBe(0);
  });

  it('places the Commons hints with the years of the joined image', async () => {
    const asked: ImageRecord[] = [];
    const place = (r: ImageRecord) => {
      asked.push(r);
      return fakePlace(r);
    };
    const a = archive('010005000406', { title: 'Stadsgezicht', placeHints: [] });
    const f = commonsFile(111, '010005000406', { yearFrom: 1700, yearTo: 1700, placeHints: [{ type: 'text', field: 'category', text: 'Dam' }] });
    await run({ saa: [a], 'commons-saa': [f] }, context({ place }));
    expect(asked).toHaveLength(2);
    expect([asked[1].yearFrom, asked[1].yearTo]).toEqual([1890, 1890]);
    expect(asked[1].placeHints).toEqual(f.placeHints);
  });

  it('a Commons archive file without a match stays its own image', async () => {
    const unknownNumber = commonsFile(21, 'OSIM00004001658', { title: 'Dam, Afb OSIM00004001658', yearFrom: 1900, yearTo: 1900 });
    const noNumber = commonsFile(22, undefined, { title: 'Keizersgracht in de sneeuw', yearFrom: 1901, yearTo: 1901 });
    const { images, stats } = await run({ saa: [archive('010005000406')], 'commons-saa': [unknownNumber, noNumber] });

    expect(images.map((i) => i.id)).toEqual(['saa:010005000406', 'commons-saa:21', 'commons-saa:22']);
    expect(images[0].commonsPageId).toBeUndefined();
    expect(images[0].group).toBe(2); // the archive record alone: the 2018 mark, no print file
    expect(images[0].saleBlockedBy).toEqual(['no-print-file']);
    for (const own of images.slice(1)) {
      expect(own.commonsPageId).toBeUndefined();
      expect(own.source).toBe('commons-saa');
      expect(own.group).toBe(1);
      expect(own.forSale).toBe(true);
      expect(own.onMap).toBe(true);
    }
    expect(images[1].credit).toBe('Olie, Jacob, via Wikimedia Commons');
    expect(stats.commons).toMatchObject({ files: 2, withImageNumber: 1, joined: 0, ownImage: 2, ownImageNoNumber: 1, ownImageNoArchiveRecord: 1 });
  });

  it('two unmatched files with one number are one image, the larger', async () => {
    const { images, stats } = await run({ 'commons-saa': [commonsFile(5, 'X1', { width: 100, height: 100 }), commonsFile(6, 'X1')] });
    expect(images.map((i) => i.id)).toEqual(['commons-saa:6']);
    expect(stats.commons).toMatchObject({ files: 2, sameNumberDropped: 1, ownImage: 1 });
  });

  it('joins a record of the monuments set too', async () => {
    const monument = record('saa-monuments', 'BMAB00001000001_001', { title: 'Keizersgracht 672', yearFrom: 1930, yearTo: 1930, credit: 'Stadsarchief Amsterdam, Collectie Bureau Monumentenzorg', archiveImageNumber: 'BMAB00001000001_001' });
    const { images, stats } = await run({ 'saa-monuments': [monument], 'commons-saa': [commonsFile(31, 'BMAB00001000001_001')] });
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ id: 'saa-monuments:BMAB00001000001_001', commonsPageId: 31, group: 1, forSale: true, credit: 'Stadsarchief Amsterdam, Collectie Bureau Monumentenzorg, via Wikimedia Commons' });
    expect(stats.commons.joinedTo).toEqual({ 'saa-monuments': 1 });
  });

  it('the key on the archive side is the number of the record itself', async () => {
    // The plan joins on the record's own number (`sourceId`), not on a second field that repeats it.
    const plain = archive('010005000406', { archiveImageNumber: undefined });
    const other = archive('010005000999', { archiveImageNumber: '010005000406' });
    const { images } = await run({ saa: [other, plain], 'commons-saa': [commonsFile(111, '010005000406')] });
    expect(images.map((i) => [i.id, i.commonsPageId])).toEqual([
      ['saa:010005000999', undefined],
      ['saa:010005000406', 111],
    ]);
  });

  it('only files that name the archive are joined', async () => {
    const other = record('commons-other', '41', { title: 'Dam', archiveImageNumber: '010005000406', rightsRaw: 'Public domain', rightsOpen: true, yearFrom: 1890, yearTo: 1890 });
    const { images } = await run({ saa: [archive('010005000406')], 'commons-other': [other] });
    expect(images.map((i) => i.id)).toEqual(['saa:010005000406', 'commons-other:41']);
    expect(images[0].commonsPageId).toBeUndefined();
  });

  it('the setting "archive photos for sale" off moves the joined image to group 2', async () => {
    const { images } = await run({ saa: [archive('010005000406')], 'commons-saa': [commonsFile(111, '010005000406')] }, context({ settings: { ...SETTINGS, archivePhotosForSale: false } }));
    expect(images[0]).toMatchObject({ group: 2, forSale: false, saleBlockedBy: ['setting-off'], commonsPageId: 111 });
  });
});

describe('join when the Commons file is not open (decision D12)', () => {
  const notOpen = { rightsRaw: 'CC BY 4.0', rightsOpen: false, licenseShort: 'CC BY 4.0' } as const;

  it('an archive record with the 2018 mark keeps its own rights: group 2, no print file, one image', async () => {
    const a = archive('010005000406');
    const { images, stats } = await run({ saa: [a], 'commons-saa': [commonsFile(111, '010005000406', notOpen)] });

    expect(images).toHaveLength(1); // the Commons file is this same image, not a second one
    const image = images[0];
    expect(image.id).toBe('saa:010005000406');
    expect(image.rightsRaw).toBe('Auteursrechtvrij');
    expect(image.rightsOpen).toBe(true);
    expect(image.licenseShort).toBe('CC0');
    expect(image.credit).toBe('Stadsarchief Amsterdam, Collectie Jacob Olie');
    expect(image.printUrl).toBeUndefined();
    expect(image.thumbUrl).toBeUndefined();
    expect(image.width).toBeUndefined();
    expect(image.height).toBeUndefined();
    expect(image.commonsPageId).toBeUndefined();
    expect(image.group).toBe(2);
    expect(image.forSale).toBe(false);
    expect(image.saleBlockedBy).toEqual(['no-print-file']);
    expect(image.sizes).toEqual([]);
    expect(image.onMap).toBe(true);

    expect(stats.commons).toMatchObject({ files: 1, joined: 0, keptArchiveRights: 1, ownImage: 0 });
    expect(stats.bySource.saa).toMatchObject({ total: 1, joinedCommons: 0, group: { '1': 0, '2': 1, '3': 0 } });
  });

  it('still takes the year and the place from that file when the archive record has none', async () => {
    const a = archive('010005000406', { title: 'Stadsgezicht', placeHints: [], yearFrom: undefined, yearTo: undefined, dateText: undefined });
    const f = commonsFile(111, '010005000406', { ...notOpen, yearFrom: 1895, yearTo: 1895, dateText: '1895', placeHints: [{ type: 'text', field: 'category', text: 'Dam' }] });
    const { images } = await run({ saa: [a], 'commons-saa': [f] });
    expect(images[0]).toMatchObject({ yearFrom: 1895, yearTo: 1895, onMap: true, group: 2, placement: AT_DAM });
    expect(images[0].printUrl).toBeUndefined();
  });

  it('an archive record without the mark is joined as the plan says and lands in group 3', async () => {
    const a = archive('010005000406', { rightsRaw: 'Stadsarchief Amsterdam', rightsOpen: false, licenseShort: undefined });
    const f = commonsFile(111, '010005000406', notOpen);
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] });
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ rightsRaw: 'CC BY 4.0', rightsOpen: false, licenseShort: 'CC BY 4.0', printUrl: f.printUrl, commonsPageId: 111, group: 3, forSale: false, saleBlockedBy: ['not-open'] });
    expect(stats.commons).toMatchObject({ joined: 1, keptArchiveRights: 0 });
  });
});

describe('Rijksmuseum records that share one picture', () => {
  const shared = { thumbUrl: 'https://iiif.micr.io/YxgNu/full/400,/0/default.jpg', printUrl: 'https://iiif.micr.io/YxgNu/full/max/0/default.jpg' };

  it('two records with one image give one image: the first by number', async () => {
    const later = rijks('200861285', { ...shared, title: 'Tweede blad' });
    const first = rijks('200861284', { ...shared, title: 'Eerste blad met de Dam' });
    const { images, stats } = await run({ rijksmuseum: [later, first] });
    expect(images.map((i) => i.id)).toEqual(['rijksmuseum:200861284']);
    expect(stats.rijksmuseum).toEqual({ read: 2, picturesShared: 1, samePictureDropped: 1, picturesRightsDiffer: 0, withObjectNumber: 0 });
    expect(stats.bySource.rijksmuseum?.total).toBe(1);
  });

  it('compares the numbers as numbers', async () => {
    const { images } = await run({ rijksmuseum: [rijks('10', shared), rijks('9', shared), rijks('100', shared)] });
    expect(images.map((i) => i.sourceId)).toEqual(['9']);
  });

  it('records with their own picture are all kept, in file order', async () => {
    const { images, stats } = await run({ rijksmuseum: [rijks('3'), rijks('1'), rijks('2')] });
    expect(images.map((i) => i.sourceId)).toEqual(['3', '1', '2']);
    expect(stats.rijksmuseum).toEqual({ read: 3, picturesShared: 0, samePictureDropped: 0, picturesRightsDiffer: 0, withObjectNumber: 0 });
  });

  it('stops when the record file changes between its two readings', async () => {
    // The records are read twice (first the numbers per picture, then the records themselves).
    // A file that was replaced in between would lose records without anyone noticing.
    let reading = 0;
    const read = (): ImageRecord[] => (++reading === 1 ? [rijks('1')] : [rijks('1'), rijks('2')]);
    await expect(mergeRecords({ rijksmuseum: read }, context(), () => {})).rejects.toThrow(/rijksmuseum:2.*changed/);
  });

  it('a picture that one of its records calls in copyright is not offered under another record', async () => {
    // Two records, one picture file, and they do not agree on the rights (seen in the real data).
    // The careful record is the one that stays, also when it is not the first by number.
    const inCopyright = { rightsRaw: 'https://rightsstatements.org/vocab/InC/1.0/', rightsOpen: false, licenseShort: 'In copyright' };
    const open = rijks('200911956', shared);
    const closed = rijks('200911957', { ...shared, ...inCopyright });
    for (const list of [[open, closed], [closed, open]]) {
      const { images, stats } = await run({ rijksmuseum: list });
      expect(images.map((i) => i.id)).toEqual(['rijksmuseum:200911957']);
      expect(images[0]).toMatchObject({ rightsOpen: false, licenseShort: 'In copyright', group: 3, forSale: false, saleBlockedBy: ['not-open'] });
      expect(stats.rijksmuseum).toEqual({ read: 2, picturesShared: 1, samePictureDropped: 1, picturesRightsDiffer: 1, withObjectNumber: 0 });
    }
  });

  it('of several records that are not open the first by number stays', async () => {
    const closed = { ...shared, rightsRaw: '', rightsOpen: false };
    const lists = [
      [rijks('8', closed), rijks('5', shared), rijks('7', closed), rijks('6', shared)],
      [rijks('7', closed), rijks('6', shared), rijks('8', closed), rijks('5', shared)],
    ];
    for (const list of lists) {
      const { images, stats } = await run({ rijksmuseum: list });
      expect(images.map((i) => i.sourceId)).toEqual(['7']);
      expect(images[0].group).toBe(3);
      expect(stats.rijksmuseum).toEqual({ read: 4, picturesShared: 1, samePictureDropped: 3, picturesRightsDiffer: 1, withObjectNumber: 0 });
    }
  });

  it('records without a print file are compared by their small picture', async () => {
    const small = { thumbUrl: shared.thumbUrl, printUrl: undefined };
    const { images, stats } = await run({ rijksmuseum: [rijks('2', small), rijks('1', small), rijks('3', { thumbUrl: undefined, printUrl: undefined }), rijks('4', { thumbUrl: undefined, printUrl: undefined })] });
    expect(images.map((i) => i.sourceId)).toEqual(['1', '3', '4']); // without any picture address nothing is compared
    expect(stats.rijksmuseum).toMatchObject({ picturesShared: 1, samePictureDropped: 1 });
  });

  it('records that agree on the rights are not counted as differing', async () => {
    const closed = { ...shared, rightsRaw: '', rightsOpen: false };
    const { images, stats } = await run({ rijksmuseum: [rijks('2', closed), rijks('1', closed), rijks('3'), rijks('4')] });
    expect(images.map((i) => i.sourceId)).toEqual(['1', '3', '4']);
    expect(stats.rijksmuseum.picturesRightsDiffer).toBe(0);
  });

  it('the rule is for the Rijksmuseum only', async () => {
    const one = record('commons-other', '1', { printUrl: shared.printUrl });
    const two = record('commons-other', '2', { printUrl: shared.printUrl });
    const { images } = await run({ 'commons-other': [one, two] });
    expect(images).toHaveLength(2);
  });
});

describe('what every image gets', () => {
  it('is on the map only with a place and a year', () => {
    const ctx = context();
    expect(finishImage(rijks('1'), ctx).image.onMap).toBe(true);
    const undated = finishImage(rijks('2', { yearFrom: undefined, yearTo: undefined }), ctx);
    expect(undated.image.onMap).toBe(false);
    expect(undated.image.placement).toEqual(AT_DAM);
    expect(undated.offMap).toEqual([NO_DATE]);
    const unplaced = finishImage(rijks('3', { title: 'Prinsengracht en Amstel', placeHints: [{ type: 'text', field: 'title', text: 'Prinsengracht en Amstel' }] }), ctx);
    expect(unplaced.image.onMap).toBe(false);
    expect(unplaced.image.placement).toBeUndefined();
    expect('placement' in unplaced.image).toBe(false);
    expect(unplaced.offMap).toEqual([NOT_PLACED]);
    expect(unplaced.why).toBe('several places');
    const neither = finishImage(rijks('4', { title: 'Portret', placeHints: [], yearFrom: undefined, yearTo: undefined }), ctx);
    expect(neither.offMap).toEqual([NOT_PLACED, NO_DATE]);
  });

  it('one year alone is a date', () => {
    expect(finishImage(rijks('1', { yearFrom: undefined, yearTo: 1890 }), context()).image.onMap).toBe(true);
  });

  it('a photo or postcard with a year before 1400 is undated: the year is a typing error (decision D11)', () => {
    // The sources apply this rule themselves where they read dates. This is the last gate, for a
    // source that does not, and for the join, which puts the years of a file on the kind of a record.
    const ctx = context();
    for (const kind of ['photo', 'postcard'] as const) {
      const typo = finishImage(rijks('1', { kind, yearFrom: 1069, yearTo: 1069, dateText: '1069' }), ctx);
      expect(typo.image.onMap).toBe(false);
      expect(typo.offMap).toEqual([NO_DATE]);
      expect('yearFrom' in typo.image).toBe(false);
      expect('yearTo' in typo.image).toBe(false);
      expect(typo.image.dateText).toBe('1069'); // the source's wording stays
      expect(typo.image.placement).toEqual(AT_DAM);
    }
    const oneEnd = finishImage(rijks('2', { kind: 'photo', yearFrom: 1190, yearTo: 1900 }), ctx);
    expect(oneEnd.offMap).toEqual([NO_DATE]);
    // A print can be that old, and a photo of an old painting is dated by the painting.
    const print = finishImage(rijks('3', { kind: 'print', yearFrom: 1350, yearTo: 1350 }), ctx);
    expect(print.image).toMatchObject({ onMap: true, yearFrom: 1350, yearTo: 1350 });
    const oldPhoto = finishImage(rijks('4', { kind: 'photo', yearFrom: 1650, yearTo: 1650 }), ctx);
    expect(oldPhoto.image).toMatchObject({ onMap: true, yearFrom: 1650, yearTo: 1650 });
  });

  it('the rule also holds for years that an archive photo takes from its Commons file', async () => {
    const a = archive('010005000406', { yearFrom: undefined, yearTo: undefined, dateText: undefined });
    const f = commonsFile(111, '010005000406', { kind: 'print', yearFrom: 1385, yearTo: 1410, dateText: 'voor 1410' });
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] });
    expect(images[0].kind).toBe('photo');
    expect(images[0].onMap).toBe(false);
    expect(images[0].yearFrom).toBeUndefined();
    expect(images[0].dateText).toBe('voor 1410');
    expect(stats.all).toMatchObject({ withYear: 0, onMap: 0 });
    expect(stats.all.offMapBy).toEqual({ [NO_DATE]: 1 });
  });

  it('a record that is not a picture is never on the map (decision D14)', async () => {
    const box = record('adamnet-am', '100847', { kind: 'other', title: 'Theepot van de Dam', yearFrom: 2000, yearTo: 2011, credit: 'Amsterdam Museum' });
    const { images, stats } = await run({ 'adamnet-am': [box] });
    expect(images).toHaveLength(1); // it stays in the file, with its place, but off the map
    expect(images[0].onMap).toBe(false);
    expect(images[0].placement).toEqual(AT_DAM);
    expect(images[0].group).toBe(3);
    expect(stats.all).toMatchObject({ total: 1, withPlace: 1, withYear: 1, onMap: 0, offMap: 1 });
    expect(stats.all.offMapReasons).toEqual({ [NOT_A_PICTURE]: 1 });
    expect(stats.bySource['adamnet-am']?.byKind.other).toMatchObject({ total: 1, onMap: 0 });
  });

  it('marks the war years and the listed words as sensitive, and that blocks the sale', () => {
    const ctx = context();
    const war = finishImage(rijks('1', { yearFrom: 1938, yearTo: 1941 }), ctx).image;
    expect(war).toMatchObject({ sensitive: true, forSale: false, saleBlockedBy: ['sensitive'], group: 1, onMap: true });
    const word = finishImage(rijks('2', { title: 'Razzia op de Dam' }), ctx).image;
    expect(word.sensitive).toBe(true);
    expect(finishImage(rijks('3'), ctx).image.sensitive).toBe(false);
  });

  it('gives the sizes that are sharp enough and the frame button of the kind', () => {
    const ctx = context();
    const drawing = finishImage(rijks('1', { kind: 'drawing', width: 1772, height: 2362 }), ctx).image;
    expect(drawing.sizes).toEqual(['20x30', '30x40']);
    expect(drawing.frameKind).toBe('drawing');
    const small = finishImage(rijks('2', { width: 800, height: 600 }), ctx).image;
    expect(small).toMatchObject({ sizes: [], forSale: false, saleBlockedBy: ['not-sharp'], frameKind: 'print' });
    const unknownSize = finishImage(rijks('3', { width: undefined, height: undefined }), ctx).image;
    expect(unknownSize.sizes).toEqual([]);
  });

  it('a photo from 1946 on is for sale only from the hand-checked list', () => {
    const photo = rijks('7', { kind: 'photo', yearFrom: 1960, yearTo: 1960 });
    expect(finishImage(photo, context()).image).toMatchObject({ forSale: false, saleBlockedBy: ['after-1945-unchecked'] });
    expect(finishImage(photo, context({ handChecked: new Set(['rijksmuseum:7']) })).image).toMatchObject({ forSale: true, saleBlockedBy: [] });
  });

  it('puts each source in its rights group', async () => {
    const { images } = await run({
      saa: [archive('1'), archive('2', { rightsRaw: 'Stadsarchief Amsterdam', rightsOpen: false, licenseShort: undefined })],
      'adamnet-nha': [record('adamnet-nha', 'n1', { title: 'Dam', yearFrom: 1950, yearTo: 1950 })],
      rijksmuseum: [rijks('5'), rijks('6', { rightsRaw: 'https://rightsstatements.org/vocab/InC/1.0/', rightsOpen: false, licenseShort: 'In copyright' })],
    });
    expect(images.map((i) => [i.id, i.group, i.forSale])).toEqual([
      ['saa:1', 2, false],
      ['saa:2', 3, false],
      ['adamnet-nha:n1', 3, false],
      ['rijksmuseum:5', 1, true],
      ['rijksmuseum:6', 3, false],
    ]);
  });

  it('does not change the record it was given', () => {
    const r = rijks('1');
    const before = structuredClone(r);
    finishImage(r, context());
    expect(r).toEqual(before);
  });

  it('names the record when the placement step fails on it', async () => {
    const place = (): never => {
      throw new Error('broken lookup');
    };
    await expect(run({ rijksmuseum: [rijks('1')] }, context({ place }))).rejects.toThrow(/rijksmuseum:1.*broken lookup/);
  });
});

describe('stats', () => {
  const title = (text: string) => ({ title: text, placeHints: [{ type: 'text' as const, field: 'title' as const, text }] });

  async function sample(): Promise<{ images: PlacedImage[]; stats: MergeStats }> {
    return run({
      saa: [archive('H', { ...title('Keizersgracht 100'), yearFrom: 1942, yearTo: 1942 })],
      'adamnet-am': [record('adamnet-am', 'G', { kind: 'other', ...title('Theepot van de Dam'), yearFrom: 2000, yearTo: 2000 })],
      rijksmuseum: [
        rijks('A'),
        rijks('B', { kind: 'drawing', ...title('Keizersgracht'), yearFrom: 1900, yearTo: 1900, width: 1772, height: 2362 }),
        rijks('C', { ...title('Het IJ voor Amsterdam'), yearFrom: 1700, yearTo: 1700 }),
        rijks('D', { ...title('Prinsengracht en Amstel'), yearFrom: 1800, yearTo: 1800 }),
        rijks('E', { yearFrom: undefined, yearTo: undefined }),
        rijks('F', { ...title('Portret'), yearFrom: undefined, yearTo: undefined }),
      ],
    });
  }

  it('counts place, year, map, precision with areas, method, groups, sale and sizes over everything', async () => {
    const { stats } = await sample();
    expect(stats.read).toEqual({ saa: 1, 'adamnet-am': 1, rijksmuseum: 6 });
    const all = stats.all;
    expect(all.total).toBe(8);
    expect(all.withPlace).toBe(6);
    expect(all.withYear).toBe(6);
    expect(all.onMap).toBe(4);
    expect(all.precision).toEqual({ address: 3, street: 2, area: 1 });
    expect(all.method).toEqual({ building: 3, street: 2, area: 1 });
    expect(all.placedBy).toEqual({ 'text: title': 3, 'linked street': 2, 'wikidata area': 1 });
    expect(all.onMapPrecision).toEqual({ address: 1, street: 2, area: 1 });
    expect(all.onMapMethod).toEqual({ building: 1, street: 2, area: 1 });
    expect(all.group).toEqual({ '1': 6, '2': 1, '3': 1 });
    expect(all.onMapGroup).toEqual({ '1': 3, '2': 1, '3': 0 });
    expect(all.forSale).toBe(6);
    expect(all.forSaleOnMap).toBe(3);
    expect(all.forSaleOnMapPrecision).toEqual({ address: 1, street: 1, area: 1 });
    expect(all.sizes).toEqual({ '20x30': 6, '30x40': 6, '50x70': 5, '70x100': 0 });
    expect(all.sizesForSaleOnMap).toEqual({ '20x30': 3, '30x40': 3, '50x70': 2, '70x100': 0 });
    expect(all.saleBlocks).toEqual({ 'not-open': 1, 'no-print-file': 1, 'not-sharp': 0, sensitive: 0, 'after-1945-unchecked': 0, 'maker-rights': 0, 'archive-names-holder': 0, 'setting-off': 0 });
    expect(all.sensitive).toBe(1);
    expect(all.withPicture).toBe(6);
    expect(all.onMapWithPicture).toBe(3);
    expect(all.withArchiveMark).toBe(1);
    expect(all.onMapWithArchiveMark).toBe(1);
  });

  it('counts every reason for being off the map', async () => {
    const { stats } = await sample();
    const all = stats.all;
    expect(all.offMap).toBe(4);
    expect(all.offMapReasons).toEqual({ [NOT_A_PICTURE]: 1, [NOT_PLACED]: 2, [NO_DATE]: 2 });
    // Each image once, under all its reasons together: these add up to the images off the map.
    expect(all.offMapBy).toEqual({ [NOT_A_PICTURE]: 1, [NOT_PLACED]: 1, [NO_DATE]: 1, [`${NOT_PLACED} + ${NO_DATE}`]: 1 });
    expect(Object.values(all.offMapBy).reduce((a, b) => a + b, 0)).toBe(all.total - all.onMap);
    expect(all.unplaced).toEqual({ 'several places': 1, 'no place': 1 });
    expect(Object.values(all.unplaced).reduce((a, b) => a + b, 0)).toBe(all.total - all.withPlace);
  });

  it('counts the same per source and per kind', async () => {
    const { stats } = await sample();
    expect(Object.keys(stats.bySource)).toEqual(['saa', 'adamnet-am', 'rijksmuseum']);
    const rm = stats.bySource.rijksmuseum!;
    expect(rm).toMatchObject({ total: 6, withPlace: 4, withYear: 4, onMap: 3, forSale: 6, forSaleOnMap: 3, offMap: 3 });
    expect(rm.onMapPrecision).toEqual({ address: 1, street: 1, area: 1 });
    expect(Object.keys(rm.byKind).sort()).toEqual(['drawing', 'print']);
    expect(rm.byKind.print).toMatchObject({ total: 5, onMap: 2, forSaleOnMap: 2 });
    expect(rm.byKind.print?.onMapPrecision).toEqual({ address: 1, street: 0, area: 1 });
    expect(rm.byKind.drawing).toMatchObject({ total: 1, onMap: 1 });
    expect(rm.byKind.drawing?.sizesForSaleOnMap).toEqual({ '20x30': 1, '30x40': 1, '50x70': 0, '70x100': 0 });
    const saa = stats.bySource.saa!;
    expect(saa).toMatchObject({ total: 1, onMap: 1, sensitive: 1, forSale: 0, withArchiveMark: 1 });
    expect(saa.group).toEqual({ '1': 0, '2': 1, '3': 0 });
    expect(saa.byKind.photo?.onMapPrecision).toEqual({ address: 0, street: 1, area: 0 });
    // The parts add up to the whole.
    const sum = Object.values(stats.bySource).reduce((n, s) => n + (s?.total ?? 0), 0);
    expect(sum).toBe(stats.all.total);
  });

  it('counts why an open image is not for sale apart from the other groups', async () => {
    const { stats } = await run({
      saa: [archive('1')],
      rijksmuseum: [rijks('1', { yearFrom: 1942, yearTo: 1942, width: 100, height: 100 }), rijks('2', { rightsRaw: '', rightsOpen: false })],
    });
    expect(stats.all.saleBlocks).toEqual({ 'not-open': 1, 'no-print-file': 1, 'not-sharp': 1, sensitive: 1, 'after-1945-unchecked': 0, 'maker-rights': 0, 'archive-names-holder': 0, 'setting-off': 0 });
    expect(stats.all.group1Blocks).toEqual({ 'not-open': 0, 'no-print-file': 0, 'not-sharp': 1, sensitive: 1, 'after-1945-unchecked': 0, 'maker-rights': 0, 'archive-names-holder': 0, 'setting-off': 0 });
  });

  it('counts a small picture only when its address is https', async () => {
    const { stats } = await run({
      'adamnet-am': [
        record('adamnet-am', '1', { title: 'Dam', yearFrom: 1900, yearTo: 1900, thumbUrl: 'http://example.org/a.jpg' }),
        record('adamnet-am', '2', { title: 'Dam', yearFrom: 1900, yearTo: 1900, thumbUrl: 'https://example.org/b.jpg' }),
        record('adamnet-am', '3', { title: 'Dam', thumbUrl: 'https://example.org/c.jpg' }),
        record('adamnet-am', '4', { title: 'Dam', yearFrom: 1900, yearTo: 1900 }),
      ],
    });
    expect(stats.all).toMatchObject({ total: 4, onMap: 3, withPicture: 2, onMapWithPicture: 1 });
  });

  it('counts the open images whose pixel size is not known: they are "not sharp" only until it is', async () => {
    const { stats } = await run({
      saa: [archive('1')], // group 2: not counted, it has no print file at all
      rijksmuseum: [
        rijks('1', { width: undefined, height: undefined }),
        rijks('2', { width: undefined, height: undefined, yearFrom: undefined, yearTo: undefined }),
        rijks('3', { width: 100, height: 100 }),
        rijks('4'),
        rijks('5', { width: undefined, height: undefined, rightsRaw: '', rightsOpen: false }), // group 3
      ],
    });
    expect(stats.all.group1Blocks['not-sharp']).toBe(3);
    expect(stats.all.group1NoPixelSize).toBe(2);
    expect(stats.all.onMapGroup1NoPixelSize).toBe(1);
    expect(stats.bySource.rijksmuseum?.byKind.print?.group1NoPixelSize).toBe(2);
    expect(stats.bySource.saa?.group1NoPixelSize).toBe(0);
  });

  it('counts the Commons archive files by what the stage did with them', async () => {
    const closed = { rightsRaw: 'CC BY 4.0', rightsOpen: false, licenseShort: 'CC BY 4.0' };
    const { images, stats } = await run({
      saa: [archive('N1'), archive('N2'), archive('N3')],
      'commons-saa': [
        commonsFile(1, 'N1'),
        commonsFile(2, 'N1', { width: 10, height: 10 }),
        commonsFile(3, 'N2', closed),
        commonsFile(4, 'N9'),
        commonsFile(5, undefined, { width: undefined, height: undefined, licenseShort: undefined, rightsRaw: '', rightsOpen: false }),
        commonsFile(6, 'KOG-AA-2-02-042A'),
      ],
    });
    expect(images.map((i) => i.id)).toEqual(['saa:N1', 'saa:N2', 'saa:N3', 'commons-saa:4', 'commons-saa:5', 'commons-saa:6']);
    expect(stats.commons).toEqual({
      files: 6,
      withLicence: 5,
      open: 4,
      withPixelSize: 5,
      withImageNumber: 5,
      sameNumberDropped: 1,
      joined: 1,
      joinedTo: { saa: 1 },
      keptArchiveRights: 1,
      sameAsRijksmuseum: 0,
      ownImage: 3,
      ownImageNoNumber: 1,
      ownImageNoArchiveRecord: 2,
      ownImageNotJoined: 0,
      yearsFromCommons: 0,
      placeFromCommons: 0,
    });
    // Every file is accounted for once.
    const c = stats.commons;
    expect(c.joined + c.keptArchiveRights + c.sameNumberDropped + c.ownImage).toBe(c.files);
    expect(stats.bySource['commons-saa']?.total).toBe(3);
  });

  it('keeps the setting and the size of the hand-checked list with the numbers', async () => {
    const { stats } = await run({}, context({ handChecked: new Set(['a', 'b']) }));
    expect(stats.settings).toEqual({ archivePhotosForSale: true });
    expect(stats.handChecked).toBe(2);
    expect(stats.all.total).toBe(0);
  });
});

describe('order and memory', () => {
  it('writes the sources in a fixed order, whatever order they are given in', async () => {
    const { images } = await run({
      'commons-other': [record('commons-other', '1')],
      rijksmuseum: [rijks('1')],
      'adamnet-iisg': [record('adamnet-iisg', '1')],
      'saa-monuments': [record('saa-monuments', '1')],
      'commons-saa': [commonsFile(1, undefined)],
      saa: [archive('1')],
    });
    expect(images.map((i) => i.source)).toEqual(['saa', 'saa-monuments', 'adamnet-iisg', 'rijksmuseum', 'commons-saa', 'commons-other']);
    expect(SOURCE_ORDER).toHaveLength(10);
    expect(new Set(SOURCE_ORDER).size).toBe(10);
  });

  it('archive records stream through: each is written before the next is read', async () => {
    let written = 0;
    const writtenAtRead: number[] = [];
    function* archiveRecords(): Generator<ImageRecord> {
      for (let i = 0; i < 5; i++) {
        writtenAtRead.push(written);
        yield archive(`N${i}`);
      }
    }
    await mergeRecords({ saa: archiveRecords }, context(), () => {
      written++;
    });
    expect(writtenAtRead).toEqual([0, 1, 2, 3, 4]);
  });

  it('waits for a slow writer', async () => {
    const order: string[] = [];
    await mergeRecords({ rijksmuseum: () => [rijks('1'), rijks('2')] }, context(), async (image) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(image.sourceId);
    });
    expect(order).toEqual(['1', '2']);
  });
});

describe('the real placement step', () => {
  /** Lookups that know one street and nothing else. */
  function smallLookups(): PlaceContext {
    return {
      streets: makeStreetIndex([{ uri: KEIZERSGRACHT, name: 'Keizersgracht', altNames: [], lines: [[[4.8858, 52.3797], [4.8846, 52.37], [4.887, 52.366]]] }]),
      geocoder: { hisgisPoint: () => undefined, byStreetNumber: () => undefined },
      buildings: { yearAt: () => undefined, adamlinkBuilding: () => undefined, byName: () => [] },
      wikidataCoords: new Map(),
    };
  }

  it('gets every lookup of a real run from the loader of the placement step, as that loader gives them', async () => {
    // The loader also gives lookups that only some rules need (the years of former street names,
    // the address tables). A merge that picks its own lookups would place without those rules.
    const lookups: PlaceContext = { ...smallLookups(), nameUntil: () => 1900 };
    vi.mocked(loadPlaceContext).mockClear();
    vi.mocked(loadPlaceContext).mockResolvedValueOnce(lookups);
    const ctx = await loadMergeContext();
    expect(loadPlaceContext).toHaveBeenCalledTimes(1);
    const r = archive('1', { title: 'Gezicht op een gracht', placeHints: [{ type: 'adamlink-street', uri: KEIZERSGRACHT }] });
    expect(ctx.place(r).placement).toMatchObject({ precision: 'street', streetUris: [KEIZERSGRACHT] });
    const asked = vi.mocked(placeRecord).mock.lastCall;
    expect(asked?.[0]).toBe(r);
    expect(asked?.[1]).toBe(lookups);
    // The report on the hand corrections is the placement step's own, over the same lookups.
    const withList: PlaceContext = {
      ...smallLookups(),
      overrides: {
        byId: new Map([
          ['saa:1', { id: 'saa:1', action: 'off', note: 'test' }],
          ['saa:404', { id: 'saa:404', action: 'street', streetUri: 'https://example.org/street/none', note: 'test' }],
        ]),
        seen: new Set<string>(),
      },
    };
    vi.mocked(loadPlaceContext).mockResolvedValueOnce(withList);
    const corrected = await loadMergeContext();
    expect(corrected.place(r)).toEqual({ why: WHY.handCorrection });
    expect(corrected.corrections?.()).toEqual({ unknownIds: ['saa:404'], notCarriedOut: ['saa:404: the street https://example.org/street/none is not in the street list or has no position'] });
    // The rest of the context comes from the files of the repository.
    expect(typeof ctx.settings.archivePhotosForSale).toBe('boolean');
    expect(Array.isArray(ctx.sensitiveWords)).toBe(true);
    expect(ctx.handChecked).toBeInstanceOf(Set);
  });

  it('is asked with the street list, the address lookups and the buildings', () => {
    const place = placeWith(smallLookups());
    const ctx = context({ place });
    const linked = finishImage(archive('1', { title: 'Gezicht op een gracht', placeHints: [{ type: 'adamlink-street', uri: KEIZERSGRACHT }, { type: 'text', field: 'title', text: 'Gezicht op een gracht' }] }), ctx);
    expect(linked.image.placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [KEIZERSGRACHT] });
    expect(linked.image.onMap).toBe(true);
    const nowhere = finishImage(archive('2', { title: 'Portret van een man', placeHints: [{ type: 'text', field: 'title', text: 'Portret van een man' }] }), ctx);
    expect(nowhere.image.placement).toBeUndefined();
    expect(nowhere.offMap).toEqual([NOT_PLACED]);
  });
});

describe('stage merge', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  async function folders(files: Record<string, ImageRecord[]>): Promise<{ recordsDir: string; outPath: string; statsPath: string }> {
    const root = mkdtempSync(join(tmpdir(), 'merge-'));
    made.push(root);
    const recordsDir = join(root, 'records');
    mkdirSync(recordsDir);
    for (const [name, list] of Object.entries(files)) {
      const writer = openJsonlWriter(join(recordsDir, name));
      for (const r of list) await writer.write(r);
      await writer.close();
    }
    return { recordsDir, outPath: join(root, 'placed.jsonl.gz'), statsPath: join(root, 'merge-stats.json') };
  }

  it('offers the stage under the name "merge"', () => {
    expect(Object.keys(stages)).toEqual(['merge']);
    expect(typeof stages.merge).toBe('function');
  });

  it('reads the record files, writes one image per line and the stats next to it', async () => {
    const dirs = await folders({
      'saa.jsonl.gz': [archive('010005000406'), archive('010005000407', { title: 'Portret', placeHints: [] })],
      'commons-saa.jsonl.gz': [commonsFile(111, '010005000406'), commonsFile(112, undefined, { title: 'Keizersgracht', yearFrom: 1900, yearTo: 1900 })],
      'rijksmuseum.jsonl.gz': [rijks('1'), rijks('2', { printUrl: rijks('1').printUrl })],
      'commons-na.jsonl.gz': [],
    });
    const lines: string[] = [];
    const stats = await runMerge({ ...dirs, ctx: context(), log: (line) => lines.push(line) });

    const images: PlacedImage[] = [];
    for await (const image of readJsonl<PlacedImage>(dirs.outPath)) images.push(image);
    expect(images.map((i) => i.id)).toEqual(['saa:010005000406', 'saa:010005000407', 'rijksmuseum:1', 'commons-saa:112']);
    expect(images[0]).toMatchObject({ commonsPageId: 111, onMap: true, group: 1, forSale: true, width: 6000 });
    expect(images[1]).toMatchObject({ onMap: false, group: 2 });
    expect(images[3]).toMatchObject({ onMap: true, placement: ON_KEIZERSGRACHT });

    expect(stats.all.total).toBe(4);
    expect(stats.read).toEqual({ saa: 2, rijksmuseum: 2, 'commons-saa': 2, 'commons-na': 0 });
    expect(JSON.parse(readFileSync(dirs.statsPath, 'utf8'))).toEqual(JSON.parse(JSON.stringify(stats)));
    expect(lines.join('\n')).toMatch(/4 images/);
    expect(existsSync(dirs.outPath + '.tmp')).toBe(false);
  });

  it('asks the placement step what became of the hand corrections, after every record is placed, and reports it', async () => {
    const dirs = await folders({ 'saa.jsonl.gz': [archive('010005000406'), archive('010005000407')] });
    let placedWhenAsked = -1;
    let placedSoFar = 0;
    const ctx = context({
      place: (r) => {
        placedSoFar++;
        return fakePlace(r);
      },
      corrections: () => {
        placedWhenAsked = placedSoFar;
        return { unknownIds: ['saa:000000000001', 'rijksmuseum:42'], notCarriedOut: ['saa:010005000407: the street https://example.org/street/1 is not in the street list or has no position'] };
      },
    });
    const lines: string[] = [];
    const stats = await runMerge({ ...dirs, ctx, log: (line) => lines.push(line) });
    expect(placedWhenAsked).toBe(2); // asked once every record had its place
    expect(stats.handCorrections).toEqual({
      unknownIds: ['saa:000000000001', 'rijksmuseum:42'],
      notCarriedOut: ['saa:010005000407: the street https://example.org/street/1 is not in the street list or has no position'],
    });
    expect(JSON.parse(readFileSync(dirs.statsPath, 'utf8')).handCorrections).toEqual(stats.handCorrections);
    const summary = summaryLines(stats).join('\n');
    expect(summary).toMatch(/Hand corrections: 2 ids of the list found no record in this run \(saa:000000000001, rijksmuseum:42\)/);
    expect(summary).toMatch(/1 correction could not be carried out, so that image is off the map: saa:010005000407: the street https:\/\/example\.org\/street\/1 is not in the street list or has no position/);
    // the run log says it too, so that it is seen without reading the stats file
    expect(lines.join('\n')).toMatch(/hand corrections: 2 ids of the list found no record in this run/);
  });

  it('says so in one line when every hand correction found its record and was carried out', async () => {
    const dirs = await folders({ 'saa.jsonl.gz': [archive('010005000406')] });
    const stats = await runMerge({ ...dirs, ctx: context({ corrections: () => ({ unknownIds: [], notCarriedOut: [] }) }) });
    expect(stats.handCorrections).toEqual({ unknownIds: [], notCarriedOut: [] });
    expect(summaryLines(stats).join('\n')).toMatch(/Hand corrections: every id of the list found its record, and every correction was carried out/);
    // a context without the report (a test, an older caller): empty lists, and no line that claims anything
    const without = await runMerge({ ...dirs, ctx: context() });
    expect(without.handCorrections).toBeUndefined();
    expect(summaryLines(without).join('\n')).not.toMatch(/Hand corrections/);
  });

  it('runs with no record files at all', async () => {
    const dirs = await folders({});
    const stats = await runMerge({ ...dirs, ctx: context() });
    expect(stats.all.total).toBe(0);
    expect(existsSync(dirs.outPath)).toBe(true);
  });

  it('refuses a record file it does not know, and leaves the earlier result in place', async () => {
    const dirs = await folders({ 'saa.jsonl.gz': [archive('1')], 'flickr.jsonl.gz': [archive('2')] });
    writeFileSync(dirs.outPath, 'earlier result');
    await expect(runMerge({ ...dirs, ctx: context() })).rejects.toThrow(/flickr\.jsonl\.gz/);
    expect(readFileSync(dirs.outPath, 'utf8')).toBe('earlier result');
  });

  it('ignores files in the folder that are not record files', async () => {
    const dirs = await folders({ 'saa.jsonl.gz': [archive('1')] });
    writeFileSync(join(dirs.recordsDir, 'saa.jsonl.gz.tmp'), 'half written');
    writeFileSync(join(dirs.recordsDir, 'notes.txt'), 'x');
    const stats = await runMerge({ ...dirs, ctx: context() });
    expect(stats.all.total).toBe(1);
  });

  it('a record filed under the wrong source stops the run', async () => {
    const dirs = await folders({ 'saa.jsonl.gz': [rijks('1')] });
    await expect(runMerge({ ...dirs, ctx: context() })).rejects.toThrow(/saa.*rijksmuseum:1/);
  });
});

describe('the join after the audit of the real output', () => {
  it('does not join a number of the do-not-join list: the archive record stays as it is, the file is an image of its own', async () => {
    const a = archive('010097005456', { title: 'Vlootrevue bij Pampus', kind: 'print' });
    const f = commonsFile(17230255, '010097005456', { title: 'Cellebroedersklooster Amsterdam 002', kind: 'drawing', yearFrom: 1760, yearTo: 1760 });
    const { images, stats } = await run({ saa: [a], 'commons-saa': [f] }, context({ doNotJoin: new Set(['010097005456']) }));
    expect(images.map((image) => image.id).sort()).toEqual(['commons-saa:17230255', 'saa:010097005456']);
    const kept = images.find((image) => image.id === 'saa:010097005456')!;
    expect(kept.printUrl).toBeUndefined();
    expect(kept.commonsPageId).toBeUndefined();
    expect(kept).toMatchObject({ group: 2, forSale: false, saleBlockedBy: ['no-print-file'], credit: 'Stadsarchief Amsterdam, Collectie Jacob Olie' });
    expect(stats.commons).toMatchObject({ files: 1, joined: 0, ownImage: 1, ownImageNoNumber: 0, ownImageNoArchiveRecord: 0, ownImageNotJoined: 1 });
    const c = stats.commons;
    expect(c.joined + c.keptArchiveRights + c.sameNumberDropped + c.ownImage).toBe(c.files);
    expect(c.ownImageNoNumber + c.ownImageNoArchiveRecord + c.ownImageNotJoined).toBe(c.ownImage);
  });

  it('joins every other number as before, with or without a list', async () => {
    const pair = { saa: [archive('010005000406')], 'commons-saa': [commonsFile(111, '010005000406')] };
    expect((await run(pair, context({ doNotJoin: new Set(['010097005456']) }))).stats.commons).toMatchObject({ joined: 1, ownImage: 0, ownImageNotJoined: 0 });
    expect((await run(pair)).stats.commons).toMatchObject({ joined: 1, ownImage: 0, ownImageNotJoined: 0 });
  });

  it('holds the three numbers the audit found in the list of the repository', () => {
    const list = loadDoNotJoin();
    for (const number of ['010097005456', '010012001011', 'ANWI00771000001']) expect(list.has(number), number).toBe(true);
  });

  it('keeps the later death year of the maker when the picture of the file is used', () => {
    const file = (deathYear?: number) => commonsFile(111, '010005000406', deathYear === undefined ? {} : { makerDeathYear: deathYear });
    expect(joinCommons(archive('010005000406'), file(1958)).record.makerDeathYear).toBe(1958);
    expect(joinCommons(archive('010005000406', { makerDeathYear: 1936 }), file(1958)).record.makerDeathYear).toBe(1958);
    expect(joinCommons(archive('010005000406', { makerDeathYear: 1958 }), file(1936)).record.makerDeathYear).toBe(1958);
    expect(joinCommons(archive('010005000406', { makerDeathYear: 1905 }), file()).record.makerDeathYear).toBe(1905);
    expect('makerDeathYear' in joinCommons(archive('010005000406'), file()).record).toBe(false);
    // The archive's own picture and rights: the page at Commons adds nothing.
    const notOpen = commonsFile(111, '010005000406', { rightsOpen: false, rightsRaw: 'CC BY-SA 4.0', makerDeathYear: 1990 });
    expect('makerDeathYear' in joinCommons(archive('010005000406'), notOpen).record).toBe(false);
  });

  it('holds a joined image back from sale when the page at Commons gives a maker who died less than 70 years ago', async () => {
    const a = archive('010094000211', { kind: 'drawing', makers: ['H.M.J. Misset'] });
    const f = commonsFile(222, '010094000211', { makerDeathYear: new Date().getFullYear() - 20 });
    const { images } = await run({ saa: [a], 'commons-saa': [f] });
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ id: 'saa:010094000211', group: 1, forSale: false, saleBlockedBy: ['maker-rights'] });
  });
});


describe('the rights text of the archive record, kept through the join', () => {
  const holderRecord = (over: Partial<ImageRecord> = {}) =>
    archive('010009000123', { kind: 'photo', makers: [], rightsRaw: 'A.B. Voorbeeld-Jansen', rightsOpen: false, licenseShort: undefined, yearFrom: 1925, yearTo: 1925, ...over });

  it('the join hands on what the archive record said about the rights, next to the rights of the file', () => {
    const marked = joinCommons(archive('010005000406'), commonsFile(111, '010005000406'));
    expect(marked.archiveRights).toEqual({ text: 'Auteursrechtvrij', isMark: true });
    expect(marked.record.rightsRaw).toBe('Public domain');
    const named = joinCommons(holderRecord(), commonsFile(112, '010009000123'));
    expect(named.archiveRights).toEqual({ text: 'A.B. Voorbeeld-Jansen', isMark: false });
    const silent = joinCommons(holderRecord({ rightsRaw: '' }), commonsFile(112, '010009000123'));
    expect(silent.archiveRights).toEqual({ text: '', isMark: false });
  });

  it('hands on nothing when the archive record kept its own rights: they are still on the record', () => {
    const notOpen = commonsFile(111, '010005000406', { rightsRaw: 'CC BY 4.0', rightsOpen: false, licenseShort: 'CC BY 4.0' });
    const kept = joinCommons(archive('010005000406'), notOpen);
    expect(kept.usesFile).toBe(false);
    expect(kept.archiveRights).toBeUndefined();
    expect(kept.record.rightsRaw).toBe('Auteursrechtvrij');
  });

  it('writes the text on the joined image, and on no other image', async () => {
    const { images } = await run({
      saa: [archive('010005000406'), holderRecord(), archive('010005000999'), holderRecord({ sourceId: '010009000124', id: 'saa:010009000124', rightsRaw: '' })],
      rijksmuseum: [rijks('1')],
      'commons-saa': [commonsFile(111, '010005000406'), commonsFile(112, '010009000123'), commonsFile(113, undefined), commonsFile(114, '010009000124')],
    });
    const byId = new Map(images.map((image) => [image.id, image]));
    expect(byId.get('saa:010005000406')).toMatchObject({ commonsPageId: 111, rightsRaw: 'Public domain', archiveRightsRaw: 'Auteursrechtvrij' });
    expect(byId.get('saa:010009000123')).toMatchObject({ commonsPageId: 112, rightsRaw: 'Public domain', archiveRightsRaw: 'A.B. Voorbeeld-Jansen' });
    expect(byId.get('saa:010009000124')).toMatchObject({ commonsPageId: 114, archiveRightsRaw: '' });
    for (const id of ['saa:010005000999', 'rijksmuseum:1', 'commons-saa:113']) expect('archiveRightsRaw' in byId.get(id)!, id).toBe(false);
  });

  it('does not write it when the archive record kept its own rights', async () => {
    const notOpen = commonsFile(111, '010005000406', { rightsRaw: 'CC BY 4.0', rightsOpen: false, licenseShort: 'CC BY 4.0' });
    const { images } = await run({ saa: [archive('010005000406')], 'commons-saa': [notOpen] });
    expect(images[0].rightsRaw).toBe('Auteursrechtvrij');
    expect('archiveRightsRaw' in images[0]).toBe(false);
  });

  it('a joined image whose archive record names a holder is not for sale without a death year of the maker', async () => {
    const { images, stats } = await run({ saa: [holderRecord()], 'commons-saa': [commonsFile(112, '010009000123')] });
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ id: 'saa:010009000123', group: 1, forSale: false, saleBlockedBy: ['archive-names-holder'], archiveRightsRaw: 'A.B. Voorbeeld-Jansen' });
    expect(stats.all.saleBlocks['archive-names-holder']).toBe(1);
    expect(stats.all.group1Blocks['archive-names-holder']).toBe(1);
  });

  it('it is for sale when the archive record or the page at Commons gives a maker who died long enough ago', async () => {
    const fromFile = await run({ saa: [holderRecord({ rightsRaw: 'Erven P. Voorbeeld' })], 'commons-saa': [commonsFile(112, '010009000123', { makerDeathYear: 1947 })] });
    expect(fromFile.images[0]).toMatchObject({ forSale: true, saleBlockedBy: [], makerDeathYear: 1947, archiveRightsRaw: 'Erven P. Voorbeeld' });
    const fromArchive = await run({ saa: [holderRecord({ rightsRaw: 'Stadsarchief Amsterdam', makerDeathYear: 1820 })], 'commons-saa': [commonsFile(112, '010009000123')] });
    expect(fromArchive.images[0]).toMatchObject({ forSale: true, saleBlockedBy: [] });
  });

  it('an archive record with the mark is for sale as before', async () => {
    const { images, stats } = await run({ saa: [archive('010005000406')], 'commons-saa': [commonsFile(111, '010005000406')] });
    expect(images[0]).toMatchObject({ forSale: true, saleBlockedBy: [] });
    expect(stats.all.saleBlocks['archive-names-holder']).toBe(0);
  });
});

describe('one picture from two sources: a Commons file with the object number of a Rijksmuseum record', () => {
  /** A Rijksmuseum record the way the source writes it since this rule: with the museum's object number. */
  const atlasDrawing = (sourceId: string, objectNumber: string | undefined, over: Partial<ImageRecord> = {}): ImageRecord =>
    ({ ...rijks(sourceId, { kind: 'drawing', title: 'Gezicht op het Smallepad', yearFrom: 1816, yearTo: 1816, ...over }), ...(objectNumber === undefined ? {} : { objectNumber }) }) as ImageRecord;
  const copy = (pageId: number, number: string | undefined, over: Partial<ImageRecord> = {}): ImageRecord =>
    commonsFile(pageId, number, { kind: 'drawing', title: `Gerrit Lamberts (1776-1850), Afb ${number}`, yearFrom: 1816, yearTo: 1816, ...over });

  it('drops the Commons file and keeps the Rijksmuseum record', async () => {
    const { images, stats } = await run({ rijksmuseum: [atlasDrawing('200100930', 'KOG-AA-2-24-424')], 'commons-saa': [copy(66770300, 'KOG-AA-2-24-424')] });
    expect(images.map((image) => image.id)).toEqual(['rijksmuseum:200100930']);
    expect(images[0]).toMatchObject({ title: 'Gezicht op het Smallepad', source: 'rijksmuseum', printUrl: 'https://iiif.micr.io/img200100930/full/max/0/default.jpg' });
    expect(stats.commons).toMatchObject({ files: 1, joined: 0, ownImage: 0, sameAsRijksmuseum: 1 });
    expect(stats.rijksmuseum.withObjectNumber).toBe(1);
    expect(stats.bySource['commons-saa']?.total).toBe(0);
    expect(stats.all.total).toBe(1);
  });

  it('gives the same result whatever order the sources are handed over in', async () => {
    const { images } = await run({ 'commons-saa': [copy(66770300, 'KOG-AA-2-24-424')], rijksmuseum: [atlasDrawing('200100930', 'KOG-AA-2-24-424')] });
    expect(images.map((image) => image.id)).toEqual(['rijksmuseum:200100930']);
  });

  it('wants exactly the same number: another number, other capitals or a part of it do not count', async () => {
    const files = [copy(1, 'KOG-AA-2-24-425'), copy(2, 'kog-aa-2-24-424'), copy(3, 'KOG-AA-2-24-42'), copy(4, 'KOG-AA-2-24-424-1'), copy(5, 'KOG-AA-2-24-424A')];
    const { images, stats } = await run({ rijksmuseum: [atlasDrawing('200100930', 'KOG-AA-2-24-424')], 'commons-saa': files });
    expect(images.map((image) => image.id)).toEqual(['rijksmuseum:200100930', 'commons-saa:1', 'commons-saa:2', 'commons-saa:3', 'commons-saa:4', 'commons-saa:5']);
    expect(stats.commons).toMatchObject({ ownImage: 5, sameAsRijksmuseum: 0 });
  });

  it('leaves files without a number and Rijksmuseum records without an object number alone', async () => {
    const { images, stats } = await run({
      rijksmuseum: [atlasDrawing('1', undefined), atlasDrawing('2', ''), atlasDrawing('3', '  ')],
      'commons-saa': [copy(10, undefined), copy(11, ''), copy(12, 'KOG-AA-2-24-424')],
    });
    expect(images.map((image) => image.id)).toEqual(['rijksmuseum:1', 'rijksmuseum:2', 'rijksmuseum:3', 'commons-saa:10', 'commons-saa:11', 'commons-saa:12']);
    expect(stats.commons.sameAsRijksmuseum).toBe(0);
    expect(stats.rijksmuseum.withObjectNumber).toBe(0);
  });

  it('counts only a Rijksmuseum record that is itself kept', async () => {
    // Two museum records share one picture: only the first by number stays. The object number of
    // the one that goes is no reason to drop a Commons file.
    const shared = { thumbUrl: 'https://iiif.micr.io/YxgNu/full/400,/0/default.jpg', printUrl: 'https://iiif.micr.io/YxgNu/full/max/0/default.jpg' };
    const { images, stats } = await run({
      rijksmuseum: [atlasDrawing('200861284', 'KOG-AA-1-01-001', shared), atlasDrawing('200861285', 'KOG-AA-1-01-002', shared)],
      'commons-saa': [copy(1, 'KOG-AA-1-01-001'), copy(2, 'KOG-AA-1-01-002')],
    });
    expect(images.map((image) => image.id)).toEqual(['rijksmuseum:200861284', 'commons-saa:2']);
    expect(stats.rijksmuseum).toMatchObject({ samePictureDropped: 1, withObjectNumber: 1 });
    expect(stats.commons).toMatchObject({ ownImage: 1, sameAsRijksmuseum: 1 });
  });

  it('does not touch a file that was joined to an archive record', async () => {
    const a = archive('KOG-AA-2-24-424', { kind: 'drawing', title: 'Smallepad' });
    const { images, stats } = await run({ saa: [a], rijksmuseum: [atlasDrawing('200100930', 'KOG-AA-2-24-424')], 'commons-saa': [copy(66770300, 'KOG-AA-2-24-424')] });
    expect(images.map((image) => [image.id, image.commonsPageId])).toEqual([
      ['saa:KOG-AA-2-24-424', 66770300],
      ['rijksmuseum:200100930', undefined],
    ]);
    expect(stats.commons).toMatchObject({ joined: 1, ownImage: 0, sameAsRijksmuseum: 0 });
  });

  it('of several files with the number none is left', async () => {
    const { images, stats } = await run({
      rijksmuseum: [atlasDrawing('200100930', 'KOG-AA-2-24-424')],
      'commons-saa': [copy(1, 'KOG-AA-2-24-424', { width: 100, height: 100 }), copy(2, 'KOG-AA-2-24-424')],
    });
    expect(images.map((image) => image.id)).toEqual(['rijksmuseum:200100930']);
    expect(stats.commons).toMatchObject({ files: 2, sameNumberDropped: 1, sameAsRijksmuseum: 1, ownImage: 0 });
    const c = stats.commons;
    expect(c.joined + c.keptArchiveRights + c.sameNumberDropped + c.sameAsRijksmuseum + c.ownImage).toBe(c.files);
  });

  it('is a rule for the files that name the archive: only those carry such a number', async () => {
    const other = record('commons-other', '41', { title: 'Dam', archiveImageNumber: 'KOG-AA-2-24-424', yearFrom: 1890, yearTo: 1890 });
    const { images } = await run({ rijksmuseum: [atlasDrawing('200100930', 'KOG-AA-2-24-424')], 'commons-other': [other] });
    expect(images.map((image) => image.id)).toEqual(['rijksmuseum:200100930', 'commons-other:41']);
  });

  it('drops nothing when the Rijksmuseum records are not read in the same run', async () => {
    const { images, stats } = await run({ 'commons-saa': [copy(66770300, 'KOG-AA-2-24-424')] });
    expect(images.map((image) => image.id)).toEqual(['commons-saa:66770300']);
    expect(stats.commons.sameAsRijksmuseum).toBe(0);
  });

  it('says in the summary how many files went, and how many museum records carry a number', async () => {
    const { stats } = await run({ rijksmuseum: [atlasDrawing('200100930', 'KOG-AA-2-24-424'), atlasDrawing('5', undefined)], 'commons-saa': [copy(66770300, 'KOG-AA-2-24-424')] });
    const text = summaryLines(stats).join('\n');
    expect(text).toMatch(/1 left out because a Rijksmuseum record that is kept has the same object number/);
    expect(text).toMatch(/1 of the 2 kept records carry an object number/);
  });
});
