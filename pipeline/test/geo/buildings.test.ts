import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BAG_BUILDING_URL,
  adamlinkBuildingsFromTurtle,
  bagBuildingFromFeature,
  buildBuildings,
  buildingYear,
  fetchBuildingFiles,
  fetchWikidataCoords,
  loadBagAddresses,
  loadBuildings,
  loadWikidataCoords,
  makeBuildingIndex,
  parseWikidataCsv,
  polygonCentroid,
  type AdamlinkBuilding,
  type BagBuilding,
} from '../../src/geo/buildings.ts';
import { loadBagAddresses as loadBagAddressesFromAddresses } from '../../src/geo/addresses.ts';
import { normaliseName, type GeoDirs } from '../../src/geo/streets.ts';
import { distanceM } from '../../src/lib/geo.ts';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'geo');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const temps: string[] = [];
function tempDirs(): GeoDirs {
  const root = mkdtempSync(join(tmpdir(), 'geo-buildings-'));
  temps.push(root);
  return { raw: join(root, 'raw'), scout: join(root, 'scout'), work: join(root, 'work') };
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const pageFeatures = (): unknown[] => JSON.parse(fixture('bag-pand-page.json')).features;
const fixtureOutlines = (): BagBuilding[] => pageFeatures().map(bagBuildingFromFeature).filter((b): b is BagBuilding => b !== null);
const fixtureAdamlink = (): AdamlinkBuilding[] => adamlinkBuildingsFromTurtle(fixture('buildings.ttl'));

const SCHEEPVAARTMUSEUM = 'https://adamlink.nl/geo/building/scheepvaartmuseum/343';
const BINNENPRET = 'https://adamlink.nl/geo/building/binnenpret/1211';

describe('buildingYear', () => {
  it('treats the placeholder 1005 as unknown', () => {
    expect(buildingYear(1005)).toBe('unknown');
  });

  it('treats 9999 and years before 1200 as unknown', () => {
    expect(buildingYear(9999)).toBe('unknown');
    expect(buildingYear(8)).toBe('unknown');
    expect(buildingYear(1199)).toBe('unknown');
    expect(buildingYear(0)).toBe('unknown');
  });

  it('keeps a real year', () => {
    expect(buildingYear(1200)).toBe(1200);
    expect(buildingYear(1663)).toBe(1663);
    expect(buildingYear(2026)).toBe(2026);
  });

  it('treats anything that is not a whole year as unknown', () => {
    expect(buildingYear(null)).toBe('unknown');
    expect(buildingYear(undefined)).toBe('unknown');
    expect(buildingYear(Number.NaN)).toBe('unknown');
    expect(buildingYear(1663.5)).toBe('unknown');
    expect(buildingYear('1663')).toBe('unknown');
    expect(buildingYear(2101)).toBe('unknown');
  });
});

describe('polygonCentroid', () => {
  it('finds the centre of a square', () => {
    const c = polygonCentroid([[4.9, 52.37], [4.902, 52.37], [4.902, 52.372], [4.9, 52.372], [4.9, 52.37]]);
    expect(c[0]).toBeCloseTo(4.901, 9);
    expect(c[1]).toBeCloseTo(52.371, 9);
  });

  it('weighs by area, not by the number of corners', () => {
    // a square with many extra corners on its left side
    const ring: [number, number][] = [[0, 0], [2, 0], [2, 2], [0, 2], [0, 1.5], [0, 1], [0, 0.5], [0, 0.25], [0, 0]];
    const c = polygonCentroid(ring);
    expect(c[0]).toBeCloseTo(1, 9);
    expect(c[1]).toBeCloseTo(1, 9);
  });

  it('falls back to the mean of the corners for a shape without area', () => {
    expect(polygonCentroid([[4.9, 52.37], [4.902, 52.37], [4.9, 52.37]])).toEqual([4.901, 52.37]);
    expect(polygonCentroid([[4.9, 52.37]])).toEqual([4.9, 52.37]);
  });
});

describe('bagBuildingFromFeature', () => {
  it('keeps number, year, status and the outline rounded to seven decimals', () => {
    const b = bagBuildingFromFeature(pageFeatures()[0]);
    expect(b).toMatchObject({ id: '0363100012165291', year: 1663, status: 'Pand in gebruik' });
    expect(b?.rings.length).toBe(1);
    expect(b?.rings[0][0]).toEqual([4.8952934, 52.3703464]);
    expect(bagBuildingFromFeature(pageFeatures()[5])?.rings.length).toBe(2); // an outline with a hole
  });

  it('gives nothing for a feature without number or outline', () => {
    expect(bagBuildingFromFeature({ type: 'Feature', properties: { identificatie: '0363100012165291', bouwjaar: 1663 }, geometry: null })).toBeNull();
    expect(bagBuildingFromFeature({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[4.9, 52.37], [4.91, 52.37], [4.91, 52.38], [4.9, 52.37]]] } })).toBeNull();
  });
});

describe('adamlinkBuildingsFromTurtle', () => {
  const buildings = fixtureAdamlink();
  const of = (tail: string): AdamlinkBuilding => buildings.find((b) => b.uri.endsWith('/building/' + tail))!;

  it('reads every building with its name and other names', () => {
    expect(buildings.map((b) => b.name)).toEqual(["'Plaats Royaal'", "'s Lands Zeemagazijn", "'t Haasje", 'Amstel 15', 'Binnenpret', '026 - Legeringsgebouw']);
    expect(of('scheepvaartmuseum/343').altNames).toEqual(['Admiraliteitsmagazijn', 'Lands Zeemagazijn', 'Scheepvaartmuseum', "Rijksmuseum 'Nederlands Scheepvaart Museum'"]);
    expect(of('binnenpret/1211').altNames).toEqual(['OCCII']);
    expect(of('plaats-royaal/437').altNames).toEqual([]);
  });

  it('gives a point: the point itself, or the centre of the outline', () => {
    expect(of('t-haasje/713').point).toEqual([4.90658, 52.415]);
    const museum = of('scheepvaartmuseum/343').point!;
    expect(distanceM(museum[0], museum[1], 4.91481, 52.37171)).toBeLessThan(15);
    const amstel = of('amstel-15/748').point!; // a multi-part outline
    expect(distanceM(amstel[0], amstel[1], 4.90035, 52.36719)).toBeLessThan(10);
    expect(of('binnenpret/1211').point).toBeUndefined();
  });

  it('keeps the Wikidata number and the register number of the building', () => {
    expect(of('scheepvaartmuseum/343').wikidata).toBe('Q1616123');
    expect(of('scheepvaartmuseum/343').bagPand).toBe('0363100012170236');
    expect(of('t-haasje/713').wikidata).toBeUndefined();
    expect(of('binnenpret/1211').bagPand).toBe('0363100012233440');
  });
});

describe('makeBuildingIndex', () => {
  const index = makeBuildingIndex(fixtureOutlines(), fixtureAdamlink());

  it('gives the building year at a position inside an outline', () => {
    expect(index.yearAt(4.89545, 52.37028)).toBe(1663);
    expect(index.yearAt(4.83183, 52.36787)).toBe(1998);
  });

  it("gives 'unknown' for a building with year 1005", () => {
    expect(index.yearAt(4.9159425, 52.365888)).toBe('unknown');
  });

  it("gives 'unknown' for a building with year 9999", () => {
    expect(index.yearAt(4.9882, 52.38633)).toBe('unknown');
  });

  it('gives nothing where no building stands', () => {
    expect(index.yearAt(4.9, 52.4)).toBeUndefined();
    expect(index.yearAt(4.8957, 52.3703)).toBeUndefined(); // next to the house of 1663, in the same grid cell
    expect(index.yearAt(0, 0)).toBeUndefined();
  });

  it('gives nothing in the courtyard of a building', () => {
    expect(index.yearAt(4.831875, 52.367786)).toBeUndefined();
  });

  it('still knows a demolished building, but not one that was never built', () => {
    expect(index.yearAt(4.9360705, 52.348976)).toBe(1951);
    expect(index.yearAt(4.878174, 52.331213)).toBeUndefined();
  });

  it('prefers the standing building where a demolished one lay on the same spot', () => {
    const square = (id: string, year: number, status: string): BagBuilding => ({
      id, year, status, rings: [[[4.9, 52.37], [4.9002, 52.37], [4.9002, 52.3701], [4.9, 52.3701], [4.9, 52.37]]],
    });
    const both = makeBuildingIndex([square('a', 1890, 'Pand gesloopt'), square('b', 1985, 'Pand in gebruik')], []);
    expect(both.yearAt(4.9001, 52.37005)).toBe(1985);
    const reversed = makeBuildingIndex([square('b', 1985, 'Pand in gebruik'), square('a', 1890, 'Pand gesloopt')], []);
    expect(reversed.yearAt(4.9001, 52.37005)).toBe(1985);
    const knownFirst = makeBuildingIndex([square('a', 1005, 'Pand in gebruik'), square('b', 1920, 'Pand in gebruik')], []);
    expect(knownFirst.yearAt(4.9001, 52.37005)).toBe(1920);
  });

  it('finds a large building from every grid cell it covers', () => {
    const big: BagBuilding = { id: 'big', year: 1930, status: 'Pand in gebruik', rings: [[[4.9, 52.37], [4.91, 52.37], [4.91, 52.376], [4.9, 52.376], [4.9, 52.37]]] };
    const idx = makeBuildingIndex([big], []);
    for (const [lon, lat] of [[4.9001, 52.3701], [4.905, 52.373], [4.9099, 52.3759]]) expect(idx.yearAt(lon, lat)).toBe(1930);
    expect(idx.yearAt(4.9101, 52.373)).toBeUndefined();
  });

  it('gives an Adamlink building by its address', () => {
    const museum = index.adamlinkBuilding(SCHEEPVAARTMUSEUM);
    expect(museum?.name).toBe("'s Lands Zeemagazijn");
    expect(museum?.wikidata).toBe('Q1616123');
    expect(distanceM(museum!.point[0], museum!.point[1], 4.91481, 52.37171)).toBeLessThan(15);
    expect(index.adamlinkBuilding('https://adamlink.nl/geo/building/t-haasje/713')).toEqual({ name: "'t Haasje", point: [4.90658, 52.415] });
    expect(index.adamlinkBuilding('https://adamlink.nl/geo/building/bestaat-niet/1')).toBeUndefined();
    expect(index.adamlinkBuilding(BINNENPRET)).toBeUndefined(); // no position in this set
  });

  it('finds Adamlink buildings by name and by other names', () => {
    expect(index.byName(normaliseName('Scheepvaartmuseum')).map((b) => b.uri)).toEqual([SCHEEPVAARTMUSEUM]);
    expect(index.byName(normaliseName("'s Lands Zeemagazijn")).map((b) => b.uri)).toEqual([SCHEEPVAARTMUSEUM]);
    expect(index.byName('plaats royaal').length).toBe(1);
    expect(index.byName('plaats royaal')[0].point.length).toBe(2);
    expect(index.byName('occii')).toEqual([]); // a building without a position cannot be a place
    expect(index.byName('bestaat niet')).toEqual([]);
  });

  it('finds an Adamlink building by its Wikidata number', () => {
    expect(index.byWikidata?.('Q1616123')?.uri).toBe(SCHEEPVAARTMUSEUM);
    expect(index.byWikidata?.('Q1')).toBeUndefined();
  });
});

describe('Wikidata positions', () => {
  const csv = [
    'item,coord',
    'http://www.wikidata.org/entity/Q1616123,Point(4.914722222 52.371666666)',
    'http://www.wikidata.org/entity/Q1616123,Point(4.9150 52.3718)',
    'http://www.wikidata.org/entity/Q2623129,"Point(4.887 52.369)"',
    'http://www.wikidata.org/entity/Q999,Point(13.4 52.5)',
    'http://www.wikidata.org/entity/L5,Point(4.9 52.37)',
    '',
  ].join('\r\n');

  it('reads one position per item, inside the box only', () => {
    const coords = parseWikidataCsv(csv);
    expect([...coords.keys()]).toEqual(['Q1616123', 'Q2623129']);
    expect(coords.get('Q1616123')).toEqual([4.9147222, 52.3716667]);
  });

  it('asks once, with the box, and writes the list', async () => {
    const dirs = tempDirs();
    const calls: { url: URL; accept: string | null }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: new URL(String(url)), accept: new Headers(init?.headers).get('accept') });
      return new Response(csv);
    }) as typeof fetch;
    const n = await fetchWikidataCoords(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
    expect(n).toBe(2);
    expect(calls.length).toBe(1);
    expect(calls[0].url.origin + calls[0].url.pathname).toBe('https://query.wikidata.org/sparql');
    expect(calls[0].accept).toBe('text/csv');
    const query = calls[0].url.searchParams.get('query') ?? '';
    expect(query).toContain('SERVICE wikibase:box');
    expect(query).toContain('"Point(4.72 52.27)"');
    expect(query).toContain('"Point(5.11 52.44)"');
    const loaded = await loadWikidataCoords(dirs);
    expect(loaded.get('Q2623129')).toEqual([4.887, 52.369]);
    // a second run reads the saved answer
    await fetchWikidataCoords(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
    expect(calls.length).toBe(1);
  });

  it('tries once only when the host limits the request, and leaves no file', async () => {
    const dirs = tempDirs();
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response('rate limit', { status: 429, headers: { 'retry-after': '60' } });
    }) as typeof fetch;
    await expect(fetchWikidataCoords(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} })).rejects.toThrow(/429/);
    expect(calls).toBe(1);
    expect(existsSync(join(dirs.work, 'wikidata-coords.json'))).toBe(false);
  });

  it('gives an empty list when the file is missing', async () => {
    const coords = await loadWikidataCoords(tempDirs());
    expect(coords.size).toBe(0);
  });
});

/** A scout folder with the building files, made from the fixtures. */
function fillScout(dirs: GeoDirs): void {
  mkdirSync(join(dirs.scout, 'bagbbox'), { recursive: true });
  writeFileSync(join(dirs.scout, 'buildings.ttl'), fixture('buildings.ttl'));
  writeFileSync(join(dirs.scout, 'bagbbox', 'amsbbox_0000.json.gz'), gzipSync(fixture('bag-pand-page.json')));
  writeFileSync(join(dirs.scout, 'bagbbox', 'amsbbox.log'), 'page 0 status 200 features 9 total 9 next False\nDONE pages 1 total 9 gzbytes 1 elapsed 1.0 more=False\n');
}

describe('fetchBuildingFiles', () => {
  it('asks no host for anything when the scout folder is complete', async () => {
    const dirs = tempDirs();
    fillScout(dirs);
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response('x');
    }) as typeof fetch;
    const got = await fetchBuildingFiles(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
    expect(calls).toEqual([]);
    expect(got).toEqual([{ name: 'buildings.ttl', from: 'scout' }, { name: 'bag-pand', from: 'scout' }]);
  });

  it('pages the register when the scout pages are not complete', async () => {
    const dirs = tempDirs();
    fillScout(dirs);
    writeFileSync(join(dirs.scout, 'bagbbox', 'amsbbox.log'), 'page 0 status 200 features 9 total 9 next True\n');
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(fixture('bag-pand-page.json'));
    }) as typeof fetch;
    const got = await fetchBuildingFiles(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
    expect(calls).toEqual([BAG_BUILDING_URL]);
    expect(BAG_BUILDING_URL).toBe(
      'https://api.pdok.nl/kadaster/bag/ogc/v2/collections/pand/items?f=json&limit=1000&profile=rel-as-key&bbox=4.7268,52.2760,5.1097,52.4331&filter=identificatie%20LIKE%20%270363%25%27%20OR%20identificatie%20LIKE%20%270457%25%27',
    );
    expect(got[1]).toEqual({ name: 'bag-pand', from: 'fetched' });
    expect(existsSync(join(dirs.raw, 'bag-pand', 'p00000.json.gz'))).toBe(true);
  });
});

describe('scout pages with a gap', () => {
  /** Three pages according to the log; the caller removes one. */
  function fillThreePages(dirs: GeoDirs): void {
    fillScout(dirs);
    for (const n of [1, 2]) writeFileSync(join(dirs.scout, 'bagbbox', `amsbbox_000${n}.json.gz`), gzipSync(fixture('bag-pand-page.json')));
    writeFileSync(join(dirs.scout, 'bagbbox', 'amsbbox.log'), 'page 2 status 200 features 9 total 27 next False\nDONE pages 3 total 27 gzbytes 1 elapsed 1.0 more=False\n');
  }

  it('reads the scout pages when all of them are there', async () => {
    const dirs = tempDirs();
    fillThreePages(dirs);
    const stats = await buildBuildings(dirs);
    expect(stats.bag.buildings).toBe(8);
    expect(stats.bag.duplicates).toBe(1 + 9 + 9);
  });

  it('does not build from scout pages when one is missing: the last one or one in the middle', async () => {
    for (const missing of [2, 1]) {
      const dirs = tempDirs();
      fillThreePages(dirs);
      rmSync(join(dirs.scout, 'bagbbox', `amsbbox_000${missing}.json.gz`));
      await expect(buildBuildings(dirs)).rejects.toThrow(/fetch:geo/);
      const calls: string[] = [];
      const fetchImpl = (async (url: string | URL | Request) => {
        calls.push(String(url));
        return new Response(fixture('bag-pand-page.json'));
      }) as typeof fetch;
      const got = await fetchBuildingFiles(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
      expect(calls).toEqual([BAG_BUILDING_URL]);
      expect(got[1]).toEqual({ name: 'bag-pand', from: 'fetched' });
    }
  });
});

describe('buildBuildings and loadBuildings', () => {
  it('writes the outlines and the Adamlink buildings, and reads them back as an index', async () => {
    const dirs = tempDirs();
    fillScout(dirs);
    const stats = await buildBuildings(dirs);
    expect(stats.bag.source).toBe('scout');
    expect(stats.bag.buildings).toBe(8);
    expect(stats.bag.duplicates).toBe(1);
    expect(stats.bag.perStatus).toEqual({ 'Pand in gebruik': 4, 'Pand gesloopt': 2, 'Niet gerealiseerd pand': 2 });
    expect(stats.bag.indexed).toBe(6);
    expect(stats.bag.realYear).toBe(5);
    expect(stats.bag.unknownYear).toBe(3);
    expect(stats.bag.indexedRealYear).toBe(4);
    expect(stats.bag.indexedUnknownYear).toBe(2);
    expect(stats.adamlink).toEqual({ buildings: 6, withOwnPosition: 4, positionFromRegister: 1, withoutPosition: 1, withWikidata: 1, withOtherNames: 2 });

    const index = await loadBuildings(dirs);
    expect(index.yearAt(4.89545, 52.37028)).toBe(1663);
    expect(index.yearAt(4.9159425, 52.365888)).toBe('unknown');
    expect(index.yearAt(4.878174, 52.331213)).toBeUndefined();
    expect(index.yearAt(4.831875, 52.367786)).toBeUndefined();
    // a building the Adamlink file gives no outline for takes its position from the register's outline
    const binnenpret = index.adamlinkBuilding(BINNENPRET);
    expect(binnenpret?.name).toBe('Binnenpret');
    expect(distanceM(binnenpret!.point[0], binnenpret!.point[1], 4.85497, 52.35426)).toBeLessThan(40);
    expect(index.byName('occii').map((b) => b.uri)).toEqual([BINNENPRET]);
    expect(index.adamlinkBuilding('https://adamlink.nl/geo/building/026--legeringsgebouw/147')).toBeUndefined();
  });

  it('says which stage to run when files are missing', async () => {
    const dirs = tempDirs();
    await expect(buildBuildings(dirs)).rejects.toThrow(/fetch:geo/);
    await expect(loadBuildings(dirs)).rejects.toThrow(/build:geo/);
  });
});

describe('loadBagAddresses', () => {
  it('is offered here too, as the plan lists it under buildings', () => {
    expect(loadBagAddresses).toBe(loadBagAddressesFromAddresses);
  });
});
