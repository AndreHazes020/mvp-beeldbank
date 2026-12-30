import { describe, expect, it } from 'vitest';
import type { ImageRecord, Kind, SaleBlock, Settings, SizeCode, SourceId } from '../../src/schema.ts';
import { classify, loadHandChecked, parseIdList } from '../../src/rules/rights.ts';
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

interface Ctx { settings: Settings; sensitive: boolean; sizes: SizeCode[]; handChecked: Set<string>; joinedCommons: boolean }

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

    it('blocks a postcard the same way and leaves the other kinds alone', () => {
      const postcard = photo({ kind: 'postcard', yearFrom: 1955, yearTo: 1955 });
      expect(classify(postcard, ctx(postcard)).saleBlockedBy).toEqual(['after-1945-unchecked']);
      const others: Kind[] = ['print', 'map', 'poster', 'drawing', 'building-drawing', 'painting', 'other'];
      for (const kind of others) {
        const r = photo({ kind, yearFrom: 1955, yearTo: 1955 });
        expect(classify(r, ctx(r)), kind).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
      }
    });

    it('does not block a photo without a date by this rule', () => {
      const r = photo({ yearFrom: undefined, yearTo: undefined });
      expect(classify(r, ctx(r))).toEqual({ group: 1, forSale: true, saleBlockedBy: [] });
    });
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
              for (const year of [1900, 1960]) {
                for (const printUrl of [undefined, 'https://example.org/file.jpg']) {
                  const r = record({ source, kind: 'photo', rightsOpen, yearFrom: year, yearTo: year, printUrl });
                  const result = classify(r, ctx(r, { joinedCommons, settings, sensitive }));
                  expect(result.forSale).toBe(result.saleBlockedBy.length === 0);
                  if (result.forSale) expect(result.group).toBe(1);
                  if (result.group === 3) expect(result.saleBlockedBy).toEqual(['not-open']);
                  if (!rightsOpen) expect(result.group).toBe(3);
                  n++;
                }
              }
            }
          }
        }
      }
    }
    expect(n).toBe(6 * 2 * 2 * 2 * 2 * 2 * 2);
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
