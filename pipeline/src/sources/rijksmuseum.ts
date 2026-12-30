/**
 * Rijksmuseum source: museum objects harvested over OAI-PMH in the EDM format.
 *
 *   fetch:rijksmuseum-oai <name> [set]       pages into data/raw/rijksmuseum/oai/<name>/pNNNNN.xml.gz + state.json
 *   fetch:rijksmuseum-places [url] [--missing]
 *                                            the museum's place archive -> data/work/rijksmuseum/places.json
 *   fetch:rijksmuseum-sizes [name ...] [--max N]
 *                                            one info.json per image of kept open records
 *   normalize:rijksmuseum [name ...]         every complete page on disk -> data/work/records/rijksmuseum.jsonl.gz
 *
 * A record is kept when it is live, has an image on the image server, is a picture, and shows
 * Amsterdam by one of three signs: a depicted place inside the city, membership of the Atlas
 * Amsterdam set, or the word Amsterdam in title or description. A record that has only the word
 * is dropped again when it names depicted places and the museum's place list puts every one of
 * them somewhere else. Records in copyright are kept too (they are marked not open).
 *
 * A kept record also carries the museum's object number ("KOG-AA-2-24-417"), see
 * `RijksmuseumRecord`. A sheet that has a text type next to a picture type and whose title says
 * it is a text ("Tekstblad ...", "Artikel over ...") is kept with kind `other`: the merge step
 * keeps it off the map as "not a picture".
 */
import { createReadStream, existsSync, readFileSync, readdirSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline as pipelineCallback } from 'node:stream';
import { createGunzip, gunzipSync, gzipSync } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import { RAW, WORK } from '../config.ts';
import { openJsonlWriter, writeFileAtomic } from '../lib/files.ts';
import { parseWkt } from '../lib/geo.ts';
import { HttpError, politeFetch } from '../lib/http.ts';
import { parseTripleLine } from '../lib/ntriples.ts';
import { yearsFromRijksDate } from '../rules/dates.ts';
import { kindFromRijksTypes } from '../rules/kind.ts';
import type { ImageRecord, PlaceHint } from '../schema.ts';

// ---------------------------------------------------------------------------------------------
// Fixed values of this source

export const OAI_BASE = 'https://data.rijksmuseum.nl/oai';
/**
 * The two rights statements that make an image open: the public domain mark, and CC0, with
 * which the museum gives up its own rights. Only these exact values, read from the rights
 * statement of the image (`edm:rights`), count. Every other value, and no value, is not open.
 */
export const PUBLIC_DOMAIN_MARK = 'https://creativecommons.org/publicdomain/mark/1.0/';
export const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
export const IN_COPYRIGHT = 'https://rightsstatements.org/vocab/InC/1.0/';
/** The museum's place record of the city itself. */
export const AMSTERDAM_PLACE_ID = '23029985';
/** Set "Atlas Amsterdam (KOG)": every object in it is about Amsterdam. */
export const ATLAS_SET = '261184';
/** The image server answers `full/max` with at most this many pixels; larger images come back reduced. */
export const MAX_PRINT_PIXELS = 42_250_000;

/**
 * Three waters that run through Amsterdam and far beyond it. The museum's place list hangs them
 * under the province, so the test "does the place lie in the city" misses them. A record that
 * names one of them shows the Amsterdam stretch only when something else says so: see
 * `watersAtAmsterdam`. Keyed by the museum's place number; the Amstel and the Noordzeekanaal
 * each have a second place record that the list ties to the first.
 *
 * The museum's records of these places carry no Wikidata item. The items here were looked up by
 * Dutch name and kind (river, canal) in Wikidata on 2026-12-30; with an item the placement step
 * can treat the water as an area.
 */
const AMSTERDAM_WATERS: ReadonlyMap<string, { name: string; qid: string }> = new Map([
  ['230211', { name: 'Amstel (rivier)', qid: 'Q185405' }],
  ['13047', { name: 'Amstel (rivier)', qid: 'Q185405' }],
  ['2301136', { name: 'Noordzeekanaal', qid: 'Q119314' }],
  ['1301836', { name: 'Noordzeekanaal', qid: 'Q119314' }],
  ['2308040', { name: 'Schinkel', qid: 'Q2039670' }],
]);

const OAI_DIR = join(RAW, 'rijksmuseum', 'oai');
const PLACE_ARCHIVE = join(RAW, 'rijksmuseum', 'place.tar.gz');
const PLACE_RECORD_DIR = join(RAW, 'rijksmuseum', 'place');
const INFO_DIR = join(RAW, 'rijksmuseum', 'info');
const SCOUT_INFO_DIR = join(RAW, 'scout', 'rijksmuseum', 'info');
/** A saved copy of the museum's page about its data archives; the dated link to the place archive is read from it. */
const DUMPS_PAGE = join(RAW, 'scout', 'rijksmuseum', 'docs_data-dumps.txt');
const PLACES_JSON = join(WORK, 'rijksmuseum', 'places.json');
const STATS_JSON = join(WORK, 'rijksmuseum', 'normalize-stats.json');
const RMA_RECORDS_JSON = join(WORK, 'adamlink', 'rma-records.json');
const RECORDS_OUT = join(WORK, 'records', 'rijksmuseum.jsonl.gz');

function note(text: string): void {
  process.stderr.write(`[rijksmuseum] ${text}\n`);
}

// ---------------------------------------------------------------------------------------------
// One page of records

export interface EdmRecord {
  /** The record's address, `https://id.rijksmuseum.nl/<number>`. */
  id: string;
  objectNumber: string;
  deleted: boolean;
  /** Set numbers, from the page header and from the record itself. */
  sets: string[];
  /** Dutch title. */
  title: string;
  description?: string;
  /** In the order of the record; placeholders such as "anoniem" are still in here. */
  makers: { label: string; death?: number }[];
  /** The Dutch display strings of the dates, one per production event. */
  dateTexts: string[];
  /** Dutch labels of the object types. */
  typeLabels: string[];
  /** Rights statement of the image, always with https. */
  rights?: string;
  imageUrl?: string;
  /** Depicted places (not the place of production). `id` is the museum's place number. */
  places: { id: string; label: string; sameAs: string[] }[];
  creditLine?: string;
  /** The object's page on the museum website. */
  page?: string;
}

type XmlNode = Record<string, unknown>;

// References are decoded by decodeXml below, once, on the values that are read.
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
});

const XML_NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Turns `&amp;`, `&#235;`, `&#xEB;` and the like into the characters they stand for, each exactly once. */
export function decodeXml(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (all: string, body: string) => {
    if (body[0] !== '#') return XML_NAMED[body] ?? all;
    const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : all;
  });
}

function isNode(value: unknown): value is XmlNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function list(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function child(node: unknown, name: string): unknown[] {
  return isNode(node) ? list(node[name]) : [];
}

function textOf(node: unknown): string {
  const raw = typeof node === 'string' ? node : isNode(node) && typeof node['#text'] === 'string' ? node['#text'] : '';
  return decodeXml(raw).trim();
}

function attr(node: unknown, name: string): string | undefined {
  if (!isNode(node)) return undefined;
  const raw = node['@_' + name];
  if (typeof raw !== 'string') return undefined;
  const value = decodeXml(raw).trim();
  return value === '' ? undefined : value;
}

/** The texts in the best language there is: Dutch, else without a language, else English, else whatever comes first. */
function textsByLanguage(nodes: unknown[]): string[] {
  const groups = new Map<string, string[]>();
  for (const node of nodes) {
    const text = textOf(node);
    if (text === '') continue;
    const lang = (attr(node, 'xml:lang') ?? '').toLowerCase();
    const group = groups.get(lang);
    if (group) group.push(text);
    else groups.set(lang, [text]);
  }
  for (const lang of ['nl', '', 'en']) {
    const group = groups.get(lang);
    if (group) return group;
  }
  const first = groups.values().next();
  return first.done ? [] : first.value;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

/** Elements of one kind by their `rdf:about`. */
function byAbout(rdf: unknown, name: string): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const node of child(rdf, name)) {
    const about = attr(node, 'rdf:about');
    if (about !== undefined && !map.has(about)) map.set(about, node);
  }
  return map;
}

function prefLabel(node: unknown): string {
  return textsByLanguage(child(node, 'skos:prefLabel'))[0] ?? '';
}

/** The number at the end of a museum address; another address is returned whole. */
function numberOf(uri: string): string {
  return /^https?:\/\/id\.rijksmuseum\.nl\/(\d+)$/.exec(uri)?.[1] ?? uri;
}

/** The latest year in a date of death as the museum writes it ("1787 - 1787-02-16", "ca. 1699", "na 1848"). */
function deathYear(text: string): number | undefined {
  let latest: number | undefined;
  for (const m of text.matchAll(/(?<![\d])(\d{4})(?![\d])/g)) {
    const year = Number(m[1]);
    if (year >= 1000 && year <= 2100 && (latest === undefined || year > latest)) latest = year;
  }
  return latest;
}

function emptyRecord(id: string, deleted: boolean, sets: string[]): EdmRecord {
  return { id, objectNumber: '', deleted, sets, title: '', makers: [], dateTexts: [], typeLabels: [], places: [] };
}

function parseRecord(node: unknown): EdmRecord {
  const header = child(node, 'header')[0];
  const id = textOf(child(header, 'identifier')[0]);
  const headerSets = child(header, 'setSpec').map(textOf).filter((s) => s !== '');
  const deleted = attr(header, 'status') === 'deleted';
  const rdf = child(child(node, 'metadata')[0], 'rdf:RDF')[0];
  if (deleted || rdf === undefined) return emptyRecord(id, deleted, headerSets);

  const cho = child(rdf, 'edm:ProvidedCHO')[0];
  const aggregation = child(rdf, 'ore:Aggregation')[0];
  const agents = byAbout(rdf, 'edm:Agent');
  const placeNodes = byAbout(rdf, 'edm:Place');
  const concepts = byAbout(rdf, 'skos:Concept');

  const makers: { label: string; death?: number }[] = [];
  for (const creator of child(cho, 'dc:creator')) {
    const resource = attr(creator, 'rdf:resource');
    const agent = resource === undefined ? undefined : agents.get(resource);
    // a maker that is only a link to a person not described in this record has no name here
    const label = resource === undefined ? textOf(creator) : agent === undefined ? '' : prefLabel(agent);
    if (label === '' || makers.some((m) => m.label === label)) continue;
    const death = agent === undefined ? undefined : deathYear(child(agent, 'rdaGr2:dateOfDeath').map(textOf).join(' '));
    makers.push(death === undefined ? { label } : { label, death });
  }

  const typeLabels: string[] = [];
  for (const type of child(cho, 'dc:type')) {
    const resource = attr(type, 'rdf:resource');
    const label = resource === undefined ? textOf(type) : prefLabel(concepts.get(resource));
    if (label !== '') typeLabels.push(label);
  }

  // dc:subject mixes places, persons, events and subject terms: a place is what has an edm:Place here
  const places: EdmRecord['places'] = [];
  for (const subject of child(cho, 'dc:subject')) {
    const resource = attr(subject, 'rdf:resource');
    const place = resource === undefined ? undefined : placeNodes.get(resource);
    if (resource === undefined || place === undefined) continue;
    const placeId = numberOf(resource);
    if (places.some((p) => p.id === placeId)) continue;
    const sameAs = child(place, 'owl:sameAs').map((s) => attr(s, 'rdf:resource')).filter((s): s is string => s !== undefined);
    places.push({ id: placeId, label: prefLabel(place), sameAs: unique(sameAs) });
  }

  let dateTexts = textsByLanguage(child(cho, 'dcterms:created'));
  if (dateTexts.length === 0) dateTexts = textsByLanguage(child(cho, 'dc:date'));

  const rightsNode = child(aggregation, 'edm:rights')[0];
  const rights = (attr(rightsNode, 'rdf:resource') ?? textOf(rightsNode)).replace(/^http:\/\//i, 'https://');

  const shownBy = child(aggregation, 'edm:isShownBy').map((n) => attr(n, 'rdf:resource')).filter((s): s is string => s !== undefined);
  const imageUrl = shownBy.find((url) => imageIdOf(url) !== undefined) ?? shownBy[0];

  const partOf = child(cho, 'dcterms:isPartOf').map((n) => attr(n, 'rdf:resource')).filter((s): s is string => s !== undefined).map(numberOf);
  const description = textsByLanguage(child(cho, 'dc:description'))[0];
  const creditLine = textsByLanguage(child(cho, 'mrel:spn'))[0];
  const page = attr(child(aggregation, 'edm:isShownAt')[0], 'rdf:resource');

  const record: EdmRecord = {
    id: id !== '' ? id : (attr(cho, 'rdf:about') ?? ''),
    objectNumber: textOf(child(cho, 'dc:identifier')[0]),
    deleted: false,
    sets: unique([...headerSets, ...partOf]),
    title: textsByLanguage(child(cho, 'dc:title'))[0] ?? '',
    makers,
    dateTexts: unique(dateTexts),
    typeLabels: unique(typeLabels),
    places,
  };
  if (description !== undefined) record.description = description;
  if (rights !== '') record.rights = rights;
  if (imageUrl !== undefined) record.imageUrl = imageUrl;
  if (creditLine !== undefined) record.creditLine = creditLine;
  if (page !== undefined) record.page = page;
  return record;
}

/**
 * The records of one OAI-PMH answer in EDM, deleted ones included (as `deleted: true`).
 * An error answer (the service sends those with HTTP 200) throws, except "no records match".
 */
export function parseOaiPage(xml: string): EdmRecord[] {
  const doc: unknown = xmlParser.parse(xml);
  const root = isNode(doc) ? doc['OAI-PMH'] : undefined;
  if (!isNode(root)) throw new Error('not an OAI-PMH answer');
  const errors = list(root.error);
  if (errors.length > 0) {
    const codes = errors.map((e) => attr(e, 'code') ?? 'unknown');
    if (codes.every((code) => code === 'noRecordsMatch')) return [];
    throw new Error(`OAI-PMH error ${codes.join(', ')}: ${textOf(errors[0])}`);
  }
  if (!('ListRecords' in root)) throw new Error('OAI-PMH answer without ListRecords');
  return child(root.ListRecords, 'record').map(parseRecord);
}

/** The token for the next page, or undefined on the last page. */
export function resumptionTokenOf(xml: string): string | undefined {
  const m = /<resumptionToken\b[^>]*>([^<]*)<\/resumptionToken>/.exec(xml);
  const token = m ? decodeXml(m[1]).trim() : '';
  return token === '' ? undefined : token;
}

// ---------------------------------------------------------------------------------------------
// Places

export interface RijksPlace {
  label: string;
  /** Place numbers this place falls within; almost always one. */
  parents: string[];
  /** Addresses of the same place elsewhere (Wikidata, Getty, GeoNames, Adamlink). */
  sameAs: string[];
  /** [longitude, latitude], on the few places that have one. */
  point?: [number, number];
}

const AAT_DUTCH = 'http://vocab.getty.edu/aat/300388256';
const AAT_ENGLISH = 'http://vocab.getty.edu/aat/300388277';

function pointOf(wkt: string): [number, number] | undefined {
  try {
    const parsed = parseWkt(wkt);
    if (parsed.type !== 'Point') return undefined;
    const [lon, lat] = parsed.coordinates as [number, number];
    return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One place from its file in the museum's place archive (N-Triples). Two shapes occur: museum
 * places (names on blank nodes, `P89_falls_within`) and library places (schema.org).
 */
export function placeFromTriples(id: string, ntriples: string): RijksPlace {
  const subject = `https://id.rijksmuseum.nl/${id}`;
  const parents: string[] = [];
  const sameAs: string[] = [];
  const nameNodes: string[] = [];
  const names = new Map<string, { content?: string; languages: string[] }>();
  const plainNames: { text: string; lang: string }[] = [];
  let point: [number, number] | undefined;

  const nameOf = (node: string): { content?: string; languages: string[] } => {
    let name = names.get(node);
    if (!name) {
      name = { languages: [] };
      names.set(node, name);
    }
    return name;
  };

  for (const line of ntriples.split('\n')) {
    const triple = parseTripleLine(line);
    if (!triple) continue;
    const { s, p, o } = triple;
    if (s.startsWith('_:')) {
      if (p.endsWith('/P190_has_symbolic_content') && o.kind === 'literal') nameOf(s).content ??= o.value.trim();
      else if (p.endsWith('/P72_has_language') && o.kind === 'iri') nameOf(s).languages.push(o.value);
      continue;
    }
    if (s !== subject) continue;
    if (p.endsWith('/P89_falls_within') || p === 'http://schema.org/containedInPlace') {
      if (o.kind === 'iri') parents.push(numberOf(o.value));
    } else if (p === 'https://linked.art/ns/terms/equivalent' || p === 'http://schema.org/sameAs') {
      if (o.kind === 'iri') sameAs.push(o.value);
    } else if (p.endsWith('/P1_is_identified_by')) {
      if (o.kind === 'iri') nameNodes.push(o.value);
    } else if (p.endsWith('/P168_place_is_defined_by')) {
      if (o.kind === 'literal') point ??= pointOf(o.value);
    } else if (p === 'http://schema.org/name') {
      if (o.kind === 'literal') plainNames.push({ text: o.value.trim(), lang: o.lang ?? '' });
    }
  }

  const found = nameNodes.map((node) => names.get(node)).filter((n): n is { content: string; languages: string[] } => !!n?.content);
  const label =
    found.find((n) => n.languages.includes(AAT_DUTCH))?.content ??
    found.find((n) => n.languages.includes(AAT_ENGLISH))?.content ??
    found[0]?.content ??
    plainNames.find((n) => n.lang === 'nl')?.text ??
    plainNames[0]?.text ??
    '';

  const place: RijksPlace = { label, parents: unique(parents), sameAs: unique(sameAs) };
  if (point) place.point = point;
  return place;
}

/** One place from the museum's own record of it (Linked Art JSON), as the record resolver serves it. */
export function placeFromLinkedArt(json: unknown): RijksPlace | undefined {
  if (!isNode(json) || json.type !== 'Place') return undefined;
  const ids = (value: unknown): string[] => list(value).map((x) => (isNode(x) && typeof x.id === 'string' ? x.id : '')).filter((x) => x !== '');
  const namesFound = list(json.identified_by)
    .filter((n): n is XmlNode => isNode(n) && n.type === 'Name' && typeof n.content === 'string' && n.content.trim() !== '')
    .map((n) => ({ content: (n.content as string).trim(), languages: ids(n.language) }));
  const label =
    namesFound.find((n) => n.languages.includes(AAT_DUTCH))?.content ?? namesFound.find((n) => n.languages.includes(AAT_ENGLISH))?.content ?? namesFound[0]?.content ?? '';
  const place: RijksPlace = { label, parents: unique(ids(json.part_of).map(numberOf)), sameAs: unique(ids(json.equivalent)) };
  const point = typeof json.defined_by === 'string' ? pointOf(json.defined_by) : undefined;
  if (point) place.point = point;
  return place;
}

const NAMES_THE_CITY = /\(Amsterdam\)\s*$/;

/**
 * True when a depicted place lies in Amsterdam: its chain of parents in the place list reaches
 * the city, or (where that chain is unknown or ends elsewhere) its own label ends in
 * "(Amsterdam)". The city itself is not a place in the city. Without a place list only the
 * label counts.
 */
export function isInAmsterdam(place: { id: string; label: string }, places: Map<string, RijksPlace> | undefined): boolean {
  if (place.id === AMSTERDAM_PLACE_ID) return false;
  if (places) {
    const seen = new Set<string>([place.id]);
    const todo = [place.id];
    while (todo.length > 0 && seen.size <= 64) {
      const known = places.get(todo.pop() as string);
      if (!known) continue;
      for (const parent of known.parents) {
        if (parent === AMSTERDAM_PLACE_ID) return true;
        if (!seen.has(parent)) {
          seen.add(parent);
          todo.push(parent);
        }
      }
    }
  }
  return NAMES_THE_CITY.test(place.label);
}

/**
 * Every place above this one in the place list (its parents, their parents and so on), or
 * undefined when the list loses track on the way up: the place itself, or a place above it, is
 * not in the list, or the parents run in a circle and never reach a place without a parent.
 */
function placesAbove(id: string, places: Map<string, RijksPlace>): Set<string> | undefined {
  const start = places.get(id);
  if (!start) return undefined;
  const above = new Set<string>();
  const todo = [...start.parents];
  let reachedTop = start.parents.length === 0;
  while (todo.length > 0) {
    const next = todo.pop() as string;
    if (above.has(next)) continue;
    const known = places.get(next);
    if (!known || above.size >= 64) return undefined; // the real list is about six levels deep
    above.add(next);
    if (known.parents.length === 0) reachedTop = true;
    todo.push(...known.parents);
  }
  return reachedTop ? above : undefined;
}

/**
 * True when the place list says where a depicted place is, and that is not Amsterdam: the place
 * has a parent, every place above it is in the list, and none of them is the city. Not elsewhere
 * are: the city, a region the city itself lies in (province, country, continent), and the three
 * waters that run through the city. A place the list does not know, or knows without a parent,
 * is not elsewhere either: nobody says where it is. Without a list, or with a list that does not
 * place the city itself, nothing lies elsewhere.
 */
export function liesElsewhere(place: { id: string; label: string }, places: Map<string, RijksPlace> | undefined): boolean {
  if (!places || place.id === AMSTERDAM_PLACE_ID || AMSTERDAM_WATERS.has(place.id) || isInAmsterdam(place, places)) return false;
  const aroundTheCity = placesAbove(AMSTERDAM_PLACE_ID, places);
  if (!aroundTheCity || aroundTheCity.has(place.id)) return false;
  const above = placesAbove(place.id, places);
  return above !== undefined && above.size > 0 && !above.has(AMSTERDAM_PLACE_ID);
}

// --- reading the archive: a gzipped tar with one small file per place

const TAR_BLOCK = 512;
const TAR_MAX_ENTRY = 64 * 1024 * 1024;

/** Hands out exact numbers of bytes from a stream of blocks. */
class ByteReader {
  private chunks: Buffer[] = [];
  private have = 0;
  private ended = false;
  private readonly source: AsyncIterator<Buffer>;

  constructor(source: AsyncIterable<Buffer>) {
    this.source = source[Symbol.asyncIterator]();
  }

  /** The next `n` bytes; fewer when the stream ends first; null when nothing is left. */
  async read(n: number): Promise<Buffer | null> {
    while (this.have < n && !this.ended) {
      const next = await this.source.next();
      if (next.done) {
        this.ended = true;
      } else if (next.value.length > 0) {
        this.chunks.push(next.value);
        this.have += next.value.length;
      }
    }
    if (this.have === 0) return null;
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    const out = all.subarray(0, Math.min(n, all.length));
    const rest = all.subarray(out.length);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.have = rest.length;
    return out;
  }
}

function tarString(block: Buffer, start: number, length: number): string {
  let end = start;
  while (end < start + length && block[end] !== 0) end++;
  return block.toString('utf8', start, end);
}

/** The `path` of a pax header ("<length> path=<name>\n" records). */
function paxPath(data: Buffer): string | undefined {
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(32, at);
    if (space < 0) break;
    const length = Number(data.toString('ascii', at, space));
    if (!Number.isInteger(length) || length <= 0) break;
    const record = data.toString('utf8', space + 1, at + length - 1);
    if (record.startsWith('path=')) return record.slice(5);
    at += length;
  }
  return undefined;
}

/**
 * The plain files of a `.tar.gz`, one at a time, in archive order, read as a stream. Folders,
 * links and other special entries are skipped. Nothing is written to disk. A cut-off archive
 * ends with an error.
 */
export async function* readTarGz(path: string): AsyncGenerator<{ name: string; data: Buffer }> {
  const file = createReadStream(path, { highWaterMark: 1 << 20 });
  const gunzip = createGunzip({ chunkSize: 1 << 20 });
  pipelineCallback(file, gunzip, () => {}); // a read error reaches the reader below through gunzip
  const reader = new ByteReader(gunzip as AsyncIterable<Buffer>);
  let nameForNext: string | undefined;
  try {
    for (;;) {
      const header = await reader.read(TAR_BLOCK);
      if (header === null) break;
      if (header.length < TAR_BLOCK) throw new Error(`${path}: the archive ends inside a header`);
      if (header.every((byte) => byte === 0)) break; // end mark
      const sizeText = tarString(header, 124, 12).trim();
      const size = sizeText === '' ? 0 : parseInt(sizeText, 8);
      if (!/^[0-7]*$/.test(sizeText) || size > TAR_MAX_ENTRY) throw new Error(`${path}: cannot read the size of an entry ("${sizeText}")`);
      let name = tarString(header, 0, 100);
      if (tarString(header, 257, 5) === 'ustar') {
        const prefix = tarString(header, 345, 155);
        if (prefix !== '') name = `${prefix}/${name}`;
      }
      const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
      const padded = Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
      const body = padded > 0 ? await reader.read(padded) : Buffer.alloc(0);
      if (body === null || body.length < padded) throw new Error(`${path}: the archive ends inside ${name}`);
      const data = body.subarray(0, size);
      if (type === 'L') {
        nameForNext = tarString(data, 0, data.length); // long name of the next entry
        continue;
      }
      if (type === 'x') {
        nameForNext = paxPath(data) ?? nameForNext;
        continue;
      }
      if (type === 'g') continue;
      if (type === '0' || type === '7') yield { name: nameForNext ?? name, data };
      nameForNext = undefined;
    }
  } finally {
    gunzip.destroy();
    file.destroy();
  }
}

/** Every place in the archive by its number (the file name). */
export async function buildPlaces(archivePath: string): Promise<Map<string, RijksPlace>> {
  const places = new Map<string, RijksPlace>();
  for await (const entry of readTarGz(archivePath)) {
    const id = entry.name.split('/').pop() ?? '';
    if (!/^\d+$/.test(id)) continue;
    places.set(id, placeFromTriples(id, entry.data.toString('utf8')));
  }
  return places;
}

/** The dated link to the place archive on the saved page about the museum's data archives. */
export function placeArchiveLink(dumpsPage: string): string | undefined {
  return /place\.tar\.gz\s*\[(https:\/\/[^\]\s]+)\]/.exec(dumpsPage)?.[1];
}

/** The place list written by `fetch:rijksmuseum-places`, or undefined when there is none yet. */
export function loadPlaces(path: string = PLACES_JSON): Map<string, RijksPlace> | undefined {
  if (!existsSync(path)) return undefined;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, RijksPlace>;
  return new Map(Object.entries(raw));
}

/**
 * Asks the museum for place records that the archive does not have (places added after it was
 * made), and for their parents, one request per place, each kept in `recordDir`. Returns how
 * many were added to `places`.
 */
export async function resolveMissingPlaces(
  ids: string[],
  places: Map<string, RijksPlace>,
  opts: { recordDir: string; fetchImpl?: typeof fetch; sleepImpl?: (ms: number) => Promise<void> },
): Promise<{ asked: number; added: number; unknown: number }> {
  let asked = 0;
  let added = 0;
  let unknown = 0;
  const todo = unique(ids).filter((id) => /^\d+$/.test(id) && !places.has(id));
  const queued = new Set(todo);
  for (let i = 0; i < todo.length && asked < 20_000; i++) {
    const id = todo[i];
    const cachePath = join(opts.recordDir, `${id}.json`);
    let result: Awaited<ReturnType<typeof politeFetch>>;
    try {
      result = await politeFetch(`https://data.rijksmuseum.nl/${id}`, {
        cachePath,
        accept404: true,
        fetchImpl: opts.fetchImpl,
        sleepImpl: opts.sleepImpl,
      });
    } catch (e) {
      // The record service answers a number it does not know with "400 Bad Request", not 404.
      // That is about this one number: remember it the way a 404 is remembered and go on.
      if (!(e instanceof HttpError && e.status === 400)) throw e;
      await writeFileAtomic(cachePath + '.404', '');
      asked++;
      unknown++;
      continue;
    }
    if (!result.fromCache) asked++;
    let place: RijksPlace | undefined;
    try {
      place = result.status === 404 ? undefined : placeFromLinkedArt(JSON.parse(result.body.toString('utf8')));
    } catch {
      place = undefined;
    }
    if (!place) {
      unknown++;
      continue;
    }
    places.set(id, place);
    added++;
    for (const parent of place.parents) {
      if (/^\d+$/.test(parent) && !places.has(parent) && !queued.has(parent)) {
        queued.add(parent);
        todo.push(parent);
      }
    }
  }
  return { asked, added, unknown };
}

// ---------------------------------------------------------------------------------------------
// Image addresses and pixel sizes

/** The image id in `https://iiif.micr.io/<imageId>/full/max/0/default.jpg`; undefined for any other address. */
export function imageIdOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  return /^https:\/\/iiif\.micr\.io\/([A-Za-z0-9_-]+)\/full\/max\/0\/default\.jpg$/.exec(url)?.[1];
}

const IMAGE_ID = /^[A-Za-z0-9_-]+$/;

/**
 * Pixels of the file `full/max` returns for an image of this native size: the image itself up to
 * 42.25 megapixels, above that the same picture reduced to fit (11001 x 8290 comes back as 7487 x 5642).
 */
export function printSize(width: number, height: number): { width: number; height: number } {
  const pixels = width * height;
  if (pixels <= MAX_PRINT_PIXELS) return { width, height };
  const scale = Math.sqrt(MAX_PRINT_PIXELS / pixels);
  return { width: Math.floor(width * scale), height: Math.floor(height * scale) };
}

/**
 * Native width and height from a saved `<imageId>.json` in the first folder that has a good one.
 * A file is good only when it says it is about this image: on a file system that ignores case
 * two image ids can share one file name.
 */
export function readInfoSize(imageId: string, dirs: string[]): { width: number; height: number } | undefined {
  if (!IMAGE_ID.test(imageId)) return undefined;
  for (const dir of dirs) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(join(dir, `${imageId}.json`), 'utf8'));
    } catch {
      continue;
    }
    if (!isNode(parsed) || parsed.id !== `https://iiif.micr.io/${imageId}`) continue;
    const { width, height } = parsed;
    if (typeof width === 'number' && typeof height === 'number' && Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0) {
      return { width, height };
    }
  }
  return undefined;
}

export interface SizeFetchResult {
  /** Distinct image ids asked for. */
  wanted: number;
  /** Already on disk. */
  cached: number;
  /** Copied from an earlier download. */
  reused: number;
  fetched: number;
  /** The image server does not know the image. */
  missing: number;
  /** Answered, but not with a size. */
  failed: number;
  /** Not asked because the limit of requests was reached. */
  left: number;
}

/**
 * Makes sure there is an `<imageId>.json` in `infoDir` for every image id: from disk, from
 * `reuseDir`, or with one request to the image server. Serial, through politeFetch.
 * A refusal or a rate limit that outlasts the retries ends the run with an error.
 */
export async function fetchSizes(
  imageIds: Iterable<string>,
  opts: {
    infoDir: string;
    reuseDir: string | null;
    maxRequests?: number;
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number) => Promise<void>;
    log?: (text: string) => void;
  },
): Promise<SizeFetchResult> {
  const ids = unique([...imageIds]).filter((id) => IMAGE_ID.test(id));
  const result: SizeFetchResult = { wanted: ids.length, cached: 0, reused: 0, fetched: 0, missing: 0, failed: 0, left: 0 };
  const maxRequests = opts.maxRequests ?? Infinity;
  let requests = 0;
  let done = 0;
  for (const id of ids) {
    done++;
    const path = join(opts.infoDir, `${id}.json`);
    if (readInfoSize(id, [opts.infoDir])) {
      result.cached++;
      continue;
    }
    if (existsSync(path + '.404')) {
      result.missing++;
      continue;
    }
    if (opts.reuseDir !== null && readInfoSize(id, [opts.reuseDir])) {
      await writeFileAtomic(path, await fsp.readFile(join(opts.reuseDir, `${id}.json`)));
      result.reused++;
      continue;
    }
    if (requests >= maxRequests) {
      result.left++;
      continue;
    }
    requests++;
    try {
      const answer = await politeFetch(`https://iiif.micr.io/${id}/info.json`, {
        cachePath: path,
        refresh: true, // a file that is there but unusable is replaced
        accept404: true,
        fetchImpl: opts.fetchImpl,
        sleepImpl: opts.sleepImpl,
      });
      if (answer.status === 404) {
        result.missing++;
      } else if (readInfoSize(id, [opts.infoDir])) {
        result.fetched++;
      } else {
        await fsp.rm(path, { force: true });
        result.failed++;
      }
    } catch (e) {
      // "bad request" and "gone" are about this one image; anything else (refused, limited, down) stops the run
      if (e instanceof HttpError && (e.status === 400 || e.status === 410)) result.failed++;
      else throw e;
    }
    if (opts.log && requests % 250 === 0) {
      opts.log(`sizes: ${done} of ${ids.length} images looked at, ${result.fetched} fetched, ${result.missing} unknown to the server, ${result.failed} failed`);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// From a page record to the common record shape

export interface NormalizeContext {
  /** The museum's place list; without it only labels say whether a place is in Amsterdam. */
  places?: Map<string, RijksPlace>;
  /** Native pixel size of an image, when known. */
  sizes?: (imageId: string) => { width: number; height: number } | undefined;
}

/**
 * Why a record is not kept. `places-elsewhere`: only the word Amsterdam spoke for it, and every
 * place it names as depicted lies somewhere else.
 */
export type DropReason = 'deleted' | 'no-image' | 'not-a-picture' | 'no-amsterdam-evidence' | 'places-elsewhere';

/**
 * A record of this source as it is written to the record file: the fields every source has, plus
 * the museum's object number, written as the museum writes it. The merge step compares it with the
 * object number a Commons file states, to keep one picture from showing twice. Absent when the
 * museum's record has no number.
 */
export type RijksmuseumRecord = ImageRecord & { objectNumber?: string };

export interface NormalizeResult {
  record?: RijksmuseumRecord;
  dropped?: DropReason;
  /** Which signs of Amsterdam the record carries (all false for a deleted record). */
  evidence: { place: boolean; set: boolean; word: boolean };
  /** Set on a kept record that got a hint for the Amstel, the Noordzeekanaal or the Schinkel. */
  water?: true;
}

const PLACEHOLDER_MAKERS = new Set(['anoniem', 'onbekend', 'anonymous', 'unknown']);

const AMSTERDAM_WORD = /(?<![\p{L}\p{N}])amsterdam(se)?(?![\p{L}\p{N}])/giu;
const NEW_BEFORE = /(?:^|[^\p{L}\p{N}])(?:nieuw|new)[\s-]+$/iu;

function findsAmsterdam(text: string | undefined, adjectiveToo: boolean): boolean {
  if (!text) return false;
  for (const m of text.matchAll(AMSTERDAM_WORD)) {
    if (m[1] !== undefined && !adjectiveToo) continue;
    if (!NEW_BEFORE.test(text.slice(0, m.index))) return true;
  }
  return false;
}

/** The whole word Amsterdam or Amsterdamse, not as part of "Nieuw-Amsterdam" or "New Amsterdam". */
export function mentionsAmsterdam(text: string | undefined): boolean {
  return findsAmsterdam(text, true);
}

/**
 * The name of the city itself as a whole word. "Amsterdamse" does not count here: it says where
 * people or things come from ("Amsterdamse schutters bij Ouderkerk"), not where the picture is.
 */
export function namesAmsterdam(text: string | undefined): boolean {
  return findsAmsterdam(text, false);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function wikidataId(uri: string): string | undefined {
  return /^https?:\/\/(?:www\.)?wikidata\.org\/(?:entity|wiki)\/(Q[1-9]\d*)$/.exec(uri)?.[1];
}

function adamlinkHint(uri: string): PlaceHint | undefined {
  const m = /^https?:\/\/(?:www\.)?adamlink\.nl\/(geo\/(street|building)\/.+)$/.exec(uri);
  if (!m) return undefined;
  const normalised = `https://adamlink.nl/${m[1]}`;
  return m[2] === 'street' ? { type: 'adamlink-street', uri: normalised } : { type: 'adamlink-building', uri: normalised };
}

/**
 * The depicted places of a record that are one of the three waters and count as Amsterdam on
 * this record. Three things must hold.
 *
 * The record is in the Atlas Amsterdam set, or its title names the city. Without one of the two
 * the picture may as well show the Amstel at Ouderkerk or the canal at IJmuiden, also when the
 * description has the word Amsterdam somewhere.
 *
 * The record names no more exact place in the city. A water is the least exact place there is,
 * and the placement step ranks a link to an area above a street or building that it reads from
 * a place label: next to "Weesperzijde" or "Muiderpoort" the water would pull the picture off
 * that street or gate.
 *
 * The other depicted places do not point away from the city: there is none, or the city itself
 * is one of them. The Atlas set also holds the villages around the city ("Gezicht op Uithoorn"
 * names Uithoorn and the Amstel, "Stoomveerpont bij Velsen" names Velsen and the canal): there
 * the water is the stretch at that village. A place the place list does not know (a church in
 * Ouderkerk, the North Sea) says as little for the city.
 */
function watersAtAmsterdam(r: EdmRecord, places: Map<string, RijksPlace> | undefined): EdmRecord['places'] {
  if (!r.sets.includes(ATLAS_SET) && !namesAmsterdam(r.title)) return [];
  const waters = r.places.filter((p) => AMSTERDAM_WATERS.has(p.id) && !isInAmsterdam(p, places));
  const others = r.places.filter((p) => !waters.includes(p));
  if (others.some((p) => isInAmsterdam(p, places))) return [];
  if (others.length > 0 && !others.some((p) => p.id === AMSTERDAM_PLACE_ID)) return [];
  return waters;
}

/**
 * The depicted places of a record that lie in Amsterdam (never the city itself): the places
 * that the place list or their own label puts in the city, or else the three waters where they
 * count.
 */
export function placesInAmsterdam(r: EdmRecord, places: Map<string, RijksPlace> | undefined): EdmRecord['places'] {
  return [...r.places.filter((p) => isInAmsterdam(p, places)), ...watersAtAmsterdam(r, places)];
}

function placeHintsOf(r: EdmRecord, title: string, ctx: NormalizeContext): PlaceHint[] {
  const hints: PlaceHint[] = [];
  const seen = new Set<string>();
  const add = (hint: PlaceHint): void => {
    const key = JSON.stringify(hint);
    if (!seen.has(key)) {
      seen.add(key);
      hints.push(hint);
    }
  };

  for (const place of placesInAmsterdam(r, ctx.places)) {
    const water = AMSTERDAM_WATERS.get(place.id);
    const label = oneLine((place.label || water?.name || '').replace(NAMES_THE_CITY, ''));
    // A water gets its Wikidata item as a link, like any place that has one in the museum's
    // record: an item that is no street and no building is how an area reaches the placement step.
    const links = unique([...place.sameAs, ...(ctx.places?.get(place.id)?.sameAs ?? []), ...(water ? [`http://www.wikidata.org/entity/${water.qid}`] : [])]);
    for (const link of links) {
      const qid = wikidataId(link);
      if (qid !== undefined) add(label !== '' ? { type: 'wikidata', qid, label } : { type: 'wikidata', qid });
    }
    for (const link of links) {
      const hint = adamlinkHint(link);
      if (hint) add(hint);
    }
    if (label !== '') add({ type: 'text', field: 'place-label', text: label });
  }
  if (title !== '') add({ type: 'text', field: 'title', text: title });
  return hints;
}

/** Applies the keep rule and, for a kept record, builds the common record. */
export function normalizeRecord(r: EdmRecord, ctx: NormalizeContext): NormalizeResult {
  if (r.deleted) return { dropped: 'deleted', evidence: { place: false, set: false, word: false } };

  const evidence = {
    place: placesInAmsterdam(r, ctx.places).length > 0,
    set: r.sets.includes(ATLAS_SET),
    word: mentionsAmsterdam(r.title) || mentionsAmsterdam(r.description),
  };
  const imageId = imageIdOf(r.imageUrl);
  if (imageId === undefined) return { dropped: 'no-image', evidence };
  // With the title: a text sheet that also carries a picture type becomes `other` (see rules/kind.ts).
  const kind = kindFromRijksTypes(r.typeLabels, r.title);
  if (kind === null) return { dropped: 'not-a-picture', evidence };
  if (!evidence.place && !evidence.set && !evidence.word) return { dropped: 'no-amsterdam-evidence', evidence };
  // Only the word Amsterdam speaks for this record. When it says what it shows, and all of that
  // lies somewhere else (Batavia, Vlissingen, the Mauritshuis), the word is about something
  // else: a ship of the Amsterdam chamber, a book printed in Amsterdam, a painting of its mayors.
  if (!evidence.place && !evidence.set && r.places.length > 0 && r.places.every((p) => liesElsewhere(p, ctx.places))) {
    return { dropped: 'places-elsewhere', evidence };
  }

  const sourceId = numberOf(r.id).split('/').pop() ?? '';
  const objectNumber = typeof r.objectNumber === 'string' ? oneLine(r.objectNumber) : '';
  const title = oneLine(r.title) || r.objectNumber;
  const description = r.description === undefined ? '' : oneLine(r.description);
  const makers = r.makers.filter((m) => !PLACEHOLDER_MAKERS.has(m.label.trim().toLowerCase()));
  const deaths = makers.map((m) => m.death).filter((d): d is number => d !== undefined);
  const years = yearsFromRijksDate(r.dateTexts);
  const rightsRaw = r.rights ?? '';
  const licenseShort = rightsRaw === PUBLIC_DOMAIN_MARK ? 'Public domain' : rightsRaw === CC0 ? 'CC0' : rightsRaw === IN_COPYRIGHT ? 'In copyright' : undefined;
  const size = ctx.sizes?.(imageId);
  const print = size ? printSize(size.width, size.height) : undefined;

  const record: RijksmuseumRecord = {
    id: `rijksmuseum:${sourceId}`,
    source: 'rijksmuseum',
    sourceId,
    ...(objectNumber !== '' ? { objectNumber } : {}),
    kind,
    title,
    ...(description !== '' ? { description } : {}),
    makers: unique(makers.map((m) => oneLine(m.label))),
    ...(deaths.length > 0 ? { makerDeathYear: Math.max(...deaths) } : {}),
    ...(years.yearFrom !== undefined ? { yearFrom: years.yearFrom } : {}),
    ...(years.yearTo !== undefined ? { yearTo: years.yearTo } : {}),
    ...(r.dateTexts.length > 0 ? { dateText: r.dateTexts.join('; ') } : {}),
    rightsRaw,
    rightsOpen: rightsRaw === PUBLIC_DOMAIN_MARK || rightsRaw === CC0,
    ...(licenseShort !== undefined ? { licenseShort } : {}),
    credit: r.creditLine ? `Rijksmuseum, ${oneLine(r.creditLine)}` : 'Rijksmuseum',
    recordUrl: `https://id.rijksmuseum.nl/${sourceId}`,
    thumbUrl: `https://iiif.micr.io/${imageId}/full/400,/0/default.jpg`,
    printUrl: `https://iiif.micr.io/${imageId}/full/max/0/default.jpg`,
    ...(print ? { width: print.width, height: print.height } : {}),
    placeHints: placeHintsOf(r, title, ctx),
  };
  return watersAtAmsterdam(r, ctx.places).length > 0 ? { record, evidence, water: true } : { record, evidence };
}

// ---------------------------------------------------------------------------------------------
// Street and building links from the Adamlink copy of the museum's records

/**
 * A museum record as the Adamlink copy has it, with the streets and buildings volunteers linked
 * it to. That copy names a record by an older address (a handle) and has no object number, and
 * the harvested pages do not carry the handle: the two can only be brought together by title and year.
 */
export interface RmaRecord {
  handle: string;
  titles: string[];
  yearFrom?: number;
  yearTo?: number;
  /** Adamlink street and building addresses. */
  links: string[];
}

export interface RmaCandidate { id: string; title: string; yearFrom?: number; yearTo?: number }

export interface RmaMatchStats {
  /** Museum records whose title is the title of a linked record. */
  sameTitle: number;
  matched: number;
  /** Same title, but the years do not fit. */
  yearsDiffer: number;
  /** Linked records with this title and these years point at different places. */
  ambiguous: number;
  /** More museum records with this title and these years than linked records: no telling which one was meant. */
  tooMany: number;
}

function titleKey(title: string): string {
  return title.toLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim();
}

/** Titles of the linked records, in the form titles are compared in. */
export function rmaTitleKeys(rma: RmaRecord[]): Set<string> {
  const keys = new Set<string>();
  for (const record of rma) for (const title of record.titles) keys.add(titleKey(title));
  keys.delete('');
  return keys;
}

/**
 * Gives museum records the street and building links of the Adamlink copy. A record gets links
 * when a linked record has the same title (case and punctuation aside), its years lie inside
 * the record's years, all linked records that fit point at the same places, and there are not
 * more museum records with that title and those links than linked records. `candidates` must be
 * every live museum record that was read, kept or not, or the last test counts too few.
 */
export function matchRmaRecords(candidates: RmaCandidate[], rma: RmaRecord[]): { links: Map<string, string[]>; stats: RmaMatchStats } {
  const byTitle = new Map<string, RmaRecord[]>();
  for (const record of rma) {
    for (const key of new Set(record.titles.map(titleKey))) {
      if (key === '') continue;
      const list = byTitle.get(key);
      if (list) list.push(record);
      else byTitle.set(key, [record]);
    }
  }

  const stats: RmaMatchStats = { sameTitle: 0, matched: 0, yearsDiffer: 0, ambiguous: 0, tooMany: 0 };
  const groups = new Map<string, { ids: string[]; handles: Set<string>; links: string[] }>();
  for (const candidate of candidates) {
    const key = titleKey(candidate.title);
    const sameTitle = byTitle.get(key);
    if (!sameTitle) continue;
    stats.sameTitle++;
    const { yearFrom, yearTo } = candidate;
    const fits =
      yearFrom === undefined || yearTo === undefined
        ? []
        : sameTitle.filter((r) => r.yearFrom !== undefined && r.yearTo !== undefined && yearFrom <= r.yearFrom && r.yearTo <= yearTo);
    if (fits.length === 0) {
      stats.yearsDiffer++;
      continue;
    }
    const linkKeys = new Set(fits.map((r) => [...new Set(r.links)].sort().join(' ')));
    if (linkKeys.size !== 1) {
      stats.ambiguous++;
      continue;
    }
    const groupKey = `${key}\n${[...linkKeys][0]}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = { ids: [], handles: new Set(), links: unique(fits[0].links) };
      groups.set(groupKey, group);
    }
    group.ids.push(candidate.id);
    for (const r of fits) group.handles.add(r.handle);
  }

  const links = new Map<string, string[]>();
  for (const group of groups.values()) {
    if (group.ids.length > group.handles.size) {
      stats.tooMany += group.ids.length;
      continue;
    }
    for (const id of group.ids) links.set(id, group.links);
    stats.matched += group.ids.length;
  }
  return { links, stats };
}

/** The list the Adamlink stage writes; entries that are not of the expected shape are left out. */
export function parseRmaRecords(value: unknown): RmaRecord[] {
  const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === 'string');
  const year = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);
  const records: RmaRecord[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    if (!isNode(entry) || typeof entry.handle !== 'string') continue;
    const links = strings(entry.links).filter((link) => adamlinkHint(link) !== undefined);
    const titles = strings(entry.titles);
    if (links.length === 0 || titles.length === 0) continue;
    const record: RmaRecord = { handle: entry.handle, titles, links };
    const yearFrom = year(entry.yearFrom);
    const yearTo = year(entry.yearTo);
    if (yearFrom !== undefined) record.yearFrom = yearFrom;
    if (yearTo !== undefined) record.yearTo = yearTo;
    records.push(record);
  }
  return records;
}

/** Puts street and building links in front of the title hint of a record. */
function addLinkHints(record: ImageRecord, links: string[]): void {
  const have = new Set(record.placeHints.map((h) => JSON.stringify(h)));
  const added: PlaceHint[] = [];
  for (const link of links) {
    const hint = adamlinkHint(link);
    if (hint && !have.has(JSON.stringify(hint))) {
      have.add(JSON.stringify(hint));
      added.push(hint);
    }
  }
  const titleAt = record.placeHints.findIndex((h) => h.type === 'text' && h.field === 'title');
  record.placeHints.splice(titleAt < 0 ? record.placeHints.length : titleAt, 0, ...added);
}

// ---------------------------------------------------------------------------------------------
// Harvest (OAI-PMH pages on disk)

/** What `state.json` in a harvest folder holds. */
export interface OaiState {
  /** Address of the next request, null when the harvest is done. */
  next: string | null;
  /** Number of complete pages on disk: p00001 up to this number. */
  pages: number;
  done: boolean;
}

function pagePath(dir: string, n: number): string {
  return join(dir, `p${String(n).padStart(5, '0')}.xml.gz`);
}

function readOaiState(dir: string): OaiState | undefined {
  const path = join(dir, 'state.json');
  if (!existsSync(path)) return undefined;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<OaiState>;
  if (typeof raw.pages !== 'number' || !Number.isInteger(raw.pages) || raw.pages < 0) throw new Error(`${path}: "pages" is not a whole number`);
  return { next: typeof raw.next === 'string' ? raw.next : null, pages: raw.pages, done: raw.done === true };
}

/**
 * Fetches pages until the last one, or until `maxPages` pages were added in this call. Each page
 * is saved gzip-compressed and whole before `state.json` moves on, so a run that stops anywhere
 * goes on at the same request next time: no gap, no page twice. Same layout as the pages already
 * on disk. One request at a time, through politeFetch.
 */
export async function harvestOai(
  dir: string,
  opts: { set?: string; maxPages?: number; fetchImpl?: typeof fetch; sleepImpl?: (ms: number) => Promise<void>; log?: (text: string) => void } = {},
): Promise<OaiState> {
  const first = `${OAI_BASE}?verb=ListRecords&metadataPrefix=edm${opts.set ? `&set=${encodeURIComponent(opts.set)}` : ''}`;
  let state: OaiState = readOaiState(dir) ?? { next: first, pages: 0, done: false };
  let added = 0;
  while (state.next !== null && !state.done && added < (opts.maxPages ?? Infinity)) {
    const answer = await politeFetch(state.next, { fetchImpl: opts.fetchImpl, sleepImpl: opts.sleepImpl });
    const xml = answer.body.toString('utf8');
    const error = /<error\b[^>]*code="([^"]*)"[^>]*>([^<]*)/.exec(xml);
    if (error && !xml.includes('<record>')) throw new Error(`OAI-PMH error ${error[1]}: ${decodeXml(error[2]).trim()} (${state.next})`);
    if (!/<\/OAI-PMH>\s*$/.test(xml)) throw new Error(`the answer is not complete (${xml.length} characters, no closing tag): ${state.next}`);

    const n = state.pages + 1;
    await writeFileAtomic(pagePath(dir, n), gzipSync(answer.body, { level: 6 }));
    const token = resumptionTokenOf(xml);
    // a request with a token must carry no other parameter than the verb
    state = token === undefined ? { next: null, pages: n, done: true } : { next: `${OAI_BASE}?verb=ListRecords&resumptionToken=${encodeURIComponent(token)}`, pages: n, done: false };
    await writeFileAtomic(join(dir, 'state.json'), JSON.stringify(state));
    added++;
    if (opts.log && n % 50 === 0) opts.log(`${dir}: page ${n}`);
  }
  return state;
}

/**
 * The pages of a harvest folder that are complete: p00001 up to the number in `state.json`.
 * A harvest that is still running may have a higher page half written; that one is not listed.
 */
export function completePages(dir: string): string[] {
  const state = readOaiState(dir);
  if (!state) return [];
  const pages: string[] = [];
  for (let n = 1; n <= state.pages; n++) {
    const path = pagePath(dir, n);
    if (!existsSync(path)) throw new Error(`${path} is missing although state.json counts ${state.pages} pages`);
    pages.push(path);
  }
  return pages;
}

// ---------------------------------------------------------------------------------------------
// Normalize: all pages on disk -> records + counts

export interface Counts {
  records: number;
  deleted: number;
  live: number;
  /** Live records with an image on the image server. */
  withImage: number;
  /** With an image and the public domain mark. */
  withImagePublicDomain: number;
  /** With an image and CC0. Open, like the mark. */
  withImageCc0: number;
  withImageInCopyright: number;
  /** With an image and no rights statement, or one that is not known. */
  withImageOtherRights: number;
  /** Every rights value met on a live record with an image ('' = none), with its count. */
  rightsValues: Record<string, number>;
  /** Live records with an image and the public-domain mark, before any other filter. */
  publicDomainImages: {
    withDepictedPlace: number;
    /** A depicted place other than the city record, wherever it lies. */
    withPlaceOtherThanCity: number;
    onlyTheCity: number;
    /** A depicted place in Amsterdam, the city itself counted. */
    withPlaceInAmsterdam: number;
    /** A depicted place in Amsterdam that is more specific than the city. */
    withSpecificPlace: number;
  };
  noImage: number;
  /** With an image, but no type that says picture (text sheets, medals, cups ...). */
  notAPicture: number;
  /** Type labels of those, the 40 most frequent combinations. */
  notAPictureTypes: Record<string, number>;
  noAmsterdamEvidence: number;
  /** Only the word Amsterdam spoke for the record, and every depicted place it names lies elsewhere. */
  placesElsewhere: number;
  kept: number;
  /** Kept and open: the public domain mark or CC0. */
  keptOpen: number;
  /** Of those, the ones with CC0. */
  keptCc0: number;
  keptByKind: Record<string, number>;
  keptOpenByKind: Record<string, number>;
  keptDated: number;
  /** A depicted place in Amsterdam, the city itself counted. */
  keptWithPlaceInAmsterdam: number;
  /** A depicted place in Amsterdam that is more specific than the city. */
  keptWithSpecificPlace: number;
  /** A record can carry several signs. */
  keptByEvidence: { place: number; set: number; word: number };
  keptOnlyByWord: number;
  /** Kept with a hint for the Amstel, the Noordzeekanaal or the Schinkel (they are counted under `place` too). */
  keptWithWater: number;
  keptWithSize: number;
  keptDistinctImages: number;
  keptOpenDistinctImages: number;
}

export interface NormalizeStats {
  /** Per folder the pages that were read; `done` only when the harvest was finished with exactly those pages. */
  harvests: { dir: string; pages: number; done: boolean }[];
  /** Pages read. */
  pages: number;
  /** Records met again in a later page or folder (counted once, the first one kept). */
  duplicates: number;
  placeList: boolean;
  all: Counts;
  /** The same counts for the records in the Atlas Amsterdam set. */
  atlasSet: Counts;
  /** Depicted places of kept records, the city left out. */
  depictedPlaces: {
    distinct: number;
    inAmsterdamByParents: number;
    inAmsterdamByLabelOnly: number;
    elsewhere: number;
    /** The Amstel, the Noordzeekanaal and the Schinkel: under the province in the place list, counted for Amsterdam on some records only. */
    waters: number;
    /** Not in the place list and no city in the label: their parent is not known. */
    unknown: number;
    usesOfUnknown: number;
  };
  /** Street and building links from the Adamlink copy, brought in by title and year. Absent without that list. */
  adamlinkLinks?: RmaMatchStats & { listed: number; keptWithLink: number };
  /** The unknown ones, for `fetch:rijksmuseum-places --missing`. */
  unknownPlaces: Record<string, { label: string; uses: number }>;
}

function newCounts(): Counts {
  return {
    records: 0,
    deleted: 0,
    live: 0,
    withImage: 0,
    withImagePublicDomain: 0,
    withImageCc0: 0,
    withImageInCopyright: 0,
    withImageOtherRights: 0,
    rightsValues: {},
    publicDomainImages: { withDepictedPlace: 0, withPlaceOtherThanCity: 0, onlyTheCity: 0, withPlaceInAmsterdam: 0, withSpecificPlace: 0 },
    noImage: 0,
    notAPicture: 0,
    notAPictureTypes: {},
    noAmsterdamEvidence: 0,
    placesElsewhere: 0,
    kept: 0,
    keptOpen: 0,
    keptCc0: 0,
    keptByKind: {},
    keptOpenByKind: {},
    keptDated: 0,
    keptWithPlaceInAmsterdam: 0,
    keptWithSpecificPlace: 0,
    keptByEvidence: { place: 0, set: 0, word: 0 },
    keptOnlyByWord: 0,
    keptWithWater: 0,
    keptWithSize: 0,
    keptDistinctImages: 0,
    keptOpenDistinctImages: 0,
  };
}

interface Tally { counts: Counts; images: Set<string>; openImages: Set<string> }

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

function tally(t: Tally, r: EdmRecord, result: NormalizeResult): void {
  const c = t.counts;
  c.records++;
  if (r.deleted) {
    c.deleted++;
    return;
  }
  c.live++;
  const imageId = imageIdOf(r.imageUrl);
  const hasCity = r.places.some((p) => p.id === AMSTERDAM_PLACE_ID);
  const hasOther = r.places.some((p) => p.id !== AMSTERDAM_PLACE_ID);
  if (imageId === undefined) {
    c.noImage++;
  } else {
    c.withImage++;
    bump(c.rightsValues, r.rights ?? '');
    if (r.rights === PUBLIC_DOMAIN_MARK) {
      c.withImagePublicDomain++;
      const p = c.publicDomainImages;
      if (r.places.length > 0) p.withDepictedPlace++;
      if (hasOther) p.withPlaceOtherThanCity++;
      if (hasCity && !hasOther) p.onlyTheCity++;
      if (hasCity || result.evidence.place) p.withPlaceInAmsterdam++;
      if (result.evidence.place) p.withSpecificPlace++;
    } else if (r.rights === CC0) {
      c.withImageCc0++;
    } else if (r.rights === IN_COPYRIGHT) {
      c.withImageInCopyright++;
    } else {
      c.withImageOtherRights++;
    }
  }
  if (result.dropped === 'not-a-picture') {
    c.notAPicture++;
    bump(c.notAPictureTypes, r.typeLabels.join(' + ') || '(no type)');
  }
  if (result.dropped === 'no-amsterdam-evidence') c.noAmsterdamEvidence++;
  if (result.dropped === 'places-elsewhere') c.placesElsewhere++;
  const record = result.record;
  if (!record || imageId === undefined) return;
  c.kept++;
  bump(c.keptByKind, record.kind);
  t.images.add(imageId);
  if (record.rightsOpen) {
    c.keptOpen++;
    if (record.rightsRaw === CC0) c.keptCc0++;
    bump(c.keptOpenByKind, record.kind);
    t.openImages.add(imageId);
  }
  if (record.yearFrom !== undefined || record.yearTo !== undefined) c.keptDated++;
  if (hasCity || result.evidence.place) c.keptWithPlaceInAmsterdam++;
  if (result.evidence.place) c.keptWithSpecificPlace++;
  if (result.evidence.place) c.keptByEvidence.place++;
  if (result.evidence.set) c.keptByEvidence.set++;
  if (result.evidence.word) c.keptByEvidence.word++;
  if (result.evidence.word && !result.evidence.place && !result.evidence.set) c.keptOnlyByWord++;
  if (result.water) c.keptWithWater++;
  if (record.width !== undefined && record.height !== undefined) c.keptWithSize++;
}

/** Every record of the complete pages of the folders, each id once (the first one met). */
async function* walkHarvests(
  dirs: string[],
  seen: { pages: number; duplicates: number; harvests?: { dir: string; pages: number; done: boolean }[] },
  log?: (text: string) => void,
): AsyncGenerator<EdmRecord> {
  const ids = new Set<string>();
  for (const dir of dirs) {
    // a mistyped folder name must not pass for a harvest without pages
    if (!existsSync(join(dir, 'state.json'))) throw new Error(`${dir} is not a harvest folder: it has no state.json`);
    const pages = completePages(dir);
    // What is read is fixed here. A harvest that is still running moves on meanwhile: it counts
    // as done only when it was done with exactly these pages.
    const state = readOaiState(dir);
    seen.harvests?.push({ dir, pages: pages.length, done: state?.done === true && state.pages === pages.length });
    for (const [i, path] of pages.entries()) {
      let records: EdmRecord[];
      try {
        records = parseOaiPage(gunzipSync(await fsp.readFile(path)).toString('utf8'));
      } catch (e) {
        throw new Error(`${path}: ${(e as Error).message}`, { cause: e });
      }
      seen.pages++;
      for (const record of records) {
        if (ids.has(record.id)) {
          seen.duplicates++;
          continue;
        }
        ids.add(record.id);
        yield record;
      }
      if (log && (i + 1) % 250 === 0) log(`${dir}: ${i + 1} of ${pages.length} pages read`);
    }
  }
}

/**
 * The images a pixel size is wanted for: those of the kept records that are open (public domain
 * mark or CC0) in the complete pages of the folders, each image id once. Images of records that
 * are not open are left out: they are never printed, so their size is never asked for.
 */
export async function imageIdsToSize(dirs: string[], ctx: NormalizeContext, log?: (text: string) => void): Promise<Set<string>> {
  const imageIds = new Set<string>();
  for await (const r of walkHarvests(dirs, { pages: 0, duplicates: 0 }, log)) {
    const record = normalizeRecord(r, ctx).record;
    const imageId = record?.rightsOpen ? imageIdOf(record.printUrl) : undefined;
    if (imageId !== undefined) imageIds.add(imageId);
  }
  return imageIds;
}

/**
 * Reads the complete pages of the harvest folders, writes the kept records to `out` (replacing
 * it only when everything was read) and returns the counts.
 */
export async function normalizeHarvests(o: {
  dirs: string[];
  out: string;
  ctx: NormalizeContext;
  /** The linked records of the Adamlink copy, when there are any. */
  rma?: RmaRecord[];
  log?: (text: string) => void;
}): Promise<NormalizeStats> {
  const all: Tally = { counts: newCounts(), images: new Set(), openImages: new Set() };
  const atlas: Tally = { counts: newCounts(), images: new Set(), openImages: new Set() };
  const seen = { pages: 0, duplicates: 0, harvests: [] as NormalizeStats['harvests'] };
  const placeUse = new Map<string, { label: string; uses: number; where: 'parents' | 'label' | 'water' | 'elsewhere' | 'unknown' }>();
  const kept: { id: string; record: ImageRecord }[] = [];
  const linkedTitles = o.rma ? rmaTitleKeys(o.rma) : undefined;
  const candidates: RmaCandidate[] = [];

  for await (const r of walkHarvests(o.dirs, seen, o.log)) {
    const result = normalizeRecord(r, o.ctx);
    tally(all, r, result);
    if (r.sets.includes(ATLAS_SET)) tally(atlas, r, result);
    if (!r.deleted && linkedTitles?.has(titleKey(r.title))) candidates.push({ id: r.id, title: r.title, ...yearsFromRijksDate(r.dateTexts) });
    if (!result.record) continue;
    kept.push({ id: r.id, record: result.record });
    for (const place of r.places) {
      if (place.id === AMSTERDAM_PLACE_ID) continue;
      const use = placeUse.get(place.id);
      if (use) {
        use.uses++;
        continue;
      }
      const byParents = isInAmsterdam({ id: place.id, label: '' }, o.ctx.places);
      const where = byParents
        ? 'parents'
        : NAMES_THE_CITY.test(place.label)
          ? 'label'
          : AMSTERDAM_WATERS.has(place.id)
            ? 'water'
            : o.ctx.places?.has(place.id)
              ? 'elsewhere'
              : 'unknown';
      placeUse.set(place.id, { label: place.label, uses: 1, where });
    }
  }

  // nothing was read: writing now would replace the records of an earlier run with an empty file
  if (seen.pages === 0) throw new Error(`no complete page in ${o.dirs.join(', ')}: nothing to normalize`);

  let adamlinkLinks: NormalizeStats['adamlinkLinks'];
  if (o.rma) {
    const matched = matchRmaRecords(candidates, o.rma);
    let keptWithLink = 0;
    for (const { id, record } of kept) {
      const links = matched.links.get(id);
      if (!links) continue;
      addLinkHints(record, links);
      keptWithLink++;
    }
    adamlinkLinks = { listed: o.rma.length, ...matched.stats, keptWithLink };
  }

  const writer = openJsonlWriter(o.out);
  for (const { record } of kept) await writer.write(record);
  await writer.close();

  for (const t of [all, atlas]) {
    t.counts.keptDistinctImages = t.images.size;
    t.counts.keptOpenDistinctImages = t.openImages.size;
    t.counts.notAPictureTypes = Object.fromEntries(Object.entries(t.counts.notAPictureTypes).sort((a, b) => b[1] - a[1]).slice(0, 40));
  }
  const uses = [...placeUse.entries()];
  const unknown = uses.filter(([, u]) => u.where === 'unknown').sort((a, b) => b[1].uses - a[1].uses);
  return {
    harvests: seen.harvests,
    pages: seen.pages,
    duplicates: seen.duplicates,
    placeList: o.ctx.places !== undefined,
    all: all.counts,
    atlasSet: atlas.counts,
    depictedPlaces: {
      distinct: uses.length,
      inAmsterdamByParents: uses.filter(([, u]) => u.where === 'parents').length,
      inAmsterdamByLabelOnly: uses.filter(([, u]) => u.where === 'label').length,
      elsewhere: uses.filter(([, u]) => u.where === 'elsewhere').length,
      waters: uses.filter(([, u]) => u.where === 'water').length,
      unknown: unknown.length,
      usesOfUnknown: unknown.reduce((sum, [, u]) => sum + u.uses, 0),
    },
    ...(adamlinkLinks ? { adamlinkLinks } : {}),
    unknownPlaces: Object.fromEntries(unknown.map(([id, u]) => [id, { label: u.label, uses: u.uses }])),
  };
}

// ---------------------------------------------------------------------------------------------
// Stages

/** Harvest folders to read: the ones named, or every folder under oai/ that has a state file. */
function harvestDirs(names: string[]): string[] {
  if (names.length > 0) {
    for (const name of names) {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`"${name}" is not a harvest name`);
    }
    return names.map((name) => join(OAI_DIR, name));
  }
  if (!existsSync(OAI_DIR)) return [];
  return readdirSync(OAI_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(OAI_DIR, entry.name, 'state.json')))
    .map((entry) => join(OAI_DIR, entry.name))
    .sort();
}

function loadContext(): NormalizeContext {
  const places = loadPlaces();
  if (!places) note(`no place list (${PLACES_JSON}): only labels say whether a place is in Amsterdam; run fetch:rijksmuseum-places`);
  return { places, sizes: (imageId) => readInfoSize(imageId, [INFO_DIR, SCOUT_INFO_DIR]) };
}

function loadRmaRecords(): RmaRecord[] | undefined {
  if (!existsSync(RMA_RECORDS_JSON)) {
    note(`no ${RMA_RECORDS_JSON} yet: no street and building links from the Adamlink copy`);
    return undefined;
  }
  return parseRmaRecords(JSON.parse(readFileSync(RMA_RECORDS_JSON, 'utf8')));
}

function splitArgs(args: string[]): { names: string[]; flags: Map<string, string> } {
  const names: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const [name, inline] = args[i].slice(2).split('=', 2);
      const takesValue = name === 'max';
      flags.set(name, inline ?? (takesValue ? (args[++i] ?? '') : ''));
    } else {
      names.push(args[i]);
    }
  }
  return { names, flags };
}

async function stageOai(args: string[]): Promise<void> {
  const { names, flags } = splitArgs(args);
  const [name, set] = names;
  if (name === undefined || !/^[A-Za-z0-9._-]+$/.test(name) || (set !== undefined && !/^\d+$/.test(set))) {
    throw new Error('usage: fetch:rijksmuseum-oai <name> [set number] [--max pages]   e.g. "atlas-edm 261184" or "all-edm"');
  }
  const max = flags.has('max') ? Number(flags.get('max')) : undefined;
  if (max !== undefined && !(Number.isInteger(max) && max > 0)) throw new Error('--max wants a whole number of pages');
  const state = await harvestOai(join(OAI_DIR, name), { set, maxPages: max, log: note });
  note(`${name}: ${state.pages} pages on disk, ${state.done ? 'done' : 'not done yet'}`);
}

async function stagePlaces(args: string[]): Promise<void> {
  const { names, flags } = splitArgs(args);
  if (!existsSync(PLACE_ARCHIVE)) {
    const url = names.find((a) => a.startsWith('https://')) ?? (existsSync(DUMPS_PAGE) ? placeArchiveLink(readFileSync(DUMPS_PAGE, 'utf8')) : undefined);
    if (url === undefined) {
      throw new Error(`no link to the place archive: ${DUMPS_PAGE} is missing or has none; pass the link as an argument`);
    }
    try {
      await politeFetch(url, { cachePath: PLACE_ARCHIVE });
    } catch (e) {
      throw new Error(
        `the place archive could not be downloaded (${(e as Error).message}). normalize:rijksmuseum still runs: without a place list it goes by labels only.`,
        { cause: e },
      );
    }
  }
  const places = await buildPlaces(PLACE_ARCHIVE);
  const inArchive = places.size;

  // place records asked one by one on an earlier run (places newer than the archive)
  if (existsSync(PLACE_RECORD_DIR)) {
    for (const file of readdirSync(PLACE_RECORD_DIR)) {
      const id = /^(\d+)\.json$/.exec(file)?.[1];
      if (id === undefined || places.has(id)) continue;
      try {
        const place = placeFromLinkedArt(JSON.parse(readFileSync(join(PLACE_RECORD_DIR, file), 'utf8')));
        if (place) places.set(id, place);
      } catch {
        // not a place record: left out
      }
    }
  }
  if (flags.has('missing')) {
    if (!existsSync(STATS_JSON)) throw new Error(`--missing needs ${STATS_JSON}: run normalize:rijksmuseum first`);
    const stats = JSON.parse(readFileSync(STATS_JSON, 'utf8')) as NormalizeStats;
    const result = await resolveMissingPlaces(Object.keys(stats.unknownPlaces ?? {}), places, { recordDir: PLACE_RECORD_DIR });
    note(`places not in the archive: ${result.asked} asked, ${result.added} added, ${result.unknown} without a place record`);
  }

  await writeFileAtomic(PLACES_JSON, JSON.stringify(Object.fromEntries(places)));
  let inAmsterdam = 0;
  let withWikidata = 0;
  let withAdamlink = 0;
  let withPoint = 0;
  for (const [id, place] of places) {
    if (!isInAmsterdam({ id, label: '' }, places)) continue;
    inAmsterdam++;
    if (place.sameAs.some((s) => wikidataId(s) !== undefined)) withWikidata++;
    if (place.sameAs.some((s) => adamlinkHint(s) !== undefined)) withAdamlink++;
    if (place.point) withPoint++;
  }
  note(
    `places: ${places.size} (${inArchive} from the archive), with a parent ${[...places.values()].filter((p) => p.parents.length > 0).length}, ` +
      `in Amsterdam ${inAmsterdam} (with a Wikidata link ${withWikidata}, an Adamlink link ${withAdamlink}, a point ${withPoint}) -> ${PLACES_JSON}`,
  );
}

async function stageSizes(args: string[]): Promise<void> {
  const { names, flags } = splitArgs(args);
  const max = flags.has('max') ? Number(flags.get('max')) : undefined;
  if (max !== undefined && !(Number.isInteger(max) && max >= 0)) throw new Error('--max wants a whole number of requests');
  const imageIds = await imageIdsToSize(harvestDirs(names), { places: loadPlaces() }, note);
  note(`sizes: ${imageIds.size} distinct images of kept open records`);
  const result = await fetchSizes(imageIds, { infoDir: INFO_DIR, reuseDir: SCOUT_INFO_DIR, maxRequests: max, log: note });
  note(`sizes: ${JSON.stringify(result)}`);
}

async function stageNormalize(args: string[]): Promise<void> {
  const dirs = harvestDirs(splitArgs(args).names);
  if (dirs.length === 0) throw new Error(`no harvest folder with a state.json under ${OAI_DIR}`);
  const stats = await normalizeHarvests({ dirs, out: RECORDS_OUT, ctx: loadContext(), rma: loadRmaRecords(), log: note });
  await writeFileAtomic(STATS_JSON, JSON.stringify(stats, null, 1));
  const brief = (c: Counts): Omit<Counts, 'notAPictureTypes'> => {
    const { notAPictureTypes: _types, ...rest } = c;
    return rest;
  };
  const { unknownPlaces: _unknownPlaces, ...summary } = stats;
  console.log(JSON.stringify({ ...summary, all: brief(stats.all), atlasSet: brief(stats.atlasSet) }, null, 1));
  note(`${stats.all.kept} records -> ${RECORDS_OUT}; counts -> ${STATS_JSON}`);
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  'fetch:rijksmuseum-oai': stageOai,
  'fetch:rijksmuseum-places': stagePlaces,
  'fetch:rijksmuseum-sizes': stageSizes,
  'normalize:rijksmuseum': stageNormalize,
};
