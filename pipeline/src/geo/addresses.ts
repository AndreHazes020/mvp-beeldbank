/**
 * From an address to a position. Three lookups, built once by `build:geo-addresses`:
 *
 * - the HISGIS location points that archive records link to, with their positions corrected;
 * - the historical street + house number table of Adamlink (1876, 1909, 1920, 1943; the source of
 *   1870 still numbers houses per district and is left out);
 * - today's addresses from the address register (BAG), all 640 thousand of them, as a list and
 *   as a street + house number table.
 *
 * `byStreetNumber` answers from the historical table first and from today's addresses only when
 * the street has no such number there.
 *
 * Also here: the pager for the register's OGC API (used for addresses and for buildings), which
 * saves every page and resumes at the saved "next" address after an interruption.
 */
import { readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { openJsonlWriter, readJsonl, readLines, readZipEntries, writeFileAtomic } from '../lib/files.ts';
import { distanceM, rdToWgs84 } from '../lib/geo.ts';
import { politeFetch } from '../lib/http.ts';
import {
  GEO_DIRS,
  csvRows,
  ensureRawFile,
  isFilledFile,
  requireRawFile,
  round7,
  stageLog,
  type GeoDirs,
  type NetOpts,
  type RawFile,
  type StreetIndex,
} from './streets.ts';

export interface Geocoder {
  /** Corrected position of a HISGIS location point (`https://hisgis.nl/resource/atm/lp-<n>`). */
  hisgisPoint(uri: string): [number, number] | undefined;
  /**
   * Position of a house number on an Adamlink street. `number` may carry a letter ("12a") or be a
   * range ("186-188": the first number counts). From the historical table the entry whose source
   * year is nearest to `year` (no year: the latest); else today's address through the street's
   * register number.
   */
  byStreetNumber(streetUri: string, number: string, year?: number): { lon: number; lat: number; method: 'housenumber-hist' | 'housenumber-bag' } | undefined;
}

/** One address of today's register. `number` is house number, letter and suffix as one string: "93", "119C", "56-1". */
export interface BagAddress {
  id: string;
  streetBagId: string;
  street: string;
  number: string;
  lon: number;
  lat: number;
  /** "Naamgeving uitgegeven" (in use) or "Naamgeving ingetrokken" (withdrawn). */
  status: string;
}

const HISGIS_QUERY = 'PREFIX geo: <http://www.opengis.net/ont/geosparql#> SELECT ?lp ?wkt WHERE { ?lp geo:hasGeometry/geo:asWKT ?wkt } ORDER BY ?lp';

export const ADDRESS_FILES = {
  hisgis: {
    name: 'hisgis-points.csv',
    scout: 'h3.csv',
    url: 'https://api.druid.datalegend.net/datasets/nlgis/HISGIS-LocationPoints/sparql',
    post: 'query=' + encodeURIComponent(HISGIS_QUERY),
    accept: 'text/csv',
  },
  points: { name: '20230920-lps.csv.zip', scout: 'adamaddr/20230920-lps.csv.zip', url: 'https://adamlink.nl/downloads/20230920-lps.csv.zip' },
  addresses: { name: '20230920-adressen.csv.zip', scout: 'adamaddr/20230920-adressen.csv.zip', url: 'https://adamlink.nl/downloads/20230920-adressen.csv.zip' },
} satisfies Record<string, RawFile>;

/** Box around the municipality (with Weesp) plus a margin; without a box the register stalls near the end. */
export const BAG_BBOX = '4.7268,52.2760,5.1097,52.4331';
export const BAG_ITEMS = 'https://api.pdok.nl/kadaster/bag/ogc/v2/collections';
export const BAG_ADDRESS_URL = `${BAG_ITEMS}/adres/items?f=json&limit=1000&bbox=${BAG_BBOX}&bronhouder_identificatie=0363`;

const BAG_ADDRESS_FOLDER = 'bag-adres';
const SCOUT_ADDRESS_SUMMARY = join('adresfull', 'adres0363.summary.jsonl');
const SCOUT_ADDRESS_LOG = join('adresfull', 'adres0363.log');

const WORK_FILES = {
  hisgis: 'hisgis-points.json',
  historical: 'hist-addresses.json',
  bagAddresses: 'bag-addresses.jsonl.gz',
  bagNumbers: 'bag-numbers.json',
} as const;

/** A street + number whose positions lie further apart than this (diagonal of the box around them) is not used. */
export const MAX_SPREAD_M = 100;

// ---------------------------------------------------------------------------------------------
// HISGIS points

/**
 * The published positions lie about 113 m north and 24 m east of the real ones (grid coordinates
 * converted without the datum shift). Measured against 36 thousand points of Adamlink's own
 * edition: longitude + 0.0003588, latitude + 0.0010150, with under half a metre of spread.
 */
export const HISGIS_SHIFT = { lon: 0.0003588, lat: 0.001015 } as const;

export function correctHisgisPoint(lon: number, lat: number): [number, number] {
  return [round7(lon - HISGIS_SHIFT.lon), round7(lat - HISGIS_SHIFT.lat)];
}

/** The point list (`lp,wkt` rows as the SPARQL endpoint gives them): point number to corrected position. */
export function hisgisPointsFromCsv(text: string): Map<string, [number, number]> {
  const points = new Map<string, [number, number]>();
  for (const line of text.split('\n')) {
    const m = /\/lp-(\d+)"?,\s*"?point\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/i.exec(line);
    if (!m) continue;
    const lon = Number(m[2]);
    const lat = Number(m[3]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) points.set(m[1], correctHisgisPoint(lon, lat));
  }
  return points;
}

// ---------------------------------------------------------------------------------------------
// House numbers and groups of positions

/** "467" → 467; "12a" → 12 + a; "186-188" → 186; "56-H" → 56. Nothing for text that does not start with a number. */
export function parseHouseNumber(value: string): { digits: string; letter?: string } | undefined {
  const m = /^\s*0*([1-9]\d{0,4})\s*(?:([a-zA-Z])(?![a-zA-Z]))?/.exec(value);
  if (!m) return undefined;
  return m[2] ? { digits: m[1], letter: m[2].toLowerCase() } : { digits: m[1] };
}

function median(sorted: number[]): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Middle value per axis of positions given as `[lon, lat, lon, lat, …]`. */
export function medianPoint(flat: number[]): [number, number] {
  const lons: number[] = [];
  const lats: number[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    lons.push(flat[i]);
    lats.push(flat[i + 1]);
  }
  lons.sort((a, b) => a - b);
  lats.sort((a, b) => a - b);
  return [median(lons), median(lats)];
}

/** Diagonal, in metres, of the box around positions given as `[lon, lat, lon, lat, …]`. */
export function extentM(flat: number[]): number {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    if (flat[i] < minLon) minLon = flat[i];
    if (flat[i] > maxLon) maxLon = flat[i];
    if (flat[i + 1] < minLat) minLat = flat[i + 1];
    if (flat[i + 1] > maxLat) maxLat = flat[i + 1];
  }
  if (minLon === Infinity || (minLon === maxLon && minLat === maxLat)) return 0;
  return distanceM(minLon, minLat, maxLon, maxLat);
}

function pushPoint(groups: Map<string, number[]>, key: string, lon: number, lat: number): void {
  const flat = groups.get(key);
  if (flat) flat.push(lon, lat);
  else groups.set(key, [lon, lat]);
}

function roundedMedian(flat: number[]): [number, number] {
  const [lon, lat] = medianPoint(flat);
  return [round7(lon), round7(lat)];
}

// ---------------------------------------------------------------------------------------------
// Historical addresses

/** Street URI → number ("12", and "12a" when the source has the letter) → `[source year, lon, lat]`, oldest first. */
export type HistTable = Map<string, Map<string, [year: number, lon: number, lat: number][]>>;

/**
 * Until 1875 the city numbered its houses per district, not along the street. A source from
 * before that year gives a street name with a district number: in the population register of
 * 1864-1874 "Singel 450" is number 450 of district G, the house the 1876 atlas calls Singel 65.
 * Measured on the 2023 files: of 145 street + number pairs that the 1870 and the 1876 source
 * share, 17 lie within 25 m of each other (1876 against 1909: 97 in 100). Such numbers are
 * counted and kept out of the lookup.
 */
export const STREET_NUMBERS_SINCE = 1875;

export interface HistYearStats {
  /** Address rows of this source year. */
  rows: number;
  /** Of those: with an Adamlink street and a number. */
  withStreetAndNumber: number;
  /** Of those: left out because the source is from before 1875 and its numbers are district numbers. */
  districtNumbers: number;
  /** With a street and a house number, and tied to at least one point. */
  onAPoint: number;
  /** Distinct street + number that can be looked up for this year. */
  entries: number;
  /** Distinct street + number left out because its points lie more than 100 m apart. */
  refusedForSpread: number;
}

export interface HistStats {
  addressRows: number;
  withStreetAndNumber: number;
  /** Rows of the point file. */
  points: number;
  pointsWithoutPosition: number;
  streets: number;
  /** Distinct street + number over all years. */
  streetNumbers: number;
  perYear: Record<string, HistYearStats>;
}

/**
 * Joins the point file (grid coordinates, seven columns of address ids) to the address file of
 * the 2023 edition. Quirks handled: data rows have one field more than the header; the point is
 * spelled `Point (x y)` or `POINT (x y)`; the year comes from the address row, not from the column
 * name (`loman-1976` is 1876); rows without a street (1832, 1853) or without a usable number
 * (`#VERW!`, a bare letter) are left out, and so are the district numbers of a source from before
 * 1875 (`STREET_NUMBERS_SINCE`).
 */
export function historicalAddresses(lpsCsv: string, adressenCsv: string): { table: HistTable; stats: HistStats } {
  const stats: HistStats = { addressRows: 0, withStreetAndNumber: 0, points: 0, pointsWithoutPosition: 0, streets: 0, streetNumbers: 0, perYear: {} };
  const yearStats = (year: number | undefined): HistYearStats =>
    (stats.perYear[String(year ?? 'unknown')] ??= { rows: 0, withStreetAndNumber: 0, districtNumbers: 0, onAPoint: 0, entries: 0, refusedForSpread: 0 });

  const addresses = new Map<string, { year: number; streetUri: string; digits: string; letter?: string; placed: boolean }>();
  for (const row of csvRows(adressenCsv, ',')) {
    stats.addressRows++;
    const y = /^(\d{4})-/.exec(row.date ?? '');
    const year = y ? Number(y[1]) : undefined;
    yearStats(year).rows++;
    const streetUri = (row.adamlink ?? '').trim();
    const nr = (row.nr ?? '').trim();
    if (year === undefined || streetUri === '' || !/^\d{1,5}$/.test(nr) || Number(nr) === 0) continue;
    stats.withStreetAndNumber++;
    yearStats(year).withStreetAndNumber++;
    if (year < STREET_NUMBERS_SINCE) {
      yearStats(year).districtNumbers++;
      continue;
    }
    const addition = (row.addition ?? '').trim().toLowerCase();
    addresses.set(row.adresid, { year, streetUri, digits: String(Number(nr)), letter: /^[a-z]$/.test(addition) ? addition : undefined, placed: false });
  }

  const notAddressColumns = new Set(['lp', 'wkt', 'in_bagpand', 'bag_bouwjaar']);
  const groups = new Map<string, number[]>();
  for (const row of csvRows(lpsCsv, ',')) {
    stats.points++;
    const m = /^point\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)$/i.exec((row.wkt ?? '').trim());
    const x = m ? Number(m[1]) : NaN;
    const y = m ? Number(m[2]) : NaN;
    // the national grid covers x 0 to 300 km, y 300 to 620 km
    if (!(x > 0 && x < 300_000 && y > 300_000 && y < 620_000)) {
      stats.pointsWithoutPosition++;
      continue;
    }
    const [lon, lat] = rdToWgs84(x, y);
    for (const [column, cell] of Object.entries(row)) {
      if (cell === '' || notAddressColumns.has(column)) continue;
      for (const id of cell.split(/[\s,;]+/)) {
        const a = addresses.get(id);
        if (!a) continue;
        a.placed = true;
        pushPoint(groups, `${a.streetUri}\t${a.digits}\t${a.year}`, lon, lat);
        if (a.letter) pushPoint(groups, `${a.streetUri}\t${a.digits}${a.letter}\t${a.year}`, lon, lat);
      }
    }
  }
  for (const a of addresses.values()) if (a.placed) yearStats(a.year).onAPoint++;

  const table: HistTable = new Map();
  for (const [key, flat] of groups) {
    const [streetUri, number, yearText] = key.split('\t');
    const plain = /^\d+$/.test(number);
    const perYear = yearStats(Number(yearText));
    if (extentM(flat) > MAX_SPREAD_M) {
      if (plain) perYear.refusedForSpread++;
      continue;
    }
    if (plain) perYear.entries++;
    let numbers = table.get(streetUri);
    if (!numbers) {
      numbers = new Map();
      table.set(streetUri, numbers);
    }
    let entries = numbers.get(number);
    if (!entries) {
      entries = [];
      numbers.set(number, entries);
    }
    const [lon, lat] = roundedMedian(flat);
    entries.push([Number(yearText), lon, lat]);
  }
  for (const numbers of table.values()) {
    for (const [number, entries] of numbers) {
      entries.sort((a, b) => a[0] - b[0]);
      if (/^\d+$/.test(number)) stats.streetNumbers++;
    }
  }
  stats.streets = table.size;
  return { table, stats };
}

// ---------------------------------------------------------------------------------------------
// Today's addresses

function displayNumber(huisnummer: unknown, huisletter: unknown, toevoeging: unknown): string {
  const letter = typeof huisletter === 'string' ? huisletter.trim() : '';
  const suffix = typeof toevoeging === 'string' ? toevoeging.trim() : '';
  return `${String(huisnummer ?? '').trim()}${letter}${suffix === '' ? '' : '-' + suffix}`;
}

function bagAddress(id: unknown, streetBagId: unknown, street: unknown, number: string, lon: unknown, lat: unknown, status: unknown): BagAddress | null {
  if (typeof id !== 'string' || id === '' || typeof streetBagId !== 'string' || streetBagId === '') return null;
  if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  return {
    id,
    streetBagId,
    street: typeof street === 'string' ? street : '',
    number,
    lon: round7(lon),
    lat: round7(lat),
    status: typeof status === 'string' ? status : '',
  };
}

/**
 * A row of the scout's summary file: `[identificatie, openbare_ruimte_identificatie, openbare_ruimte_naam,
 * huisnummer, huisletter, toevoeging, postcode, status, woonplaats, object type, object id, lon, lat, …]`.
 */
export function bagAddressFromSummaryRow(row: unknown): BagAddress | null {
  if (!Array.isArray(row) || row.length < 13) return null;
  return bagAddress(row[0], row[1], row[2], displayNumber(row[3], row[4], row[5]), row[11], row[12], row[7]);
}

/** A feature of the register's `adres` collection. */
export function bagAddressFromFeature(feature: unknown): BagAddress | null {
  const f = feature as { properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } | null } | null;
  const p = f?.properties;
  const c = f?.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : undefined;
  if (!p || !c) return null;
  return bagAddress(
    p.identificatie,
    p.openbare_ruimte_identificatie,
    p.openbare_ruimte_naam,
    displayNumber(p.huisnummer, p.huisletter, p.toevoeging),
    c[0],
    c[1],
    p.status,
  );
}

/** Register number of the street → number ("56", and "56a" for a house letter) → position. */
export type NumberTable = Map<string, Map<string, [number, number]>>;

export interface NumberTableStats {
  streets: number;
  /** Distinct street + house number. */
  pairs: number;
  pairsWithSeveralPositions: number;
  /** Of those: left out because the positions lie more than 100 m apart. */
  pairsRefusedForSpread: number;
}

function numberCollector(): { add(a: BagAddress): void; finish(): { table: NumberTable; stats: NumberTableStats } } {
  const groups = new Map<string, number[]>();
  return {
    add(a) {
      const n = parseHouseNumber(a.number);
      if (!n) return;
      pushPoint(groups, `${a.streetBagId}\t${n.digits}`, a.lon, a.lat);
      if (n.letter) pushPoint(groups, `${a.streetBagId}\t${n.digits}${n.letter}`, a.lon, a.lat);
    },
    finish() {
      const table: NumberTable = new Map();
      const stats: NumberTableStats = { streets: 0, pairs: 0, pairsWithSeveralPositions: 0, pairsRefusedForSpread: 0 };
      for (const [key, flat] of groups) {
        const [streetBagId, number] = key.split('\t');
        const plain = /^\d+$/.test(number);
        const extent = extentM(flat);
        if (plain) {
          stats.pairs++;
          if (extent > 0) stats.pairsWithSeveralPositions++;
        }
        if (extent > MAX_SPREAD_M) {
          if (plain) stats.pairsRefusedForSpread++;
          continue;
        }
        let numbers = table.get(streetBagId);
        if (!numbers) {
          numbers = new Map();
          table.set(streetBagId, numbers);
        }
        numbers.set(number, roundedMedian(flat));
      }
      stats.streets = table.size;
      return { table, stats };
    },
  };
}

/**
 * Street + house number → the middle point of every address with that number, whatever its
 * letter or suffix (a plain number often exists only as "56-1", "56-H"). Withdrawn addresses
 * count too. A number whose addresses spread over more than 100 m is left out.
 */
export function bagNumberTable(addresses: Iterable<BagAddress>): { table: NumberTable; stats: NumberTableStats } {
  const collector = numberCollector();
  for (const a of addresses) collector.add(a);
  return collector.finish();
}

// ---------------------------------------------------------------------------------------------
// Geocoder

export interface GeocoderData {
  /** Point number → corrected position. */
  hisgis: Map<string, [number, number]>;
  hist: HistTable;
  bag: NumberTable;
}

export function makeGeocoder(data: GeocoderData, streets: StreetIndex): Geocoder {
  return {
    hisgisPoint(uri) {
      const m = /^https?:\/\/hisgis\.nl\/resource\/atm\/lp-(\d+)$/.exec(uri.trim());
      const p = m ? data.hisgis.get(m[1]) : undefined;
      return p ? [p[0], p[1]] : undefined;
    },
    byStreetNumber(streetUri, number, year) {
      const n = parseHouseNumber(number);
      if (!n) return undefined;
      const keys = n.letter ? [n.digits + n.letter, n.digits] : [n.digits];

      const histStreet = data.hist.get(streetUri);
      if (histStreet) {
        for (const key of keys) {
          const entries = histStreet.get(key);
          if (!entries || entries.length === 0) continue;
          let best = entries[entries.length - 1]; // oldest first: the last is the latest
          if (year !== undefined && Number.isFinite(year)) {
            best = entries[0];
            for (const e of entries) if (Math.abs(e[0] - year) < Math.abs(best[0] - year)) best = e; // on a tie the earlier stays
          }
          return { lon: best[1], lat: best[2], method: 'housenumber-hist' };
        }
      }

      const bagId = streets.byUri.get(streetUri)?.bagId;
      const bagStreet = bagId === undefined ? undefined : data.bag.get(bagId);
      if (bagStreet) {
        for (const key of keys) {
          const p = bagStreet.get(key);
          if (p) return { lon: p[0], lat: p[1], method: 'housenumber-bag' };
        }
      }
      return undefined;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Paging through a collection of the register (OGC API Features)

export interface HarvestState {
  /** The first request: a folder belongs to one request. */
  start: string;
  /** The address to ask next; null when the last page had no "next" link. */
  next: string | null;
  pages: number;
  features: number;
  done: boolean;
}

export function pageFileName(page: number): string {
  return `p${String(page).padStart(5, '0')}.json.gz`;
}

export function readHarvestState(dir: string): HarvestState | undefined {
  try {
    const s = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as HarvestState;
    return typeof s.start === 'string' && typeof s.pages === 'number' ? s : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pages through `startUrl` by following the "next" link of each answer (the cursor is never built
 * here, and there is no total to count towards). Every page is saved as `pNNNNN.json.gz`, then
 * `state.json` is replaced: a run that stops anywhere resumes at the saved address, with no page
 * missing and none twice. One request at a time, through politeFetch, which keeps the pause.
 */
export async function harvestOgcItems(startUrl: string, dir: string, opts: NetOpts & { maxPages?: number } = {}): Promise<HarvestState> {
  const log = opts.log ?? stageLog;
  const saved = readHarvestState(dir);
  if (saved && saved.start !== startUrl) {
    throw new Error(`${dir} was started with another request (${saved.start}): move that folder away to start again`);
  }
  let state: HarvestState = saved ?? { start: startUrl, next: startUrl, pages: 0, features: 0, done: false };
  const host = new URL(startUrl).host;
  let requests = 0;

  while (!state.done && state.next !== null && (opts.maxPages === undefined || requests < opts.maxPages)) {
    const url: string = state.next;
    if (new URL(url).host !== host) throw new Error(`${dir}: the next link leaves ${host}: ${url}`);
    const answer = await politeFetch(url, { fetchImpl: opts.fetchImpl, sleepImpl: opts.sleepImpl });
    requests++;
    let page: { features?: unknown; links?: { rel?: string; href?: string }[] };
    try {
      page = JSON.parse(answer.body.toString('utf8'));
    } catch {
      throw new Error(`${url}: the answer is not JSON`);
    }
    if (!Array.isArray(page?.features)) {
      throw new Error(`${url}: the answer has no features: ${answer.body.subarray(0, 200).toString('utf8')}`);
    }
    const link = Array.isArray(page.links) ? page.links.find((l) => l?.rel === 'next')?.href : undefined;
    const next = typeof link === 'string' && link !== '' ? link : null;
    if (next === url) throw new Error(`${url}: the next link points at the same page`);

    await writeFileAtomic(join(dir, pageFileName(state.pages)), gzipSync(answer.body));
    state = { start: startUrl, next, pages: state.pages + 1, features: state.features + page.features.length, done: next === null };
    await writeFileAtomic(join(dir, 'state.json'), JSON.stringify(state));
    if (state.pages % 20 === 0 || state.done) log(`${dir}: ${state.pages} pages, ${state.features} features${state.done ? ', complete' : ''}`);
  }
  return state;
}

/** The features of every saved page of a finished harvest, in page order. */
export async function* readHarvestedFeatures(dir: string): AsyncGenerator<unknown> {
  const state = readHarvestState(dir);
  if (!state?.done) throw new Error(`${dir}: the harvest is not complete: run "npm run pipeline -- fetch:geo"`);
  for (let page = 0; page < state.pages; page++) {
    const body = gunzipSync(await fsp.readFile(join(dir, pageFileName(page))));
    const features = (JSON.parse(body.toString('utf8')) as { features?: unknown[] }).features ?? [];
    for (const feature of features) yield feature;
  }
}

/** The scout's pagers end their log with a line `DONE … more=False` when they reached the last page. */
export function scoutLogSaysComplete(logPath: string): boolean {
  try {
    return /^DONE\b.*\bmore=False\s*$/m.test(readFileSync(logPath, 'utf8'));
  } catch {
    return false;
  }
}

type BagSource = { from: 'download'; dir: string } | { from: 'scout'; path: string };

/** An own, finished harvest first; else the scout's summary when its log says it is complete. */
function findBagAddressSource(dirs: GeoDirs): BagSource | undefined {
  const own = join(dirs.raw, BAG_ADDRESS_FOLDER);
  if (readHarvestState(own)?.done) return { from: 'download', dir: own };
  const summary = join(dirs.scout, SCOUT_ADDRESS_SUMMARY);
  if (isFilledFile(summary) && scoutLogSaysComplete(join(dirs.scout, SCOUT_ADDRESS_LOG))) return { from: 'scout', path: summary };
  return undefined;
}

async function* bagAddressRows(source: BagSource): AsyncGenerator<BagAddress | null> {
  if (source.from === 'download') {
    for await (const feature of readHarvestedFeatures(source.dir)) yield bagAddressFromFeature(feature);
    return;
  }
  for await (const line of readLines(source.path)) {
    if (line.trim() === '') continue;
    yield bagAddressFromSummaryRow(JSON.parse(line));
  }
}

// ---------------------------------------------------------------------------------------------
// Fetch, build, load

/** Makes sure every input of the address build is on disk. Asks a host only for what is nowhere. */
export async function fetchAddressFiles(dirs: GeoDirs = GEO_DIRS, net: NetOpts = {}): Promise<{ name: string; from: string }[]> {
  const got: { name: string; from: string }[] = [];
  for (const file of Object.values(ADDRESS_FILES)) {
    got.push({ name: file.name, from: await ensureRawFile(file, dirs, net) });
  }
  const source = findBagAddressSource(dirs);
  if (source) {
    got.push({ name: BAG_ADDRESS_FOLDER, from: source.from });
  } else {
    (net.log ?? stageLog)(`${BAG_ADDRESS_FOLDER}: paging through today's addresses (about 640 requests)`);
    const state = await harvestOgcItems(BAG_ADDRESS_URL, join(dirs.raw, BAG_ADDRESS_FOLDER), net);
    got.push({ name: BAG_ADDRESS_FOLDER, from: state.done ? 'fetched' : 'incomplete' });
  }
  return got;
}

export interface AddressStats {
  hisgisPoints: number;
  historical: HistStats;
  bag: NumberTableStats & {
    source: 'download' | 'scout';
    /** Distinct addresses written. */
    addresses: number;
    duplicates: number;
    withoutPosition: number;
    perStatus: Record<string, number>;
    /** Distinct register numbers of streets with at least one address. */
    streetsWithAddresses: number;
  };
}

async function csvFromZip(path: string): Promise<string> {
  const entries = await readZipEntries(path);
  for (const [name, bytes] of entries) if (name.toLowerCase().endsWith('.csv')) return bytes.toString('utf8');
  throw new Error(`${path}: no CSV file inside`);
}

/** Writes the four address files under `<work>`: point list, historical table, today's addresses, today's number table. */
export async function buildAddresses(dirs: GeoDirs = GEO_DIRS): Promise<AddressStats> {
  const hisgis = hisgisPointsFromCsv(await fsp.readFile(requireRawFile(ADDRESS_FILES.hisgis, dirs), 'utf8'));
  if (hisgis.size === 0) throw new Error(`${ADDRESS_FILES.hisgis.name}: no points found`);
  await writeFileAtomic(join(dirs.work, WORK_FILES.hisgis), JSON.stringify(Object.fromEntries(hisgis)));

  const { table: hist, stats: historical } = historicalAddresses(
    await csvFromZip(requireRawFile(ADDRESS_FILES.points, dirs)),
    await csvFromZip(requireRawFile(ADDRESS_FILES.addresses, dirs)),
  );
  const histJson: Record<string, Record<string, [number, number, number][]>> = {};
  for (const [streetUri, numbers] of hist) histJson[streetUri] = Object.fromEntries(numbers);
  await writeFileAtomic(join(dirs.work, WORK_FILES.historical), JSON.stringify(histJson));

  const source = findBagAddressSource(dirs);
  if (!source) {
    throw new Error(`today's addresses are not in ${join(dirs.raw, BAG_ADDRESS_FOLDER)} and not (complete) in ${dirs.scout}: run "npm run pipeline -- fetch:geo" first`);
  }
  const writer = openJsonlWriter(join(dirs.work, WORK_FILES.bagAddresses));
  const collector = numberCollector();
  const seen = new Set<string>();
  const streetIds = new Set<string>();
  const perStatus: Record<string, number> = {};
  let duplicates = 0;
  let withoutPosition = 0;
  for await (const a of bagAddressRows(source)) {
    if (a === null) {
      withoutPosition++;
      continue;
    }
    if (seen.has(a.id)) {
      duplicates++;
      continue;
    }
    seen.add(a.id);
    streetIds.add(a.streetBagId);
    perStatus[a.status] = (perStatus[a.status] ?? 0) + 1;
    collector.add(a);
    await writer.write(a);
  }
  await writer.close();
  const { table: bag, stats: bagStats } = collector.finish();
  const bagJson: Record<string, Record<string, [number, number]>> = {};
  for (const [streetBagId, numbers] of bag) bagJson[streetBagId] = Object.fromEntries(numbers);
  await writeFileAtomic(join(dirs.work, WORK_FILES.bagNumbers), JSON.stringify(bagJson));

  return {
    hisgisPoints: hisgis.size,
    historical,
    bag: { ...bagStats, source: source.from, addresses: seen.size, duplicates, withoutPosition, perStatus, streetsWithAddresses: streetIds.size },
  };
}

async function readWorkJson<T>(dirs: GeoDirs, name: string): Promise<T> {
  const path = join(dirs.work, name);
  try {
    return JSON.parse(await fsp.readFile(path, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    throw new Error(`${path} is missing: run "npm run pipeline -- build:geo" first`);
  }
}

function nestedMap<V>(o: Record<string, Record<string, V>>): Map<string, Map<string, V>> {
  const out = new Map<string, Map<string, V>>();
  for (const [key, inner] of Object.entries(o)) out.set(key, new Map(Object.entries(inner)));
  return out;
}

/** The geocoder, from the files of `build:geo`. `streets` gives the register number of each street. */
export async function loadGeocoder(streets: StreetIndex, dirs: GeoDirs = GEO_DIRS): Promise<Geocoder> {
  const hisgis = await readWorkJson<Record<string, [number, number]>>(dirs, WORK_FILES.hisgis);
  const hist = await readWorkJson<Record<string, Record<string, [number, number, number][]>>>(dirs, WORK_FILES.historical);
  const bag = await readWorkJson<Record<string, Record<string, [number, number]>>>(dirs, WORK_FILES.bagNumbers);
  return makeGeocoder({ hisgis: new Map(Object.entries(hisgis)), hist: nestedMap(hist), bag: nestedMap(bag) }, streets);
}

/** Every address of today's register in the municipality, in use and withdrawn, one at a time. */
export async function* loadBagAddresses(dirs: GeoDirs = GEO_DIRS): AsyncGenerator<BagAddress> {
  const path = join(dirs.work, WORK_FILES.bagAddresses);
  if (!isFilledFile(path)) throw new Error(`${path} is missing: run "npm run pipeline -- build:geo" first`);
  yield* readJsonl<BagAddress>(path);
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  'build:geo-addresses': async () => {
    const stats = await buildAddresses();
    stageLog(`addresses: ${JSON.stringify(stats)}`);
  },
};
