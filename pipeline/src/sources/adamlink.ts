/**
 * Adamlink source: the public copy of the city archive's image records, and a few other
 * collections in the same dataset.
 *
 *   fetch:adamlink [name ...]         graph exports -> data/raw/adamlink/<name>.trig.gz
 *   normalize:adamlink [source ...]   -> data/work/records/<source>.jsonl.gz, and in data/work/adamlink/
 *                                        rma-links.json, rma-records.json and normalize-stats.json
 *
 * Addresses on the archive's own hosts (record page, picture) are kept as text and never requested.
 */
import { createReadStream, existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip, gzipSync } from 'node:zlib';
import { RAW, REFUSED_HOSTS, WORK, hostIsUnder } from '../config.ts';
import { openJsonlWriter, readLines, writeFileAtomic } from '../lib/files.ts';
import { politeFetch } from '../lib/http.ts';
import { type Term, type Triple, parseTripleLine } from '../lib/ntriples.ts';
import { FIRST_YEAR_ON_A_PHOTO, yearsFromFreeText, yearsFromIsoRange, yearsWithoutTypingError } from '../rules/dates.ts';
import { kindFromAat } from '../rules/kind.ts';
import type { ImageRecord, Kind, PlaceHint, SourceId, YearRange } from '../schema.ts';

// ---------------------------------------------------------------------------------------------
// Fetch: one file per named graph

export interface GraphExport {
  /** File name without `.trig.gz`. */
  name: string;
  /** Dataset on the host, `<owner>/<name>`. */
  dataset: string;
  /** IRI of the named graph. */
  graph: string;
}

const ADAMNET = 'AdamNet/all';

export const GRAPH_EXPORTS: GraphExport[] = [
  // the archive's records, spread over three graphs that share the subject
  { name: 'saa-beeldbank', dataset: ADAMNET, graph: 'https://data.adamlink.nl/saa/beeldbank/graphs/saa-beeldbank' },
  { name: 'saa-images', dataset: ADAMNET, graph: 'https://data.adamlink.nl/saa/images/graphs/default' },
  { name: 'saa-beeldbank-hisgis', dataset: ADAMNET, graph: 'https://druid.datalegend.net/saa/saa-beeldbank-hisgis/graphs/default' },
  // address points of 1860 to 1909 (a second dataset on the same host)
  { name: 'hisgis-adamLP84', dataset: 'nlgis/HISGIS-LocationPoints', graph: 'https://iisg.amsterdam/adamLP84/assertion/34b9e2ea/2020-04-08T06:29' },
  { name: 'geography', dataset: ADAMNET, graph: 'https://data.adamlink.nl/AdamNet/Geography/graphs/adamnetGeography' },
  { name: 'persons', dataset: ADAMNET, graph: 'https://data.adamlink.nl/AdamNet/persons/graphs/default' },
  { name: 'saa-vg', dataset: ADAMNET, graph: 'https://data.adamlink.nl/saa/saa-verdwenengebouwen/graphs/saa-vg' },
  // the archive's second set, and the other collections
  { name: 'saa-monuments', dataset: ADAMNET, graph: 'https://data.adamlink.nl/saa/monuments/graphs/default' },
  { name: 'rma-beeldbank', dataset: ADAMNET, graph: 'https://data.adamlink.nl/rma/beeldbank/graphs/default' },
  { name: 'am-collection', dataset: ADAMNET, graph: 'https://data.adamlink.nl/am/Collection/graphs/amcollection' },
  { name: 'nha-beeldbank', dataset: ADAMNET, graph: 'https://data.adamlink.nl/nharchief/beeldbank/graphs/nha-beeldbank' },
  { name: 'iisg-beeldbank', dataset: ADAMNET, graph: 'https://data.adamlink.nl/iisg/beeldbank/graphs/default' },
  { name: 'iisg-streets', dataset: ADAMNET, graph: 'https://data.adamlink.nl/iisg/streets/graphs/default' },
];

const EXPORT_HOST = 'https://api.druid.datalegend.net';

export const RAW_DIR: string = join(RAW, 'adamlink');
/** Files an earlier look at the host left behind; copied instead of downloaded again. */
export const SCOUT_DIR: string = join(RAW, 'scout', 'adamlink');

export function exportUrl(g: GraphExport): string {
  return `${EXPORT_HOST}/datasets/${g.dataset}/download.trig.gz?graph=${encodeURIComponent(g.graph)}`;
}

export function exportPath(name: string, rawDir: string = RAW_DIR): string {
  return join(rawDir, `${name}.trig.gz`);
}

function isGzip(bytes: Buffer): boolean {
  return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Unpacks an export without keeping it in memory and checks its frame: the first line opens a
 * graph (`<iri> {`), the last line closes it (`}`), and the gzip stream is whole. With `graph`
 * the opening line must name that graph, so a file never gets the name of another graph.
 * Returns the number of lines.
 */
export async function checkExport(source: Buffer | string, label: string, graph?: string): Promise<number> {
  const input: Readable = typeof source === 'string' ? createReadStream(source) : Readable.from([source]);
  const gunzip = createGunzip();
  input.on('error', (e) => gunzip.destroy(e));
  input.pipe(gunzip);

  let head = '';
  let tail = Buffer.alloc(0);
  let lines = 0;
  let lastByte = 10;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      if (chunk.length === 0) continue;
      if (head.length < 600) head += chunk.subarray(0, 600).toString('latin1');
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, at + 1)) lines++;
      lastByte = chunk[chunk.length - 1];
      tail = Buffer.concat([tail, chunk.subarray(Math.max(0, chunk.length - 16))]);
      if (tail.length > 16) tail = tail.subarray(tail.length - 16);
    }
  } catch (e) {
    throw new Error(`${label}: the file is damaged or cut off (${(e as Error).message})`);
  } finally {
    input.destroy();
  }
  if (lastByte !== 10) lines++; // a last line without a line break
  const firstLine = head.split('\n', 1)[0].trim();
  const opens = /^<([^<>\s]+)> \{$/.exec(firstLine);
  if (!opens) throw new Error(`${label}: not a graph export (it starts with ${JSON.stringify(firstLine.slice(0, 80))})`);
  if (tail.toString('latin1').trimEnd().split('\n').pop()?.trim() !== '}') throw new Error(`${label}: not a graph export, or cut off (the last line is not "}")`);
  if (graph !== undefined && opens[1] !== graph) throw new Error(`${label}: the file holds graph ${opens[1]}, not ${graph}`);
  return lines;
}

export interface FetchExportsOpts {
  /** Default: every export in GRAPH_EXPORTS. */
  graphs?: GraphExport[];
  rawDir?: string;
  scoutDir?: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface FetchedExport { name: string; how: 'present' | 'copied' | 'downloaded'; bytes: number; lines: number }

const toStderr = (line: string): void => {
  process.stderr.write(line + '\n');
};

/**
 * Makes sure every export is on disk, one after the other: already there, copied from the scout
 * folder, or downloaded. A file gets its final name only after it has been checked.
 */
export async function fetchGraphExports(opts: FetchExportsOpts = {}): Promise<FetchedExport[]> {
  const graphs = opts.graphs ?? GRAPH_EXPORTS;
  const rawDir = opts.rawDir ?? RAW_DIR;
  const scoutDir = opts.scoutDir ?? SCOUT_DIR;
  const log = opts.log ?? toStderr;
  const done: FetchedExport[] = [];

  for (const g of graphs) {
    const path = exportPath(g.name, rawDir);
    const scouted = exportPath(g.name, scoutDir);
    let how: FetchedExport['how'];
    let lines: number;

    if (existsSync(path)) {
      how = 'present';
      try {
        lines = await checkExport(path, g.name, g.graph);
      } catch (e) {
        throw new Error(`${(e as Error).message}; delete ${path} and run fetch:adamlink again`);
      }
    } else if (existsSync(scouted)) {
      how = 'copied';
      const bytes = await fsp.readFile(scouted);
      lines = await checkExport(bytes, `${g.name} (${scouted})`, g.graph);
      await writeFileAtomic(path, bytes);
    } else {
      how = 'downloaded';
      const url = exportUrl(g);
      const answer = await politeFetch(url, { fetchImpl: opts.fetchImpl, sleepImpl: opts.sleepImpl, headers: { Accept: 'application/trig' } });
      let bytes = answer.body;
      if (isGzip(bytes)) {
        // The host labels the body with a content-encoding no client knows, so the gzip bytes arrive as they are.
        const announced = Number(answer.headers['content-length']);
        if (Number.isFinite(announced) && announced > 0 && announced !== bytes.length) {
          throw new Error(`${g.name}: got ${bytes.length} bytes where ${announced} were announced (${url})`);
        }
      } else {
        // A client that did unpack it: check the text, then store it packed like the others.
        if (bytes.subarray(0, 1).toString('latin1') !== '<') {
          throw new Error(`${g.name}: not a graph export (it starts with ${JSON.stringify(bytes.subarray(0, 80).toString('utf8'))}) (${url})`);
        }
        bytes = gzipSync(bytes);
      }
      lines = await checkExport(bytes, g.name, g.graph);
      await writeFileAtomic(path, bytes);
    }

    const { size } = await fsp.stat(path);
    done.push({ name: g.name, how, bytes: size, lines });
    log(`[adamlink] ${g.name}: ${how}, ${size} bytes, ${lines} lines`);
  }
  return done;
}

// ---------------------------------------------------------------------------------------------
// Reading an export: triples grouped by subject

const DC = 'http://purl.org/dc/elements/1.1/';
const DCT = 'http://purl.org/dc/terms/';
const SEM = 'http://semanticweb.cs.vu.nl/2009/11/sem/';
const P_TITLE = DC + 'title';
const P_DESCRIPTION = DC + 'description';
const P_IDENTIFIER = DC + 'identifier';
const P_TYPE = DC + 'type';
const P_RIGHTS = DC + 'rights';
const P_CREATOR = DC + 'creator';
const P_SPATIAL = DCT + 'spatial';
const P_PROVENANCE = DCT + 'provenance';
const P_BEGIN = SEM + 'hasBeginTimeStamp';
const P_END = SEM + 'hasEndTimeStamp';
const P_DEPICTION = 'http://xmlns.com/foaf/0.1/depiction';
const P_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const P_PREF_LABEL = 'http://www.w3.org/2004/02/skos/core#prefLabel';
const P_DEATH = 'http://schema.org/deathDate';
const P_QUALIFIER = 'http://www.lido-schema.org/attributionQualifierActor';

const STREET_IRI = 'https://adamlink.nl/geo/street/';
const BUILDING_IRI = 'https://adamlink.nl/geo/building/';
const POINT_IRI = 'https://hisgis.nl/resource/atm/lp-';

/** The rights text that is the archive's copyright-free mark. Any other value: not open. */
export const ARCHIVE_FREE_MARK = 'Auteursrechtvrij';

const GRAPH_OPENS = /^\s*<([^<>\s]+)>\s*\{\s*$/;

/**
 * The triples of an export, in file order. The opening line of the graph (told to `onGraph`), the
 * closing brace, blank lines and comments are passed over; any other line that is not a triple
 * stops the run, so a damaged line is never lost without a word.
 */
async function* triplesOf(lines: AsyncIterable<string>, onGraph?: (iri: string) => void): AsyncGenerator<Triple> {
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber++;
    const triple = parseTripleLine(line);
    if (triple !== null) {
      yield triple;
      continue;
    }
    const text = line.trim();
    if (text === '' || text === '}' || text.startsWith('#')) continue;
    const opens = GRAPH_OPENS.exec(text);
    if (opens) {
      onGraph?.(opens[1]);
      continue;
    }
    throw new Error(`line ${lineNumber} is not a triple: ${text.slice(0, 200)}`);
  }
}

interface SubjectRun { subject: string; triples: { p: string; o: Term }[] }

/**
 * The triples of an export, one subject at a time. The exports keep all triples of a subject
 * together; a subject that comes back later would make two records out of one, so that is an error.
 */
async function* subjectRuns(lines: AsyncIterable<string>, onGraph?: (iri: string) => void): AsyncGenerator<SubjectRun> {
  const closed = new Set<string>();
  let run: SubjectRun | null = null;
  for await (const triple of triplesOf(lines, onGraph)) {
    if (run === null || run.subject !== triple.s) {
      if (run !== null) {
        closed.add(run.subject);
        yield run;
      }
      if (closed.has(triple.s)) throw new Error(`the triples of ${triple.s} are not together in this export; it cannot be read one record at a time`);
      run = { subject: triple.s, triples: [] };
    }
    run.triples.push({ p: triple.p, o: triple.o });
  }
  if (run !== null) yield run;
}

function values(run: SubjectRun, p: string): Term[] {
  const out: Term[] = [];
  for (const t of run.triples) if (t.p === p) out.push(t.o);
  return out;
}

function firstValue(run: SubjectRun, p: string): string | undefined {
  for (const t of run.triples) if (t.p === p) return t.o.value;
  return undefined;
}

/** Trimmed, with every run of white space (line breaks included) as one space. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Trimmed, line breaks kept (as `\n`), no trailing blanks before them. */
function tidyText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
}

// ---------------------------------------------------------------------------------------------
// Helper graphs

/** Subject -> picture address, from a graph that holds `foaf:depiction` (first one per subject). */
export async function loadImageLinks(path: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for await (const t of triplesOf(readLines(path))) {
    if (t.p === P_DEPICTION && t.o.kind === 'iri' && !out.has(t.s)) out.set(t.s, t.o.value);
  }
  return out;
}

/**
 * Some subjects in the helper graphs were written with a base address and a byte order mark in
 * front of the real IRI (`https://data.adamlink.nl/IISG/<mark>https://iisg.amsterdam/id/item/1`).
 */
function cleanSubject(iri: string): string {
  const at = iri.lastIndexOf('\ufeff');
  return at >= 0 ? iri.slice(at + 1) : iri;
}

/** Subject -> the IRIs it is linked to with `dct:spatial`, in file order, each once. */
export async function loadSpatialLinks(path: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for await (const t of triplesOf(readLines(path))) {
    if (t.p !== P_SPATIAL || t.o.kind !== 'iri') continue;
    const subject = cleanSubject(t.s);
    const list = out.get(subject);
    if (!list) out.set(subject, [t.o.value]);
    else if (!list.includes(t.o.value)) list.push(t.o.value);
  }
  return out;
}

export interface PersonInfo {
  /** As written in the persons graph, family name first: "Olie, Jacob". */
  label: string;
  /** Year of death, when the graph gives one. */
  death?: number;
}

/** Person IRI -> label and year of death, from the persons graph. */
export async function loadPersons(path: string): Promise<Map<string, PersonInfo>> {
  const out = new Map<string, PersonInfo>();
  const preferred = new Set<string>();
  for await (const t of triplesOf(readLines(path))) {
    if (t.o.kind !== 'literal') continue;
    if (t.p !== P_PREF_LABEL && t.p !== P_LABEL && t.p !== P_DEATH) continue;
    let person = out.get(t.s);
    if (!person) {
      person = { label: '' };
      out.set(t.s, person);
    }
    if (t.p === P_DEATH) {
      const year = /^-?\d{1,4}/.exec(t.o.value.trim());
      if (year) person.death = Math.max(person.death ?? -Infinity, Number(year[0]));
    } else if (t.p === P_PREF_LABEL && !preferred.has(t.s)) {
      person.label = oneLine(t.o.value);
      preferred.add(t.s);
    } else if (person.label === '') {
      person.label = oneLine(t.o.value);
    }
  }
  for (const [iri, person] of out) if (person.label === '') out.delete(iri);
  return out;
}

/**
 * "Olie, Jacob" -> "Jacob Olie"; "Accama, Bernardus (I)" -> "Bernardus Accama (I)".
 * A label without a comma, or with more than one, is left as it is.
 */
export function displayName(label: string): string {
  const text = oneLine(label);
  const parts = text.split(',');
  if (parts.length !== 2) return text;
  const family = parts[0].trim();
  let given = parts[1].trim();
  if (family === '' || given === '') return text;
  let note = '';
  const bracket = /^(.*?)\s*(\([^()]*\))$/.exec(given);
  if (bracket && bracket[1] !== '') {
    given = bracket[1];
    note = ' ' + bracket[2];
  }
  return `${given} ${family}${note}`;
}

const NO_MAKER = new Set(['anoniem', 'onbekend', 'anonymous', 'unknown']);

function isPlaceholderMaker(name: string): boolean {
  return NO_MAKER.has(name.toLowerCase().replace(/[.\s]+$/, ''));
}

/** Collects display names once each (compared without regard to case) and the latest death year. */
class Makers {
  readonly names: string[] = [];
  deathYear: number | undefined;
  private readonly seen = new Set<string>();

  add(name: string, death?: number): void {
    const clean = oneLine(name);
    if (clean === '' || isPlaceholderMaker(clean)) return;
    if (death !== undefined) this.deathYear = Math.max(this.deathYear ?? -Infinity, death);
    const key = clean.toLowerCase();
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.names.push(clean);
  }
}

// ---------------------------------------------------------------------------------------------
// Dates and places shared by both record shapes

/** The source's two dates as one text: "1890-01-01/1890-12-31", or one of them when they are the same or one is missing. */
function dateTextOf(begin: string | undefined, end: string | undefined): string | undefined {
  const b = begin === '' ? undefined : begin;
  const e = end === '' ? undefined : end;
  if (b !== undefined && e !== undefined) return b === e ? b : `${b}/${e}`;
  return b ?? e;
}

/** An archive date whose year can be real. A placeholder (begin 4712, end 9999) or an impossible year (8201) is no date. */
function realIsoDate(date: string | undefined): string | undefined {
  return date !== undefined && yearsFromIsoRange(date, date).yearFrom !== undefined ? date : undefined;
}

function placeHintsOf(iris: string[], labels: string[], title: string, points: string[] = []): PlaceHint[] {
  const hints: PlaceHint[] = [];
  const seen = new Set<string>();
  const once = (iri: string): boolean => {
    if (seen.has(iri)) return false;
    seen.add(iri);
    return true;
  };
  for (const uri of iris) if (uri.startsWith(STREET_IRI) && once(uri)) hints.push({ type: 'adamlink-street', uri });
  for (const uri of iris) if (uri.startsWith(BUILDING_IRI) && once(uri)) hints.push({ type: 'adamlink-building', uri });
  for (const uri of points) if (uri.startsWith(POINT_IRI) && once(uri)) hints.push({ type: 'hisgis-point', uri });
  for (const label of labels) {
    const text = oneLine(label);
    if (text !== '' && once('label ' + text)) hints.push({ type: 'text', field: 'place-label', text });
  }
  if (title !== '') hints.push({ type: 'text', field: 'title', text: title });
  return hints;
}

function hasPlaceIri(iris: string[]): boolean {
  return iris.some((iri) => iri.startsWith(STREET_IRI) || iri.startsWith(BUILDING_IRI));
}

// ---------------------------------------------------------------------------------------------
// The archive's records (graph saa-beeldbank and graph saa/monuments)

const ARCHIVE_RECORD_IRI = 'http://beeldbank.amsterdam.nl/afbeelding/';
const MONUMENTS_GRAPH = /\/saa\/monuments\//;

/**
 * The pair of dates the monuments set gives a photo whose year is not known: 15,754 of its
 * 41,733 records carry exactly this pair, no other range in the set is wider than 50 years, and
 * nearly all dated records are from 1950 or later. Read as a range it put each of them in every
 * decade of the century and marked each as from the years 1940 to 1945. A record with only this
 * pair is undated (design rule 1: no year, not on the map). To undo: leave this pair out of the
 * test in `archiveRecord`.
 */
export const MONUMENTS_DATE_NOT_KNOWN = { begin: '1900-01-01', end: '1995-12-31' } as const;
const PICTURE_UUID = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[a-z]+$/i;

export interface ArchiveExtra {
  /** Record IRI -> picture address, from graph saa/images. Used when the record's own graph has none. */
  images: Map<string, string>;
  /** Record IRI -> address point IRIs, from graph saa-beeldbank-hisgis. */
  hisgis: Map<string, string[]>;
  /** Person IRI -> label and year of death, from the persons graph. */
  persons: Map<string, PersonInfo>;
  /** Record IRI -> more place IRIs, from graph saa-vg (vanished buildings). */
  buildings?: Map<string, string[]>;
  /** Default: `saa-monuments` when the opening line names that graph, else `saa`. */
  source?: 'saa' | 'saa-monuments';
}

function archiveRecord(run: SubjectRun, extra: ArchiveExtra, source: 'saa' | 'saa-monuments'): ImageRecord | null {
  const subject = run.subject;
  if (!subject.startsWith(ARCHIVE_RECORD_IRI)) return null;
  const sourceId = firstValue(run, P_IDENTIFIER) ?? subject.slice(ARCHIVE_RECORD_IRI.length);
  if (sourceId === '') return null;

  const title = oneLine(firstValue(run, P_TITLE) ?? ''); // the first title when there are two
  const description = values(run, P_DESCRIPTION).map((d) => tidyText(d.value)).find((d) => d !== '');

  const typeIri = values(run, P_TYPE).find((t) => t.kind === 'iri')?.value;
  const kind: Kind = typeIri === undefined ? 'other' : kindFromAat(typeIri);

  const rightsRaw = firstValue(run, P_RIGHTS) ?? '';
  const rightsOpen = rightsRaw === ARCHIVE_FREE_MARK;

  const makers = new Makers();
  for (const creator of values(run, P_CREATOR)) {
    if (creator.kind === 'literal') {
      makers.add(creator.value);
    } else {
      const person = extra.persons.get(creator.value);
      if (person) makers.add(displayName(person.label), person.death); // no label in the persons graph: left out
    }
  }

  // Dates are ISO days. More than one begin or end (one record): the widest range.
  let begins = values(run, P_BEGIN).map((t) => t.value.trim()).filter((v) => v !== '').sort();
  let ends = values(run, P_END).map((t) => t.value.trim()).filter((v) => v !== '').sort();
  // The monuments set writes "not known" as one fixed pair of dates (see `MONUMENTS_DATE_NOT_KNOWN`).
  // Next to a real date the pair is left out; alone it gives no years, and its wording is kept.
  let notKnown = false;
  if (source === 'saa-monuments' && begins.includes(MONUMENTS_DATE_NOT_KNOWN.begin) && ends.includes(MONUMENTS_DATE_NOT_KNOWN.end)) {
    const otherBegins = begins.filter((v) => v !== MONUMENTS_DATE_NOT_KNOWN.begin);
    const otherEnds = ends.filter((v) => v !== MONUMENTS_DATE_NOT_KNOWN.end);
    if (otherBegins.length > 0 || otherEnds.length > 0) {
      begins = otherBegins;
      ends = otherEnds;
    } else {
      notKnown = true;
    }
  }
  const begin = begins[0];
  const end = ends[ends.length - 1];
  // A photo or postcard with a year before 1400 (three records: 1069, 1085, 1190) is undated: a typing error.
  const years: YearRange = notKnown ? {} : yearsWithoutTypingError(kind, yearsFromIsoRange(begin, end));
  // The date text never shows a placeholder year. It does keep the wording of a year that was dropped as a typing error.
  const dateText = dateTextOf(realIsoDate(begin), realIsoDate(end));

  const spatial = values(run, P_SPATIAL);
  const iris = spatial.filter((t) => t.kind === 'iri').map((t) => t.value);
  iris.push(...(extra.buildings?.get(subject) ?? []));
  const labels = spatial.filter((t) => t.kind === 'literal').map((t) => t.value);
  const points = extra.hisgis.get(subject) ?? [];

  const picture = values(run, P_DEPICTION).find((t) => t.kind === 'iri')?.value ?? extra.images.get(subject);
  const archiveUuid = picture === undefined ? undefined : PICTURE_UUID.exec(picture)?.[1].toLowerCase();

  const collection = oneLine(firstValue(run, P_PROVENANCE) ?? '');

  const record: ImageRecord = {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    kind,
    title,
    makers: makers.names,
    rightsRaw,
    rightsOpen,
    credit: collection === '' ? 'Stadsarchief Amsterdam' : `Stadsarchief Amsterdam, ${collection}`,
    recordUrl: subject, // stored, never requested
    archiveImageNumber: sourceId,
    placeHints: placeHintsOf(iris, labels, title, points),
  };
  if (description !== undefined) record.description = description;
  if (makers.deathYear !== undefined) record.makerDeathYear = makers.deathYear;
  if (years.yearFrom !== undefined) record.yearFrom = years.yearFrom;
  if (years.yearTo !== undefined) record.yearTo = years.yearTo;
  if (dateText !== undefined) record.dateText = dateText;
  if (rightsOpen) record.licenseShort = 'CC0';
  if (archiveUuid !== undefined) record.archiveUuid = archiveUuid;
  // thumbUrl and printUrl stay unset: the picture lives on a host that is never requested from here.
  return record;
}

/**
 * Turns the lines of an archive graph export (saa-beeldbank or saa/monuments) into records,
 * one per subject, in file order.
 */
export async function* recordsFromTriples(lines: AsyncIterable<string>, extra: ArchiveExtra): AsyncGenerator<ImageRecord> {
  let source: 'saa' | 'saa-monuments' = extra.source ?? 'saa';
  const onGraph = (iri: string): void => {
    if (extra.source === undefined) source = MONUMENTS_GRAPH.test(iri) ? 'saa-monuments' : 'saa';
  };
  for await (const run of subjectRuns(lines, onGraph)) {
    const record = archiveRecord(run, extra, source);
    if (record !== null) yield record;
  }
}

// ---------------------------------------------------------------------------------------------
// Other collections in the same dataset. Their graphs have other shapes: dates are loose text,
// rights are literals or IRIs, makers sit behind a node. Only records linked to a street or a
// building are kept, and none of them counts as open.

export type OtherSource = 'adamnet-am' | 'adamnet-nha' | 'adamnet-iisg';

interface OtherShape {
  /** Start of a record's IRI; what follows is the record's own id. */
  recordIri: string;
  credit: string;
  /** Set when one maker text can name several makers: what stands between them. */
  makerSeparator?: string;
}

const OTHER_SHAPES: Record<OtherSource, OtherShape> = {
  'adamnet-am': { recordIri: 'http://hdl.handle.net/11259/collection.', credit: 'Amsterdam Museum' },
  // "Houbraken, Jacob (1698-1780); Mijn, Frans van der (1719-1783)", "Gemeentelijke Dienst ...; Anoniem"
  'adamnet-nha': { recordIri: 'https://hdl.handle.net/21.12102/', credit: 'Noord-Hollands Archief', makerSeparator: ';' },
  'adamnet-iisg': { recordIri: 'https://iisg.amsterdam/id/item/', credit: 'Internationaal Instituut voor Sociale Geschiedenis' },
};

export interface OtherExtra {
  persons: Map<string, PersonInfo>;
  /** Record IRI -> place IRIs kept in a graph of their own (IISG). */
  places?: Map<string, string[]>;
}

/**
 * A picture address that may be stored: https, and not on a host that is never called.
 * Any other address (http, as the Amsterdam Museum and the IISG give) is left out, and the
 * record is kept without a picture.
 */
function usablePicture(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  return !REFUSED_HOSTS.some((refused) => hostIsUnder(url.hostname, refused));
}

/**
 * Type addresses these collections use next to the seven of the archive, with the name the
 * Amsterdam Museum graph itself gives them: 300177435 "schilderij" (painting) and 300162872
 * "stereokaart" (stereo card: two photos side by side).
 */
const MORE_TYPE_KINDS: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ['300177435', 'painting'],
  ['300162872', 'photo'],
]);

/** A type address, written as the archive's seven are: `http://vocab.getty.edu/aat/<number>`. */
const TYPE_ADDRESS = /^https?:\/\/vocab\.getty\.edu\/aat\/(\d+)\/?$/;

/**
 * Kind of a record of another collection from its type addresses. One of the archive's seven
 * types wins, the first in file order when there are several; a record with none of them can
 * still be a painting or a stereo card. Anything else (a medal, tableware, a type given only as
 * text) is `other`.
 */
function otherKind(types: Term[]): Kind {
  const iris = types.filter((t) => t.kind === 'iri').map((t) => t.value.trim());
  for (const iri of iris) {
    const kind = kindFromAat(iri);
    if (kind !== 'other') return kind;
  }
  for (const iri of iris) {
    const kind = MORE_TYPE_KINDS.get(TYPE_ADDRESS.exec(iri)?.[1] ?? '');
    if (kind !== undefined) return kind;
  }
  return 'other';
}

/** Four digits that stand alone, as the date rules ask of a year in loose text: not glued to a letter or to more digits. */
const LONE_FOUR_DIGITS = /(?<![\p{L}\p{N}])\d{4}(?![\p{L}\p{N}])/gu;

/**
 * The earliest year before 1400 written in a loose date text: "1190" in "1190 / 1990".
 * The date rules read loose text from 1400 on and pass over such a number, so the typing error
 * would go unseen and the other year would be kept. Year 0 is "no value", not a year.
 */
function earlyYearIn(text: string): number | undefined {
  let earliest: number | undefined;
  for (const m of text.matchAll(LONE_FOUR_DIGITS)) {
    const year = Number(m[0]);
    if (year >= 1 && year < FIRST_YEAR_ON_A_PHOTO && (earliest === undefined || year < earliest)) earliest = year;
  }
  return earliest;
}

interface MakerNode { person?: string; qualifier?: string }

function otherRecord(run: SubjectRun, source: OtherSource, extra: OtherExtra, nodes: Map<string, MakerNode>): ImageRecord {
  const shape = OTHER_SHAPES[source];
  const subject = run.subject;
  const sourceId = subject.slice(shape.recordIri.length);

  const spatial = values(run, P_SPATIAL);
  const iris = spatial.filter((t) => t.kind === 'iri').map((t) => t.value);
  iris.push(...(extra.places?.get(subject) ?? []));
  const labels = spatial.filter((t) => t.kind === 'literal').map((t) => t.value);

  const descriptions = values(run, P_DESCRIPTION).filter((t) => t.kind === 'literal' && tidyText(t.value) !== '');
  const inLanguage = (lang: string | undefined): Term | undefined => descriptions.find((t) => t.kind === 'literal' && t.lang === lang);
  const preferred = inLanguage('nl') ?? inLanguage(undefined) ?? descriptions[0];
  const description = preferred === undefined ? undefined : tidyText(preferred.value);
  // A record without a title (some posters and drawings) is named by the first line of its description.
  const title = oneLine(firstValue(run, P_TITLE) ?? '') || oneLine(firstValue(run, P_LABEL) ?? '') || oneLine(description?.split('\n', 1)[0] ?? '');

  const kind = otherKind(values(run, P_TYPE));

  const makers = new Makers();
  for (const creator of values(run, P_CREATOR)) {
    if (creator.kind === 'literal') {
      const names = shape.makerSeparator === undefined ? [creator.value] : creator.value.split(shape.makerSeparator);
      for (const name of names) makers.add(name); // an empty part or a placeholder is left out there
      continue;
    }
    const node = nodes.get(creator.value);
    const person = extra.persons.get(node?.person ?? creator.value);
    if (!person) continue; // a maker without a name in the graphs read here
    const qualifier = oneLine(node?.qualifier ?? '');
    // "naar <name>" (after) and the like: named with the qualifier, and not the maker whose death year counts
    if (qualifier !== '') makers.add(`${qualifier} ${displayName(person.label)}`);
    else makers.add(displayName(person.label), person.death);
  }

  // Dates here are loose text ("1783", "Ca. 1930", "1936, February 15.", "1950-01-01"): every year in them counts.
  // Begin and end go to the date rules as one text, so "na 1885" and "voor 1905" are read there
  // as in every other source. A photo or postcard with a year before 1400 is undated, also when
  // only one of the two texts holds such a year; the date rules say for which kinds that goes.
  const begin = firstValue(run, P_BEGIN)?.trim();
  const end = firstValue(run, P_END)?.trim();
  const written = [begin, end].filter((d) => d !== undefined && d !== '').join(' / ');
  const early = earlyYearIn(written);
  const typingError = early !== undefined && yearsWithoutTypingError(kind, { yearFrom: early, yearTo: early }).yearFrom === undefined;
  const years: YearRange = typingError ? {} : yearsWithoutTypingError(kind, yearsFromFreeText(written));
  const dateText = dateTextOf(begin, end);

  const picture = values(run, P_DEPICTION).find((t) => t.kind === 'iri' && usablePicture(t.value))?.value;

  const record: ImageRecord = {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    kind,
    title,
    makers: makers.names,
    rightsRaw: firstValue(run, P_RIGHTS) ?? '',
    rightsOpen: false, // these collections are shown, never sold, whatever their rights text says
    credit: shape.credit,
    recordUrl: subject,
    placeHints: placeHintsOf(iris, labels, title),
  };
  if (description !== undefined && description !== title) record.description = description;
  if (makers.deathYear !== undefined) record.makerDeathYear = makers.deathYear;
  if (years.yearFrom !== undefined) record.yearFrom = years.yearFrom;
  if (years.yearTo !== undefined) record.yearTo = years.yearTo;
  if (dateText !== undefined) record.dateText = dateText;
  if (picture !== undefined) record.thumbUrl = picture;
  return record;
}

/**
 * Records of another collection's graph that are linked to an Adamlink street or building.
 * The whole graph is read before the first record comes out: maker nodes may follow the records.
 */
export async function* otherRecordsFromTriples(lines: AsyncIterable<string>, source: OtherSource, extra: OtherExtra): AsyncGenerator<ImageRecord> {
  const shape = OTHER_SHAPES[source];
  const kept: SubjectRun[] = [];
  const nodes = new Map<string, MakerNode>();
  for await (const run of subjectRuns(lines)) {
    if (run.subject.startsWith(shape.recordIri) && run.subject.length > shape.recordIri.length) {
      const own = values(run, P_SPATIAL).filter((t) => t.kind === 'iri').map((t) => t.value);
      if (hasPlaceIri(own) || hasPlaceIri(extra.places?.get(run.subject) ?? [])) kept.push(run);
      continue;
    }
    // anything else that names a maker: the node between a record and a person
    const person = values(run, P_CREATOR).find((t) => t.kind === 'iri')?.value;
    if (person !== undefined) nodes.set(run.subject, { person, qualifier: firstValue(run, P_QUALIFIER) });
  }
  for (const run of kept) yield otherRecord(run, source, extra, nodes);
}

// ---------------------------------------------------------------------------------------------
// Rijksmuseum records in the copy: only their links to streets and buildings are used

const RMA_RECORD_IRI = 'http://hdl.handle.net/10934/';

export interface RmaRecord {
  /** The record's IRI in the copy: `http://hdl.handle.net/10934/RM0001.COLLECT.<n>`. */
  handle: string;
  /** Dutch titles, each once. */
  titles: string[];
  yearFrom?: number;
  yearTo?: number;
  /** Adamlink street and building IRIs. */
  links: string[];
}

/**
 * The Rijksmuseum records of the copy that are linked to a street or building.
 * The graph names a record by its handle and holds no object number; title and years are kept so
 * that the links can be matched to the museum's own records later.
 */
export async function rmaRecordsFromTriples(lines: AsyncIterable<string>): Promise<RmaRecord[]> {
  const out: RmaRecord[] = [];
  for await (const run of subjectRuns(lines)) {
    if (!run.subject.startsWith(RMA_RECORD_IRI)) continue;
    const links: string[] = [];
    for (const t of values(run, P_SPATIAL)) {
      if (t.kind === 'iri' && hasPlaceIri([t.value]) && !links.includes(t.value)) links.push(t.value);
    }
    if (links.length === 0) continue;
    const titles: string[] = [];
    for (const t of values(run, P_TITLE)) {
      const title = oneLine(t.value);
      if (title !== '' && !titles.includes(title)) titles.push(title);
    }
    const years = yearsFromIsoRange(firstValue(run, P_BEGIN)?.trim(), firstValue(run, P_END)?.trim());
    const record: RmaRecord = { handle: run.subject, titles, links };
    if (years.yearFrom !== undefined) record.yearFrom = years.yearFrom;
    if (years.yearTo !== undefined) record.yearTo = years.yearTo;
    out.push(record);
  }
  return out;
}

/** Record IRI (the handle, see above) -> Adamlink street and building IRIs. */
export async function rmaLinksFromTriples(lines: AsyncIterable<string>): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const record of await rmaRecordsFromTriples(lines)) out[record.handle] = record.links;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Normalize

export const ADAMLINK_SOURCES = ['saa', 'saa-monuments', 'adamnet-am', 'adamnet-nha', 'adamnet-iisg'] as const;
export type AdamlinkSource = (typeof ADAMLINK_SOURCES)[number];

export interface SourceStats {
  records: number;
  /** A picture address is known (archive: the code in the picture address; others: an https address that may be stored). */
  withImage: number;
  /** Carries the archive's copyright-free mark. */
  withMark: number;
  dated: number;
  withStreet: number;
  withBuilding: number;
  withPoint: number;
  withPlaceLabel: number;
  withMaker: number;
  withMakerDeathYear: number;
  perKind: Record<string, number>;
}

function emptyStats(): SourceStats {
  return { records: 0, withImage: 0, withMark: 0, dated: 0, withStreet: 0, withBuilding: 0, withPoint: 0, withPlaceLabel: 0, withMaker: 0, withMakerDeathYear: 0, perKind: {} };
}

function count(stats: SourceStats, r: ImageRecord): void {
  stats.records++;
  if (r.archiveUuid !== undefined || r.thumbUrl !== undefined) stats.withImage++;
  if (r.rightsOpen) stats.withMark++;
  if (r.yearFrom !== undefined || r.yearTo !== undefined) stats.dated++;
  const has = (type: PlaceHint['type']): boolean => r.placeHints.some((h) => h.type === type);
  if (has('adamlink-street')) stats.withStreet++;
  if (has('adamlink-building')) stats.withBuilding++;
  if (has('hisgis-point')) stats.withPoint++;
  if (r.placeHints.some((h) => h.type === 'text' && h.field === 'place-label')) stats.withPlaceLabel++;
  if (r.makers.length > 0) stats.withMaker++;
  if (r.makerDeathYear !== undefined) stats.withMakerDeathYear++;
  stats.perKind[r.kind] = (stats.perKind[r.kind] ?? 0) + 1;
}

export interface NormalizeOpts {
  /** Default: all five. */
  sources?: AdamlinkSource[];
  rawDir?: string;
  /** Default: data/work. Records go to `<workDir>/records`, the rest to `<workDir>/adamlink`. */
  workDir?: string;
  log?: (line: string) => void;
}

export interface NormalizeResult { stats: Partial<Record<AdamlinkSource, SourceStats>>; rmaLinks: number }

/** Writes the records of each source, the Rijksmuseum links and the counts. Reads only files on disk. */
export async function normalizeAdamlink(opts: NormalizeOpts = {}): Promise<NormalizeResult> {
  const sources = opts.sources ?? [...ADAMLINK_SOURCES];
  const rawDir = opts.rawDir ?? RAW_DIR;
  const workDir = opts.workDir ?? WORK;
  const log = opts.log ?? toStderr;

  const need = (name: string): string => {
    const path = exportPath(name, rawDir);
    if (!existsSync(path)) throw new Error(`normalize:adamlink: ${path} is missing; run fetch:adamlink first`);
    return path;
  };

  const write = async (source: SourceId, records: AsyncIterable<ImageRecord>): Promise<SourceStats> => {
    const stats = emptyStats();
    const path = join(workDir, 'records', `${source}.jsonl.gz`);
    const out = openJsonlWriter(path);
    const ids = new Set<string>();
    for await (const record of records) {
      if (ids.has(record.id)) throw new Error(`${source}: ${record.id} comes twice`);
      ids.add(record.id);
      count(stats, record);
      await out.write(record);
    }
    await out.close();
    log(`[adamlink] ${source}: ${stats.records} records -> ${path}`);
    return stats;
  };

  const result: NormalizeResult = { stats: {}, rmaLinks: 0 };
  const persons = await loadPersons(need('persons'));
  // The vanished-buildings graph links records of both archive sets (350 of the main set, 68 of the monuments set).
  const buildings = sources.includes('saa') || sources.includes('saa-monuments') ? await loadSpatialLinks(need('saa-vg')) : undefined;

  if (sources.includes('saa')) {
    const extra: ArchiveExtra = {
      images: await loadImageLinks(need('saa-images')),
      hisgis: await loadSpatialLinks(need('saa-beeldbank-hisgis')),
      buildings,
      persons,
      source: 'saa',
    };
    result.stats.saa = await write('saa', recordsFromTriples(readLines(need('saa-beeldbank')), extra));
  }
  if (sources.includes('saa-monuments')) {
    const extra: ArchiveExtra = { images: new Map(), hisgis: new Map(), buildings, persons, source: 'saa-monuments' };
    result.stats['saa-monuments'] = await write('saa-monuments', recordsFromTriples(readLines(need('saa-monuments')), extra));
  }
  if (sources.includes('adamnet-am')) {
    result.stats['adamnet-am'] = await write('adamnet-am', otherRecordsFromTriples(readLines(need('am-collection')), 'adamnet-am', { persons }));
  }
  if (sources.includes('adamnet-nha')) {
    result.stats['adamnet-nha'] = await write('adamnet-nha', otherRecordsFromTriples(readLines(need('nha-beeldbank')), 'adamnet-nha', { persons }));
  }
  if (sources.includes('adamnet-iisg')) {
    const places = await loadSpatialLinks(need('iisg-streets'));
    result.stats['adamnet-iisg'] = await write('adamnet-iisg', otherRecordsFromTriples(readLines(need('iisg-beeldbank')), 'adamnet-iisg', { persons, places }));
  }

  // Rijksmuseum: the links by the record's handle, and the same records with title and years.
  const rmaRecords = await rmaRecordsFromTriples(readLines(need('rma-beeldbank')));
  const rmaLinks: Record<string, string[]> = {};
  for (const record of rmaRecords) rmaLinks[record.handle] = record.links;
  result.rmaLinks = rmaRecords.length;
  const rmaPath = join(workDir, 'adamlink', 'rma-links.json');
  await writeFileAtomic(rmaPath, JSON.stringify(rmaLinks, null, 1) + '\n');
  await writeFileAtomic(join(workDir, 'adamlink', 'rma-records.json'), '[\n' + rmaRecords.map((r) => JSON.stringify(r)).join(',\n') + '\n]\n');
  log(`[adamlink] Rijksmuseum records with a street or building link: ${result.rmaLinks} -> ${rmaPath}`);

  // Counts of the sources done in this run replace the earlier ones; the others stay.
  const statsPath = join(workDir, 'adamlink', 'normalize-stats.json');
  let earlier: Record<string, unknown> = {};
  try {
    earlier = JSON.parse(await fsp.readFile(statsPath, 'utf8')) as Record<string, unknown>;
  } catch {
    // no earlier run
  }
  const sourcesOut = { ...((earlier.sources as Record<string, SourceStats> | undefined) ?? {}), ...result.stats };
  await writeFileAtomic(statsPath, JSON.stringify({ sources: sourcesOut, rmaLinks: result.rmaLinks }, null, 1) + '\n');
  return result;
}

// ---------------------------------------------------------------------------------------------
// Stages

function plainArgs(args: string[]): string[] {
  return args.filter((a) => !a.startsWith('-'));
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  'fetch:adamlink': async (args) => {
    const wanted = plainArgs(args);
    const unknown = wanted.filter((name) => !GRAPH_EXPORTS.some((g) => g.name === name));
    if (unknown.length > 0) throw new Error(`fetch:adamlink: no export named ${unknown.join(', ')}. There are: ${GRAPH_EXPORTS.map((g) => g.name).join(', ')}`);
    const graphs = wanted.length > 0 ? GRAPH_EXPORTS.filter((g) => wanted.includes(g.name)) : GRAPH_EXPORTS;
    const done = await fetchGraphExports({ graphs });
    const total = done.reduce((sum, d) => sum + d.bytes, 0);
    toStderr(`[adamlink] ${done.length} exports on disk, ${total} bytes in ${RAW_DIR}`);
  },

  'normalize:adamlink': async (args) => {
    const wanted = plainArgs(args);
    const unknown = wanted.filter((name) => !(ADAMLINK_SOURCES as readonly string[]).includes(name));
    if (unknown.length > 0) throw new Error(`normalize:adamlink: no source named ${unknown.join(', ')}. There are: ${ADAMLINK_SOURCES.join(', ')}`);
    const sources = wanted.length > 0 ? ADAMLINK_SOURCES.filter((s) => wanted.includes(s)) : [...ADAMLINK_SOURCES];
    const { stats } = await normalizeAdamlink({ sources });
    for (const [source, s] of Object.entries(stats)) {
      toStderr(`[adamlink] ${source}: ${s.records} records, ${s.withImage} with a picture address, ${s.withMark} with the mark, ${s.dated} dated; ${JSON.stringify(s.perKind)}`);
    }
  },
};
