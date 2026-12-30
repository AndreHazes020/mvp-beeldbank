import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ADDRESS_FILES,
  BAG_ADDRESS_URL,
  bagAddressFromFeature,
  bagAddressFromSummaryRow,
  bagNumberTable,
  buildAddresses,
  correctHisgisPoint,
  extentM,
  fetchAddressFiles,
  harvestOgcItems,
  hisgisPointsFromCsv,
  historicalAddresses,
  loadBagAddresses,
  loadGeocoder,
  makeGeocoder,
  medianPoint,
  parseHouseNumber,
  type BagAddress,
  type GeocoderData,
} from '../../src/geo/addresses.ts';
import { makeStreetIndex, type GeoDirs, type Street } from '../../src/geo/streets.ts';
import { distanceM, rdToWgs84 } from '../../src/lib/geo.ts';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'geo');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const temps: string[] = [];
function tempDirs(): GeoDirs {
  const root = mkdtempSync(join(tmpdir(), 'geo-addresses-'));
  temps.push(root);
  return { raw: join(root, 'raw'), scout: join(root, 'scout'), work: join(root, 'work') };
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const KEIZERSGRACHT = 'https://adamlink.nl/geo/street/keizersgracht/2337';
const KLOVENIERSBURGWAL = 'https://adamlink.nl/geo/street/kloveniersburgwal/2409';
const PRINS_HENDRIKKADE = 'https://adamlink.nl/geo/street/prins-hendrikkade/3680';
const LINDENGRACHT = 'https://adamlink.nl/geo/street/lindengracht/2507';
const WIJNGAARDSTRAATJE = 'https://adamlink.nl/geo/street/wijngaardsstraatje/5019';

const street = (uri: string, name: string, bagId?: string): Street => ({ uri, name, altNames: [], lines: [], ...(bagId ? { bagId } : {}) });
const streets = makeStreetIndex([
  street(KEIZERSGRACHT, 'Keizersgracht', '0363300000003984'),
  street(KLOVENIERSBURGWAL, 'Kloveniersburgwal', '0363300000004016'),
  street(PRINS_HENDRIKKADE, 'Prins Hendrikkade', '0363300000004577'),
  street(LINDENGRACHT, 'Lindengracht', '0363300000004184'),
  street(WIJNGAARDSTRAATJE, 'Wijngaardstraatje'),
]);

/** Today's position of the three check addresses according to the address register. */
const TODAY = {
  keizersgracht467: [4.88705364, 52.36592801],
  kloveniersburgwal56: [4.897453, 52.370108],
  prinsHendrikkade93: [4.902066, 52.376599],
} as const;

describe('correctHisgisPoint', () => {
  it('moves Keizersgracht 467 (lp-117732) to within 3 m of its real position', () => {
    const [lon, lat] = correctHisgisPoint(4.887426576626597, 52.36696016863356);
    expect(distanceM(lon, lat, 4.88705364, 52.36592801)).toBeLessThan(3);
    // uncorrected it lies more than 100 m off
    expect(distanceM(4.887426576626597, 52.36696016863356, 4.88705364, 52.36592801)).toBeGreaterThan(100);
  });

  it('does the same for the two other check addresses', () => {
    const a = correctHisgisPoint(4.897833588087671, 52.37111718309144);
    expect(distanceM(a[0], a[1], ...TODAY.kloveniersburgwal56)).toBeLessThan(3);
    const b = correctHisgisPoint(4.902419430816296, 52.37760956870845);
    expect(distanceM(b[0], b[1], ...TODAY.prinsHendrikkade93)).toBeLessThan(3);
  });
});

describe('hisgisPointsFromCsv', () => {
  it('reads the points by their number, already corrected', () => {
    const points = hisgisPointsFromCsv(fixture('hisgis-points.csv'));
    expect([...points.keys()]).toEqual(['100001', '100002', '105020', '117732']);
    const p = points.get('117732')!;
    expect(distanceM(p[0], p[1], 4.88705364, 52.36592801)).toBeLessThan(3);
  });

  it('skips lines that are not a point', () => {
    const points = hisgisPointsFromCsv('lp,wkt\nhttps://hisgis.nl/resource/atm/lp-1,Point (4.9 52.37)\nhttps://hisgis.nl/resource/atm/lp-2,\nrubbish\n');
    expect([...points.keys()]).toEqual(['1']);
  });
});

describe('parseHouseNumber', () => {
  it('reads the number and a letter directly behind it', () => {
    expect(parseHouseNumber('467')).toEqual({ digits: '467' });
    expect(parseHouseNumber('12a')).toEqual({ digits: '12', letter: 'a' });
    expect(parseHouseNumber('119C')).toEqual({ digits: '119', letter: 'c' });
    expect(parseHouseNumber(' 0093 ')).toEqual({ digits: '93' });
  });

  it('takes the first number of a range and ignores a suffix', () => {
    expect(parseHouseNumber('186-188')).toEqual({ digits: '186' });
    expect(parseHouseNumber('56-H')).toEqual({ digits: '56' });
    expect(parseHouseNumber('12 hs')).toEqual({ digits: '12' });
  });

  it('gives nothing for something that is not a number', () => {
    expect(parseHouseNumber('b')).toBeUndefined();
    expect(parseHouseNumber('#VERW!')).toBeUndefined();
    expect(parseHouseNumber('')).toBeUndefined();
    expect(parseHouseNumber('0')).toBeUndefined();
  });
});

describe('medianPoint and extentM', () => {
  it('takes the middle value per axis', () => {
    expect(medianPoint([4.9, 52.37])).toEqual([4.9, 52.37]);
    expect(medianPoint([4.9, 52.37, 4.9, 52.37, 4.95, 52.4])).toEqual([4.9, 52.37]);
    const even = medianPoint([4.9, 52.37, 4.91, 52.38]);
    expect(even[0]).toBeCloseTo(4.905, 9);
    expect(even[1]).toBeCloseTo(52.375, 9);
  });

  it('measures the diagonal of the box around the points', () => {
    expect(extentM([4.9, 52.37])).toBe(0);
    const d = extentM([4.9, 52.37, 4.9, 52.371]);
    expect(d).toBeGreaterThan(110);
    expect(d).toBeLessThan(112.5);
  });
});

describe('historicalAddresses', () => {
  const { table, stats } = historicalAddresses(fixture('lps.csv'), fixture('adressen.csv'));

  it('joins the points to the addresses: Keizersgracht 467 in 1876, 1909 and 1943', () => {
    const entries = table.get(KEIZERSGRACHT)?.get('467');
    expect(entries?.map((e) => e[0])).toEqual([1876, 1909, 1943]);
    for (const [, lon, lat] of entries!) expect(distanceM(lon, lat, ...TODAY.keizersgracht467)).toBeLessThan(5);
  });

  it('takes the year from the address, so the column "loman-1976" is 1876', () => {
    expect(table.get('https://adamlink.nl/geo/street/kamperhoofd/5681')?.get('6')?.map((e) => e[0])).toEqual([1876]);
  });

  it('reads both spellings of the point and keeps a letter behind the number', () => {
    const houttuinen = table.get('https://adamlink.nl/geo/street/haarlemmer-houttuinen/1625');
    expect(houttuinen?.get('32a')?.map((e) => e[0])).toEqual([1909, 1943]);
    expect(houttuinen?.get('32')?.map((e) => e[0])).toEqual([1909, 1943]);
    const wijngaard = table.get(WIJNGAARDSTRAATJE);
    expect(wijngaard?.get('12')?.map((e) => e[0])).toEqual([1876, 1909, 1943]);
    expect(wijngaard?.get('12a')?.map((e) => e[0])).toEqual([1909, 1943]);
  });

  it('gives an address on two points the middle of them', () => {
    const entries = table.get(PRINS_HENDRIKKADE)?.get('74');
    expect(entries?.map((e) => e[0])).toEqual([1909, 1943]);
    const a = rdToWgs84(121900.77272164585883729, 487752.03071851452114061);
    const b = rdToWgs84(121895.91603403326007538, 487748.9341727212886326);
    const [, lon, lat] = entries![0];
    expect(lon).toBeCloseTo((a[0] + b[0]) / 2, 6);
    expect(lat).toBeCloseTo((a[1] + b[1]) / 2, 6);
  });

  it('leaves out addresses without a street or without a number', () => {
    expect(table.has('https://adamlink.nl/geo/street/churchilllaan/756')).toBe(false); // "#VERW!"
    expect(table.has('https://adamlink.nl/geo/street/balistraat/289')).toBe(false); // a bare letter
    expect(stats.addressRows).toBe(26);
    expect(stats.withStreetAndNumber).toBe(18);
    expect(stats.points).toBe(9);
  });

  it('counts per source year', () => {
    expect(stats.perYear['1943']).toEqual({ rows: 8, withStreetAndNumber: 6, districtNumbers: 0, onAPoint: 6, entries: 6, refusedForSpread: 0 });
    expect(stats.perYear['1876'].entries).toBe(6);
    expect(stats.perYear['1853']).toEqual({ rows: 3, withStreetAndNumber: 0, districtNumbers: 0, onAPoint: 0, entries: 0, refusedForSpread: 0 });
  });

  it('keeps the district numbers of a source from before 1875 out of the street + number table', () => {
    // The population register of 1864-1874 calls this house "Singel 450a": number 450 of district G,
    // which the 1876 atlas calls Singel 65. The Singel 450 of 1876 and later stands a kilometre away.
    const SINGEL = 'https://adamlink.nl/geo/street/singel/4088';
    const lps = [
      'lp,wkt,pw-1943,pw-1909,obelt-1920,loman-1976,bevolkingsregister-1870,wijken-1853,percelen-1832,in_bagpand,bag_bouwjaar',
      '1002381,"Point (121283.03284473616804462 487749.19594084826530889)",A10326,A10327,,A10328,A228752,A10329,A10330,0363100012167986,1735',
      '1016133,"Point (121036.97066099310177378 486769.74889138084836304)",A71374,A71375,,A71376,,A71377,A71378,0363100012176301,1642',
    ].join('\n');
    const adressen = [
      'adresid,date,source,district,adamlink-district,section,streetname,adamlink,nr,addition,buildingname',
      `A71374,1943-01-01,S1,,,,Singel,${SINGEL},450,,,`,
      `A71375,1909-01-01,S2,,,,Singel,${SINGEL},450,,,`,
      `A71376,1876-01-01,S3,JJ,https://adamlink.nl/geo/district/buurt-jj/122,,Singel,${SINGEL},450,,,`,
      `A228752,1870-01-01,S7,G,https://adamlink.nl/geo/district/buurt-g/120,,Singel,${SINGEL},450,a,,`,
      `A10328,1876-01-01,S3,G,https://adamlink.nl/geo/district/buurt-g/120,,Singel,${SINGEL},65,,,`,
      'A10329,1853-01-01,S4,G,https://adamlink.nl/geo/district/buurt-g/120,,,,450,,,',
    ].join('\n');
    const got = historicalAddresses(lps, adressen);
    const singel = got.table.get(SINGEL);
    expect(singel?.get('450')?.map((e) => e[0])).toEqual([1876, 1909, 1943]);
    expect(singel?.has('450a')).toBe(false);
    expect(singel?.get('65')?.map((e) => e[0])).toEqual([1876]);
    expect(got.stats.perYear['1870']).toEqual({ rows: 1, withStreetAndNumber: 1, districtNumbers: 1, onAPoint: 0, entries: 0, refusedForSpread: 0 });
    expect(got.stats.perYear['1876']).toMatchObject({ withStreetAndNumber: 2, districtNumbers: 0, entries: 2 });

    // a picture of 1865 captioned "Singel 450" is the house that carries that number since 1875
    const geocoder = makeGeocoder({ hisgis: new Map(), hist: got.table, bag: new Map() }, streets);
    const real = rdToWgs84(121036.97066099310177378, 486769.74889138084836304);
    for (const number of ['450', '450a']) {
      const hit = geocoder.byStreetNumber(SINGEL, number, 1865);
      expect(hit?.method).toBe('housenumber-hist');
      expect(distanceM(hit!.lon, hit!.lat, real[0], real[1])).toBeLessThan(1);
    }
  });

  it('refuses an address whose points lie more than 100 m apart', () => {
    const lps = [
      'lp,wkt,pw-1943,pw-1909,obelt-1920,loman-1976,bevolkingsregister-1870,wijken-1853,percelen-1832,in_bagpand,bag_bouwjaar',
      '1,"Point (121000 487000)",A1,,,,,,,,',
      '2,"Point (121300 487000)",A1,,,,,,,,',
      '3,"Point (121000 487000)",A2,,,,,,,,',
    ].join('\n');
    const adressen = [
      'adresid,date,source,district,adamlink-district,section,streetname,adamlink,nr,addition,buildingname',
      'A1,1943-01-01,S1,,,,Voorbeeldstraat,https://adamlink.nl/geo/street/voorbeeldstraat/1,5,,,',
      'A2,1943-01-01,S1,,,,Voorbeeldstraat,https://adamlink.nl/geo/street/voorbeeldstraat/1,7,,,',
    ].join('\n');
    const got = historicalAddresses(lps, adressen);
    const voorbeeld = got.table.get('https://adamlink.nl/geo/street/voorbeeldstraat/1');
    expect(voorbeeld?.has('5')).toBe(false);
    expect(voorbeeld?.has('7')).toBe(true);
    expect(got.stats.perYear['1943'].refusedForSpread).toBe(1);
  });
});

describe('addresses of today', () => {
  it('reads a row of the scout summary', () => {
    const rows = fixture('bag-adres-summary.jsonl').trim().split('\n').map((line) => JSON.parse(line));
    expect(bagAddressFromSummaryRow(rows[5])).toEqual({
      id: '0363200000185546', streetBagId: '0363300000004184', street: 'Lindengracht', number: '93',
      lon: 4.884771, lat: 52.3800856, status: 'Naamgeving uitgegeven',
    });
    expect(bagAddressFromSummaryRow(rows[0])?.number).toBe('56-1');
    expect(bagAddressFromSummaryRow(rows[7])?.number).toBe('120A');
    expect(bagAddressFromSummaryRow(rows[7])?.status).toBe('Naamgeving ingetrokken');
    expect(bagAddressFromSummaryRow(rows[10])).toBeNull(); // no position
    expect(bagAddressFromSummaryRow(['x'])).toBeNull();
  });

  it('reads a feature of the register pages into the same shape', () => {
    const page = JSON.parse(fixture('bag-adres-page.json'));
    expect(bagAddressFromFeature(page.features[0])).toEqual({
      id: '0363200000185546', streetBagId: '0363300000004184', street: 'Lindengracht', number: '93',
      lon: 4.884771, lat: 52.3800856, status: 'Naamgeving uitgegeven',
    });
    expect(bagAddressFromFeature(page.features[1])).toMatchObject({ number: '120A-2', status: 'Naamgeving ingetrokken', lon: 4.8756097, lat: 52.3619721 });
    expect(bagAddressFromFeature({ type: 'Feature', properties: {}, geometry: null })).toBeNull();
  });

  const address = (streetBagId: string, number: string, lon: number, lat: number): BagAddress => ({
    id: `${streetBagId}-${number}-${lon}-${lat}`, streetBagId, street: 'x', number, lon, lat, status: 'Naamgeving uitgegeven',
  });

  it('files a number that exists only with suffixes under the plain number', () => {
    const rows = fixture('bag-adres-summary.jsonl').trim().split('\n').map((line) => bagAddressFromSummaryRow(JSON.parse(line)));
    const { table } = bagNumberTable(rows.filter((r): r is BagAddress => r !== null));
    expect(table.get('0363300000004016')?.get('56')).toEqual([4.8974532, 52.3701085]);
    expect(table.get('0363300000002537')?.get('120')).toEqual([4.8756097, 52.3619721]); // withdrawn addresses count too
    expect(table.get('0363300000002537')?.get('120a')).toEqual([4.8756097, 52.3619721]);
    expect(table.get('0363300000004184')?.get('95')).toEqual([4.8845951, 52.3800579]);
  });

  it('takes the middle point of all matches and refuses a number spread over more than 100 m', () => {
    const { table, stats } = bagNumberTable([
      address('S1', '10', 4.9, 52.37),
      address('S1', '10-1', 4.9, 52.37),
      address('S1', '10-2', 4.9001, 52.37005),
      address('S1', '12', 4.9, 52.37),
      address('S1', '12', 4.9, 52.372), // 220 m further north
      address('S1', '14A', 4.9, 52.37),
      address('S1', '14B', 4.9, 52.373),
    ]);
    expect(table.get('S1')?.get('10')).toEqual([4.9, 52.37]);
    expect(table.get('S1')?.has('12')).toBe(false);
    expect(table.get('S1')?.has('14')).toBe(false);
    expect(table.get('S1')?.get('14a')).toEqual([4.9, 52.37]);
    expect(stats.pairs).toBe(3);
    expect(stats.pairsRefusedForSpread).toBe(2);
  });
});

describe('makeGeocoder', () => {
  const data: GeocoderData = {
    hisgis: hisgisPointsFromCsv(fixture('hisgis-points.csv')),
    hist: new Map([
      [KEIZERSGRACHT, new Map([
        ['467', [[1876, 4.8870, 52.3659], [1909, 4.8871, 52.3659], [1943, 4.8872, 52.3659]]],
        ['12', [[1876, 4.88, 52.36], [1943, 4.89, 52.37]]],
        ['12a', [[1909, 4.885, 52.365]]],
        ['20', [[1853, 4.88, 52.36], [1943, 4.89, 52.37]]],
      ])],
    ]),
    bag: new Map([
      ['0363300000003984', new Map<string, [number, number]>([['467', [4.8870536, 52.365928]], ['900', [4.8901, 52.3601]], ['900b', [4.8902, 52.3602]]])],
      ['0363300000004184', new Map<string, [number, number]>([['93', [4.884771, 52.3800856]]])],
    ]),
  };
  const geocoder = makeGeocoder(data, streets);

  it('gives the corrected position of a point by its address', () => {
    const p = geocoder.hisgisPoint('https://hisgis.nl/resource/atm/lp-117732');
    expect(p).toBeDefined();
    expect(distanceM(p![0], p![1], 4.88705364, 52.36592801)).toBeLessThan(3);
    expect(geocoder.hisgisPoint('https://hisgis.nl/resource/atm/lp-125252')).toBeUndefined();
    expect(geocoder.hisgisPoint('https://adamlink.nl/geo/street/keizersgracht/2337')).toBeUndefined();
  });

  it('answers from the historical table with the source year nearest to the year asked', () => {
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '467', 1880)).toEqual({ lon: 4.8870, lat: 52.3659, method: 'housenumber-hist' });
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '467', 1900)).toEqual({ lon: 4.8871, lat: 52.3659, method: 'housenumber-hist' });
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '467', 1995)).toEqual({ lon: 4.8872, lat: 52.3659, method: 'housenumber-hist' });
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '467', 1700)?.lon).toBe(4.8870);
  });

  it('takes the latest source year when no year is asked, and the earlier one of two equally near', () => {
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '467')?.lon).toBe(4.8872);
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '20', 1898)?.lon).toBe(4.88);
  });

  it('treats a year that is not a number as no year', () => {
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '467', Number.NaN)?.lon).toBe(4.8872);
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '467', Number.POSITIVE_INFINITY)?.lon).toBe(4.8872);
  });

  it('falls through to the address of today when the historical table lacks the number', () => {
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '900', 1900)).toEqual({ lon: 4.8901, lat: 52.3601, method: 'housenumber-bag' });
    expect(geocoder.byStreetNumber(LINDENGRACHT, '93')).toEqual({ lon: 4.884771, lat: 52.3800856, method: 'housenumber-bag' });
  });

  it('prefers the entry with the letter and falls back to the plain number', () => {
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '12a', 1940)?.lon).toBe(4.885);
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '12b', 1940)?.lon).toBe(4.89);
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '900B')).toEqual({ lon: 4.8902, lat: 52.3602, method: 'housenumber-bag' });
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '186-188')).toBeUndefined();
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '467-469', 1900)?.method).toBe('housenumber-hist');
  });

  it('gives nothing for an unknown street, a street without register number, or no number', () => {
    expect(geocoder.byStreetNumber('https://adamlink.nl/geo/street/bestaat-niet/1', '1')).toBeUndefined();
    expect(geocoder.byStreetNumber(WIJNGAARDSTRAATJE, '12')).toBeUndefined();
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, '')).toBeUndefined();
    expect(geocoder.byStreetNumber(KEIZERSGRACHT, 'constructor')).toBeUndefined();
    expect(geocoder.byStreetNumber(LINDENGRACHT, '9999')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------

const START = 'https://api.pdok.nl/kadaster/bag/ogc/v2/collections/adres/items?f=json&limit=2';
const pageBody = (ids: string[], next?: string): string =>
  JSON.stringify({
    type: 'FeatureCollection',
    links: [{ rel: 'self', href: 'x' }, ...(next ? [{ rel: 'next', href: next }] : [])],
    features: ids.map((id) => ({ type: 'Feature', properties: { identificatie: id }, geometry: null })),
    numberReturned: ids.length,
  });

/** A stand-in for the register: three pages, and a switch that makes one address fail. */
function fakeRegister() {
  const pages: Record<string, string> = {
    [START]: pageBody(['a', 'b'], START + '&cursor=2'),
    [START + '&cursor=2']: pageBody(['c', 'd'], START + '&cursor=3'),
    [START + '&cursor=3']: pageBody(['e']),
  };
  const state = { calls: [] as string[], failOn: '' as string, sleeps: [] as number[] };
  const fetchImpl = (async (url: string | URL | Request) => {
    const href = String(url);
    state.calls.push(href);
    if (href === state.failOn) return new Response('busy', { status: 503 });
    const body = pages[href];
    return body === undefined ? new Response('not found', { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch;
  const sleepImpl = async (ms: number): Promise<void> => {
    state.sleeps.push(ms);
  };
  return { state, net: { fetchImpl, sleepImpl, log: () => {} } };
}

const readPage = (dir: string, name: string): { features: { properties: { identificatie: string } }[] } =>
  JSON.parse(gunzipSync(readFileSync(join(dir, name))).toString('utf8'));

describe('harvestOgcItems', () => {
  it('follows the next links to the end and keeps every page', async () => {
    const dirs = tempDirs();
    const { state, net } = fakeRegister();
    const result = await harvestOgcItems(START, dirs.raw, net);
    expect(result).toEqual({ start: START, next: null, pages: 3, features: 5, done: true });
    expect(state.calls).toEqual([START, START + '&cursor=2', START + '&cursor=3']);
    expect(readdirSync(dirs.raw).sort()).toEqual(['p00000.json.gz', 'p00001.json.gz', 'p00002.json.gz', 'state.json']);
    expect(readPage(dirs.raw, 'p00001.json.gz').features.map((f) => f.properties.identificatie)).toEqual(['c', 'd']);
    // the pause between two requests to the host is kept
    expect(state.sleeps.filter((ms) => ms >= 1000).length).toBeGreaterThanOrEqual(2);
  });

  it('resumes after an interruption at the saved address: no gap, no page twice', async () => {
    const dirs = tempDirs();
    const { state, net } = fakeRegister();
    state.failOn = START + '&cursor=2';
    await expect(harvestOgcItems(START, dirs.raw, net)).rejects.toThrow(/503/);
    expect(JSON.parse(readFileSync(join(dirs.raw, 'state.json'), 'utf8'))).toEqual({ start: START, next: START + '&cursor=2', pages: 1, features: 2, done: false });
    expect(existsSync(join(dirs.raw, 'p00001.json.gz'))).toBe(false);

    state.failOn = '';
    state.calls.length = 0;
    const result = await harvestOgcItems(START, dirs.raw, net);
    expect(state.calls).toEqual([START + '&cursor=2', START + '&cursor=3']); // not the first page again
    expect(result).toEqual({ start: START, next: null, pages: 3, features: 5, done: true });
    const ids = ['p00000.json.gz', 'p00001.json.gz', 'p00002.json.gz'].flatMap((name) => readPage(dirs.raw, name).features.map((f) => f.properties.identificatie));
    expect(ids).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('asks nothing when the harvest is complete, and stops at the page limit', async () => {
    const dirs = tempDirs();
    const { state, net } = fakeRegister();
    const part = await harvestOgcItems(START, dirs.raw, { ...net, maxPages: 2 });
    expect(part).toMatchObject({ pages: 2, done: false, next: START + '&cursor=3' });
    await harvestOgcItems(START, dirs.raw, net);
    state.calls.length = 0;
    const again = await harvestOgcItems(START, dirs.raw, net);
    expect(state.calls).toEqual([]);
    expect(again.done).toBe(true);
  });

  it('does not take an answer without features for a page', async () => {
    const dirs = tempDirs();
    const fetchImpl = (async () => new Response(JSON.stringify({ code: 'InvalidParameterValue', description: 'no' }), { status: 200 })) as typeof fetch;
    await expect(harvestOgcItems(START, dirs.raw, { fetchImpl, sleepImpl: async () => {}, log: () => {} })).rejects.toThrow(/features/);
    expect(existsSync(join(dirs.raw, 'p00000.json.gz'))).toBe(false);
  });

  it('refuses to continue a folder that was started with another request', async () => {
    const dirs = tempDirs();
    const { net } = fakeRegister();
    await harvestOgcItems(START, dirs.raw, { ...net, maxPages: 1 });
    await expect(harvestOgcItems(START + '&status=x', dirs.raw, net)).rejects.toThrow(/another request/);
  });
});

// ---------------------------------------------------------------------------------------------

function zipOf(name: string, text: string): Uint8Array {
  return zipSync({ [name]: strToU8(text), [`__MACOSX/._${name}`]: strToU8('junk') });
}

/** A scout folder with everything the address build reads, made from the fixtures. */
function fillScout(dirs: GeoDirs): void {
  mkdirSync(join(dirs.scout, 'adamaddr'), { recursive: true });
  mkdirSync(join(dirs.scout, 'adresfull'), { recursive: true });
  writeFileSync(join(dirs.scout, 'h3.csv'), fixture('hisgis-points.csv'));
  writeFileSync(join(dirs.scout, 'adamaddr', '20230920-lps.csv.zip'), zipOf('20230920-lps.csv', fixture('lps.csv')));
  writeFileSync(join(dirs.scout, 'adamaddr', '20230920-adressen.csv.zip'), zipOf('20230920-adressen.csv', fixture('adressen.csv')));
  writeFileSync(join(dirs.scout, 'adresfull', 'adres0363.summary.jsonl'), fixture('bag-adres-summary.jsonl'));
  writeFileSync(join(dirs.scout, 'adresfull', 'adres0363.log'), 'page 0 total 11 next False\nDONE pages 1 total 11 gzbytes 1 rawbytes 1 elapsed 1.0 more=False\n');
}

describe('fetchAddressFiles', () => {
  it('asks no host for anything when the scout folder is complete', async () => {
    const dirs = tempDirs();
    fillScout(dirs);
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response('x');
    }) as typeof fetch;
    const got = await fetchAddressFiles(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
    expect(calls).toEqual([]);
    expect(got.map((g) => g.from)).toEqual(['scout', 'scout', 'scout', 'scout']);
  });

  it('asks the point list with one query when it is missing, and pages the register when the summary is not complete', async () => {
    const dirs = tempDirs();
    fillScout(dirs);
    rmSync(join(dirs.scout, 'h3.csv'));
    writeFileSync(join(dirs.scout, 'adresfull', 'adres0363.log'), 'page 0 total 11 next True\n'); // never finished
    const calls: { url: string; method: string; body: string; accept: string | null }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      calls.push({ url: href, method: init?.method ?? 'GET', body: String(init?.body ?? ''), accept: new Headers(init?.headers).get('accept') });
      if (href.includes('druid')) return new Response('lp,wkt\nhttps://hisgis.nl/resource/atm/lp-100001,Point (4.9024 52.3776)\n');
      return new Response(fixture('bag-adres-page.json').replace(/,\{"rel":"next"[^}]*\}/, ''));
    }) as typeof fetch;
    const got = await fetchAddressFiles(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
    expect(got.map((g) => `${g.name}: ${g.from}`)).toEqual([
      'hisgis-points.csv: fetched',
      '20230920-lps.csv.zip: scout',
      '20230920-adressen.csv.zip: scout',
      'bag-adres: fetched',
    ]);
    expect(calls.length).toBe(2);
    expect(calls[0].url).toBe('https://api.druid.datalegend.net/datasets/nlgis/HISGIS-LocationPoints/sparql');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].accept).toBe('text/csv');
    expect(decodeURIComponent(calls[0].body)).toBe(
      'query=PREFIX geo: <http://www.opengis.net/ont/geosparql#> SELECT ?lp ?wkt WHERE { ?lp geo:hasGeometry/geo:asWKT ?wkt } ORDER BY ?lp',
    );
    expect(calls[1].url).toBe(BAG_ADDRESS_URL);
    expect(BAG_ADDRESS_URL).toBe(
      'https://api.pdok.nl/kadaster/bag/ogc/v2/collections/adres/items?f=json&limit=1000&bbox=4.7268,52.2760,5.1097,52.4331&bronhouder_identificatie=0363',
    );
    expect(readFileSync(join(dirs.raw, ADDRESS_FILES.hisgis.name), 'utf8')).toContain('lp-100001');
    expect(existsSync(join(dirs.raw, 'bag-adres', 'p00000.json.gz'))).toBe(true);
  });
});

describe('buildAddresses, loadGeocoder and loadBagAddresses', () => {
  it('builds the lookups from the scout files and answers the three check addresses', async () => {
    const dirs = tempDirs();
    fillScout(dirs);
    const stats = await buildAddresses(dirs);
    expect(stats.hisgisPoints).toBe(4);
    expect(stats.bag.source).toBe('scout');
    expect(stats.bag.addresses).toBe(9); // 11 rows: one twice, one without a position
    expect(stats.bag.duplicates).toBe(1);
    expect(stats.bag.withoutPosition).toBe(1);
    expect(stats.bag.perStatus).toEqual({ 'Naamgeving uitgegeven': 7, 'Naamgeving ingetrokken': 2 });
    expect(stats.historical.perYear['1909'].entries).toBe(6);

    const geocoder = await loadGeocoder(streets, dirs);
    const k = geocoder.byStreetNumber(KEIZERSGRACHT, '467');
    expect(k?.method).toBe('housenumber-hist');
    expect(distanceM(k!.lon, k!.lat, ...TODAY.keizersgracht467)).toBeLessThan(5);
    const b = geocoder.byStreetNumber(KLOVENIERSBURGWAL, '56', 1890);
    expect(b?.method).toBe('housenumber-hist');
    expect(distanceM(b!.lon, b!.lat, ...TODAY.kloveniersburgwal56)).toBeLessThan(5);
    const p = geocoder.byStreetNumber(PRINS_HENDRIKKADE, '93', 1930);
    expect(distanceM(p!.lon, p!.lat, ...TODAY.prinsHendrikkade93)).toBeLessThan(5);
    // not in the historical table of the fixture: the address of today
    expect(geocoder.byStreetNumber(LINDENGRACHT, '93', 1900)).toEqual({ lon: 4.884771, lat: 52.3800856, method: 'housenumber-bag' });
    expect(geocoder.hisgisPoint('https://hisgis.nl/resource/atm/lp-100001')).toBeDefined();

    const addresses: BagAddress[] = [];
    for await (const a of loadBagAddresses(dirs)) addresses.push(a);
    expect(addresses.length).toBe(9);
    expect(addresses[0]).toEqual({
      id: '0363200000169298', streetBagId: '0363300000004016', street: 'Kloveniersburgwal', number: '56-1',
      lon: 4.8974532, lat: 52.3701085, status: 'Naamgeving uitgegeven',
    });
  });

  it('prefers the pages of an own, finished harvest over the scout summary', async () => {
    const dirs = tempDirs();
    fillScout(dirs);
    const own = join(dirs.raw, 'bag-adres');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'p00000.json.gz'), gzipSync(fixture('bag-adres-page.json')));
    writeFileSync(join(own, 'state.json'), JSON.stringify({ start: BAG_ADDRESS_URL, next: null, pages: 1, features: 2, done: true }));
    const stats = await buildAddresses(dirs);
    expect(stats.bag.source).toBe('download');
    expect(stats.bag.addresses).toBe(2);
  });

  it('says which stage to run when files are missing', async () => {
    const dirs = tempDirs();
    await expect(buildAddresses(dirs)).rejects.toThrow(/fetch:geo/);
    await expect(loadGeocoder(streets, dirs)).rejects.toThrow(/build:geo/);
    await expect(loadBagAddresses(dirs).next()).rejects.toThrow(/build:geo/);
  });
});
