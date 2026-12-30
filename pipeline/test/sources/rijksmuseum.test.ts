import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readJsonl } from '../../src/lib/files.ts';
import { resetHostState } from '../../src/lib/http.ts';
import type { ImageRecord } from '../../src/schema.ts';
import {
  type EdmRecord,
  type NormalizeContext,
  type RijksPlace,
  type RijksmuseumRecord,
  type RmaRecord,
  CC0,
  PUBLIC_DOMAIN_MARK,
  buildPlaces,
  completePages,
  fetchSizes,
  harvestOai,
  imageIdOf,
  imageIdsToSize,
  isInAmsterdam,
  liesElsewhere,
  loadPlaces,
  matchRmaRecords,
  mentionsAmsterdam,
  namesAmsterdam,
  normalizeHarvests,
  normalizeRecord,
  parseOaiPage,
  parseRmaRecords,
  placeArchiveLink,
  placeFromLinkedArt,
  placeFromTriples,
  printSize,
  readInfoSize,
  readTarGz,
  resolveMissingPlaces,
  resumptionTokenOf,
  stages,
} from '../../src/sources/rijksmuseum.ts';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'rijksmuseum');
const PAGE_1 = readFileSync(join(FIXTURES, 'oai-edm-p00001-cut.xml'), 'utf8');
const CASES = readFileSync(join(FIXTURES, 'oai-edm-cases.xml'), 'utf8');

const byNumber = (records: EdmRecord[], n: string): EdmRecord => {
  const found = records.find((r) => r.id === `https://id.rijksmuseum.nl/${n}`);
  if (!found) throw new Error(`fixture record ${n} not found`);
  return found;
};

/** The places of the fixtures, as the place list has them (label, parents). */
const PLACES = new Map<string, RijksPlace>([
  ['23029985', { label: 'Amsterdam', parents: ['230140'], sameAs: ['http://www.wikidata.org/entity/Q727'], point: [4.916667, 52.35] }],
  ['230140', { label: 'Noord-Holland', parents: ['2301'], sameAs: [] }],
  ['2301', { label: 'Nederland', parents: ['23026'], sameAs: [] }],
  ['23029730', { label: 'De Westerbeer', parents: ['23029985'], sameAs: [] }],
  ['23029759', { label: 'Oosterbeer (bolwerk)', parents: ['23029985'], sameAs: [] }],
  ['23029760', { label: 'Molen de Gooyer', parents: ['23029985'], sameAs: [] }],
  ['23022953', { label: 'Muiderpoort', parents: ['23029985'], sameAs: ['http://www.wikidata.org/entity/Q1976404'] }],
  ['2306336', { label: 'Herengracht', parents: ['23029985'], sameAs: [] }],
  ['1301712', { label: 'Gouden Bocht', parents: ['2306336'], sameAs: [] }],
  ['230211', { label: 'Amstel (rivier)', parents: ['230140'], sameAs: ['http://vocab.getty.edu/tgn/1121194'] }],
  ['230134', { label: 'Haarlem', parents: ['230140'], sameAs: [] }],
  ['23026', { label: 'Europa', parents: [], sameAs: [] }],
  ['2301136', { label: 'Noordzeekanaal', parents: ['230140'], sameAs: ['http://vocab.getty.edu/tgn/7269113'], point: [4.616667, 52.466667] }],
  ['2308040', { label: 'Schinkel', parents: ['230140'], sameAs: ['http://vocab.getty.edu/tgn/7271366'] }],
  ['2302261', { label: 'Nieuwer-Amstel', parents: ['230140'], sameAs: [] }],
  ['230212', { label: 'Ouderkerk aan de Amstel', parents: ['230140'], sameAs: [] }],
  ['2301492', { label: 'Zeeland', parents: ['2301'], sameAs: [] }],
  ['230199', { label: 'Vlissingen', parents: ['2301492'], sameAs: [] }],
  ['230391', { label: 'Zuid-Holland', parents: ['2301'], sameAs: [] }],
  ['2301261', { label: 'Den Haag', parents: ['230391'], sameAs: [] }],
  ['2308070', { label: 'Mauritshuis', parents: ['2301261'], sameAs: ['http://www.wikidata.org/entity/Q221092'] }],
  // in the list, but the list does not say where it is
  ['23029884', { label: 'Sanquin', parents: [], sameAs: [] }],
]);

const HAARLEM = { id: '230134', label: 'Haarlem', sameAs: ['http://www.wikidata.org/entity/Q9920'] };
const VLISSINGEN = { id: '230199', label: 'Vlissingen', sameAs: [] };
const MAURITSHUIS = { id: '2308070', label: 'Mauritshuis', sameAs: ['http://www.wikidata.org/entity/Q221092'] };
const CITY = { id: '23029985', label: 'Amsterdam', sameAs: ['http://www.wikidata.org/entity/Q727'] };
const AMSTEL = { id: '230211', label: 'Amstel (rivier)', sameAs: ['http://vocab.getty.edu/tgn/1121194'] };
const NOORDZEEKANAAL = { id: '2301136', label: 'Noordzeekanaal', sameAs: ['http://vocab.getty.edu/tgn/7269113'] };
const SCHINKEL = { id: '2308040', label: 'Schinkel', sameAs: ['http://vocab.getty.edu/tgn/7271366'] };

const ctx = (extra: Partial<NormalizeContext> = {}): NormalizeContext => ({ places: PLACES, ...extra });

/** A live record with an image, outside the Atlas set, to vary per test. */
const edm = (over: Partial<EdmRecord> = {}): EdmRecord => ({
  id: 'https://id.rijksmuseum.nl/200999',
  objectNumber: 'RP-P-TEST-1',
  deleted: false,
  sets: ['260239'],
  title: 'Gezicht op een gracht',
  makers: [],
  dateTexts: ['1890'],
  typeLabels: ['prent'],
  rights: PUBLIC_DOMAIN_MARK,
  imageUrl: 'https://iiif.micr.io/AbCdE/full/max/0/default.jpg',
  places: [],
  ...over,
});

const kept = (r: EdmRecord, c: NormalizeContext = ctx()): ImageRecord => {
  const result = normalizeRecord(r, c);
  if (!result.record) throw new Error(`record was dropped: ${result.dropped}`);
  return result.record;
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rijks-test-'));
  resetHostState();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------

describe('parseOaiPage', () => {
  it('reads fixture record 200100872 field by field', () => {
    const records = parseOaiPage(PAGE_1);
    expect(records).toHaveLength(2);
    expect(byNumber(records, '200100872')).toEqual({
      id: 'https://id.rijksmuseum.nl/200100872',
      objectNumber: 'KOG-AA-2-24-417',
      deleted: false,
      sets: ['260239', '261184'],
      title: 'Gezicht op bolwerk Westerbeer',
      description: 'Tekening binnen de Atlas Van Eck ingedeeld op wijknummer 24.',
      makers: [{ label: 'Albertus Brondgeest', death: 1849 }],
      dateTexts: ['1796 - 1849'],
      typeLabels: ['tekening'],
      rights: 'https://creativecommons.org/publicdomain/mark/1.0/',
      imageUrl: 'https://iiif.micr.io/gKjUJ/full/max/0/default.jpg',
      places: [{ id: '23029730', label: 'De Westerbeer', sameAs: [] }],
      creditLine: 'Bruikleen van het Koninklijk Oudheidkundig Genootschap',
      page: 'https://www.rijksmuseum.nl/nl/collectie/object/KOG-AA-2-24-417--fac7c12459a2237e7b82940c0969a316',
    });
  });

  it('takes a dc:subject as a place only when an edm:Place with that address is in the record', () => {
    // 200100872 names Amsterdam as the place of production (dcterms:spatial) and two subject concepts
    const record = byNumber(parseOaiPage(PAGE_1), '200100872');
    expect(record.places.map((p) => p.id)).toEqual(['23029730']);
    const two = byNumber(parseOaiPage(PAGE_1), '200100875');
    expect(two.places.map((p) => p.label)).toEqual(['Oosterbeer (bolwerk)', 'Molen de Gooyer']);
  });

  it('decodes numeric character references: Dani&#235;l is Daniël', () => {
    expect(PAGE_1).toContain('Dani&#235;l');
    const record = byNumber(parseOaiPage(PAGE_1), '200100875');
    expect(record.makers).toEqual([{ label: 'Daniël Kerkhoff', death: 1821 }]);
  });

  it('decodes every reference exactly once', () => {
    const xml = PAGE_1.replace('Gezicht op bolwerk Westerbeer', 'Tom &amp; Jerry &amp;lt;b&amp;gt; &#x41;&#8217; &amp;#235;');
    expect(byNumber(parseOaiPage(xml), '200100872').title).toBe('Tom & Jerry &lt;b&gt; A\u2019 &#235;');
  });

  it('turns a deleted header into deleted: true without content', () => {
    const record = byNumber(parseOaiPage(CASES), '200897973');
    expect(record.deleted).toBe(true);
    expect(record.sets).toContain('261184');
    expect(record.title).toBe('');
    expect(record.imageUrl).toBeUndefined();
    expect(record.places).toEqual([]);
  });

  it('gives the rights address with https, whatever the page says', () => {
    expect(CASES).toContain('rdf:resource="http://rightsstatements.org/vocab/InC/1.0/"');
    expect(byNumber(parseOaiPage(CASES), '200897853').rights).toBe('https://rightsstatements.org/vocab/InC/1.0/');
  });

  it('keeps every Dutch date of a record once, and every type label', () => {
    const record = byNumber(parseOaiPage(CASES), '200858372');
    expect(record.dateTexts).toEqual(['1657', '1694 - 1706']);
    expect(record.typeLabels).toEqual(['kaart', 'plattegrond', 'prent']);
    expect(record.makers).toEqual([{ label: 'Frederik de Wit', death: 1706 }, { label: 'anoniem' }]);
    // the city is a depicted place here, the Northern Netherlands only a place of production
    expect(record.places).toEqual([
      {
        id: '23029985',
        label: 'Amsterdam',
        sameAs: ['http://vocab.getty.edu/tgn/7006952', 'http://www.wikidata.org/entity/Q727', 'https://sws.geonames.org/2759794/'],
      },
    ]);
  });

  it('reads dc:date when a record has no dcterms:created, each value once', () => {
    const xml = CASES.replace(/ *<dcterms:created xml:lang="en">[^<]*<\/dcterms:created>\n/g, '').replace(
      /<dcterms:created xml:lang="nl">([^<]*)<\/dcterms:created>/g,
      '<dc:date>$1</dc:date>',
    );
    expect(xml).not.toContain('dcterms:created');
    expect(xml).toContain('<dc:date>1657</dc:date>');
    expect(xml).toContain('<dc:date>1694 - 1706</dc:date>');
    const record = byNumber(parseOaiPage(xml), '200858372');
    expect(record.dateTexts).toEqual(['1657', '1694 - 1706']);
    // two dc:date values widen the range
    const { yearFrom, yearTo } = kept(record);
    expect([yearFrom, yearTo]).toEqual([1657, 1706]);
  });

  it('reads the year of death from the forms the museum uses', () => {
    const withDeath = (text: string): EdmRecord =>
      byNumber(parseOaiPage(PAGE_1.replace('>1849-07-30<', `>${text}<`)), '200100872');
    expect(withDeath('1787 - 1787-02-16').makers[0].death).toBe(1787);
    expect(withDeath('ca. 1699').makers[0].death).toBe(1699);
    expect(withDeath('1735-01-21 - 1736-01-22').makers[0].death).toBe(1736);
    expect(withDeath('onbekend').makers[0].death).toBeUndefined();
  });

  it('skips a maker whose person is not described in the record', () => {
    const xml = PAGE_1.replace('<edm:Agent rdf:about="https://id.rijksmuseum.nl/2102440">', '<edm:Agent rdf:about="https://id.rijksmuseum.nl/1">');
    expect(byNumber(parseOaiPage(xml), '200100872').makers).toEqual([]);
  });

  it('reads a page with one record, and a record without image, rights or description', () => {
    const one = CASES.replace(/<record>[\s\S]*<\/record>/, (all) => all.slice(0, all.indexOf('</record>') + '</record>'.length));
    const bare = one
      .replace(/ *<edm:isShownBy[^>]*\/>\n/, '')
      .replace(/ *<edm:rights[^>]*\/>\n/, '')
      .replace(/ *<dc:description[^>]*>[^<]*<\/dc:description>\n/, '');
    const records = parseOaiPage(bare);
    expect(records).toHaveLength(1);
    expect(records[0].imageUrl).toBeUndefined();
    expect(records[0].rights).toBeUndefined();
    expect(records[0].description).toBeUndefined();
    expect(records[0].title).toBe('Gezicht op de Tweede Muiderpoort te Amsterdam');
  });

  it('throws on an OAI-PMH error answer, except when it only says there are no records', () => {
    const answer = (code: string): string =>
      `<?xml version="1.0"?><OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/"><responseDate>2026-12-29T00:00:00Z</responseDate>` +
      `<request>https://data.rijksmuseum.nl/oai</request><error code="${code}">Something about ${code}</error></OAI-PMH>`;
    expect(() => parseOaiPage(answer('badArgument'))).toThrow(/badArgument/);
    expect(parseOaiPage(answer('noRecordsMatch'))).toEqual([]);
  });

  it('throws on something that is not an OAI-PMH answer', () => {
    expect(() => parseOaiPage('<html><body>Service unavailable</body></html>')).toThrow(/OAI-PMH/);
  });
});

describe('resumptionTokenOf', () => {
  it('finds the token of a page that has a next page, and none on the last page', () => {
    expect(resumptionTokenOf(PAGE_1)).toMatch(/^bWV0YWRhdGFQcmVmaXg9ZWRt[A-Za-z0-9+/=]+$/);
    expect(resumptionTokenOf(CASES)).toBeUndefined();
    expect(resumptionTokenOf(CASES.replace('</ListRecords>', '<resumptionToken completeListSize="18507"/></ListRecords>'))).toBeUndefined();
    expect(resumptionTokenOf(CASES.replace('</ListRecords>', '<resumptionToken completeListSize="18507"></resumptionToken></ListRecords>'))).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------

describe('normalizeRecord', () => {
  it('makes fixture record 200100872 a public-domain drawing with its image addresses', () => {
    const record = kept(byNumber(parseOaiPage(PAGE_1), '200100872'));
    expect(record).toEqual({
      id: 'rijksmuseum:200100872',
      source: 'rijksmuseum',
      sourceId: '200100872',
      objectNumber: 'KOG-AA-2-24-417',
      kind: 'drawing',
      title: 'Gezicht op bolwerk Westerbeer',
      description: 'Tekening binnen de Atlas Van Eck ingedeeld op wijknummer 24.',
      makers: ['Albertus Brondgeest'],
      makerDeathYear: 1849,
      yearFrom: 1796,
      yearTo: 1849,
      dateText: '1796 - 1849',
      rightsRaw: 'https://creativecommons.org/publicdomain/mark/1.0/',
      rightsOpen: true,
      licenseShort: 'Public domain',
      credit: 'Rijksmuseum, Bruikleen van het Koninklijk Oudheidkundig Genootschap',
      recordUrl: 'https://id.rijksmuseum.nl/200100872',
      thumbUrl: 'https://iiif.micr.io/gKjUJ/full/400,/0/default.jpg',
      printUrl: 'https://iiif.micr.io/gKjUJ/full/max/0/default.jpg',
      placeHints: [
        { type: 'text', field: 'place-label', text: 'De Westerbeer' },
        { type: 'text', field: 'title', text: 'Gezicht op bolwerk Westerbeer' },
      ],
    });
  });

  it('keeps an in-copyright record, but not as open', () => {
    const record = kept(byNumber(parseOaiPage(CASES), '200897853'));
    expect(record.kind).toBe('photo');
    expect(record.rightsRaw).toBe('https://rightsstatements.org/vocab/InC/1.0/');
    expect(record.rightsOpen).toBe(false);
    expect(record.licenseShort).toBe('In copyright');
    expect(record.makers).toEqual([]); // "anoniem" is not a maker
    expect(record.makerDeathYear).toBeUndefined();
    expect(record.placeHints).toEqual([
      { type: 'wikidata', qid: 'Q1976404', label: 'Muiderpoort' },
      { type: 'text', field: 'place-label', text: 'Muiderpoort' },
      { type: 'text', field: 'title', text: 'Gezicht op de Tweede Muiderpoort te Amsterdam' },
    ]);
  });

  it('treats an unknown or missing rights value as not open', () => {
    const unknown = kept(edm({ sets: ['261184'], rights: 'https://example.org/licence/new' }));
    expect(unknown.rightsOpen).toBe(false);
    expect(unknown.rightsRaw).toBe('https://example.org/licence/new');
    expect(unknown.licenseShort).toBeUndefined();
    const none = kept(edm({ sets: ['261184'], rights: undefined }));
    expect(none.rightsOpen).toBe(false);
    expect(none.rightsRaw).toBe('');
    // a licence with conditions, and a value that only looks like the dedication, are not open either
    for (const rights of ['https://creativecommons.org/licenses/by/4.0/', 'https://creativecommons.org/publicdomain/zero/1.0/deed.nl', 'CC0']) {
      const other = kept(edm({ sets: ['261184'], rights }));
      expect(other.rightsOpen).toBe(false);
      expect(other.licenseShort).toBeUndefined();
    }
  });

  it('counts CC0 on the image as open, like the public domain mark', () => {
    const record = kept(edm({ sets: ['261184'], rights: CC0 }));
    expect(record.rightsRaw).toBe('https://creativecommons.org/publicdomain/zero/1.0/');
    expect(record.rightsOpen).toBe(true);
    expect(record.licenseShort).toBe('CC0');
    // the pages write it with http, like the other rights values
    const page = PAGE_1.replace('"http://creativecommons.org/publicdomain/mark/1.0/"', '"http://creativecommons.org/publicdomain/zero/1.0/"');
    const fromPage = kept(byNumber(parseOaiPage(page), '200100872'));
    expect(fromPage.rightsRaw).toBe(CC0);
    expect(fromPage.rightsOpen).toBe(true);
    expect(fromPage.licenseShort).toBe('CC0');
    // the other record of that page still carries the mark
    const marked = kept(byNumber(parseOaiPage(page), '200100875'));
    expect(marked.rightsRaw).toBe(PUBLIC_DOMAIN_MARK);
    expect(marked.licenseShort).toBe('Public domain');
  });

  it('drops a record whose only type is tekstblad', () => {
    const result = normalizeRecord(byNumber(parseOaiPage(CASES), '200897995'), ctx());
    expect(result.record).toBeUndefined();
    expect(result.dropped).toBe('not-a-picture');
  });

  it('keeps a record with one of the type labels added after the first build, as its kind', () => {
    // The labels are read in rules/kind.ts. Here: such a record is no longer dropped as "not a picture".
    const kindOf = (...typeLabels: string[]): string => kept(edm({ sets: ['261184'], typeLabels })).kind;
    expect(kindOf('direct-klaar foto')).toBe('photo');
    expect(kindOf('kostuumprent')).toBe('print');
    expect(kindOf('titelprent')).toBe('print');
    expect(kindOf('ontwerptekening')).toBe('drawing');
    expect(kindOf('titelprent', 'tekstblad')).toBe('print');
    // a type that says nothing about a picture still drops the record
    expect(normalizeRecord(edm({ sets: ['261184'], typeLabels: ['strook'] }), ctx()).dropped).toBe('not-a-picture');
  });

  it('writes the object number of the museum on the record, as the museum writes it', () => {
    // The merge step compares it with the object number a Commons file states, letter for letter.
    const numberOf = (r: ImageRecord): string | undefined => (r as RijksmuseumRecord).objectNumber;
    expect(numberOf(kept(byNumber(parseOaiPage(PAGE_1), '200100872')))).toBe('KOG-AA-2-24-417');
    expect(numberOf(kept(edm({ sets: ['261184'] })))).toBe('RP-P-TEST-1');
    expect(numberOf(kept(edm({ sets: ['261184'], objectNumber: '  RP-P-1905-6628 ' })))).toBe('RP-P-1905-6628');
    expect(numberOf(kept(edm({ sets: ['261184'], objectNumber: 'kog-aa-2-24-417' })))).toBe('kog-aa-2-24-417');
  });

  it('writes no object number when the record has none', () => {
    for (const objectNumber of ['', '   ']) {
      const record = kept(edm({ sets: ['261184'], objectNumber }));
      expect('objectNumber' in record, JSON.stringify(objectNumber)).toBe(false);
    }
    // a record without a title still gets the number as its title, as before
    const untitled = kept(edm({ sets: ['261184'], title: '' }));
    expect(untitled.title).toBe('RP-P-TEST-1');
    expect((untitled as RijksmuseumRecord).objectNumber).toBe('RP-P-TEST-1');
  });

  it('keeps a text sheet that also has a picture type, as kind other, when its title says it is a text', () => {
    // The titles are read in rules/kind.ts. Here: the record stays in the file, with kind other.
    const kindOf = (title: string, ...typeLabels: string[]): string => kept(edm({ sets: ['261184'], title, typeLabels })).kind;
    expect(kindOf('Tekstblad met de namen van de Amsterdamse regering in 1750', 'tekstblad', 'prent')).toBe('other');
    expect(kindOf('Artikel over de Portugese Synagoge te Amsterdam', 'fotomechanische afdruk', 'artikel')).toBe('other');
    expect(kindOf('Aankondiging van een nummer van weekblad Asmodée', 'tekstblad', 'affiche')).toBe('other');
    // a picture with words under it stays the picture
    expect(kindOf('Snapshots uit Artis', 'fotomechanische afdruk', 'tekstblad')).toBe('print');
    expect(kindOf('Overlijdensbericht met een portret van Nathan Judels', 'fotomechanische afdruk', 'overlijdensbericht')).toBe('print');
    expect(kindOf('Artikel over de lange man Feodor Machnow met zijn portret', 'fotomechanische afdruk', 'artikel')).toBe('print');
    // no text type among the labels: the title is not asked
    expect(kindOf('Aankondiging lezingen van A. Besant', 'prent')).toBe('print');
    // only a text type: dropped, as before
    const dropped = normalizeRecord(edm({ sets: ['261184'], title: 'Tekstblad over de Dam', typeLabels: ['tekstblad'] }), ctx());
    expect(dropped.dropped).toBe('not-a-picture');
  });

  it('keeps the other fields of a text sheet as for any record', () => {
    const record = kept(edm({ sets: ['261184'], title: 'Artikel over de Dam', typeLabels: ['fotomechanische afdruk', 'artikel'] }));
    expect(record.kind).toBe('other');
    expect(record.title).toBe('Artikel over de Dam');
    expect(record.rightsOpen).toBe(true);
    expect(record.printUrl).toBe('https://iiif.micr.io/AbCdE/full/max/0/default.jpg');
  });

  it('yields no record for a deleted header', () => {
    const result = normalizeRecord(byNumber(parseOaiPage(CASES), '200897973'), ctx());
    expect(result.record).toBeUndefined();
    expect(result.dropped).toBe('deleted');
  });

  it('widens the year range over two dates', () => {
    const record = kept(byNumber(parseOaiPage(CASES), '200858372'));
    expect(record.yearFrom).toBe(1657);
    expect(record.yearTo).toBe(1706);
    expect(record.dateText).toBe('1657; 1694 - 1706');
    expect(record.kind).toBe('map');
    expect(record.makers).toEqual(['Frederik de Wit']);
    expect(record.makerDeathYear).toBe(1706);
    // the city itself is no place to put a pin: only the title is left as a hint
    expect(record.placeHints).toEqual([{ type: 'text', field: 'title', text: 'Plattegrond van Amsterdam' }]);
  });

  it('drops a record without a usable image address', () => {
    expect(normalizeRecord(edm({ sets: ['261184'], imageUrl: undefined }), ctx()).dropped).toBe('no-image');
    expect(normalizeRecord(edm({ sets: ['261184'], imageUrl: 'https://example.org/picture.jpg' }), ctx()).dropped).toBe('no-image');
  });

  it('needs evidence that the picture shows Amsterdam', () => {
    // nothing: a print made in Amsterdam of something else
    expect(normalizeRecord(edm(), ctx()).dropped).toBe('no-amsterdam-evidence');
    // a depicted place elsewhere, and the city itself, are no evidence
    const haarlem = { id: '230134', label: 'Haarlem', sameAs: [] };
    const city = { id: '23029985', label: 'Amsterdam', sameAs: [] };
    expect(normalizeRecord(edm({ places: [haarlem] }), ctx()).dropped).toBe('no-amsterdam-evidence');
    expect(normalizeRecord(edm({ places: [city] }), ctx()).dropped).toBe('no-amsterdam-evidence');
    // a depicted place in Amsterdam, also two levels down
    expect(kept(edm({ places: [{ id: '1301712', label: 'Gouden Bocht', sameAs: [] }] })).placeHints[0]).toEqual({
      type: 'text',
      field: 'place-label',
      text: 'Gouden Bocht',
    });
    // the Atlas Amsterdam set
    expect(kept(edm({ sets: ['260239', '261184'] })).id).toBe('rijksmuseum:200999');
    // the whole word in the title or the description
    expect(kept(edm({ title: 'De Dam te Amsterdam' })).title).toBe('De Dam te Amsterdam');
    expect(kept(edm({ description: 'Een Amsterdamse gracht in de winter.' })).description).toBe('Een Amsterdamse gracht in de winter.');
    expect(normalizeRecord(edm({ title: 'Portret van een Amsterdammer' }), ctx()).dropped).toBe('no-amsterdam-evidence');
  });

  it('gives a record that shows another town no place hint for that town', () => {
    // kept for the Atlas set, or for a place in Amsterdam next to the other town
    const inSet = kept(edm({ sets: ['261184'], title: 'Kerkstraat te Haarlem', places: [HAARLEM] }));
    expect(inSet.placeHints).toEqual([{ type: 'text', field: 'title', text: 'Kerkstraat te Haarlem' }]);
    const both = kept(edm({ title: 'De trekschuit van Haarlem', places: [HAARLEM, { id: '2306336', label: 'Herengracht', sameAs: [] }, MAURITSHUIS] }));
    expect(both.placeHints).toEqual([
      { type: 'text', field: 'place-label', text: 'Herengracht' },
      { type: 'text', field: 'title', text: 'De trekschuit van Haarlem' },
    ]);
  });

  describe('a record kept only for the word Amsterdam', () => {
    const wreck = { title: 'Het schip Woestduin slaat aan stukken, 1779', description: "Het VOC-schip 'Woestduin' van de Kamer Amsterdam is vergaan." };

    it('is dropped when every depicted place lies elsewhere', () => {
      // the word in the description
      const result = normalizeRecord(edm({ ...wreck, places: [VLISSINGEN] }), ctx());
      expect(result.record).toBeUndefined();
      expect(result.dropped).toBe('places-elsewhere');
      expect(result.evidence).toEqual({ place: false, set: false, word: true });
      // the word in the title, and more than one place, one of them a building
      const title = 'Fotoreproductie van schilderij De vier burgemeesters van Amsterdam';
      expect(normalizeRecord(edm({ title, places: [MAURITSHUIS, HAARLEM] }), ctx()).dropped).toBe('places-elsewhere');
      expect(normalizeRecord(edm({ title: 'Kerkstraat te Haarlem, uitgegeven in Amsterdam', places: [HAARLEM] }), ctx()).dropped).toBe('places-elsewhere');
    });

    it('stays when it names no depicted place', () => {
      expect(kept(edm({ ...wreck, places: [] })).placeHints).toEqual([{ type: 'text', field: 'title', text: wreck.title }]);
    });

    it('stays when one of its places is the city, or a region the city lies in', () => {
      expect(kept(edm({ ...wreck, places: [VLISSINGEN, CITY] })).id).toBe('rijksmuseum:200999');
      // the museum files some photos made in the city under the country
      const country = kept(edm({ title: 'Amsterdam, Buikslotermeerplein', places: [{ id: '2301', label: 'Nederland', sameAs: [] }] }));
      expect(country.placeHints).toEqual([{ type: 'text', field: 'title', text: 'Amsterdam, Buikslotermeerplein' }]);
      expect(kept(edm({ ...wreck, places: [{ id: '230140', label: 'Noord-Holland', sameAs: [] }] })).id).toBe('rijksmuseum:200999');
      expect(kept(edm({ ...wreck, places: [{ id: '23026', label: 'Europa', sameAs: [] }] })).id).toBe('rijksmuseum:200999');
    });

    it('stays when the place list does not say where one of its places is', () => {
      // a place newer than the list
      expect(kept(edm({ ...wreck, places: [VLISSINGEN, { id: '23031126', label: 'Westergasfabriek', sameAs: [] }] })).id).toBe('rijksmuseum:200999');
      // a place in the list without a parent
      expect(kept(edm({ ...wreck, places: [{ id: '23029884', label: 'Sanquin', sameAs: [] }] })).id).toBe('rijksmuseum:200999');
      // a place whose parent is not in the list
      const gap = new Map(PLACES).set('555', { label: 'Ergens', parents: ['556'], sameAs: [] });
      expect(kept(edm({ ...wreck, places: [{ id: '555', label: 'Ergens', sameAs: [] }] }), ctx({ places: gap })).id).toBe('rijksmuseum:200999');
      // a list that does not know the city itself says nothing about what lies outside it
      const noCity = new Map(PLACES);
      noCity.delete('23029985');
      expect(kept(edm({ ...wreck, places: [VLISSINGEN] }), ctx({ places: noCity })).id).toBe('rijksmuseum:200999');
      // no list at all
      expect(kept(edm({ ...wreck, places: [VLISSINGEN] }), {}).id).toBe('rijksmuseum:200999');
    });

    it('is the only kind of record this rule drops: the Atlas set and a place in Amsterdam keep a record', () => {
      expect(kept(edm({ ...wreck, sets: ['260239', '261184'], places: [VLISSINGEN] })).id).toBe('rijksmuseum:200999');
      expect(kept(edm({ ...wreck, places: [VLISSINGEN, { id: '2306336', label: 'Herengracht', sameAs: [] }] })).id).toBe('rijksmuseum:200999');
      // without the word there was never a reason to keep it
      expect(normalizeRecord(edm({ places: [VLISSINGEN] }), ctx()).dropped).toBe('no-amsterdam-evidence');
    });
  });

  describe('the Amstel, the Noordzeekanaal and the Schinkel', () => {
    const amstelHints = [
      { type: 'wikidata', qid: 'Q185405', label: 'Amstel (rivier)' },
      { type: 'text', field: 'place-label', text: 'Amstel (rivier)' },
    ];

    it('give an area hint when the record is in the Atlas set', () => {
      const record = kept(edm({ sets: ['260239', '261184'], title: 'IJsvermaak', places: [NOORDZEEKANAAL, AMSTEL, SCHINKEL] }));
      expect(record.placeHints).toEqual([
        { type: 'wikidata', qid: 'Q119314', label: 'Noordzeekanaal' },
        { type: 'text', field: 'place-label', text: 'Noordzeekanaal' },
        ...amstelHints,
        { type: 'wikidata', qid: 'Q2039670', label: 'Schinkel' },
        { type: 'text', field: 'place-label', text: 'Schinkel' },
        { type: 'text', field: 'title', text: 'IJsvermaak' },
      ]);
    });

    it('give an area hint when the title names Amsterdam, and then count as a place in the city', () => {
      const title = 'Gezicht op de Amstel te Amsterdam';
      const result = normalizeRecord(edm({ title, places: [AMSTEL] }), ctx());
      expect(result.evidence).toEqual({ place: true, set: false, word: true });
      expect(result.record?.placeHints).toEqual([...amstelHints, { type: 'text', field: 'title', text: title }]);
      // also without a place list: the three are known by their place number
      expect(kept(edm({ title, places: [AMSTEL] }), {}).placeHints).toEqual([...amstelHints, { type: 'text', field: 'title', text: title }]);
    });

    it('give no hint when only the description names Amsterdam, and are no reason to drop the record', () => {
      const result = normalizeRecord(edm({ title: 'De Amstel', description: 'Gezicht op de Amstel vanuit het Amstelhotel te Amsterdam.', places: [AMSTEL] }), ctx());
      expect(result.evidence).toEqual({ place: false, set: false, word: true });
      expect(result.record?.placeHints).toEqual([{ type: 'text', field: 'title', text: 'De Amstel' }]);
      // people from Amsterdam somewhere along the river: the title does not name the city
      const elsewhere = kept(edm({ title: 'Amsterdamse schutters aan de Amstel bij Ouderkerk', places: [AMSTEL] }));
      expect(elsewhere.placeHints).toEqual([{ type: 'text', field: 'title', text: 'Amsterdamse schutters aan de Amstel bij Ouderkerk' }]);
    });

    it('are no evidence by themselves', () => {
      expect(normalizeRecord(edm({ title: 'Amstel bij Abcoude', places: [AMSTEL] }), ctx()).dropped).toBe('no-amsterdam-evidence');
      expect(normalizeRecord(edm({ title: 'Schepen aan de Schinkel', places: [SCHINKEL, CITY] }), ctx()).dropped).toBe('no-amsterdam-evidence');
    });

    it('give no hint next to a more exact place in the city: that place speaks for itself', () => {
      // The placement step ranks a link to an area above a street or building it reads from a
      // place label, so a water next to "Muiderpoort" would pull the picture off the gate.
      const gate = { id: '23022953', label: 'Muiderpoort', sameAs: [] };
      const result = normalizeRecord(edm({ title: 'Gezicht op Amsterdam', places: [AMSTEL, gate] }), ctx());
      expect(result.record?.placeHints).toEqual([
        { type: 'wikidata', qid: 'Q1976404', label: 'Muiderpoort' },
        { type: 'text', field: 'place-label', text: 'Muiderpoort' },
        { type: 'text', field: 'title', text: 'Gezicht op Amsterdam' },
      ]);
      expect(result.evidence).toEqual({ place: true, set: false, word: true });
      expect(result.water).toBeUndefined();
      // the same in the Atlas set, with the city itself and a place elsewhere next to it
      const many = kept(edm({ sets: ['261184'], title: 'Gezicht op de Amstel', places: [HAARLEM, AMSTEL, CITY, { id: '2306336', label: 'Herengracht', sameAs: [] }] }));
      expect(many.placeHints).toEqual([
        { type: 'text', field: 'place-label', text: 'Herengracht' },
        { type: 'text', field: 'title', text: 'Gezicht op de Amstel' },
      ]);
    });

    it('give no hint when the record names other places and none of them is in the city', () => {
      // The Atlas set also holds the villages around the city: this is the river at Ouderkerk.
      const ouderkerk = { id: '230212', label: 'Ouderkerk aan de Amstel', sameAs: [] };
      const village = normalizeRecord(edm({ sets: ['261184'], title: 'Gezicht op Ouderkerk aan de Amstel', places: [AMSTEL, ouderkerk] }), ctx());
      expect(village.record?.placeHints).toEqual([{ type: 'text', field: 'title', text: 'Gezicht op Ouderkerk aan de Amstel' }]);
      expect(village.evidence).toEqual({ place: false, set: true, word: false });
      expect(village.water).toBeUndefined();
      // a place the list does not know says as little for the city: a church in that village, the sea end of the canal
      const church = { id: '23031500', label: 'Amstelkerk (Ouderkerk aan de Amstel)', sameAs: [] };
      expect(kept(edm({ sets: ['261184'], title: 'Gezicht op de Amstelkerk', places: [AMSTEL, church] })).placeHints).toEqual([
        { type: 'text', field: 'title', text: 'Gezicht op de Amstelkerk' },
      ]);
      const sea = { id: '23031501', label: 'Noordzee', sameAs: [] };
      expect(kept(edm({ sets: ['261184'], title: 'Gezicht op de Noordzeesluizen', places: [NOORDZEEKANAAL, sea] })).placeHints).toEqual([
        { type: 'text', field: 'title', text: 'Gezicht op de Noordzeesluizen' },
      ]);
      // also when the title names Amsterdam; the record itself stays, a water is never a reason to drop it
      const title = 'Gezicht op Amsterdam vanaf de Amsteldijk in Nieuwer-Amstel';
      const fromOutside = normalizeRecord(edm({ title, places: [AMSTEL, { id: '2302261', label: 'Nieuwer-Amstel', sameAs: [] }] }), ctx());
      expect(fromOutside.record?.placeHints).toEqual([{ type: 'text', field: 'title', text: title }]);
      expect(fromOutside.evidence).toEqual({ place: false, set: false, word: true });
      expect(fromOutside.dropped).toBeUndefined();
    });

    it('give a hint when the only other depicted place is the city itself, also next to a place elsewhere', () => {
      const withCity = kept(edm({ sets: ['261184'], title: 'De Amstel', places: [AMSTEL, CITY] }));
      expect(withCity.placeHints).toEqual([...amstelHints, { type: 'text', field: 'title', text: 'De Amstel' }]);
      // citizens leave Amsterdam over the Amstel for another town
      const leaving = kept(edm({ sets: ['261184'], title: 'Uittocht van gewapende burgers', places: [AMSTEL, CITY, HAARLEM] }));
      expect(leaving.placeHints).toEqual([...amstelHints, { type: 'text', field: 'title', text: 'Uittocht van gewapende burgers' }]);
      // two waters and nothing else: each counts
      const two = kept(edm({ sets: ['261184'], title: 'Twee wateren', places: [AMSTEL, SCHINKEL] }));
      expect(two.placeHints.filter((h) => h.type === 'wikidata')).toHaveLength(2);
    });

    it('are also known under the second number the museum has for the Amstel and the Noordzeekanaal', () => {
      const record = kept(
        edm({ sets: ['261184'], title: 'Twee wateren', places: [{ id: '13047', label: 'Amstel (rivier)', sameAs: [] }, { id: '1301836', label: 'Noordzeekanaal', sameAs: [] }] }),
      );
      expect(record.placeHints.filter((h) => h.type === 'wikidata')).toEqual([
        { type: 'wikidata', qid: 'Q185405', label: 'Amstel (rivier)' },
        { type: 'wikidata', qid: 'Q119314', label: 'Noordzeekanaal' },
      ]);
    });
  });

  it('turns the links of a depicted place into hints and strips "(Amsterdam)" from its label', () => {
    const record = kept(
      edm({
        places: [
          {
            id: '2309864',
            label: 'Blauwhoofd (Amsterdam)',
            sameAs: ['https://adamlink.nl/geo/street/bolwerk-de-bogt-en-blaauwhoofd/8223', 'http://vocab.getty.edu/tgn/1'],
          },
          { id: '777', label: 'Paleis op de Dam (Amsterdam)', sameAs: ['https://adamlink.nl/geo/building/paleis-op-de-dam/12', 'https://www.wikidata.org/wiki/Q1056152'] },
          { id: '23029985', label: 'Amsterdam', sameAs: ['http://www.wikidata.org/entity/Q727'] },
        ],
      }),
    );
    expect(record.placeHints).toEqual([
      { type: 'adamlink-street', uri: 'https://adamlink.nl/geo/street/bolwerk-de-bogt-en-blaauwhoofd/8223' },
      { type: 'text', field: 'place-label', text: 'Blauwhoofd' },
      { type: 'wikidata', qid: 'Q1056152', label: 'Paleis op de Dam' },
      { type: 'adamlink-building', uri: 'https://adamlink.nl/geo/building/paleis-op-de-dam/12' },
      { type: 'text', field: 'place-label', text: 'Paleis op de Dam' },
      { type: 'text', field: 'title', text: 'Gezicht op een gracht' },
    ]);
  });

  it('adds the links the place list knows for a depicted place', () => {
    const record = kept(edm({ places: [{ id: '23022953', label: 'Muiderpoort', sameAs: [] }] }));
    expect(record.placeHints[0]).toEqual({ type: 'wikidata', qid: 'Q1976404', label: 'Muiderpoort' });
  });

  it('removes placeholder makers in both languages and keeps the latest year of death', () => {
    const record = kept(
      edm({
        sets: ['261184'],
        makers: [{ label: 'Anoniem' }, { label: 'Jan de Beijer', death: 1780 }, { label: 'onbekend' }, { label: 'unknown' }, { label: 'anonymous' }, { label: 'Pieter Schenk', death: 1711 }],
      }),
    );
    expect(record.makers).toEqual(['Jan de Beijer', 'Pieter Schenk']);
    expect(record.makerDeathYear).toBe(1780);
  });

  it('collapses line breaks in the title and leaves an empty description out', () => {
    const record = kept(edm({ sets: ['261184'], title: '  Gezicht op\n de  Dam ', description: '  ' }));
    expect(record.title).toBe('Gezicht op de Dam');
    expect('description' in record).toBe(false);
    expect(record.credit).toBe('Rijksmuseum');
  });

  it('is undated when the date says nothing', () => {
    const record = kept(edm({ sets: ['261184'], dateTexts: [] }));
    expect(record.yearFrom).toBeUndefined();
    expect(record.yearTo).toBeUndefined();
    expect('dateText' in record).toBe(false);
    // a range that ends before it begins (the museum has these) is no date; the wording is kept
    const reversed = kept(edm({ sets: ['261184'], dateTexts: ['1686 - 1610'] }));
    expect(reversed.yearFrom).toBeUndefined();
    expect(reversed.yearTo).toBeUndefined();
    expect(reversed.dateText).toBe('1686 - 1610');
  });

  it('fills width and height from the size list, as the print file will have them', () => {
    const sizes = (imageId: string) => (imageId === 'AbCdE' ? { width: 7240, height: 5200 } : undefined);
    const record = kept(edm({ sets: ['261184'] }), ctx({ sizes }));
    expect([record.width, record.height]).toEqual([7240, 5200]);
    const other = kept(edm({ sets: ['261184'], imageUrl: 'https://iiif.micr.io/ZzZzZ/full/max/0/default.jpg' }), ctx({ sizes }));
    expect(other.width).toBeUndefined();
    expect(other.height).toBeUndefined();
  });

  it('falls back to labels when there is no place list', () => {
    const noList: NormalizeContext = {};
    // outside the Atlas set only a label that names the city counts
    expect(normalizeRecord(edm({ places: [{ id: '23029730', label: 'De Westerbeer', sameAs: [] }] }), noList).dropped).toBe('no-amsterdam-evidence');
    expect(kept(edm({ places: [{ id: '2307396', label: 'Spui (Amsterdam)', sameAs: [] }] }), noList).placeHints[0]).toEqual({
      type: 'text',
      field: 'place-label',
      text: 'Spui',
    });
  });
});

describe('mentionsAmsterdam', () => {
  it('wants the whole word Amsterdam or Amsterdamse', () => {
    expect(mentionsAmsterdam('Gezicht op Amsterdam')).toBe(true);
    expect(mentionsAmsterdam('Amsterdamse schutters')).toBe(true);
    expect(mentionsAmsterdam('Het IJ bij Amsterdam, gezien vanuit Noord.')).toBe(true);
    expect(mentionsAmsterdam('Amsterdam-Noord')).toBe(true);
    expect(mentionsAmsterdam('Amsterdams Historisch Museum')).toBe(false);
    expect(mentionsAmsterdam('Amsterdammers op het ijs')).toBe(false);
    expect(mentionsAmsterdam('Rotterdam')).toBe(false);
    expect(mentionsAmsterdam(undefined)).toBe(false);
  });

  it('does not take New Amsterdam for the city', () => {
    expect(mentionsAmsterdam('Fort Nieuw-Amsterdam aan de Surinamerivier')).toBe(false);
    expect(mentionsAmsterdam('Gezicht op Nieuw Amsterdam')).toBe(false);
    expect(mentionsAmsterdam('View of New Amsterdam')).toBe(false);
    expect(mentionsAmsterdam('Nieuw-Amsterdam en Amsterdam')).toBe(true);
  });
});

describe('namesAmsterdam', () => {
  it('wants the name of the city itself, not a word made from it', () => {
    expect(namesAmsterdam('Gezicht op de Amstel te Amsterdam')).toBe(true);
    expect(namesAmsterdam('AMSTERDAM. De Amstel')).toBe(true);
    expect(namesAmsterdam('Amsterdam-Noord')).toBe(true);
    expect(namesAmsterdam('Amsterdamse schutters aan de Amstel bij Ouderkerk')).toBe(false);
    expect(namesAmsterdam('Amsterdammers op het ijs')).toBe(false);
    expect(namesAmsterdam('Fort Nieuw-Amsterdam aan de Surinamerivier')).toBe(false);
    expect(namesAmsterdam('Amsterdamse schutters trekken Amsterdam uit')).toBe(true);
    expect(namesAmsterdam('')).toBe(false);
    expect(namesAmsterdam(undefined)).toBe(false);
  });
});

describe('imageIdOf and printSize', () => {
  it('takes the image id from the full-size address only', () => {
    expect(imageIdOf('https://iiif.micr.io/gKjUJ/full/max/0/default.jpg')).toBe('gKjUJ');
    expect(imageIdOf('https://iiif.micr.io/gKjUJ/info.json')).toBeUndefined();
    expect(imageIdOf('https://iiif.micr.io/../x/full/max/0/default.jpg')).toBeUndefined();
    expect(imageIdOf('https://example.org/gKjUJ/full/max/0/default.jpg')).toBeUndefined();
    expect(imageIdOf(undefined)).toBeUndefined();
  });

  it('gives the size of the file the image server hands out: native up to 42.25 megapixels, smaller above', () => {
    expect(printSize(7240, 5200)).toEqual({ width: 7240, height: 5200 });
    expect(printSize(6500, 6500)).toEqual({ width: 6500, height: 6500 });
    // the two images measured in the data contract
    expect(printSize(11001, 8290)).toEqual({ width: 7487, height: 5642 });
    expect(printSize(10270, 7340)).toEqual({ width: 7688, height: 5495 });
  });
});

// ---------------------------------------------------------------------------------------------
// Places

const NT_SPUI = [
  '_:N1c2a <http://www.cidoc-crm.org/cidoc-crm/P2_has_type> <http://vocab.getty.edu/aat/300404670> .',
  '<https://id.rijksmuseum.nl/2307396> <https://linked.art/ns/terms/equivalent> <http://www.wikidata.org/entity/Q281703> .',
  '<https://data.rijksmuseum.nl/2307396> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://www.cidoc-crm.org/cidoc-crm/E33_Linguistic_Object> .',
  '<https://id.rijksmuseum.nl/2307396> <http://www.cidoc-crm.org/cidoc-crm/P1_is_identified_by> _:N1c2a .',
  '<https://id.rijksmuseum.nl/2307396> <http://www.cidoc-crm.org/cidoc-crm/P89_falls_within> <https://id.rijksmuseum.nl/23029985> .',
  '<http://www.wikidata.org/entity/Q281703> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://www.cidoc-crm.org/cidoc-crm/E53_Place> .',
  '_:N1c2a <http://www.cidoc-crm.org/cidoc-crm/P72_has_language> <http://vocab.getty.edu/aat/300388256> .',
  '_:N1c2a <http://www.cidoc-crm.org/cidoc-crm/P190_has_symbolic_content> "Spui" .',
  '<https://id.rijksmuseum.nl/2307396> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://www.cidoc-crm.org/cidoc-crm/E53_Place> .',
].join('\n');

const NT_AMSTERDAM = [
  '_:Ndf07 <http://www.cidoc-crm.org/cidoc-crm/P72_has_language> <http://vocab.getty.edu/aat/300388277> .',
  '<https://id.rijksmuseum.nl/23029985> <http://www.cidoc-crm.org/cidoc-crm/P89_falls_within> <https://id.rijksmuseum.nl/230140> .',
  '<https://id.rijksmuseum.nl/23029985> <http://www.cidoc-crm.org/cidoc-crm/P168_place_is_defined_by> "POINT(4.916667 52.3500)" .',
  '_:Ndf07 <http://www.cidoc-crm.org/cidoc-crm/P190_has_symbolic_content> "Amsterdam (en)" .',
  '<https://id.rijksmuseum.nl/23029985> <http://www.cidoc-crm.org/cidoc-crm/P1_is_identified_by> _:Ndf07 .',
  '<https://id.rijksmuseum.nl/23029985> <http://www.cidoc-crm.org/cidoc-crm/P1_is_identified_by> _:Nec1b .',
  '_:Nec1b <http://www.cidoc-crm.org/cidoc-crm/P190_has_symbolic_content> "Amsterdam" .',
  '<https://id.rijksmuseum.nl/23029985> <https://linked.art/ns/terms/equivalent> <http://vocab.getty.edu/tgn/7006952> .',
  '<https://id.rijksmuseum.nl/23029985> <https://linked.art/ns/terms/equivalent> <http://www.wikidata.org/entity/Q727> .',
  '_:Nec1b <http://www.cidoc-crm.org/cidoc-crm/P72_has_language> <http://vocab.getty.edu/aat/300388256> .',
  '<https://id.rijksmuseum.nl/230140> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://www.cidoc-crm.org/cidoc-crm/E53_Place> .',
].join('\n');

const NT_LIBRARY = [
  '<https://id.rijksmuseum.nl/330133763> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://schema.org/Place> .',
  '<https://id.rijksmuseum.nl/330134050> <http://schema.org/sameAs> <http://vocab.getty.edu/tgn/7012412> .',
  '<https://id.rijksmuseum.nl/330134050> <http://schema.org/containedInPlace> <https://id.rijksmuseum.nl/330133763> .',
  '<https://id.rijksmuseum.nl/330134050> <http://schema.org/containsPlace> <https://id.rijksmuseum.nl/330136094> .',
  '<https://id.rijksmuseum.nl/330134050> <http://schema.org/name> "Breisgau"@nl .',
].join('\n');

/** A tar archive with plain files, as `tar` writes them (ustar header, blocks of 512 bytes). */
function makeTar(entries: { name: string; data: string; type?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data, 'utf8');
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100, 'utf8');
    header.write('0000644\0', 100, 'ascii');
    header.write('0001750\0', 108, 'ascii');
    header.write('0001750\0', 116, 'ascii');
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
    header.write('14712345670\0', 136, 'ascii');
    header.write('        ', 148, 'ascii');
    header.write(entry.type ?? '0', 156, 'ascii');
    header.write('ustar\0' + '00', 257, 'ascii');
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

describe('placeFromTriples', () => {
  it('reads label, parent and links of a place', () => {
    expect(placeFromTriples('2307396', NT_SPUI)).toEqual({
      label: 'Spui',
      parents: ['23029985'],
      sameAs: ['http://www.wikidata.org/entity/Q281703'],
    });
  });

  it('prefers the Dutch name and reads the point, longitude first', () => {
    expect(placeFromTriples('23029985', NT_AMSTERDAM)).toEqual({
      label: 'Amsterdam',
      parents: ['230140'],
      sameAs: ['http://vocab.getty.edu/tgn/7006952', 'http://www.wikidata.org/entity/Q727'],
      point: [4.916667, 52.35],
    });
  });

  it('reads the other shape in the archive (library places)', () => {
    expect(placeFromTriples('330134050', NT_LIBRARY)).toEqual({
      label: 'Breisgau',
      parents: ['330133763'],
      sameAs: ['http://vocab.getty.edu/tgn/7012412'],
    });
  });
});

describe('isInAmsterdam', () => {
  it('follows the parents up to the city, any number of levels', () => {
    expect(isInAmsterdam({ id: '23029730', label: 'De Westerbeer' }, PLACES)).toBe(true);
    expect(isInAmsterdam({ id: '1301712', label: 'Gouden Bocht' }, PLACES)).toBe(true);
    expect(isInAmsterdam({ id: '230211', label: 'Amstel (rivier)' }, PLACES)).toBe(false);
    expect(isInAmsterdam({ id: '230134', label: 'Haarlem' }, PLACES)).toBe(false);
  });

  it('does not count the city as a place in the city', () => {
    expect(isInAmsterdam({ id: '23029985', label: 'Amsterdam' }, PLACES)).toBe(false);
    expect(isInAmsterdam({ id: '23029985', label: 'Amsterdam' }, undefined)).toBe(false);
    // not even when a damaged list makes the city its own parent
    const own = new Map<string, RijksPlace>([['23029985', { label: 'Amsterdam', parents: ['23029985'], sameAs: [] }]]);
    expect(isInAmsterdam({ id: '23029985', label: 'Amsterdam' }, own)).toBe(false);
  });

  it('accepts a label that names the city when the parents do not lead there or are unknown', () => {
    expect(isInAmsterdam({ id: '23031103', label: 'Koestraat (Amsterdam)' }, PLACES)).toBe(true);
    expect(isInAmsterdam({ id: '23031126', label: 'Westergasfabriek' }, PLACES)).toBe(false);
    expect(isInAmsterdam({ id: '23031220', label: 'Sint-Annakerk (Amsterdam)' }, undefined)).toBe(true);
    expect(isInAmsterdam({ id: '1', label: 'Amstelkerk (Ouderkerk aan de Amstel)' }, undefined)).toBe(false);
  });

  it('ends on a circle of parents', () => {
    const circle = new Map<string, RijksPlace>([
      ['1', { label: 'A', parents: ['2'], sameAs: [] }],
      ['2', { label: 'B', parents: ['1'], sameAs: [] }],
    ]);
    expect(isInAmsterdam({ id: '1', label: 'A' }, circle)).toBe(false);
  });

  it('finds the city through a second parent', () => {
    const two = new Map<string, RijksPlace>([['9', { label: 'Sloterdijk', parents: ['230140', '23029985'], sameAs: [] }]]);
    expect(isInAmsterdam({ id: '9', label: 'Sloterdijk' }, two)).toBe(true);
  });
});

describe('liesElsewhere', () => {
  it('is true for a place the list puts somewhere else, at any depth', () => {
    expect(liesElsewhere(HAARLEM, PLACES)).toBe(true);
    expect(liesElsewhere(VLISSINGEN, PLACES)).toBe(true);
    expect(liesElsewhere(MAURITSHUIS, PLACES)).toBe(true);
  });

  it('is false for the city, places in it, regions around it and the three waters', () => {
    expect(liesElsewhere(CITY, PLACES)).toBe(false);
    expect(liesElsewhere({ id: '1301712', label: 'Gouden Bocht' }, PLACES)).toBe(false);
    expect(liesElsewhere({ id: '230140', label: 'Noord-Holland' }, PLACES)).toBe(false);
    expect(liesElsewhere({ id: '2301', label: 'Nederland' }, PLACES)).toBe(false);
    expect(liesElsewhere({ id: '23026', label: 'Europa' }, PLACES)).toBe(false);
    for (const water of [AMSTEL, NOORDZEEKANAAL, SCHINKEL]) expect(liesElsewhere(water, PLACES)).toBe(false);
    // a label that names the city wins over the list, as it does for "in Amsterdam"
    expect(liesElsewhere({ id: '230134', label: 'Haarlemmerpoort (Amsterdam)' }, PLACES)).toBe(false);
  });

  it('is false when the list does not say where the place is', () => {
    expect(liesElsewhere({ id: '23031126', label: 'Westergasfabriek' }, PLACES)).toBe(false);
    expect(liesElsewhere({ id: '23029884', label: 'Sanquin' }, PLACES)).toBe(false);
    expect(liesElsewhere(HAARLEM, undefined)).toBe(false);
    // parents that run in a circle never say where the place is
    const circle = new Map(PLACES).set('1', { label: 'A', parents: ['2'], sameAs: [] }).set('2', { label: 'B', parents: ['1'], sameAs: [] });
    expect(liesElsewhere({ id: '1', label: 'A' }, circle)).toBe(false);
    // a place whose parent is not in the list, also when a second parent is
    expect(liesElsewhere({ id: '3', label: 'C' }, new Map(PLACES).set('3', { label: 'C', parents: ['4'], sameAs: [] }))).toBe(false);
    expect(liesElsewhere({ id: '3', label: 'C' }, new Map(PLACES).set('3', { label: 'C', parents: ['230134', '4'], sameAs: [] }))).toBe(false);
    // the list has the city, but not the province above it: it cannot tell what lies around the city
    const cut = new Map(PLACES);
    cut.delete('230140');
    expect(liesElsewhere(VLISSINGEN, cut)).toBe(false);
  });
});

describe('readTarGz and buildPlaces', () => {
  it('reads the files of a gzipped tar archive in order, with content longer than one block', async () => {
    const long = 'x'.repeat(1300);
    const path = join(dir, 'a.tar.gz');
    writeFileSync(
      path,
      gzipSync(
        makeTar([
          { name: 'folder/', data: '', type: '5' },
          { name: '2307396', data: NT_SPUI },
          { name: 'folder/long', data: long },
          { name: 'empty', data: '' },
        ]),
      ),
    );
    const seen: { name: string; text: string }[] = [];
    for await (const entry of readTarGz(path)) seen.push({ name: entry.name, text: entry.data.toString('utf8') });
    expect(seen).toEqual([
      { name: '2307396', text: NT_SPUI },
      { name: 'folder/long', text: long },
      { name: 'empty', text: '' },
    ]);
  });

  it('fails on an archive that is cut off', async () => {
    const whole = gzipSync(makeTar([{ name: '2307396', data: NT_SPUI }, { name: '23029985', data: NT_AMSTERDAM }]), { level: 0 });
    const path = join(dir, 'cut.tar.gz');
    writeFileSync(path, whole.subarray(0, whole.length - 1500));
    const read = async (): Promise<number> => {
      let n = 0;
      for await (const _ of readTarGz(path)) n++;
      return n;
    };
    await expect(read()).rejects.toThrow();
  });

  it('builds the place list from the archive, one file per place', async () => {
    const path = join(dir, 'place.tar.gz');
    writeFileSync(path, gzipSync(makeTar([{ name: '2307396', data: NT_SPUI }, { name: '23029985', data: NT_AMSTERDAM }, { name: '330134050', data: NT_LIBRARY }])));
    const places = await buildPlaces(path);
    expect([...places.keys()]).toEqual(['2307396', '23029985', '330134050']);
    expect(places.get('2307396')?.parents).toEqual(['23029985']);
    expect(isInAmsterdam({ id: '2307396', label: 'Spui' }, places)).toBe(true);
    expect(isInAmsterdam({ id: '330134050', label: 'Breisgau' }, places)).toBe(false);
  });
});

describe('placeFromLinkedArt, placeArchiveLink, loadPlaces', () => {
  const SPUI_RECORD = {
    '@context': 'https://linked.art/ns/v1/linked-art.json',
    id: 'https://id.rijksmuseum.nl/2307396',
    type: 'Place',
    equivalent: [{ id: 'http://www.wikidata.org/entity/Q281703', type: 'Place' }],
    identified_by: [
      { type: 'Name', content: 'Spui (Amsterdam)', language: [{ id: 'http://vocab.getty.edu/aat/300388256', type: 'Language' }] },
    ],
    part_of: [{ id: 'https://id.rijksmuseum.nl/23029985', type: 'Place' }],
    defined_by: 'POINT(4.889 52.3689)',
  };

  it('reads a place from the museum\'s own record of it', () => {
    expect(placeFromLinkedArt(SPUI_RECORD)).toEqual({
      label: 'Spui (Amsterdam)',
      parents: ['23029985'],
      sameAs: ['http://www.wikidata.org/entity/Q281703'],
      point: [4.889, 52.3689],
    });
    expect(placeFromLinkedArt({ type: 'Person', identified_by: [] })).toBeUndefined();
    expect(placeFromLinkedArt('Not found')).toBeUndefined();
  });

  it('asks only for places the list does not have, then for their parents, and keeps each answer', async () => {
    const places = new Map<string, RijksPlace>([['23029985', { label: 'Amsterdam', parents: ['230140'], sameAs: [] }]]);
    const answers: Record<string, unknown> = {
      '23031126': { type: 'Place', identified_by: [{ type: 'Name', content: 'Westergasfabriek' }], part_of: [{ id: 'https://id.rijksmuseum.nl/23031999' }] },
      '23031999': { type: 'Place', identified_by: [{ type: 'Name', content: 'Westerpark' }], part_of: [{ id: 'https://id.rijksmuseum.nl/23029985' }] },
    };
    const f = fakeFetch((url) => {
      const id = url.split('/').pop() as string;
      return answers[id] ? new Response(JSON.stringify(answers[id]), { status: 200 }) : new Response('Bad request', { status: 404 });
    });
    const recordDir = join(dir, 'place');
    const first = await resolveMissingPlaces(['23031126', '23029985', '23031126', '999', 'x/../y'], places, { recordDir, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls.map((c) => c.url)).toEqual([
      'https://data.rijksmuseum.nl/23031126',
      'https://data.rijksmuseum.nl/999',
      'https://data.rijksmuseum.nl/23031999',
    ]);
    expect(first).toEqual({ asked: 3, added: 2, unknown: 1 });
    expect(isInAmsterdam({ id: '23031126', label: 'Westergasfabriek' }, places)).toBe(true);

    const again = new Map<string, RijksPlace>([['23029985', { label: 'Amsterdam', parents: ['230140'], sameAs: [] }]]);
    const second = await resolveMissingPlaces(['23031126', '999'], again, { recordDir, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls).toHaveLength(3); // everything comes from the saved answers
    expect(second).toEqual({ asked: 0, added: 2, unknown: 1 });
  });

  it('takes "400 Bad Request" as the answer for a number the museum does not know, remembers it and goes on', async () => {
    const amsterdam = (): Map<string, RijksPlace> => new Map([['23029985', { label: 'Amsterdam', parents: ['230140'], sameAs: [] }]]);
    const westergasfabriek = { type: 'Place', identified_by: [{ type: 'Name', content: 'Westergasfabriek' }], part_of: [{ id: 'https://id.rijksmuseum.nl/23029985' }] };
    const f = fakeFetch((url) =>
      url.endsWith('/23031126') ? new Response(JSON.stringify(westergasfabriek), { status: 200 }) : new Response('{"detail":"Bad Request"}', { status: 400 }),
    );
    const recordDir = join(dir, 'place');
    const places = amsterdam();
    const first = await resolveMissingPlaces(['999', '23031126'], places, { recordDir, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls.map((c) => c.url)).toEqual(['https://data.rijksmuseum.nl/999', 'https://data.rijksmuseum.nl/23031126']);
    expect(first).toEqual({ asked: 2, added: 1, unknown: 1 });
    expect(places.has('999')).toBe(false);
    expect(isInAmsterdam({ id: '23031126', label: 'Westergasfabriek' }, places)).toBe(true);

    const second = await resolveMissingPlaces(['999', '23031126'], amsterdam(), { recordDir, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls).toHaveLength(2); // the unknown number is not asked for again
    expect(second).toEqual({ asked: 0, added: 1, unknown: 1 });
  });

  it('stops when the museum refuses the request', async () => {
    const places = new Map<string, RijksPlace>();
    const f = fakeFetch(() => new Response('Forbidden', { status: 403 }));
    await expect(resolveMissingPlaces(['999', '998'], places, { recordDir: join(dir, 'place'), fetchImpl: f.impl, sleepImpl: noSleep })).rejects.toThrow(/403/);
    expect(f.calls).toHaveLength(1);
    expect(existsSync(join(dir, 'place', '999.json.404'))).toBe(false);
  });

  it('finds the link to the place archive on the saved page about the archives', () => {
    const page = [
      'person.tar.gz [https://files.example.net/data-dumps/2024-11-07/person.tar.gz?se=2028&sig=abc%3D] | 181.379 | Library | Persons. | ',
      'place.tar.gz [https://files.example.net/data-dumps/2024-11-07/place.tar.gz?se=2028-10-21T14%3A43Z&sp=r&sig=ueE%2FTB%3D] | 37.101 | Shared | Places. | ',
    ].join('\n');
    expect(placeArchiveLink(page)).toBe('https://files.example.net/data-dumps/2024-11-07/place.tar.gz?se=2028-10-21T14%3A43Z&sp=r&sig=ueE%2FTB%3D');
    expect(placeArchiveLink('nothing here')).toBeUndefined();
  });

  it('loads the place list from its file, and nothing when there is no file', () => {
    expect(loadPlaces(join(dir, 'places.json'))).toBeUndefined();
    writeFileSync(join(dir, 'places.json'), JSON.stringify({ '2307396': { label: 'Spui', parents: ['23029985'], sameAs: [] } }));
    const places = loadPlaces(join(dir, 'places.json'));
    expect(places?.get('2307396')).toEqual({ label: 'Spui', parents: ['23029985'], sameAs: [] });
  });
});

// ---------------------------------------------------------------------------------------------
// Street and building links from the Adamlink copy

const KALVERSTRAAT = 'https://adamlink.nl/geo/street/kalverstraat/2269';
const NIEUWE_KERK = 'https://adamlink.nl/geo/building/nieuwe-kerk/1222';
const rma = (over: Partial<RmaRecord> = {}): RmaRecord => ({
  handle: 'http://hdl.handle.net/10934/RM0001.COLLECT.10070',
  titles: ['De boekhandel en het loterijkantoor van Jan de Groot in de Kalverstraat in Amsterdam'],
  yearFrom: 1779,
  yearTo: 1779,
  links: [KALVERSTRAAT],
  ...over,
});

describe('matchRmaRecords', () => {
  it('links a museum record with the same title and fitting years', () => {
    const { links, stats } = matchRmaRecords(
      [
        { id: 'a', title: 'De boekhandel en het loterijkantoor van Jan de Groot in de Kalverstraat in Amsterdam', yearFrom: 1779, yearTo: 1779 },
        { id: 'b', title: 'Iets anders', yearFrom: 1779, yearTo: 1779 },
      ],
      [rma()],
    );
    expect([...links]).toEqual([['a', [KALVERSTRAAT]]]);
    expect(stats).toEqual({ sameTitle: 1, matched: 1, yearsDiffer: 0, ambiguous: 0, tooMany: 0 });
  });

  it('compares titles without case and punctuation, and knows every title of a linked record', () => {
    const list = [rma({ titles: ['Gezicht op de Dam, Amsterdam.', 'De Dam'] })];
    expect(matchRmaRecords([{ id: 'a', title: 'gezicht op de  Dam Amsterdam', yearFrom: 1779, yearTo: 1779 }], list).links.has('a')).toBe(true);
    expect(matchRmaRecords([{ id: 'a', title: 'De Dam', yearFrom: 1779, yearTo: 1779 }], list).links.has('a')).toBe(true);
    expect(matchRmaRecords([{ id: 'a', title: 'De Dam in de winter', yearFrom: 1779, yearTo: 1779 }], list).links.has('a')).toBe(false);
  });

  it('wants the years of the linked record inside the years of the museum record', () => {
    const title = rma().titles[0];
    const match = (yearFrom?: number, yearTo?: number) => matchRmaRecords([{ id: 'a', title, yearFrom, yearTo }], [rma()]);
    expect(match(1774, 1784).links.has('a')).toBe(true); // "ca. 1779"
    expect(match(1900, 1900).links.has('a')).toBe(false);
    expect(match(1780, 1790).stats).toMatchObject({ sameTitle: 1, matched: 0, yearsDiffer: 1 });
    expect(match(undefined, undefined).links.has('a')).toBe(false);
    expect(matchRmaRecords([{ id: 'a', title, yearFrom: 1779, yearTo: 1779 }], [rma({ yearFrom: undefined, yearTo: undefined })]).links.size).toBe(0);
  });

  it('gives no link when linked records with that title point at different places', () => {
    const title = 'Gezicht op Amsterdam';
    const two = [rma({ titles: [title] }), rma({ handle: 'h2', titles: [title], links: [NIEUWE_KERK] })];
    const result = matchRmaRecords([{ id: 'a', title, yearFrom: 1779, yearTo: 1779 }], two);
    expect(result.links.size).toBe(0);
    expect(result.stats.ambiguous).toBe(1);
    // the same places on both: no doubt
    const same = [rma({ titles: [title] }), rma({ handle: 'h2', titles: [title] })];
    expect(matchRmaRecords([{ id: 'a', title, yearFrom: 1779, yearTo: 1779 }], same).links.get('a')).toEqual([KALVERSTRAAT]);
  });

  it('gives no link when more museum records carry the title than linked records', () => {
    const title = 'Stadsgezicht';
    const three = ['a', 'b', 'c'].map((id) => ({ id, title, yearFrom: 1779, yearTo: 1779 }));
    const one = matchRmaRecords(three, [rma({ titles: [title] })]);
    expect(one.links.size).toBe(0);
    expect(one.stats).toMatchObject({ sameTitle: 3, matched: 0, tooMany: 3 });
    const enough = matchRmaRecords(three, [rma({ titles: [title] }), rma({ handle: 'h2', titles: [title] }), rma({ handle: 'h3', titles: [title] })]);
    expect([...enough.links.keys()]).toEqual(['a', 'b', 'c']);
  });
});

describe('parseRmaRecords', () => {
  it('reads the list the Adamlink stage writes and leaves out what is not usable', () => {
    const parsed = parseRmaRecords([
      { handle: 'h1', titles: ['De Dam'], yearFrom: 1840, yearTo: 1845, links: [NIEUWE_KERK, 'https://example.org/elsewhere'] },
      { handle: 'h2', titles: [], links: [KALVERSTRAAT] },
      { handle: 'h3', titles: ['Zonder plaats'], links: [] },
      { titles: ['Zonder adres'], links: [KALVERSTRAAT] },
      'nonsense',
    ]);
    expect(parsed).toEqual([{ handle: 'h1', titles: ['De Dam'], yearFrom: 1840, yearTo: 1845, links: [NIEUWE_KERK] }]);
    expect(parseRmaRecords({ h1: [NIEUWE_KERK] })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Harvest

interface Call { url: string; headers: Record<string, string> }

function fakeFetch(handler: (url: string, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return handler(url, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

const noSleep = async (): Promise<void> => {};
const xml = (body: string, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { 'content-type': 'text/xml; charset=utf-8', ...headers } });

const TOKEN = resumptionTokenOf(PAGE_1) as string;
const TOKEN_URL = `https://data.rijksmuseum.nl/oai?verb=ListRecords&resumptionToken=${encodeURIComponent(TOKEN)}`;
const readState = (d: string): unknown => JSON.parse(readFileSync(join(d, 'state.json'), 'utf8'));
const pageFiles = (d: string): string[] => readdirSync(d).filter((f) => f.startsWith('p')).sort();

describe('harvestOai', () => {
  it('walks a set from the first page to the last and saves every page with the state', async () => {
    const f = fakeFetch((_url, n) => xml(n === 1 ? PAGE_1 : CASES));
    const state = await harvestOai(dir, { set: '261184', fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls.map((c) => c.url)).toEqual(['https://data.rijksmuseum.nl/oai?verb=ListRecords&metadataPrefix=edm&set=261184', TOKEN_URL]);
    expect(f.calls[0].headers['User-Agent']).toBe('photo-map-prototype/0.1 (data check script)');
    expect(state).toEqual({ next: null, pages: 2, done: true });
    expect(readState(dir)).toEqual({ next: null, pages: 2, done: true });
    expect(pageFiles(dir)).toEqual(['p00001.xml.gz', 'p00002.xml.gz']);
    expect(gunzipSync(readFileSync(join(dir, 'p00001.xml.gz'))).toString('utf8')).toBe(PAGE_1);
    expect(gunzipSync(readFileSync(join(dir, 'p00002.xml.gz'))).toString('utf8')).toBe(CASES);
  });

  it('asks for the whole collection when no set is named', async () => {
    const f = fakeFetch(() => xml(CASES));
    await harvestOai(dir, { fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls.map((c) => c.url)).toEqual(['https://data.rijksmuseum.nl/oai?verb=ListRecords&metadataPrefix=edm']);
  });

  it('goes on at the saved token after an interruption: no gap, no page twice', async () => {
    // the layout the harvest that ran before left behind: 7 pages done, the 8th half written
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ next: TOKEN_URL, pages: 7, done: false }));
    writeFileSync(join(dir, 'p00008.xml.gz'), 'half a file');
    const f = fakeFetch(() => xml(CASES));
    const state = await harvestOai(dir, { set: '261184', fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls.map((c) => c.url)).toEqual([TOKEN_URL]);
    expect(state).toEqual({ next: null, pages: 8, done: true });
    expect(pageFiles(dir)).toEqual(['p00008.xml.gz']);
    expect(gunzipSync(readFileSync(join(dir, 'p00008.xml.gz'))).toString('utf8')).toBe(CASES);
  });

  it('stops after the asked number of pages and can be started again', async () => {
    const f = fakeFetch((_url, n) => xml(n === 1 ? PAGE_1 : CASES));
    const first = await harvestOai(dir, { set: '261184', maxPages: 1, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(first).toEqual({ next: TOKEN_URL, pages: 1, done: false });
    const second = await harvestOai(dir, { set: '261184', maxPages: 1, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(second).toEqual({ next: null, pages: 2, done: true });
    expect(f.calls.map((c) => c.url)).toEqual(['https://data.rijksmuseum.nl/oai?verb=ListRecords&metadataPrefix=edm&set=261184', TOKEN_URL]);
  });

  it('sends no request when the harvest is done', async () => {
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ next: null, pages: 371, done: true }));
    const f = fakeFetch(() => xml(CASES));
    expect(await harvestOai(dir, { set: '261184', fetchImpl: f.impl, sleepImpl: noSleep })).toEqual({ next: null, pages: 371, done: true });
    expect(f.calls).toHaveLength(0);
  });

  it('saves nothing when the answer is an OAI-PMH error (HTTP 200)', async () => {
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ next: TOKEN_URL, pages: 3, done: false }));
    const error =
      '<?xml version="1.0"?><OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/"><error code="badResumptionToken">The token is not valid</error></OAI-PMH>';
    const f = fakeFetch(() => xml(error));
    await expect(harvestOai(dir, { fetchImpl: f.impl, sleepImpl: noSleep })).rejects.toThrow(/badResumptionToken/);
    expect(f.calls).toHaveLength(1);
    expect(pageFiles(dir)).toEqual([]);
    expect(readState(dir)).toEqual({ next: TOKEN_URL, pages: 3, done: false });
  });

  it('saves nothing when the answer is cut off', async () => {
    const f = fakeFetch(() => xml(PAGE_1.slice(0, PAGE_1.length - 400)));
    await expect(harvestOai(dir, { set: '261184', fetchImpl: f.impl, sleepImpl: noSleep })).rejects.toThrow(/not complete/);
    expect(existsSync(join(dir, 'state.json'))).toBe(false);
    expect(pageFiles(dir)).toEqual([]);
  });

  it('waits as long as the host asks and repeats the same request', async () => {
    const sleeps: number[] = [];
    const f = fakeFetch((_url, n) => (n === 1 ? xml('slow down', 429, { 'retry-after': '7' }) : xml(CASES)));
    const state = await harvestOai(dir, { set: '261184', fetchImpl: f.impl, sleepImpl: async (ms) => { sleeps.push(ms); } });
    expect(f.calls.map((c) => c.url)).toEqual([
      'https://data.rijksmuseum.nl/oai?verb=ListRecords&metadataPrefix=edm&set=261184',
      'https://data.rijksmuseum.nl/oai?verb=ListRecords&metadataPrefix=edm&set=261184',
    ]);
    expect(sleeps).toContain(7000);
    expect(state.pages).toBe(1);
    expect(pageFiles(dir)).toEqual(['p00001.xml.gz']);
  });
});

describe('completePages', () => {
  it('lists only the pages the state counts as complete', () => {
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ next: TOKEN_URL, pages: 2, done: false }));
    for (const n of [1, 2, 3]) writeFileSync(join(dir, `p0000${n}.xml.gz`), gzipSync(CASES));
    expect(completePages(dir)).toEqual([join(dir, 'p00001.xml.gz'), join(dir, 'p00002.xml.gz')]);
  });

  it('is empty for a folder without state, and fails when a counted page is missing', () => {
    expect(completePages(dir)).toEqual([]);
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ next: null, pages: 2, done: true }));
    writeFileSync(join(dir, 'p00001.xml.gz'), gzipSync(CASES));
    expect(() => completePages(dir)).toThrow(/p00002/);
  });
});

// ---------------------------------------------------------------------------------------------
// Pixel sizes

const info = (imageId: string, width: number, height: number): string =>
  JSON.stringify({ '@context': 'http://iiif.io/api/image/3/context.json', id: `https://iiif.micr.io/${imageId}`, type: 'ImageService3', width, height, maxArea: 20250000 });

describe('fetchSizes and readInfoSize', () => {
  it('asks once per image, keeps the answer per file and does not ask again', async () => {
    const infoDir = join(dir, 'info');
    const f = fakeFetch((url) => (url.includes('/gKjUJ/') ? xml(info('gKjUJ', 7240, 5200)) : xml(info('NrJmB', 3000, 2000))));
    const first = await fetchSizes(['gKjUJ', 'NrJmB', 'gKjUJ'], { infoDir, reuseDir: null, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls.map((c) => c.url)).toEqual(['https://iiif.micr.io/gKjUJ/info.json', 'https://iiif.micr.io/NrJmB/info.json']);
    expect(first).toMatchObject({ wanted: 2, fetched: 2, cached: 0, reused: 0, missing: 0, failed: 0 });
    expect(readInfoSize('gKjUJ', [infoDir])).toEqual({ width: 7240, height: 5200 });

    const second = await fetchSizes(['gKjUJ', 'NrJmB'], { infoDir, reuseDir: null, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls).toHaveLength(2);
    expect(second).toMatchObject({ wanted: 2, fetched: 0, cached: 2 });
  });

  it('copies a file an earlier download left behind instead of asking', async () => {
    const infoDir = join(dir, 'info');
    const reuseDir = join(dir, 'scout-info');
    mkdirSync(reuseDir);
    writeFileSync(join(reuseDir, 'gKjUJ.json'), info('gKjUJ', 7240, 5200));
    const f = fakeFetch(() => xml(info('NrJmB', 3000, 2000)));
    const result = await fetchSizes(['gKjUJ', 'NrJmB'], { infoDir, reuseDir, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls.map((c) => c.url)).toEqual(['https://iiif.micr.io/NrJmB/info.json']);
    expect(result).toMatchObject({ wanted: 2, fetched: 1, reused: 1 });
    expect(readInfoSize('gKjUJ', [infoDir])).toEqual({ width: 7240, height: 5200 });
  });

  it('remembers an image the server does not know and stops at the asked number of requests', async () => {
    const infoDir = join(dir, 'info');
    const f = fakeFetch((url) => (url.includes('/aaaaa/') ? new Response('Not found', { status: 404 }) : xml(info('bbbbb', 10, 10))));
    const first = await fetchSizes(['aaaaa', 'bbbbb', 'ccccc'], { infoDir, reuseDir: null, maxRequests: 2, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(first).toMatchObject({ wanted: 3, fetched: 1, missing: 1, left: 1 });
    expect(f.calls).toHaveLength(2);
    const second = await fetchSizes(['aaaaa', 'bbbbb'], { infoDir, reuseDir: null, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls).toHaveLength(2);
    expect(second).toMatchObject({ missing: 1, cached: 1, fetched: 0 });
    expect(readInfoSize('aaaaa', [infoDir])).toBeUndefined();
  });

  it('does not keep an answer that is not a size', async () => {
    const infoDir = join(dir, 'info');
    const f = fakeFetch(() => xml('<html>maintenance</html>'));
    const result = await fetchSizes(['gKjUJ'], { infoDir, reuseDir: null, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(result).toMatchObject({ fetched: 0, failed: 1 });
    expect(existsSync(join(infoDir, 'gKjUJ.json'))).toBe(false);
  });

  it('never asks for something that is not an image id', async () => {
    const f = fakeFetch(() => xml(info('x', 1, 1)));
    const result = await fetchSizes(['../../etc', 'a/b', ''], { infoDir: join(dir, 'info'), reuseDir: null, fetchImpl: f.impl, sleepImpl: noSleep });
    expect(f.calls).toHaveLength(0);
    expect(result.wanted).toBe(0);
  });

  it('reads a size only from a file that is about that image', () => {
    mkdirSync(join(dir, 'a'));
    mkdirSync(join(dir, 'b'));
    writeFileSync(join(dir, 'a', 'gKjUJ.json'), info('GKJUJ', 100, 100)); // another image under a name that differs only in case
    writeFileSync(join(dir, 'b', 'gKjUJ.json'), info('gKjUJ', 7240, 5200));
    writeFileSync(join(dir, 'a', 'NrJmB.json'), '{"id":"https://iiif.micr.io/NrJmB","width":"wide"}');
    expect(readInfoSize('gKjUJ', [join(dir, 'a')])).toBeUndefined();
    expect(readInfoSize('gKjUJ', [join(dir, 'a'), join(dir, 'b')])).toEqual({ width: 7240, height: 5200 });
    expect(readInfoSize('NrJmB', [join(dir, 'a')])).toBeUndefined();
    expect(readInfoSize('zzzzz', [join(dir, 'a')])).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// The normalize stage on folders of pages

describe('normalizeHarvests', () => {
  const harvestDir = (name: string, pages: string[], counted = pages.length): string => {
    const d = join(dir, 'oai', name);
    mkdirSync(d, { recursive: true });
    pages.forEach((page, i) => writeFileSync(join(d, `p${String(i + 1).padStart(5, '0')}.xml.gz`), gzipSync(page)));
    writeFileSync(join(d, 'state.json'), JSON.stringify({ next: counted < pages.length ? TOKEN_URL : null, pages: counted, done: counted >= pages.length }));
    return d;
  };

  it('writes the kept records and counts what it saw', async () => {
    const out = join(dir, 'records', 'rijksmuseum.jsonl.gz');
    const stats = await normalizeHarvests({ dirs: [harvestDir('atlas-edm', [PAGE_1, CASES])], out, ctx: ctx() });

    const records: ImageRecord[] = [];
    for await (const r of readJsonl<ImageRecord>(out)) records.push(r);
    expect(records.map((r) => r.id)).toEqual(['rijksmuseum:200100872', 'rijksmuseum:200100875', 'rijksmuseum:200897853', 'rijksmuseum:200858372']);
    expect(records.map((r) => r.kind)).toEqual(['drawing', 'drawing', 'photo', 'map']);

    expect(stats.pages).toBe(2);
    expect(stats.all).toMatchObject({
      records: 6,
      deleted: 1,
      live: 5,
      withImage: 5,
      withImagePublicDomain: 4,
      withImageCc0: 0,
      withImageInCopyright: 1,
      withImageOtherRights: 0,
      notAPicture: 1,
      noAmsterdamEvidence: 0,
      placesElsewhere: 0,
      kept: 4,
      keptOpen: 3,
      keptCc0: 0,
      keptWithWater: 0,
      keptByKind: { drawing: 2, photo: 1, map: 1 },
      keptDated: 4,
      keptWithPlaceInAmsterdam: 4, // the city itself counted
      keptWithSpecificPlace: 3,
      keptDistinctImages: 4,
    });
    expect(stats.atlasSet.kept).toBe(4);
    expect(stats.all.keptByEvidence).toEqual({ place: 3, set: 4, word: 2 });
  });

  it('counts CC0 images as open, and asks for their pixel size', async () => {
    // the photo of the cases page, with the museum's own dedication in place of "in copyright"
    const cc0Page = CASES.replace('"http://rightsstatements.org/vocab/InC/1.0/"', '"http://creativecommons.org/publicdomain/zero/1.0/"');
    const atlas = harvestDir('atlas-edm', [PAGE_1, cc0Page]);
    const stats = await normalizeHarvests({ dirs: [atlas], out: join(dir, 'records', 'rijksmuseum.jsonl.gz'), ctx: ctx() });
    expect(stats.all).toMatchObject({
      withImage: 5,
      withImagePublicDomain: 4,
      withImageCc0: 1,
      withImageInCopyright: 0,
      withImageOtherRights: 0,
      kept: 4,
      keptOpen: 4,
      keptCc0: 1,
      keptOpenByKind: { drawing: 2, photo: 1, map: 1 },
      keptOpenDistinctImages: 4,
    });
    expect(stats.all.rightsValues).toEqual({ [PUBLIC_DOMAIN_MARK]: 4, [CC0]: 1 });
    expect([...(await imageIdsToSize([atlas], ctx()))]).toEqual(['gKjUJ', 'NrJmB', 'wmdFa', 'zDYpF']);
  });

  it('counts the records dropped for places elsewhere and the records that name one of the three waters', async () => {
    // The photo of the Muiderpoort, taken out of the Atlas set: only the word Amsterdam keeps it.
    const outsideSet = CASES.replace('<setSpec>261184</setSpec>', '<setSpec>260239</setSpec>').replace(
      '<dcterms:isPartOf rdf:resource="https://id.rijksmuseum.nl/261184"/>',
      '<dcterms:isPartOf rdf:resource="https://id.rijksmuseum.nl/260239"/>',
    );
    expect(byNumber(parseOaiPage(outsideSet), '200897853').sets).toEqual(['260239']);
    const out = join(dir, 'records', 'rijksmuseum.jsonl.gz');
    const ids = async (): Promise<string[]> => {
      const found: string[] = [];
      for await (const r of readJsonl<ImageRecord>(out)) found.push(r.id);
      return found;
    };

    // with a place list that puts that gate in Haarlem the record goes
    const gateInHaarlem = new Map(PLACES).set('23022953', { label: 'Muiderpoort', parents: ['230134'], sameAs: [] });
    const dropped = await normalizeHarvests({ dirs: [harvestDir('one', [outsideSet])], out, ctx: ctx({ places: gateInHaarlem }) });
    expect(await ids()).toEqual(['rijksmuseum:200858372']);
    expect(dropped.all).toMatchObject({ kept: 1, placesElsewhere: 1, noAmsterdamEvidence: 0, keptOnlyByWord: 0, keptWithWater: 0 });
    expect(dropped.atlasSet.placesElsewhere).toBe(0);

    // the same record with the Amstel as its place: the title names Amsterdam, so the river counts
    const onTheAmstel = outsideSet.replaceAll('https://id.rijksmuseum.nl/23022953', 'https://id.rijksmuseum.nl/230211');
    const water = await normalizeHarvests({ dirs: [harvestDir('two', [onTheAmstel])], out, ctx: ctx() });
    expect(await ids()).toEqual(['rijksmuseum:200897853', 'rijksmuseum:200858372']);
    expect(water.all).toMatchObject({ kept: 2, placesElsewhere: 0, keptOnlyByWord: 0, keptWithWater: 1, keptWithSpecificPlace: 1 });
    expect(water.all.keptByEvidence).toEqual({ place: 1, set: 1, word: 2 });
    expect(water.depictedPlaces).toMatchObject({ distinct: 1, inAmsterdamByParents: 0, waters: 1, elsewhere: 0, unknown: 0 });
  });

  it('reads only complete pages of a harvest that is still running, and counts a record once over two harvests', async () => {
    const out = join(dir, 'records', 'rijksmuseum.jsonl.gz');
    const running = harvestDir('all-edm', [PAGE_1, 'half a page that is still being wri'], 1);
    const atlas = harvestDir('atlas-edm', [PAGE_1, CASES]);
    const stats = await normalizeHarvests({ dirs: [running, atlas], out, ctx: ctx() });
    expect(stats.pages).toBe(3);
    expect(stats.all.records).toBe(6);
    expect(stats.duplicates).toBe(2);
    const ids: string[] = [];
    for await (const r of readJsonl<ImageRecord>(out)) ids.push(r.id);
    expect(ids).toEqual(['rijksmuseum:200100872', 'rijksmuseum:200100875', 'rijksmuseum:200897853', 'rijksmuseum:200858372']);
  });

  it('adds the street and building links of the Adamlink copy to the record with that title and those years', async () => {
    const out = join(dir, 'records', 'rijksmuseum.jsonl.gz');
    const list: RmaRecord[] = [
      rma({ handle: 'h1', titles: ['Gezicht op bolwerk Westerbeer'], yearFrom: 1800, yearTo: 1820, links: [KALVERSTRAAT, NIEUWE_KERK] }),
      // the text sheet is no picture and is not kept, but it is the record this link belongs to
      rma({ handle: 'h2', titles: ['Lijst met Rooms-Katholieke diensten te Amsterdam in de week van 20 juni 1784'], yearFrom: 1784, yearTo: 1784 }),
      rma({ handle: 'h3', titles: ['Plattegrond van Amsterdam'], yearFrom: 1900, yearTo: 1900 }),
    ];
    const stats = await normalizeHarvests({ dirs: [harvestDir('atlas-edm', [PAGE_1, CASES])], out, ctx: ctx(), rma: list });
    const records: ImageRecord[] = [];
    for await (const r of readJsonl<ImageRecord>(out)) records.push(r);
    expect(records[0].placeHints).toEqual([
      { type: 'text', field: 'place-label', text: 'De Westerbeer' },
      { type: 'adamlink-street', uri: KALVERSTRAAT },
      { type: 'adamlink-building', uri: NIEUWE_KERK },
      { type: 'text', field: 'title', text: 'Gezicht op bolwerk Westerbeer' },
    ]);
    expect(records.slice(1).flatMap((r) => r.placeHints).some((h) => h.type === 'adamlink-street')).toBe(false);
    expect(stats.adamlinkLinks).toEqual({ listed: 3, sameTitle: 3, matched: 2, yearsDiffer: 1, ambiguous: 0, tooMany: 0, keptWithLink: 1 });
  });

  it('leaves the previous output in place when a page cannot be read', async () => {
    const out = join(dir, 'records', 'rijksmuseum.jsonl.gz');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, 'previous');
    const broken = harvestDir('atlas-edm', [PAGE_1, 'not xml at all']);
    await expect(normalizeHarvests({ dirs: [broken], out, ctx: ctx() })).rejects.toThrow(/p00002/);
    expect(readFileSync(out, 'utf8')).toBe('previous');
  });

  it('reports per harvest the pages it read, also when the harvest moved on in the meantime', async () => {
    const out = join(dir, 'records', 'rijksmuseum.jsonl.gz');
    const running = harvestDir('all-edm', [PAGE_1, CASES], 1);
    let movedOn = false;
    // the harvest finishes its second page while the first is being read
    const sizes = (): undefined => {
      if (!movedOn) writeFileSync(join(running, 'state.json'), JSON.stringify({ next: null, pages: 2, done: true }));
      movedOn = true;
      return undefined;
    };
    const stats = await normalizeHarvests({ dirs: [running], out, ctx: ctx({ sizes }) });
    expect(movedOn).toBe(true);
    expect(stats.pages).toBe(1);
    expect(stats.all.records).toBe(2);
    expect(stats.harvests).toEqual([{ dir: running, pages: 1, done: false }]);
  });

  it('asks pixel sizes only for the images of kept records in the public domain, each image once', async () => {
    // wmdFa belongs to the in-copyright photo, ymabh to the text sheet that is not kept
    const atlas = harvestDir('atlas-edm', [PAGE_1, CASES]);
    const again = harvestDir('all-edm', [PAGE_1]);
    expect([...(await imageIdsToSize([atlas, again], ctx()))]).toEqual(['gKjUJ', 'NrJmB', 'zDYpF']);
  });

  it('refuses a folder that is not a harvest, or has no complete page yet, and leaves the previous output in place', async () => {
    const out = join(dir, 'records', 'rijksmuseum.jsonl.gz');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, 'previous');
    // a mistyped name: without this the records of the last good run would be replaced by an empty file
    const atlas = harvestDir('atlas-edm', [PAGE_1, CASES]);
    await expect(normalizeHarvests({ dirs: [atlas, join(dir, 'oai', 'atlas-emd')], out, ctx: ctx() })).rejects.toThrow(/atlas-emd.*state\.json/);
    expect(readFileSync(out, 'utf8')).toBe('previous');
    // a harvest that has only just started
    const started = harvestDir('all-edm', ['a first page that is still being written'], 0);
    await expect(normalizeHarvests({ dirs: [started], out, ctx: ctx() })).rejects.toThrow(/no complete page/);
    expect(readFileSync(out, 'utf8')).toBe('previous');
    // next to a harvest that has pages it simply adds nothing
    const stats = await normalizeHarvests({ dirs: [started, atlas], out, ctx: ctx() });
    expect(stats.pages).toBe(2);
    expect(stats.all.kept).toBe(4);
  });
});

describe('stages', () => {
  it('offers the four stages of this source', () => {
    expect(Object.keys(stages).sort()).toEqual(['fetch:rijksmuseum-oai', 'fetch:rijksmuseum-places', 'fetch:rijksmuseum-sizes', 'normalize:rijksmuseum']);
  });
});
