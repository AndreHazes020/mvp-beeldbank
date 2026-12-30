import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readJsonl, readLines } from '../../src/lib/files.ts';
import { resetHostState } from '../../src/lib/http.ts';
import type { ImageRecord, PlaceHint } from '../../src/schema.ts';
import {
  type ArchiveExtra,
  GRAPH_EXPORTS,
  type PersonInfo,
  displayName,
  exportUrl,
  fetchGraphExports,
  loadImageLinks,
  loadPersons,
  loadSpatialLinks,
  normalizeAdamlink,
  otherRecordsFromTriples,
  recordsFromTriples,
  rmaLinksFromTriples,
  rmaRecordsFromTriples,
} from '../../src/sources/adamlink.ts';

interface Call { url: string; init: RequestInit }

function fakeFetch(handler: (url: string, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler(url, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

const noSleep = async (): Promise<void> => {};

/** A small export as the host sends it: gzip bytes of `<graph> {`, triples, `}`. */
function trigGz(graph: string, triples: string[]): Buffer {
  return gzipSync(Buffer.from([`<${graph}> {`, ...triples, '}', ''].join('\n'), 'utf8'));
}

const TRIPLE = '<http://example.org/s> <http://example.org/p> "o" .';

let dir: string;
let rawDir: string;
let scoutDir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'adamlink-test-'));
  rawDir = join(dir, 'raw');
  scoutDir = join(dir, 'scout');
  mkdirSync(scoutDir, { recursive: true });
  resetHostState();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('graph exports: the list', () => {
  it('names the seven exports of the contract and the six extra graphs', () => {
    expect(GRAPH_EXPORTS.map((g) => g.name).sort()).toEqual(
      [
        'saa-beeldbank',
        'saa-images',
        'saa-beeldbank-hisgis',
        'hisgis-adamLP84',
        'geography',
        'persons',
        'saa-vg',
        'saa-monuments',
        'rma-beeldbank',
        'am-collection',
        'nha-beeldbank',
        'iisg-beeldbank',
        'iisg-streets',
      ].sort(),
    );
  });

  it('builds the addresses exactly as the contract writes them', () => {
    const byName = new Map(GRAPH_EXPORTS.map((g) => [g.name, g]));
    expect(exportUrl(byName.get('saa-beeldbank')!)).toBe(
      'https://api.druid.datalegend.net/datasets/AdamNet/all/download.trig.gz?graph=https%3A%2F%2Fdata.adamlink.nl%2Fsaa%2Fbeeldbank%2Fgraphs%2Fsaa-beeldbank',
    );
    expect(exportUrl(byName.get('hisgis-adamLP84')!)).toBe(
      'https://api.druid.datalegend.net/datasets/nlgis/HISGIS-LocationPoints/download.trig.gz?graph=https%3A%2F%2Fiisg.amsterdam%2FadamLP84%2Fassertion%2F34b9e2ea%2F2020-04-08T06%3A29',
    );
    expect(exportUrl(byName.get('saa-vg')!)).toBe(
      'https://api.druid.datalegend.net/datasets/AdamNet/all/download.trig.gz?graph=https%3A%2F%2Fdata.adamlink.nl%2Fsaa%2Fsaa-verdwenengebouwen%2Fgraphs%2Fsaa-vg',
    );
  });

  it('asks one host only', () => {
    for (const g of GRAPH_EXPORTS) expect(new URL(exportUrl(g)).hostname).toBe('api.druid.datalegend.net');
  });
});

describe('graph exports: fetching', () => {
  const two = GRAPH_EXPORTS.filter((g) => g.name === 'saa-images' || g.name === 'saa-vg');

  it('copies a file the scout already downloaded and asks the host only for the other', async () => {
    const scouted = trigGz('https://data.adamlink.nl/saa/images/graphs/default', [TRIPLE]);
    writeFileSync(join(scoutDir, 'saa-images.trig.gz'), scouted);
    const sent = trigGz('https://data.adamlink.nl/saa/saa-verdwenengebouwen/graphs/saa-vg', [TRIPLE, TRIPLE]);
    const f = fakeFetch(
      () => new Response(sent, { status: 200, headers: { 'content-type': 'application/trig', 'content-length': String(sent.length) } }),
    );

    const done = await fetchGraphExports({ graphs: two, rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} });

    expect(f.calls.map((c) => c.url)).toEqual([exportUrl(two.find((g) => g.name === 'saa-vg')!)]);
    expect(readFileSync(join(rawDir, 'saa-images.trig.gz')).equals(scouted)).toBe(true);
    expect(readFileSync(join(rawDir, 'saa-vg.trig.gz')).equals(sent)).toBe(true); // bytes as they came
    expect(done).toEqual([
      { name: 'saa-images', how: 'copied', bytes: scouted.length, lines: 3 },
      { name: 'saa-vg', how: 'downloaded', bytes: sent.length, lines: 4 },
    ]);
  });

  it('sends nothing on a second run', async () => {
    // each answer holds the graph that was asked for
    const f = fakeFetch((url) => new Response(trigGz(new URL(url).searchParams.get('graph')!, [TRIPLE]), { status: 200 }));
    const opts = { graphs: two, rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} };
    await fetchGraphExports(opts);
    expect(f.calls).toHaveLength(2);
    const again = await fetchGraphExports(opts);
    expect(f.calls).toHaveLength(2);
    expect(again.map((d) => d.how)).toEqual(['present', 'present']);
  });

  it('waits as long as the host asks and then asks again for the same export', async () => {
    const sent = trigGz(two[0].graph, [TRIPLE]);
    const sleeps: number[] = [];
    const f = fakeFetch((_url, n) => (n === 1 ? new Response('slow down', { status: 429, headers: { 'retry-after': '7' } }) : new Response(sent, { status: 200 })));
    const done = await fetchGraphExports({
      graphs: [two[0]],
      rawDir,
      scoutDir,
      fetchImpl: f.impl,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      log: () => {},
    });
    expect(f.calls.map((c) => c.url)).toEqual([exportUrl(two[0]), exportUrl(two[0])]);
    expect(sleeps).toContain(7000);
    expect(done[0].how).toBe('downloaded');
    expect(readFileSync(join(rawDir, `${two[0].name}.trig.gz`)).equals(sent)).toBe(true);
  });

  it('says what to do about a damaged file that is already there', async () => {
    mkdirSync(rawDir, { recursive: true });
    const whole = trigGz('https://example.org/g', Array.from({ length: 2000 }, (_, i) => TRIPLE.replace('"o"', `"o${i}"`)));
    writeFileSync(join(rawDir, `${two[0].name}.trig.gz`), whole.subarray(0, Math.floor(whole.length / 2)));
    const f = fakeFetch(() => new Response('never asked', { status: 500 }));
    await expect(
      fetchGraphExports({ graphs: [two[0]], rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} }),
    ).rejects.toThrow(/delete .*saa-images\.trig\.gz.* and run fetch:adamlink again/);
    expect(f.calls).toHaveLength(0);
  });

  it('stores gzip when the client has already unpacked the answer', async () => {
    const text = [`<${two[0].graph}> {`, TRIPLE, '}', ''].join('\n');
    const f = fakeFetch(() => new Response(text, { status: 200 }));
    await fetchGraphExports({ graphs: [two[0]], rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} });
    const stored = readFileSync(join(rawDir, `${two[0].name}.trig.gz`));
    expect(stored[0]).toBe(0x1f);
    expect(stored[1]).toBe(0x8b);
  });

  it('refuses an answer that is not an export and leaves no file', async () => {
    const f = fakeFetch(() => new Response('<html><body>Sorry</body></html>', { status: 200 }));
    await expect(
      fetchGraphExports({ graphs: [two[0]], rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} }),
    ).rejects.toThrow(/not a graph export/);
    expect(existsSync(rawDir) ? readdirSync(rawDir) : []).toEqual([]);
  });

  it('refuses a cut-off download and leaves no file', async () => {
    const whole = trigGz('https://example.org/g', Array.from({ length: 2000 }, (_, i) => TRIPLE.replace('"o"', `"o${i}"`)));
    const cut = whole.subarray(0, Math.floor(whole.length / 2));
    const f = fakeFetch(() => new Response(cut, { status: 200 }));
    await expect(
      fetchGraphExports({ graphs: [two[0]], rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} }),
    ).rejects.toThrow(/saa-images/);
    expect(existsSync(rawDir) ? readdirSync(rawDir) : []).toEqual([]);
  });

  it('refuses a download shorter than the announced length', async () => {
    const sent = trigGz('https://example.org/g', [TRIPLE]);
    const f = fakeFetch(() => new Response(sent, { status: 200, headers: { 'content-length': String(sent.length + 10) } }));
    await expect(
      fetchGraphExports({ graphs: [two[0]], rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} }),
    ).rejects.toThrow(/bytes/);
    expect(existsSync(rawDir) ? readdirSync(rawDir) : []).toEqual([]);
  });

  it('refuses an answer that holds another graph than the one asked for, and leaves no file', async () => {
    const sent = trigGz('https://data.adamlink.nl/saa/monuments/graphs/default', [TRIPLE]);
    const f = fakeFetch(() => new Response(sent, { status: 200 }));
    await expect(
      fetchGraphExports({ graphs: [two[0]], rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} }),
    ).rejects.toThrow(/saa-images: .*holds graph .*saa\/monuments.* not .*saa\/images/);
    expect(existsSync(rawDir) ? readdirSync(rawDir) : []).toEqual([]);
  });

  it('does not copy a scout file that holds another graph', async () => {
    writeFileSync(join(scoutDir, 'saa-images.trig.gz'), trigGz('https://data.adamlink.nl/saa/monuments/graphs/default', [TRIPLE]));
    const f = fakeFetch(() => new Response('never asked', { status: 500 }));
    await expect(
      fetchGraphExports({ graphs: [two[0]], rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} }),
    ).rejects.toThrow(/holds graph/);
    expect(f.calls).toHaveLength(0);
    expect(existsSync(rawDir) ? readdirSync(rawDir) : []).toEqual([]);
  });

  it('says what to do about a file that is already there under the wrong name', async () => {
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(rawDir, 'saa-images.trig.gz'), trigGz('https://data.adamlink.nl/saa/monuments/graphs/default', [TRIPLE]));
    const f = fakeFetch(() => new Response('never asked', { status: 500 }));
    await expect(
      fetchGraphExports({ graphs: [two[0]], rawDir, scoutDir, fetchImpl: f.impl, sleepImpl: noSleep, log: () => {} }),
    ).rejects.toThrow(/holds graph .*delete .*saa-images\.trig\.gz.* and run fetch:adamlink again/);
    expect(f.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Normalize. The fixtures are whole lines cut from the real exports.

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'adamlink');
const fixture = (name: string): string => join(FIXTURES, `${name}.trig`);

const A = 'http://beeldbank.amsterdam.nl/afbeelding/';
const DC = 'http://purl.org/dc/elements/1.1/';

async function* linesOf(lines: string[]): AsyncGenerator<string> {
  for (const line of lines) yield line;
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of source) out.push(item);
  return out;
}

async function archiveExtra(): Promise<ArchiveExtra> {
  return {
    images: await loadImageLinks(fixture('saa-images')),
    hisgis: await loadSpatialLinks(fixture('saa-beeldbank-hisgis')),
    buildings: await loadSpatialLinks(fixture('saa-vg')),
    persons: await loadPersons(fixture('persons')),
  };
}

/** The records of one fixture file of the main archive graph, by image number. */
async function archiveRecords(name: string, extra?: ArchiveExtra): Promise<Map<string, ImageRecord>> {
  const records = await collect(recordsFromTriples(readLines(fixture(name)), extra ?? (await archiveExtra())));
  return new Map(records.map((r) => [r.sourceId, r]));
}

const hintsOfType = (r: ImageRecord, type: PlaceHint['type']): PlaceHint[] => r.placeHints.filter((h) => h.type === type);

describe('helper graphs', () => {
  it('reads the picture address per record', async () => {
    const images = await loadImageLinks(fixture('saa-images'));
    expect(images.size).toBe(10);
    expect(images.get(A + '010005000555')).toBe('http://images.memorix.nl/ams/thumb/640x480/b8bdee1f-baa6-6bba-b28d-9a10c2423222.jpg');
  });

  it('reads the address points per record, in file order', async () => {
    const points = await loadSpatialLinks(fixture('saa-beeldbank-hisgis'));
    expect(points.get(A + '010001000946')).toEqual(['https://hisgis.nl/resource/atm/lp-102202', 'https://hisgis.nl/resource/atm/lp-102203']);
    expect(points.get(A + '010005000555')).toBeUndefined();
  });

  it('drops the base address and the byte order mark some subjects were written with', async () => {
    const places = await loadSpatialLinks(fixture('iisg-streets'));
    expect([...places.keys()].sort()).toEqual([
      'https://iisg.amsterdam/id/item/1000859',
      'https://iisg.amsterdam/id/item/1053819',
      'https://iisg.amsterdam/id/item/1157917',
    ]);
    expect(places.get('https://iisg.amsterdam/id/item/1053819')).toEqual(['https://adamlink.nl/geo/street/westermarkt/4962']);
    expect(places.get('https://iisg.amsterdam/id/item/1000859')).toHaveLength(2);
  });

  it('stops at a damaged line in a helper graph', async () => {
    const path = join(dir, 'damaged.trig');
    writeFileSync(path, ['<https://example.org/g> {', `<${A}1> <http://purl.org/dc/terms/spatial> <https://hisgis.nl/resource/atm/lp-1`, '}', ''].join('\n'));
    await expect(loadSpatialLinks(path)).rejects.toThrow(/line 2 .*not a triple/);
    await expect(loadImageLinks(path)).rejects.toThrow(/line 2 .*not a triple/);
    await expect(loadPersons(path)).rejects.toThrow(/line 2 .*not a triple/);
  });

  it('reads label and year of death of a person', async () => {
    const persons = await loadPersons(fixture('persons'));
    expect(persons.get('https://adamlink.nl/person/olie-jacob/1712')).toEqual({ label: 'Olie, Jacob', death: 1905 });
    expect(persons.get('https://adamlink.nl/person/martin-alberts/2927')).toEqual({ label: 'Alberts, Martin' });
    expect(persons.has('https://adamlink.nl/person/vinkeles-r/2423')).toBe(false);
  });

  it('turns a family-name-first label into a display name', () => {
    expect(displayName('Olie, Jacob')).toBe('Jacob Olie');
    expect(displayName('Berckenrode, Balthasar Florisz. van')).toBe('Balthasar Florisz. van Berckenrode');
    expect(displayName('Accama, Bernardus  (I)')).toBe('Bernardus Accama (I)');
    expect(displayName('Alewijn, Abraham (1664-1721)')).toBe('Abraham Alewijn (1664-1721)');
    expect(displayName('Bosch & Bosch')).toBe('Bosch & Bosch');
    expect(displayName('Alva, Ferdinand Alvarez de Toledo, Hertog van')).toBe('Alva, Ferdinand Alvarez de Toledo, Hertog van');
    expect(displayName('Akihito (keizer)')).toBe('Akihito (keizer)');
  });
});

describe('archive records', () => {
  it('turns the first sample of the contract into one whole record', async () => {
    const records = await archiveRecords('saa-beeldbank-samples');
    expect(records.get('010005000555')).toEqual({
      id: 'saa:010005000555',
      source: 'saa',
      sourceId: '010005000555',
      kind: 'photo',
      title: 'Centraal Station gezien vanaf de Prins Hendrikkade met op de voorgrond het Open Havenfront',
      makers: ['E. Catz', 'Römmler und Jonas'],
      yearFrom: 1890,
      yearTo: 1890,
      dateText: '1890-01-01/1890-12-31',
      rightsRaw: 'Auteursrechtvrij',
      rightsOpen: true,
      licenseShort: 'CC0',
      credit: "Stadsarchief Amsterdam, Collectie Stadsarchief Amsterdam: kabinetfoto's",
      recordUrl: 'http://beeldbank.amsterdam.nl/afbeelding/010005000555',
      archiveImageNumber: '010005000555',
      archiveUuid: 'b8bdee1f-baa6-6bba-b28d-9a10c2423222',
      placeHints: [
        { type: 'adamlink-street', uri: 'https://adamlink.nl/geo/street/stationsplein/4301' },
        { type: 'adamlink-building', uri: 'https://adamlink.nl/geo/building/centraal-station/1208' },
        { type: 'text', field: 'place-label', text: 'Open Havenfront' },
        { type: 'text', field: 'title', text: 'Centraal Station gezien vanaf de Prins Hendrikkade met op de voorgrond het Open Havenfront' },
      ],
    } satisfies ImageRecord);
  });

  it('marks a record with the mark as open, with CC0', async () => {
    const r = (await archiveRecords('saa-beeldbank-samples')).get('010005000555')!;
    expect(r.rightsRaw).toBe('Auteursrechtvrij');
    expect(r.rightsOpen).toBe(true);
    expect(r.licenseShort).toBe('CC0');
  });

  it('does not mark a record whose rights say "Stadsarchief Amsterdam"', async () => {
    const r = (await archiveRecords('saa-beeldbank-drawings')).get('000000091001')!;
    expect(r.rightsRaw).toBe('Stadsarchief Amsterdam');
    expect(r.rightsOpen).toBe(false);
    expect(r.licenseShort).toBeUndefined();
    expect(r.kind).toBe('building-drawing');
    expect(r.dateText).toBe('1995-04-27');
  });

  it('takes the mark only from the exact rights text', async () => {
    const run = (rights: string, more: string[] = []): string[] => [
      `<${A}X1> <${DC}identifier> "X1" .`,
      `<${A}X1> <${DC}rights> "${rights}" .`,
      `<${A}X1> <${DC}title> "Dam" .`,
      ...more,
    ];
    const extra = await archiveExtra();
    for (const rights of ['auteursrechtvrij', 'Auteursrechtvrij ', 'Auteursrechtvrij?', 'Public domain', '']) {
      const [r] = await collect(recordsFromTriples(linesOf(run(rights)), extra));
      expect(r.rightsOpen, JSON.stringify(rights)).toBe(false);
      expect(r.licenseShort).toBeUndefined();
      expect(r.rightsRaw).toBe(rights);
    }
    // the rights statement alone does not count either
    const statement = `<${A}X1> <http://purl.org/dc/terms/rightsStatement> <https://creativecommons.org/publicdomain/zero/1.0/> .`;
    const [r] = await collect(recordsFromTriples(linesOf(run('Onbekend', [statement])), extra));
    expect(r.rightsOpen).toBe(false);
  });

  it('never plots the placeholder begin year 4712 or the placeholder end year 9999', async () => {
    const records = await archiveRecords('saa-beeldbank-bad-dates');
    const begin = records.get('010003016435')!; // 4712-01-01 to 1931-12-31
    expect(begin.yearFrom).toBe(1931);
    expect(begin.yearTo).toBe(1931);
    expect(begin.dateText).toBe('1931-12-31');
    const end = records.get('KABA00010000045')!; // 1685-01-01 to 9999-12-31
    expect(end.yearFrom).toBe(1685);
    expect(end.yearTo).toBe(1685);
    expect(end.dateText).toBe('1685-01-01');
    for (const r of records.values()) expect(JSON.stringify(r)).not.toMatch(/4712|9999/);
  });

  it('is undated, without a date text, when both dates are impossible', async () => {
    const SEM = 'http://semanticweb.cs.vu.nl/2009/11/sem/';
    const XSD_DATE = '^^<http://www.w3.org/2001/XMLSchema#date>';
    const lines = [
      `<${A}X8> <${DC}identifier> "X8" .`,
      `<${A}X8> <${DC}title> "Dam" .`,
      `<${A}X8> <${SEM}hasBeginTimeStamp> "8201-01-01"${XSD_DATE} .`, // seen in the monuments set
      `<${A}X8> <${SEM}hasEndTimeStamp> "8300-12-31"${XSD_DATE} .`,
    ];
    const [r] = await collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons: new Map() }));
    expect(r.yearFrom).toBeUndefined();
    expect(r.yearTo).toBeUndefined();
    expect(r.dateText).toBeUndefined();
  });

  describe('a year before 1400 on a photo or postcard is a typing error', () => {
    const SEM = 'http://semanticweb.cs.vu.nl/2009/11/sem/';
    const XSD_DATE = '^^<http://www.w3.org/2001/XMLSchema#date>';
    const AAT = 'http://vocab.getty.edu/aat/';
    const PHOTO = '300046300';
    const POSTCARD = '300026819';
    const PRINT = '300041273';
    const none: ArchiveExtra = { images: new Map(), hisgis: new Map(), persons: new Map() };

    const one = async (type: string, begin: string, end: string, extra: ArchiveExtra = none): Promise<ImageRecord> => {
      const lines = [
        `<${A}X20> <${DC}identifier> "X20" .`,
        `<${A}X20> <${DC}title> "Dam" .`,
        `<${A}X20> <${DC}type> <${AAT}${type}> .`,
        `<${A}X20> <${SEM}hasBeginTimeStamp> "${begin}"${XSD_DATE} .`,
        `<${A}X20> <${SEM}hasEndTimeStamp> "${end}"${XSD_DATE} .`,
      ];
      const [r] = await collect(recordsFromTriples(linesOf(lines), extra));
      return r;
    };

    it('leaves the photo undated and keeps the wording of the source', async () => {
      // the three such records of the exports: 012000003762, B00000036753 and (monuments set) BMAB00008000026_002
      for (const [begin, end, dateText] of [
        ['1069-07-01', '1069-07-31', '1069-07-01/1069-07-31'],
        ['1085-04-24', '1085-04-24', '1085-04-24'],
        ['1190-01-01', '1190-12-31', '1190-01-01/1190-12-31'],
      ]) {
        const r = await one(PHOTO, begin, end);
        expect(r.kind).toBe('photo');
        expect('yearFrom' in r, dateText).toBe(false);
        expect('yearTo' in r, dateText).toBe(false);
        expect(r.dateText).toBe(dateText);
      }
    });

    it('does the same for a postcard and for the monuments set', async () => {
      const card = await one(POSTCARD, '1190-01-01', '1190-12-31');
      expect(card.kind).toBe('postcard');
      expect(card.yearFrom).toBeUndefined();
      expect(card.yearTo).toBeUndefined();
      expect(card.dateText).toBe('1190-01-01/1190-12-31');
      const monument = await one(PHOTO, '1190-01-01', '1190-12-31', { ...none, source: 'saa-monuments' });
      expect(monument.id).toBe('saa-monuments:X20');
      expect(monument.yearFrom).toBeUndefined();
      expect(monument.dateText).toBe('1190-01-01/1190-12-31');
    });

    it('is undated too when only one of the two years is that early', async () => {
      const r = await one(PHOTO, '1190-01-01', '1990-12-31');
      expect(r.yearFrom).toBeUndefined();
      expect(r.yearTo).toBeUndefined();
      expect(r.dateText).toBe('1190-01-01/1990-12-31');
      // a placeholder begin next to an early end: the placeholder is never shown, the early year is no year
      const half = await one(PHOTO, '4712-01-01', '1190-12-31');
      expect(half.yearFrom).toBeUndefined();
      expect(half.yearTo).toBeUndefined();
      expect(half.dateText).toBe('1190-12-31');
    });

    it('keeps the year 1400 and later on a photo, and an early year on a print', async () => {
      expect(await one(PHOTO, '1400-01-01', '1400-12-31')).toMatchObject({ yearFrom: 1400, yearTo: 1400 });
      expect(await one(PHOTO, '1839-01-01', '1845-12-31')).toMatchObject({ yearFrom: 1839, yearTo: 1845 });
      expect(await one(PRINT, '1190-01-01', '1190-12-31')).toMatchObject({ kind: 'print', yearFrom: 1190, yearTo: 1190, dateText: '1190-01-01/1190-12-31' });
    });
  });

  it('keeps the image number as text, leading zeros included', async () => {
    const r = (await archiveRecords('saa-beeldbank-samples')).get('010005000555')!;
    expect(r.sourceId).toBe('010005000555');
    expect(typeof r.sourceId).toBe('string');
    expect(r.id).toBe('saa:010005000555');
    expect(r.archiveImageNumber).toBe('010005000555');
  });

  it('makes one record of a record with two titles, with the first title', async () => {
    const records = await collect(recordsFromTriples(readLines(fixture('saa-beeldbank-two-titles')), await archiveExtra()));
    expect(records.map((r) => r.sourceId)).toEqual(['010122054206', '010122054217']);
    expect(records[0].title).toBe('Elandsgracht 10 (ged.)-14 (ged.) (v.r.n.l.)');
    expect(hintsOfType(records[0], 'text').filter((h) => h.type === 'text' && h.field === 'title')).toHaveLength(1);
    expect(records[1].title).toBe('Palmgracht 12 (ged.)-16 (v.r.n.l.)');
    expect('description' in records[1]).toBe(false);
    expect(records[0].makers).toEqual(['Martin Alberts']);
    expect(records[0].makerDeathYear).toBeUndefined();
  });

  it('keeps a plain place name as text, not as a street', async () => {
    const r = (await archiveRecords('saa-beeldbank-places')).get('010001000097')!;
    expect(r.placeHints).toEqual([
      { type: 'text', field: 'place-label', text: 'Afgesloten IJ' },
      { type: 'text', field: 'title', text: 'Een allegorische voorstelling op de Amsterdamse scheepvaart, in het Afgesloten IJ. Rechts het schip De Zeven Provinciën' },
    ]);
    expect(hintsOfType(r, 'adamlink-street')).toEqual([]);
    expect(r.description).toBe('In het verschiet het Oost-Indisch Magazijn.');
  });

  it('is undated when the record has no dates', async () => {
    const r = (await archiveRecords('saa-beeldbank-samples')).get('010001000946')!;
    expect(r.yearFrom).toBeUndefined();
    expect(r.yearTo).toBeUndefined();
    expect(r.dateText).toBeUndefined();
    expect('yearFrom' in r).toBe(false);
    expect(r.kind).toBe('print');
  });

  it('gives one hint per street, building and address point', async () => {
    const r = (await archiveRecords('saa-beeldbank-samples')).get('010001000946')!;
    expect(r.placeHints).toEqual([
      { type: 'adamlink-street', uri: 'https://adamlink.nl/geo/street/singel/4088' },
      { type: 'adamlink-street', uri: 'https://adamlink.nl/geo/street/torensteeg/4492' },
      { type: 'hisgis-point', uri: 'https://hisgis.nl/resource/atm/lp-102202' },
      { type: 'hisgis-point', uri: 'https://hisgis.nl/resource/atm/lp-102203' },
      { type: 'text', field: 'title', text: 'Het Singel, gezien in noordelijke richting naar de Torensluis en de Jan Rodenpoortstoren' },
    ]);
  });

  it('adds the building of the vanished-buildings graph', async () => {
    const r = (await archiveRecords('saa-beeldbank-drawings')).get('000000091529')!;
    expect(hintsOfType(r, 'adamlink-building')).toEqual([{ type: 'adamlink-building', uri: 'https://adamlink.nl/geo/building/nieuwe-leliestraat-33/796' }]);
    expect(hintsOfType(r, 'adamlink-street')).toEqual([{ type: 'adamlink-street', uri: 'https://adamlink.nl/geo/street/nieuwe-leliestraat/3159' }]);
    expect(hintsOfType(r, 'hisgis-point')).toEqual([{ type: 'hisgis-point', uri: 'https://hisgis.nl/resource/atm/lp-111184' }]);
  });

  it('leaves out the placeholder makers Anoniem and Onbekend', async () => {
    const r = (await archiveRecords('saa-beeldbank-drawings')).get('000000091529')!;
    expect(r.makers).toEqual([]);
    expect(r.makerDeathYear).toBeUndefined();
  });

  it('names a linked maker given name first and takes the year of death from the persons graph', async () => {
    const r = (await archiveRecords('saa-beeldbank-places')).get('010019000002')!;
    expect(r.makers).toEqual(['Jacob Olie']);
    expect(r.makerDeathYear).toBe(1905);
    expect(r.credit).toBe('Stadsarchief Amsterdam, Collectie Jacob Olie Jbz.');
  });

  it('leaves out a linked maker the persons graph has no label for, and keeps the written one', async () => {
    const r = (await archiveRecords('saa-beeldbank-samples')).get('010001000946')!;
    expect(r.makers).toEqual(['Dirk Jurriaan Sluyter']); // the link to person vinkeles-r/2423 has no label
  });

  it('takes the latest year of death and names a maker once', async () => {
    const persons = new Map<string, PersonInfo>([
      ['https://adamlink.nl/person/a/1', { label: 'Olie, Jacob', death: 1905 }],
      ['https://adamlink.nl/person/b/2', { label: 'Breitner, George Hendrik', death: 1923 }],
      ['https://adamlink.nl/person/c/3', { label: 'Onbekend' }],
    ]);
    const lines = [
      `<${A}X2> <${DC}creator> "Jacob Olie" .`,
      `<${A}X2> <${DC}creator> "onbekend" .`,
      `<${A}X2> <${DC}creator> <https://adamlink.nl/person/a/1> .`,
      `<${A}X2> <${DC}creator> <https://adamlink.nl/person/b/2> .`,
      `<${A}X2> <${DC}creator> <https://adamlink.nl/person/c/3> .`,
      `<${A}X2> <${DC}identifier> "X2" .`,
      `<${A}X2> <${DC}title> "Dam" .`,
    ];
    const [r] = await collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons }));
    expect(r.makers).toEqual(['Jacob Olie', 'George Hendrik Breitner']);
    expect(r.makerDeathYear).toBe(1923);
  });

  it('stores the record address and the code of the picture, and never a picture address', async () => {
    const extra = await archiveExtra();
    for (const name of ['saa-beeldbank-samples', 'saa-beeldbank-drawings', 'saa-beeldbank-bad-dates', 'saa-beeldbank-places', 'saa-beeldbank-two-titles']) {
      for (const r of (await archiveRecords(name, extra)).values()) {
        expect(r.recordUrl).toBe(A + r.sourceId);
        expect(r.archiveUuid).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
        expect(r.thumbUrl).toBeUndefined();
        expect(r.printUrl).toBeUndefined();
        expect(JSON.stringify(r)).not.toContain('memorix');
      }
    }
  });

  it('has no picture code when the images graph has no link for the record', async () => {
    const extra = await archiveExtra();
    extra.images = new Map();
    const r = (await archiveRecords('saa-beeldbank-samples', extra)).get('010005000555')!;
    expect(r.archiveUuid).toBeUndefined();
    expect('archiveUuid' in r).toBe(false);
  });

  it('leaves an empty description out', async () => {
    const r = (await archiveRecords('saa-beeldbank-samples')).get('010005000555')!;
    expect('description' in r).toBe(false);
  });

  it('trims a title and folds its line breaks; keeps the line breaks of a description', async () => {
    const lines = [
      `<${A}X3> <${DC}description> "  Eerste regel. \\nSerie: Bouw van de Gouden Koets\\n" .`,
      `<${A}X3> <${DC}identifier> "X3" .`,
      `<${A}X3> <${DC}title> "\\n\\n\\n\\"She stoops to conquer\\"   Goldsmith " .`,
    ];
    const [r] = await collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons: new Map() }));
    expect(r.title).toBe('"She stoops to conquer" Goldsmith');
    expect(r.description).toBe('Eerste regel.\nSerie: Bouw van de Gouden Koets');
    expect(r.credit).toBe('Stadsarchief Amsterdam');
    expect(r.kind).toBe('other'); // no type
    expect(r.rightsRaw).toBe('');
    expect(r.rightsOpen).toBe(false);
  });

  it('takes the first description that is not empty when there are two', async () => {
    const lines = [
      `<${A}X7> <${DC}description> "" .`,
      `<${A}X7> <${DC}description> "Elandsgracht 12: galerie" .`,
      `<${A}X7> <${DC}description> "Een derde tekst" .`,
      `<${A}X7> <${DC}identifier> "X7" .`,
    ];
    const records = await collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons: new Map() }));
    expect(records).toHaveLength(1);
    expect(records[0].description).toBe('Elandsgracht 12: galerie');
    expect(records[0].title).toBe('');
    expect(records[0].placeHints).toEqual([]); // no title, no title hint
  });

  it('refuses an export in which the triples of one record are not together', async () => {
    const lines = [
      `<${A}X4> <${DC}identifier> "X4" .`,
      `<${A}X5> <${DC}identifier> "X5" .`,
      `<${A}X4> <${DC}title> "Dam" .`,
    ];
    await expect(collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons: new Map() }))).rejects.toThrow(/not together/);
  });

  it('stops at a line that is not a triple instead of losing it', async () => {
    const lines = [
      '<https://data.adamlink.nl/saa/beeldbank/graphs/saa-beeldbank> {',
      `<${A}X9> <${DC}identifier> "X9" .`,
      `<${A}X9> <${DC}title> "Dam met een titel die niet wordt afgesloten .`,
      '}',
    ];
    await expect(collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons: new Map() }))).rejects.toThrow(/line 3 .*not a triple/);
  });

  it('reads past blank lines, comments and the braces of the graph', async () => {
    const lines = ['# a comment', '', '<https://data.adamlink.nl/saa/beeldbank/graphs/saa-beeldbank> {', `<${A}X10> <${DC}identifier> "X10" .`, '  ', '}', ''];
    const records = await collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons: new Map() }));
    expect(records.map((r) => r.id)).toEqual(['saa:X10']);
  });

  it('skips subjects that are not archive records', async () => {
    const lines = [`<http://example.org/other> <${DC}title> "Dam" .`, `<${A}X6> <${DC}identifier> "X6" .`];
    const records = await collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons: new Map() }));
    expect(records.map((r) => r.id)).toEqual(['saa:X6']);
  });
});

describe('archive records: the monuments set', () => {
  const none: ArchiveExtra = { images: new Map(), hisgis: new Map(), persons: new Map() };

  it('is its own source, with the picture link from its own graph', async () => {
    const records = await collect(recordsFromTriples(readLines(fixture('saa-monuments')), none));
    expect(records.map((r) => r.id)).toEqual(['saa-monuments:BMAB00001000001_001', 'saa-monuments:BMAB00011000102_006']);
    const [first] = records;
    expect(first.source).toBe('saa-monuments');
    expect(first.kind).toBe('photo');
    expect(first.archiveUuid).toBe('59781ff1-4592-c7e0-12ff-12f48cf7854f');
    expect(first.thumbUrl).toBeUndefined();
    expect(first.rightsOpen).toBe(false);
    expect(first.credit).toBe('Stadsarchief Amsterdam, Collectie Bureau Monumentenzorg: negatiefvellen');
  });

  it('takes the dates 1 January 1900 to 31 December 1995 for "not known": no years, the wording is kept', async () => {
    // 15,754 of the 41,733 records of this set carry exactly this pair, and no other range in the
    // set is wider than 50 years. The dated records are nearly all from 1950 or later.
    const records = await collect(recordsFromTriples(readLines(fixture('saa-monuments')), none));
    const [first] = records;
    expect('yearFrom' in first).toBe(false);
    expect('yearTo' in first).toBe(false);
    expect(first.dateText).toBe('1900-01-01/1995-12-31');
  });

  it('uses the other dates of a record that carries this pair next to a real date', async () => {
    const records = await collect(recordsFromTriples(readLines(fixture('saa-monuments')), none));
    const r = records[1];
    expect(r.yearFrom).toBe(1993);
    expect(r.yearTo).toBe(1993);
    expect(r.dateText).toBe('1993-01-01/1993-12-31');
    expect(hintsOfType(r, 'adamlink-building')).toHaveLength(1);
  });

  it('keeps a range that only shares one of the two dates, and the same pair in the main set', async () => {
    const A = 'http://beeldbank.amsterdam.nl/afbeelding/';
    const SEM = 'http://semanticweb.cs.vu.nl/2009/11/sem/';
    const DATE = '^^<http://www.w3.org/2001/XMLSchema#date>';
    const lines = (begin: string, end: string): string[] => [
      `<${A}X30> <http://purl.org/dc/elements/1.1/title> "Singel 100" .`,
      `<${A}X30> <${SEM}hasBeginTimeStamp> "${begin}"${DATE} .`,
      `<${A}X30> <${SEM}hasEndTimeStamp> "${end}"${DATE} .`,
    ];
    const monuments: ArchiveExtra = { ...none, source: 'saa-monuments' };
    const [halfA] = await collect(recordsFromTriples(linesOf(lines('1900-01-01', '1910-12-31')), monuments));
    expect([halfA.yearFrom, halfA.yearTo]).toEqual([1900, 1910]);
    const [halfB] = await collect(recordsFromTriples(linesOf(lines('1980-01-01', '1995-12-31')), monuments));
    expect([halfB.yearFrom, halfB.yearTo]).toEqual([1980, 1995]);
    const [filler] = await collect(recordsFromTriples(linesOf(lines('1900-01-01', '1995-12-31')), monuments));
    expect([filler.yearFrom, filler.yearTo]).toEqual([undefined, undefined]);
    const [mainSet] = await collect(recordsFromTriples(linesOf(lines('1900-01-01', '1995-12-31')), { ...none, source: 'saa' }));
    expect([mainSet.yearFrom, mainSet.yearTo]).toEqual([1900, 1995]);
  });

  it('can be told the source', async () => {
    const records = await collect(recordsFromTriples(readLines(fixture('saa-monuments')), { ...none, source: 'saa' }));
    expect(records[0].id).toBe('saa:BMAB00001000001_001');
    expect([records[0].yearFrom, records[0].yearTo]).toEqual([1900, 1995]);
  });
});

describe('other collections', () => {
  it('keeps only Amsterdam Museum records linked to a street or building', async () => {
    const persons = await loadPersons(fixture('persons'));
    const records = await collect(otherRecordsFromTriples(readLines(fixture('am-collection')), 'adamnet-am', { persons }));
    expect(records).toEqual([
      {
        id: 'adamnet-am:2688',
        source: 'adamnet-am',
        sourceId: '2688',
        kind: 'print',
        title: 'Houtewael bij Amsterdam',
        makers: ['Simon Frisius'],
        makerDeathYear: 1629,
        yearFrom: 1600,
        yearTo: 1624,
        dateText: '1600/1624',
        rightsRaw: 'http://creativecommons.org/publicdomain/mark/1.0/',
        rightsOpen: false,
        credit: 'Amsterdam Museum',
        recordUrl: 'http://hdl.handle.net/11259/collection.2688',
        // no thumbUrl: the museum's picture address is http, and only an https address is stored
        placeHints: [
          { type: 'adamlink-street', uri: 'https://adamlink.nl/geo/street/houtewael/6121' },
          { type: 'text', field: 'title', text: 'Houtewael bij Amsterdam' },
        ],
      } satisfies ImageRecord,
    ]);
    expect('thumbUrl' in records[0]).toBe(false);
    expect(JSON.stringify(records[0])).not.toContain('adlibhosting');
  });

  it('names a maker "after" someone with that word, without the year of death', async () => {
    const persons = new Map<string, PersonInfo>([['https://adamlink.nl/person/saenredam-pieter-jansz/2042', { label: 'Saenredam, Pieter Jansz.', death: 1665 }]]);
    const text = readFileSync(fixture('am-collection'), 'utf8').split('\n');
    const withStreet = [...text.slice(0, 2), '<http://hdl.handle.net/11259/collection.1> <http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/street/dam/903> .', ...text.slice(2)];
    const records = await collect(otherRecordsFromTriples(linesOf(withStreet), 'adamnet-am', { persons }));
    const r = records.find((x) => x.sourceId === '1')!;
    expect(r.makers).toEqual(['naar Pieter Jansz. Saenredam']);
    expect(r.makerDeathYear).toBeUndefined();
    expect(r.rightsOpen).toBe(false);
  });

  it('keeps a Noord-Hollands Archief record with a street, without a picture address on a host that is never called', async () => {
    const records = await collect(otherRecordsFromTriples(readLines(fixture('nha-beeldbank')), 'adamnet-nha', { persons: new Map() }));
    expect(records).toHaveLength(1); // the other record has only a place name
    const [r] = records;
    expect(r.id).toBe('adamnet-nha:00d43662-15ef-66f0-7aab-7c6a4de3bd0f');
    expect(r.title).toBe('Gem. bureau monumentenzorg Amsterdam, Keizersgracht 672');
    expect('description' in r).toBe(false); // the same text as the title
    expect(r.kind).toBe('photo'); // the second of its two types
    expect(r.makers).toEqual([]); // "Anoniem"
    expect(r.yearFrom).toBe(1950);
    expect(r.yearTo).toBe(1980);
    expect(r.rightsRaw).toBe('');
    expect(r.rightsOpen).toBe(false);
    expect(r.thumbUrl).toBeUndefined();
    expect(r.archiveUuid).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain('memorix');
    expect(r.credit).toBe('Noord-Hollands Archief');
    expect(r.recordUrl).toBe('https://hdl.handle.net/21.12102/00d43662-15ef-66f0-7aab-7c6a4de3bd0f');
  });

  it('keeps an IISG record whose street link sits in the streets graph', async () => {
    const places = await loadSpatialLinks(fixture('iisg-streets'));
    const records = await collect(otherRecordsFromTriples(readLines(fixture('iisg-beeldbank')), 'adamnet-iisg', { persons: new Map(), places }));
    expect(records).toHaveLength(1);
    const [r] = records;
    expect(r.id).toBe('adamnet-iisg:1053819');
    expect(r.title).toBe('[Photo.]');
    expect(r.description).toBe('Politieoptreden op de Westermarkt. Uit coll. Provo, F14.');
    expect(r.kind).toBe('photo');
    expect(r.yearFrom).toBe(1966);
    expect(r.yearTo).toBe(1966);
    expect(r.dateText).toBe('1966-03-10');
    expect(r.rightsRaw).toBe('pictoright');
    expect(r.rightsOpen).toBe(false);
    expect(r.makers).toEqual([]); // the maker is an address without a name in the graphs read
    expect('thumbUrl' in r).toBe(false); // its picture address is http://hdl.handle.net/10622/...: not https, not stored
    expect(JSON.stringify(r)).not.toContain('hdl.handle.net/10622');
    expect(r.placeHints).toEqual([
      { type: 'adamlink-street', uri: 'https://adamlink.nl/geo/street/westermarkt/4962' },
      { type: 'text', field: 'place-label', text: 'Amsterdam. (Netherlands)' },
      { type: 'text', field: 'title', text: '[Photo.]' },
    ]);
  });

  it('prefers the Dutch description when the descriptions carry a language', async () => {
    const item = 'http://hdl.handle.net/11259/collection.9';
    const lines = [
      `<${item}> <${DC}description> "A view of the Dam."@en .`,
      `<${item}> <${DC}description> "Gezicht op de Dam."@nl .`,
      `<${item}> <${DC}title> "Dam" .`,
      `<${item}> <http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/street/dam/903> .`,
    ];
    const [r] = await collect(otherRecordsFromTriples(linesOf(lines), 'adamnet-am', { persons: new Map() }));
    expect(r.description).toBe('Gezicht op de Dam.');
    expect(r.kind).toBe('other'); // no type the rules know
  });

  it('reads a year out of loose date text and never marks these collections as open', async () => {
    const item = 'https://iisg.amsterdam/id/item/7';
    const lines = (begin: string, rights: string): string[] => [
      `<${item}> <${DC}rights> ${rights} .`,
      `<${item}> <${DC}title> "Dam" .`,
      `<${item}> <http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/street/dam/903> .`,
      `<${item}> <http://semanticweb.cs.vu.nl/2009/11/sem/hasBeginTimeStamp> "${begin}" .`,
    ];
    const one = async (begin: string, rights = '"pictoright"'): Promise<ImageRecord> =>
      (await collect(otherRecordsFromTriples(linesOf(lines(begin, rights)), 'adamnet-iisg', { persons: new Map() })))[0];
    expect(await one('1936, February 15.')).toMatchObject({ yearFrom: 1936, yearTo: 1936, dateText: '1936, February 15.' });
    expect(await one('1991-09')).toMatchObject({ yearFrom: 1991, yearTo: 1991 });
    const unreadable = await one('19XX');
    expect(unreadable.yearFrom).toBeUndefined();
    expect(unreadable.dateText).toBe('19XX');
    for (const rights of ['"Public domain"', '"Auteursrechtvrij"', '<http://creativecommons.org/publicdomain/mark/1.0/>', '<https://creativecommons.org/publicdomain/zero/1.0/>']) {
      const r = await one('1900', rights);
      expect(r.rightsOpen, rights).toBe(false);
      expect(r.licenseShort).toBeUndefined();
    }
  });

  it('splits the makers the Noord-Hollands Archief writes in one text, and leaves the placeholder out', async () => {
    const item = (n: number): string => `https://hdl.handle.net/21.12102/0000000${n}-0000-0000-0000-000000000000`;
    const lines = (n: number, creator: string): string[] => [
      `<${item(n)}> <${DC}creator> "${creator}" .`,
      `<${item(n)}> <${DC}title> "Dam" .`,
      `<${item(n)}> <http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/street/dam/903> .`,
    ];
    const records = await collect(
      otherRecordsFromTriples(
        linesOf([
          ...lines(1, 'Houbraken, Jacob (1698-1780); Mijn, Frans van der (1719-1783)'), // as in the export
          ...lines(2, 'Gemeentelijke Dienst Volkshuisvesting Amsterdam; Anoniem'), // as in the export
          ...lines(3, 'Anoniem; onbekend'),
        ]),
        'adamnet-nha',
        { persons: new Map() },
      ),
    );
    expect(records.map((r) => r.makers)).toEqual([
      ['Houbraken, Jacob (1698-1780)', 'Mijn, Frans van der (1719-1783)'],
      ['Gemeentelijke Dienst Volkshuisvesting Amsterdam'],
      [],
    ]);
  });

  it('keeps a maker of the archive with a semicolon in the name whole', async () => {
    const lines = [`<${A}X11> <${DC}creator> "Dienst Publieke Werken; afdeling Stadsontwikkeling" .`, `<${A}X11> <${DC}identifier> "X11" .`];
    const [r] = await collect(recordsFromTriples(linesOf(lines), { images: new Map(), hisgis: new Map(), persons: new Map() }));
    expect(r.makers).toEqual(['Dienst Publieke Werken; afdeling Stadsontwikkeling']);
  });

  it('takes the first line of the description as the title of a record without a title', async () => {
    const item = (n: number): string => `https://iisg.amsterdam/id/item/${n}`;
    const street = (n: number): string => `<${item(n)}> <http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/street/dam/903> .`;
    const lines = [
      // as in the export: a poster without a title
      `<${item(1258948)}> <${DC}description> "Najaarstentoonstelling in het Natuurhistorisch Museum, Linnaeusparkweg nr. 7." .`,
      street(1258948),
      `<${item(2)}> <${DC}description> "  Eerste regel. \\nTweede regel." .`,
      street(2),
      street(3), // neither a title nor a description
    ];
    const [one, two, three] = await collect(otherRecordsFromTriples(linesOf(lines), 'adamnet-iisg', { persons: new Map() }));
    expect(one.title).toBe('Najaarstentoonstelling in het Natuurhistorisch Museum, Linnaeusparkweg nr. 7.');
    expect('description' in one).toBe(false); // the same text
    expect(one.placeHints).toContainEqual({ type: 'text', field: 'title', text: one.title });
    expect(two.title).toBe('Eerste regel.');
    expect(two.description).toBe('Eerste regel.\nTweede regel.');
    expect(three.title).toBe('');
    expect(three.placeHints).toEqual([{ type: 'adamlink-street', uri: 'https://adamlink.nl/geo/street/dam/903' }]);
  });

  describe('kind', () => {
    const AAT = 'http://vocab.getty.edu/aat/';
    const STREET = '<http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/street/dam/903> .';
    /** One record with these type values, in this order: a number is a type address, anything else a type text. */
    const kindOf = async (source: 'adamnet-am' | 'adamnet-nha' | 'adamnet-iisg', types: string[], title = 'Dam'): Promise<string> => {
      const item = { 'adamnet-am': 'http://hdl.handle.net/11259/collection.7', 'adamnet-nha': 'https://hdl.handle.net/21.12102/7', 'adamnet-iisg': 'https://iisg.amsterdam/id/item/7' }[source];
      const lines = [
        `<${item}> <${DC}title> "${title}" .`,
        ...types.map((t) => `<${item}> <${DC}type> ${/^\d+$/.test(t) ? `<${AAT}${t}>` : `"${t}"`} .`),
        `<${item}> ${STREET}`,
      ];
      const [r] = await collect(otherRecordsFromTriples(linesOf(lines), source, { persons: new Map() }));
      return r.kind;
    };

    it('calls an Amsterdam Museum record of type 300177435 a painting', async () => {
      // as in the export: collection.101522, and nine ceiling paintings with a type text next to the address
      expect(await kindOf('adamnet-am', ['300177435'], 'Spuistraat, ter hoogte van nr. 248')).toBe('painting');
      expect(await kindOf('adamnet-am', ['300177435', 'plafondschildering'])).toBe('painting');
      expect(await kindOf('adamnet-am', ['300121995', '300177435'])).toBe('painting');
    });

    it('calls a stereo card a photo', async () => {
      // as in the export: collection.74574 (24 records have these two types, 71 the photo type and the stereo card type)
      expect(await kindOf('adamnet-am', ['300054225', '300162872'], 'Stereokaart voorstellende de Blauwburgwal')).toBe('photo');
      expect(await kindOf('adamnet-am', ['300046300', '300162872'])).toBe('photo');
      expect(await kindOf('adamnet-am', ['300162872'])).toBe('photo');
    });

    it('reads the same two types in the other collections of the copy', async () => {
      expect(await kindOf('adamnet-iisg', ['300177435'], '[Painting.]')).toBe('painting'); // as in the export: item 1219938
      expect(await kindOf('adamnet-nha', ['300162872'])).toBe('photo');
    });

    it('lets one of the seven types of the archive win, wherever it stands', async () => {
      // as in the export: sixteen designs of the IISG are typed drawing and painting
      expect(await kindOf('adamnet-iisg', ['Design.', '300033970', '300033973', '300177435'])).toBe('drawing');
      expect(await kindOf('adamnet-am', ['300177435', '300033973'])).toBe('drawing');
      expect(await kindOf('adamnet-am', ['300162872', '300026819'])).toBe('postcard');
      expect(await kindOf('adamnet-nha', ['300026819', '300046300'])).toBe('postcard'); // the first of two archive types, as before
    });

    it('stays "other" for an object that is not a picture', async () => {
      expect(await kindOf('adamnet-am', ['300046025', 'gelegenheidspenning'])).toBe('other'); // a medal
      expect(await kindOf('adamnet-am', ['kinderservies', '300236054'])).toBe('other'); // tableware
      expect(await kindOf('adamnet-am', ['300054225'])).toBe('other'); // "fotografie" alone says too little
      expect(await kindOf('adamnet-am', [])).toBe('other');
      expect(await kindOf('adamnet-am', ['3001774350'])).toBe('other'); // another number that starts the same
    });
  });

  describe('picture address', () => {
    const item = (n: number): string => `http://hdl.handle.net/11259/collection.${n}`;
    const lines = (n: number, pictures: string[]): string[] => [
      `<${item(n)}> <${DC}title> "Dam" .`,
      `<${item(n)}> <http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/street/dam/903> .`,
      ...pictures.map((p) => `<${item(n)}> <http://xmlns.com/foaf/0.1/depiction> <${p}> .`),
    ];
    const one = async (pictures: string[]): Promise<ImageRecord> => (await collect(otherRecordsFromTriples(linesOf(lines(1, pictures)), 'adamnet-am', { persons: new Map() })))[0];
    // as in the exports
    const MUSEUM = 'http://amasp.adlibhosting.com/wwwopacx_images/wwwopac.ashx?command=getcontent&server=images&value=1370.JPG';
    const IISG = 'http://hdl.handle.net/10622/30051002224043?locatt=view:level3';

    it('is not stored when it is not https', async () => {
      for (const picture of [MUSEUM, IISG, 'ftp://example.org/pictures/1.jpg', 'HTTP://example.org/pictures/1.jpg']) {
        const r = await one([picture]);
        expect('thumbUrl' in r, picture).toBe(false);
        expect(JSON.stringify(r)).not.toContain(picture);
      }
    });

    it('is stored when it is https', async () => {
      expect((await one(['https://example.org/pictures/1.jpg'])).thumbUrl).toBe('https://example.org/pictures/1.jpg');
      expect((await one(['HTTPS://example.org/pictures/1.jpg'])).thumbUrl).toBe('HTTPS://example.org/pictures/1.jpg');
    });

    it('is the first https address when a record has several', async () => {
      const r = await one([MUSEUM, 'https://example.org/pictures/2.jpg', 'https://example.org/pictures/3.jpg']);
      expect(r.thumbUrl).toBe('https://example.org/pictures/2.jpg');
    });

    it('is never one on a host that is never called, https or not', async () => {
      for (const picture of [
        'https://images.memorix.nl/ranh/thumb/640x480/00000000-0000-0000-0000-000000000000.jpg',
        'http://images.memorix.nl/ams/thumb/640x480/00000000-0000-0000-0000-000000000000.jpg',
        'https://archief.amsterdam/x.jpg',
      ]) {
        const r = await one([picture, MUSEUM]);
        expect('thumbUrl' in r, picture).toBe(false);
        expect(JSON.stringify(r)).not.toContain('memorix');
      }
    });
  });

  describe('dates', () => {
    const AAT = 'http://vocab.getty.edu/aat/';
    const SEM = 'http://semanticweb.cs.vu.nl/2009/11/sem/';
    const item = 'https://iisg.amsterdam/id/item/7';
    const one = async (type: string, begin: string | undefined, end?: string): Promise<ImageRecord> => {
      const lines = [
        `<${item}> <${DC}title> "Dam" .`,
        `<${item}> <${DC}type> <${AAT}${type}> .`,
        `<${item}> <http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/street/dam/903> .`,
        ...(begin === undefined ? [] : [`<${item}> <${SEM}hasBeginTimeStamp> "${begin}" .`]),
        ...(end === undefined ? [] : [`<${item}> <${SEM}hasEndTimeStamp> "${end}" .`]),
      ];
      return (await collect(otherRecordsFromTriples(linesOf(lines), 'adamnet-iisg', { persons: new Map() })))[0];
    };
    const PHOTO = '300046300';
    const POSTCARD = '300026819';
    const PRINT = '300041273';

    it('runs from the earliest year to the latest year of the begin text and the end text', async () => {
      expect(await one(PHOTO, 'Ca. 1903', 'Ca. 1903')).toMatchObject({ yearFrom: 1898, yearTo: 1908, dateText: 'Ca. 1903' }); // as in the export
      expect(await one(PRINT, '1600', '1624')).toMatchObject({ yearFrom: 1600, yearTo: 1624, dateText: '1600/1624' });
      expect(await one(PHOTO, '1950-01-01', '1980-12-31')).toMatchObject({ yearFrom: 1950, yearTo: 1980 });
      expect(await one(PHOTO, undefined, '1936, February 15.')).toMatchObject({ yearFrom: 1936, yearTo: 1936, dateText: '1936, February 15.' });
      expect(await one(PHOTO, '1955, 31 maart-4 april.', '1955, 31 maart-4 april.')).toMatchObject({ yearFrom: 1955, yearTo: 1955 }); // as in the export
    });

    it('reads "na 1885" as 1885 to 1910 and "voor 1905" as 1880 to 1905, as every source does', async () => {
      expect(await one(PHOTO, 'na 1885', 'na 1885')).toMatchObject({ yearFrom: 1885, yearTo: 1910, dateText: 'na 1885' });
      expect(await one(PHOTO, 'voor 1905', 'voor 1905')).toMatchObject({ yearFrom: 1880, yearTo: 1905, dateText: 'voor 1905' });
      expect(await one(PRINT, 'na 1885')).toMatchObject({ yearFrom: 1885, yearTo: 1910 });
      expect(await one(PRINT, undefined, 'voor 1905')).toMatchObject({ yearFrom: 1880, yearTo: 1905 });
      // begin and end together: the begin text starts the range and the end text ends it
      expect(await one(PHOTO, 'na 1885', 'voor 1905')).toMatchObject({ yearFrom: 1885, yearTo: 1905, dateText: 'na 1885/voor 1905' });
      expect(await one(PHOTO, '1885', 'na 1890')).toMatchObject({ yearFrom: 1885, yearTo: 1915 });
    });

    it('leaves a photo or postcard with a year before 1400 undated and keeps the wording of the source', async () => {
      for (const type of [PHOTO, POSTCARD]) {
        const early = await one(type, '1190', '1190');
        expect('yearFrom' in early).toBe(false);
        expect('yearTo' in early).toBe(false);
        expect(early.dateText).toBe('1190');
        // "ca." reaches back to 1397: also a year before 1400
        const about = await one(type, 'Ca. 1402', 'Ca. 1402');
        expect('yearFrom' in about).toBe(false);
        expect('yearTo' in about).toBe(false);
        expect(about.dateText).toBe('Ca. 1402');
      }
      expect(await one(PHOTO, '1400', '1400')).toMatchObject({ yearFrom: 1400, yearTo: 1400 });
      expect(await one(PRINT, 'Ca. 1402', 'Ca. 1402')).toMatchObject({ yearFrom: 1397, yearTo: 1407, dateText: 'Ca. 1402' });
    });

    it('is undated too when only one of the two date texts of a photo or postcard holds a year before 1400', async () => {
      // The date rules pass over a number below 1400 in loose text, so the good year alone would be left.
      for (const type of [PHOTO, POSTCARD]) {
        for (const [begin, end, dateText] of [
          ['1190', '1990', '1190/1990'],
          ['1950-01-01', '1095-12-31', '1950-01-01/1095-12-31'],
          ['1388', '1867', '1388/1867'], // the shape occurs in the export, on an object that is no picture
          ['0950, mei', 'Ca. 1950', '0950, mei/Ca. 1950'],
        ]) {
          const r = await one(type, begin, end);
          expect('yearFrom' in r, dateText).toBe(false);
          expect('yearTo' in r, dateText).toBe(false);
          expect(r.dateText).toBe(dateText);
        }
      }
    });

    it('does not take a day, a placeholder or a part of a longer number for a year before 1400', async () => {
      expect(await one(PHOTO, '1936, February 15.', '1936, February 15.')).toMatchObject({ yearFrom: 1936, yearTo: 1936 });
      expect(await one(PHOTO, '1955, 31 maart-4 april.')).toMatchObject({ yearFrom: 1955, yearTo: 1955 }); // as in the export
      expect(await one(PHOTO, '0000', '1950')).toMatchObject({ yearFrom: 1950, yearTo: 1950, dateText: '0000/1950' }); // year 0 is "no value", not a typing error
      expect(await one(POSTCARD, '1950', 'nr. 11901234')).toMatchObject({ yearFrom: 1950, yearTo: 1950 });
      expect(await one(POSTCARD, '1950', 'A1190')).toMatchObject({ yearFrom: 1950, yearTo: 1950 });
    });

    it('leaves the years of every other kind as the date rules read them', async () => {
      // as in the export: collection.48336 ("1300" to "1400") and collection.63986 ("1388" to "1867")
      expect(await one(PRINT, '1300', '1400')).toMatchObject({ yearFrom: 1400, yearTo: 1400, dateText: '1300/1400' });
      expect(await one(PRINT, '1388', '1867')).toMatchObject({ yearFrom: 1867, yearTo: 1867, dateText: '1388/1867' });
      const early = await one(PRINT, '1200', '1299');
      expect('yearFrom' in early).toBe(false);
      expect(early.dateText).toBe('1200/1299');
    });
  });
});

describe('Rijksmuseum links', () => {
  it('lists the street and building links per record of the copy, by its handle', async () => {
    expect(await rmaLinksFromTriples(readLines(fixture('rma-beeldbank')))).toEqual({
      'http://hdl.handle.net/10934/RM0001.COLLECT.10018': ['https://adamlink.nl/geo/building/nieuwe-kerk/1222'],
      'http://hdl.handle.net/10934/RM0001.COLLECT.10070': ['https://adamlink.nl/geo/street/kalverstraat/2269'],
    });
  });

  it('keeps title and years next to the links, for a later match with the museum\'s own records', async () => {
    expect(await rmaRecordsFromTriples(readLines(fixture('rma-beeldbank')))).toEqual([
      {
        handle: 'http://hdl.handle.net/10934/RM0001.COLLECT.10018',
        titles: ['De inhuldiging van koning Willem II in de Nieuwe Kerk te Amsterdam, 28 november 1840'],
        yearFrom: 1840,
        yearTo: 1845,
        links: ['https://adamlink.nl/geo/building/nieuwe-kerk/1222'],
      },
      {
        handle: 'http://hdl.handle.net/10934/RM0001.COLLECT.10070',
        titles: ['De boekhandel en het loterijkantoor van Jan de Groot in de Kalverstraat in Amsterdam'],
        yearFrom: 1779,
        yearTo: 1779,
        links: ['https://adamlink.nl/geo/street/kalverstraat/2269'],
      },
    ]);
  });

  it('leaves out a record with only a place name', async () => {
    const lines = [
      '<http://hdl.handle.net/10934/RM0001.COLLECT.1> <http://purl.org/dc/terms/spatial> "IJ" .',
      '<http://hdl.handle.net/10934/RM0001.COLLECT.1> <http://purl.org/dc/terms/spatial> <http://sws.geonames.org/2759794/> .',
    ];
    expect(await rmaLinksFromTriples(linesOf(lines))).toEqual({});
  });
});

describe('normalize stage', () => {
  /** A raw folder as fetch:adamlink leaves it, built from the fixtures. */
  function rawFromFixtures(): string {
    const raw = join(dir, 'raw-fixtures');
    mkdirSync(raw, { recursive: true });
    const text = (name: string): string => readFileSync(fixture(name), 'utf8');
    const body = (name: string): string => text(name).split('\n').slice(1).filter((l) => l !== '}' && l !== '').join('\n');
    const main = ['saa-beeldbank-samples', 'saa-beeldbank-drawings', 'saa-beeldbank-bad-dates', 'saa-beeldbank-places', 'saa-beeldbank-two-titles'];
    const merged = ['<https://data.adamlink.nl/saa/beeldbank/graphs/saa-beeldbank> {', ...main.map(body), '}', ''].join('\n');
    writeFileSync(join(raw, 'saa-beeldbank.trig.gz'), gzipSync(merged));
    for (const name of ['saa-images', 'saa-beeldbank-hisgis', 'saa-vg', 'persons', 'saa-monuments', 'am-collection', 'nha-beeldbank', 'iisg-beeldbank', 'iisg-streets', 'rma-beeldbank']) {
      writeFileSync(join(raw, `${name}.trig.gz`), gzipSync(text(name)));
    }
    return raw;
  }

  it('writes one file per source, the Rijksmuseum links and the counts', async () => {
    const workDir = join(dir, 'work');
    const result = await normalizeAdamlink({ rawDir: rawFromFixtures(), workDir, log: () => {} });

    const saa = await collect(readJsonl<ImageRecord>(join(workDir, 'records', 'saa.jsonl.gz')));
    expect(saa).toHaveLength(10);
    expect(new Set(saa.map((r) => r.id)).size).toBe(10);
    expect(saa.every((r) => r.source === 'saa')).toBe(true);
    expect((await collect(readJsonl<ImageRecord>(join(workDir, 'records', 'saa-monuments.jsonl.gz')))).map((r) => r.source)).toEqual(['saa-monuments', 'saa-monuments']);
    for (const source of ['adamnet-am', 'adamnet-nha', 'adamnet-iisg'] as const) {
      const records = await collect(readJsonl<ImageRecord>(join(workDir, 'records', `${source}.jsonl.gz`)));
      expect(records.map((r) => r.source)).toEqual([source]);
      // their picture addresses are http, or on a host that is never called: none is written or counted
      expect(records.some((r) => 'thumbUrl' in r), source).toBe(false);
      expect(result.stats[source]?.withImage, source).toBe(0);
    }

    expect(result.stats.saa).toEqual({
      records: 10,
      withImage: 10,
      withMark: 5,
      dated: 9,
      withStreet: 8,
      withBuilding: 2,
      withPoint: 6,
      withPlaceLabel: 2,
      withMaker: 8,
      withMakerDeathYear: 3,
      perKind: { print: 2, photo: 5, 'building-drawing': 2, map: 1 },
    });
    expect(result.rmaLinks).toBe(2);
    expect(Object.keys(JSON.parse(readFileSync(join(workDir, 'adamlink', 'rma-links.json'), 'utf8')))).toHaveLength(2);
    expect(JSON.parse(readFileSync(join(workDir, 'adamlink', 'rma-records.json'), 'utf8')).map((r: { handle: string }) => r.handle)).toEqual([
      'http://hdl.handle.net/10934/RM0001.COLLECT.10018',
      'http://hdl.handle.net/10934/RM0001.COLLECT.10070',
    ]);
    const stats = JSON.parse(readFileSync(join(workDir, 'adamlink', 'normalize-stats.json'), 'utf8'));
    expect(Object.keys(stats.sources).sort()).toEqual(['adamnet-am', 'adamnet-iisg', 'adamnet-nha', 'saa', 'saa-monuments']);
    expect(stats.sources.saa.records).toBe(10);
  });

  it('gives a monuments record the building of the vanished-buildings graph too', async () => {
    const raw = rawFromFixtures();
    // The real graph links records of both sets; the fixture only has records of the main set.
    const monument = `<${A}BMAB00001000001_001> <http://purl.org/dc/terms/spatial> <https://adamlink.nl/geo/building/de-liefde/568> .`;
    const vg = readFileSync(fixture('saa-vg'), 'utf8').replace(/\}\s*$/, `${monument}\n}\n`);
    writeFileSync(join(raw, 'saa-vg.trig.gz'), gzipSync(vg));
    const workDir = join(dir, 'work');
    const result = await normalizeAdamlink({ rawDir: raw, workDir, sources: ['saa-monuments'], log: () => {} });

    const [first, second] = await collect(readJsonl<ImageRecord>(join(workDir, 'records', 'saa-monuments.jsonl.gz')));
    expect(first.id).toBe('saa-monuments:BMAB00001000001_001');
    expect(hintsOfType(first, 'adamlink-building')).toEqual([{ type: 'adamlink-building', uri: 'https://adamlink.nl/geo/building/de-liefde/568' }]);
    expect(hintsOfType(second, 'adamlink-building')).toHaveLength(1); // its own link, nothing added
    expect(result.stats['saa-monuments']?.withBuilding).toBe(2);
  });

  it('says which file is missing', async () => {
    await expect(normalizeAdamlink({ rawDir: join(dir, 'nothing'), workDir: join(dir, 'work'), log: () => {} })).rejects.toThrow(/persons\.trig\.gz is missing; run fetch:adamlink/);
  });
});
