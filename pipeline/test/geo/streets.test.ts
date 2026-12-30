import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  STREET_FILES,
  buildStreets,
  ensureRawFile,
  fetchStreetFiles,
  findRawFile,
  loadStreets,
  makeStreetIndex,
  normaliseName,
  parseCsvLine,
  parseStreetYear,
  parseTurtle,
  streetsFromSources,
  wikidataId,
  type GeoDirs,
  type Street,
} from '../../src/geo/streets.ts';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'geo');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const temps: string[] = [];
function tempDirs(): GeoDirs {
  const root = mkdtempSync(join(tmpdir(), 'geo-streets-'));
  temps.push(root);
  return { raw: join(root, 'raw'), scout: join(root, 'scout'), work: join(root, 'work') };
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixtureStreets(): Street[] {
  return streetsFromSources({ geojson: fixture('streets.geojson'), csv: fixture('streets.csv'), ttl: fixture('streets.ttl') }).streets;
}
function byUri(streets: Street[], tail: string): Street {
  const found = streets.find((s) => s.uri.endsWith('/street/' + tail));
  if (!found) throw new Error(`no street ${tail}`);
  return found;
}

const P = {
  alt: 'http://www.w3.org/2004/02/skos/core#altLabel',
  pref: 'http://www.w3.org/2004/02/skos/core#prefLabel',
  label: 'http://www.w3.org/2000/01/rdf-schema#label',
  name: 'https://schema.org/name',
  sameAs: 'http://www.w3.org/2002/07/owl#sameAs',
  type: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
  geometry: 'http://www.opengis.net/ont/geosparql#hasGeometry',
  wkt: 'http://www.opengis.net/ont/geosparql#asWKT',
  begin: 'http://semanticweb.cs.vu.nl/2009/11/sem/hasEarliestBeginTimeStamp',
};

describe('normaliseName', () => {
  it('lowers the case and strips diacritics', () => {
    expect(normaliseName('Adriënne Solserhof')).toBe('adrienne solserhof');
    expect(normaliseName('Blusséstraat')).toBe('blussestraat');
  });

  it('writes "str." out as "straat"', () => {
    expect(normaliseName('Spinozastr.')).toBe('spinozastraat');
    expect(normaliseName('Spinozastr')).toBe('spinozastraat');
    expect(normaliseName('Kalverstr. 12')).toBe('kalverstraat 12');
    expect(normaliseName('Spinozastraat')).toBe('spinozastraat');
  });

  it('leaves old spellings alone: double vowels and ij/y', () => {
    expect(normaliseName('Heerengracht')).toBe('heerengracht');
    expect(normaliseName('Heerengracht')).not.toBe(normaliseName('Herengracht'));
    expect(normaliseName('Lange Nyezel')).not.toBe(normaliseName('Lange Niezel'));
    expect(normaliseName('IJtunnel')).toBe('ijtunnel');
  });

  it('turns punctuation into single spaces', () => {
    expect(normaliseName("'s-Gravenhekje")).toBe('s gravenhekje');
    expect(normaliseName("'t Hol")).toBe('t hol');
    expect(normaliseName('  Friezengang  (Oude) ')).toBe('friezengang oude');
    expect(normaliseName("'Plaats Royaal'")).toBe('plaats royaal');
  });

  it('gives the same result when applied twice', () => {
    for (const name of ['Spinozastr.', "'s-Gravenhekje", 'Tweede Jan v.d. Heijdenstr.', 'Heerengr.']) {
      expect(normaliseName(normaliseName(name))).toBe(normaliseName(name));
    }
  });
});

describe('parseStreetYear', () => {
  it('reads a four-digit year', () => {
    expect(parseStreetYear('1872')).toBe(1872);
    expect(parseStreetYear(' 2022 ')).toBe(2022);
  });

  it('gives nothing for "0", malformed years and placeholders', () => {
    expect(parseStreetYear('0')).toBeUndefined();
    expect(parseStreetYear('190')).toBeUndefined();
    expect(parseStreetYear('7')).toBeUndefined();
    expect(parseStreetYear('')).toBeUndefined();
    expect(parseStreetYear(undefined)).toBeUndefined();
    expect(parseStreetYear('9999')).toBeUndefined();
    expect(parseStreetYear('0190')).toBeUndefined();
    expect(parseStreetYear('18720')).toBeUndefined();
  });

  it('copes with a value that is not text: a number counts, anything else is absent', () => {
    expect(parseStreetYear(1872)).toBe(1872);
    expect(parseStreetYear(0)).toBeUndefined();
    expect(parseStreetYear(190)).toBeUndefined();
    expect(parseStreetYear(null)).toBeUndefined();
    expect(parseStreetYear({})).toBeUndefined();
  });
});

describe('wikidataId', () => {
  it('brings the three spellings of the table to Q…', () => {
    expect(wikidataId('http://www.wikidata.org/entity/Q2623129')).toBe('Q2623129');
    expect(wikidataId('Q116564312')).toBe('Q116564312');
    expect(wikidataId('https://www.wikidata.org/wiki/Q643079')).toBe('Q643079');
  });

  it('gives nothing for an empty or foreign value', () => {
    expect(wikidataId('')).toBeUndefined();
    expect(wikidataId(undefined)).toBeUndefined();
    expect(wikidataId('http://bag.basisregistraties.overheid.nl/bag/id/openbare-ruimte/0363300000003533')).toBeUndefined();
  });
});

describe('parseCsvLine', () => {
  it('splits on the separator and takes quotes off', () => {
    expect(parseCsvLine('a;"b c";;d', ';')).toEqual(['a', 'b c', '', 'd']);
    expect(parseCsvLine('1,"Point (1.5 2.5)",A1,,', ',')).toEqual(['1', 'Point (1.5 2.5)', 'A1', '', '']);
  });

  it('keeps a separator and a doubled quote inside quotes', () => {
    expect(parseCsvLine('"a;b";"say ""hi"""', ';')).toEqual(['a;b', 'say "hi"']);
  });
});

describe('parseTurtle', () => {
  const subjects = [...parseTurtle(fixture('streets.ttl'))];

  it('yields one subject per block, with prefixes written out', () => {
    expect(subjects.map((s) => s.iri.split('/street/')[1])).toEqual([
      't-kleine-loopveld/4366',
      'herengracht/1768',
      'herengracht/8999',
      'spinozastraat/4231',
      'karthuizershofje/2305',
    ]);
    const heren = subjects[1];
    expect(heren.props.get(P.type)).toEqual([{ iri: 'http://rdf.histograph.io/Street' }, { iri: 'http://www.w3.org/2004/02/skos/core#Concept' }]);
    expect(heren.props.get(P.pref)).toEqual([{ literal: 'Herengracht' }]);
    expect(heren.props.get(P.begin)).toEqual([{ literal: '1612', datatype: 'http://www.w3.org/2001/XMLSchema#gYear' }]);
    expect(heren.props.get(P.alt)?.length).toBe(8);
  });

  it('reads blank nodes, also several after one predicate', () => {
    const heren = subjects[1];
    const geometries = heren.props.get(P.geometry) ?? [];
    expect(geometries.length).toBe(2);
    const first = geometries[0];
    expect('node' in first && first.node.get(P.wkt)).toEqual([{ literal: 'MULTILINESTRING((4.8869981326851 52.368778488183,4.8871289484712 52.370263056841))' }]);
    const names = (subjects[3].props.get(P.name) ?? []).map((v) => ('node' in v ? v.node.get(P.label) : undefined));
    expect(names.length).toBe(7);
    expect(names[1]).toEqual([{ literal: 'Andrieszstraat' }]);
  });

  it('reads a literal in three quotes and a relative address', () => {
    const alt = subjects[4].props.get(P.alt) ?? [];
    expect(alt[3]).toEqual({ literal: '-\tWeduwenhoffie agter de Kathuijzers' });
    expect(subjects[0].props.get(P.sameAs)?.[1]).toEqual({ iri: 'Q116564312' });
  });

  it('unescapes quotes and reads language tags', () => {
    const text = '@prefix ex: <http://example.org/> .\n<http://example.org/a> ex:p "say \\"hi\\"\\n"@nl , "x"^^<http://example.org/t> .';
    const [a] = [...parseTurtle(text)];
    expect(a.props.get('http://example.org/p')).toEqual([{ literal: 'say "hi"\n', lang: 'nl' }, { literal: 'x', datatype: 'http://example.org/t' }]);
  });
});

describe('streetsFromSources', () => {
  it('makes one street per address of the street list, however many shapes it has', () => {
    const streets = fixtureStreets();
    expect(streets.filter((s) => s.uri === 'https://adamlink.nl/geo/street/herengracht/1768').length).toBe(1);
    const heren = byUri(streets, 'herengracht/1768');
    expect(heren.name).toBe('Herengracht');
    expect(heren.lines.length).toBe(3); // two parts of today's shape and one of the shape up to 1658
    expect(heren.lines[0][0]).toEqual([4.8869981, 52.3687785]);
    expect(new Set(streets.map((s) => s.uri)).size).toBe(streets.length);
  });

  it('merges the years of two shapes: 1872–1881 and 1881–1892 become since 1872, until 1892', () => {
    const feature = (since: string, until: string, coordinates: number[][]) => ({
      type: 'Feature',
      properties: {
        preflabel: 'Voorbeeldstraat',
        adamlink_uri: 'https://adamlink.nl/geo/street/voorbeeldstraat/1',
        geom_since_min: '0', geom_since_max: '0', geom_until_min: '0', geom_until_max: '0',
        street_since_min: since, street_since_max: since, street_until_min: until, street_until_max: until,
      },
      geometry: { type: 'LineString', coordinates },
    });
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [feature('1872', '1881', [[4.89, 52.35], [4.891, 52.351]]), feature('1881', '1892', [[4.891, 52.351], [4.892, 52.352]])],
    });
    const { streets } = streetsFromSources({ geojson });
    expect(streets.length).toBe(1);
    expect(streets[0].since).toBe(1872);
    expect(streets[0].until).toBe(1892);
    expect(streets[0].lines.length).toBe(2);
  });

  it('does not end a street that still exists because an older shape of it has an end year', () => {
    const bol = byUri(fixtureStreets(), 'ferdinand-bolstraat/1317');
    expect(bol.since).toBe(1872);
    expect(bol.until).toBeUndefined();
    expect(bol.lines.length).toBe(4);
  });

  it('leaves the years "0" and "190" out', () => {
    const streets = fixtureStreets();
    const aansprekers = byUri(streets, 'aansprekersgang/7633');
    expect(aansprekers.since).toBeUndefined();
    expect(aansprekers.until).toBeUndefined();
    expect('since' in aansprekers).toBe(false);
    const winkelhaken = byUri(streets, 'winkelhakengang/6783');
    expect(winkelhaken.since).toBe(1625);
    expect(winkelhaken.until).toBe(1943);
    const pekelharing = byUri(streets, 'pekelharinggang/8248');
    expect(pekelharing.since).toBe(1874);
    expect(pekelharing.until).toBeUndefined();
    const lepro = byUri(streets, 'leprozengracht/5685');
    expect([lepro.since, lepro.until]).toEqual([1593, 1882]);
  });

  it('reads years that the file gives as numbers, and takes null for unknown', () => {
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: {
          preflabel: 'Voorbeeldstraat', adamlink_uri: 'https://adamlink.nl/geo/street/voorbeeldstraat/1',
          geom_since_min: 0, geom_since_max: 0, geom_until_min: null, geom_until_max: null,
          street_since_min: 1872, street_since_max: 1872, street_until_min: 0, street_until_max: null,
        },
        geometry: { type: 'LineString', coordinates: [[4.89, 52.35], [4.891, 52.351]] },
      }],
    });
    const { streets } = streetsFromSources({ geojson });
    expect(streets[0].since).toBe(1872);
    expect('until' in streets[0]).toBe(false);
    expect(streets[0].lines.length).toBe(1);
  });

  it('keeps the point of a street that is known as a point only', () => {
    const streets = fixtureStreets();
    const aansprekers = byUri(streets, 'aansprekersgang/7633');
    expect(aansprekers.lines).toEqual([]);
    expect(aansprekers.point).toEqual([4.8781219, 52.3709863]);
    const hondjes = byUri(streets, 'hondjesgang/7894');
    expect(hondjes.point).toEqual([4.90203, 52.3695]);
    expect(hondjes.lines.length).toBe(1);
    expect(byUri(streets, 'herengracht/1768').point).toBeUndefined();
  });

  it('takes other and former names from both lists of the Turtle file, without the name itself', () => {
    const streets = fixtureStreets();
    expect(byUri(streets, 'herengracht/1768').altNames).toEqual(['Heere Graft', 'Hennep Markt', 'Heerengracht', 'Heerengr', 'heerengr.', 'Oude Herengracht', 'He rengracht']);
    const spinoza = byUri(streets, 'spinozastraat/4231');
    expect(spinoza.altNames).toContain('Andrieszstraat');
    expect(spinoza.altNames).toContain('Tweede Spinozalaan'); // only in the list of dated names
    expect(spinoza.altNames).not.toContain('Spinozastraat');
    expect(new Set(spinoza.altNames).size).toBe(spinoza.altNames.length);
    expect(byUri(streets, 'herengracht/8999').altNames).toEqual([]);
  });

  it('takes the register number and the Wikidata number from the table', () => {
    const streets = fixtureStreets();
    const heren = byUri(streets, 'herengracht/1768');
    expect(heren.bagId).toBe('0363300000003533');
    expect(heren.wikidata).toBe('Q2623129');
    expect(byUri(streets, 't-kleine-loopveld/4366').wikidata).toBe('Q116564312');
    expect(byUri(streets, 'bloemenmarkt/6659').wikidata).toBe('Q643079');
    expect(byUri(streets, 'bloemenmarkt/6659').bagId).toBeUndefined();
    expect('bagId' in byUri(streets, 'aansprekersgang/7633')).toBe(false);
  });

  it('keeps a street that is in one file only', () => {
    const streets = fixtureStreets();
    const onlyTable = byUri(streets, 'karthuizerslaan/6168');
    expect(onlyTable.name).toBe('Karthuizerslaan');
    expect(onlyTable.lines).toEqual([]);
    expect(onlyTable.point).toBeUndefined();
    const onlyShapes = byUri(streets, 'noordplein/9999');
    expect(onlyShapes.altNames).toEqual([]);
    expect(onlyShapes.since).toBe(1960);
    const onlyTurtle = byUri(streets, 'spinozastraat/4231');
    expect(onlyTurtle.name).toBe('Spinozastraat');
    expect(onlyTurtle.since).toBe(1872);
    expect(onlyTurtle.bagId).toBe('0363300000004999');
    expect(onlyTurtle.wikidata).toBe('Q2679560');
  });

  it('counts what it found', () => {
    const { stats } = streetsFromSources({ geojson: fixture('streets.geojson'), csv: fixture('streets.csv'), ttl: fixture('streets.ttl') });
    expect(stats.features).toBe(15);
    expect(stats.streets).toBe(14);
    expect(stats.withLine).toBe(10);
    expect(stats.pointOnly).toBe(1);
    expect(stats.withoutGeometry).toBe(3);
    expect(stats.withSince).toBe(11);
    expect(stats.withUntil).toBe(3);
    expect(stats.withAltNames).toBe(4);
  });
});

describe('makeStreetIndex', () => {
  const index = makeStreetIndex(fixtureStreets());

  it('finds the Herengracht in Amsterdam under the old and the new spelling', () => {
    const uri = 'https://adamlink.nl/geo/street/herengracht/1768';
    expect(index.byName(normaliseName('Heerengracht')).map((s) => s.uri)).toEqual([uri]);
    expect(index.byName(normaliseName('Herengracht')).map((s) => s.uri)).toContain(uri);
    expect(index.byName(normaliseName('heerengr.')).map((s) => s.uri)).toEqual([uri]);
  });

  it('gives every street that carries a name', () => {
    expect(index.byName('herengracht').map((s) => s.uri).sort()).toEqual([
      'https://adamlink.nl/geo/street/herengracht/1768',
      'https://adamlink.nl/geo/street/herengracht/8999',
    ]);
    expect(index.byName('andrieszstraat').map((s) => s.name)).toEqual(['Spinozastraat']);
    expect(index.byName('bestaat niet')).toEqual([]);
  });

  it('lists a street once under a name, also when two of its spellings come down to the same', () => {
    expect(index.byName('spinozastraat').length).toBe(1);
  });

  it('offers every street by its address and as a list', () => {
    expect(index.all.length).toBe(14);
    expect(index.byUri.get('https://adamlink.nl/geo/street/leprozengracht/5685')?.name).toBe('Leprozengracht');
    expect(index.byUri.size).toBe(14);
  });
});

describe('raw files', () => {
  it('prefers an own download, then the scout copy', () => {
    const dirs = tempDirs();
    expect(findRawFile(STREET_FILES.csv, dirs)).toBeUndefined();
    mkdirSync(dirs.scout, { recursive: true });
    copyFileSync(join(FIXTURES, 'streets.csv'), join(dirs.scout, 'streets.csv'));
    expect(findRawFile(STREET_FILES.csv, dirs)).toBe(join(dirs.scout, 'streets.csv'));
    mkdirSync(dirs.raw, { recursive: true });
    copyFileSync(join(FIXTURES, 'streets.csv'), join(dirs.raw, 'streets.csv'));
    expect(findRawFile(STREET_FILES.csv, dirs)).toBe(join(dirs.raw, 'streets.csv'));
  });

  it('asks the host for nothing when every file is there', async () => {
    const dirs = tempDirs();
    mkdirSync(dirs.scout, { recursive: true });
    for (const name of ['streets.geojson', 'streets.csv', 'streets.ttl']) copyFileSync(join(FIXTURES, name), join(dirs.scout, name));
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response('x');
    }) as typeof fetch;
    const got = await fetchStreetFiles(dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
    expect(calls).toEqual([]);
    expect(got.map((g) => g.from)).toEqual(['scout', 'scout', 'scout']);
  });

  it('fetches a missing file from its address and stores it under raw', async () => {
    const dirs = tempDirs();
    const calls: { url: string; method: string; agent: string | null }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', agent: new Headers(init?.headers).get('user-agent') });
      return new Response('adamlink_uri;preflabel\n');
    }) as typeof fetch;
    const from = await ensureRawFile(STREET_FILES.csv, dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} });
    expect(from).toBe('fetched');
    expect(calls).toEqual([{ url: 'https://adamlink.nl/data/csv/streets', method: 'GET', agent: 'photo-map-prototype/0.1 (data check script)' }]);
    expect(readFileSync(join(dirs.raw, 'streets.csv'), 'utf8')).toBe('adamlink_uri;preflabel\n');
    expect(await ensureRawFile(STREET_FILES.csv, dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} })).toBe('download');
    expect(calls.length).toBe(1);
  });
});

describe('raw files: an empty answer', () => {
  it('does not take an empty answer for the file, and asks again on the next run', async () => {
    const dirs = tempDirs();
    let body = '';
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(body);
    }) as typeof fetch;
    const net = { fetchImpl, sleepImpl: async () => {}, log: () => {} };
    await expect(ensureRawFile(STREET_FILES.csv, dirs, net)).rejects.toThrow(/empty/);
    expect(existsSync(join(dirs.raw, 'streets.csv'))).toBe(false);
    expect(findRawFile(STREET_FILES.csv, dirs)).toBeUndefined();

    body = 'adamlink_uri;preflabel\n';
    expect(await ensureRawFile(STREET_FILES.csv, dirs, net)).toBe('fetched');
    expect(calls).toBe(2);
    expect(readFileSync(join(dirs.raw, 'streets.csv'), 'utf8')).toBe(body);
  });

  it('replaces an empty file that an earlier run left under raw', async () => {
    const dirs = tempDirs();
    mkdirSync(dirs.raw, { recursive: true });
    writeFileSync(join(dirs.raw, 'streets.csv'), '');
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response('adamlink_uri;preflabel\n');
    }) as typeof fetch;
    expect(await ensureRawFile(STREET_FILES.csv, dirs, { fetchImpl, sleepImpl: async () => {}, log: () => {} })).toBe('fetched');
    expect(calls).toBe(1);
    expect(findRawFile(STREET_FILES.csv, dirs)).toBe(join(dirs.raw, 'streets.csv'));
  });
});

describe('buildStreets and loadStreets', () => {
  it('writes streets.json and reads it back as an index', async () => {
    const dirs = tempDirs();
    mkdirSync(dirs.scout, { recursive: true });
    for (const name of ['streets.geojson', 'streets.csv', 'streets.ttl']) copyFileSync(join(FIXTURES, name), join(dirs.scout, name));
    const stats = await buildStreets(dirs);
    expect(stats.streets).toBe(14);
    expect(existsSync(join(dirs.work, 'streets.json'))).toBe(true);
    const index = await loadStreets(dirs);
    expect(index.all.length).toBe(14);
    expect(index.all).toEqual(fixtureStreets());
    expect(index.byName('heerengracht')[0].bagId).toBe('0363300000003533');
  });

  it('says which stage to run when a file is missing', async () => {
    const dirs = tempDirs();
    await expect(buildStreets(dirs)).rejects.toThrow(/fetch:geo/);
    await expect(loadStreets(dirs)).rejects.toThrow(/build:geo/);
  });
});
