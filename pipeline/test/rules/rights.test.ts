import { describe, expect, it } from 'vitest';
import type { ImageRecord, Kind, SaleBlock, Settings, SizeCode, SourceId } from '../../src/schema.ts';
import { classify, lastFreeDeathYear, loadHandChecked, parseIdList } from '../../src/rules/rights.ts';
import { passingSizes } from '../../src/rules/sharpness.ts';

const PUBLIC_DOMAIN_MARK = 'https://creativecommons.org/publicdomain/mark/1.0/';

const SETTINGS_ON: Settings = { name: 'Working title', archivePhotosForSale: true, archivePictures: false, contactEmail: '' };
const SETTINGS_OFF: Settings = { ...SETTINGS_ON, archivePhotosForSale: false };

function record(over: Partial<ImageRecord> = {}): ImageRecord {
  const source: SourceId = over.source ?? 'rijksmuseum';
  const sourceId = over.sourceId ?? '200100872';
  return {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    kind: 'print',
    title: 'Gezicht op de Dam',
    makers: [],
    yearFrom: 1890,
    yearTo: 1890,
    rightsRaw: PUBLIC_DOMAIN_MARK,
    rightsOpen: true,
    licenseShort: 'Public domain',
    credit: 'Rijksmuseum',
    printUrl: 'https://iiif.micr.io/abcde/full/max/0/default.jpg',
    width: 5000,
    height: 4000,
    placeHints: [],
    ...over,
  };
}

interface Ctx {
  settings: Settings;
  sensitive: boolean;
  sizes: SizeCode[];
  handChecked: Set<string>;
  joinedCommons: boolean;
  buildYear?: number;
  archiveRights?: { text: string; isMark: boolean };
}

function ctx(r: ImageRecord, over: Partial<Ctx> = {}): Ctx {
  return {
    settings: SETTINGS_ON,
    sensitive: false,
    sizes: passingSizes(r.width, r.height),
    handChecked: new Set<string>(),
    joinedCommons: false,
    ...over,
  };
}

/** An archive record after the join: place and date of the archive, picture and rights of the Commons file. */
function joinedArchive(over: Partial<ImageRecord> = {}): ImageRecord {
  return record({
    source: 'saa',
    sourceId: '010005000406',
    kind: 'photo',
    rightsRaw: 'Public domain',
    credit: 'Stadsarchief Amsterdam, via Wikimedia Commons',
    printUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/17/Example.jpg',
    width: 2052,
    height: 1338,
    ...over,
  });
}

/** An archive record on its own: no print file and no pixel size. */
function archiveOnly(over: Partial<ImageRecord> = {}): ImageRecord {
  return record({
    source: 'saa',
    sourceId: '010005000555',
    kind: 'photo',
    rightsRaw: 'Auteursrechtvrij',
    rightsOpen: true,
    licenseShort: 'CC0',
    credit: 'Stadsarchief Amsterdam',
    printUrl: undefined,
    width: undefined,
    height: undefined,
    ...over,
  });
}

describe('classify: the values of the plan', () => {
  it('puts a public-domain Rijksmuseum image of 5000 x 4000 from 1890 in group 1, for sale', () => {
    const r = record();
    expect(classify(r, ctx(r))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
  });

  it('puts the same image with an unknown rights value in group 3, not open', () => {
    const r = record({ rightsRaw: 'https://example.org/unknown', rightsOpen: false });
    expect(classify(r, ctx(r))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
  });

  it('puts an archive record with the mark, not joined, in group 2, not for sale', () => {
    const r = archiveOnly();
    const result = classify(r, ctx(r));
    expect(result.group).toBe(2);
    expect(result.forSale).toBe(false);
    expect(result.saleBlockedBy).toEqual(['no-print-file']);
  });

  it('blocks a joined archive photo of 1960 that is not on the hand-checked list', () => {
    const r = joinedArchive({ yearFrom: 1960, yearTo: 1960 });
    expect(classify(r, ctx(r, { joinedCommons: true }))).toEqual({
      group: 1,
      forSale: false,
      saleBlockedBy: ['after-1945-unchecked'],
    });
  });

  it('moves a joined archive image to group 2 when the setting is off', () => {
    const r = joinedArchive({ yearFrom: 1882, yearTo: 1882 });
    expect(classify(r, ctx(r, { joinedCommons: true, settings: SETTINGS_OFF }))).toEqual({
      group: 2,
      forSale: false,
      saleBlockedBy: ['setting-off'],
    });
    // The same holds for the photo of 1960: the setting is the one reason given.
    const later = joinedArchive({ yearFrom: 1960, yearTo: 1960 });
    expect(classify(later, ctx(later, { joinedCommons: true, settings: SETTINGS_OFF }))).toEqual({
      group: 2,
      forSale: false,
      saleBlockedBy: ['setting-off'],
    });
  });
});

describe('classify: a rights value that is not recognised is not open and not for sale', () => {
  const cases: [string, Partial<ImageRecord>][] = [
    ['a new Rijksmuseum rights address', { source: 'rijksmuseum', rightsRaw: 'https://rightsstatements.org/vocab/NKC/1.0/', rightsOpen: false }],
    ['the in-copyright statement', { source: 'rijksmuseum', rightsRaw: 'https://rightsstatements.org/vocab/InC/1.0/', rightsOpen: false }],
    ['a new Commons licence label', { source: 'commons-saa', rightsRaw: 'CC BY-NC 5.0', rightsOpen: false }],
    ['the Commons label "Attribution" without a licence code', { source: 'commons-other', rightsRaw: 'Attribution', rightsOpen: false }],
    ['an empty value', { source: 'commons-na', rightsRaw: '', rightsOpen: false }],
    ['an empty Rijksmuseum value', { source: 'rijksmuseum', rightsRaw: '', rightsOpen: false }],
    ['a share-alike licence', { source: 'commons-rce', rightsRaw: 'CC BY-SA 4.0', rightsOpen: false, licenseShort: 'CC BY-SA 4.0' }],
  ];
  for (const [name, over] of cases) {
    it(name, () => {
      const r = record(over);
      expect(classify(r, ctx(r))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
    });
  }

  it('does not trust "open" on a record that carries no rights value at all', () => {
    const empty = record({ rightsRaw: '', rightsOpen: true });
    expect(classify(empty, ctx(empty))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
    const blank = record({ source: 'commons-na', rightsRaw: '   ', rightsOpen: true });
    expect(classify(blank, ctx(blank))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
    const archive = archiveOnly({ rightsRaw: '' });
    expect(classify(archive, ctx(archive))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
  });

  it('does not take anything but the boolean true for open', () => {
    const r = record({ rightsOpen: 'false' as unknown as boolean });
    expect(classify(r, ctx(r)).group).toBe(3);
    const missing = record({ rightsOpen: undefined as unknown as boolean });
    expect(classify(missing, ctx(missing)).group).toBe(3);
  });
});

describe('classify: groups', () => {
  it('puts open Commons files of every set in group 1', () => {
    for (const source of ['commons-saa', 'commons-na', 'commons-rce', 'commons-other'] as const) {
      const r = record({ source, sourceId: '63290493', rightsRaw: 'CC0', kind: 'print' });
      expect(classify(r, ctx(r)), source).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    }
  });

  it('goes by the open flag the source set, whatever the open value is: CC0 on a Rijksmuseum image', () => {
    const r = record({ rightsRaw: 'https://creativecommons.org/publicdomain/zero/1.0/', licenseShort: 'CC0' });
    expect(classify(r, ctx(r))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
  });

  it('puts an archive record without the mark in group 3', () => {
    const r = archiveOnly({ rightsRaw: 'Stadsarchief Amsterdam', rightsOpen: false, licenseShort: undefined });
    expect(classify(r, ctx(r))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
  });

  it('puts a monuments record with the mark in group 2', () => {
    const r = archiveOnly({ source: 'saa-monuments' });
    expect(classify(r, ctx(r))).toEqual({ group: 2, forSale: false, saleBlockedBy: ['no-print-file'] });
  });

  it('keeps a marked archive record in group 2 whatever the setting, when it is not joined', () => {
    const r = archiveOnly();
    expect(classify(r, ctx(r, { settings: SETTINGS_OFF }))).toEqual({ group: 2, forSale: false, saleBlockedBy: ['no-print-file'] });
  });

  it('gives a marked archive record one reason, also when it is sensitive or after 1945', () => {
    const r = archiveOnly({ yearFrom: 1943, yearTo: 1943 });
    expect(classify(r, ctx(r, { sensitive: true }))).toEqual({ group: 2, forSale: false, saleBlockedBy: ['no-print-file'] });
  });

  it('puts the other collections of the 2018 copy in group 3, even when a record says open', () => {
    for (const source of ['adamnet-am', 'adamnet-nha', 'adamnet-iisg'] as const) {
      const closed = record({ source, rightsRaw: 'onbekend', rightsOpen: false, printUrl: undefined, width: undefined, height: undefined });
      expect(classify(closed, ctx(closed)), source).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
      const open = record({ source, rightsRaw: 'Public domain', rightsOpen: true });
      expect(classify(open, ctx(open)), source).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
    }
  });

  it('puts a joined archive record in group 1 when the Commons file is open', () => {
    const r = joinedArchive({ yearFrom: 1882, yearTo: 1882 });
    expect(classify(r, ctx(r, { joinedCommons: true }))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
  });

  it('puts a joined record in group 3 when the Commons file is not open, whatever the setting', () => {
    const r = joinedArchive({ rightsRaw: 'CC BY 4.0', rightsOpen: false, licenseShort: 'CC BY 4.0' });
    expect(classify(r, ctx(r, { joinedCommons: true }))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
    expect(classify(r, ctx(r, { joinedCommons: true, settings: SETTINGS_OFF }))).toEqual({
      group: 3,
      forSale: false,
      saleBlockedBy: ['not-open'],
    });
  });

  it('treats a joined record of another collection of the 2018 copy as an open collection', () => {
    const r = record({ source: 'adamnet-am', rightsRaw: 'Public domain' });
    expect(classify(r, ctx(r, { joinedCommons: true }))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
  });
});

describe('classify: the setting "archive photos for sale"', () => {
  it('moves a Commons copy of an archive image that found no archive record to group 2 as well', () => {
    const r = record({ source: 'commons-saa', sourceId: '47762619', rightsRaw: 'Public domain', kind: 'photo' });
    expect(classify(r, ctx(r))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    expect(classify(r, ctx(r, { settings: SETTINGS_OFF }))).toEqual({ group: 2, forSale: false, saleBlockedBy: ['setting-off'] });
  });

  it('leaves the Rijksmuseum and the other Commons sets alone', () => {
    for (const source of ['rijksmuseum', 'commons-na', 'commons-rce', 'commons-other'] as const) {
      const r = record({ source, rightsRaw: source === 'rijksmuseum' ? PUBLIC_DOMAIN_MARK : 'CC0' });
      expect(classify(r, ctx(r, { settings: SETTINGS_OFF })), source).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    }
  });

  it('does not lift a Commons copy that is not open into group 2', () => {
    const r = record({ source: 'commons-saa', rightsRaw: 'CC BY 3.0', rightsOpen: false });
    expect(classify(r, ctx(r, { settings: SETTINGS_OFF }))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
  });
});

describe('classify: what blocks a sale in group 1', () => {
  it('blocks without a print file', () => {
    const r = record({ printUrl: undefined });
    expect(classify(r, ctx(r))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['no-print-file'] });
    const empty = record({ printUrl: '' });
    expect(classify(empty, ctx(empty))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['no-print-file'] });
  });

  it('blocks when no size is sharp enough', () => {
    const small = record({ width: 800, height: 600 });
    expect(classify(small, ctx(small))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['not-sharp'] });
    const unknown = record({ width: undefined, height: undefined });
    expect(classify(unknown, ctx(unknown))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['not-sharp'] });
  });

  it('blocks a sensitive image', () => {
    const r = record({ yearFrom: 1943, yearTo: 1943 });
    expect(classify(r, ctx(r, { sensitive: true }))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['sensitive'] });
  });

  it('lists every block, in a fixed order', () => {
    const r = record({ kind: 'photo', yearFrom: 1950, yearTo: 1950, printUrl: undefined, width: 300, height: 200 });
    const expected: SaleBlock[] = ['no-print-file', 'not-sharp', 'sensitive', 'after-1945-unchecked'];
    expect(classify(r, ctx(r, { sensitive: true }))).toEqual({ group: 1, forSale: false, saleBlockedBy: expected });
  });

  describe('photos and postcards from 1946 on', () => {
    const photo = (over: Partial<ImageRecord> = {}) =>
      record({ source: 'commons-na', sourceId: '65033370', kind: 'photo', rightsRaw: 'CC0', ...over });

    it('sells a photo of 1945 and blocks one of 1946', () => {
      const before = photo({ yearFrom: 1945, yearTo: 1945 });
      expect(classify(before, ctx(before)).saleBlockedBy).toEqual([]);
      const after = photo({ yearFrom: 1946, yearTo: 1946 });
      expect(classify(after, ctx(after))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['after-1945-unchecked'] });
    });

    it('goes by the last year of a range', () => {
      const r = photo({ yearFrom: 1930, yearTo: 1950 });
      expect(classify(r, ctx(r)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      const early = photo({ yearFrom: 1920, yearTo: 1939 });
      expect(classify(early, ctx(early)).forSale).toBe(true);
    });

    it('goes by the one year there is when the last year is missing', () => {
      const r = photo({ yearFrom: 1951, yearTo: undefined });
      expect(classify(r, ctx(r)).saleBlockedBy).toEqual(['after-1945-unchecked']);
    });

    it('wants every year the record carries to lie before 1946', () => {
      // Years the wrong way round: the first year is the later one, and it is after 1945.
      const reversed = photo({ yearFrom: 1960, yearTo: 1930 });
      expect(classify(reversed, ctx(reversed))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['after-1945-unchecked'] });
      // One end that is no number does not let the other end speak for the photo.
      const halfBroken = photo({ yearFrom: Number.NaN, yearTo: 1930 });
      expect(classify(halfBroken, ctx(halfBroken)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      const halfText = photo({ yearFrom: '1960' as unknown as number, yearTo: 1930 });
      expect(classify(halfText, ctx(halfText)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      // One year alone, before 1946, is still enough.
      const onlyFirst = photo({ yearFrom: 1930, yearTo: undefined });
      expect(classify(onlyFirst, ctx(onlyFirst)).forSale).toBe(true);
      const onlyLast = photo({ yearFrom: undefined, yearTo: 1930 });
      expect(classify(onlyLast, ctx(onlyLast)).forSale).toBe(true);
    });

    it('sells a photo that is on the hand-checked list', () => {
      const r = photo({ yearFrom: 1951, yearTo: 1951 });
      expect(classify(r, ctx(r, { handChecked: new Set([r.id]) }))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
      expect(classify(r, ctx(r, { handChecked: new Set(['commons-na:1']) })).forSale).toBe(false);
    });

    it('checks a joined archive photo by the id of the archive record', () => {
      const r = joinedArchive({ yearFrom: 1960, yearTo: 1960 });
      expect(classify(r, ctx(r, { joinedCommons: true, handChecked: new Set(['saa:010005000406']) }))).toEqual({
        group: 1,
        forSale: true,
        saleBlockedBy: [],
      });
    });

    it('blocks a postcard the same way, and every other kind that is dated 1946 or later', () => {
      const postcard = photo({ kind: 'postcard', yearFrom: 1955, yearTo: 1955 });
      expect(classify(postcard, ctx(postcard)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      // After the audit: a poster of 1991 or a print of 1950 is as new as a photo of those years.
      const others: Kind[] = ['print', 'map', 'poster', 'drawing', 'building-drawing', 'painting', 'other'];
      for (const kind of others) {
        const late = photo({ kind, yearFrom: 1955, yearTo: 1955 });
        expect(classify(late, ctx(late)), kind).toEqual({ group: 1, forSale: false, saleBlockedBy: ['after-1945-unchecked'] });
        expect(classify(late, ctx(late, { handChecked: new Set([late.id]) })), kind).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
        const early = photo({ kind, yearFrom: 1930, yearTo: 1945 });
        expect(classify(early, ctx(early)), kind).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
        const range = photo({ kind, yearFrom: 1930, yearTo: 1950 });
        expect(classify(range, ctx(range)).saleBlockedBy, kind).toEqual(['after-1945-unchecked']);
        const oneEnd = photo({ kind, yearFrom: 1991, yearTo: undefined });
        expect(classify(oneEnd, ctx(oneEnd)).saleBlockedBy, kind).toEqual(['after-1945-unchecked']);
      }
    });

    it('does not take a last year from before photography for proof that a photo is old', () => {
      // A photo of a painting carries the years of the painting: when the photo was made is not known.
      const ofPainting = photo({ yearFrom: 1667, yearTo: 1670 });
      expect(classify(ofPainting, ctx(ofPainting)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      const typingError = photo({ kind: 'postcard', yearFrom: 1830, yearTo: 1830 });
      expect(classify(typingError, ctx(typingError)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      expect(classify(ofPainting, ctx(ofPainting, { handChecked: new Set([ofPainting.id]) })).forSale).toBe(true);
      // A range that ends after 1839 can be the photo, and a print of 1667 is a print of 1667.
      const range = photo({ yearFrom: 1826, yearTo: 1885 });
      expect(classify(range, ctx(range)).forSale).toBe(true);
      const first = photo({ yearFrom: 1839, yearTo: 1839 });
      expect(classify(first, ctx(first)).forSale).toBe(true);
      const print = photo({ kind: 'print', yearFrom: 1667, yearTo: 1670 });
      expect(classify(print, ctx(print)).forSale).toBe(true);
    });

    it('blocks a photo or postcard without a date: it cannot be shown to be older', () => {
      const r = photo({ yearFrom: undefined, yearTo: undefined });
      expect(classify(r, ctx(r))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['after-1945-unchecked'] });
      const postcard = photo({ kind: 'postcard', yearFrom: undefined, yearTo: undefined });
      expect(classify(postcard, ctx(postcard))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['after-1945-unchecked'] });
      // The same holds for the Rijksmuseum and for an archive photo joined to its Commons file.
      const museum = record({ kind: 'photo', yearFrom: undefined, yearTo: undefined });
      expect(classify(museum, ctx(museum))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['after-1945-unchecked'] });
      const joined = joinedArchive({ yearFrom: undefined, yearTo: undefined });
      expect(classify(joined, ctx(joined, { joinedCommons: true }))).toEqual({
        group: 1,
        forSale: false,
        saleBlockedBy: ['after-1945-unchecked'],
      });
    });

    it('sells an undated photo that is on the hand-checked list', () => {
      const r = photo({ yearFrom: undefined, yearTo: undefined });
      expect(classify(r, ctx(r, { handChecked: new Set([r.id]) }))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    });

    it('leaves the other kinds without a date alone', () => {
      const others: Kind[] = ['print', 'map', 'poster', 'drawing', 'building-drawing', 'painting', 'other'];
      for (const kind of others) {
        const r = photo({ kind, yearFrom: undefined, yearTo: undefined });
        expect(classify(r, ctx(r)), kind).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
      }
    });

    it('does not take a year that is no number for proof of age', () => {
      const r = photo({ yearFrom: Number.NaN, yearTo: Number.NaN });
      expect(classify(r, ctx(r)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      const text = photo({ yearFrom: '1900' as unknown as number, yearTo: '1900' as unknown as number });
      expect(classify(text, ctx(text)).saleBlockedBy).toEqual(['after-1945-unchecked']);
    });

    it('takes a photo with a year before 1400 for undated, whether or not the source dropped that year', () => {
      // 1069 on a photo is a typing error; it does not show that the photo is from before 1946.
      const r = photo({ yearFrom: 1069, yearTo: 1069 });
      expect(classify(r, ctx(r))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['after-1945-unchecked'] });
      const postcard = photo({ kind: 'postcard', yearFrom: 1190, yearTo: 1190 });
      expect(classify(postcard, ctx(postcard)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      const halfWrong = photo({ yearFrom: 1085, yearTo: 1935 });
      expect(classify(halfWrong, ctx(halfWrong)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      // A print can be that old. A photo of an old painting dated by the painting keeps its years,
      // but since the audit they do not show that the photo itself is from before 1946.
      const print = photo({ kind: 'print', yearFrom: 1069, yearTo: 1069 });
      expect(classify(print, ctx(print)).forSale).toBe(true);
      const ofPainting = photo({ yearFrom: 1650, yearTo: 1650 });
      expect(classify(ofPainting, ctx(ofPainting)).saleBlockedBy).toEqual(['after-1945-unchecked']);
    });

    it('lists the block after the other blocks for an undated photo as well', () => {
      const r = photo({ yearFrom: undefined, yearTo: undefined, printUrl: undefined, width: 300, height: 200 });
      expect(classify(r, ctx(r)).saleBlockedBy).toEqual(['no-print-file', 'not-sharp', 'after-1945-unchecked']);
    });
  });
});

describe('classify: a maker who died less than 70 years ago, by the death year on the record', () => {
  it('blocks the sale in 2026 for a death year of 1956 or later, and not for 1955', () => {
    const free = record({ makers: ['Herman Misset'], makerDeathYear: 1955 });
    expect(classify(free, ctx(free, { buildYear: 2026 }))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    const held = record({ makers: ['Herman Misset'], makerDeathYear: 1956 });
    expect(classify(held, ctx(held, { buildYear: 2026 }))).toEqual({ group: 1, forSale: false, saleBlockedBy: ['maker-rights'] });
    const later = record({ makers: ['Herman Misset'], makerDeathYear: 1958 });
    expect(classify(later, ctx(later, { buildYear: 2026 })).saleBlockedBy).toEqual(['maker-rights']);
  });

  it('moves with the year of the build: a maker who died in 1958 is free from 2029', () => {
    const r = record({ makerDeathYear: 1958 });
    expect(classify(r, ctx(r, { buildYear: 2028 })).forSale).toBe(false);
    expect(classify(r, ctx(r, { buildYear: 2029 })).forSale).toBe(true);
    expect(lastFreeDeathYear(2026)).toBe(1955);
    expect(lastFreeDeathYear(2029)).toBe(1958);
  });

  it('uses the year of today when the build gives none', () => {
    const r = record({ makerDeathYear: new Date().getFullYear() - 10 });
    expect(classify(r, ctx(r)).saleBlockedBy).toEqual(['maker-rights']);
    const old = record({ makerDeathYear: 1700 });
    expect(classify(old, ctx(old)).forSale).toBe(true);
  });

  it('holds for a joined archive record and for a Commons file as well', () => {
    const joined = joinedArchive({ kind: 'drawing', yearFrom: 1920, yearTo: 1920, makerDeathYear: 1958 });
    expect(classify(joined, ctx(joined, { joinedCommons: true, buildYear: 2026 })).saleBlockedBy).toEqual(['maker-rights']);
    const file = record({ source: 'commons-saa', sourceId: '141102563', rightsRaw: 'Public domain', makerDeathYear: 1989 });
    expect(classify(file, ctx(file, { buildYear: 2026 })).saleBlockedBy).toEqual(['maker-rights']);
  });

  it('lists the block last, and is lifted by the hand-checked list like the check on the year', () => {
    const r = record({ kind: 'photo', yearFrom: 1950, yearTo: 1950, makerDeathYear: 1960 });
    expect(classify(r, ctx(r, { sensitive: true, buildYear: 2026 })).saleBlockedBy).toEqual(['sensitive', 'after-1945-unchecked', 'maker-rights']);
    expect(classify(r, ctx(r, { handChecked: new Set([r.id]), buildYear: 2026 }))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
  });

  it('does not act without a death year, or on one that is no number', () => {
    const none = record({ makers: ['Anoniem'] });
    expect(classify(none, ctx(none, { buildYear: 2026 })).forSale).toBe(true);
    const bad = record({ makerDeathYear: Number.NaN });
    expect(classify(bad, ctx(bad, { buildYear: 2026 })).forSale).toBe(true);
  });

  it('changes nothing in groups 2 and 3: they have their one reason', () => {
    const archive = record({ source: 'saa', rightsRaw: 'Auteursrechtvrij', printUrl: undefined, makerDeathYear: 1979 });
    expect(classify(archive, ctx(archive, { buildYear: 2026 }))).toEqual({ group: 2, forSale: false, saleBlockedBy: ['no-print-file'] });
    const closed = record({ rightsOpen: false, makerDeathYear: 1979 });
    expect(classify(closed, ctx(closed, { buildYear: 2026 }))).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
  });
});

describe('classify: the archive record of a joined image names a rights holder', () => {
  const MARK = { text: 'Auteursrechtvrij', isMark: true };
  const holder = (text: string) => ({ text, isMark: false });
  /** A joined drawing of 1920: for sale as far as the Commons file goes. */
  const joined = (over: Partial<ImageRecord> = {}) => joinedArchive({ kind: 'drawing', yearFrom: 1920, yearTo: 1920, ...over });
  const classified = (r: ImageRecord, over: Partial<Ctx> = {}) => classify(r, ctx(r, { joinedCommons: true, buildYear: 2026, ...over }));

  it('blocks the sale when the archive names a holder and no death year of a maker is known', () => {
    const r = joined();
    expect(classified(r, { archiveRights: holder('A.B. Voorbeeld-Jansen') })).toEqual({ group: 1, forSale: false, saleBlockedBy: ['archive-names-holder'] });
    expect(classified(r, { archiveRights: holder('Stadsarchief Amsterdam') }).saleBlockedBy).toEqual(['archive-names-holder']);
    expect(classified(r, { archiveRights: holder('Onbekend') }).saleBlockedBy).toEqual(['archive-names-holder']);
  });

  it('leaves the image for sale when the archive record carries the 2018 mark or no rights text', () => {
    const r = joined();
    expect(classified(r, { archiveRights: MARK })).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    expect(classified(r, { archiveRights: holder('') }).forSale).toBe(true);
    expect(classified(r, { archiveRights: holder('  \n') }).forSale).toBe(true);
    expect(classified(r).forSale).toBe(true);
  });

  it('leaves it for sale when a maker is known to have died 71 or more years before the year of the run', () => {
    const withHeirs = joined({ makers: ['P. Voorbeeld'], makerDeathYear: 1947 });
    expect(classified(withHeirs, { archiveRights: holder('Erven P. Voorbeeld') })).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    const justFree = joined({ makerDeathYear: 1955 });
    expect(classified(justFree, { archiveRights: holder('Stadsarchief Amsterdam') }).forSale).toBe(true);
  });

  it('blocks when the death year on record is less than 71 years back, next to the block for the maker', () => {
    const r = joined({ makerDeathYear: 1956 });
    expect(classified(r, { archiveRights: holder('Stadsarchief Amsterdam') }).saleBlockedBy).toEqual(['maker-rights', 'archive-names-holder']);
  });

  it('moves with the year of the run', () => {
    const r = joined({ makerDeathYear: 1956 });
    expect(classified(r, { archiveRights: holder('K. Voorbeeld'), buildYear: 2027 })).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    const undatedMaker = joined();
    expect(classified(undatedMaker, { archiveRights: holder('K. Voorbeeld'), buildYear: 2090 }).saleBlockedBy).toEqual(['archive-names-holder']);
  });

  it('does not take a death year that is no number for a known one', () => {
    const r = joined({ makerDeathYear: Number.NaN });
    expect(classified(r, { archiveRights: holder('Stadsarchief Amsterdam') }).saleBlockedBy).toEqual(['archive-names-holder']);
    const text = joined({ makerDeathYear: '1900' as unknown as number });
    expect(classified(text, { archiveRights: holder('Stadsarchief Amsterdam') }).saleBlockedBy).toEqual(['archive-names-holder']);
  });

  it('lists the block last, after every other block', () => {
    const r = joined({ kind: 'photo', yearFrom: 1950, yearTo: 1950, makerDeathYear: 1960, printUrl: undefined, width: 300, height: 200 });
    const expected: SaleBlock[] = ['no-print-file', 'not-sharp', 'sensitive', 'after-1945-unchecked', 'maker-rights', 'archive-names-holder'];
    expect(classified(r, { sensitive: true, archiveRights: holder('ANP') }).saleBlockedBy).toEqual(expected);
  });

  it('is not lifted by the hand-checked list: that list is about what a picture shows and about the maker', () => {
    const r = joined({ kind: 'photo', yearFrom: 1950, yearTo: 1950 });
    const result = classified(r, { archiveRights: holder('ANP'), handChecked: new Set([r.id]) });
    expect(result).toEqual({ group: 1, forSale: false, saleBlockedBy: ['archive-names-holder'] });
  });

  it('is a rule for joined images only', () => {
    // A Commons file that found no archive record has no archive rights text to go by.
    const file = record({ source: 'commons-saa', sourceId: '63885619', kind: 'drawing', rightsRaw: 'Public domain', yearFrom: 1920, yearTo: 1920 });
    expect(classify(file, ctx(file, { joinedCommons: false, archiveRights: holder('Stadsarchief Amsterdam'), buildYear: 2026 })).forSale).toBe(true);
    const museum = record();
    expect(classify(museum, ctx(museum, { archiveRights: holder('Rijksmuseum Amsterdam'), buildYear: 2026 })).forSale).toBe(true);
  });

  it('changes nothing in groups 2 and 3: they have their one reason', () => {
    const r = joined();
    expect(classified(r, { archiveRights: holder('ANP'), settings: SETTINGS_OFF })).toEqual({ group: 2, forSale: false, saleBlockedBy: ['setting-off'] });
    const closed = joined({ rightsRaw: 'CC BY 4.0', rightsOpen: false });
    expect(classified(closed, { archiveRights: holder('ANP') })).toEqual({ group: 3, forSale: false, saleBlockedBy: ['not-open'] });
  });

  it('does not change the context it is given', () => {
    const r = joined();
    const c = ctx(r, { joinedCommons: true, buildYear: 2026, archiveRights: holder('ANP') });
    const before = JSON.stringify(c.archiveRights);
    classify(r, c);
    expect(JSON.stringify(c.archiveRights)).toBe(before);
  });
});

describe('classify: for sale and blocks always agree', () => {
  it('has no block exactly when for sale, and is for sale only in group 1', () => {
    const sources: SourceId[] = ['saa', 'saa-monuments', 'adamnet-am', 'rijksmuseum', 'commons-saa', 'commons-na'];
    let n = 0;
    for (const source of sources) {
      for (const rightsOpen of [true, false]) {
        for (const joinedCommons of [true, false]) {
          for (const settings of [SETTINGS_ON, SETTINGS_OFF]) {
            for (const sensitive of [true, false]) {
              for (const year of [1900, 1960, undefined]) {
                for (const printUrl of [undefined, 'https://example.org/file.jpg']) {
                  const r = record({ source, kind: 'photo', rightsOpen, yearFrom: year, yearTo: year, printUrl });
                  const result = classify(r, ctx(r, { joinedCommons, settings, sensitive }));
                  expect(result.forSale).toBe(result.saleBlockedBy.length === 0);
                  if (result.forSale) expect(result.group).toBe(1);
                  if (result.group === 3) expect(result.saleBlockedBy).toEqual(['not-open']);
                  if (!rightsOpen) expect(result.group).toBe(3);
                  // A photo is sold only with a year that shows it is from before 1946.
                  if (result.forSale) expect(year).toBe(1900);
                  n++;
                }
              }
            }
          }
        }
      }
    }
    expect(n).toBe(6 * 2 * 2 * 2 * 2 * 3 * 2);
  });

  it('does not change the record or the list it is given', () => {
    const r = record({ kind: 'photo', yearFrom: 1950, yearTo: 1950 });
    const before = JSON.stringify(r);
    const c = ctx(r);
    const sizes = [...c.sizes];
    classify(r, c);
    expect(JSON.stringify(r)).toBe(before);
    expect(c.sizes).toEqual(sizes);
  });
});

describe('the hand-checked list', () => {
  it('reads one id per line and skips comments and empty lines', () => {
    const text = '# uitleg\n\ncommons-na:65033370\n  saa:010005000406  # Leidsegracht\r\nrijksmuseum:200100872\n#saa:1\n';
    expect(parseIdList(text)).toEqual(new Set(['commons-na:65033370', 'saa:010005000406', 'rijksmuseum:200100872']));
  });

  it('is empty for an empty file', () => {
    expect(parseIdList('')).toEqual(new Set());
  });

  it('starts empty in the repository', () => {
    expect(loadHandChecked().size).toBe(0);
  });
});
