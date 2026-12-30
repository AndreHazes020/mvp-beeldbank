/**
 * Streets of the Adamlink street list: one `Street` per address (URI) of the list, with every
 * line it was ever drawn with, the years it existed, its other and former names, and the numbers
 * that tie it to the address register and to Wikidata.
 *
 * Sources (three files, see `STREET_FILES`): the GeoJSON with the shapes, the table (CSV) with
 * the register and Wikidata numbers, and the Turtle file, the only one with other names.
 *
 * This file also holds what the three geo modules share: the folders, the "own download, else
 * scout copy, else fetch" rule for raw files, and small readers for CSV lines and Turtle.
 *
 * Stage: `build:geo-streets` (part of `build:geo`, which geo/buildings.ts offers).
 */
import { statSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { RAW, WORK } from '../config.ts';
import { writeFileAtomic } from '../lib/files.ts';
import { politeFetch } from '../lib/http.ts';

export interface Street {
  uri: string;
  name: string;
  /** Every other name and spelling the source lists, former names included; never the name itself. */
  altNames: string[];
  /** First year the street existed (the earliest the source allows). Absent when unknown. */
  since?: number;
  /** Last year the street existed (the latest the source allows). Absent when it still exists or the year is unknown. */
  until?: number;
  /** 16-digit number of the street in the address register (BAG public space). */
  bagId?: string;
  /** `Q…` */
  wikidata?: string;
  /** Every line part of every shape of the street, today's shape first. `[lon, lat]`. Empty when the street has no line. */
  lines: [number, number][][];
  /** Set when the source draws the street as a point. */
  point?: [number, number];
}

export interface StreetIndex {
  byUri: Map<string, Street>;
  /** Every street that carries this name, as its name or as one of its other names. Compared on `normaliseName`. */
  byName(normalised: string): Street[];
  all: Street[];
}

// ---------------------------------------------------------------------------------------------
// Folders and raw files, shared by streets, addresses and buildings

export interface GeoDirs {
  /** Own downloads. */
  raw: string;
  /** Downloads of the data check, reused when they are there. */
  scout: string;
  /** Files written by `build:geo`. */
  work: string;
}

export const GEO_DIRS: GeoDirs = {
  raw: join(RAW, 'geo'),
  scout: join(RAW, 'scout', 'streets-addresses-buildings'),
  work: join(WORK, 'geo'),
};

/** For tests: stand-ins for the network, for waiting and for the progress lines. */
export interface NetOpts {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface RawFile {
  /** File name under the raw folder. */
  name: string;
  /** Path of the same file under the scout folder. */
  scout: string;
  url: string;
  /** Form body: the request is a POST. */
  post?: string;
  accept?: string;
}

export const STREET_FILES = {
  geojson: { name: 'streets.geojson', scout: 'streets.geojson', url: 'https://adamlink.nl/data/geojson/streets' },
  csv: { name: 'streets.csv', scout: 'streets.csv', url: 'https://adamlink.nl/data/csv/streets' },
  ttl: { name: 'streets.ttl', scout: 'streets.ttl', url: 'https://adamlink.nl/data/rdf/streets' },
} satisfies Record<string, RawFile>;

export function stageLog(line: string): void {
  process.stderr.write(`[geo] ${line}\n`);
}

/** True for a file with something in it. */
export function isFilledFile(path: string): boolean {
  try {
    const s = statSync(path);
    return s.isFile() && s.size > 0;
  } catch {
    return false;
  }
}

/** Where the file is: the own download when there is one, else the scout copy, else nothing. */
export function findRawFile(file: RawFile, dirs: GeoDirs = GEO_DIRS): string | undefined {
  const own = join(dirs.raw, file.name);
  if (isFilledFile(own)) return own;
  const scout = join(dirs.scout, file.scout);
  if (isFilledFile(scout)) return scout;
  return undefined;
}

/** Like `findRawFile`, but a missing file is an error that names the stage to run. */
export function requireRawFile(file: RawFile, dirs: GeoDirs = GEO_DIRS): string {
  const path = findRawFile(file, dirs);
  if (path === undefined) {
    throw new Error(`${file.name} is not in ${dirs.raw} and not in ${dirs.scout}: run "npm run pipeline -- fetch:geo" first`);
  }
  return path;
}

/** Makes sure the file is on disk. Only a file that is nowhere is requested, once, through politeFetch. */
export async function ensureRawFile(file: RawFile, dirs: GeoDirs = GEO_DIRS, net: NetOpts = {}): Promise<'download' | 'scout' | 'fetched'> {
  const own = join(dirs.raw, file.name);
  if (isFilledFile(own)) return 'download';
  if (isFilledFile(join(dirs.scout, file.scout))) return 'scout';
  (net.log ?? stageLog)(`${file.name}: not on disk, requesting ${file.url}`);
  const headers: Record<string, string> = {};
  if (file.accept) headers.Accept = file.accept;
  if (file.post !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  // `refresh`: an empty file left at this path is no download, so it must not count as a saved answer.
  const answer = await politeFetch(file.url, {
    cachePath: own,
    refresh: true,
    method: file.post !== undefined ? 'POST' : 'GET',
    body: file.post,
    headers,
    fetchImpl: net.fetchImpl,
    sleepImpl: net.sleepImpl,
  });
  if (answer.body.length === 0) {
    await fsp.rm(own, { force: true });
    throw new Error(`${file.name}: ${file.url} gave an empty answer; nothing was kept, run the stage again later`);
  }
  return 'fetched';
}

export async function fetchStreetFiles(dirs: GeoDirs = GEO_DIRS, net: NetOpts = {}): Promise<{ name: string; from: string }[]> {
  const got: { name: string; from: string }[] = [];
  for (const file of Object.values(STREET_FILES)) {
    got.push({ name: file.name, from: await ensureRawFile(file, dirs, net) });
  }
  return got;
}

// ---------------------------------------------------------------------------------------------
// Names, years, numbers

/**
 * The form names are compared in: lower case, diacritics stripped, "str." written out as
 * "straat", punctuation turned into single spaces. Old spellings are left alone on purpose
 * (Heerengracht stays different from Herengracht, Nyezel from Niezel): those are matched through
 * the list of other names, not by guessing.
 */
export function normaliseName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/(?<=[a-z])str\./g, 'straat ')
    .replace(/(?<=[a-z])str(?![a-z0-9])/g, 'straat')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const MIN_YEAR = 1000;
const MAX_YEAR = 2100;

/** A year of the street list: four digits between 1000 and 2100. "0" (unknown), "190" and other damage give nothing. */
export function parseStreetYear(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value).trim();
  if (!/^\d{4}$/.test(text)) return undefined;
  const year = Number(text);
  return year >= MIN_YEAR && year <= MAX_YEAR ? year : undefined;
}

/** `Q…` from the three spellings of the table: the entity address, the wiki page address, the bare number. */
export function wikidataId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const m = /^(?:https?:\/\/(?:www\.)?wikidata\.org\/(?:entity|wiki)\/)?(Q[1-9]\d*)$/.exec(value.trim());
  return m ? m[1] : undefined;
}

/** The 16-digit register number at the end of a BAG address of the given kind (`openbare-ruimte`, `pand`). */
export function bagIdFromUri(value: string | undefined, kind: string): string | undefined {
  if (value === undefined) return undefined;
  const m = new RegExp(`/bag/id/${kind}/(\\d{16})$`).exec(value.trim());
  return m ? m[1] : undefined;
}

/** Seven decimals of a degree: about a centimetre. */
export function round7(v: number): number {
  return Math.round(v * 1e7) / 1e7;
}

// ---------------------------------------------------------------------------------------------
// CSV

/** The fields of one CSV line. Quotes around a field are taken off; a doubled quote inside quotes is one quote. */
export function parseCsvLine(line: string, sep: string): string[] {
  const fields: string[] = [];
  let i = 0;
  const n = line.length;
  for (;;) {
    let field = '';
    if (line[i] === '"') {
      i++;
      for (;;) {
        const close = line.indexOf('"', i);
        if (close < 0) {
          field += line.slice(i);
          i = n;
          break;
        }
        field += line.slice(i, close);
        if (line[close + 1] === '"') {
          field += '"';
          i = close + 2;
          continue;
        }
        i = close + 1;
        break;
      }
      const next = line.indexOf(sep, i);
      if (next < 0) {
        field += line.slice(i);
        i = n;
      } else {
        field += line.slice(i, next);
        i = next;
      }
    } else {
      const next = line.indexOf(sep, i);
      if (next < 0) {
        field = line.slice(i);
        i = n;
      } else {
        field = line.slice(i, next);
        i = next;
      }
    }
    fields.push(field);
    if (i >= n) break;
    i += sep.length;
    if (i >= n) {
      fields.push('');
      break;
    }
  }
  return fields;
}

/** The rows of a CSV text as objects keyed by the header. Rows may have more fields than the header; those are dropped. */
export function* csvRows(text: string, sep: string): Generator<Record<string, string>> {
  let header: string[] | undefined;
  let start = 0;
  const n = text.length;
  while (start < n) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = n;
    let line = text.slice(start, end);
    start = end + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line === '') continue;
    if (header === undefined) {
      header = parseCsvLine(line.replace(/^\uFEFF/, ''), sep);
      continue;
    }
    const fields = parseCsvLine(line, sep);
    const row: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = fields[i] ?? '';
    yield row;
  }
}

// ---------------------------------------------------------------------------------------------
// Turtle, as far as the Adamlink files use it: prefixes, `a`, `;` and `,` lists, blank nodes in
// square brackets, literals in one or three double quotes with a datatype or a language.

export type TurtleValue = { iri: string } | { literal: string; datatype?: string; lang?: string } | { node: TurtleProps };
/** Predicate (full address) to its objects, in file order. */
export type TurtleProps = Map<string, TurtleValue[]>;
export interface TurtleSubject { iri: string; props: TurtleProps }

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const ESCAPES: Record<string, string> = { t: '\t', n: '\n', r: '\r', b: '\b', f: '\f', '"': '"', "'": "'", '\\': '\\' };

function unescapeTurtle(s: string): string {
  if (!s.includes('\\')) return s;
  return s.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/gs, (_, e: string) => {
    if (e.length > 1) return String.fromCodePoint(parseInt(e.slice(1), 16));
    return ESCAPES[e] ?? e;
  });
}

/** The subjects of a Turtle text, one at a time. Throws on syntax outside the subset named above. */
export function* parseTurtle(text: string): Generator<TurtleSubject> {
  const prefixes = new Map<string, string>();
  const n = text.length;
  let i = 0;

  const fail = (why: string): Error => {
    const line = text.slice(0, i).split('\n').length;
    return new Error(`parseTurtle: ${why} at line ${line}: ${text.slice(i, i + 60).replace(/\s+/g, ' ')}`);
  };
  const skip = (): void => {
    for (;;) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) i++;
      else if (c === 35) {
        const end = text.indexOf('\n', i);
        i = end < 0 ? n : end + 1;
      } else return;
    }
  };
  const expand = (name: string): string => {
    const colon = name.indexOf(':');
    if (colon < 0) return name;
    const base = prefixes.get(name.slice(0, colon));
    return base === undefined ? name : base + name.slice(colon + 1);
  };
  const readIri = (): string => {
    const end = text.indexOf('>', i);
    if (end < 0) throw fail('unclosed <');
    const iri = text.slice(i + 1, end);
    i = end + 1;
    return iri;
  };
  const readName = (): string => {
    const start = i;
    while (i < n && !/[\s;,\[\]()"<]/.test(text[i])) i++;
    if (i > start + 1 && text[i - 1] === '.') i--; // the dot that ends the statement
    if (i === start) throw fail('expected a name');
    return text.slice(start, i);
  };
  const readTerm = (): string => (text[i] === '<' ? readIri() : expand(readName()));
  const readLiteral = (): TurtleValue => {
    const quote = text.startsWith('"""', i) ? '"""' : '"';
    let j = i + quote.length;
    for (;;) {
      const close = text.indexOf(quote, j);
      if (close < 0) throw fail('unclosed literal');
      let slashes = 0;
      while (text[close - 1 - slashes] === '\\') slashes++;
      if (slashes % 2 === 1) {
        j = close + 1;
        continue;
      }
      j = close;
      break;
    }
    const value: { literal: string; datatype?: string; lang?: string } = { literal: unescapeTurtle(text.slice(i + quote.length, j)) };
    i = j + quote.length;
    if (text.startsWith('^^', i)) {
      i += 2;
      value.datatype = readTerm();
    } else if (text[i] === '@') {
      const m = /^@([a-zA-Z]+(?:-[a-zA-Z0-9]+)*)/.exec(text.slice(i, i + 40));
      if (!m) throw fail('bad language tag');
      value.lang = m[1];
      i += m[0].length;
    }
    return value;
  };
  const readObject = (): TurtleValue => {
    const c = text[i];
    if (c === '<') return { iri: readIri() };
    if (c === '"') return readLiteral();
    if (c === '[') {
      i++;
      const node = readProps();
      skip();
      if (text[i] !== ']') throw fail('expected ]');
      i++;
      return { node };
    }
    if (c === '(' || c === "'") throw fail('unsupported syntax');
    const name = readName();
    if (/^[-+]?[\d.]+(?:[eE][-+]?\d+)?$|^(?:true|false)$/.test(name)) return { literal: name };
    return { iri: expand(name) };
  };
  function readProps(): TurtleProps {
    const props: TurtleProps = new Map();
    for (;;) {
      skip();
      if (i >= n || text[i] === '.' || text[i] === ']') return props;
      if (text[i] === ';') {
        i++;
        continue;
      }
      let predicate: string;
      if (text[i] === 'a' && /\s/.test(text[i + 1] ?? '')) {
        i++;
        predicate = RDF_TYPE;
      } else {
        predicate = readTerm();
      }
      let objects = props.get(predicate);
      if (!objects) {
        objects = [];
        props.set(predicate, objects);
      }
      for (;;) {
        skip();
        if (i >= n) throw fail('statement cut off');
        objects.push(readObject());
        skip();
        if (text[i] !== ',') break;
        i++;
      }
    }
  }

  for (;;) {
    skip();
    if (i >= n) return;
    const directive = /^(@prefix|PREFIX|@base|BASE)\s/i.exec(text.slice(i, i + 8));
    if (directive) {
      i += directive[1].length;
      skip();
      if (directive[1].toLowerCase().endsWith('prefix')) {
        const name = readName();
        skip();
        prefixes.set(name.replace(/:$/, ''), readIri());
      } else {
        readIri();
      }
      skip();
      if (text[i] === '.') i++;
      continue;
    }
    const iri = readTerm();
    const props = readProps();
    if (text[i] !== '.') throw fail('expected "." at the end of a statement');
    i++;
    yield { iri, props };
  }
}

export function literalsOf(values: TurtleValue[] | undefined): string[] {
  const out: string[] = [];
  for (const v of values ?? []) if ('literal' in v) out.push(v.literal);
  return out;
}

export function irisOf(values: TurtleValue[] | undefined): string[] {
  const out: string[] = [];
  for (const v of values ?? []) if ('iri' in v) out.push(v.iri);
  return out;
}

export const TURTLE = {
  type: RDF_TYPE,
  label: 'http://www.w3.org/2000/01/rdf-schema#label',
  prefLabel: 'http://www.w3.org/2004/02/skos/core#prefLabel',
  altLabel: 'http://www.w3.org/2004/02/skos/core#altLabel',
  schemaName: 'https://schema.org/name',
  sameAs: 'http://www.w3.org/2002/07/owl#sameAs',
  hasGeometry: 'http://www.opengis.net/ont/geosparql#hasGeometry',
  asWkt: 'http://www.opengis.net/ont/geosparql#asWKT',
  earliestBegin: 'http://semanticweb.cs.vu.nl/2009/11/sem/hasEarliestBeginTimeStamp',
  latestBegin: 'http://semanticweb.cs.vu.nl/2009/11/sem/hasLatestBeginTimeStamp',
  earliestEnd: 'http://semanticweb.cs.vu.nl/2009/11/sem/hasEarliestEndTimeStamp',
  latestEnd: 'http://semanticweb.cs.vu.nl/2009/11/sem/hasLatestEndTimeStamp',
} as const;

/**
 * The name of a subject and its other names: `skos:altLabel` plus the labels of the `schema:name`
 * nodes (the dated, former names are only there), trimmed, without repeats and without the name itself.
 */
export function namesOfSubject(props: TurtleProps): { name: string | undefined; altNames: string[] } {
  const name = (literalsOf(props.get(TURTLE.prefLabel))[0] ?? literalsOf(props.get(TURTLE.label))[0])?.trim() || undefined;
  const seen = new Set<string>();
  const altNames: string[] = [];
  const add = (label: string): void => {
    const text = label.trim();
    if (text === '' || text === name || seen.has(text)) return;
    seen.add(text);
    altNames.push(text);
  };
  for (const label of literalsOf(props.get(TURTLE.altLabel))) add(label);
  for (const v of props.get(TURTLE.schemaName) ?? []) {
    if ('node' in v) for (const label of literalsOf(v.node.get(TURTLE.label))) add(label);
  }
  return { name, altNames };
}

// ---------------------------------------------------------------------------------------------
// From the three files to streets

export interface StreetStats {
  /** Features in the GeoJSON. */
  features: number;
  streets: number;
  withLine: number;
  /** A point and no line. */
  pointOnly: number;
  withoutGeometry: number;
  lineParts: number;
  withSince: number;
  withUntil: number;
  /** `since` later than `until`: left as the source has it. */
  sinceAfterUntil: number;
  withAltNames: number;
  altNames: number;
  withBagId: number;
  withWikidata: number;
  /** Names (compared on `normaliseName`, other names included) carried by more than one street. */
  namesOnSeveralStreets: number;
}

interface Draft {
  uri: string;
  name?: string;
  altNames: string[];
  sinceYears: number[];
  untilYears: number[];
  bagId?: string;
  wikidata?: string;
  shapes: { lines: [number, number][][]; validUntil: number }[];
  point?: [number, number];
}

function isPosition(v: unknown): v is [number, number] {
  return Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number' && Number.isFinite(v[0]) && Number.isFinite(v[1]);
}

function roundedLine(coords: unknown): [number, number][] {
  if (!Array.isArray(coords)) return [];
  const line: [number, number][] = [];
  for (const p of coords) if (isPosition(p)) line.push([round7(p[0]), round7(p[1])]);
  return line;
}

/**
 * One `Street` per address of the street list, from the texts of the three files.
 * The table and the Turtle file may be left out (the streets then lack numbers and other names).
 *
 * Years are the street's own years, never those of one shape: an older shape of a street that
 * still exists has an end year, the street has not. `since` is the smallest and `until` the
 * largest valid year found over all features and files.
 */
export function streetsFromSources(src: { geojson: string; csv?: string; ttl?: string }): { streets: Street[]; stats: StreetStats } {
  const drafts = new Map<string, Draft>();
  const draftOf = (uri: string): Draft => {
    let d = drafts.get(uri);
    if (!d) {
      d = { uri, altNames: [], sinceYears: [], untilYears: [], shapes: [] };
      drafts.set(uri, d);
    }
    return d;
  };
  const addYears = (d: Draft, since: (string | undefined)[], until: (string | undefined)[]): void => {
    for (const v of since) {
      const y = parseStreetYear(v);
      if (y !== undefined) d.sinceYears.push(y);
    }
    for (const v of until) {
      const y = parseStreetYear(v);
      if (y !== undefined) d.untilYears.push(y);
    }
  };

  const collection = JSON.parse(src.geojson) as { type?: string; features?: unknown };
  if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    throw new Error('streets GeoJSON: expected a FeatureCollection');
  }
  let features = 0;
  for (const feature of collection.features as { properties?: Record<string, string>; geometry?: { type?: string; coordinates?: unknown } }[]) {
    features++;
    const p = feature.properties ?? {};
    const uri = typeof p.adamlink_uri === 'string' ? p.adamlink_uri.trim() : '';
    if (uri === '') continue;
    const d = draftOf(uri);
    if (d.name === undefined && typeof p.preflabel === 'string' && p.preflabel.trim() !== '') d.name = p.preflabel.trim();
    addYears(d, [p.street_since_min, p.street_since_max], [p.street_until_min, p.street_until_max]);

    const g = feature.geometry;
    if (!g) continue;
    if (g.type === 'Point') {
      if (d.point === undefined && isPosition(g.coordinates)) d.point = [round7(g.coordinates[0]), round7(g.coordinates[1])];
      continue;
    }
    const parts: unknown[] = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' && Array.isArray(g.coordinates) ? g.coordinates : [];
    const lines = parts.map(roundedLine).filter((line) => line.length > 0);
    if (lines.length === 0) continue;
    // A shape without an end year is the one of today (or the only one): it goes first.
    const end = Math.max(parseStreetYear(p.geom_until_min) ?? 0, parseStreetYear(p.geom_until_max) ?? 0);
    d.shapes.push({ lines, validUntil: end === 0 ? Infinity : end });
  }

  if (src.csv !== undefined) {
    for (const row of csvRows(src.csv, ';')) {
      const uri = (row.adamlink_uri ?? '').trim();
      if (uri === '') continue;
      const d = draftOf(uri);
      if (d.name === undefined && row.preflabel?.trim()) d.name = row.preflabel.trim();
      addYears(d, [row.since_min, row.since_max], [row.until_min, row.until_max]);
      d.bagId ??= bagIdFromUri(row.bag_uri, 'openbare-ruimte');
      d.wikidata ??= wikidataId(row.wikidata);
    }
  }

  if (src.ttl !== undefined) {
    for (const subject of parseTurtle(src.ttl)) {
      if (!subject.iri.includes('/geo/street/')) continue;
      const d = draftOf(subject.iri);
      const { name, altNames } = namesOfSubject(subject.props);
      if (d.name === undefined && name !== undefined) d.name = name;
      for (const alt of altNames) if (alt !== d.name && !d.altNames.includes(alt)) d.altNames.push(alt);
      addYears(
        d,
        [...literalsOf(subject.props.get(TURTLE.earliestBegin)), ...literalsOf(subject.props.get(TURTLE.latestBegin))],
        [...literalsOf(subject.props.get(TURTLE.earliestEnd)), ...literalsOf(subject.props.get(TURTLE.latestEnd))],
      );
      for (const same of irisOf(subject.props.get(TURTLE.sameAs))) {
        d.bagId ??= bagIdFromUri(same, 'openbare-ruimte');
        d.wikidata ??= wikidataId(same);
      }
    }
  }

  const streets: Street[] = [];
  const stats: StreetStats = {
    features, streets: 0, withLine: 0, pointOnly: 0, withoutGeometry: 0, lineParts: 0, withSince: 0, withUntil: 0,
    sinceAfterUntil: 0, withAltNames: 0, altNames: 0, withBagId: 0, withWikidata: 0, namesOnSeveralStreets: 0,
  };
  const nameOwners = new Map<string, number>();
  for (const d of drafts.values()) {
    const name = d.name ?? decodeURIComponent(d.uri.split('/').at(-2) ?? d.uri);
    const street: Street = { uri: d.uri, name, altNames: d.altNames.filter((alt) => alt !== name), lines: [] };
    if (d.sinceYears.length > 0) street.since = Math.min(...d.sinceYears);
    if (d.untilYears.length > 0) street.until = Math.max(...d.untilYears);
    if (d.bagId !== undefined) street.bagId = d.bagId;
    if (d.wikidata !== undefined) street.wikidata = d.wikidata;
    const shapes = d.shapes.map((shape, order) => ({ ...shape, order })).sort((a, b) => b.validUntil - a.validUntil || a.order - b.order);
    for (const shape of shapes) street.lines.push(...shape.lines);
    if (d.point !== undefined) street.point = d.point;
    streets.push(street);

    stats.streets++;
    if (street.lines.length > 0) stats.withLine++;
    else if (street.point !== undefined) stats.pointOnly++;
    else stats.withoutGeometry++;
    stats.lineParts += street.lines.length;
    if (street.since !== undefined) stats.withSince++;
    if (street.until !== undefined) stats.withUntil++;
    if (street.since !== undefined && street.until !== undefined && street.since > street.until) stats.sinceAfterUntil++;
    if (street.altNames.length > 0) stats.withAltNames++;
    stats.altNames += street.altNames.length;
    if (street.bagId !== undefined) stats.withBagId++;
    if (street.wikidata !== undefined) stats.withWikidata++;
    for (const key of new Set([street.name, ...street.altNames].map(normaliseName))) {
      if (key !== '') nameOwners.set(key, (nameOwners.get(key) ?? 0) + 1);
    }
  }
  for (const owners of nameOwners.values()) if (owners > 1) stats.namesOnSeveralStreets++;
  return { streets, stats };
}

export function makeStreetIndex(streets: Street[]): StreetIndex {
  const byUri = new Map<string, Street>();
  const names = new Map<string, Street[]>();
  for (const street of streets) {
    byUri.set(street.uri, street);
    for (const key of new Set([street.name, ...street.altNames].map(normaliseName))) {
      if (key === '') continue;
      const list = names.get(key);
      if (list) list.push(street);
      else names.set(key, [street]);
    }
  }
  return {
    byUri,
    byName: (normalised: string): Street[] => (names.get(normalised) ?? names.get(normaliseName(normalised)) ?? []).slice(),
    all: streets,
  };
}

// ---------------------------------------------------------------------------------------------
// Build and load

const STREETS_JSON = 'streets.json';

/** Reads the three raw files and writes `<work>/streets.json`: an array of `Street`. */
export async function buildStreets(dirs: GeoDirs = GEO_DIRS): Promise<StreetStats> {
  const read = (file: RawFile): Promise<string> => fsp.readFile(requireRawFile(file, dirs), 'utf8');
  const { streets, stats } = streetsFromSources({
    geojson: await read(STREET_FILES.geojson),
    csv: await read(STREET_FILES.csv),
    ttl: await read(STREET_FILES.ttl),
  });
  await writeFileAtomic(join(dirs.work, STREETS_JSON), JSON.stringify(streets));
  return stats;
}

/** The street index, from `data/work/geo/streets.json`. */
export async function loadStreets(dirs: GeoDirs = GEO_DIRS): Promise<StreetIndex> {
  const path = join(dirs.work, STREETS_JSON);
  let text: string;
  try {
    text = await fsp.readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    throw new Error(`${path} is missing: run "npm run pipeline -- build:geo" first`);
  }
  return makeStreetIndex(JSON.parse(text) as Street[]);
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  'build:geo-streets': async () => {
    const stats = await buildStreets();
    stageLog(`streets: ${JSON.stringify(stats)}`);
  },
};
