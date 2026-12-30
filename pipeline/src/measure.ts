/**
 * Stage `measure`: the numbers of the step-1 data check, as one JSON file and one page of text.
 *
 * It reads what the other stages wrote:
 *
 * - data/work/placed.jsonl.gz      every image after the merge; counted here, image by image
 * - data/work/merge-stats.json     what the merge stage counted itself; carried along whole
 * - data/out/index/manifest.json   sizes of the index for the web app
 * - data/out/report/maps.json      the result of `maps:check`, when that stage was run
 * - data/work/geo/                 the street list, today's addresses and the building years
 *
 * and writes data/out/report/step1.json and step1.md.
 *
 * The counts of images come from the merged file itself, so they always describe the images the
 * index is built from. The merge statistics add what that file cannot tell: how many records and
 * Commons files were read, why no place was found, and whether the archive record behind a joined
 * image carries the copyright-free mark. When the two files do not agree, the report says so.
 *
 * The address test (design, build step 1): 200 addresses in use in buildings from before 1940 and
 * 200 from all other addresses, drawn with a fixed seed. An address has a print to offer when an
 * image for sale is on its own street or is pinned to an address within 150 m; it has "any image"
 * when the same holds for any image on the map. An image placed in an area (a water, a
 * neighbourhood) never counts for an address.
 */
import { statSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join, relative } from 'node:path';
import KDBush from 'kdbush';
import { OUT, ROOT, WORK } from './config.ts';
import { loadBagAddresses, type BagAddress } from './geo/addresses.ts';
import { loadBuildings } from './geo/buildings.ts';
import { loadStreets, type StreetIndex } from './geo/streets.ts';
import { readJsonl, writeFileAtomic } from './lib/files.ts';
import { distanceM } from './lib/geo.ts';
import { sampleN } from './lib/rng.ts';
import { SIZES_CM } from './rules/sharpness.ts';
import type { Kind, PlacedImage, Placement, SaleBlock, SizeCode, SourceId } from './schema.ts';

// ---------------------------------------------------------------------------------------------
// Fixed values

/** The address test of the design. Change nothing here without saying so in the report. */
export const ADDRESS_TEST = {
  /** The same seed draws the same addresses. */
  seed: 2026,
  /** Addresses per sample. */
  perSample: 200,
  /** "Near" an address: an address pin at most this far away, in metres. */
  nearM: 150,
  /** A building from before this year is "pre-war". */
  prewarBefore: 1940,
  /** The design's checkpoint: at least this many of the pre-war addresses have a print to offer. */
  checkpoint: 50,
} as const;

/** Status of an address that is in use, in today's register. */
const IN_USE = 'Naamgeving uitgegeven';
/** Register numbers of streets start with the municipality that gave them: 0363 Amsterdam, 0457 Weesp. */
const WEESP_PREFIX = '0457';

// The names below are what step1.md shows. Their keys are typed, so a source, kind, precision or
// sale block that is added to the schema cannot be forgotten here, and their order is the order
// of the rows in every table.

const SOURCE_NAMES: Record<SourceId, string> = {
  saa: 'Stadsarchief Amsterdam, image bank',
  'saa-monuments': 'Stadsarchief Amsterdam, Monumentenzorg photos',
  'adamnet-am': 'Amsterdam Museum',
  'adamnet-nha': 'Noord-Hollands Archief',
  'adamnet-iisg': 'IISG',
  rijksmuseum: 'Rijksmuseum',
  'commons-saa': 'Wikimedia Commons, uploads of the Stadsarchief',
  'commons-na': 'Wikimedia Commons, Nationaal Archief',
  'commons-rce': 'Wikimedia Commons, Rijksdienst voor het Cultureel Erfgoed',
  'commons-other': 'Wikimedia Commons, same folders, archive not named',
};
const SOURCE_ORDER = Object.keys(SOURCE_NAMES);
/** The sources that are records of the Stadsarchief. */
const ARCHIVE_SOURCES: readonly SourceId[] = ['saa', 'saa-monuments'];

const KIND_NAMES: Record<Kind, string> = {
  photo: 'Photo',
  postcard: 'Postcard',
  print: 'Print',
  drawing: 'Drawing',
  'building-drawing': 'Building drawing',
  painting: 'Painting',
  map: 'Map',
  poster: 'Poster',
  other: 'Not a picture (object, text sheet)',
};
const KIND_ORDER = Object.keys(KIND_NAMES);

type Precision = Placement['precision'];
const PRECISION_NAMES: Record<Precision, string> = {
  address: 'At an address',
  street: 'On a street',
  area: 'In an area (a water, neighbourhood, park)',
};
const PRECISIONS = Object.keys(PRECISION_NAMES) as Precision[];

const METHOD_NAMES: Record<Placement['method'], string> = {
  hisgis: 'Address point linked by the archive',
  'housenumber-hist': 'House number in the title, found in a historical address list',
  'housenumber-bag': "House number in the title, found in today's address register",
  building: 'A named building',
  coords: 'Coordinates of the image or of the place',
  street: 'A street, without a house number',
  area: 'An area: a water, neighbourhood, park or former village',
};

const SALE_BLOCK_NAMES: Record<SaleBlock, string> = {
  'not-open': 'The source does not state public domain or CC0',
  'no-print-file': 'No print file that can be downloaded openly',
  'not-sharp': 'Not sharp enough for the smallest size, or pixel size not known',
  sensitive: 'The years 1940 to 1945, or a sensitive subject',
  'after-1945-unchecked': 'From 1946 or later, or a photo or postcard without a date, that nobody has checked',
  'maker-rights': 'The maker died less than 70 years ago, by the death year the source gives',
  'setting-off': 'Switched off by the setting "archive photos for sale"',
};
const SALE_BLOCKS = Object.keys(SALE_BLOCK_NAMES) as SaleBlock[];

type GroupKey = '1' | '2' | '3';
const GROUPS: readonly GroupKey[] = ['1', '2', '3'];
const SIZES = Object.keys(SIZES_CM) as SizeCode[];

/** Why an image is not on the map; each image falls under the first that holds. */
const OFF_MAP_NAMES = {
  'not a picture': 'Not a picture (an object or a text sheet)',
  'no place and no date': 'No place and no date',
  'no place': 'No place (it has a date)',
  'no date': 'No date (it has a place)',
  other: 'Kept off the map for another reason',
} as const;
type OffMapWhy = keyof typeof OFF_MAP_NAMES;
const OFF_MAP_WHY = Object.keys(OFF_MAP_NAMES) as OffMapWhy[];

/** The name to show for a key; a key the list does not know is shown as it is. */
function nameOf(names: Record<string, string>, key: string): string {
  return names[key] ?? key;
}

function zeros<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

// ---------------------------------------------------------------------------------------------
// Counting the images of the merged file

/** Counts over a set of images. Field names follow the merge statistics where the meaning is the same. */
export interface Tally {
  total: number;
  withPlace: number;
  withYear: number;
  withPlaceAndYear: number;
  /** As the merge stage decided: a place, a date and a picture kind. */
  onMap: number;
  /** Images with a place, on the map or not. */
  precision: Record<Precision, number>;
  onMapPrecision: Record<Precision, number>;
  /** Images with a place, by the way the place was found. */
  method: Record<string, number>;
  /** Rights group (design rule 8), all images and those on the map. */
  group: Record<GroupKey, number>;
  onMapGroup: Record<GroupKey, number>;
  forSale: number;
  forSaleOnMap: number;
  forSaleOnMapPrecision: Record<Precision, number>;
  /** Images for sale on the map whose print file is sharp enough for the size. */
  sizesForSaleOnMap: Record<SizeCode, number>;
  /** Open images that are not for sale only because their print file has no pixel size on record. */
  waitingForSize: number;
  onMapWaitingForSize: number;
  /** Images on the map that are not for sale, by reason. An image can have several. */
  saleBlocksOnMap: Record<string, number>;
  sensitive: number;
  /** Images that are not on the map, each under one reason. */
  offMapWhy: Record<OffMapWhy, number>;
}

export type SourceTally = Tally & { perKind: Record<string, Tally> };

function newTally(): Tally {
  return {
    total: 0,
    withPlace: 0,
    withYear: 0,
    withPlaceAndYear: 0,
    onMap: 0,
    precision: zeros(PRECISIONS),
    onMapPrecision: zeros(PRECISIONS),
    method: {},
    group: zeros(GROUPS),
    onMapGroup: zeros(GROUPS),
    forSale: 0,
    forSaleOnMap: 0,
    forSaleOnMapPrecision: zeros(PRECISIONS),
    sizesForSaleOnMap: zeros(SIZES),
    waitingForSize: 0,
    onMapWaitingForSize: 0,
    saleBlocksOnMap: zeros(SALE_BLOCKS),
    sensitive: 0,
    offMapWhy: zeros(OFF_MAP_WHY),
  };
}

function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function hasPlace(r: PlacedImage): boolean {
  return r.placement !== undefined && r.placement !== null;
}

function hasYear(r: PlacedImage): boolean {
  return typeof r.yearFrom === 'number' || typeof r.yearTo === 'number';
}

function hasPixelSize(r: { width?: number; height?: number }): boolean {
  return typeof r.width === 'number' && r.width > 0 && typeof r.height === 'number' && r.height > 0;
}

/**
 * True for an open image (group 1) that is held back only by the sharpness rule, while its print
 * file has no pixel size on record. Nobody knows yet whether it is sharp enough: it becomes for
 * sale when the size is looked up and passes. It does not count as for sale anywhere in this report.
 * (The merge statistics count a wider set as `group1NoPixelSize`: every open image without a
 * pixel size, also one that another rule holds back as well.)
 */
export function isWaitingForSize(r: Pick<PlacedImage, 'group' | 'forSale' | 'saleBlockedBy' | 'width' | 'height'>): boolean {
  const blocks = r.saleBlockedBy ?? [];
  return r.group === 1 && r.forSale !== true && blocks.length === 1 && blocks[0] === 'not-sharp' && !hasPixelSize(r);
}

function addToTally(t: Tally, r: PlacedImage): void {
  const placed = hasPlace(r);
  const dated = hasYear(r);
  const onMap = r.onMap === true;
  const precision = r.placement?.precision;
  const group = String(r.group) as GroupKey;
  const sale = r.forSale === true;

  t.total++;
  if (placed) t.withPlace++;
  if (dated) t.withYear++;
  if (placed && dated) t.withPlaceAndYear++;
  if (r.placement) {
    bump(t.precision, r.placement.precision);
    bump(t.method, r.placement.method);
  }
  bump(t.group, group);
  if (r.sensitive === true) t.sensitive++;
  if (sale) t.forSale++;
  const waiting = isWaitingForSize(r);
  if (waiting) t.waitingForSize++;

  if (onMap) {
    t.onMap++;
    if (precision) bump(t.onMapPrecision, precision);
    bump(t.onMapGroup, group);
    if (waiting) t.onMapWaitingForSize++;
    if (sale) {
      t.forSaleOnMap++;
      if (precision) bump(t.forSaleOnMapPrecision, precision);
      for (const size of new Set(r.sizes ?? [])) bump(t.sizesForSaleOnMap, size);
    } else {
      for (const block of new Set(r.saleBlockedBy ?? [])) bump(t.saleBlocksOnMap, block);
    }
  } else {
    const why: OffMapWhy = r.kind === 'other' ? 'not a picture' : !placed && !dated ? 'no place and no date' : !placed ? 'no place' : !dated ? 'no date' : 'other';
    t.offMapWhy[why]++;
  }
}

/** Counts over archive records. `withMark` is the archive's own copyright-free mark of 2018. */
export interface ArchiveCounts {
  records: number;
  withPlace: number;
  withYear: number;
  withPlaceAndYear: number;
  onMap: number;
  withMark: number;
  onMapWithMark: number;
  /** Records that took their picture and rights line from a Commons file. */
  joined: number;
  /** Joined records whose mark cannot be read from the merged file (it shows the Commons licence). 0 when the merge statistics gave the counts. */
  markUnknown: number;
}

export interface ArchiveSummary {
  /** The sources counted here. */
  sources: string[];
  /** Where the mark counts come from. */
  markFrom: 'merge statistics' | 'rights line';
  all: ArchiveCounts;
  perKind: Record<string, ArchiveCounts>;
  perSource: Record<string, ArchiveCounts & { perKind: Record<string, ArchiveCounts> }>;
}

function newArchiveCounts(): ArchiveCounts {
  return { records: 0, withPlace: 0, withYear: 0, withPlaceAndYear: 0, onMap: 0, withMark: 0, onMapWithMark: 0, joined: 0, markUnknown: 0 };
}

function addArchiveCounts(into: ArchiveCounts, from: ArchiveCounts): void {
  for (const key of Object.keys(into) as (keyof ArchiveCounts)[]) into[key] += from[key];
}

function addToArchive(c: ArchiveCounts, r: PlacedImage): void {
  const placed = hasPlace(r);
  const dated = hasYear(r);
  c.records++;
  if (placed) c.withPlace++;
  if (dated) c.withYear++;
  if (placed && dated) c.withPlaceAndYear++;
  if (r.onMap === true) c.onMap++;
  if (typeof r.commonsPageId === 'number') {
    // The rights line of a joined record is the Commons file's: it says nothing about the archive's mark.
    c.joined++;
    c.markUnknown++;
  } else if (r.rightsOpen === true) {
    c.withMark++;
    if (r.onMap === true) c.onMapWithMark++;
  }
}

/** The answer to "how many images for sale are on the map, and how sharp are they". */
export interface ForSaleCounts {
  onMap: number;
  forSaleOnMap: number;
  /** For sale but without a place or a date: not shown anywhere. */
  forSaleOffMap: number;
  /** Images for sale on the map that pass the sharpness rule at each size. */
  sizes: Record<SizeCode, number>;
  /** Images for sale on the map, by how exactly they are placed. */
  precision: Record<Precision, number>;
  /** Open images on the map without a pixel size on record: not for sale until it is looked up. */
  waitingForSizeOnMap: number;
}

function forSaleOf(t: Tally): ForSaleCounts {
  return {
    onMap: t.onMap,
    forSaleOnMap: t.forSaleOnMap,
    forSaleOffMap: t.forSale - t.forSaleOnMap,
    sizes: { ...t.sizesForSaleOnMap },
    precision: { ...t.forSaleOnMapPrecision },
    waitingForSizeOnMap: t.onMapWaitingForSize,
  };
}

export interface ImageCounts {
  images: { all: Tally; perSource: Record<string, SourceTally>; perKind: Record<string, Tally> };
  archive: ArchiveSummary;
  forSale: { all: ForSaleCounts; perSource: Record<string, ForSaleCounts> };
  /** What the merged file holds of Commons: archive records with a Commons picture, and Commons files that are images of their own. */
  commonsInResult: { joinedImages: number; ownImages: number };
}

/** The keys of `o` in the wanted order; keys the order does not know come last, as they were. */
function inOrder<V>(o: Map<string, V>, order: readonly string[]): Record<string, V> {
  const out: Record<string, V> = {};
  for (const key of order) if (o.has(key)) out[key] = o.get(key) as V;
  for (const [key, value] of o) if (!(key in out)) out[key] = value;
  return out;
}

/** Takes the images of the merged file one by one and counts them. */
export function newImageCounter(): { add(r: PlacedImage): void; finish(): ImageCounts } {
  const all = newTally();
  const perSource = new Map<string, { tally: Tally; perKind: Map<string, Tally> }>();
  const perKind = new Map<string, Tally>();
  const archive = new Map<string, Map<string, ArchiveCounts>>();
  let joinedImages = 0;
  let ownImages = 0;

  return {
    add(r) {
      const source = String(r.source);
      const kind = String(r.kind);
      addToTally(all, r);

      let s = perSource.get(source);
      if (!s) perSource.set(source, (s = { tally: newTally(), perKind: new Map() }));
      addToTally(s.tally, r);
      let sk = s.perKind.get(kind);
      if (!sk) s.perKind.set(kind, (sk = newTally()));
      addToTally(sk, r);

      let k = perKind.get(kind);
      if (!k) perKind.set(kind, (k = newTally()));
      addToTally(k, r);

      if (typeof r.commonsPageId === 'number') joinedImages++;
      if (source.startsWith('commons-')) ownImages++;

      if ((ARCHIVE_SOURCES as readonly string[]).includes(source)) {
        let a = archive.get(source);
        if (!a) archive.set(source, (a = new Map()));
        let ak = a.get(kind);
        if (!ak) a.set(kind, (ak = newArchiveCounts()));
        addToArchive(ak, r);
      }
    },
    finish() {
      const sources: Record<string, SourceTally> = {};
      for (const [source, s] of Object.entries(inOrder(perSource, SOURCE_ORDER))) sources[source] = { ...s.tally, perKind: inOrder(s.perKind, KIND_ORDER) };

      const archiveSources: ArchiveSummary['perSource'] = {};
      for (const source of ARCHIVE_SOURCES) {
        const kinds = inOrder(archive.get(source) ?? new Map<string, ArchiveCounts>(), KIND_ORDER);
        const sum = newArchiveCounts();
        for (const counts of Object.values(kinds)) addArchiveCounts(sum, counts);
        archiveSources[source] = { ...sum, perKind: kinds };
      }

      const forSalePerSource: Record<string, ForSaleCounts> = {};
      for (const [source, t] of Object.entries(sources)) forSalePerSource[source] = forSaleOf(t);

      return {
        images: { all, perSource: sources, perKind: inOrder(perKind, KIND_ORDER) },
        archive: archiveSummary(archiveSources, 'rights line'),
        forSale: { all: forSaleOf(all), perSource: forSalePerSource },
        commonsInResult: { joinedImages, ownImages },
      };
    },
  };
}

/** Sums the per-source, per-kind counts into the per-kind and overall counts. */
function archiveSummary(perSource: ArchiveSummary['perSource'], markFrom: ArchiveSummary['markFrom']): ArchiveSummary {
  const all = newArchiveCounts();
  const kinds = new Map<string, ArchiveCounts>();
  for (const source of Object.values(perSource)) {
    const { perKind, ...counts } = source;
    addArchiveCounts(all, counts);
    for (const [kind, c] of Object.entries(perKind)) {
      let sum = kinds.get(kind);
      if (!sum) kinds.set(kind, (sum = newArchiveCounts()));
      addArchiveCounts(sum, c);
    }
  }
  return { sources: Object.keys(perSource), markFrom, all, perKind: inOrder(kinds, KIND_ORDER), perSource };
}

// ---------------------------------------------------------------------------------------------
// Reading the merge statistics and the index manifest. Both files are written by other stages, so
// every field is checked before it is used: a missing field shows as "not counted", never as 0.

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function at(value: unknown, ...path: string[]): unknown {
  let v = value;
  for (const key of path) {
    if (!isObject(v)) return undefined;
    v = v[key];
  }
  return v;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The entries of an object that are numbers; nothing for anything else. */
function numbersOf(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (isObject(value)) for (const [key, v] of Object.entries(value)) if (isCount(v)) out[key] = v;
  return out;
}

/** What this report takes from merge-stats.json. */
export interface MergeFacts {
  /** Records read per source, before the join and the duplicate rule. */
  read: Record<string, number>;
  /** Files read over all Commons sets. null: not counted. */
  commonsFilesRead: number | null;
  /** The merge's counters for the archive's files on Commons (set `commons-saa`). null: not counted. */
  commons: Record<string, number> | null;
  /** The merge's counters for Rijksmuseum records that share a picture. null: not counted. */
  rijksmuseum: Record<string, number> | null;
  /** Images without a place, by the reason the placement step gave. */
  unplaced: Record<string, number>;
  /** Placed images, by the rule that placed them. */
  placedBy: Record<string, number>;
  /** The overall totals of the merge, for comparing with the merged file. */
  all: Record<string, number>;
}

export function mergeFacts(stats: unknown): MergeFacts {
  const read = numbersOf(at(stats, 'read'));
  const commons = isObject(at(stats, 'commons')) ? numbersOf(at(stats, 'commons')) : null;
  const rijksmuseum = isObject(at(stats, 'rijksmuseum')) ? numbersOf(at(stats, 'rijksmuseum')) : null;
  const sets = Object.entries(read).filter(([source]) => source.startsWith('commons-'));
  const commonsFilesRead = sets.length > 0 ? sets.reduce((sum, [, n]) => sum + n, 0) : (commons?.files ?? null);
  return {
    read,
    commonsFilesRead,
    commons,
    rijksmuseum,
    unplaced: numbersOf(at(stats, 'all', 'unplaced')),
    placedBy: numbersOf(at(stats, 'all', 'placedBy')),
    all: numbersOf(at(stats, 'all')),
  };
}

/**
 * The archive counts with the mark taken from the merge statistics. The merge stage sees the
 * archive's own record of a joined image; the merged file only shows the Commons licence.
 * When the statistics lack the mark for any archive source or kind counted here, the own counts
 * are returned as they are.
 */
export function withMergeMarks(own: ArchiveSummary, stats: unknown): ArchiveSummary {
  const marksAt = (...path: string[]): { withMark: number; onMapWithMark: number } | undefined => {
    const withMark = at(stats, 'bySource', ...path, 'withArchiveMark');
    const onMapWithMark = at(stats, 'bySource', ...path, 'onMapWithArchiveMark');
    return isCount(withMark) && isCount(onMapWithMark) ? { withMark, onMapWithMark } : undefined;
  };

  const perSource: ArchiveSummary['perSource'] = {};
  for (const [source, counts] of Object.entries(own.perSource)) {
    const { perKind: ownKinds, ...ownCounts } = counts;
    const sourceMarks = marksAt(source);
    // A source without records may be absent from the statistics: there is nothing to take over.
    if (!sourceMarks && ownCounts.records > 0) return own;
    const perKind: Record<string, ArchiveCounts> = {};
    for (const [kind, c] of Object.entries(ownKinds)) {
      const marks = marksAt(source, 'byKind', kind);
      if (!marks) return own;
      perKind[kind] = { ...c, ...marks, markUnknown: 0 };
    }
    perSource[source] = { ...ownCounts, ...(sourceMarks ?? { withMark: 0, onMapWithMark: 0 }), markUnknown: 0, perKind };
  }
  return archiveSummary(perSource, 'merge statistics');
}

export interface IndexPart {
  /** File name, or folder name ending in `/`. */
  name: string;
  files?: number;
  bytes: number;
  gzipBytes?: number;
  /** Folder parts: images written in the files of the folder. */
  entries?: number;
  /** Folder parts: the file with the most bytes. */
  largest?: { file: string; bytes: number; gzipBytes?: number };
}

/** The parts of the index as the manifest lists them. Nothing for a file of another shape. */
export function indexParts(manifest: unknown): IndexPart[] {
  const parts = at(manifest, 'parts');
  if (!isObject(parts)) return [];
  const out: IndexPart[] = [];
  for (const [name, value] of Object.entries(parts)) {
    if (!isObject(value) || !isCount(value.bytes)) continue;
    const part: IndexPart = { name, bytes: value.bytes };
    if (isCount(value.files)) part.files = value.files;
    if (isCount(value.gzipBytes)) part.gzipBytes = value.gzipBytes;
    if (isCount(value.entries)) part.entries = value.entries;
    const largest = value.largest;
    if (isObject(largest) && typeof largest.file === 'string' && isCount(largest.bytes)) {
      part.largest = { file: largest.file, bytes: largest.bytes };
      if (isCount(largest.gzipBytes)) part.largest.gzipBytes = largest.gzipBytes;
    }
    out.push(part);
  }
  return out;
}

export interface IndexSummary {
  parts: IndexPart[];
  /** Every file of the index but the manifest: from the manifest, or added up from the parts. */
  total: { files: number; bytes: number; gzipBytes: number };
  /** The manifest's own counts (images in the index, cells, …), numbers only. */
  counts: Record<string, number>;
  /** Records the index build could not show as they are. All 0 on good input. */
  problems: Record<string, number>;
  /** The manifest as it is. */
  manifest: unknown;
}

export function indexSummary(manifest: unknown): IndexSummary {
  const parts = indexParts(manifest);
  const given = at(manifest, 'total');
  const total =
    isObject(given) && isCount(given.files) && isCount(given.bytes) && isCount(given.gzipBytes)
      ? { files: given.files, bytes: given.bytes, gzipBytes: given.gzipBytes }
      : {
          files: parts.reduce((sum, p) => sum + (p.files ?? 0), 0),
          bytes: parts.reduce((sum, p) => sum + p.bytes, 0),
          gzipBytes: parts.reduce((sum, p) => sum + (p.gzipBytes ?? 0), 0),
        };
  return { parts, total, counts: numbersOf(at(manifest, 'counts')), problems: numbersOf(at(manifest, 'problems')), manifest };
}

// ---------------------------------------------------------------------------------------------
// The address test: which images count for an address

/** How many images reach an address: over its own street, as pins nearby, and both together (each image once). */
export interface Reach {
  onStreet: number;
  near: number;
  total: number;
}

export interface AddressCounts {
  /** Images for sale. */
  print: Reach;
  /** Images for sale, plus open images that wait for the pixel size of their print file. */
  printOrWaiting: Reach;
  /** Every image on the map. */
  any: Reach;
}

const OTHER = 0;
const WAITING = 1;
const SALE = 2;

/**
 * The images that can count for an address: those on the map with address or street precision.
 * An image placed in an area is left out, whatever street it names and however near its point is.
 */
export class AddressImages {
  /** Area images on the map that were left out of the address test. */
  areaImagesLeftOut = 0;
  /** Per image taken in: for sale, waiting for a pixel size, or neither. */
  private readonly status: number[] = [];
  private readonly byStreet = new Map<string, number[]>();
  private readonly pinLon: number[] = [];
  private readonly pinLat: number[] = [];
  private readonly pinImage: number[] = [];
  private index: KDBush | null = null;

  add(r: Pick<PlacedImage, 'onMap' | 'forSale' | 'placement' | 'group' | 'saleBlockedBy' | 'width' | 'height'>): void {
    const p = r.placement;
    if (r.onMap !== true || !p) return;
    if (p.precision === 'area') {
      this.areaImagesLeftOut++;
      return;
    }
    if (p.precision !== 'address' && p.precision !== 'street') return; // a precision this code does not know counts for nothing
    const image = this.status.length;
    this.status.push(r.forSale === true ? SALE : isWaitingForSize(r) ? WAITING : OTHER);
    for (const uri of new Set(p.streetUris ?? [])) {
      const list = this.byStreet.get(uri);
      if (list) list.push(image);
      else this.byStreet.set(uri, [image]);
    }
    if (p.precision === 'address' && Number.isFinite(p.lon) && Number.isFinite(p.lat)) {
      this.pinLon.push(p.lon);
      this.pinLat.push(p.lat);
      this.pinImage.push(image);
      this.index = null;
    }
  }

  /** The images with an address pin at most `radiusM` metres from the position. */
  private pinsWithin(lon: number, lat: number, radiusM: number): number[] {
    if (this.pinLon.length === 0) return [];
    if (!this.index) {
      const index = new KDBush(this.pinLon.length);
      for (let i = 0; i < this.pinLon.length; i++) index.add(this.pinLon[i], this.pinLat[i]);
      this.index = index.finish();
    }
    // A box that is a little too large, then the exact distance.
    const dLat = radiusM / 110_000;
    const dLon = dLat / Math.cos((lat * Math.PI) / 180);
    const found: number[] = [];
    for (const pin of this.index.range(lon - dLon, lat - dLat, lon + dLon, lat + dLat)) {
      if (distanceM(lon, lat, this.pinLon[pin], this.pinLat[pin]) <= radiusM) found.push(this.pinImage[pin]);
    }
    return found;
  }

  /**
   * The images that count for an address at this position on these streets (the Adamlink streets
   * with the register number of the address's street; none when the street list does not have it).
   */
  countsFor(lon: number, lat: number, streetUris: string[], radiusM: number = ADDRESS_TEST.nearM): AddressCounts {
    const onStreet = new Set<number>();
    for (const uri of streetUris) for (const image of this.byStreet.get(uri) ?? []) onStreet.add(image);
    const near = new Set(this.pinsWithin(lon, lat, radiusM));

    const reach = (counts: (status: number) => boolean): Reach => {
      let street = 0;
      let nearby = 0;
      let both = 0;
      for (const image of onStreet) if (counts(this.status[image])) street++;
      for (const image of near) {
        if (!counts(this.status[image])) continue;
        nearby++;
        if (onStreet.has(image)) both++;
      }
      return { onStreet: street, near: nearby, total: street + nearby - both };
    };
    return {
      print: reach((status) => status === SALE),
      printOrWaiting: reach((status) => status === SALE || status === WAITING),
      any: reach(() => true),
    };
  }
}

// ---------------------------------------------------------------------------------------------
// The address test: which addresses are tested

export type BuildingClass = 'before-1940' | '1940-or-later' | 'unknown-year' | 'no-building';
const BUILDING_CLASSES: readonly BuildingClass[] = ['before-1940', '1940-or-later', 'unknown-year', 'no-building'];

/** Building year at a position: a year, 'unknown' when the register has none, undefined when no building is there. */
export type YearAt = (lon: number, lat: number) => number | 'unknown' | undefined;

export function buildingClass(year: number | 'unknown' | undefined): BuildingClass {
  if (year === undefined) return 'no-building';
  if (year === 'unknown') return 'unknown-year';
  return year < ADDRESS_TEST.prewarBefore ? 'before-1940' : '1940-or-later';
}

/** An address in use that can be drawn for the test. */
export interface TestAddress {
  id: string;
  street: string;
  number: string;
  /** Register number of the street. */
  streetBagId: string;
  lon: number;
  lat: number;
  /** Year of the building at the address point; 'none' when no building outline was found there. */
  building: number | 'unknown' | 'none';
  /** The street was numbered by Weesp, which is part of the municipality since 2022. */
  inWeesp: boolean;
}

export interface Population {
  /** Addresses in today's register, in use or not. */
  addresses: number;
  inUse: number;
  notInUse: number;
  /** Addresses in use, by the building at their point. */
  perClass: Record<BuildingClass, number>;
  /** Addresses in use on streets numbered by Weesp. */
  inWeesp: number;
}

export interface Candidates {
  /** Addresses in use in a building with a known year before 1940. */
  prewar: TestAddress[];
  /** Every other address in use: built in 1940 or later, year unknown, or no building found. */
  rest: TestAddress[];
}

/** Sorts today's addresses in use into the two groups the samples are drawn from. */
export async function collectAddresses(addresses: Iterable<BagAddress> | AsyncIterable<BagAddress>, yearAt: YearAt): Promise<Candidates & { population: Population }> {
  const population: Population = { addresses: 0, inUse: 0, notInUse: 0, perClass: zeros(BUILDING_CLASSES), inWeesp: 0 };
  const prewar: TestAddress[] = [];
  const rest: TestAddress[] = [];
  for await (const a of addresses) {
    population.addresses++;
    if (a.status !== IN_USE) {
      population.notInUse++;
      continue;
    }
    population.inUse++;
    const year = yearAt(a.lon, a.lat);
    const cls = buildingClass(year);
    population.perClass[cls]++;
    const inWeesp = a.streetBagId.startsWith(WEESP_PREFIX);
    if (inWeesp) population.inWeesp++;
    const candidate: TestAddress = { id: a.id, street: a.street, number: a.number, streetBagId: a.streetBagId, lon: a.lon, lat: a.lat, building: year ?? 'none', inWeesp };
    (cls === 'before-1940' ? prewar : rest).push(candidate);
  }
  return { population, prewar, rest };
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Draws the two samples. The candidates are put in the order of their register number first, so
 * the same seed gives the same addresses whatever order the address file came in.
 */
export function drawSamples(candidates: Candidates, n: number = ADDRESS_TEST.perSample, seed: number = ADDRESS_TEST.seed): Candidates {
  return {
    prewar: sampleN([...candidates.prewar].sort(byId), n, seed),
    rest: sampleN([...candidates.rest].sort(byId), n, seed),
  };
}

// ---------------------------------------------------------------------------------------------
// The address test itself

export interface AddressResult extends TestAddress, AddressCounts {
  /** The Adamlink streets with the register number of this address's street. Empty: the street list does not have it. */
  streetUris: string[];
  hasPrint: boolean;
  hasPrintOrWaiting: boolean;
  hasAny: boolean;
}

/** How the addresses with a result got it. */
export interface Via {
  streetOnly: number;
  nearOnly: number;
  both: number;
}

export interface SampleResult {
  /** Addresses the sample was drawn from. */
  candidates: number;
  tested: number;
  withPrint: number;
  /** With a print to offer, or with an open image that waits for its pixel size: the most `withPrint` can become. */
  withPrintOrWaiting: number;
  withAny: number;
  /** Shares of the tested addresses, 0 to 1. */
  sharePrint: number;
  sharePrintOrWaiting: number;
  shareAny: number;
  printVia: Via;
  anyVia: Via;
  /** The tested addresses by the building at their point. */
  perClass: Record<BuildingClass, number>;
  inWeesp: number;
  /** Tested addresses whose street is not in the street list: only the 150 m rule can reach them. */
  streetNotInList: number;
  /** Every tested address, by street and number. */
  addresses: AddressResult[];
}

export interface AddressTestResult {
  seed: number;
  perSample: number;
  nearM: number;
  prewarBefore: number;
  population: Population;
  /** Addresses in buildings from before 1940. */
  prewar: SampleResult;
  /** All other addresses. */
  rest: SampleResult;
  /** Area images on the map: never counted for an address. */
  areaImagesLeftOut: number;
  checkpoint: { needed: number; have: number; reached: boolean };
}

function byStreetAndNumber(a: TestAddress, b: TestAddress): number {
  if (a.street !== b.street) return a.street < b.street ? -1 : 1;
  const na = Number.parseInt(a.number, 10);
  const nb = Number.parseInt(b.number, 10);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  if (a.number !== b.number) return a.number < b.number ? -1 : 1;
  return byId(a, b);
}

function via(results: AddressResult[], pick: (r: AddressResult) => Reach): Via {
  const out: Via = { streetOnly: 0, nearOnly: 0, both: 0 };
  for (const r of results) {
    const reach = pick(r);
    if (reach.onStreet > 0 && reach.near > 0) out.both++;
    else if (reach.onStreet > 0) out.streetOnly++;
    else if (reach.near > 0) out.nearOnly++;
  }
  return out;
}

function testSample(candidates: TestAddress[], drawn: TestAddress[], images: AddressImages, streetsOf: Map<string, string[]>): SampleResult {
  const addresses: AddressResult[] = [...drawn].sort(byStreetAndNumber).map((a) => {
    const streetUris = streetsOf.get(a.streetBagId) ?? [];
    const counts = images.countsFor(a.lon, a.lat, streetUris);
    return { ...a, streetUris, ...counts, hasPrint: counts.print.total > 0, hasPrintOrWaiting: counts.printOrWaiting.total > 0, hasAny: counts.any.total > 0 };
  });
  const tested = addresses.length;
  const count = (test: (a: AddressResult) => boolean): number => addresses.reduce((n, a) => n + (test(a) ? 1 : 0), 0);
  const share = (n: number): number => (tested === 0 ? 0 : n / tested);
  const withPrint = count((a) => a.hasPrint);
  const withPrintOrWaiting = count((a) => a.hasPrintOrWaiting);
  const withAny = count((a) => a.hasAny);
  const perClass = zeros(BUILDING_CLASSES);
  for (const a of addresses) perClass[buildingClass(a.building === 'none' ? undefined : a.building)]++;
  return {
    candidates: candidates.length,
    tested,
    withPrint,
    withPrintOrWaiting,
    withAny,
    sharePrint: share(withPrint),
    sharePrintOrWaiting: share(withPrintOrWaiting),
    shareAny: share(withAny),
    printVia: via(addresses, (a) => a.print),
    anyVia: via(addresses, (a) => a.any),
    perClass,
    inWeesp: count((a) => a.inWeesp),
    streetNotInList: count((a) => a.streetUris.length === 0),
    addresses,
  };
}

/** Draws the samples and looks at every drawn address. */
export function addressTest(
  input: Candidates & { population: Population },
  images: AddressImages,
  streets: StreetIndex,
  opts: { perSample?: number; seed?: number } = {},
): AddressTestResult {
  const perSample = opts.perSample ?? ADDRESS_TEST.perSample;
  const seed = opts.seed ?? ADDRESS_TEST.seed;
  // The address's own street: the Adamlink street that carries the register number of its street.
  const streetsOf = new Map<string, string[]>();
  for (const s of streets.all) {
    if (s.bagId === undefined) continue;
    const list = streetsOf.get(s.bagId);
    if (list) list.push(s.uri);
    else streetsOf.set(s.bagId, [s.uri]);
  }
  const drawn = drawSamples(input, perSample, seed);
  const prewar = testSample(input.prewar, drawn.prewar, images, streetsOf);
  const rest = testSample(input.rest, drawn.rest, images, streetsOf);
  return {
    seed,
    perSample,
    nearM: ADDRESS_TEST.nearM,
    prewarBefore: ADDRESS_TEST.prewarBefore,
    population: input.population,
    prewar,
    rest,
    areaImagesLeftOut: images.areaImagesLeftOut,
    checkpoint: { needed: ADDRESS_TEST.checkpoint, have: prewar.withPrint, reached: prewar.withPrint >= ADDRESS_TEST.checkpoint },
  };
}

/**
 * What is missing in the lookups of the address test, in words. Empty when all of them loaded.
 * Without streets, addresses or building years the test has nothing to test: its "0 of 0" is
 * then not a result, and the report must say so.
 */
export function lookupProblems(lookups: { streets: number }, population: Population): string[] {
  const problems: string[] = [];
  if (lookups.streets === 0) problems.push('the street list is empty');
  if (population.inUse === 0) problems.push("today's address register has no address in use");
  else if (population.perClass['before-1940'] + population.perClass['1940-or-later'] === 0) problems.push('no address in use has a building year');
  return problems;
}

// ---------------------------------------------------------------------------------------------
// The report

export interface InputFile {
  /** Path from the repository root. */
  path: string;
  found: boolean;
  /** When the file was last written. */
  changedAt?: string;
}

export interface Step1Report {
  madeAt: string;
  inputs: { placed: InputFile; mergeStats: InputFile; manifest: InputFile; maps: InputFile };
  /** Things a reader must know before trusting the numbers: missing files, files that do not belong together. */
  notes: string[];
  /** Counted in the merged file. */
  images: ImageCounts['images'];
  archive: ArchiveSummary;
  commons: {
    /** Files read over all Commons sets, from the merge statistics. null: not counted. */
    filesRead: number | null;
    /** Files read per Commons set, from the merge statistics. */
    perSet: Record<string, number>;
    /** The merge's own counters for the archive's files on Commons. null: not counted. */
    counted: Record<string, number> | null;
    /** In the merged file: archive records with a Commons picture. */
    joinedImages: number;
    /** In the merged file: Commons files that are images of their own. */
    ownImages: number;
  };
  forSale: ImageCounts['forSale'];
  addressTest: AddressTestResult;
  /** From the merge statistics: records read per source, why no place was found, which rule placed the others. */
  merge: { read: Record<string, number>; rijksmuseum: Record<string, number> | null; unplaced: Record<string, number>; placedBy: Record<string, number> };
  lookups: { streets: number; streetsWithLine: number; streetsWithFirstYear: number; streetsWithRegisterNumber: number };
  index: IndexSummary | null;
  /** maps.json as `maps:check` wrote it. */
  maps: unknown | null;
  /** merge-stats.json as the merge stage wrote it. */
  mergeStats: unknown | null;
}

export interface MeasurePaths {
  /** Paths in the report are given from here. */
  root: string;
  placed: string;
  mergeStats: string;
  manifest: string;
  maps: string;
  outDir: string;
  /** The statistics of the Rijksmuseum normalize stage: they say whether its harvests were finished. Not there: nothing is said. */
  rijksmuseumStats?: string;
  /** The statistics of the Commons normalize stage: they say how many folder listings were complete. */
  commonsStats?: string;
}

export const MEASURE_PATHS: MeasurePaths = {
  root: ROOT,
  placed: join(WORK, 'placed.jsonl.gz'),
  mergeStats: join(WORK, 'merge-stats.json'),
  manifest: join(OUT, 'index', 'manifest.json'),
  maps: join(OUT, 'report', 'maps.json'),
  outDir: join(OUT, 'report'),
  rijksmuseumStats: join(WORK, 'rijksmuseum', 'normalize-stats.json'),
  commonsStats: join(WORK, 'commons', 'normalize-stats.json'),
};

/** The lookups of the address test. A real run loads them from data/work/geo. */
export interface MeasureDeps {
  streets: StreetIndex;
  yearAt: YearAt;
  addresses: Iterable<BagAddress> | AsyncIterable<BagAddress>;
  now?: () => Date;
  log?: (line: string) => void;
}

/** The merge writes its statistics right after the images: further apart than this, they are not from one run. */
const SAME_RUN_MS = 15 * 60 * 1000;
/** The totals compared between the merge statistics and the merged file. */
const COMPARED = ['total', 'withPlace', 'withYear', 'onMap', 'forSale', 'forSaleOnMap'] as const;

function fileTime(path: string): Date | undefined {
  try {
    const s = statSync(path);
    return s.isFile() ? s.mtime : undefined;
  } catch {
    return undefined;
  }
}

async function readOptionalJson(path: string, root: string): Promise<{ file: InputFile; time?: Date; value: unknown | null }> {
  const shown = relative(root, path);
  const time = fileTime(path);
  if (!time) return { file: { path: shown, found: false }, value: null };
  try {
    return { file: { path: shown, found: true, changedAt: time.toISOString() }, time, value: JSON.parse(await fsp.readFile(path, 'utf8')) as unknown };
  } catch (e) {
    throw new Error(`${shown}: cannot be read as JSON (${(e as Error).message})`);
  }
}

/**
 * What was still being fetched when the records were read, as notes for the reader: a harvest
 * that is not finished makes every number of its source a number "so far".
 *
 * `rijksmuseumStats` and `commonsStats` are the statistics files of the two normalize stages,
 * `read` the records read per source. A file that is missing or has another shape says nothing.
 */
export function harvestNotes(rijksmuseumStats: unknown, commonsStats: unknown, read: Record<string, number>): string[] {
  const notes: string[] = [];
  const harvests = at(rijksmuseumStats, 'harvests');
  for (const harvest of Array.isArray(harvests) ? harvests.filter(isObject) : []) {
    if (harvest.done !== false || typeof harvest.dir !== 'string') continue;
    // The name of the set is the last folder of the path; the path itself belongs to one machine.
    const set = harvest.dir.split(/[\\/]/).filter((part) => part !== '').pop() ?? '';
    const pages = isCount(harvest.pages) ? ` (${num(harvest.pages)} pages so far)` : '';
    notes.push(
      `The harvest of the Rijksmuseum set "${set}" was not finished when its records were read${pages}: more records can follow, so the Rijksmuseum numbers in this report are numbers so far.`,
    );
  }
  const listings = at(commonsStats, 'listings');
  const complete = at(commonsStats, 'listingsComplete');
  if (isCount(listings) && isCount(complete) && complete < listings) {
    notes.push(`${num(complete)} of the ${num(listings)} folder listings of Wikimedia Commons were complete when the files were read: more files can follow, so the Commons numbers in this report are numbers so far.`);
  }
  const empty = Object.entries(read)
    .filter(([source, n]) => source.startsWith('commons-') && n === 0)
    .map(([source]) => sourceName(source));
  if (empty.length > 0) {
    notes.push(`No file was read from ${empty.join(' and ')}: ${empty.length === 1 ? 'that set is' : 'those sets are'} not fetched yet, and add nothing to this report.`);
  }
  return notes;
}

/** Reads the files of the run, counts, runs the address test and returns the report. Writes nothing. */
export async function buildReport(paths: MeasurePaths, deps: MeasureDeps): Promise<Step1Report> {
  const log = deps.log ?? (() => {});
  const shown = (path: string): string => relative(paths.root, path);
  const notes: string[] = [];

  const placedTime = fileTime(paths.placed);
  if (!placedTime) throw new Error(`${shown(paths.placed)} is missing: run "npm run pipeline -- merge" first`);
  const mergeStats = await readOptionalJson(paths.mergeStats, paths.root);
  const manifest = await readOptionalJson(paths.manifest, paths.root);
  const maps = await readOptionalJson(paths.maps, paths.root);

  // 1. The images.
  const counter = newImageCounter();
  const addressImages = new AddressImages();
  let read = 0;
  for await (const r of readJsonl<PlacedImage>(paths.placed)) {
    counter.add(r);
    addressImages.add(r);
    read++;
    if (read % 100_000 === 0) log(`${read} images read`);
  }
  const counts = counter.finish();
  log(`${read} images read, ${counts.images.all.onMap} on the map, ${counts.images.all.forSaleOnMap} of those for sale`);

  // 2. What the merge stage counted.
  const facts = mergeFacts(mergeStats.value);
  if (!mergeStats.file.found) {
    notes.push(
      `merge-stats.json was not found (${mergeStats.file.path}). Missing in this report: the number of records and Commons files read, the reasons why no place was found, and the copyright-free mark of archive records that took their picture from Commons.`,
    );
  } else {
    const compared = COMPARED.filter((key) => isCount(facts.all[key]));
    const differ = compared.filter((key) => facts.all[key] !== counts.images.all[key]);
    if (compared.length === 0) {
      notes.push(`merge-stats.json could not be compared with placed.jsonl.gz: it has none of the totals this report knows (all.${COMPARED.join(', all.')}).`);
    } else if (differ.length > 0) {
      notes.push(
        `merge-stats.json does not count the same as placed.jsonl.gz (${differ.map((key) => `${key} ${facts.all[key]} against ${counts.images.all[key]}`).join(', ')}): the two files are not from one run of the merge stage. ` +
          'The tables use the counts of placed.jsonl.gz; rows that come from the merge statistics may be out of date.',
      );
    }
    const apartMs = Math.abs((mergeStats.time as Date).getTime() - placedTime.getTime());
    if (apartMs > SAME_RUN_MS) {
      notes.push(`merge-stats.json and placed.jsonl.gz were written ${Math.round(apartMs / 60_000)} minutes apart: the statistics may come from another run of the merge stage.`);
    }
  }
  const archive = withMergeMarks(counts.archive, mergeStats.value);

  // 3. The address test.
  const candidates = await collectAddresses(deps.addresses, deps.yearAt);
  log(`${candidates.population.inUse} addresses in use: ${candidates.prewar.length} in buildings from before ${ADDRESS_TEST.prewarBefore}, ${candidates.rest.length} others`);
  const test = addressTest(candidates, addressImages, deps.streets);
  const streets = deps.streets.all;
  const lookups = {
    streets: streets.length,
    streetsWithLine: streets.filter((s) => s.lines.length > 0).length,
    streetsWithFirstYear: streets.filter((s) => s.since !== undefined).length,
    streetsWithRegisterNumber: streets.filter((s) => s.bagId !== undefined).length,
  };
  const missing = lookupProblems(lookups, test.population);
  if (missing.length > 0) {
    notes.push(`The address test cannot be used in this run: ${missing.join(', ')}. Run "npm run pipeline -- build:geo" first, then this stage again.`);
  }

  // 4. The index.
  let index: IndexSummary | null = null;
  if (!manifest.file.found) {
    notes.push(`manifest.json was not found (${manifest.file.path}): the index for the web app is not built yet. Run "npm run pipeline -- index".`);
  } else {
    index = indexSummary(manifest.value);
    if ((manifest.time as Date).getTime() < placedTime.getTime()) {
      notes.push('The index is older than the merged images (placed.jsonl.gz): its sizes belong to an earlier set of images. Run "npm run pipeline -- index" again.');
    } else if (isCount(index.counts.images) && index.counts.images !== counts.images.all.onMap) {
      notes.push(`The index holds ${index.counts.images} images, while placed.jsonl.gz has ${counts.images.all.onMap} on the map: the index was not built from this file, or it left images out.`);
    }
    const problems = Object.entries(index.problems).filter(([, n]) => n !== 0);
    if (problems.length > 0) notes.push(`The index build reports records it could not show as they are: ${problems.map(([key, n]) => `${key}: ${n}`).join(', ')}.`);
  }

  // 5. The maps.
  if (!maps.file.found) notes.push(`maps.json was not found (${maps.file.path}): run "npm run pipeline -- maps:check" to add the map table.`);

  // 6. What was still being fetched when the records were read.
  const rijksmuseumStats = paths.rijksmuseumStats === undefined ? null : (await readOptionalJson(paths.rijksmuseumStats, paths.root)).value;
  const commonsStats = paths.commonsStats === undefined ? null : (await readOptionalJson(paths.commonsStats, paths.root)).value;
  notes.push(...harvestNotes(rijksmuseumStats, commonsStats, facts.read));

  return {
    madeAt: (deps.now?.() ?? new Date()).toISOString(),
    inputs: {
      placed: { path: shown(paths.placed), found: true, changedAt: placedTime.toISOString() },
      mergeStats: mergeStats.file,
      manifest: manifest.file,
      maps: maps.file,
    },
    notes,
    images: counts.images,
    archive,
    commons: {
      filesRead: facts.commonsFilesRead,
      perSet: Object.fromEntries(Object.entries(facts.read).filter(([source]) => source.startsWith('commons-'))),
      counted: facts.commons,
      joinedImages: counts.commonsInResult.joinedImages,
      ownImages: counts.commonsInResult.ownImages,
    },
    forSale: counts.forSale,
    addressTest: test,
    merge: { read: facts.read, rijksmuseum: facts.rijksmuseum, unplaced: facts.unplaced, placedBy: facts.placedBy },
    lookups,
    index,
    maps: maps.value,
    mergeStats: mergeStats.value,
  };
}

// ---------------------------------------------------------------------------------------------
// step1.md: the same numbers as a page of text

const UNPLACED_NAMES: Record<string, string> = {
  'no place': 'No street, building or area is linked or named',
  'several places': 'Several places are named, too far apart to choose one',
  'ambiguous name': 'The name belongs to more than one street',
  'no geometry': 'The street or place is known, but has no position',
  'other town': 'The text names another town',
  'coordinates outside the area': 'The coordinates lie outside Amsterdam',
};

const COMMONS_ROWS: [key: string, label: string][] = [
  ['files', 'Files read'],
  ['withLicence', 'With a licence'],
  ['open', 'With an open licence (public domain or CC0)'],
  ['withPixelSize', 'With a pixel size'],
  ['withImageNumber', 'With an archive image number'],
  ['joined', 'Joined to an archive record: one image, place and date from the archive, picture from Commons'],
  ['keptArchiveRights', 'Matched to an archive record with the mark, but not open on Commons: the file is not used'],
  ['sameNumberDropped', 'Left out: a larger file has the same image number'],
  ['ownImage', 'Kept as an image of its own'],
  ['ownImageNoNumber', 'of those: without an image number'],
  ['ownImageNoArchiveRecord', 'of those: the number is not in the archive copy'],
  ['ownImageNotJoined', 'of those: the number is on the do-not-join list (the file shows another picture)'],
  ['yearsFromCommons', 'Archive records that got their date from the file'],
  ['placeFromCommons', 'Archive records that got their place from the file'],
];

const INDEX_COUNT_ROWS: [key: string, label: string][] = [
  ['images', 'Images in the index'],
  ['address', 'of those: at an address'],
  ['street', 'of those: on a street'],
  ['area', 'of those: in an area'],
  ['forSale', 'Images for sale in the index'],
  ['withPicture', 'Images with a small picture to show'],
  ['streets', 'Streets with at least one image'],
  ['streetsWithLine', 'of those: drawn as a line'],
  ['streetsAsPoint', 'of those: drawn as a point'],
  ['streetsWithoutShape', 'of those: not drawn, the street list has no line or point for them'],
  ['areas', 'Areas with at least one image'],
  ['points', 'Address points with at least one image'],
  ['cells', 'Map cells with address images'],
];

const CLASS_NAMES: Record<BuildingClass, string> = {
  'before-1940': 'In a building from before 1940',
  '1940-or-later': 'In a building from 1940 or later',
  'unknown-year': 'In a building without a known year',
  // The building lookup knows buildings that stand or stood. A building that is planned or being
  // built is not in it: its addresses fall in this class, with the addresses that have no outline at all.
  'no-building': 'No finished building at the address point (planned or being built, or no outline there)',
};

function num(n: number): string {
  const sign = n < 0 ? '-' : '';
  const [whole, fraction] = String(Math.abs(n)).split('.');
  return sign + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? `.${fraction}` : '');
}

/** A share as per cent: "83.3%", "100%", "0%". */
function pct(part: number, whole: number, digits = 1): string {
  if (whole === 0) return '0%';
  return `${((part / whole) * 100).toFixed(digits).replace(/\.0+$/, '')}%`;
}

function withShare(part: number, whole: number, digits = 1): string {
  return `${num(part)} (${pct(part, whole, digits)})`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

type Cell = string | number | null | undefined;

function cellText(value: Cell): string {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'number') return num(value);
  return value.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|');
}

/** A Markdown table. The first column is text, the others are numbers, unless `text` names more text columns. */
function table(head: string[], rows: Cell[][], text: number[] = [0]): string[] {
  return [
    `| ${head.join(' | ')} |`,
    `| ${head.map((_, i) => (text.includes(i) ? '---' : '---:')).join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cellText).join(' | ')} |`),
    '',
  ];
}

function sourceName(source: string): string {
  return nameOf(SOURCE_NAMES, source);
}

function byCountThenName(counts: Record<string, number>): [string, number][] {
  return Object.entries(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

function buildingText(building: TestAddress['building']): string {
  return building === 'none' ? 'no finished building' : building === 'unknown' ? 'year unknown' : String(building);
}

/** The checkpoint in one or two sentences. Without a pre-war address to test there is no result to call reached or not. */
function checkpointText(t: AddressTestResult): string {
  const asked = `The plan asks for at least ${t.checkpoint.needed} of the ${num(t.perSample)} pre-war addresses with a print to offer.`;
  if (t.prewar.tested === 0) return `${asked} No pre-war address could be drawn, so the checkpoint cannot be judged in this run.`;
  return `${asked} The result is ${num(t.checkpoint.have)}: the checkpoint is ${t.checkpoint.reached ? 'reached' : 'not reached'}.`;
}

/** The report as a page a non-programmer can read: one heading per question, one table per answer. */
export function renderMarkdown(r: Step1Report): string {
  const L: string[] = [];
  const all = r.images.all;
  const t = r.addressTest;
  const mapList = (isObject(r.maps) && Array.isArray(r.maps.maps) ? r.maps.maps : []).filter(isObject);
  const mapsOk = mapList.filter((m) => m.ok === true).length;
  const sampleSize = `${num(t.perSample)}`;

  L.push('# Step 1: what the data check found', '');
  L.push(
    `Made on ${r.madeAt.slice(0, 10)} at ${r.madeAt.slice(11, 16)} UTC by "npm run pipeline -- measure", from the files of the last pipeline run. ` +
      'An image is "on the map" when it has a place and a date and is a picture. Every table says what its numbers count.',
    '',
  );

  // --- In short
  L.push('## In short', '');
  L.push(`- **Images.** The merged file holds ${num(all.total)} images. ${withShare(all.onMap, all.total)} of them are on the map.`);
  L.push(
    `- **For sale.** ${num(all.forSaleOnMap)} images on the map can be offered as a print.` +
      (all.onMapWaitingForSize > 0
        ? ` ${num(all.onMapWaitingForSize)} more are open images without a pixel size on record: they do not count as for sale until the size is known.`
        : ''),
  );
  L.push(
    `- **Address test.** ${num(t.prewar.withPrint)} of ${num(t.prewar.tested)} addresses in buildings from before ${t.prewarBefore} have a print to offer (${pct(t.prewar.withPrint, t.prewar.tested, 0)}), ` +
      `and ${num(t.rest.withPrint)} of ${num(t.rest.tested)} addresses in the rest of the city (${pct(t.rest.withPrint, t.rest.tested, 0)}).` +
      (t.prewar.withPrintOrWaiting > t.prewar.withPrint || t.rest.withPrintOrWaiting > t.rest.withPrint
        ? ` When every open image without a pixel size turns out sharp enough, that becomes at most ${num(t.prewar.withPrintOrWaiting)} and ${num(t.rest.withPrintOrWaiting)}.`
        : '') +
      ` Any image at all, for sale or not: ${num(t.prewar.withAny)} of ${num(t.prewar.tested)} (${pct(t.prewar.withAny, t.prewar.tested, 0)}) and ${num(t.rest.withAny)} of ${num(t.rest.tested)} (${pct(t.rest.withAny, t.rest.tested, 0)}).`,
  );
  L.push(`- **Checkpoint.** ${checkpointText(t)}`);
  L.push(mapList.length > 0 ? `- **Maps.** ${mapsOk} of ${mapList.length} maps load.` : '- **Maps.** The map check has not been run.');
  L.push(
    r.index
      ? `- **Index.** The index for the web app takes ${megabytes(r.index.total.bytes)} in ${num(r.index.total.files)} files, and ${megabytes(r.index.total.gzipBytes)} when packed.`
      : '- **Index.** The index for the web app is not built yet.',
  );
  L.push('');
  if (r.notes.length > 0) {
    L.push('### Read this first', '');
    for (const note of r.notes) L.push(`- ${note}`);
    L.push('');
  }

  // --- 1. Commons
  L.push('## 1. Can Wikimedia Commons be read?', '');
  if (r.commons.filesRead === null) {
    L.push('The merge statistics are not there, so the number of files read is not known. The table shows what the merged file holds.', '');
  } else {
    L.push(
      r.commons.filesRead > 0
        ? `Yes. ${num(r.commons.filesRead)} files were read from Wikimedia Commons. The tables show how many of them carry a licence, a pixel size and an archive image number.`
        : 'No file from Wikimedia Commons has been read yet.',
      '',
    );
    const sets = Object.entries(r.commons.perSet);
    if (sets.length > 0) {
      L.push(...table(['Set of files', 'Files read'], [...sets.map(([source, n]): Cell[] => [sourceName(source), n]), ['All sets', r.commons.filesRead]]));
    }
  }
  if (r.commons.counted) {
    const counted = r.commons.counted;
    L.push('The uploads of the Stadsarchief are the files that can be joined to an archive record. This is what they carry, and what was done with them:', '');
    L.push(...table(['Uploads of the Stadsarchief on Commons', 'Files'], COMMONS_ROWS.filter(([key]) => isCount(counted[key])).map(([key, label]): Cell[] => [label, counted[key]])));
  }
  // The table above counts the uploads of the Stadsarchief only; the other sets add their own images here.
  const ownPerSet = Object.entries(r.images.perSource).filter(([source, c]) => source.startsWith('commons-') && c.total > 0);
  L.push(
    ...table(
      ['In the merged file', 'Images'],
      [
        ['Archive records that show a picture from Commons', r.commons.joinedImages],
        ['Commons files that are an image of their own, from all sets', r.commons.ownImages],
        ...(ownPerSet.length > 1 ? ownPerSet.map(([source, c]): Cell[] => [`of those: ${sourceName(source)}`, c.total]) : []),
      ],
    ),
  );

  // --- 2. Archive records
  const archive = r.archive;
  const markKnown = archive.markFrom === 'merge statistics';
  L.push('## 2. How many archive records have a place and a date?', '');
  L.push(
    `Archive records are the records of the Stadsarchief Amsterdam. Of ${num(archive.all.records)} records, ${withShare(archive.all.onMap, archive.all.records)} are on the map. ` +
      `${num(archive.all.withMark)} carry the archive's copyright-free mark, and ${num(archive.all.onMapWithMark)} of those are on the map.`,
    '',
  );
  const archiveHead = ['Records', 'With a place', 'With a date', 'On the map (place and date)', 'With the copyright-free mark', 'On the map with the mark'];
  const archiveRow = (c: ArchiveCounts): Cell[] => [c.records, c.withPlace, c.withYear, c.onMap, c.withMark, c.onMapWithMark, ...(markKnown ? [] : [c.markUnknown])];
  const archiveExtra = markKnown ? [] : ['Mark not known (picture from Commons)'];
  L.push(
    ...table(
      ['Kind of image', ...archiveHead, ...archiveExtra],
      [...Object.entries(archive.perKind).map(([kind, c]): Cell[] => [nameOf(KIND_NAMES, kind), ...archiveRow(c)]), ['All kinds', ...archiveRow(archive.all)]],
    ),
  );
  L.push(...table(['Set of records', ...archiveHead, ...archiveExtra], Object.entries(archive.perSource).map(([source, c]): Cell[] => [sourceName(source), ...archiveRow(c)])));
  L.push(
    markKnown
      ? 'The mark is the line "Auteursrechtvrij" in the archive\'s own record. The mark counts come from the step that merges the sources: it also sees the archive record behind an image that took its picture from Commons.'
      : `The mark is the line "Auteursrechtvrij" in the archive's own record. ${num(archive.all.markUnknown)} records took their picture from Commons and show the Commons licence instead: whether they carry the mark is not known in this run.`,
    '',
  );
  if (archive.all.withPlaceAndYear !== archive.all.onMap) {
    L.push(`${num(archive.all.withPlaceAndYear - archive.all.onMap)} records have a place and a date but are not on the map, because they are not a picture.`, '');
  }
  // Section 5 counts a record in the rights group of the picture it shows. A record with the mark
  // that shows its Commons picture is in the group of that picture, not in group 2.
  const inGroup2 = ARCHIVE_SOURCES.reduce((sum, source) => sum + (r.images.perSource[source]?.onMapGroup['2'] ?? 0), 0);
  const elsewhere = archive.all.onMapWithMark - inGroup2;
  if (markKnown && elsewhere > 0) {
    L.push(
      `Of the ${num(archive.all.onMapWithMark)} records on the map with the mark, ${num(inGroup2)} ${inGroup2 === 1 ? 'is' : 'are'} in rights group 2 of section 5. ` +
        `The other ${num(elsewhere)} ${elsewhere === 1 ? 'shows' : 'show'} a picture from Commons and ${elsewhere === 1 ? 'is' : 'are'} counted there in the group of that picture.`,
      '',
    );
  }

  // --- 3. For sale
  const sale = r.forSale;
  const sizeHead = SIZES.map((size) => `Sharp enough for ${size.replace('x', ' × ')} cm`);
  const saleRow = (c: ForSaleCounts): Cell[] => [c.onMap, c.forSaleOnMap, ...SIZES.map((size) => c.sizes[size]), c.waitingForSizeOnMap];
  L.push('## 3. How many images for sale are on the map, and how sharp are they?', '');
  L.push(
    `${num(sale.all.forSaleOnMap)} images are for sale and on the map. An image is for sale when its source states public domain or CC0, a print file can be downloaded openly, ` +
      'at least one print size reaches 150 pixels per inch, and no rule holds it back (the years 1940 to 1945, a sensitive subject, an unchecked image from 1946 or later, a maker who died less than 70 years ago).',
    '',
  );
  L.push(
    ...table(
      ['Source', 'Images on the map', 'For sale and on the map', ...sizeHead, 'Open, no pixel size on record'],
      [...Object.entries(sale.perSource).map(([source, c]): Cell[] => [sourceName(source), ...saleRow(c)]), ['All sources', ...saleRow(sale.all)]],
    ),
  );
  L.push(
    'The size columns count images for sale on the map. A picture that is sharp enough for a large size is also counted under the smaller sizes. ' +
      'The last column counts open images on the map that are held back only because their print file has no pixel size on record. They are not for sale until the size is known, and become for sale when it passes.',
    '',
  );
  L.push(
    ...table(
      ['Where the images for sale sit', 'Images'],
      [
        ...PRECISIONS.map((precision): Cell[] => [PRECISION_NAMES[precision], sale.all.precision[precision]]),
        ['For sale, but not on the map (no place or no date)', sale.all.forSaleOffMap],
      ],
    ),
  );

  // --- 4. Address test
  const sampleRow = (name: string, s: SampleResult): Cell[] => [
    name,
    s.candidates,
    s.tested,
    withShare(s.withPrint, s.tested, 0),
    withShare(s.withPrintOrWaiting, s.tested, 0),
    withShare(s.withAny, s.tested, 0),
  ];
  const margin = Math.ceil(1.96 * Math.sqrt(0.25 / Math.max(1, Math.min(t.prewar.tested, t.rest.tested))) * 100);
  L.push('## 4. How many addresses have something to show?', '');
  L.push(
    `The test draws ${sampleSize} addresses at random from the addresses in use in buildings from before ${t.prewarBefore}, and ${sampleSize} from all other addresses in use. ` +
      `The draw uses seed ${t.seed}, so every run tests the same addresses as long as the address register and the building years are the same.`,
    '',
  );
  L.push(
    `An address has **a print to offer** when an image for sale is on its own street, or is pinned to an address within ${t.nearM} m. ` +
      'It has **any image** when the same holds for any image on the map, for sale or not. ' +
      `An image that is only placed in an area (a water, a neighbourhood) never counts for an address; ${num(t.areaImagesLeftOut)} such images were left out.`,
    '',
  );
  L.push(
    ...table(
      ['Sample', 'Addresses to draw from', 'Addresses tested', 'With a print to offer', 'With a print to offer when every missing pixel size passes (at most)', 'With any image'],
      [sampleRow(`Buildings from before ${t.prewarBefore}`, t.prewar), sampleRow('Rest of the city', t.rest)],
    ),
  );
  L.push(
    `Each share comes from ${sampleSize} addresses, so it can be off by about ${margin} percentage points either way. ` +
      'The column "when every missing pixel size passes" also counts open images without a pixel size on record: it is the most the column before it can become.',
    '',
  );
  L.push(`**Checkpoint.** ${checkpointText(t)}`, '');
  const viaCells = (v: Via, tested: number): Cell[] => [v.streetOnly, v.nearOnly, v.both, tested - v.streetOnly - v.nearOnly - v.both];
  L.push(
    ...table(
      ['How the address got its result', 'Only through its own street', `Only through a pin within ${t.nearM} m`, 'Through both', 'Nothing found'],
      [
        [`Before ${t.prewarBefore}: a print to offer`, ...viaCells(t.prewar.printVia, t.prewar.tested)],
        [`Before ${t.prewarBefore}: any image`, ...viaCells(t.prewar.anyVia, t.prewar.tested)],
        ['Rest of the city: a print to offer', ...viaCells(t.rest.printVia, t.rest.tested)],
        ['Rest of the city: any image', ...viaCells(t.rest.anyVia, t.rest.tested)],
      ],
    ),
  );
  L.push(
    ...table(
      ['What the samples hold', `Before ${t.prewarBefore}`, 'Rest of the city'],
      [
        ...BUILDING_CLASSES.map((cls): Cell[] => [CLASS_NAMES[cls], t.prewar.perClass[cls], t.rest.perClass[cls]]),
        ['Addresses in Weesp (part of the municipality since 2022)', t.prewar.inWeesp, t.rest.inWeesp],
        ['Addresses on a street that is not in the street list (only the 150 m rule can reach them)', t.prewar.streetNotInList, t.rest.streetNotInList],
      ],
    ),
  );

  // --- 5. Per source
  const readOf = (source: string): Cell => (isCount(r.merge.read[source]) ? r.merge.read[source] : null);
  const readTotal = Object.values(r.merge.read).reduce((sum, n) => sum + n, 0);
  const sourceRow = (c: Tally): Cell[] => [c.total, c.withPlace, c.withYear, withShare(c.onMap, c.total), c.onMapPrecision.address, c.onMapPrecision.street, c.onMapPrecision.area, c.forSaleOnMap];
  L.push('## 5. All images, per source', '');
  L.push(
    ...table(
      ['Source', 'Records read', 'Images after merging', 'With a place', 'With a date', 'On the map', 'On the map at an address', 'On the map on a street', 'On the map in an area', 'For sale and on the map'],
      [
        ...Object.entries(r.images.perSource).map(([source, c]): Cell[] => [sourceName(source), readOf(source), ...sourceRow(c)]),
        ['All sources', Object.keys(r.merge.read).length > 0 ? readTotal : null, ...sourceRow(all)],
      ],
    ),
  );
  L.push(
    '"Records read" is what each source delivered. "Images after merging" is what is left when a Commons file and its archive record have become one image and double records are removed. ' +
      'A Commons file that was joined counts under the archive.' +
      (r.merge.rijksmuseum && isCount(r.merge.rijksmuseum.samePictureDropped) ? ` ${num(r.merge.rijksmuseum.samePictureDropped)} Rijksmuseum records were left out because an earlier record has the same picture.` : ''),
    '',
  );
  L.push(
    ...table(
      ['Kind of image', 'Images', 'On the map', 'For sale and on the map'],
      Object.entries(r.images.perKind).map(([kind, c]): Cell[] => [nameOf(KIND_NAMES, kind), c.total, withShare(c.onMap, c.total), c.forSaleOnMap]),
    ),
  );
  L.push(
    ...table(
      ['Rights group, images on the map', 'Group 1: open collection, public domain or CC0', 'Group 2: archive record with the copyright-free mark', 'Group 3: everything else'],
      [...Object.entries(r.images.perSource).map(([source, c]): Cell[] => [sourceName(source), c.onMapGroup['1'], c.onMapGroup['2'], c.onMapGroup['3']]), ['All sources', all.onMapGroup['1'], all.onMapGroup['2'], all.onMapGroup['3']]],
    ),
  );
  L.push(...table(['How the place was found', 'Images with a place'], byCountThenName(all.method).map(([method, n]): Cell[] => [nameOf(METHOD_NAMES, method), n])));

  // --- 6. Off the map
  const offMap = all.total - all.onMap;
  L.push('## 6. Why images are not on the map', '');
  L.push(`${withShare(offMap, all.total)} of the ${num(all.total)} images are not on the map. Each image is counted under one reason.`, '');
  L.push(...table(['Reason', 'Images'], [...OFF_MAP_WHY.filter((why) => why !== 'other' || all.offMapWhy.other > 0).map((why): Cell[] => [OFF_MAP_NAMES[why], all.offMapWhy[why]]), ['All images that are not on the map', offMap]]));
  const unplaced = byCountThenName(r.merge.unplaced);
  if (unplaced.length > 0) {
    const withoutPlace = all.total - all.withPlace;
    const inPlaceRows = all.offMapWhy['no place'] + all.offMapWhy['no place and no date'];
    L.push(
      `Why no place was found, for the ${num(withoutPlace)} images without a place (counted when the sources were merged).` +
        (withoutPlace > inPlaceRows
          ? ` The table above has ${num(inPlaceRows)} of them in its two "no place" rows; the other ${num(withoutPlace - inPlaceRows)} are not a picture and are counted in the row "${OFF_MAP_NAMES['not a picture']}".`
          : ''),
      '',
    );
    L.push(...table(['Reason', 'Images'], unplaced.map(([why, n]): Cell[] => [nameOf(UNPLACED_NAMES, why), n])));
  }

  // --- 7. Not for sale
  const notForSale = all.onMap - all.forSaleOnMap;
  L.push('## 7. Why images on the map are not for sale', '');
  L.push(`${withShare(notForSale, all.onMap)} of the ${num(all.onMap)} images on the map are not for sale. An image can have more than one reason, so the rows add up to more than that.`, '');
  L.push(
    ...table(
      ['Reason', 'Images on the map'],
      [
        ...byCountThenName(all.saleBlocksOnMap)
          .filter(([block, n]) => n > 0 || SALE_BLOCKS.includes(block as SaleBlock))
          .map(([block, n]): Cell[] => [nameOf(SALE_BLOCK_NAMES, block), n]),
        ['Part of the row "not sharp enough": open images held back only because no pixel size is on record', all.onMapWaitingForSize],
        ['All images on the map that are not for sale (each once)', notForSale],
      ],
    ),
  );
  // The sale rules stop at the first of these two reasons, so the later rows do not count such an image.
  L.push(
    `An image whose source does not state public domain or CC0, and an archive record that has no print file, is counted under that one reason only: the other rules are not tried for it. ` +
      'So the rows for sharpness, for the years 1940 to 1945 and for unchecked photos count open images only (group 1 of section 5). ' +
      `In the whole merged file, on or off the map, ${num(all.sensitive)} of the ${num(all.total)} images ${all.sensitive === 1 ? 'is' : 'are'} from the years 1940 to 1945 or ${all.sensitive === 1 ? 'has' : 'have'} a sensitive subject.`,
    '',
  );

  // --- 8. Index
  L.push('## 8. How big is the index for the web app?', '');
  if (!r.index) {
    L.push('The index is not built yet, so there are no sizes to show.', '');
  } else {
    const index = r.index;
    L.push(`The index is what the web app downloads to show the map. It takes ${megabytes(index.total.bytes)} in ${num(index.total.files)} files; servers send it packed, which makes it ${megabytes(index.total.gzipBytes)}.`, '');
    L.push(
      ...table(
        ['Part of the index', 'Files', 'Bytes', 'Bytes when packed (gzip)', 'Largest file, bytes'],
        [...index.parts.map((p): Cell[] => [p.name, p.files, p.bytes, p.gzipBytes, p.largest ? p.largest.bytes : null]), ['Whole index', index.total.files, index.total.bytes, index.total.gzipBytes, null]],
      ),
    );
    const countRows = INDEX_COUNT_ROWS.filter(([key]) => isCount(index.counts[key]));
    if (countRows.length > 0) L.push(...table(['What the index holds', 'Count'], countRows.map(([key, label]): Cell[] => [label, index.counts[key]])));
  }

  // --- 9. Maps
  L.push('## 9. Do the maps load?', '');
  if (mapList.length === 0) {
    L.push('The map check has not been run, so there is nothing to show.', '');
  } else {
    const checkedAt = isObject(r.maps) && typeof r.maps.checkedAt === 'string' ? ` The check ran on ${r.maps.checkedAt.slice(0, 10)}.` : '';
    L.push(`${mapsOk} of ${mapList.length} maps load. A map loads when three map tiles around Dam square come back with a picture on them.${checkedAt}`, '');
    L.push(
      ...table(
        ['Map', 'Year', 'Loads', 'What the check saw'],
        mapList.map((m): Cell[] => [
          typeof m.title === 'string' && m.title !== '' ? m.title : String(m.id ?? ''),
          isCount(m.year) ? String(m.year) : 'today',
          m.ok === true ? 'yes' : 'no',
          typeof m.note === 'string' ? m.note : '',
        ]),
        [0, 1, 2, 3],
      ),
    );
  }

  // --- 10. Lookups
  const p = t.population;
  L.push('## 10. Do streets, addresses and building years load?', '');
  const missing = lookupProblems(r.lookups, p);
  L.push(
    missing.length === 0
      ? 'Yes. The address test above used all three: the street list, today\'s address register and the building years.'
      : `Not all of them: ${missing.join(', ')}. The address test above needs all three, so its shares say nothing in this run.`,
    '',
  );
  L.push(
    ...table(
      ['What was loaded', 'Count'],
      [
        ['Streets in the street list, today\'s and vanished', r.lookups.streets],
        ['of those: with a line to draw', r.lookups.streetsWithLine],
        ['of those: with the year the street first existed', r.lookups.streetsWithFirstYear],
        ['of those: linked to a street of today\'s address register', r.lookups.streetsWithRegisterNumber],
        ['Addresses in today\'s register', p.addresses],
        ['of those: in use', p.inUse],
        ...BUILDING_CLASSES.map((cls): Cell[] => [`Addresses in use: ${CLASS_NAMES[cls].charAt(0).toLowerCase()}${CLASS_NAMES[cls].slice(1)}`, p.perClass[cls]]),
        ['Addresses in use in Weesp', p.inWeesp],
      ],
    ),
  );

  // --- 11. The addresses
  // Weesp has streets with the names of Amsterdam streets (Achtergracht, Nieuwstraat): the list says which is meant.
  const addressRows = (s: SampleResult): Cell[][] =>
    s.addresses.map((a): Cell[] => [`${a.street} ${a.number}${a.inWeesp ? ' (Weesp)' : ''}`, buildingText(a.building), a.print.onStreet, a.print.near, a.any.onStreet, a.any.near]);
  const addressHead = ['Address', 'Building year', 'Images for sale on its street', `Pins for sale within ${t.nearM} m`, 'Images on its street', `Pins within ${t.nearM} m`];
  L.push('## 11. The addresses that were tested', '');
  L.push('Every tested address with the number of images that count for it. An image that is on the street and also within 150 m shows in both columns.', '');
  L.push(`### Buildings from before ${t.prewarBefore} (${num(t.prewar.tested)} addresses)`, '');
  L.push(...table(addressHead, addressRows(t.prewar), [0, 1]));
  L.push(`### Rest of the city (${num(t.rest.tested)} addresses)`, '');
  L.push(...table(addressHead, addressRows(t.rest), [0, 1]));

  while (L[L.length - 1] === '') L.pop();
  return L.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
// The stage

/** Builds the report and writes step1.json and step1.md. Without `deps` the lookups of `build:geo` are loaded. */
export async function runMeasure(paths: MeasurePaths = MEASURE_PATHS, deps?: MeasureDeps): Promise<Step1Report> {
  let lookups = deps;
  if (!lookups) {
    const streets = await loadStreets();
    const buildings = await loadBuildings();
    lookups = { streets, yearAt: (lon, lat) => buildings.yearAt(lon, lat), addresses: loadBagAddresses(), log: (line) => process.stderr.write(`[measure] ${line}\n`) };
  }
  const report = await buildReport(paths, lookups);
  await writeFileAtomic(join(paths.outDir, 'step1.json'), JSON.stringify(report, null, 2) + '\n');
  await writeFileAtomic(join(paths.outDir, 'step1.md'), renderMarkdown(report));
  return report;
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  measure: async () => {
    const report = await runMeasure();
    const t = report.addressTest;
    const line = (text: string): void => console.log(text);
    line(`Images: ${num(report.images.all.total)}, on the map ${num(report.images.all.onMap)}, for sale and on the map ${num(report.images.all.forSaleOnMap)}`);
    const sample = (s: SampleResult): string => `${s.withPrint} of ${s.tested} with a print to offer (at most ${s.withPrintOrWaiting} when every missing pixel size passes), ${s.withAny} with any image`;
    line(`Address test, buildings from before ${t.prewarBefore}: ${sample(t.prewar)}`);
    line(`Address test, rest of the city: ${sample(t.rest)}`);
    const verdict = t.prewar.tested === 0 ? 'cannot be judged, no pre-war address could be drawn' : t.checkpoint.reached ? 'reached' : 'not reached';
    line(`Checkpoint (at least ${t.checkpoint.needed} pre-war addresses with a print): ${verdict}`);
    for (const note of report.notes) line(`Note: ${note}`);
    line(`Written: ${join(MEASURE_PATHS.outDir, 'step1.json')} and step1.md`);
  },
};
