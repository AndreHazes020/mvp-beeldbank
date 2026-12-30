import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readJsonl } from '../../src/lib/files.ts';
import { resetHostState } from '../../src/lib/http.ts';
import type { ImageRecord } from '../../src/schema.ts';
import {
  CommonsHarvester,
  OPEN_LICENCE_VALUES,
  apiUrl,
  extractArchiveUuid,
  extractImageNumber,
  licenceOf,
  makersFromArtist,
  mergePages,
  normalizeCommons,
  recordFromPage,
  slug,
} from '../../src/sources/commons.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const twoFiles = JSON.parse(readFileSync(join(HERE, '..', 'fixtures', 'commons', 'two-files.json'), 'utf8'));
const rcePage = () => structuredClone(twoFiles.query.pages[0]);
const archivePage = () => structuredClone(twoFiles.query.pages[1]);

/** A small file page in the shape of the API answer. */
function filePage(pageid: number, name: string, over: { em?: Record<string, string>; mime?: string; categories?: string[]; coordinates?: unknown[]; width?: number; height?: number } = {}): any {
  const em: Record<string, { value: string }> = {};
  for (const [k, v] of Object.entries({ LicenseShortName: 'Public domain', License: 'pd', ...over.em })) em[k] = { value: v };
  const page: any = {
    pageid,
    ns: 6,
    title: `File:${name}`,
    imageinfo: [
      {
        width: over.width ?? 3000,
        height: over.height ?? 2000,
        mime: over.mime ?? 'image/jpeg',
        url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${encodeURIComponent(name.replace(/ /g, '_'))}?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original`,
        descriptionurl: `https://commons.wikimedia.org/wiki/File:${name.replace(/ /g, '_')}`,
        extmetadata: em,
      },
    ],
    categories: (over.categories ?? []).map((title) => ({ ns: 14, title: `Category:${title}` })),
  };
  if (over.coordinates) page.coordinates = over.coordinates;
  return page;
}

const ARCHIVE_CREDIT = '<a rel="nofollow" class="external free" href="https://beeldbank.amsterdam.nl/afbeelding/010005000406">http://beeldbank.amsterdam.nl/afbeelding/010005000406</a>';

describe('extractImageNumber', () => {
  it('reads the number from the file name', () => {
    expect(extractImageNumber({ title: 'File:Jacob Olie, Afb 10019A001808.jpg' })).toBe('10019A001808');
    expect(extractImageNumber({ title: 'File:A T Rooswinkel, Afb 010005000406.jpg' })).toBe('010005000406');
    expect(extractImageNumber({ title: 'File:Stadsarchief Amsterdam, Afb PBKD00252000011.jpg' })).toBe('PBKD00252000011');
    expect(extractImageNumber({ title: 'File:Keizersgracht, Afbeeldingsbestand B00000030678.jpg' })).toBe('B00000030678');
  });

  it('reads the number from the source link when the name has none', () => {
    expect(
      extractImageNumber({ title: 'File:Wijttenbachstraat hoek Pontanusstraat.jpg', credit: '<a href="https://beeldbank.amsterdam.nl/afbeelding/OSIM00004001658">http://beeldbank.amsterdam.nl/afbeelding/OSIM00004001658</a>' }),
    ).toBe('OSIM00004001658');
    expect(extractImageNumber({ title: 'File:Gezicht op de Dam.jpg', credit: 'http://archief.amsterdam/beeldbank/afbeelding/010097010935' })).toBe('010097010935');
    // the tail of the link is the number as the archive writes it, whatever its shape
    expect(extractImageNumber({ title: 'File:Gezicht op de Dam.jpg', credit: 'http://beeldbank.amsterdam.nl/afbeelding/5293FO008532' })).toBe('5293FO008532');
  });

  it('finds the shapes with dashes and with a suffix', () => {
    expect(extractImageNumber({ title: 'File:Plattegrond van Amsterdam KOG-AA-2-02-042A.jpg' })).toBe('KOG-AA-2-02-042A');
    expect(extractImageNumber({ title: 'File:Kaart KOG-AA-3-02-082-3.jpg' })).toBe('KOG-AA-3-02-082-3');
    expect(extractImageNumber({ title: 'File:Kaart KOG-AA-3-01-43.jpg' })).toBe('KOG-AA-3-01-43');
    expect(extractImageNumber({ title: 'File:Atlas, Afb 010122054206_001.jpg' })).toBe('010122054206_001');
    // a file name shows the underscore of the number as a space
    expect(extractImageNumber({ title: 'File:F.W. Zürcher, Afb 000395000002 005.jpg' })).toBe('000395000002_005');
    expect(extractImageNumber({ title: 'File:Gezicht.jpg', credit: 'http://beeldbank.amsterdam.nl/afbeelding/010122054206_001' })).toBe('010122054206_001');
  });

  it('reads the description line and the template field', () => {
    expect(extractImageNumber({ title: 'File:Gezicht op de Amstel.jpg', description: 'Beschrijving Amstel<br>\nDocumenttype foto<br>\nAfbeeldingsbestand 010003001234' })).toBe('010003001234');
    expect(extractImageNumber({ title: 'File:Van der Pekstraat.jpg', description: '<b>Afbeeldingsbestand:</b> PRKBB00430000001<br>G' })).toBe('PRKBB00430000001');
    expect(
      extractImageNumber({ title: 'File:Echtpaar Jacob Wolf (rechts) foto 2 (max res).jpg', wikitext: '{{Photograph\n |date = 1897-03-20\n |accession number   = 10019A001808\n |source =https://beta.archief.amsterdam/detail/f555e417-cd9d-5af7-d86a-f00781f07031\n}}' }),
    ).toBe('10019A001808');
  });

  it('prefers the file name, then the link, then the description, then the page text', () => {
    expect(
      extractImageNumber({ title: 'File:X, Afb 010005000406.jpg', credit: 'http://beeldbank.amsterdam.nl/afbeelding/010005000999', description: 'Afbeeldingsbestand 010005000888', wikitext: '|accession number = 010005000777' }),
    ).toBe('010005000406');
    expect(extractImageNumber({ title: 'File:X.jpg', credit: 'http://beeldbank.amsterdam.nl/afbeelding/010005000999', description: 'Afbeeldingsbestand 010005000888' })).toBe('010005000999');
    expect(extractImageNumber({ title: 'File:X.jpg', description: 'Afbeeldingsbestand 010005000888', wikitext: '|accession number = 010005000777' })).toBe('010005000888');
  });

  it('reads a number of the archive\'s shape from the source line of an older upload', () => {
    const home = 'archief.amsterdam/beeldbank&#160;: <a rel="nofollow" class="external text" data-mw-original-href="http://beeldbank.amsterdam.nl" href="https://beeldbank.amsterdam.nl">Home</a>';
    // in the words of the source line
    expect(extractImageNumber({ title: 'File:Kloveniersdoelen Amsterdam plan 001.jpg', credit: `${home} (record number 010056915123)` })).toBe('010056915123');
    expect(extractImageNumber({ title: 'File:Gerlof Salm 001.jpg', credit: `${home} (recordnummer 5221BT904173).` })).toBe('5221BT904173');
    expect(extractImageNumber({ title: 'File:Ajax 1926.jpg', credit: 'Stadsarchief Amsterdam, fotodienst, Afbeeldingsbestand OSIM00007000678' })).toBe('OSIM00007000678');
    // after the label the number is taken as it stands, whatever its shape
    expect(extractImageNumber({ title: 'File:Jurriaan Andriessen.jpg', credit: 'Stadsarchief Amsterdam. Afbeeldingsbestand KOG-ZG-3-020' })).toBe('KOG-ZG-3-020');
    // or only in the address of a search link
    expect(
      extractImageNumber({
        title: 'File:Herengracht 177 Amsterdam 01.jpg',
        credit: `${home} : <a rel="nofollow" class="external text" data-mw-original-href="http://beeldbank.amsterdam.nl/index.php?q=005220902777&amp;qasked=1" href="https://beeldbank.amsterdam.nl/index.php?q=005220902777&amp;qasked=1">Info</a>`,
      }),
    ).toBe('005220902777');
    expect(
      extractImageNumber({
        title: 'File:Beurs van Hendrick de Keyser plan 001.jpg',
        credit:
          '<a rel="nofollow" class="external text" href="https://archief.amsterdam/beeldbank/detail/07c77cef-eed2-378c-1bce-3a7523d874a5/media/b13dc9a7-3cd9-f00f-73ca-8ee6cee3f735?mode=detail&amp;view=horizontal&amp;q=%22010056917796%22&amp;rows=1&amp;page=1">Beeldbank</a>. <i>archief.amsterdam</i>.',
      }),
    ).toBe('010056917796');
  });

  it('takes from the source line only what has the shape of an image number', () => {
    // the last block of a record code can be twelve digits
    const detail = 'https://archief.amsterdam/beeldbank/detail/f555e417-cd9d-5af7-d86a-123456789012';
    expect(extractImageNumber({ title: 'File:X.jpg', credit: `<a rel="nofollow" class="external free" href="${detail}">${detail}</a>` })).toBeUndefined();
    // a search for words, a year, an inventory number
    expect(extractImageNumber({ title: 'File:X.jpg', credit: '<a href="https://beeldbank.amsterdam.nl/index.php?q=warmoesstraat%20141&amp;qasked=1">Info</a> (1894)' })).toBeUndefined();
    expect(extractImageNumber({ title: 'File:X.jpg', credit: 'Stadsarchief Amsterdam, toegang 10005, inventarisnummer 406' })).toBeUndefined();
    // a number with a space in running text is not glued to the next word
    expect(extractImageNumber({ title: 'File:X.jpg', credit: 'Beeldbank, record number 010056915123 300 dpi' })).toBe('010056915123');
    // the words of the source line come before the addresses of its links
    expect(extractImageNumber({ title: 'File:X.jpg', credit: '<a href="https://beeldbank.amsterdam.nl/index.php?q=010005000111">Info</a> (record number 010005000999)' })).toBe('010005000999');
    // the picture link and the line of the description still come first
    expect(extractImageNumber({ title: 'File:X.jpg', credit: 'record 010005000999 <a href="https://beeldbank.amsterdam.nl/afbeelding/010005000111">x</a>' })).toBe('010005000111');
    expect(extractImageNumber({ title: 'File:X.jpg', credit: 'Beeldbank (record number 010005000999)', description: 'Afbeeldingsbestand 010005000888' })).toBe('010005000888');
    // and the words of the source line come before the page text
    expect(extractImageNumber({ title: 'File:X.jpg', credit: 'Beeldbank (record number 010005000999)', wikitext: '|accession number = 010005000777' })).toBe('010005000999');
  });

  it('does not take a year, another collection\'s number or part of a longer number', () => {
    expect(extractImageNumber({ title: 'File:Gezicht op de Dam in 1894.jpg' })).toBeUndefined();
    expect(extractImageNumber({ title: 'File:Oude Kerk te Amsterdam., Bestanddeelnr 904-6260.jpg' })).toBeUndefined();
    expect(extractImageNumber({ title: 'File:Exterieur van het koor naar het westen - Amsterdam - 20011913 - RCE.jpg' })).toBeUndefined();
    expect(extractImageNumber({ title: 'File:Nederlands fotoalbum met 81 foto\'s, RP-F-F00817.jpg' })).toBeUndefined();
    expect(extractImageNumber({ title: 'File:Scan 20190102030405060708.jpg' })).toBeUndefined();
    expect(extractImageNumber({ title: 'File:X.jpg', credit: '', description: '', wikitext: '' })).toBeUndefined();
    // an inventory link is not an image number
    expect(extractImageNumber({ title: 'File:X.jpg', description: 'Inventarissen <a href="http://archief.amsterdam/archief/10005/406">http://archief.amsterdam/archief/10005/406</a>' })).toBeUndefined();
  });
});

describe('extractArchiveUuid', () => {
  it('reads the code of a detail link', () => {
    expect(extractArchiveUuid({ credit: '<a href="https://beta.archief.amsterdam/detail/f555e417-cd9d-5af7-d86a-f00781f07031">https://beta.archief.amsterdam/detail/f555e417-cd9d-5af7-d86a-f00781f07031</a>' })).toBe(
      'f555e417-cd9d-5af7-d86a-f00781f07031',
    );
    expect(extractArchiveUuid({ description: 'Zie https://archief.amsterdam/beeldbank/detail/B07CEA20-7a4e-175f-acf7-88472567692a/media/11111111-2222-3333-4444-555555555555' })).toBe(
      'b07cea20-7a4e-175f-acf7-88472567692a',
    );
  });

  it('is undefined without such a link', () => {
    expect(extractArchiveUuid({ credit: ARCHIVE_CREDIT })).toBeUndefined();
    expect(extractArchiveUuid({ credit: 'http://proxy.handle.net/10648/a8ebc570-d0b4-102d-bcf8-003048976d84' })).toBeUndefined();
    expect(extractArchiveUuid({})).toBeUndefined();
  });
});

describe('licenceOf', () => {
  const em = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, value]) => [k, { value }]));

  it('is open for public domain and CC0 only', () => {
    expect(licenceOf(em({ LicenseShortName: 'Public domain' }))).toEqual({ open: true, short: 'Public domain' });
    expect(licenceOf(em({ LicenseShortName: 'Public domain', License: 'pd', Copyrighted: 'False' }))).toEqual({ open: true, short: 'Public domain' });
    // Commons says Copyrighted "True" for CC0: the licence code decides, not that flag
    expect(licenceOf(em({ LicenseShortName: 'CC0', License: 'cc0', Copyrighted: 'True' }))).toEqual({ open: true, short: 'CC0' });
    expect(licenceOf(em({ License: 'pd' }))).toEqual({ open: true, short: 'Public domain' });
    expect(licenceOf(em({ LicenseShortName: 'PD-old' })).open).toBe(true);
    expect(licenceOf(em({ LicenseShortName: 'PD-Art' })).open).toBe(true);
    expect(licenceOf(em({ LicenseShortName: 'PDM' })).open).toBe(true);
    expect(licenceOf(em({ License: 'cc-pd-mark' })).open).toBe(true);
  });

  it('is not open for every other licence, and keeps the label', () => {
    expect(licenceOf(em({ LicenseShortName: 'CC BY-SA 4.0', License: 'cc-by-sa-4.0' }))).toEqual({ open: false, short: 'CC BY-SA 4.0' });
    expect(licenceOf(em({ LicenseShortName: 'CC BY 4.0', License: 'cc-by-4.0' }))).toEqual({ open: false, short: 'CC BY 4.0' });
    expect(licenceOf(em({ LicenseShortName: 'Attribution' }))).toEqual({ open: false, short: 'Attribution' });
    expect(licenceOf(em({ License: 'cc-by-3.0' }))).toEqual({ open: false, short: 'cc-by-3.0' });
  });

  it('is not open when the value is missing, empty or new', () => {
    expect(licenceOf({})).toEqual({ open: false, short: '' });
    expect(licenceOf(em({ LicenseShortName: '  ' }))).toEqual({ open: false, short: '' });
    expect(licenceOf(em({ Copyrighted: 'False', UsageTerms: 'Public domain' }))).toEqual({ open: false, short: '' });
    expect(licenceOf(em({ LicenseShortName: 'Public domain in some countries' }))).toEqual({ open: false, short: 'Public domain in some countries' });
    expect(licenceOf(em({ LicenseShortName: 'Brand new licence 9.0', License: 'bnl-9.0' }))).toEqual({ open: false, short: 'Brand new licence 9.0' });
  });

  it('is not open when the two fields disagree', () => {
    expect(licenceOf(em({ LicenseShortName: 'Public domain', License: 'cc-by-sa-4.0' })).open).toBe(false);
    expect(licenceOf(em({ LicenseShortName: 'CC BY 4.0', License: 'pd' })).open).toBe(false);
  });

  it('lists the accepted values in one place', () => {
    expect(OPEN_LICENCE_VALUES).toContain('public domain');
    expect(OPEN_LICENCE_VALUES).toContain('cc0');
    expect(OPEN_LICENCE_VALUES).not.toContain('cc by-sa 4.0');
  });
});

describe('makersFromArtist', () => {
  it('strips tags and hidden text, and drops placeholders', () => {
    expect(makersFromArtist('A. T. Rooswinkel').makers).toEqual(['A. T. Rooswinkel']);
    expect(makersFromArtist('Onbekend<span style="display: none;">Unknown author</span>').makers).toEqual([]);
    expect(makersFromArtist('Anoniem').makers).toEqual([]);
    expect(makersFromArtist(undefined).makers).toEqual([]);
    expect(makersFromArtist('<bdi><a href="https://en.wikipedia.org/wiki/nl:Jacob_Olie" class="extiw"><span title="Nederlands fotograaf (1834-1905)">Jacob Olie</span></a></bdi>')).toEqual({
      makers: ['Jacob Olie'],
      deathYear: 1905,
    });
  });

  it('splits several makers and tidies archive name forms', () => {
    expect(makersFromArtist('<bdi>Paul van Galen</bdi> / <bdi>Kris Roderburg</bdi>').makers).toEqual(['Paul van Galen', 'Kris Roderburg']);
    expect(makersFromArtist('<p><a href="//commons.wikimedia.org/wiki/Category:Harry_Pot">Harry Pot</a> voor <a href="//commons.wikimedia.org/wiki/Category:Anefo">Anefo</a> \n</p>\n/ Anefo').makers).toEqual(['Harry Pot', 'Anefo']);
    expect(makersFromArtist('Fotograaf Onbekend / Anefo').makers).toEqual(['Anefo']);
    expect(makersFromArtist('Eck, J. van (Jacobus, 1873-1946)')).toEqual({ makers: ['J. van Eck'], deathYear: 1946 });
    expect(makersFromArtist('Rademaker, Abraham (1675-1735)')).toEqual({ makers: ['Abraham Rademaker'], deathYear: 1735 });
    expect(makersFromArtist('Gerritsen, René (Fotograaf)').makers).toEqual(['René Gerritsen']);
    expect(makersFromArtist('bureau Monumenten &amp; Archeologie (bMA)').makers).toEqual(['bureau Monumenten & Archeologie (bMA)']);
    expect(makersFromArtist('Dirk Wijbrand Tollenaar Wz, (1808-1858)')).toEqual({ makers: ['Dirk Wijbrand Tollenaar Wz'], deathYear: 1858 });
  });

  it('keeps a name whole when its note in brackets holds a semicolon', () => {
    expect(makersFromArtist('Philips Jacobsz., C. (Caspar; 1732-1789)')).toEqual({ makers: ['C. Philips Jacobsz.'], deathYear: 1789 });
    expect(makersFromArtist('Rijn, R. H. van (Rembrandt; 1606-1669)')).toEqual({ makers: ['R. H. van Rijn'], deathYear: 1669 });
    // outside brackets a semicolon still separates two makers
    expect(makersFromArtist('Jan de Beijer; Paulus van Liender').makers).toEqual(['Jan de Beijer', 'Paulus van Liender']);
  });

  it('drops the labels of an archive block and the holder of the rights', () => {
    expect(makersFromArtist('Vervaardiger: Rijn, Ton van&#160;; Rechthebbende: Stadsarchief Amsterdam').makers).toEqual(['Ton van Rijn']);
    expect(makersFromArtist('Vervaardiger Busselman, Frans (1927-1993)&#160;; Rechthebbende: Stadsarchief Amsterdam')).toEqual({ makers: ['Frans Busselman'], deathYear: 1993 });
    expect(makersFromArtist('Vervaardiger; Arkel, G. A. van (1858-1918)')).toEqual({ makers: ['G. A. van Arkel'], deathYear: 1918 });
    expect(makersFromArtist('Vervaardiger: Martin Alberts; Rechthebbende: Stadsarchief Amsterdam').makers).toEqual(['Martin Alberts']);
    expect(makersFromArtist('Anoniem&#160;; Rechthebbende&#160;: Auteursrechtvrij').makers).toEqual([]);
    expect(makersFromArtist('Onbekende fotograaf&#160;; Volgens  Stadsarchief Amsterdam Rechthebbende Auteursrechtvrij').makers).toEqual([]);
    expect(makersFromArtist('Fotograaf: C.P. Schaap').makers).toEqual(['C.P. Schaap']);
  });

  it('does not read the years of a firm as a year of death', () => {
    expect(makersFromArtist('Emrik en Binger (1830-1916)')).toEqual({ makers: ['Emrik en Binger'] });
    expect(makersFromArtist('Atelier Jacob Merkelbach (1877-1942)')).toEqual({ makers: ['Atelier Jacob Merkelbach'] });
    // nor years that are no life span
    expect(makersFromArtist('<span title="Dutch photographer. Active during the years 2001-2010">Chris Booms</span>')).toEqual({ makers: ['Chris Booms'] });
    expect(makersFromArtist('Jan Jansen (1900-1905)')).toEqual({ makers: ['Jan Jansen'] });
  });
});

describe('recordFromPage', () => {
  it('turns a Stadsarchief file into a record', () => {
    const r = recordFromPage(archivePage(), 'saa') as ImageRecord;
    expect(r).toMatchObject({
      id: 'commons-saa:63290493',
      source: 'commons-saa',
      sourceId: '63290493',
      kind: 'photo',
      title: 'A T Rooswinkel, Afb 010005000406',
      makers: ['A. T. Rooswinkel'],
      yearFrom: 1882,
      yearTo: 1882,
      dateText: '1882',
      rightsRaw: 'Public domain',
      rightsOpen: true,
      licenseShort: 'Public domain',
      credit: 'A. T. Rooswinkel, via Wikimedia Commons',
      recordUrl: 'https://commons.wikimedia.org/wiki/File:A_T_Rooswinkel,_Afb_010005000406.jpg',
      thumbUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/A_T_Rooswinkel%2C_Afb_010005000406.jpg?width=500',
      printUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/17/A_T_Rooswinkel%2C_Afb_010005000406.jpg',
      width: 2052,
      height: 1338,
      archiveImageNumber: '010005000406',
    });
    expect(r.archiveUuid).toBeUndefined();
    expect(r.description).toContain('Leidsegracht gezien in noordelijke richting naar de Herengracht');
    expect(r.description).not.toMatch(/<|&amp;/);
    expect(r.placeHints).toEqual([
      { type: 'text', field: 'category', text: 'Leidsegracht' },
      { type: 'text', field: 'place-label', text: 'Leidsegracht' },
      { type: 'text', field: 'title', text: 'A T Rooswinkel, Afb 010005000406' },
      {
        type: 'text',
        field: 'description',
        text: 'Leidsegracht gezien in noordelijke richting naar de Herengracht Met op de achtergrond de rooms-katholieke Sint Franciscus Xaveriuskerk (De Krijtberg) in aanbouw',
      },
    ]);
  });

  it('turns an RCE file into a record that is not open, with the position of the object', () => {
    const r = recordFromPage(rcePage(), 'rce') as ImageRecord;
    expect(r).toMatchObject({
      id: 'commons-rce:23346979',
      source: 'commons-rce',
      title: 'Exterieur van het koor naar het westen - Amsterdam - 20011913 - RCE',
      description: 'Oude Kerk: exterieur van het koor naar het westen',
      makers: [],
      yearFrom: 1952,
      yearTo: 1952,
      rightsRaw: 'CC BY-SA 4.0',
      rightsOpen: false,
      licenseShort: 'CC BY-SA 4.0',
      credit: 'Rijksdienst voor het Cultureel Erfgoed, via Wikimedia Commons',
      width: 2646,
      height: 2098,
    });
    expect(r.archiveImageNumber).toBeUndefined();
    expect(r.placeHints[0]).toEqual({ type: 'coords', lon: 4.89765, lat: 52.37436, of: 'object' });
    expect(r.placeHints.filter((h) => h.type === 'text' && h.field === 'category')).toEqual([
      { type: 'text', field: 'category', text: 'Oudezijds Voorburgwal 70' },
      { type: 'text', field: 'category', text: 'Oudezijds Voorburgwal 72' },
      { type: 'text', field: 'category', text: 'Oudezijds Voorburgwal 76' },
    ]);
    expect(r.placeHints.some((h) => h.type === 'text' && h.field === 'place-label')).toBe(false);
  });

  it('files a tree member that does not name the archive under commons-other', () => {
    const page = archivePage();
    page.imageinfo[0].extmetadata.Credit.value = '<a href="http://hdl.handle.net/10934/RM0001.COLLECT.123">Rijksmuseum</a>';
    page.imageinfo[0].extmetadata.ImageDescription.value = 'Gezicht op de Leidsegracht';
    const r = recordFromPage(page, 'saa') as ImageRecord;
    expect(r.source).toBe('commons-other');
    expect(r.id).toBe('commons-other:63290493');
    // the join with the archive record is for files that name the archive
    expect(r.archiveImageNumber).toBeUndefined();
  });

  it('names the archive through the description as well', () => {
    const page = archivePage();
    page.imageinfo[0].extmetadata.Credit.value = 'eigen scan';
    expect((recordFromPage(page, 'saa') as ImageRecord).source).toBe('commons-saa');
  });

  describe('a file that names the archive only in words', () => {
    const OWN_WORK = '<span class="int-own-work" lang="nl">Eigen werk</span>';
    const sourceOf = (em: Record<string, string>, name = 'Dam 1926.jpg', categories: string[] = []): string => (recordFromPage(filePage(1, name, { em, categories }), 'saa') as ImageRecord).source;

    it('is an archive file when its source line names the archive, and can be joined by the number written there', () => {
      // the link of this source line goes to a picture, not to a page of the archive
      const page = filePage(85477456, 'Ajax 1926.jpg', {
        em: {
          Credit: '<a rel="nofollow" class="external text" href="https://images.memorix.nl/ams/thumb/250x250/269f2cd3-7746-c660-4147-349bc305972b.jpg">Beeldbank Stadsarchief Amsterdam</a> OSIM00007000678',
          Artist: 'Onbekende fotograaf',
          ImageDescription: 'Ajax elftal. Voor de wedstrijd tegen de Stormvogels.',
          DateTimeOriginal: '1926-10',
        },
        categories: ['Group photographs of Ajax Amsterdam', 'Photographs in the Stadsarchief Amsterdam'],
      });
      const r = recordFromPage(page, 'saa') as ImageRecord;
      expect(r.source).toBe('commons-saa');
      expect(r.id).toBe('commons-saa:85477456');
      expect(r.archiveImageNumber).toBe('OSIM00007000678');
      expect(r.credit).toBe('Stadsarchief Amsterdam, via Wikimedia Commons');
      // the picture address of the source line is on a host that is never called, and is not kept
      expect(JSON.stringify(r)).not.toContain('memorix');
      for (const url of [r.thumbUrl, r.printUrl, r.recordUrl]) expect(url).toMatch(/^https:\/\/(commons|upload)\.wikimedia\.org\//);
    });

    it('knows the ways a source line writes the name', () => {
      expect(sourceOf({ Credit: 'Stadsarchief Amsterdam' })).toBe('commons-saa');
      expect(sourceOf({ Credit: 'Fotocollectie: Beeldbank Stadsarchief Amsterdam' })).toBe('commons-saa');
      expect(sourceOf({ Credit: 'Stadsarchief; Collectie Stadsarchief Amsterdam' })).toBe('commons-saa');
      expect(sourceOf({ Credit: '<a rel="nofollow" class="external text" href="http://example.org/het-octrooi-van-1609/">Stadsarchief Amsterdam</a>' })).toBe('commons-saa');
      // the name the archive had before, and its English name
      expect(sourceOf({ Credit: 'Gemeentearchief Amsterdam / <cite style="font-style:normal">A. Schrijver (2004). "Local Sites". <i>RES</i>.</cite>' })).toBe('commons-saa');
      expect(sourceOf({ Credit: 'Gemeente Archief van Amsterdam' })).toBe('commons-saa');
      expect(sourceOf({ Credit: 'Amsterdam City Archives' })).toBe('commons-saa');
      expect(sourceOf({ Credit: 'City Archives of Amsterdam, collection of drawings' })).toBe('commons-saa');
    });

    it('does not take another institution or another town for the archive', () => {
      expect(sourceOf({ Credit: 'Rijksmuseum Amsterdam' })).toBe('commons-other');
      expect(sourceOf({ Credit: 'Stadsarchief Rotterdam' })).toBe('commons-other');
      expect(sourceOf({ Credit: 'Stadsarchief Amsterdamned' })).toBe('commons-other');
      expect(sourceOf({ Credit: 'Universiteit van Amsterdam, Bijzondere Collecties' })).toBe('commons-other');
      expect(sourceOf({ Credit: OWN_WORK })).toBe('commons-other');
      expect(sourceOf({})).toBe('commons-other');
    });

    it('looks for the name in the words a reader sees, not inside the markup of the source line', () => {
      // the title of a link, the text behind a small picture and a hidden part are not what the source line says
      expect(sourceOf({ Credit: '<a href="https://nl.wikipedia.org/wiki/Hoofdpagina" class="extiw" title="nl:Stadsarchief Amsterdam">Wikipedia</a>' })).toBe('commons-other');
      expect(sourceOf({ Credit: 'Web Gallery of Art: <img alt="Stadsarchief Amsterdam" src="https://example.org/icon.png" width="20" height="20">' })).toBe('commons-other');
      expect(sourceOf({ Credit: `<span style="display: none;">Stadsarchief Amsterdam</span> ${OWN_WORK}` })).toBe('commons-other');
      // a tag in the middle of the name does not hide it
      expect(sourceOf({ Credit: 'Beeldbank <b>Stadsarchief</b> Amsterdam' })).toBe('commons-saa');
    });

    it('is an archive file when its description gives the archive as the holder of the picture', () => {
      const elsewhere = '<a rel="nofollow" class="external free" href="http://example.org/portret/c0687d20">http://example.org/portret/c0687d20</a>';
      expect(sourceOf({ Credit: elsewhere, ImageDescription: 'Administratie Merkelbach: Polak<br>\nJaartal(len): 1917<br>\nBestandsnaam: 010164018975<br>\nInstelling: Stadsarchief Amsterdam' })).toBe('commons-saa');
      expect(sourceOf({ Credit: elsewhere, ImageDescription: 'Jan Rodenpoortstoren, aanzicht, plattegrond. Tekening. 875 × 620 mm. Amsterdam, Stadsarchief Amsterdam, collectie bouwtekeningen (afbeeldingsbestand 010056918291).' })).toBe('commons-saa');
      expect(sourceOf({ Credit: elsewhere, ImageDescription: 'Jan Rodenpoortstoren en militaire stallingen. Tekening. 800 × 560 mm. Amsterdam, Stadsarchief Amsterdam (010056918288).' })).toBe('commons-saa');
      expect(sourceOf({ Credit: 'Website NEHA', ImageDescription: 'Interieur Economisch-Historische Bibliotheek, ca. 1934 (foto Collectie Stadsarchief Amsterdam)' })).toBe('commons-saa');
      expect(sourceOf({ Credit: elsewhere, ImageDescription: 'Gezicht op de Dam.<br>\nBron: Stadsarchief Amsterdam' })).toBe('commons-saa');
    });

    it('is not an archive file when the archive is what the picture shows or where a work went later', () => {
      // a photo of the building, by the uploader
      expect(sourceOf({ Credit: OWN_WORK, ImageDescription: 'Stadsarchief Amsterdam' }, 'Stadsarchief Amsterdam.jpg', ['Stadsarchief Amsterdam'])).toBe('commons-other');
      expect(sourceOf({ Credit: OWN_WORK, ImageDescription: 'Ingang van het Stadsarchief Amsterdam met 2 stenen sculpturen; het gebouw aan de Vijzelstraat draagt de naam De Bazel' }, '2015 Entrance of the Municipal Archive of Amsterdam city.tif', ['De Bazel', 'Stadsarchief Amsterdam'])).toBe('commons-other');
      expect(sourceOf({ Credit: 'Flickr', ImageDescription: 'Stadsarchief Amsterdam<br>\n<a href="https://example.org/stadsarchief/" rel="nofollow">example.org/stadsarchief/</a>' })).toBe('commons-other');
      expect(sourceOf({ Credit: 'Flickr', ImageDescription: 'Municipal Archive, Stadsarchief, Amsterdam' })).toBe('commons-other');
      expect(sourceOf({ Credit: OWN_WORK, ImageDescription: 'Entree Schatkamer Stadsarchief.', Artist: 'BezoekerStadsarchief' }, 'Ingang Schatkamer.jpg')).toBe('commons-other');
      // a press photo about the archive
      expect(sourceOf({ ImageDescription: 'Collectie / Archief : Fotocollectie Anefo<br>\nReportage / Serie : Opening van het gerestaureerde Gemeentearchief te Amsterdam<br>\nBeschrijving : Burgemeester tijdens zijn toespraak<br>\nDatum : 28 november 1973' })).toBe('commons-other');
      // in such a block the line "Instellingsnaam" names the institution the photo is about, not the holder
      expect(sourceOf({ ImageDescription: 'Collectie / Archief : Fotocollectie Anefo<br>\nBeschrijving : Studiezaal met kaartenbakken<br>\nInstellingsnaam : Gemeentearchief Amsterdam<br>\nDatum : 27 november 1973' })).toBe('commons-other');
      // the maker's own scan of a drawing that he gave to the archive afterwards
      expect(sourceOf({ Credit: OWN_WORK, ImageDescription: 'Tekening in blauw krijt van de oude scheepswerf. De tekening schonk hij later aan de Beeldbank van het Stadsarchief Amsterdam.' }, '1984 drawing.jpg', ['Drawings in the Stadsarchief Amsterdam'])).toBe('commons-other');
      expect(sourceOf({ Credit: OWN_WORK, ImageDescription: 'De originele schets heb ik later geschonken aan de openbare collectie van het Stadsarchief Amsterdam.' })).toBe('commons-other');
      // the category of the tree alone says where the object is kept, not where the file comes from
      expect(sourceOf({ Credit: 'Web Gallery of Art' }, 'The Bend in the Herengracht.jpg', ['Drawings in the Stadsarchief Amsterdam'])).toBe('commons-other');
    });

    it('leaves the files of the two other sets where they are', () => {
      expect((recordFromPage(filePage(1, 'Dam.jpg', { em: { Credit: 'Stadsarchief Amsterdam' } }), 'na') as ImageRecord).source).toBe('commons-na');
      expect((recordFromPage(filePage(1, 'Dam - Amsterdam - 20011913 - RCE.jpg', { em: { ImageDescription: 'Instelling: Stadsarchief Amsterdam' } }), 'rce') as ImageRecord).source).toBe('commons-rce');
    });
  });

  it('reads the number and the code from the page text of a newer upload', () => {
    const page = filePage(47762619, 'Echtpaar Jacob Wolf (rechts) foto 2 (max res).jpg', {
      em: {
        ImageDescription: 'Echtpaar Jacob Wolf (rechts).',
        DateTimeOriginal: '20 maart 1897<div style="display: none;">date QS:P571,+1897-03-20T00:00:00Z/11</div>',
        Credit: '<a rel="nofollow" class="external free" href="https://beta.archief.amsterdam/detail/f555e417-cd9d-5af7-d86a-f00781f07031">https://beta.archief.amsterdam/detail/f555e417-cd9d-5af7-d86a-f00781f07031</a>',
        Artist: '<bdi><a href="https://en.wikipedia.org/wiki/nl:Jacob_Olie" class="extiw"><span title="Nederlands fotograaf (1834-1905)">Jacob Olie</span></a></bdi>',
      },
      width: 7072,
      height: 5649,
    });
    const before = recordFromPage(structuredClone(page), 'saa') as ImageRecord;
    expect(before.source).toBe('commons-saa');
    expect(before.archiveImageNumber).toBeUndefined();
    expect(before.archiveUuid).toBe('f555e417-cd9d-5af7-d86a-f00781f07031');
    expect(before.dateText).toBe('20 maart 1897');
    expect(before.yearFrom).toBe(1897);
    expect(before.makerDeathYear).toBe(1905);

    page.revisions = [{ slots: { main: { contentmodel: 'wikitext', content: '{{Photograph\n |accession number   = 10019A001808\n}}' } } }];
    expect((recordFromPage(page, 'saa') as ImageRecord).archiveImageNumber).toBe('10019A001808');
  });

  it('turns a Nationaal Archief file into a record', () => {
    const page = filePage(65033370, 'Oude Kerk te Amsterdam., Bestanddeelnr 904-6260.jpg', {
      em: {
        LicenseShortName: 'CC0',
        License: 'cc0',
        Copyrighted: 'True',
        ImageDescription:
          'Collectie / Archief : Fotocollectie Anefo<br>\nReportage / Serie : [ onbekend ]<br>\nBeschrijving : Oude Kerk te Amsterdam.<br>\nDatum : 20 juni 1951<br>\nLocatie : Amsterdam, Noord-Holland<br>\nTrefwoorden : kerken, stadsgezichten<br>\nFotograaf : Pot, Harry / Anefo<br>\nBestanddeelnummer : 904-6260',
        DateTimeOriginal: '1951-06-20',
        Credit: '<a rel="nofollow" class="external free" href="http://proxy.handle.net/10648/a8ebc570-d0b4-102d-bcf8-003048976d84">http://proxy.handle.net/10648/a8ebc570-d0b4-102d-bcf8-003048976d84</a>',
        Artist: '<p><a href="//commons.wikimedia.org/wiki/Category:Harry_Pot">Harry Pot</a> voor <a href="//commons.wikimedia.org/wiki/Category:Anefo">Anefo</a> \n</p>\n/ Anefo',
      },
      width: 2711,
      height: 2887,
      categories: ['Photographs by Harry Pot in Amsterdam (1951)', 'Oude Kerk (Amsterdam)'],
    });
    const r = recordFromPage(page, 'na') as ImageRecord;
    expect(r).toMatchObject({
      id: 'commons-na:65033370',
      source: 'commons-na',
      title: 'Oude Kerk te Amsterdam., Bestanddeelnr 904-6260',
      makers: ['Harry Pot', 'Anefo'],
      yearFrom: 1951,
      yearTo: 1951,
      rightsOpen: true,
      licenseShort: 'CC0',
      credit: 'Harry Pot, Anefo, via Wikimedia Commons',
    });
    expect(r.archiveImageNumber).toBeUndefined();
    expect(r.archiveUuid).toBeUndefined();
    expect(r.description).toContain('Trefwoorden : kerken, stadsgezichten');
    expect(r.placeHints).toEqual([
      { type: 'text', field: 'title', text: 'Oude Kerk te Amsterdam., Bestanddeelnr 904-6260' },
      { type: 'text', field: 'description', text: 'Oude Kerk te Amsterdam.' },
    ]);
  });

  it('keeps an unknown licence closed', () => {
    const r = recordFromPage(filePage(1, 'Dam.jpg', { em: { LicenseShortName: 'Brand new licence 9.0', License: 'bnl-9.0' } }), 'na') as ImageRecord;
    expect(r.rightsOpen).toBe(false);
    expect(r.rightsRaw).toBe('Brand new licence 9.0');
    expect(r.licenseShort).toBe('Brand new licence 9.0');
    const none = recordFromPage(filePage(2, 'Dam.jpg', { em: { LicenseShortName: '', License: '' } }), 'na') as ImageRecord;
    expect(none.rightsOpen).toBe(false);
    expect(none.rightsRaw).toBe('');
    expect(none.licenseShort).toBeUndefined();
  });

  it('takes only pictures: JPEG, PNG and TIFF', () => {
    expect(recordFromPage(filePage(1, 'Dam.jpg'), 'na')).not.toBeNull();
    expect(recordFromPage(filePage(1, 'Dam.png', { mime: 'image/png' }), 'na')).not.toBeNull();
    expect(recordFromPage(filePage(1, 'Dam.tif', { mime: 'image/tiff' }), 'na')).not.toBeNull();
    expect(recordFromPage(filePage(1, 'Dam.pdf', { mime: 'application/pdf' }), 'na')).toBeNull();
    expect(recordFromPage(filePage(1, 'Dam.svg', { mime: 'image/svg+xml' }), 'na')).toBeNull();
    expect(recordFromPage(filePage(1, 'Dam.webm', { mime: 'video/webm' }), 'na')).toBeNull();
    expect(recordFromPage({ pageid: 5, ns: 6, title: 'File:Weg.jpg', missing: true }, 'na')).toBeNull();
    expect(recordFromPage({ pageid: 6, ns: 14, title: 'Category:Dam' }, 'na')).toBeNull();
  });

  it('marks a camera position as such and an unknown kind of position as unknown', () => {
    const camera = recordFromPage(filePage(1, 'Dam.jpg', { coordinates: [{ lat: 52.373, lon: 4.893, primary: true, type: 'camera', globe: 'earth' }] }), 'na') as ImageRecord;
    expect(camera.placeHints[0]).toEqual({ type: 'coords', lon: 4.893, lat: 52.373, of: 'camera' });
    const other = recordFromPage(filePage(1, 'Dam.jpg', { coordinates: [{ lat: 52.373, lon: 4.893, primary: true, globe: 'earth' }] }), 'na') as ImageRecord;
    expect(other.placeHints[0]).toEqual({ type: 'coords', lon: 4.893, lat: 52.373, of: 'unknown' });
    const moon = recordFromPage(filePage(1, 'Dam.jpg', { coordinates: [{ lat: 1, lon: 2, primary: true, type: 'landmark', globe: 'moon' }] }), 'na') as ImageRecord;
    expect(moon.placeHints.some((h) => h.type === 'coords')).toBe(false);
  });

  it('takes the first street of a place line with several, in both writing styles', () => {
    const plain = filePage(7, 'Stadsarchief Amsterdam, Afb ANWR00279000001.jpg', {
      em: {
        Credit: ARCHIVE_CREDIT,
        ImageDescription:
          'Beschrijving De Rapenburgwal gezien naar de Oudeschans<br>\nDocumenttype foto<br>\nVervaardiger Onbekend<br>\nAnoniem<br>\nDatering 1900 ca. t/m 1917 ca.<br>\nGeografische naam Rapenburgwal<br>\nUilenburgergracht<br>\nOudeschans<br>\nGebouw Montelbaanstoren<br>\nAfbeeldingsbestand ANWR00279000001',
        DateTimeOriginal: '1900',
      },
    });
    const r = recordFromPage(plain, 'saa') as ImageRecord;
    expect(r.placeHints.filter((h) => h.type === 'text' && h.field === 'place-label')).toEqual([{ type: 'text', field: 'place-label', text: 'Rapenburgwal' }]);
    expect(r.placeHints.find((h) => h.type === 'text' && h.field === 'description')).toEqual({ type: 'text', field: 'description', text: 'De Rapenburgwal gezien naar de Oudeschans' });
    // the archive's own date line is wider than the date field of the page: both count
    expect(r.yearFrom).toBe(1895);
    expect(r.yearTo).toBe(1922);
    expect(r.dateText).toBe('1900 ca. t/m 1917 ca.');

    const bold = filePage(8, 'Van der Pekstraat gezien naar het noorden, Afb PRKBB00430000001.jpg', {
      em: {
        Credit: ARCHIVE_CREDIT,
        ImageDescription:
          '<b>Beschrijving:</b> Van der Pekstraat gezien naar het noorden<br><br><b>Documenttype:</b> prentbriefkaart<br><br><b>Datering:</b> 1948<br><br><b>Geografische naam:</b> Van der Pekstraat<br><br><b>Afbeeldingsbestand:</b> PRKBB00430000001<br>G',
        DateTimeOriginal: '1948',
      },
    });
    const b = recordFromPage(bold, 'saa') as ImageRecord;
    expect(b.kind).toBe('postcard');
    expect(b.placeHints.filter((h) => h.type === 'text' && h.field === 'place-label')).toEqual([{ type: 'text', field: 'place-label', text: 'Van der Pekstraat' }]);
    expect(b.placeHints.find((h) => h.type === 'text' && h.field === 'description')).toEqual({ type: 'text', field: 'description', text: 'Van der Pekstraat gezien naar het noorden' });
    expect(b.yearFrom).toBe(1948);
  });

  it('is undated for an unknown date and for the day of upload', () => {
    const unknown = recordFromPage(filePage(1, 'Dam.jpg', { em: { DateTimeOriginal: 'Datum onbekend' } }), 'na') as ImageRecord;
    expect(unknown.yearFrom).toBeUndefined();
    expect(unknown.yearTo).toBeUndefined();
    expect(unknown.dateText).toBe('Datum onbekend');
    const upload = recordFromPage(filePage(1, 'Dam.jpg', { em: { DateTimeOriginal: '25 juli 2005 (originele uploaddatum)' } }), 'na') as ImageRecord;
    expect(upload.yearFrom).toBeUndefined();
    const none = recordFromPage(filePage(1, 'Dam.jpg'), 'na') as ImageRecord;
    expect(none.yearFrom).toBeUndefined();
    expect(none.dateText).toBeUndefined();
    expect(none.description).toBeUndefined();
  });

  describe('a date that is open to one side, and a year no photo can have', () => {
    const BEFORE_1900 = 'voor 1900<div style="display: none;">date QS:P,+1900-00-00T00:00:00Z/7,P1326,+1900-00-00T00:00:00Z/9</div>';
    const AFTER_1906 = 'na 1906<div style="display: none;">date QS:P,+1906-00-00T00:00:00Z/7,P1319,+1906-00-00T00:00:00Z/9</div>';
    const PRINT = ['Prints in the Stadsarchief Amsterdam'];
    const dated = (date: string, over: { categories?: string[]; description?: string } = {}): ImageRecord =>
      recordFromPage(filePage(1, 'Dam.jpg', { em: { Credit: ARCHIVE_CREDIT, DateTimeOriginal: date, ...(over.description ? { ImageDescription: over.description } : {}) }, categories: over.categories }), 'saa') as ImageRecord;
    const years = (r: ImageRecord): (number | undefined)[] => [r.yearFrom, r.yearTo];

    it('reads "voor" as the 25 years up to the year and "na" as the 25 years from it', () => {
      const before = dated(BEFORE_1900);
      expect(years(before)).toEqual([1875, 1900]);
      expect(before.dateText).toBe('voor 1900');
      const after = dated(AFTER_1906);
      expect(years(after)).toEqual([1906, 1931]);
      expect(after.dateText).toBe('na 1906');
      expect(years(dated('na 1885'))).toEqual([1885, 1910]);
      expect(years(dated('voor 1905'))).toEqual([1880, 1905]);
      expect(years(dated('voor 1652', { categories: PRINT }))).toEqual([1627, 1652]);
      // the English wording, should the page come without the Dutch one
      expect(years(dated('before 1900'))).toEqual([1875, 1900]);
      expect(years(dated('after 1906'))).toEqual([1906, 1931]);
    });

    it('does not stretch a side that the text gives', () => {
      expect(years(dated('in of na 1899 - in of voor 1907'))).toEqual([1899, 1907]);
      expect(years(dated('na 1880 en voor 1900'))).toEqual([1880, 1900]);
    });

    it('reads the date line of the description block the same way', () => {
      const r = dated('', { description: 'Beschrijving De Dam<br>\nDocumenttype foto<br>\nDatering voor 1900<br>\nAfbeeldingsbestand 010005000406' });
      expect(years(r)).toEqual([1875, 1900]);
      expect(r.dateText).toBe('voor 1900');
    });

    it('leaves every other wording as it was', () => {
      expect(years(dated('1907'))).toEqual([1907, 1907]);
      expect(years(dated('ca. 1910'))).toEqual([1905, 1915]);
      expect(years(dated('tussen 1866 en 1890'))).toEqual([1866, 1890]);
      // "voorstelling" (what the picture shows) starts with the same letters and is no "voor"
      expect(years(dated('voorstelling: 1775', { categories: PRINT }))).toEqual([1775, 1775]);
      expect(years(dated('voorjaar 1900'))).toEqual([1900, 1900]);
      // a day of upload stays no date, whatever stands before it
      expect(years(dated('voor 25 juli 2005 (originele uploaddatum)'))).toEqual([undefined, undefined]);
    });

    it('leaves a photo or postcard undated when its date holds a year before 1400, and keeps the wording', () => {
      // "voor 1410" reaches back to 1385: fine for a print, a typing error on a photo
      expect(years(dated('voor 1410', { categories: PRINT }))).toEqual([1385, 1410]);
      const photo = dated('voor 1410');
      expect(photo.kind).toBe('photo');
      expect(years(photo)).toEqual([undefined, undefined]);
      expect(photo.dateText).toBe('voor 1410');
      const postcard = dated('', { description: 'Beschrijving De Dam<br>\nDocumenttype prentbriefkaart<br>\nDatering voor 1410<br>\nAfbeeldingsbestand 010005000406' });
      expect(postcard.kind).toBe('postcard');
      expect(years(postcard)).toEqual([undefined, undefined]);
      expect(postcard.dateText).toBe('voor 1410');
      expect(years(dated('ca. 1402'))).toEqual([undefined, undefined]);
      expect(years(dated('ca. 1402', { categories: PRINT }))).toEqual([1397, 1407]);
      // a year typed wrong: no year is guessed
      const typo = dated('0190');
      expect(years(typo)).toEqual([undefined, undefined]);
      expect(typo.dateText).toBe('0190');
      expect(years(dated('voor 190'))).toEqual([undefined, undefined]);
      expect(years(dated('na 1250'))).toEqual([undefined, undefined]);
      // the widest of the date field and the date line is checked, not each on its own
      const both = dated('1905', { description: 'Beschrijving De Dam<br>\nDocumenttype foto<br>\nDatering voor 1410<br>\nAfbeeldingsbestand 010005000406' });
      expect(years(both)).toEqual([undefined, undefined]);
      expect(both.dateText).toBe('voor 1410');
    });
  });

  describe('text hints only for a picture of Amsterdam', () => {
    const textHints = (r: ImageRecord) => r.placeHints.filter((h) => h.type === 'text');
    const naPage = (name: string, locatie: string | null, beschrijving: string) =>
      filePage(1, name, {
        em: { LicenseShortName: 'CC0', License: 'cc0', ImageDescription: `Collectie / Archief : Fotocollectie Anefo<br>\nBeschrijving : ${beschrijving}<br>\nDatum : 20 juni 1951<br>\n${locatie === null ? '' : `Locatie : ${locatie}<br>\n`}Bestanddeelnummer : 904-6260` },
      });

    it('Nationaal Archief: the place line must say Amsterdam', () => {
      expect(textHints(recordFromPage(naPage('Kerkstraat, Bestanddeelnr 1.jpg', 'Amsterdam, Noord-Holland', 'Kerkstraat'), 'na') as ImageRecord)).toHaveLength(2);
      expect(textHints(recordFromPage(naPage('Kerkstraat, Bestanddeelnr 1.jpg', 'Amsterdam', 'Kerkstraat'), 'na') as ImageRecord)).toHaveLength(2);
      // found because "Amsterdam" is in the name, but the picture is of another place
      expect(textHints(recordFromPage(naPage('Schip op Amsterdam-Rijnkanaal bij Kerkstraat, Bestanddeelnr 1.jpg', 'Amsterdam-Rijnkanaal, Utrecht (stad)', 'Schip op het kanaal bij de Kerkstraat'), 'na') as ImageRecord)).toEqual([]);
      expect(textHints(recordFromPage(naPage('Elftal uit Amsterdam in de Kerkstraat, Bestanddeelnr 1.jpg', 'Haarlem, Noord-Holland', 'Elftal uit Amsterdam in de Kerkstraat'), 'na') as ImageRecord)).toEqual([]);
      // without a place line the words of the caption decide
      expect(textHints(recordFromPage(naPage('Kerkstraat te Amsterdam, Bestanddeelnr 1.jpg', null, 'Kerkstraat te Amsterdam'), 'na') as ImageRecord)).toHaveLength(2);
      expect(textHints(recordFromPage(naPage('Kerkstraat, Bestanddeelnr 1.jpg', null, 'Kerkstraat'), 'na') as ImageRecord)).toEqual([]);
      expect(textHints(recordFromPage(naPage('Schip op Amsterdam-Rijnkanaal, Bestanddeelnr 1.jpg', null, 'Schip op Amsterdam-Rijnkanaal'), 'na') as ImageRecord)).toEqual([]);
    });

    it('a tree member from another collection needs the word Amsterdam, and "Stadsarchief Amsterdam" is not it', () => {
      const other = (name: string, description: string, categories: string[]) => recordFromPage(filePage(1, name, { em: { Credit: 'Rijksmuseum', ImageDescription: description }, categories }), 'saa') as ImageRecord;
      expect(textHints(other('Gezicht op de Kerkstraat.jpg', 'Gezicht op de Kerkstraat', ['Photographs by Andries Jager in the Rijksmuseum Amsterdam', 'Photographs in the Stadsarchief Amsterdam']))).toEqual([]);
      expect(textHints(other('Gezicht op de Kerkstraat te Amsterdam.jpg', 'Gezicht op de Kerkstraat', []))).toHaveLength(2);
      expect(textHints(other('Gezicht op de Kerkstraat.jpg', 'Gezicht op de Kerkstraat in het Amsterdamse centrum', []))).toHaveLength(2);
      expect(textHints(other('Gezicht op de Kerkstraat.jpg', 'Gezicht op de Kerkstraat', ['Kerkstraat, Amsterdam']))).toHaveLength(3);
      expect(textHints(other('Gezicht op de Kerkstraat.jpg', 'Gezicht op de Kerkstraat', ['1890 in Amsterdam']))).toHaveLength(2);
      expect(textHints(other('Souvenir de La Haye, Kerkstraat.jpg', 'Kerkstraat', ['Souvenir de La Haye']))).toEqual([]);
    });

    it('an archive file is of Amsterdam unless its place line or its categories name another town', () => {
      const archive = (description: string, categories: string[]) =>
        recordFromPage(filePage(1, 'Jacob Olie, Afb 10019A000001.jpg', { em: { Credit: ARCHIVE_CREDIT, ImageDescription: description }, categories }), 'saa') as ImageRecord;
      const block = (place: string) => `Beschrijving Kerkstraat met de kerk<br>\nDocumenttype foto<br>\nGeografische naam ${place}<br>\nAfbeeldingsbestand 10019A000001`;
      expect(textHints(archive(block('Kerkstraat'), ['Photographs by Jacob Olie']))).toHaveLength(3);
      expect(textHints(archive(block('Kerkstraat (Amsterdam)'), []))).toHaveLength(3);
      expect(textHints(archive(block('Kerkstraat (Abcoude)'), ['Photographs by Jacob Olie']))).toEqual([]);
      expect(textHints(archive(block('Charlotte van Montpensierlaan (Amstelveen)'), []))).toEqual([]);
      expect(textHints(archive('Kerkstraat met de kerk', ['Abcoude by Jacob Olie']))).toEqual([]);
      expect(textHints(archive('Kerkstraat met de kerk', ['Hilversum by Jacob Olie', 'Portrait photographs by Jacob Olie']))).toEqual([]);
      expect(textHints(archive('Kerkstraat met de kerk', ['Construction of the Kleine Sluis (IJmuiden)']))).toEqual([]);
      // a street called after a town is no other town, and a file in a street category of the city stays
      expect(textHints(archive('Haarlemmerstraat', ['Haarlemmerstraat, Amsterdam']))).toHaveLength(3);
      expect(textHints(archive('Utrechtsestraat hoek Kerkstraat', ['Photographs by George Hendrik Breitner in the Leiden University Library']))).toHaveLength(2);
      expect(textHints(archive('Kerkstraat', ['Abcoude by Jacob Olie', 'Kerkstraat, Amsterdam']))).toHaveLength(3);
      // the picture file itself can still be joined to its archive record
      expect(archive(block('Kerkstraat (Abcoude)'), []).archiveImageNumber).toBe('10019A000001');
    });

    it('the third set: the town in the file name must be Amsterdam, not a place called after it', () => {
      const rce = (name: string, categories: string[]) => recordFromPage(filePage(1, name, { em: { LicenseShortName: 'CC BY-SA 4.0', License: 'cc-by-sa-4.0', ImageDescription: 'Kerkstraat, paleis' }, categories }), 'rce') as ImageRecord;
      expect(textHints(rce('Voorgevel Kerkstraat 12 - Amsterdam - 20011913 - RCE.jpg', []))).toHaveLength(2);
      expect(textHints(rce('Voorgevels - Amsterdam - 20019519 - RCE (cropped).jpg', ['Gabriël Metsustraat 8, Amsterdam']))).toHaveLength(3);
      expect(textHints(rce('Gevelwand aan gracht, Oudezijds Voorburgwal 201 205 - Amsterdam, afgebroken in 1924-25 voor stadsuitbreiding, - 20326913 - RCE.jpg', []))).toHaveLength(2);
      // found by the word in the file name, but not in the city
      expect(textHints(rce('Punda, Fort Amsterdam, gouverneurs paleis, deur naar eetzaal, halzijde - 20652423 - RCE.jpg', ['Fort Amsterdam, Curaçao', 'Stadhuis, Willemstad']))).toEqual([]);
      expect(textHints(rce('Kerkstraat 12 - Nieuw-Amsterdam - 20012345 - RCE.jpg', ['Rijksmonumenten in Emmen']))).toEqual([]);
      expect(textHints(rce('Sluis in het Amsterdam-Rijnkanaal, Kerkstraat - Wijk bij Duurstede - 20012346 - RCE.jpg', []))).toEqual([]);
      // a file name of another form counts when a category places it in the city
      expect(textHints(rce('Kerkstraat 12, Amsterdam, 20012347, RCE.jpg', ['Rijksmonumenten in Amsterdam']))).toHaveLength(2);
      expect(textHints(rce('Kerkstraat 12, 20012348, RCE.jpg', ['Kerkstraat, Amsterdam']))).toHaveLength(3);
    });

    it('keeps a position even when the words are not used', () => {
      const page = naPage('Kerkstraat, Bestanddeelnr 1.jpg', 'Haarlem, Noord-Holland', 'Kerkstraat');
      page.coordinates = [{ lat: 52.38, lon: 4.63, primary: false, type: 'landmark', globe: 'earth' }];
      expect((recordFromPage(page, 'na') as ImageRecord).placeHints).toEqual([{ type: 'coords', lon: 4.63, lat: 52.38, of: 'object' }]);
    });
  });

  it('never points a picture address at an archive host', () => {
    for (const r of [recordFromPage(archivePage(), 'saa'), recordFromPage(rcePage(), 'rce')] as ImageRecord[]) {
      for (const url of [r.thumbUrl, r.printUrl, r.recordUrl]) expect(url).toMatch(/^https:\/\/(commons|upload)\.wikimedia\.org\//);
    }
  });
});

describe('recordFromPage after the audit of the real output', () => {
  const PRINT = ['Prints in the Stadsarchief Amsterdam'];
  const block = (lines: string[]): string => ['Beschrijving De Dam', 'Documenttype tekening', ...lines, 'Afbeeldingsbestand 010005000406'].join('<br>\n');
  const page = (date: string, o: { description?: string; artist?: string; categories?: string[]; set?: 'saa' | 'na' } = {}): ImageRecord =>
    recordFromPage(
      filePage(1, 'Dam.jpg', {
        em: { Credit: ARCHIVE_CREDIT, ...(date ? { DateTimeOriginal: date } : {}), ...(o.description ? { ImageDescription: o.description } : {}), ...(o.artist ? { Artist: o.artist } : {}) },
        categories: o.categories ?? PRINT,
      }),
      o.set ?? 'saa',
    ) as ImageRecord;
  const years = (r: ImageRecord): (number | undefined)[] => [r.yearFrom, r.yearTo];

  describe('the date line and the date field', () => {
    it('uses the date line when it gives years, so that the years follow from the wording that is kept', () => {
      // Five drawings of one album: the field of the page says 1630, the archive's own line 1700 to 1800.
      const album = page('1630', { description: block(['Datering 1700 t/m 1800']) });
      expect(years(album)).toEqual([1700, 1800]);
      expect(album.dateText).toBe('1700 t/m 1800');
      const estimate = page('2003', { description: block(['Datering Onbekend, geschat begin jaren 1960']) });
      expect(years(estimate)).toEqual([1960, 1960]);
      // The wider line still wins over a narrower field, as before.
      expect(years(page('1900', { description: block(['Datering 1900 ca. t/m 1917 ca.']) }))).toEqual([1895, 1922]);
    });

    it('uses the date field when the line gives no year, and keeps the wording the years come from', () => {
      const r = page('1905', { description: block(['Datering onbekend']) });
      expect(years(r)).toEqual([1905, 1905]);
      expect(r.dateText).toBe('1905');
      const neither = page('Datum onbekend', { description: block(['Datering onbekend']) });
      expect(years(neither)).toEqual([undefined, undefined]);
      expect(neither.dateText).toBe('onbekend');
    });
  });

  describe('a date field that is the moment of the scan', () => {
    it('is no date of the picture when it carries a clock time', () => {
      const scan = page('2016-06-09 16:16:26');
      expect(years(scan)).toEqual([undefined, undefined]);
      expect(scan.dateText).toBe('2016-06-09 16:16:26');
      expect(years(page('2016:06:09 16:16:26'))).toEqual([undefined, undefined]);
      expect(years(page('2014-03-01T09:05:00'))).toEqual([undefined, undefined]);
      expect(years(page('2016-06-09 16:16:26', { set: 'na' }))).toEqual([undefined, undefined]);
    });

    it('falls back to the date line', () => {
      const r = page('2018-01-15 11:02:45', { description: block(['Datering 1939']) });
      expect(years(r)).toEqual([1939, 1939]);
      expect(r.dateText).toBe('1939');
    });

    it('leaves a date without a clock time alone', () => {
      expect(years(page('1951-06-20'))).toEqual([1951, 1951]);
      expect(years(page('1926-10'))).toEqual([1926, 1926]);
      expect(years(page('20 maart 1897'))).toEqual([1897, 1897]);
    });
  });

  describe('"voor 1946" and "voor 1948" in the date field', () => {
    it('are the ground for the licence that the upload wrote there, not the date of the picture', () => {
      for (const wording of ['voor 1948', 'voor 1946', 'Voor 1948', 'voor 1948<div style="display: none;">date QS:P,+1948-00-00T00:00:00Z/7,P1326,+1948-00-00T00:00:00Z/9</div>']) {
        const r = page(wording);
        expect(years(r), wording).toEqual([undefined, undefined]);
        expect(r.dateText?.toLowerCase(), wording).toBe(wording.slice(0, 9).toLowerCase());
      }
    });

    it('give way to the date line of the archive', () => {
      const r = page('voor 1948', { description: block(['Datering 1890 ca.']) });
      expect(years(r)).toEqual([1885, 1895]);
      expect(r.dateText).toBe('1890 ca.');
    });

    it('leave every other "voor" as it was', () => {
      expect(years(page('voor 1947'))).toEqual([1922, 1947]);
      expect(years(page('voor 1900'))).toEqual([1875, 1900]);
      expect(years(page('', { description: block(['Datering voor 1948']) }))).toEqual([1923, 1948]);
    });
  });

  describe('the life years in the maker line of the description block', () => {
    it('give the death year of the maker when the field "Artist" has none', () => {
      const r = page('1910', { artist: 'Misset, H.M.J.', description: block(['Vervaardiger Misset, H.M.J. (Herman; 1875-1958)']) });
      expect(r.makerDeathYear).toBe(1958);
      expect(r.makers).toEqual(['H.M.J. Misset']);
      const withoutArtist = page('1910', { description: block(['Vervaardiger Misset, H.M.J. (Herman; 1875-1958)']) });
      expect(withoutArtist.makerDeathYear).toBe(1958);
    });

    it('take the latest of several makers, and of the line and the field', () => {
      const two = page('1930', { description: block(['Vervaardiger Misset, H.M.J. (Herman; 1875-1958)', 'Swaager, N. (Nico; 1910-1983)']) });
      expect(two.makerDeathYear).toBe(1983);
      const both = page('1930', { artist: 'Busselman, Frans (1927-1993)', description: block(['Vervaardiger Misset, H.M.J. (Herman; 1875-1958)']) });
      expect(both.makerDeathYear).toBe(1993);
      const fieldLater = page('1930', { artist: 'Misset, H.M.J. (Herman; 1875-1958)', description: block(['Vervaardiger Olie, J. (Jacob; 1834-1905)']) });
      expect(fieldLater.makerDeathYear).toBe(1958);
    });

    it('do not take the years of the person portrayed, of a firm, or years that are no life span', () => {
      expect(page('1910', { description: block(['Vervaardiger Onbekend', 'Geportretteerde Ruijter, M. A. de (Michiel; 1607-1676)']) }).makerDeathYear).toBeUndefined();
      expect(page('1910', { description: block(['Vervaardiger Gebr. Douwes (1805-1970)']) }).makerDeathYear).toBeUndefined();
      expect(page('1910', { description: block(['Vervaardiger Jansen, P. (1900-1905)']) }).makerDeathYear).toBeUndefined();
      expect(page('1910', { description: block(['Vervaardiger Jansen, P.']) }).makerDeathYear).toBeUndefined();
    });
  });
});

describe('mergePages', () => {
  it('joins the parts of one file that arrive in several answers', () => {
    const first = { query: { pages: [{ pageid: 1, title: 'File:A.jpg', imageinfo: [{ width: 10 }], categories: [{ ns: 14, title: 'Category:X' }] }, { pageid: 2, title: 'File:B.jpg', imageinfo: [{ width: 20 }] }] } };
    const second = { query: { pages: [{ pageid: 1, title: 'File:A.jpg', categories: [{ ns: 14, title: 'Category:Y' }, { ns: 14, title: 'Category:X' }] }, { pageid: 2, title: 'File:B.jpg', categories: [{ ns: 14, title: 'Category:Z' }], coordinates: [{ lat: 1, lon: 2 }] }] } };
    const merged = mergePages([first, second]);
    expect([...merged.keys()]).toEqual([1, 2]);
    expect(merged.get(1).imageinfo).toEqual([{ width: 10 }]);
    expect(merged.get(1).categories.map((c: any) => c.title)).toEqual(['Category:X', 'Category:Y']);
    expect(merged.get(2).categories.map((c: any) => c.title)).toEqual(['Category:Z']);
    expect(merged.get(2).coordinates).toEqual([{ lat: 1, lon: 2 }]);
  });
});

// ---------------------------------------------------------------------------------------------
// Harvest, with a stand-in for the network

interface Step {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  text?: string;
  throws?: string;
}

function fakeNet(steps: Step[] | ((url: URL, n: number) => Step)) {
  const events: (['fetch', string] | ['sleep', number])[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let n = 0;
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    events.push(['fetch', url]);
    expect(new Headers(init?.headers).get('user-agent')).toBe('photo-map-prototype/0.1 (data check script)');
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await Promise.resolve();
    inFlight--;
    const step = typeof steps === 'function' ? steps(new URL(url), n++) : steps[n++];
    if (!step) throw new Error(`unexpected request ${n}: ${url}`);
    if (step.throws) throw new Error(step.throws);
    const body = step.text ?? JSON.stringify(step.json ?? {});
    return new Response(body, { status: step.status ?? 200, headers: step.headers });
  }) as typeof fetch;
  const sleepImpl = async (ms: number): Promise<void> => {
    events.push(['sleep', ms]);
  };
  return {
    fetchImpl,
    sleepImpl,
    events,
    urls: () => events.filter((e) => e[0] === 'fetch').map((e) => new URL(e[1] as string)),
    sleeps: () => events.filter((e) => e[0] === 'sleep').map((e) => e[1] as number),
    maxInFlight: () => maxInFlight,
  };
}

const answer = (ids: number[], cont?: Record<string, string>) => ({
  ...(cont ? { continue: cont } : { batchcomplete: true }),
  query: { pages: ids.map((id) => filePage(id, `Dam ${id}.jpg`, { em: { Credit: ARCHIVE_CREDIT } })) },
});

const CATEGORY = 'Category:Maps in the Stadsarchief Amsterdam';

const pagesIn = (d: string): string[] => readdirSync(d).filter((f) => /^p\d+\.json\.gz$/.test(f)).sort();
const stateIn = (d: string): any => JSON.parse(readFileSync(join(d, 'state.json'), 'utf8'));
const idsIn = (d: string, file: string): number[] => JSON.parse(gunzipSync(readFileSync(join(d, file))).toString('utf8')).query.pages.map((p: any) => p.pageid);

/**
 * The request of a search listing as the code wrote it into state.json before a stable order was
 * asked for (taken from a run of that code): the same request, without the order.
 */
const SAVED_WITHOUT_ORDER = {
  rceA: String.raw`{"action":"query","generator":"search","gsrsearch":"incategory:\"Images from the Rijksdienst voor het Cultureel Erfgoed\" intitle:Amsterdam prefix:File:A","gsrnamespace":"6","prop":"imageinfo|coordinates|categories","iiprop":"url|size|mime|sha1|extmetadata","iiextmetadatalanguage":"nl","coprop":"type|name|dim|globe","coprimary":"all","colimit":"500","cllimit":"500","clshow":"!hidden"}`,
  outsideTree: String.raw`{"action":"query","generator":"search","gsrsearch":"insource:\"archief.amsterdam\" -deepcat:\"Stadsarchief Amsterdam\"","gsrnamespace":"6","prop":"imageinfo|coordinates|categories","iiprop":"url|size|mime|sha1|extmetadata","iiextmetadatalanguage":"nl","coprop":"type|name|dim|globe","coprimary":"all","colimit":"500","cllimit":"500","clshow":"!hidden"}`,
};

/** A listing folder with one saved page, the way an earlier run left it. */
function plantListing(listingDir: string, query: string, ids: number[], cont: Record<string, string> | null): void {
  mkdirSync(listingDir, { recursive: true });
  writeFileSync(join(listingDir, 'p00001.json.gz'), gzipSync(JSON.stringify(answer(ids, cont ?? undefined))));
  writeFileSync(join(listingDir, 'state.json'), JSON.stringify({ label: 'planted', query, done: cont === null, pages: 1, items: ids.length, continue: cont, updatedAt: '2026-12-30T00:00:00.000Z' }, null, 1));
}

describe('harvest of one category', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'commons-test-'));
    resetHostState();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const listingDir = (): string => {
    const base = join(dir, 'saa', 'files');
    const names = readdirSync(base);
    expect(names).toHaveLength(1);
    return join(base, names[0]);
  };
  it('asks the way the contract says, one request at a time, and saves every answer', async () => {
    const net = fakeNet([{ json: answer([1, 2], { gcmcontinue: 'file|AAA|3', continue: 'gcmcontinue||' }) }, { json: answer([3]) }]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    expect(await h.category(CATEGORY)).toBe('done');

    const [first, second] = net.urls();
    expect(first.origin + first.pathname).toBe('https://commons.wikimedia.org/w/api.php');
    expect(Object.fromEntries(first.searchParams)).toEqual({
      format: 'json',
      formatversion: '2',
      maxlag: '5',
      action: 'query',
      generator: 'categorymembers',
      gcmtitle: CATEGORY,
      gcmtype: 'file',
      gcmlimit: '100',
      prop: 'imageinfo|coordinates|categories',
      iiprop: 'url|size|mime|sha1|extmetadata',
      iiextmetadatalanguage: 'nl',
      coprop: 'type|name|dim|globe',
      coprimary: 'all',
      colimit: '500',
      cllimit: '500',
      clshow: '!hidden',
    });
    expect(second.searchParams.get('gcmcontinue')).toBe('file|AAA|3');
    expect(second.searchParams.get('continue')).toBe('gcmcontinue||');
    expect(net.maxInFlight()).toBe(1);
    // the pause between two requests to the host
    expect(net.sleeps()).toEqual([1000]);

    const d = listingDir();
    expect(pagesIn(d)).toEqual(['p00001.json.gz', 'p00002.json.gz']);
    expect(idsIn(d, 'p00001.json.gz')).toEqual([1, 2]);
    expect(idsIn(d, 'p00002.json.gz')).toEqual([3]);
    expect(stateIn(d)).toMatchObject({ label: CATEGORY, done: true, pages: 2, items: 3, continue: null });
  });

  it('sends only the newest continue token, not keys of an earlier answer', async () => {
    const net = fakeNet([
      { json: answer([1], { clcontinue: '1|Foo', continue: '||imageinfo|coordinates' }) },
      { json: answer([1], { gcmcontinue: 'file|BBB|2', continue: 'gcmcontinue||' }) },
      { json: answer([2]) },
    ]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    await h.category(CATEGORY);
    const urls = net.urls();
    expect(urls[1].searchParams.get('clcontinue')).toBe('1|Foo');
    expect(urls[1].searchParams.has('gcmcontinue')).toBe(false);
    expect(urls[2].searchParams.get('gcmcontinue')).toBe('file|BBB|2');
    expect(urls[2].searchParams.has('clcontinue')).toBe(false);
  });

  it('sleeps as long as a 429 says and then repeats the same request', async () => {
    const net = fakeNet([
      { json: answer([1], { gcmcontinue: 'file|AAA|2', continue: 'gcmcontinue||' }) },
      { status: 429, headers: { 'retry-after': '30' }, text: 'You are making too many requests to the API.' },
      { json: answer([2]) },
    ]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    expect(await h.category(CATEGORY)).toBe('done');

    const fetches = net.events.map((e, i) => [e, i] as const).filter(([e]) => e[0] === 'fetch');
    expect(fetches).toHaveLength(3);
    expect(fetches[2][0][1]).toBe(fetches[1][0][1]);
    const between = net.events.slice(fetches[1][1] + 1, fetches[2][1]);
    expect(between).toEqual([['sleep', 30_000]]);
    expect(net.maxInFlight()).toBe(1);

    const d = listingDir();
    expect(pagesIn(d)).toEqual(['p00001.json.gz', 'p00002.json.gz']);
    expect(stateIn(d)).toMatchObject({ done: true, pages: 2, items: 2 });
  });

  it('waits longer and longer when the host keeps refusing with a short wait', async () => {
    const refuse = { status: 429, headers: { 'retry-after': '1' }, text: 'Too many requests' };
    const net = fakeNet([refuse, refuse, refuse, refuse, { json: answer([1]) }]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    await h.category(CATEGORY);
    const waits: number[] = [];
    let sum = 0;
    for (const e of net.events) {
      if (e[0] === 'sleep') sum += e[1];
      else {
        waits.push(sum);
        sum = 0;
      }
    }
    // before request 2, 3, 4, 5: never shorter than before, never shorter than the host asked
    expect(waits.slice(1)).toEqual([2000, 4000, 8000, 16000]);
  });

  it('gives up on a host that refuses again and again, and keeps what it has', async () => {
    const net = fakeNet(() => ({ status: 429, headers: { 'retry-after': '5' }, text: 'Too many requests' }));
    const h = new CommonsHarvester({ rawDir: dir, ...net, maxRateLimited: 3 });
    await expect(h.category(CATEGORY)).rejects.toThrow(/429|too many|rate/i);
    expect(net.urls()).toHaveLength(3);
  });

  it('continues after an interruption with the saved token, without a gap or a double page', async () => {
    const run1 = fakeNet([{ json: answer([1, 2], { gcmcontinue: 'file|AAA|3', continue: 'gcmcontinue||' }) }, { status: 400, text: 'Bad request' }]);
    await expect(new CommonsHarvester({ rawDir: dir, ...run1 }).category(CATEGORY)).rejects.toThrow(/400/);
    const d = listingDir();
    expect(pagesIn(d)).toEqual(['p00001.json.gz']);
    expect(stateIn(d)).toMatchObject({ done: false, pages: 1, continue: { gcmcontinue: 'file|AAA|3', continue: 'gcmcontinue||' } });

    // a file half written when the run stopped
    writeFileSync(join(d, 'p00002.json.gz.tmp'), 'half');

    resetHostState();
    const run2 = fakeNet([{ json: answer([3, 4], { gcmcontinue: 'file|BBB|5', continue: 'gcmcontinue||' }) }, { json: answer([5]) }]);
    expect(await new CommonsHarvester({ rawDir: dir, ...run2 }).category(CATEGORY)).toBe('done');
    const urls = run2.urls();
    expect(urls).toHaveLength(2);
    expect(urls[0].searchParams.get('gcmcontinue')).toBe('file|AAA|3');
    expect(urls[1].searchParams.get('gcmcontinue')).toBe('file|BBB|5');
    expect(pagesIn(d)).toEqual(['p00001.json.gz', 'p00002.json.gz', 'p00003.json.gz']);
    expect([...idsIn(d, 'p00001.json.gz'), ...idsIn(d, 'p00002.json.gz'), ...idsIn(d, 'p00003.json.gz')]).toEqual([1, 2, 3, 4, 5]);
    expect(stateIn(d)).toMatchObject({ done: true, pages: 3, items: 5, continue: null });

    // a third run has nothing to ask
    resetHostState();
    const run3 = fakeNet([]);
    expect(await new CommonsHarvester({ rawDir: dir, ...run3 }).category(CATEGORY)).toBe('done');
    expect(run3.urls()).toHaveLength(0);
  });

  it('asks a page again when the run stopped between saving the page and saving the state', async () => {
    const run1 = fakeNet([{ json: answer([1], { gcmcontinue: 'file|AAA|2', continue: 'gcmcontinue||' }) }, { status: 400, text: 'Bad request' }]);
    await expect(new CommonsHarvester({ rawDir: dir, ...run1 }).category(CATEGORY)).rejects.toThrow();
    const d = listingDir();
    // page 2 reached the disk, the state did not
    writeFileSync(join(d, 'p00002.json.gz'), readFileSync(join(d, 'p00001.json.gz')));

    resetHostState();
    const run2 = fakeNet([{ json: answer([2]) }]);
    await new CommonsHarvester({ rawDir: dir, ...run2 }).category(CATEGORY);
    expect(run2.urls()[0].searchParams.get('gcmcontinue')).toBe('file|AAA|2');
    expect(pagesIn(d)).toEqual(['p00001.json.gz', 'p00002.json.gz']);
    expect(idsIn(d, 'p00002.json.gz')).toEqual([2]);
  });

  it('retries a 504 once and then asks for half as many files, for that request only', async () => {
    const slow = { status: 504, text: '{"httpCode":504,"httpReason":"upstream request timeout"}' };
    const net = fakeNet([slow, slow, { json: answer([1], { gcmcontinue: 'file|AAA|2', continue: 'gcmcontinue||' }) }, { json: answer([2]) }]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    expect(await h.category(CATEGORY)).toBe('done');
    const urls = net.urls();
    expect(urls.map((u) => u.searchParams.get('gcmlimit'))).toEqual(['100', '100', '50', '100']);
    expect(urls[2].searchParams.has('gcmcontinue')).toBe(false);
    expect(urls[3].searchParams.get('gcmcontinue')).toBe('file|AAA|2');
    expect(net.maxInFlight()).toBe(1);
    expect(stateIn(listingDir())).toMatchObject({ done: true, pages: 2 });
  });

  it('treats a timeout like a 504 and keeps halving', async () => {
    const net = fakeNet([{ throws: 'no data for 60000 ms' }, { throws: 'no data for 60000 ms' }, { throws: 'no data for 60000 ms' }, { throws: 'no data for 60000 ms' }, { json: answer([1]) }]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    await h.category(CATEGORY);
    expect(net.urls().map((u) => u.searchParams.get('gcmlimit'))).toEqual(['100', '100', '50', '50', '25']);
  });

  it('stops when one file at a time still fails', async () => {
    const net = fakeNet(() => ({ status: 504, text: 'upstream request timeout' }));
    const h = new CommonsHarvester({ rawDir: dir, ...net, limit: 4 });
    await expect(h.category(CATEGORY)).rejects.toThrow(/504/);
    expect(net.urls().map((u) => u.searchParams.get('gcmlimit'))).toEqual(['4', '4', '2', '2', '1', '1']);
  });

  it('does not save an error that comes with HTTP 200, and asks again when the wiki lags', async () => {
    const net = fakeNet([
      { headers: { 'retry-after': '5' }, json: { error: { code: 'maxlag', info: 'Waiting for a database server: 6 seconds lagged.' } } },
      { json: answer([1]) },
    ]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    expect(await h.category(CATEGORY)).toBe('done');
    const urls = net.urls();
    expect(urls).toHaveLength(2);
    expect(urls[1].href).toBe(urls[0].href);
    expect(net.sleeps()).toEqual([5000]);
    const d = listingDir();
    expect(pagesIn(d)).toEqual(['p00001.json.gz']);
    expect(idsIn(d, 'p00001.json.gz')).toEqual([1]);
  });

  it('stops at once when an answer points to a host that is never called', async () => {
    const net = fakeNet([{ status: 302, headers: { location: 'https://archief.amsterdam/beeldbank/' }, text: '' }, { json: answer([1]) }]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    await expect(h.category(CATEGORY)).rejects.toThrow(/refused host/);
    // not followed, not tried again with a smaller limit
    expect(net.urls()).toHaveLength(1);
    expect(net.urls()[0].hostname).toBe('commons.wikimedia.org');
    expect(existsSync(join(dir, 'saa', 'files')) ? pagesIn(listingDir()) : []).toEqual([]);
  });

  it('stops on an error it does not know', async () => {
    const net = fakeNet([{ json: { error: { code: 'badvalue', info: 'Unrecognized value for parameter "prop"' } } }]);
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    await expect(h.category(CATEGORY)).rejects.toThrow(/badvalue/);
    expect(existsSync(join(dir, 'saa', 'files')) ? pagesIn(listingDir()) : []).toEqual([]);
  });

  it('stops at the number of requests it was given and goes on from there next time', async () => {
    const steps = [
      { json: answer([1], { gcmcontinue: 'file|AAA|2', continue: 'gcmcontinue||' }) },
      { json: answer([2], { gcmcontinue: 'file|BBB|3', continue: 'gcmcontinue||' }) },
      { json: answer([3]) },
    ];
    const run1 = fakeNet(steps.slice(0, 2));
    const h1 = new CommonsHarvester({ rawDir: dir, ...run1, maxRequests: 2 });
    expect(await h1.category(CATEGORY)).toBe('stopped');
    expect(run1.urls()).toHaveLength(2);
    expect(h1.counts.answered).toBe(2);

    resetHostState();
    const run2 = fakeNet(steps.slice(2));
    expect(await new CommonsHarvester({ rawDir: dir, ...run2 }).category(CATEGORY)).toBe('done');
    expect(run2.urls()[0].searchParams.get('gcmcontinue')).toBe('file|BBB|3');
    expect(pagesIn(listingDir())).toHaveLength(3);
  });

  it('refuses to mix two different requests in one folder', async () => {
    const run1 = fakeNet([{ json: answer([1], { gcmcontinue: 'file|AAA|2', continue: 'gcmcontinue||' }) }]);
    const h1 = new CommonsHarvester({ rawDir: dir, ...run1, maxRequests: 1 });
    await h1.category(CATEGORY);
    const d = listingDir();
    const state = stateIn(d);
    state.query = state.query.replace('imageinfo', 'info');
    writeFileSync(join(d, 'state.json'), JSON.stringify(state));
    resetHostState();
    const run2 = fakeNet([]);
    await expect(new CommonsHarvester({ rawDir: dir, ...run2 }).category(CATEGORY)).rejects.toThrow(/another request/);
    expect(run2.urls()).toHaveLength(0);
  });
});

describe('harvest of the archive tree', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'commons-test-'));
    resetHostState();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const cat = (title: string, files: number, subcats: number) => ({ pageid: title.length, ns: 14, title: `Category:${title}`, categoryinfo: { size: files + subcats, pages: 0, files, subcats, hidden: false } });

  /** Answers like the API for a tree of three categories; `Top` has a child that is also its own grandchild. */
  const treeNet = () =>
    fakeNet((url) => {
      const q = url.searchParams;
      if (q.get('titles')) return { json: { batchcomplete: true, query: { pages: [cat('Top', 1, 2)] } } };
      if (q.get('gcmtype') === 'subcat') {
        if (q.get('gcmtitle') === 'Category:Top') return { json: { batchcomplete: true, query: { pages: [cat('Photos', 2, 1), cat('Empty', 0, 0)] } } };
        if (q.get('gcmtitle') === 'Category:Photos') return { json: { batchcomplete: true, query: { pages: [cat('By Olie', 1, 1)] } } };
        if (q.get('gcmtitle') === 'Category:By Olie') return { json: { batchcomplete: true, query: { pages: [cat('Photos', 2, 1)] } } };
      }
      if (q.get('gcmtype') === 'file') {
        if (q.get('gcmtitle') === 'Category:Top') return { json: answer([1]) };
        if (q.get('gcmtitle') === 'Category:Photos') return { json: answer([2, 3]) };
        if (q.get('gcmtitle') === 'Category:By Olie') return { json: answer([3]) };
      }
      if (q.get('generator') === 'search') return { json: { batchcomplete: true } };
      return { status: 400, text: `unexpected ${url.search}` };
    });

  it('walks the subcategories once each and then reads the files of every category that has some', async () => {
    const net = treeNet();
    const h = new CommonsHarvester({ rawDir: dir, ...net, scoutTree: null, rootCategory: 'Category:Top' });
    const result = await h.saa({ wikitext: false });
    expect(result.complete).toBe(true);
    const urls = net.urls();
    for (const u of urls) expect(u.origin + u.pathname).toBe('https://commons.wikimedia.org/w/api.php');
    expect(net.maxInFlight()).toBe(1);
    const subcatRequests = urls.filter((u) => u.searchParams.get('gcmtype') === 'subcat').map((u) => u.searchParams.get('gcmtitle'));
    expect(subcatRequests).toEqual(['Category:Top', 'Category:Photos', 'Category:By Olie']);
    const fileRequests = urls.filter((u) => u.searchParams.get('gcmtype') === 'file').map((u) => u.searchParams.get('gcmtitle'));
    expect(fileRequests).toEqual(['Category:Top', 'Category:Photos', 'Category:By Olie']);

    const tree = JSON.parse(readFileSync(join(dir, 'saa', 'tree.json'), 'utf8'));
    expect(tree.complete).toBe(true);
    expect(tree.categories.map((c: any) => [c.title, c.files, c.depth])).toEqual([
      ['Category:Top', 1, 0],
      ['Category:Photos', 2, 1],
      ['Category:Empty', 0, 1],
      ['Category:By Olie', 1, 2],
    ]);

    // a second run asks nothing
    resetHostState();
    const again = fakeNet([]);
    const result2 = await new CommonsHarvester({ rawDir: dir, ...again, scoutTree: null, rootCategory: 'Category:Top' }).saa({ wikitext: false });
    expect(result2.complete).toBe(true);
    expect(again.urls()).toHaveLength(0);
  });

  it('uses a category list that is already on disk instead of walking', async () => {
    const scout = join(dir, 'scout-tree.json');
    writeFileSync(
      scout,
      JSON.stringify({
        'Category:Top': { depth: 0, files: 1, subcats: 1, parents: [] },
        'Category:Photos': { depth: 1, files: 2, subcats: 0, parents: ['Category:Top'] },
        'Category:Empty': { depth: 1, files: 0, subcats: 0, parents: ['Category:Top'] },
      }),
    );
    const net = treeNet();
    const h = new CommonsHarvester({ rawDir: dir, ...net, scoutTree: scout, rootCategory: 'Category:Top' });
    await h.saa({ wikitext: false, outsideTree: false });
    const urls = net.urls();
    expect(urls.every((u) => u.searchParams.get('gcmtype') === 'file')).toBe(true);
    expect(urls.map((u) => u.searchParams.get('gcmtitle'))).toEqual(['Category:Top', 'Category:Photos']);
  });

  it('spreads a small number of requests over the categories', async () => {
    const net = fakeNet((url) => {
      const q = url.searchParams;
      const n = Number(q.get('gcmcontinue') ?? '0');
      return { json: answer([n + (q.get('gcmtitle') === 'Category:Top' ? 100 : 200)], { gcmcontinue: String(n + 1), continue: 'gcmcontinue||' }) };
    });
    const scout = join(dir, 'scout-tree.json');
    writeFileSync(scout, JSON.stringify({ 'Category:Top': { depth: 0, files: 900, subcats: 1, parents: [] }, 'Category:Photos': { depth: 1, files: 900, subcats: 0, parents: ['Category:Top'] } }));
    const h = new CommonsHarvester({ rawDir: dir, ...net, scoutTree: scout, rootCategory: 'Category:Top', maxRequests: 5, perListing: 2 });
    const result = await h.saa({ wikitext: false, outsideTree: false });
    expect(result.complete).toBe(false);
    expect(net.urls().map((u) => u.searchParams.get('gcmtitle'))).toEqual(['Category:Top', 'Category:Top', 'Category:Photos', 'Category:Photos']);
  });

  describe('the files outside the tree, found by searching', () => {
    const OUTSIDE = 'insource:"archief.amsterdam" -deepcat:"Stadsarchief Amsterdam"';
    const oneCategory = (): string => {
      const scout = join(dir, 'scout-tree.json');
      writeFileSync(scout, JSON.stringify({ 'Category:Top': { depth: 0, files: 1, subcats: 0, parents: [] } }));
      return scout;
    };
    /** The category has one file; the search has three pages of one file each. */
    const searchNet = () =>
      fakeNet((url) => {
        const q = url.searchParams;
        if (q.get('gcmtype') === 'file') return { json: answer([1]) };
        if (q.get('generator') === 'search' && q.get('gsrsearch') === OUTSIDE) {
          const offset = Number(q.get('gsroffset') ?? '0');
          return { json: answer([10 + offset], offset < 2 ? { gsroffset: String(offset + 1), continue: 'gsroffset||' } : undefined) };
        }
        return { status: 400, text: `unexpected ${url.search}` };
      });
    const searches = (net: ReturnType<typeof fakeNet>) => net.urls().filter((u) => u.searchParams.get('generator') === 'search').map((u) => [u.searchParams.get('gsroffset'), u.searchParams.get('gsrsort')]);

    it('are listed in a stable order, oldest file first, also after an interruption', async () => {
      const scout = oneCategory();
      const run1 = searchNet();
      const first = await new CommonsHarvester({ rawDir: dir, ...run1, scoutTree: scout, rootCategory: 'Category:Top', maxRequests: 2 }).saa({ wikitext: false });
      expect(first.complete).toBe(false);
      expect(searches(run1)).toEqual([[null, 'create_timestamp_asc']]);

      resetHostState();
      const run2 = searchNet();
      const second = await new CommonsHarvester({ rawDir: dir, ...run2, scoutTree: scout, rootCategory: 'Category:Top' }).saa({ wikitext: false });
      expect(second.complete).toBe(true);
      expect(searches(run2)).toEqual([
        ['1', 'create_timestamp_asc'],
        ['2', 'create_timestamp_asc'],
      ]);
      const d = join(dir, 'saa', 'search', 'outside-tree');
      expect([...idsIn(d, 'p00001.json.gz'), ...idsIn(d, 'p00002.json.gz'), ...idsIn(d, 'p00003.json.gz')]).toEqual([10, 11, 12]);
      expect(JSON.parse(stateIn(d).query).gsrsort).toBe('create_timestamp_asc');
    });

    it('go on in the old order when the listing was started before the stable order was asked for', async () => {
      const scout = oneCategory();
      const d = join(dir, 'saa', 'search', 'outside-tree');
      plantListing(d, SAVED_WITHOUT_ORDER.outsideTree, [10], { gsroffset: '1', continue: 'gsroffset||' });

      const net = searchNet();
      const result = await new CommonsHarvester({ rawDir: dir, ...net, scoutTree: scout, rootCategory: 'Category:Top' }).saa({ wikitext: false });
      expect(result.complete).toBe(true);
      // from the saved token, and without the order: a new order halfway would skip and repeat files
      expect(searches(net)).toEqual([
        ['1', null],
        ['2', null],
      ]);
      expect(pagesIn(d)).toEqual(['p00001.json.gz', 'p00002.json.gz', 'p00003.json.gz']);
      expect([...idsIn(d, 'p00001.json.gz'), ...idsIn(d, 'p00002.json.gz'), ...idsIn(d, 'p00003.json.gz')]).toEqual([10, 11, 12]);
      expect(stateIn(d)).toMatchObject({ done: true, pages: 3, items: 3, continue: null, query: SAVED_WITHOUT_ORDER.outsideTree });
    });
  });

  it('asks for the page text of archive files that still have no number, fifty at a time', async () => {
    const scout = join(dir, 'scout-tree.json');
    writeFileSync(scout, JSON.stringify({ 'Category:Top': { depth: 0, files: 3, subcats: 0, parents: [] } }));
    const withNumber = filePage(1, 'X, Afb 010005000406.jpg', { em: { Credit: ARCHIVE_CREDIT } });
    const without = filePage(2, 'Echtpaar Jacob Wolf.jpg', { em: { Credit: '<a href="https://beta.archief.amsterdam/detail/f555e417-cd9d-5af7-d86a-f00781f07031">x</a>' } });
    const notArchive = filePage(3, 'Rijksmuseum foto.jpg', { em: { Credit: 'Rijksmuseum' } });
    const net = fakeNet((url) => {
      const q = url.searchParams;
      if (q.get('gcmtype') === 'file') return { json: { batchcomplete: true, query: { pages: [withNumber, without, notArchive] } } };
      if (q.get('pageids')) return { json: { batchcomplete: true, query: { pages: [{ pageid: 2, ns: 6, title: 'File:Echtpaar Jacob Wolf.jpg', revisions: [{ slots: { main: { contentmodel: 'wikitext', content: '{{Photograph\n |accession number = 10019A001808\n}}' } } }] }] } } };
      return { status: 400, text: 'unexpected' };
    });
    const h = new CommonsHarvester({ rawDir: dir, ...net, scoutTree: scout, rootCategory: 'Category:Top' });
    const result = await h.saa({ outsideTree: false });
    expect(result.complete).toBe(true);
    const textRequests = net.urls().filter((u) => u.searchParams.get('pageids'));
    expect(textRequests).toHaveLength(1);
    expect(textRequests[0].searchParams.get('pageids')).toBe('2');
    expect(textRequests[0].searchParams.get('prop')).toBe('revisions');
    expect(textRequests[0].searchParams.get('rvslots')).toBe('main');

    const out = join(dir, 'records');
    const stats = await normalizeCommons({ rawDir: dir, outDir: out, statsPath: join(dir, 'stats.json') });
    const saa: ImageRecord[] = [];
    for await (const r of readJsonl<ImageRecord>(join(out, 'commons-saa.jsonl.gz'))) saa.push(r);
    expect(saa.map((r) => [r.sourceId, r.archiveImageNumber])).toEqual([
      ['1', '010005000406'],
      ['2', '10019A001808'],
    ]);
    expect(stats.sources['commons-saa'].withImageNumber).toBe(2);
    expect(stats.sources['commons-other'].records).toBe(1);
  });
});

describe('harvest of a set that is found by searching', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'commons-test-'));
    resetHostState();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const hits = (n: number) => ({ batchcomplete: true, query: { searchinfo: { totalhits: n }, search: [] } });

  it('counts per first letter, skips empty letters and lists the rest with the saved continue token', async () => {
    const net = fakeNet((url) => {
      const q = url.searchParams;
      if (q.get('list') === 'search') {
        const s = q.get('srsearch') ?? '';
        expect(s.startsWith('incategory:"Images from the Rijksdienst voor het Cultureel Erfgoed" intitle:Amsterdam')).toBe(true);
        if (!s.includes('prefix:')) return { json: hits(3) };
        if (s.endsWith('prefix:File:A')) return { json: hits(2) };
        if (s.endsWith('prefix:File:B')) return { json: hits(0) };
        if (s.endsWith('prefix:File:C')) return { json: hits(1) };
        return { status: 400, text: `count not expected: ${s}` };
      }
      if (q.get('generator') === 'search') {
        const s = q.get('gsrsearch') ?? '';
        if (s.endsWith('prefix:File:A')) return q.get('gsroffset') ? { json: answer([11]) } : { json: answer([10], { gsroffset: '1', continue: 'gsroffset||' }) };
        if (s.endsWith('prefix:File:C')) return { json: answer([12]) };
      }
      return { status: 400, text: `unexpected ${url.search}` };
    });
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    const result = await h.searchSet('rce');
    expect(result.complete).toBe(true);
    const urls = net.urls();
    expect(net.maxInFlight()).toBe(1);
    // counting stops as soon as the letters counted hold every hit
    expect(urls.filter((u) => u.searchParams.get('list') === 'search')).toHaveLength(4);
    const listed = urls.filter((u) => u.searchParams.get('generator') === 'search');
    expect(listed.map((u) => [u.searchParams.get('gsrsearch')?.split('prefix:')[1], u.searchParams.get('gsroffset')])).toEqual([
      ['File:A', null],
      ['File:A', '1'],
      ['File:C', null],
    ]);
    expect(listed[0].searchParams.get('gsrnamespace')).toBe('6');
    expect(listed[0].searchParams.get('gsrlimit')).toBe('100');
    expect(listed[0].searchParams.get('prop')).toBe('imageinfo|coordinates|categories');

    const out = join(dir, 'records');
    await normalizeCommons({ rawDir: dir, outDir: out, statsPath: join(dir, 'stats.json') });
    const rce: ImageRecord[] = [];
    for await (const r of readJsonl<ImageRecord>(join(out, 'commons-rce.jsonl.gz'))) rce.push(r);
    expect(rce.map((r) => r.id)).toEqual(['commons-rce:10', 'commons-rce:11', 'commons-rce:12']);
  });

  describe('the order of a search listing', () => {
    const RCE_SEARCH = 'incategory:"Images from the Rijksdienst voor het Cultureel Erfgoed" intitle:Amsterdam';
    const listed = (net: ReturnType<typeof fakeNet>) =>
      net
        .urls()
        .filter((u) => u.searchParams.get('generator') === 'search')
        .map((u) => [u.searchParams.get('gsrsearch')?.split('prefix:')[1], u.searchParams.get('gsroffset'), u.searchParams.get('gsrsort')]);
    /** Counts on disk (letters A and C hold files), so a run goes straight to the listings. */
    const plantCounts = (): void => {
      mkdirSync(join(dir, 'rce'), { recursive: true });
      writeFileSync(join(dir, 'rce', 'counts-titel.json'), JSON.stringify({ search: RCE_SEARCH, total: 5, prefixes: { A: 3, B: 0, C: 2 }, uncovered: { '': 0 } }));
    };
    const letterDir = (letter: string): string => join(dir, 'rce', 'files', `titel-${slug(`prefix ${letter}`)}`);
    /** Letter A has three pages of one file each (10, 11, 12), letter C two (20, 21). */
    const lettersNet = () =>
      fakeNet((url) => {
        const q = url.searchParams;
        const s = q.get('gsrsearch') ?? '';
        const offset = Number(q.get('gsroffset') ?? '0');
        if (q.get('generator') === 'search' && s === `${RCE_SEARCH} prefix:File:A`) return { json: answer([10 + offset], offset < 2 ? { gsroffset: String(offset + 1), continue: 'gsroffset||' } : undefined) };
        if (q.get('generator') === 'search' && s === `${RCE_SEARCH} prefix:File:C`) return { json: answer([20 + offset], offset < 1 ? { gsroffset: String(offset + 1), continue: 'gsroffset||' } : undefined) };
        return { status: 400, text: `unexpected ${url.search}` };
      });

    it('is asked to be stable, oldest file first, for every listing of both sets', async () => {
      for (const set of ['na', 'rce'] as const) {
        resetHostState();
        const net = fakeNet((url) => {
          const q = url.searchParams;
          if (q.get('list') === 'search') return { json: hits(/prefix:File:[^A]$/.test(q.get('srsearch') ?? '') ? 0 : 2) };
          if (q.get('generator') === 'search') return q.get('gsroffset') ? { json: answer([11]) } : { json: answer([10], { gsroffset: '1', continue: 'gsroffset||' }) };
          return { status: 400, text: `unexpected ${url.search}` };
        });
        const result = await new CommonsHarvester({ rawDir: dir, ...net }).searchSet(set);
        expect(result.complete).toBe(true);
        const rows = listed(net);
        // the first set is two searches, the other one; each has one letter with two pages
        expect(rows).toHaveLength(set === 'na' ? 4 : 2);
        for (const [, , order] of rows) expect(order).toBe('create_timestamp_asc');
        // the order belongs to a listing: a count has none
        const counted = net.urls().filter((u) => u.searchParams.get('list') === 'search');
        expect(counted.length).toBeGreaterThan(0);
        for (const u of counted) expect([...u.searchParams.keys()].filter((k) => /sort/.test(k))).toEqual([]);
        for (const name of readdirSync(join(dir, set, 'files'))) expect(JSON.parse(stateIn(join(dir, set, 'files', name)).query).gsrsort).toBe('create_timestamp_asc');
      }
    });

    it('stays as it was in a listing that has saved pages from before, until that listing is complete', async () => {
      plantCounts();
      // letter A was started by the code that did not ask for an order: one page of three is on disk
      plantListing(letterDir('A'), SAVED_WITHOUT_ORDER.rceA, [10], { gsroffset: '1', continue: 'gsroffset||' });

      // the next run stops after one answer
      const run1 = lettersNet();
      const first = await new CommonsHarvester({ rawDir: dir, ...run1, maxRequests: 1 }).searchSet('rce');
      expect(first.complete).toBe(false);
      expect(listed(run1)).toEqual([['File:A', '1', null]]);
      expect(stateIn(letterDir('A'))).toMatchObject({ done: false, pages: 2, continue: { gsroffset: '2', continue: 'gsroffset||' }, query: SAVED_WITHOUT_ORDER.rceA });

      // the run after that finishes letter A in its old order and starts letter C in the stable one
      resetHostState();
      const run2 = lettersNet();
      const second = await new CommonsHarvester({ rawDir: dir, ...run2 }).searchSet('rce');
      expect(second).toEqual({ complete: true, listings: 2, listingsDone: 2 });
      expect(listed(run2)).toEqual([
        ['File:A', '2', null],
        ['File:C', null, 'create_timestamp_asc'],
        ['File:C', '1', 'create_timestamp_asc'],
      ]);

      // no gap, no page twice, and the saved request of the old listing is untouched
      const a = letterDir('A');
      expect(pagesIn(a)).toEqual(['p00001.json.gz', 'p00002.json.gz', 'p00003.json.gz']);
      expect([...idsIn(a, 'p00001.json.gz'), ...idsIn(a, 'p00002.json.gz'), ...idsIn(a, 'p00003.json.gz')]).toEqual([10, 11, 12]);
      expect(stateIn(a)).toMatchObject({ done: true, pages: 3, items: 3, continue: null, query: SAVED_WITHOUT_ORDER.rceA });
      expect(JSON.parse(stateIn(letterDir('C')).query).gsrsort).toBe('create_timestamp_asc');

      const out = join(dir, 'records');
      await normalizeCommons({ rawDir: dir, outDir: out, statsPath: join(dir, 'stats.json') });
      const rce: ImageRecord[] = [];
      for await (const r of readJsonl<ImageRecord>(join(out, 'commons-rce.jsonl.gz'))) rce.push(r);
      expect(rce.map((r) => r.sourceId)).toEqual(['10', '11', '12', '20', '21']);

      // a complete listing is never asked again, whatever order it was read in
      resetHostState();
      const run3 = fakeNet([]);
      expect((await new CommonsHarvester({ rawDir: dir, ...run3 }).searchSet('rce')).complete).toBe(true);
      expect(run3.urls()).toHaveLength(0);
    });

    it('does not excuse a folder whose saved pages belong to another search', async () => {
      plantCounts();
      plantListing(letterDir('A'), SAVED_WITHOUT_ORDER.rceA.replace('intitle:Amsterdam', 'intitle:Rotterdam'), [10], { gsroffset: '1', continue: 'gsroffset||' });
      const net = lettersNet();
      await expect(new CommonsHarvester({ rawDir: dir, ...net }).searchSet('rce')).rejects.toThrow(/another request/);
      expect(net.urls()).toHaveLength(0);
      expect(pagesIn(letterDir('A'))).toEqual(['p00001.json.gz']);
    });
  });

  it('waits and asks again when the search is too busy or gives no count', async () => {
    let n = 0;
    const net = fakeNet((url) => {
      const q = url.searchParams;
      if (q.get('list') === 'search') {
        n++;
        if (n === 1) return { json: { error: { code: 'cirrussearch-too-busy-error', info: 'Search is currently too busy. Please try again later.' } } };
        if (n === 2) return { json: { batchcomplete: true, query: { search: [] } } };
        return { json: hits(0) };
      }
      return { status: 400, text: 'unexpected' };
    });
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    const result = await h.searchSet('rce');
    expect(result.complete).toBe(true);
    const urls = net.urls();
    expect(urls).toHaveLength(3);
    expect(urls[1].href).toBe(urls[0].href);
    expect(urls[2].href).toBe(urls[0].href);
    expect(net.sleeps().filter((ms) => ms >= 20_000).length).toBeGreaterThanOrEqual(2);
  });

  it('splits a first letter that holds more than the search can page through', async () => {
    const net = fakeNet((url) => {
      const q = url.searchParams;
      if (q.get('list') === 'search') {
        const s = q.get('srsearch') ?? '';
        if (!s.includes('prefix:')) return { json: hits(12_000) };
        if (s.endsWith('prefix:File:A')) return { json: hits(12_000) };
        if (s.endsWith('prefix:File:Aa')) return { json: hits(7_000) };
        if (s.endsWith('prefix:File:Ab')) return { json: hits(5_000) };
      }
      if (q.get('generator') === 'search') return { json: answer([Number(q.get('gsrsearch')?.endsWith('Aa') ? 1 : 2)]) };
      return { status: 400, text: `unexpected ${url.search}` };
    });
    const h = new CommonsHarvester({ rawDir: dir, ...net });
    await h.searchSet('rce');
    const listed = net.urls().filter((u) => u.searchParams.get('generator') === 'search');
    expect(listed.map((u) => u.searchParams.get('gsrsearch')?.split('prefix:')[1])).toEqual(['File:Aa', 'File:Ab']);
  });
});

describe('normalizeCommons', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'commons-test-'));
    resetHostState();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes one record per file, whatever the number of categories it was found in', async () => {
    const scout = join(dir, 'scout-tree.json');
    writeFileSync(scout, JSON.stringify({ 'Category:Top': { depth: 0, files: 2, subcats: 1, parents: [] }, 'Category:Photos': { depth: 1, files: 2, subcats: 0, parents: ['Category:Top'] } }));
    const other = filePage(3, 'Rijksmuseum foto.jpg', { em: { Credit: 'Rijksmuseum', LicenseShortName: 'CC BY 4.0', License: 'cc-by-4.0' }, width: 800, height: 600 });
    const net = fakeNet((url) => {
      const q = url.searchParams;
      if (q.get('gcmtitle') === 'Category:Top') return { json: { batchcomplete: true, query: { pages: [archivePage(), other] } } };
      return { json: { batchcomplete: true, query: { pages: [archivePage(), filePage(9, 'Document.pdf', { mime: 'application/pdf' })] } } };
    });
    await new CommonsHarvester({ rawDir: dir, ...net, scoutTree: scout, rootCategory: 'Category:Top' }).saa({ wikitext: false, outsideTree: false });

    const out = join(dir, 'records');
    const stats = await normalizeCommons({ rawDir: dir, outDir: out, statsPath: join(dir, 'stats.json') });
    expect(readdirSync(out).sort()).toEqual(['commons-na.jsonl.gz', 'commons-other.jsonl.gz', 'commons-rce.jsonl.gz', 'commons-saa.jsonl.gz']);
    const read = async (name: string): Promise<ImageRecord[]> => {
      const list: ImageRecord[] = [];
      for await (const r of readJsonl<ImageRecord>(join(out, name))) list.push(r);
      return list;
    };
    expect((await read('commons-saa.jsonl.gz')).map((r) => r.id)).toEqual(['commons-saa:63290493']);
    expect((await read('commons-other.jsonl.gz')).map((r) => r.id)).toEqual(['commons-other:3']);
    expect(await read('commons-na.jsonl.gz')).toEqual([]);

    expect(stats.rows).toBe(4);
    expect(stats.files).toBe(3);
    expect(stats.notPictures).toBe(1);
    expect(stats.sources['commons-saa']).toMatchObject({ records: 1, withLicence: 1, open: 1, withPixelSize: 1, withImageNumber: 1, withYear: 1 });
    expect(stats.sources['commons-other']).toMatchObject({ records: 1, withLicence: 1, open: 0, withImageNumber: 0 });
    expect(JSON.parse(readFileSync(join(dir, 'stats.json'), 'utf8')).files).toBe(3);
  });

  it('writes empty files when nothing was harvested', async () => {
    mkdirSync(join(dir, 'saa'), { recursive: true });
    const out = join(dir, 'records');
    const stats = await normalizeCommons({ rawDir: dir, outDir: out, statsPath: join(dir, 'stats.json') });
    expect(stats.files).toBe(0);
    expect(readdirSync(out)).toHaveLength(4);
  });
});

describe('apiUrl', () => {
  it('always sends the fixed parameters', () => {
    const u = new URL(apiUrl({ action: 'query', titles: 'Category:A|Category:B' }));
    expect(u.origin + u.pathname).toBe('https://commons.wikimedia.org/w/api.php');
    expect(u.searchParams.get('format')).toBe('json');
    expect(u.searchParams.get('formatversion')).toBe('2');
    expect(u.searchParams.get('maxlag')).toBe('5');
    expect(u.searchParams.get('titles')).toBe('Category:A|Category:B');
  });
});
