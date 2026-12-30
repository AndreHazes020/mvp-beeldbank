/**
 * Stage `index`: the files the web app reads. It takes the placed images
 * (`data/work/placed.jsonl.gz`) and the street list, and writes `data/out/index/`.
 *
 * Only images that are on the map (a place and a year) are in the index. What is written:
 *
 *   streets.json        every street with at least one image: `IndexStreet`, sorted by id
 *   streets.geojson     the shape of those streets, one feature per street with the same id:
 *                       its lines, or one point for a street without a line. A street whose
 *                       place is not known has no feature (see "Streets without a line")
 *   areas.json          every area (a water, a neighbourhood, ...) with at least one image: `IndexArea`
 *   points.json         the address pins: `IndexPoint`, one per position rounded to 5 decimals
 *   cells.json          the map tiles that hold the address images: `IndexCell`
 *   cells/<z>/<x>/<y>.json   the address images inside that tile
 *   street/<id>.json    the images of that street: address pins on it and street-level images
 *   area/<id>.json      the images of that area
 *   manifest.json       counts, the limits used, and the size of every part (plain and gzip)
 *
 * The first five load when the app starts; the detail files load when a visitor gets there.
 *
 * Detail files hold a list of `IndexImage`, sorted: for sale first, then group 1, 2, 3, and
 * within those the oldest first. No detail file is longer than a fixed number of images:
 *  - a street or area with more than 1,000 images continues in `<id>.2.json`, `<id>.3.json`, ...
 *    (`n` in streets.json and areas.json tells how many pages there are: n / 1,000 rounded up);
 *  - a zoom-14 tile with more than 1,500 address images is replaced by its four children, and so
 *    on down to zoom 17. cells.json lists the tiles that are left (the leaves). A zoom-17 tile
 *    can still hold more (thousands of images on one building): it continues in `<y>.2.json`,
 *    ... in files of 1,500 (the count in cells.json / 1,500 rounded up).
 *    To find the cell of a position: take its tile at zoom 14, 15, 16 and 17 (web-mercator, the
 *    usual x/y numbering); at most one of the four is in cells.json. None means no address
 *    image is there.
 *
 * Where an image is:
 *  - address precision (`pr: 'a'`): in the one cell that holds its position, counted in the pin
 *    of points.json with exactly the same position `p`, and in the file of every street it is
 *    linked to;
 *  - street precision (`pr: 's'`): in the file of every street it is linked to (`st`, the
 *    street it is shown on first);
 *  - area precision (`pr: 'r'`): in the file of its area (`ar`), and of a street when it is
 *    linked to one. Never in points.json or the cells.
 *
 * Streets without a line: the street list has no line for some streets (many are gone). Such a
 * street is drawn as one point when its place is known: the point the street list gives, else
 * the place where the images shown on that street were put, else its busiest address pin. When
 * none of these exists the street gets no feature in streets.geojson. It is still in
 * streets.json and has its file, so its images can be found by its name; each of them shows at
 * its own position `p`, on the street it is shown on. The index does not make up a place from
 * those positions: they are places on other streets.
 *
 * Pictures: an image of group 3 shows as a line of text, so it gets no picture address, pixel
 * size or print sizes here. A small picture whose address is not https is left out for every
 * group. An archive image of group 2 has no picture address of its own: the app builds it from
 * `au` when the setting "archive pictures" is on. "With a picture" in points.json counts the
 * images with a small picture `th`, and those archive images when the setting is on; the
 * manifest says which value of the setting was used.
 *
 * The output depends on the input only, not on its order: a second run gives the same bytes.
 * (One exception: of two records with the same id the first one read is kept. The merge step
 * gives every image one id, and the manifest counts the cases.)
 * Street ids are the number at the end of the street's Adamlink address, so they stay the same
 * between runs. Area ids are given in the order of the area keys and can change when an area
 * is added: a link that must last should use the key.
 */
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { OUT, WORK, loadSettings } from './config.ts';
import { loadStreets, type Street, type StreetIndex } from './geo/streets.ts';
import { readJsonl } from './lib/files.ts';
import { lonLatToTile } from './lib/geo.ts';
import type { FrameKind, Kind, PlacedImage, SizeCode, SourceId } from './schema.ts';

/** Most images in one street or area file. */
export const PAGE_SIZE = 1000;
/** Most images in one cell file; a tile with more is split, down to `CELL_MAX_ZOOM`. */
export const CELL_LIMIT = 1500;
export const CELL_MIN_ZOOM = 14;
export const CELL_MAX_ZOOM = 17;

// ---------------------------------------------------------------------------------------------
// The shapes in the files

/** One image in a cell, street or area file. A field that is absent, empty or not allowed is left out. */
export interface IndexImage {
  /** `<source>:<id at the source>` */
  id: string;
  /** source */
  s: SourceId;
  /** kind */
  k: Kind;
  /** kind of frame */
  fk: FrameKind;
  /** title */
  t: string;
  /** makers; left out when none is known */
  m?: string[];
  /** first and last year */
  y: [number, number];
  /** `[lon, lat]`, 5 decimals. For a street or area image: the point of the street or area it is shown at. */
  p: [number, number];
  /** precision: address, street or area */
  pr: 'a' | 's' | 'r';
  /** ids of the streets it is linked to, the street it is shown on first; left out when none */
  st?: number[];
  /** id of its area; only with `pr: 'r'` */
  ar?: number[];
  /** rights group, design rule 8 */
  g: 1 | 2 | 3;
  /** for sale */
  fs: boolean;
  /** sizes that are sharp enough; left out when none; never for group 3 */
  sz?: SizeCode[];
  /** sensitive, design rule 12 */
  sn: boolean;
  /** small picture, https only; never for group 3 */
  th?: string;
  /** print file; never for group 3 */
  pu?: string;
  /** pixels of the print file; never for group 3 */
  w?: number;
  h?: number;
  /** credit line */
  c: string;
  /** page of the record at the source */
  u?: string;
  /** archive image number */
  an?: string;
  /** code from the archive's picture address or detail link */
  au?: string;
}

export interface IndexStreet {
  /** The number at the end of `uri`. Names the files `street/<id>.json` and the feature in streets.geojson (a street whose place is not known has no feature). */
  id: number;
  uri: string;
  name: string;
  /** First and last year the street existed, when the street list knows them. */
  since?: number;
  until?: number;
  /** Images in the street's file. */
  n: number;
  /** How many of those are street-level: the images behind the marker of the street. The others have an address pin or an area marker of their own. */
  streetLevel: number;
  /** How many of the `n` are for sale. */
  sale: number;
  /** First year of a decade to the number of images whose years touch it. One image can count in several. */
  decades: Record<string, number>;
}

export interface IndexArea {
  /** Names the files `area/<id>.json`. */
  id: number;
  /** `wd:Q…` or an Adamlink address: the same from run to run. */
  key: string;
  name: string;
  lon: number;
  lat: number;
  n: number;
  sale: number;
  decades: Record<string, number>;
}

/** One address pin: every address image at this position. */
export type IndexPoint = [lon: number, lat: number, n: number, sale: number, withPicture: number, firstYear: number, lastYear: number];

/** One leaf tile and the number of address images in it. */
export type IndexCell = [z: number, x: number, y: number, n: number];

export interface PartSize {
  files: number;
  bytes: number;
  gzipBytes: number;
}

export interface FolderSize extends PartSize {
  /** Images written in the files of the folder. An image linked to two streets is written twice. */
  entries: number;
  /** The file with the most bytes. */
  largest: { file: string; bytes: number; gzipBytes: number; images: number } | null;
}

export interface IndexManifest {
  pageSize: number;
  cellLimit: number;
  cellMinZoom: number;
  cellMaxZoom: number;
  /** The setting "archive pictures" this index was built with (it decides `withPicture`). */
  archivePictures: boolean;
  counts: {
    /** Lines read from the placed images. */
    read: number;
    notOnMap: number;
    /** Images in the index. */
    images: number;
    address: number;
    street: number;
    area: number;
    forSale: number;
    withPicture: number;
    perGroup: Record<string, number>;
    streets: number;
    streetsWithLine: number;
    streetsAsPoint: number;
    /** Streets with images but without a line or a known place: listed in streets.json, not in streets.geojson. */
    streetsWithoutShape: number;
    areas: number;
    points: number;
    cells: number;
    cellsPerZoom: Record<string, number>;
    largestCell: IndexCell | null;
    /** Every image once per decade its years touch. */
    decades: Record<string, number>;
  };
  /** Records that say they are on the map but cannot be shown as they are. All 0 on good input. */
  problems: {
    /** No placement, or a position that is not a number: left out. */
    onMapWithoutPlace: number;
    /** No year at all: left out. */
    onMapWithoutYear: number;
    /** A second record with an id that is already in the index: left out. */
    duplicateIds: number;
    /** Links to a street that is not in the street list: the link is skipped. */
    unknownStreetLinks: number;
    /** Street-level images none of whose streets is in the street list: left out. */
    streetImagesWithoutStreet: number;
    /** Area images without an area key: kept, under a key made from the name or the position. */
    areaImagesWithoutKey: number;
  };
  /** Size per part. A name that ends in `/` is a folder. */
  parts: Record<string, PartSize & Partial<FolderSize>>;
  /** Every file but this manifest. */
  total: PartSize;
}

/** Receives every file of the index: its path inside the index folder and its text. */
export type IndexSink = (path: string, text: string) => void | Promise<void>;

export interface IndexOptions {
  /** The setting "archive pictures" (design rule 10). */
  archivePictures: boolean;
}

// ---------------------------------------------------------------------------------------------
// Small helpers

const round5 = (v: number): number => Math.round(v * 1e5) / 1e5;
const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

/** Order of two texts by their characters' code numbers: the same on every machine, unlike a language-aware order. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const PRECISION_CODE = { address: 'a', street: 's', area: 'r' } as const;

/** The number at the end of a street's Adamlink address (`…/street/keizersgracht/2190` gives 2190). */
export function streetIdOf(uri: string): number | undefined {
  const m = /\/([1-9]\d{0,8})$/.exec(uri);
  return m ? Number(m[1]) : undefined;
}

/** The id of every street of the list. Stops when a street has no number or two streets share one. */
function streetIds(streets: StreetIndex): Map<string, number> {
  const idOfUri = new Map<string, number>();
  const uriOfId = new Map<number, string>();
  for (const street of streets.all) {
    const id = streetIdOf(street.uri);
    if (id === undefined) throw new Error(`index: street ${street.uri} has no number at the end of its address, so it has no id`);
    const other = uriOfId.get(id);
    if (other !== undefined && other !== street.uri) throw new Error(`index: streets ${other} and ${street.uri} would both get id ${id}`);
    uriOfId.set(id, street.uri);
    idOfUri.set(street.uri, id);
  }
  return idOfUri;
}

function isYear(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** First and last year; one known year counts for both ends. */
function yearsOf(r: PlacedImage): [number, number] | undefined {
  const from = isYear(r.yearFrom) ? Math.trunc(r.yearFrom) : undefined;
  const to = isYear(r.yearTo) ? Math.trunc(r.yearTo) : undefined;
  const first = from ?? to;
  const last = to ?? from;
  if (first === undefined || last === undefined) return undefined;
  return first <= last ? [first, last] : [last, first];
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function pixels(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

/** Adds one image to the count of every decade from `from` to `to`. */
function addDecades(decades: Map<number, number>, from: number, to: number): void {
  for (let d = Math.floor(from / 10) * 10; d <= to; d += 10) decades.set(d, (decades.get(d) ?? 0) + 1);
}

function decadesObject(decades: Map<number, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of [...decades.keys()].sort((a, b) => a - b)) out[String(d)] = decades.get(d)!;
  return out;
}

/** A list as JSON with one item per line, so a file can be read and compared by eye. */
function listText(items: string[]): string {
  return items.length === 0 ? '[]\n' : `[\n${items.join(',\n')}\n]\n`;
}

function pageName(base: string, page: number): string {
  return page === 1 ? `${base}.json` : `${base}.${page}.json`;
}

/** Keeps count of how often each position occurs and gives the one that occurs most (of equals: the most western, then the most southern). */
class PositionCount {
  private readonly counts = new Map<string, { lon: number; lat: number; n: number }>();

  add(lon: number, lat: number): void {
    const key = `${lon},${lat}`;
    const seen = this.counts.get(key);
    if (seen) seen.n++;
    else this.counts.set(key, { lon, lat, n: 1 });
  }

  most(): [number, number] | undefined {
    let best: { lon: number; lat: number; n: number } | undefined;
    for (const c of this.counts.values()) {
      if (best === undefined || c.n > best.n || (c.n === best.n && (c.lon < best.lon || (c.lon === best.lon && c.lat < best.lat)))) best = c;
    }
    return best ? [best.lon, best.lat] : undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// One image

/** What is kept of one image while the index is built. */
interface Entry {
  id: string;
  /** The image as it goes into the files. `ar` is filled in when the areas have their ids. */
  image: IndexImage | undefined;
  /** `image` as JSON, made once and written to every file the image is in. */
  json: string;
  precision: 'a' | 's' | 'r';
  lon: number;
  lat: number;
  from: number;
  to: number;
  forSale: boolean;
  group: number;
  picture: boolean;
  streetIds: number[];
  /** The street the image is shown on, when that street is in the list. */
  shownOn: number | undefined;
  areaKey: string | undefined;
  areaName: string;
}

/** The fields of one image as the files carry them. */
function indexImage(r: PlacedImage, p: [number, number], years: [number, number], streetIdsOfImage: number[]): IndexImage {
  // Group 3 is shown as a line of text: its picture addresses stay out of the index, and with
  // them the pixel size and the print sizes, which only describe the print file.
  const mayShowPicture = r.group === 1 || r.group === 2;
  const thumb = text(r.thumbUrl);
  const makers = Array.isArray(r.makers) ? r.makers.filter((m) => typeof m === 'string' && m !== '') : [];
  const sizes = Array.isArray(r.sizes) ? r.sizes : [];
  const width = pixels(r.width);
  const height = pixels(r.height);
  // The order of the keys is the order in the files. A key with the value undefined is not written.
  return {
    id: r.id,
    s: r.source,
    k: r.kind,
    fk: r.frameKind,
    t: r.title ?? '',
    m: makers.length > 0 ? makers : undefined,
    y: years,
    p,
    pr: PRECISION_CODE[r.placement!.precision],
    st: streetIdsOfImage.length > 0 ? streetIdsOfImage : undefined,
    ar: undefined,
    g: r.group,
    fs: r.forSale === true,
    sz: mayShowPicture && sizes.length > 0 ? sizes : undefined,
    sn: r.sensitive === true,
    th: mayShowPicture && thumb !== undefined && /^https:\/\//i.test(thumb) ? thumb : undefined,
    pu: mayShowPicture ? text(r.printUrl) : undefined,
    w: mayShowPicture && width !== undefined && height !== undefined ? width : undefined,
    h: mayShowPicture && width !== undefined && height !== undefined ? height : undefined,
    c: r.credit ?? '',
    u: text(r.recordUrl),
    an: text(r.archiveImageNumber),
    au: text(r.archiveUuid),
  };
}

/** For sale first, then group 1, 2, 3, then the oldest first; the id settles what is left. */
function compareEntries(a: Entry, b: Entry): number {
  if (a.forSale !== b.forSale) return a.forSale ? -1 : 1;
  return a.group - b.group || a.from - b.from || a.to - b.to || byCode(a.id, b.id);
}

// ---------------------------------------------------------------------------------------------
// Street shapes

type Geometry = { type: 'MultiLineString'; coordinates: [number, number][][] } | { type: 'Point'; coordinates: [number, number] };

/** The lines of a street rounded to 6 decimals. A position that repeats the one before it is written once; a part that is left with one position is dropped. */
function roundedLines(street: Street): [number, number][][] {
  const parts: [number, number][][] = [];
  for (const line of street.lines ?? []) {
    const part: [number, number][] = [];
    for (const p of line) {
      if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
      const lon = round6(p[0]);
      const lat = round6(p[1]);
      const last = part[part.length - 1];
      if (last === undefined || last[0] !== lon || last[1] !== lat) part.push([lon, lat]);
    }
    if (part.length >= 2) parts.push(part);
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------
// The index

/**
 * Builds the index from the placed images and hands every file to `sink`. All input is read
 * before the first file is written, so a failure while reading writes nothing.
 * `manifest.json` is the last file; the same manifest is returned.
 */
export async function buildIndex(
  images: Iterable<PlacedImage> | AsyncIterable<PlacedImage>,
  streets: StreetIndex,
  opts: IndexOptions,
  sink: IndexSink,
): Promise<IndexManifest> {
  const idOfUri = streetIds(streets);
  const archivePictures = opts.archivePictures === true;
  const problems: IndexManifest['problems'] = {
    onMapWithoutPlace: 0,
    onMapWithoutYear: 0,
    duplicateIds: 0,
    unknownStreetLinks: 0,
    streetImagesWithoutStreet: 0,
    areaImagesWithoutKey: 0,
  };

  // 1. Read: keep the images that are on the map.
  const entries: Entry[] = [];
  const seenIds = new Set<string>();
  let read = 0;
  let notOnMap = 0;
  for await (const r of images) {
    read++;
    if (r.onMap !== true) {
      notOnMap++;
      continue;
    }
    const placement = r.placement;
    if (!placement || !Number.isFinite(placement.lon) || !Number.isFinite(placement.lat) || !Object.hasOwn(PRECISION_CODE, placement.precision)) {
      problems.onMapWithoutPlace++;
      continue;
    }
    const years = yearsOf(r);
    if (years === undefined) {
      problems.onMapWithoutYear++;
      continue;
    }

    const streetIdsOfImage: number[] = [];
    const uris = Array.isArray(placement.streetUris) ? placement.streetUris : [];
    for (const uri of new Set(uris)) {
      const id = idOfUri.get(uri);
      if (id === undefined) problems.unknownStreetLinks++;
      else streetIdsOfImage.push(id);
    }
    const precision = PRECISION_CODE[placement.precision];
    if (precision === 's' && streetIdsOfImage.length === 0) {
      problems.streetImagesWithoutStreet++;
      continue;
    }
    if (seenIds.has(r.id)) {
      problems.duplicateIds++;
      continue;
    }
    seenIds.add(r.id);

    const lon = round5(placement.lon);
    const lat = round5(placement.lat);
    let areaKey: string | undefined;
    let areaName = '';
    if (precision === 'r') {
      areaName = text(placement.areaName) ?? '';
      areaKey = text(placement.areaKey);
      if (areaKey === undefined) {
        problems.areaImagesWithoutKey++;
        areaKey = areaName !== '' ? `name:${areaName}` : `at:${lon},${lat}`;
      }
    }
    const image = indexImage(r, [lon, lat], years, streetIdsOfImage);
    entries.push({
      id: r.id,
      image,
      json: '',
      precision,
      lon,
      lat,
      from: years[0],
      to: years[1],
      forSale: image.fs,
      group: image.g,
      // A picture the browser can show: a small picture, or an archive picture when the setting allows it.
      // A print file alone is not one: the browser never loads it.
      picture: image.th !== undefined || (archivePictures && image.g === 2 && image.au !== undefined),
      streetIds: streetIdsOfImage,
      shownOn: uris.length > 0 ? idOfUri.get(uris[0]) : undefined,
      areaKey,
      areaName,
    });
  }
  seenIds.clear();

  // 2. One order for everything: every list below is filled in this order.
  entries.sort(compareEntries);

  // 3. Areas get their ids, in the order of their keys.
  const areaMembers = new Map<string, Entry[]>();
  for (const e of entries) {
    if (e.areaKey === undefined) continue;
    const list = areaMembers.get(e.areaKey);
    if (list) list.push(e);
    else areaMembers.set(e.areaKey, [e]);
  }
  const areaKeys = [...areaMembers.keys()].sort(byCode);
  const areaIdOfKey = new Map(areaKeys.map((key, i) => [key, i + 1]));

  // 4. Every image becomes its line of JSON, once.
  for (const e of entries) {
    const image = e.image!;
    if (e.areaKey !== undefined) image.ar = [areaIdOfKey.get(e.areaKey)!];
    e.json = JSON.stringify(image);
    e.image = undefined;
  }

  // 5. Write, and measure what is written.
  const parts: IndexManifest['parts'] = {};
  const total: PartSize = { files: 0, bytes: 0, gzipBytes: 0 };
  const emit = async (part: string, path: string, body: string, imagesInFile?: number): Promise<void> => {
    const buffer = Buffer.from(body, 'utf8');
    const bytes = buffer.length;
    const gzipBytes = gzipSync(buffer).length;
    const size = parts[part];
    size.files++;
    size.bytes += bytes;
    size.gzipBytes += gzipBytes;
    if (imagesInFile !== undefined) {
      size.entries = (size.entries ?? 0) + imagesInFile;
      if (!size.largest || bytes > size.largest.bytes) size.largest = { file: path, bytes, gzipBytes, images: imagesInFile };
    }
    total.files++;
    total.bytes += bytes;
    total.gzipBytes += gzipBytes;
    await sink(path, body);
  };
  const file = (name: string): void => {
    parts[name] = { files: 0, bytes: 0, gzipBytes: 0 };
  };
  const folder = (name: string): void => {
    parts[name] = { files: 0, bytes: 0, gzipBytes: 0, entries: 0, largest: null };
  };
  const emitPages = async (part: string, base: string, members: Entry[], perFile: number): Promise<void> => {
    for (let start = 0, page = 1; start < members.length; start += perFile, page++) {
      const slice = members.slice(start, start + perFile);
      await emit(part, pageName(base, page), listText(slice.map((e) => e.json)), slice.length);
    }
  };

  // Counts over all images.
  const perGroup = new Map<number, number>([[1, 0], [2, 0], [3, 0]]);
  const perPrecision = { a: 0, s: 0, r: 0 };
  const allDecades = new Map<number, number>();
  let forSale = 0;
  let withPicture = 0;
  for (const e of entries) {
    perGroup.set(e.group, (perGroup.get(e.group) ?? 0) + 1);
    perPrecision[e.precision]++;
    addDecades(allDecades, e.from, e.to);
    if (e.forSale) forSale++;
    if (e.picture) withPicture++;
  }

  // Streets.
  const streetMembers = new Map<number, Entry[]>();
  for (const e of entries) {
    for (const id of e.streetIds) {
      const list = streetMembers.get(id);
      if (list) list.push(e);
      else streetMembers.set(id, [e]);
    }
  }
  const streetOfId = new Map<number, Street>();
  for (const street of streets.all) streetOfId.set(idOfUri.get(street.uri)!, street);
  const streetIdsWithImages = [...streetMembers.keys()].sort((a, b) => a - b);

  const streetLines: string[] = [];
  const featureLines: string[] = [];
  let streetsWithLine = 0;
  let streetsAsPoint = 0;
  let streetsWithoutShape = 0;
  for (const id of streetIdsWithImages) {
    const street = streetOfId.get(id)!;
    const members = streetMembers.get(id)!;
    const decades = new Map<number, number>();
    let sale = 0;
    let streetLevel = 0;
    for (const e of members) {
      addDecades(decades, e.from, e.to);
      if (e.forSale) sale++;
      if (e.precision === 's') streetLevel++;
    }
    const listed: IndexStreet = {
      id,
      uri: street.uri,
      name: street.name,
      since: isYear(street.since) ? street.since : undefined,
      until: isYear(street.until) ? street.until : undefined,
      n: members.length,
      streetLevel,
      sale,
      decades: decadesObject(decades),
    };
    streetLines.push(JSON.stringify(listed));

    let geometry: Geometry | undefined;
    const lines = roundedLines(street);
    if (lines.length > 0) {
      geometry = { type: 'MultiLineString', coordinates: lines };
      streetsWithLine++;
    } else {
      // No line: the point the street list gives, else the place where the images shown on this
      // street were put (the placement worked that out), else its busiest address pin.
      // Nothing else is tried. The other images in the street's file are shown on another street
      // or in an area, and their positions are places there: measured on the real data, a point
      // taken from them lay more than 150 m from the street in 8 of the 10 cases that could be checked.
      let point: [number, number] | undefined;
      if (Array.isArray(street.point) && Number.isFinite(street.point[0]) && Number.isFinite(street.point[1])) {
        point = [round6(street.point[0]), round6(street.point[1])];
      } else {
        const own = new PositionCount();
        const pinned = new PositionCount();
        for (const e of members) {
          if (e.precision === 'a') pinned.add(e.lon, e.lat);
          if (e.precision === 's' && e.shownOn === id) own.add(e.lon, e.lat);
        }
        point = own.most() ?? pinned.most();
      }
      if (point !== undefined) {
        geometry = { type: 'Point', coordinates: point };
        streetsAsPoint++;
      } else {
        streetsWithoutShape++;
      }
    }
    if (geometry !== undefined) featureLines.push(JSON.stringify({ type: 'Feature', id, properties: { id }, geometry }));
  }
  file('streets.json');
  await emit('streets.json', 'streets.json', listText(streetLines));
  file('streets.geojson');
  await emit(
    'streets.geojson',
    'streets.geojson',
    featureLines.length === 0 ? '{"type":"FeatureCollection","features":[]}\n' : `{"type":"FeatureCollection","features":[\n${featureLines.join(',\n')}\n]}\n`,
  );

  // Areas.
  const areaLines: string[] = [];
  for (const key of areaKeys) {
    const members = areaMembers.get(key)!;
    const decades = new Map<number, number>();
    const positions = new PositionCount();
    const names = new Map<string, number>();
    let sale = 0;
    for (const e of members) {
      addDecades(decades, e.from, e.to);
      positions.add(e.lon, e.lat);
      names.set(e.areaName, (names.get(e.areaName) ?? 0) + 1);
      if (e.forSale) sale++;
    }
    // The name most images give; of equals the first in the order of the characters.
    let name = '';
    let nameCount = 0;
    for (const [candidate, count] of names) {
      if (count > nameCount || (count === nameCount && byCode(candidate, name) < 0)) {
        name = candidate;
        nameCount = count;
      }
    }
    const [lon, lat] = positions.most()!;
    const listed: IndexArea = { id: areaIdOfKey.get(key)!, key, name, lon, lat, n: members.length, sale, decades: decadesObject(decades) };
    areaLines.push(JSON.stringify(listed));
  }
  file('areas.json');
  await emit('areas.json', 'areas.json', listText(areaLines));

  // Address pins.
  const pins = new Map<string, IndexPoint>();
  for (const e of entries) {
    if (e.precision !== 'a') continue;
    const key = `${e.lon},${e.lat}`;
    const pin = pins.get(key);
    if (pin === undefined) {
      pins.set(key, [e.lon, e.lat, 1, e.forSale ? 1 : 0, e.picture ? 1 : 0, e.from, e.to]);
    } else {
      pin[2]++;
      if (e.forSale) pin[3]++;
      if (e.picture) pin[4]++;
      if (e.from < pin[5]) pin[5] = e.from;
      if (e.to > pin[6]) pin[6] = e.to;
    }
  }
  const pinList = [...pins.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  file('points.json');
  await emit('points.json', 'points.json', listText(pinList.map((pin) => JSON.stringify(pin))));

  // Cells: the tile of every address image at the deepest zoom; a tile one zoom up is that number halved.
  interface Leaf { z: number; x: number; y: number; members: Entry[] }
  const tileOf = new Map<Entry, { x: number; y: number }>();
  const roots = new Map<string, Leaf>();
  for (const e of entries) {
    if (e.precision !== 'a') continue;
    const deep = lonLatToTile(e.lon, e.lat, CELL_MAX_ZOOM);
    tileOf.set(e, deep);
    const x = deep.x >> (CELL_MAX_ZOOM - CELL_MIN_ZOOM);
    const y = deep.y >> (CELL_MAX_ZOOM - CELL_MIN_ZOOM);
    const root = roots.get(`${x}/${y}`);
    if (root) root.members.push(e);
    else roots.set(`${x}/${y}`, { z: CELL_MIN_ZOOM, x, y, members: [e] });
  }
  const leaves: Leaf[] = [];
  const split = (tile: Leaf): void => {
    if (tile.members.length <= CELL_LIMIT || tile.z >= CELL_MAX_ZOOM) {
      leaves.push(tile);
      return;
    }
    const shift = CELL_MAX_ZOOM - (tile.z + 1);
    const children: Entry[][] = [[], [], [], []];
    for (const e of tile.members) {
      const deep = tileOf.get(e)!;
      children[((deep.x >> shift) & 1) | (((deep.y >> shift) & 1) << 1)].push(e);
    }
    for (let k = 0; k < 4; k++) {
      if (children[k].length > 0) split({ z: tile.z + 1, x: tile.x * 2 + (k & 1), y: tile.y * 2 + (k >> 1), members: children[k] });
    }
  };
  for (const root of roots.values()) split(root);
  tileOf.clear();
  leaves.sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
  const cellList: IndexCell[] = leaves.map((leaf) => [leaf.z, leaf.x, leaf.y, leaf.members.length]);
  const cellsPerZoom: Record<string, number> = {};
  let largestCell: IndexCell | null = null;
  for (const cell of cellList) {
    cellsPerZoom[String(cell[0])] = (cellsPerZoom[String(cell[0])] ?? 0) + 1;
    if (largestCell === null || cell[3] > largestCell[3]) largestCell = cell;
  }
  file('cells.json');
  await emit('cells.json', 'cells.json', listText(cellList.map((cell) => JSON.stringify(cell))));

  // Detail files.
  folder('cells/');
  for (const leaf of leaves) await emitPages('cells/', `cells/${leaf.z}/${leaf.x}/${leaf.y}`, leaf.members, CELL_LIMIT);
  folder('street/');
  for (const id of streetIdsWithImages) await emitPages('street/', `street/${id}`, streetMembers.get(id)!, PAGE_SIZE);
  folder('area/');
  for (const key of areaKeys) await emitPages('area/', `area/${areaIdOfKey.get(key)!}`, areaMembers.get(key)!, PAGE_SIZE);

  const manifest: IndexManifest = {
    pageSize: PAGE_SIZE,
    cellLimit: CELL_LIMIT,
    cellMinZoom: CELL_MIN_ZOOM,
    cellMaxZoom: CELL_MAX_ZOOM,
    archivePictures,
    counts: {
      read,
      notOnMap,
      images: entries.length,
      address: perPrecision.a,
      street: perPrecision.s,
      area: perPrecision.r,
      forSale,
      withPicture,
      perGroup: Object.fromEntries([...perGroup].sort((a, b) => a[0] - b[0]).map(([group, n]) => [String(group), n])),
      streets: streetIdsWithImages.length,
      streetsWithLine,
      streetsAsPoint,
      streetsWithoutShape,
      areas: areaKeys.length,
      points: pinList.length,
      cells: cellList.length,
      cellsPerZoom,
      largestCell,
      decades: decadesObject(allDecades),
    },
    problems,
    parts,
    total: { ...total },
  };
  await sink('manifest.json', JSON.stringify(manifest, null, 1) + '\n');
  return manifest;
}

/**
 * Reads the placed images and writes the index into `outDir`. The files are first written to
 * `<outDir>.tmp`; only when all of them are there does that folder take the place of `outDir`
 * (the earlier index steps aside as `<outDir>.old` and is then removed). So a run that fails
 * leaves the earlier index as it was, and a run that succeeds leaves no file of an earlier run
 * behind.
 */
export async function writeIndex(o: { placedPath: string; outDir: string; streets: StreetIndex; archivePictures: boolean }): Promise<IndexManifest> {
  if (!existsSync(o.placedPath)) throw new Error(`${o.placedPath} is missing: run "npm run pipeline -- merge" first`);
  const tmp = `${o.outDir}.tmp`;
  const old = `${o.outDir}.old`;
  await fsp.rm(tmp, { recursive: true, force: true });
  await fsp.rm(old, { recursive: true, force: true });
  await fsp.mkdir(tmp, { recursive: true });
  const made = new Set<string>([tmp]);
  try {
    const manifest = await buildIndex(readJsonl<PlacedImage>(o.placedPath), o.streets, { archivePictures: o.archivePictures }, async (path, body) => {
      const full = join(tmp, path);
      const dir = dirname(full);
      if (!made.has(dir)) {
        await fsp.mkdir(dir, { recursive: true });
        made.add(dir);
      }
      await fsp.writeFile(full, body);
    });
    const hadIndex = existsSync(o.outDir);
    if (hadIndex) await fsp.rename(o.outDir, old);
    try {
      await fsp.rename(tmp, o.outDir);
    } catch (e) {
      if (hadIndex) await fsp.rename(old, o.outDir).catch(() => {}); // put the earlier index back
      throw e;
    }
    await fsp.rm(old, { recursive: true, force: true });
    return manifest;
  } catch (e) {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Stage

/** A size in kB of 1,000 bytes. */
function kb(bytes: number): string {
  return `${(bytes / 1000).toFixed(1)} kB`;
}

/** The lines the stage prints: what is in the index and how large each part is. */
export function summaryLines(m: IndexManifest): string[] {
  const c = m.counts;
  const lines = [
    `read ${c.read} placed images, ${c.notOnMap} not on the map, ${c.images} in the index`,
    `precision: ${c.address} address, ${c.street} street, ${c.area} area; for sale ${c.forSale}; with a picture ${c.withPicture} (archive pictures ${m.archivePictures ? 'on' : 'off'})`,
    `groups: ${Object.entries(c.perGroup).map(([group, n]) => `${group}: ${n}`).join(', ')}`,
    `streets ${c.streets} (${c.streetsWithLine} with a line, ${c.streetsAsPoint} as a point, ${c.streetsWithoutShape} without a shape), areas ${c.areas}, address pins ${c.points}`,
    `cells ${c.cells}: ${Object.entries(c.cellsPerZoom).map(([z, n]) => `zoom ${z}: ${n}`).join(', ') || 'none'}; largest ${c.largestCell ? `${c.largestCell.slice(0, 3).join('/')} with ${c.largestCell[3]} images` : 'none'}`,
  ];
  for (const [name, part] of Object.entries(m.parts)) {
    let line = `${name.padEnd(16)} ${String(part.files).padStart(6)} file${part.files === 1 ? ' ' : 's'} ${kb(part.bytes).padStart(12)} plain ${kb(part.gzipBytes).padStart(12)} gzip`;
    if (part.largest) line += `; largest ${part.largest.file}: ${part.largest.images} images, ${kb(part.largest.bytes)} plain, ${kb(part.largest.gzipBytes)} gzip`;
    lines.push(line);
  }
  lines.push(`${'total'.padEnd(16)} ${String(m.total.files).padStart(6)} files ${kb(m.total.bytes).padStart(12)} plain ${kb(m.total.gzipBytes).padStart(12)} gzip`);
  const wrong = Object.entries(m.problems).filter(([, n]) => n > 0);
  if (wrong.length > 0) lines.push(`problems: ${wrong.map(([name, n]) => `${name} ${n}`).join(', ')}`);
  return lines;
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  index: async () => {
    const streets = await loadStreets();
    const settings = loadSettings();
    const outDir = join(OUT, 'index');
    const manifest = await writeIndex({ placedPath: join(WORK, 'placed.jsonl.gz'), outDir, streets, archivePictures: settings.archivePictures });
    for (const line of summaryLines(manifest)) process.stderr.write(`[index] ${line}\n`);
    process.stderr.write(`[index] written to ${outDir}\n`);
  },
};
