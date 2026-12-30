/**
 * Stage `merge`: turns the records of all sources into the images of the map.
 *
 *   npm run pipeline -- merge
 *
 * It reads every `data/work/records/<source>.jsonl.gz` and writes
 * `data/work/placed.jsonl.gz` (one image per line) and `data/work/merge-stats.json`.
 *
 * What happens to a record:
 *  - Join (design rule 3). A Commons copy of an archive image carries the archive's image
 *    number. That file and the archive record with the same number become one image: the
 *    archive record says what it is, where and when; the file gives the picture and its rights.
 *    Of several files with one number the largest counts. A file that finds no archive record
 *    stays an image of its own. An archive record without a date takes the date of its file,
 *    and one without a place takes the place the Commons page adds (coordinates, a category).
 *  - A Commons file that is not open is never used over an archive record that carries the
 *    archive's own copyright-free mark: that image keeps the archive's rights and gets no
 *    print file, and the file does not show up a second time.
 *  - A joined image keeps what the archive record itself said about the rights
 *    (`archiveRightsRaw`), next to the rights of the file. When that text names a rights holder
 *    and no death year of a maker settles it, the image is not for sale (see `classify`).
 *  - Rijksmuseum records that share one picture: the first by number stays, the others go.
 *    When those records do not agree on the rights, the first that is not open stays instead.
 *  - One picture from two sources: a Commons file that found no archive record and carries the
 *    object number of a Rijksmuseum record that is kept is left out. The museum's record stays.
 *  - Every image then gets its place (`placeRecord`), whether it is on the map (a place, a
 *    year, and a picture kind), whether it is sensitive, the print sizes its file is sharp
 *    enough for, its frame button, its rights group and whether it is for sale.
 *  - When every image has its place, the placement step is asked what became of the list of hand
 *    corrections (`rules/place-overrides.tsv`): the ids on it that no record had, and the
 *    corrections that could not be carried out. Both are printed and written in the stats.
 *
 * Memory: the records go through one at a time, read from and written to gzip files line by
 * line. Held in memory are the lookups of the placement step (most of what the stage uses), the
 * Commons copies of archive images (some tens of thousands at most; an archive record has to
 * find its file) and, for the Rijksmuseum, per picture address the number of the record to keep.
 */
import { readFileSync, readdirSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORK, loadSettings } from './config.ts';
import { openJsonlWriter, readJsonl, writeFileAtomic } from './lib/files.ts';
import { WHY, loadPlaceContext, overrideReport, placeRecord } from './place/placement.ts';
import { yearsWithoutTypingError } from './rules/dates.ts';
import { frameKindOf } from './rules/kind.ts';
import { classify, loadHandChecked, parseIdList } from './rules/rights.ts';
import { isSensitive, loadSensitiveWords } from './rules/sensitive.ts';
import { SIZES_CM, passingSizes } from './rules/sharpness.ts';
import type { ImageRecord, Kind, PlaceHint, PlacedImage, Placement, SaleBlock, Settings, SizeCode, SourceId } from './schema.ts';

// ---------------------------------------------------------------------------------------------
// Names and fixed lists

/** Every source, in the order its images are written. The type makes sure none is forgotten. */
const SOURCES: Record<SourceId, true> = {
  saa: true,
  'saa-monuments': true,
  'adamnet-am': true,
  'adamnet-nha': true,
  'adamnet-iisg': true,
  rijksmuseum: true,
  'commons-saa': true,
  'commons-na': true,
  'commons-rce': true,
  'commons-other': true,
};
export const SOURCE_ORDER = Object.keys(SOURCES) as SourceId[];

/** Reasons why an image is not on the map. An image can have more than one. */
export const NOT_A_PICTURE = 'not a picture';
export const NOT_PLACED = 'not placed';
export const NO_DATE = 'no date';

type Precision = Placement['precision'];
type Group = PlacedImage['group'];

const SALE_BLOCKS: Record<SaleBlock, true> = {
  'not-open': true,
  'no-print-file': true,
  'not-sharp': true,
  sensitive: true,
  'after-1945-unchecked': true,
  'maker-rights': true,
  'archive-names-holder': true,
  'setting-off': true,
};
const SIZE_CODES = Object.keys(SIZES_CM) as SizeCode[];

const RECORD_FILE_END = '.jsonl.gz';
const VIA_COMMONS = 'via Wikimedia Commons';

// ---------------------------------------------------------------------------------------------
// Context

/** The lookups `placeRecord` asks for. */
export type PlaceLookups = Parameters<typeof placeRecord>[1];

export interface MergeContext {
  /** The place of a record, or the reason why it has none: `placeRecord` with the lookups filled in. */
  place(r: ImageRecord): { placement?: Placement; why: string };
  settings: Settings;
  /** The list of `sensitive-words.nl.txt`. */
  sensitiveWords: string[];
  /** Image ids of `hand-checked.txt`. */
  handChecked: Set<string>;
  /** Archive image numbers of `do-not-join.txt`: the Commons file with such a number is another picture. */
  doNotJoin?: Set<string>;
  /**
   * What became of the list of hand corrections, to be asked after every record has been placed
   * (`overrideReport` of the placement step). Without it nothing is reported.
   */
  corrections?: () => HandCorrections;
}

/** The report on the list of hand corrections of the placement step (decision F1). */
export interface HandCorrections {
  /** Ids on the list that no record of this run had: the record left its source, or the source was not read. */
  unknownIds: string[];
  /** Corrections that could not be carried out (a street that is not in the street list, an area in no table, a point outside the map), each as a line of text. Such an image is off the map. */
  notCarriedOut: string[];
}

const DO_NOT_JOIN_FILE = fileURLToPath(new URL('./rules/do-not-join.txt', import.meta.url));

/** The archive image numbers of the repository's list (`rules/do-not-join.txt`), for `MergeContext.doNotJoin`. */
export function loadDoNotJoin(): Set<string> {
  return parseIdList(readFileSync(DO_NOT_JOIN_FILE, 'utf8'));
}

/** The placement step for `MergeContext.place`. */
export function placeWith(lookups: PlaceLookups): MergeContext['place'] {
  return (r) => placeRecord(r, lookups);
}

/**
 * The context of a real run: the place lookups, the settings file and the two lists.
 *
 * The lookups come from the loader of the placement step and are passed on as they are. Some
 * placement rules only work with a lookup of their own (the years of former street names, the
 * address tables). A list of lookups kept here would miss those, and every one added later, and
 * the images would be placed without these rules while nothing fails.
 */
export async function loadMergeContext(log: (line: string) => void = () => {}): Promise<MergeContext> {
  const lookups = await loadPlaceContext();
  log(`place lookups loaded: ${lookups.streets.all.length} streets, ${lookups.wikidataCoords?.size ?? 0} Wikidata positions`);
  return {
    place: placeWith(lookups),
    settings: loadSettings(),
    sensitiveWords: loadSensitiveWords(),
    handChecked: loadHandChecked(),
    doNotJoin: loadDoNotJoin(),
    corrections: () => overrideReport(lookups),
  };
}

// ---------------------------------------------------------------------------------------------
// Small helpers

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function hasYear(r: { yearFrom?: number; yearTo?: number }): boolean {
  return Number.isFinite(r.yearFrom) || Number.isFinite(r.yearTo);
}

/** A picture the web app may load: only an https address counts. */
function hasPicture(r: ImageRecord): boolean {
  return typeof r.thumbUrl === 'string' && r.thumbUrl.startsWith('https://');
}

function isArchive(source: SourceId): boolean {
  return source === 'saa' || source === 'saa-monuments';
}

function bump(counter: Record<string, number>, key: string): void {
  counter[key] = (counter[key] ?? 0) + 1;
}

/** Order of two source numbers: as numbers when both are numbers, else as text. */
function compareIds(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const byValue = Number(a) - Number(b);
    if (byValue !== 0) return byValue;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// Join

function pixelsOf(r: ImageRecord): number {
  const w = r.width;
  const h = r.height;
  return typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0 ? w * h : 0;
}

/** True when `a` is the better file of the same archive image than `b`. */
function isBetterFile(a: ImageRecord, b: ImageRecord): boolean {
  // A file that is not open gives no picture that may be used: an open one comes first.
  if ((a.rightsOpen === true) !== (b.rightsOpen === true)) return a.rightsOpen === true;
  const byPixels = pixelsOf(a) - pixelsOf(b);
  if (byPixels !== 0) return byPixels > 0;
  return compareIds(a.sourceId, b.sourceId) < 0; // same size: the one uploaded first
}

/**
 * Of the Commons copies of archive images, the one to use per image number: the one with the
 * most pixels (an open file before one that is not open; of equals the lowest page number).
 * `dropped` holds the ids of the other files of those numbers; they are the same image again.
 * Files of other sets and files without a number are left alone.
 */
export function bestFilePerNumber(files: Iterable<ImageRecord>): { best: Map<string, ImageRecord>; dropped: Set<string> } {
  const best = new Map<string, ImageRecord>();
  const dropped = new Set<string>();
  for (const file of files) {
    const number = file.archiveImageNumber;
    if (file.source !== 'commons-saa' || !hasText(number)) continue;
    const held = best.get(number);
    if (held === undefined) {
      best.set(number, file);
    } else if (isBetterFile(file, held)) {
      dropped.add(held.id);
      best.set(number, file);
    } else {
      dropped.add(file.id);
    }
  }
  return { best, dropped };
}

export interface Joined {
  /** The archive record with what the file adds. */
  record: ImageRecord;
  /** True when picture and rights are the file's. False when the archive's own rights were kept. */
  usesFile: boolean;
  /** Page number of the file at Commons, when its picture is used. */
  commonsPageId?: number;
  /** True when the archive record had no date and the file's was taken. */
  yearsFromCommons: boolean;
  /**
   * Set when picture and rights are the file's: what the archive record itself said about the
   * rights, which the record no longer shows, and whether that was the archive's copyright-free mark.
   */
  archiveRights?: { text: string; isMark: boolean };
}

function setOrDrop<K extends keyof ImageRecord>(target: ImageRecord, key: K, value: ImageRecord[K] | undefined): void {
  if (value === undefined) delete target[key];
  else target[key] = value;
}

/**
 * One image out of an archive record and the Commons file with its image number.
 *
 * From the archive record: id, source, kind, title, description, makers, years, hints, the
 * address of the record and the archive's codes. From the file: print file, small picture, pixel
 * size, rights and licence. The credit is the archive's, with "via Wikimedia Commons".
 * An archive record without a date takes the date of the file. Of the death years of the maker
 * the later one is kept: the page at Commons often gives life years where the archive's link to
 * the person gives none, and the rights rule needs them. The rights text of the archive record
 * is handed on separately (`archiveRights`), because the record now carries the file's.
 *
 * One case leaves the file's picture out: the file is not open, and the archive record carries
 * the archive's own copyright-free mark. Using the file would throw that mark away, so the image
 * stays as the archive record is: its rights, no print file.
 */
export function joinCommons(archive: ImageRecord, file: ImageRecord): Joined {
  const record: ImageRecord = { ...archive };

  const yearsFromCommons = !hasYear(archive) && hasYear(file);
  if (yearsFromCommons) {
    setOrDrop(record, 'yearFrom', file.yearFrom);
    setOrDrop(record, 'yearTo', file.yearTo);
    setOrDrop(record, 'dateText', file.dateText);
  }

  const usesFile = file.rightsOpen === true || archive.rightsOpen !== true;
  if (!usesFile) return { record, usesFile, yearsFromCommons };

  setOrDrop(record, 'printUrl', file.printUrl);
  setOrDrop(record, 'thumbUrl', file.thumbUrl);
  setOrDrop(record, 'width', file.width);
  setOrDrop(record, 'height', file.height);
  setOrDrop(record, 'licenseShort', file.licenseShort);
  record.rightsRaw = file.rightsRaw;
  record.rightsOpen = file.rightsOpen;
  record.credit = [archive.credit, VIA_COMMONS].filter(hasText).join(', ');
  const deaths = [archive.makerDeathYear, file.makerDeathYear].filter((year): year is number => typeof year === 'number' && Number.isFinite(year));
  if (deaths.length > 0) record.makerDeathYear = Math.max(...deaths);

  const archiveRights = { text: typeof archive.rightsRaw === 'string' ? archive.rightsRaw : '', isMark: archive.rightsOpen === true };
  const pageId = Number(file.sourceId);
  return { record, usesFile, commonsPageId: Number.isSafeInteger(pageId) ? pageId : undefined, yearsFromCommons, archiveRights };
}

// ---------------------------------------------------------------------------------------------
// One image

export interface Finished {
  image: PlacedImage;
  /** The rule that placed the image, or the reason why it has no place (from `placeRecord`). */
  why: string;
  /** Why the image is not on the map; empty when it is. In the order picture, place, date. */
  offMap: string[];
  /** True when the record itself could not be placed and the place of `fallback` was used. */
  placeFromFallback: boolean;
}

/**
 * The hints of a Commons file that may place the archive record it was joined to: what the page
 * at Commons adds itself (coordinates, a street category, its place line). The file name and
 * the description are left out. The description is the archive's own text, which the placement
 * step does not read for archive records either, and a street in it is often not where the image
 * is: the address of a publisher, a landmark named on a map of the whole city, the office of the
 * man in a portrait. Looked at on the real data: of 63 archive records that got a place from
 * that text, about half got a wrong one.
 */
function hintsThatPlace(file: ImageRecord): PlaceHint[] {
  return (file.placeHints ?? []).filter((hint) => hint.type !== 'text' || hint.field === 'category' || hint.field === 'place-label');
}

/**
 * Reasons of the placement step that are its last word: the image stays off the map, and a street
 * category on its Commons page does not bring it back.
 *  - The image shows another place than Amsterdam (another town, coordinates outside the map).
 *  - A hand correction keeps it off the map (decision F1). A correction is applied last: somebody
 *    looked at this image and found its place wrong.
 *  - Its only place is the building where the object is kept (decision F2).
 */
const STAYS_OFF_THE_MAP: ReadonlySet<string> = new Set([WHY.otherTown, WHY.outside, WHY.handCorrection, WHY.kept]);

/**
 * The record with its years checked against its kind: a photo or postcard with a year before
 * 1400 is undated, because that year is a typing error. The source's own wording stays.
 * The sources apply this rule where they read dates; this is the last gate, for a source that
 * does not, and for the join, which puts the years of a Commons file on the kind of the archive
 * record.
 */
function withoutTypingError(r: ImageRecord): ImageRecord {
  const years = yearsWithoutTypingError(r.kind, r);
  if (years.yearFrom === r.yearFrom && years.yearTo === r.yearTo) return r;
  const undated: ImageRecord = { ...r };
  delete undated.yearFrom;
  delete undated.yearTo;
  return undated;
}

function placeOf(r: ImageRecord, ctx: MergeContext): { placement?: Placement; why: string } {
  try {
    return ctx.place(r);
  } catch (e) {
    throw new Error(`${r.id}: the placement step failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/**
 * Everything an image gets on top of its record: place, on the map or not, sensitive, sizes,
 * frame button, rights group and sale. A year that is a typing error is taken off first
 * (see `withoutTypingError`), so the image written can have fewer years than the record given.
 *
 * `joinedCommons`, `commonsPageId` and `archiveRights` are for an archive record that took the
 * picture of a Commons file; the rights text of the archive record is written on the image as
 * `archiveRightsRaw`. `fallback` is that file: when the archive record cannot be placed, the hints
 * the file adds (see `hintsThatPlace`) are tried, with the years of the image. Not when the
 * archive record was refused for a reason that is the last word (see `STAYS_OFF_THE_MAP`).
 */
export function finishImage(
  record: ImageRecord,
  ctx: MergeContext,
  o: { joinedCommons?: boolean; commonsPageId?: number; fallback?: ImageRecord; archiveRights?: { text: string; isMark: boolean } } = {},
): Finished {
  const r = withoutTypingError(record);
  let placed = placeOf(r, ctx);
  let placeFromFallback = false;
  if (placed.placement === undefined && o.fallback !== undefined && !STAYS_OFF_THE_MAP.has(placed.why)) {
    const hints = hintsThatPlace(o.fallback);
    const second = hints.length === 0 ? undefined : placeOf({ ...o.fallback, yearFrom: r.yearFrom, yearTo: r.yearTo, placeHints: hints }, ctx);
    if (second?.placement !== undefined) {
      placed = second;
      placeFromFallback = true;
    }
  }
  const placement = placed.placement;

  // On the map: a place and a year (design rule 1), and the record is a picture.
  const offMap: string[] = [];
  if (r.kind === 'other') offMap.push(NOT_A_PICTURE);
  if (placement === undefined) offMap.push(NOT_PLACED);
  if (!hasYear(r)) offMap.push(NO_DATE);

  const sensitive = isSensitive(r, ctx.sensitiveWords);
  const sizes = passingSizes(r.width, r.height);
  const rights = classify(r, {
    settings: ctx.settings,
    sensitive,
    sizes,
    handChecked: ctx.handChecked,
    joinedCommons: o.joinedCommons === true,
    ...(o.archiveRights === undefined ? {} : { archiveRights: o.archiveRights }),
  });

  const image: PlacedImage = {
    ...r,
    ...(placement === undefined ? {} : { placement }),
    onMap: offMap.length === 0,
    group: rights.group,
    forSale: rights.forSale,
    saleBlockedBy: rights.saleBlockedBy,
    sensitive,
    sizes,
    frameKind: frameKindOf(r.kind),
    ...(o.commonsPageId === undefined ? {} : { commonsPageId: o.commonsPageId }),
    ...(o.archiveRights === undefined ? {} : { archiveRightsRaw: o.archiveRights.text }),
  };
  return { image, why: placed.why, offMap, placeFromFallback };
}

// ---------------------------------------------------------------------------------------------
// Stats

/**
 * Counts over a set of images. "On the map" means a place, a year and a picture kind.
 * Lists with fixed keys always show every key; the others show the values that occur.
 */
export interface Counts {
  total: number;
  withPlace: number;
  withYear: number;
  onMap: number;
  /** Images with a place, on the map or not. */
  precision: Record<Precision, number>;
  method: Record<string, number>;
  /** The rule of `placeRecord` that placed the image. */
  placedBy: Record<string, number>;
  /** Images on the map. */
  onMapPrecision: Record<Precision, number>;
  onMapMethod: Record<string, number>;
  /** Rights group (design rule 8), all images and those on the map. */
  group: Record<Group, number>;
  onMapGroup: Record<Group, number>;
  forSale: number;
  forSaleOnMap: number;
  forSaleOnMapPrecision: Record<Precision, number>;
  /** Every block of every image that is not for sale. Groups 2 and 3 carry one block each. */
  saleBlocks: Record<SaleBlock, number>;
  /** The same for group 1 alone: why an open image is not for sale. */
  group1Blocks: Record<SaleBlock, number>;
  /**
   * Open images (group 1) whose print file has no pixel size on record. They count as "not sharp",
   * but only because the size was never looked up: these can still become for sale.
   */
  group1NoPixelSize: number;
  onMapGroup1NoPixelSize: number;
  /** Images whose print file is sharp enough for the size, and those of them for sale on the map. */
  sizes: Record<SizeCode, number>;
  sizesForSaleOnMap: Record<SizeCode, number>;
  sensitive: number;
  /** Images with a small picture at an https address. */
  withPicture: number;
  onMapWithPicture: number;
  /** Archive records that took the picture of a Commons file. */
  joinedCommons: number;
  /** Archive records whose own record carries the archive's copyright-free mark, joined or not. */
  withArchiveMark: number;
  onMapWithArchiveMark: number;
  offMap: number;
  /** Each reason, counted for every image it holds for. */
  offMapReasons: Record<string, number>;
  /** Each image off the map once, under all its reasons together. Adds up to `offMap`. */
  offMapBy: Record<string, number>;
  /** Images without a place, by the reason `placeRecord` gives. Adds up to `total - withPlace`. */
  unplaced: Record<string, number>;
}

export type SourceCounts = Counts & { byKind: Partial<Record<Kind, Counts>> };

export interface MergeStats {
  settings: { archivePhotosForSale: boolean };
  /** Number of ids on the hand-checked list. */
  handChecked: number;
  /** Records read per source, before the join and the duplicate rule. */
  read: Partial<Record<SourceId, number>>;
  /** Every image written. */
  all: Counts;
  /** The same per source of the image written, and under it per kind. A joined image counts under its archive source. */
  bySource: Partial<Record<SourceId, SourceCounts>>;
  /** The Commons copies of archive images (source `commons-saa`). */
  commons: {
    files: number;
    withLicence: number;
    open: number;
    withPixelSize: number;
    withImageNumber: number;
    /** Files left out because a better file carries the same image number. */
    sameNumberDropped: number;
    /** Files whose picture and rights went onto an archive record. */
    joined: number;
    joinedTo: Partial<Record<SourceId, number>>;
    /** Files that are not open and met an archive record with the mark: the record kept its own rights, the file is left out. */
    keptArchiveRights: number;
    /** Files without an archive record, left out because a Rijksmuseum record that is kept carries their number as its object number. */
    sameAsRijksmuseum: number;
    /** Files written as an image of their own, and why: no image number, no archive record with that number, or a number of the do-not-join list. */
    ownImage: number;
    ownImageNoNumber: number;
    ownImageNoArchiveRecord: number;
    ownImageNotJoined: number;
    /** Archive records that got their date, or their place, from the file. */
    yearsFromCommons: number;
    placeFromCommons: number;
  };
  rijksmuseum: {
    read: number;
    /** Picture addresses that more than one record carries. */
    picturesShared: number;
    /** Records left out because another record with the same picture is kept. */
    samePictureDropped: number;
    /** Shared pictures whose records do not agree on the rights: the kept record is one that is not open. */
    picturesRightsDiffer: number;
    /** Kept records that carry the museum's object number. 0 means the record file is older than that field: run normalize:rijksmuseum again. */
    withObjectNumber: number;
  };
  /** What became of the list of hand corrections. Absent when the context of the run could not say. */
  handCorrections?: HandCorrections;
}

function zeros<K extends string | number>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

const PRECISIONS: readonly Precision[] = ['address', 'street', 'area'];
const GROUPS: readonly Group[] = [1, 2, 3];
const BLOCKS = Object.keys(SALE_BLOCKS) as SaleBlock[];

function emptyCounts(): Counts {
  return {
    total: 0,
    withPlace: 0,
    withYear: 0,
    onMap: 0,
    precision: zeros(PRECISIONS),
    method: {},
    placedBy: {},
    onMapPrecision: zeros(PRECISIONS),
    onMapMethod: {},
    group: zeros(GROUPS),
    onMapGroup: zeros(GROUPS),
    forSale: 0,
    forSaleOnMap: 0,
    forSaleOnMapPrecision: zeros(PRECISIONS),
    saleBlocks: zeros(BLOCKS),
    group1Blocks: zeros(BLOCKS),
    group1NoPixelSize: 0,
    onMapGroup1NoPixelSize: 0,
    sizes: zeros(SIZE_CODES),
    sizesForSaleOnMap: zeros(SIZE_CODES),
    sensitive: 0,
    withPicture: 0,
    onMapWithPicture: 0,
    joinedCommons: 0,
    withArchiveMark: 0,
    onMapWithArchiveMark: 0,
    offMap: 0,
    offMapReasons: {},
    offMapBy: {},
    unplaced: {},
  };
}

function addTo(c: Counts, done: Finished, archiveMark: boolean): void {
  const { image, why, offMap } = done;
  const placement = image.placement;
  const picture = hasPicture(image);
  const sizeUnknown = image.group === 1 && pixelsOf(image) === 0;

  c.total++;
  if (placement) {
    c.withPlace++;
    bump(c.precision, placement.precision);
    bump(c.method, placement.method);
    bump(c.placedBy, why);
  } else {
    bump(c.unplaced, why);
  }
  if (hasYear(image)) c.withYear++;
  bump(c.group, String(image.group));
  if (image.forSale) c.forSale++;
  for (const block of image.saleBlockedBy) {
    bump(c.saleBlocks, block);
    if (image.group === 1) bump(c.group1Blocks, block);
  }
  for (const size of image.sizes) bump(c.sizes, size);
  if (sizeUnknown) c.group1NoPixelSize++;
  if (image.sensitive) c.sensitive++;
  if (picture) c.withPicture++;
  if (image.commonsPageId !== undefined) c.joinedCommons++;
  if (archiveMark) c.withArchiveMark++;

  if (image.onMap && placement) {
    c.onMap++;
    bump(c.onMapPrecision, placement.precision);
    bump(c.onMapMethod, placement.method);
    bump(c.onMapGroup, String(image.group));
    if (picture) c.onMapWithPicture++;
    if (archiveMark) c.onMapWithArchiveMark++;
    if (sizeUnknown) c.onMapGroup1NoPixelSize++;
    if (image.forSale) {
      c.forSaleOnMap++;
      bump(c.forSaleOnMapPrecision, placement.precision);
      for (const size of image.sizes) bump(c.sizesForSaleOnMap, size);
    }
  } else {
    c.offMap++;
    for (const reason of offMap) bump(c.offMapReasons, reason);
    bump(c.offMapBy, offMap.join(' + '));
  }
}

function emptyStats(ctx: MergeContext): MergeStats {
  return {
    settings: { archivePhotosForSale: ctx.settings.archivePhotosForSale },
    handChecked: ctx.handChecked.size,
    read: {},
    all: emptyCounts(),
    bySource: {},
    commons: {
      files: 0,
      withLicence: 0,
      open: 0,
      withPixelSize: 0,
      withImageNumber: 0,
      sameNumberDropped: 0,
      joined: 0,
      joinedTo: {},
      keptArchiveRights: 0,
      sameAsRijksmuseum: 0,
      ownImage: 0,
      ownImageNoNumber: 0,
      ownImageNoArchiveRecord: 0,
      ownImageNotJoined: 0,
      yearsFromCommons: 0,
      placeFromCommons: 0,
    },
    rijksmuseum: { read: 0, picturesShared: 0, samePictureDropped: 0, picturesRightsDiffer: 0, withObjectNumber: 0 },
  };
}

// ---------------------------------------------------------------------------------------------
// All records

export type Records = Iterable<ImageRecord> | AsyncIterable<ImageRecord>;
/** Per source a function that gives its records from the start, each time it is called. */
export type MergeInputs = Partial<Record<SourceId, () => Records>>;

function checkSource(r: ImageRecord, source: SourceId): void {
  if (r.source !== source) throw new Error(`source ${source}: record ${r.id} belongs to source ${r.source}`);
}

/** The address that tells two Rijksmuseum records have the same picture. */
function pictureOf(r: ImageRecord): string | undefined {
  return hasText(r.printUrl) ? r.printUrl : hasText(r.thumbUrl) ? r.thumbUrl : undefined;
}

/**
 * The museum's object number of a Rijksmuseum record ("KOG-AA-2-24-424"). The Rijksmuseum source
 * writes it on its records as `objectNumber`, next to the fields every source has. A record file
 * from before that has none; `MergeStats.rijksmuseum.withObjectNumber` then stays 0.
 */
function objectNumberOf(r: ImageRecord): string | undefined {
  const value = (r as { objectNumber?: unknown }).objectNumber;
  return hasText(value) ? value.trim() : undefined;
}

/**
 * First read of the Rijksmuseum records: per picture address the number of the record that stays.
 * That is the lowest number. One exception: when the records of one picture do not agree on the
 * rights, the lowest number among those that are not open stays. A picture file that one record
 * calls in copyright is then never offered for sale under another record that calls it free.
 * Holds addresses, numbers and two flags per picture, no records.
 */
async function recordToKeepPerPicture(records: Records): Promise<{ keep: Map<string, string>; shared: number; rightsDiffer: number }> {
  const seen = new Map<string, { first: string; firstNotOpen?: string; open: boolean; shared: boolean }>();
  for await (const r of records) {
    const picture = pictureOf(r);
    if (picture === undefined) continue;
    const isOpen = r.rightsOpen === true;
    const held = seen.get(picture);
    if (held === undefined) {
      seen.set(picture, { first: r.sourceId, firstNotOpen: isOpen ? undefined : r.sourceId, open: isOpen, shared: false });
      continue;
    }
    held.shared = true;
    if (compareIds(r.sourceId, held.first) < 0) held.first = r.sourceId;
    if (isOpen) held.open = true;
    else if (held.firstNotOpen === undefined || compareIds(r.sourceId, held.firstNotOpen) < 0) held.firstNotOpen = r.sourceId;
  }
  const keep = new Map<string, string>();
  let shared = 0;
  let rightsDiffer = 0;
  for (const [picture, held] of seen) {
    keep.set(picture, held.firstNotOpen ?? held.first);
    if (held.shared) shared++;
    if (held.open && held.firstNotOpen !== undefined) rightsDiffer++;
  }
  return { keep, shared, rightsDiffer };
}

/**
 * Reads the records of the sources given, source by source in `SOURCE_ORDER`, and hands every
 * image to `write` as soon as it is finished. Returns the counts.
 */
export async function mergeRecords(inputs: MergeInputs, ctx: MergeContext, write: (image: PlacedImage) => void | Promise<void>): Promise<MergeStats> {
  const stats = emptyStats(ctx);
  const given = SOURCE_ORDER.filter((source) => inputs[source] !== undefined);
  for (const source of given) {
    stats.read[source] = 0;
    stats.bySource[source] = { ...emptyCounts(), byKind: {} };
  }

  const emit = async (done: Finished, archiveMark = false): Promise<void> => {
    const perSource = stats.bySource[done.image.source]!;
    const perKind = (perSource.byKind[done.image.kind] ??= emptyCounts());
    for (const counts of [stats.all, perSource, perKind]) addTo(counts, done, archiveMark);
    await write(done.image);
  };

  // The Commons copies of archive images come first and stay in memory: the archive records need them.
  const commons = stats.commons;
  const files: ImageRecord[] = [];
  const readFiles = inputs['commons-saa'];
  if (readFiles) {
    for await (const file of readFiles()) {
      checkSource(file, 'commons-saa');
      files.push(file);
      commons.files++;
      if (hasText(file.licenseShort)) commons.withLicence++;
      if (file.rightsOpen === true) commons.open++;
      if (pixelsOf(file) > 0) commons.withPixelSize++;
      if (hasText(file.archiveImageNumber)) commons.withImageNumber++;
    }
    stats.read['commons-saa'] = files.length;
  }
  const { best, dropped } = bestFilePerNumber(files);
  commons.sameNumberDropped = dropped.size;
  /** Ids of the files that became part of an archive image. */
  const used = new Set<string>();
  /**
   * Object numbers of the Rijksmuseum records written so far. The drawings of the Atlas Amsterdam
   * are on loan to the museum and were also photographed by the archive: the archive's image
   * number on the Commons file is then the museum's object number. The Rijksmuseum comes before
   * the Commons files in `SOURCE_ORDER`, so the set is complete when they are written.
   */
  const rijksmuseumNumbers = new Set<string>();

  for (const source of given) {
    if (source === 'commons-saa') {
      // What is left of the Commons copies: each an image of its own.
      for (const file of files) {
        if (dropped.has(file.id) || used.has(file.id)) continue;
        // The same picture as a Rijksmuseum record that is kept: the exact number, nothing looser.
        if (hasText(file.archiveImageNumber) && rijksmuseumNumbers.has(file.archiveImageNumber.trim())) {
          commons.sameAsRijksmuseum++;
          continue;
        }
        commons.ownImage++;
        if (!hasText(file.archiveImageNumber)) commons.ownImageNoNumber++;
        else if (ctx.doNotJoin?.has(file.archiveImageNumber)) commons.ownImageNotJoined++;
        else commons.ownImageNoArchiveRecord++;
        await emit(finishImage(file, ctx));
      }
      continue;
    }

    const read = inputs[source]!;

    // Rijksmuseum: of the records with one picture only one is kept (see `recordToKeepPerPicture`).
    let firstOfPicture: Map<string, string> | undefined;
    const picturesWritten = new Set<string>();
    if (source === 'rijksmuseum') {
      const found = await recordToKeepPerPicture(read());
      firstOfPicture = found.keep;
      stats.rijksmuseum.picturesShared = found.shared;
      stats.rijksmuseum.picturesRightsDiffer = found.rightsDiffer;
    }

    for await (const r of read()) {
      checkSource(r, source);
      stats.read[source] = (stats.read[source] ?? 0) + 1;

      if (firstOfPicture) {
        stats.rijksmuseum.read++;
        const picture = pictureOf(r);
        if (picture !== undefined) {
          const first = firstOfPicture.get(picture);
          if (first === undefined) throw new Error(`${r.id}: the record file changed while it was being read; run the stage again`);
          if (first !== r.sourceId || picturesWritten.has(picture)) {
            stats.rijksmuseum.samePictureDropped++;
            continue;
          }
          picturesWritten.add(picture);
        }
        const objectNumber = objectNumberOf(r);
        if (objectNumber !== undefined) {
          stats.rijksmuseum.withObjectNumber++;
          rijksmuseumNumbers.add(objectNumber);
        }
      }

      if (isArchive(source)) {
        const archiveMark = r.rightsOpen === true;
        // A number of the do-not-join list: the file with that number shows another picture.
        const file = ctx.doNotJoin?.has(r.sourceId) ? undefined : best.get(r.sourceId);
        if (file !== undefined && !used.has(file.id)) {
          used.add(file.id);
          const joined = joinCommons(r, file);
          const done = finishImage(joined.record, ctx, { joinedCommons: joined.usesFile, commonsPageId: joined.commonsPageId, fallback: file, archiveRights: joined.archiveRights });
          if (joined.usesFile) {
            commons.joined++;
            bump(commons.joinedTo as Record<string, number>, source);
          } else {
            commons.keptArchiveRights++;
          }
          if (joined.yearsFromCommons) commons.yearsFromCommons++;
          if (done.placeFromFallback) commons.placeFromCommons++;
          await emit(done, archiveMark);
          continue;
        }
        await emit(finishImage(r, ctx), archiveMark);
        continue;
      }

      await emit(finishImage(r, ctx));
    }
  }
  // Every record has its place now: only at this point is it known which ids of the list no record had.
  if (ctx.corrections !== undefined) {
    const report = ctx.corrections();
    stats.handCorrections = { unknownIds: [...report.unknownIds], notCarriedOut: [...report.notCarriedOut] };
  }
  return stats;
}

// ---------------------------------------------------------------------------------------------
// Files and stage

function isSource(name: string): name is SourceId {
  return Object.hasOwn(SOURCES, name);
}

/** The record files of a folder, by source. A `.jsonl.gz` file that belongs to no source is an error, not something to skip in silence. */
function recordFiles(dir: string): MergeInputs {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    throw new Error(`${dir} is missing: run the normalize stages first`);
  }
  const inputs: MergeInputs = {};
  for (const name of names.sort()) {
    if (!name.endsWith(RECORD_FILE_END)) continue;
    const source = name.slice(0, -RECORD_FILE_END.length);
    if (!isSource(source)) throw new Error(`${join(dir, name)}: not the record file of a source this stage knows (${SOURCE_ORDER.join(', ')})`);
    const path = join(dir, name);
    inputs[source] = () => readJsonl<ImageRecord>(path);
  }
  return inputs;
}

export interface MergeOptions {
  recordsDir?: string;
  outPath?: string;
  statsPath?: string;
  /** For tests. A real run takes `loadMergeContext`. */
  ctx?: MergeContext;
  log?: (line: string) => void;
}

/** Reads the record files, writes the images and the stats. The earlier result stays in place until the new one is complete. */
export async function runMerge(o: MergeOptions = {}): Promise<MergeStats> {
  const recordsDir = o.recordsDir ?? join(WORK, 'records');
  const outPath = o.outPath ?? join(WORK, 'placed.jsonl.gz');
  const statsPath = o.statsPath ?? join(WORK, 'merge-stats.json');
  const log = o.log ?? (() => {});

  const inputs = recordFiles(recordsDir);
  const ctx = o.ctx ?? (await loadMergeContext(log));

  const writer = openJsonlWriter(outPath);
  let written = 0;
  let stats: MergeStats;
  try {
    stats = await mergeRecords(inputs, ctx, async (image) => {
      await writer.write(image);
      written++;
      if (written % 50_000 === 0) log(`${written} images written, ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB of memory in use`);
    });
  } catch (e) {
    await fsp.rm(outPath + '.tmp', { force: true }).catch(() => {});
    throw e;
  }
  await writer.close();
  await writeFileAtomic(statsPath, JSON.stringify(stats, null, 1));
  log(`${outPath}: ${stats.all.total} images, ${stats.all.onMap} on the map, ${stats.all.forSaleOnMap} of those for sale`);
  for (const line of handCorrectionLines(stats)) log(line.charAt(0).toLowerCase() + line.slice(1));
  return stats;
}

/**
 * What became of the list of hand corrections, in one or two lines. Nothing when the run could
 * not say. An id that found no record is no error (the list says so), but whoever keeps the list
 * has to see it: the correction does nothing.
 */
function handCorrectionLines(stats: MergeStats): string[] {
  const report = stats.handCorrections;
  if (report === undefined) return [];
  const { unknownIds, notCarriedOut } = report;
  if (unknownIds.length === 0 && notCarriedOut.length === 0) return ['Hand corrections: every id of the list found its record, and every correction was carried out'];
  const lines: string[] = [];
  if (unknownIds.length > 0) {
    lines.push(`Hand corrections: ${unknownIds.length} ${unknownIds.length === 1 ? 'id' : 'ids'} of the list found no record in this run (${unknownIds.join(', ')})`);
  }
  if (notCarriedOut.length > 0) {
    lines.push(
      `Hand corrections: ${notCarriedOut.length} ${notCarriedOut.length === 1 ? 'correction' : 'corrections'} could not be carried out, ` +
        `so ${notCarriedOut.length === 1 ? 'that image is' : 'those images are'} off the map: ${notCarriedOut.join('; ')}`,
    );
  }
  return lines;
}

/** The main numbers as a table of plain text: one line per source, then the reasons and the join. */
export function summaryLines(stats: MergeStats): string[] {
  const columns = ['source', 'read', 'images', 'on map', 'address', 'street', 'area', 'group 1', 'group 2', 'group 3', 'for sale', ...SIZE_CODES];
  const row = (name: string, read: number | undefined, c: Counts): string[] => [
    name,
    read === undefined ? '' : String(read),
    String(c.total),
    String(c.onMap),
    String(c.onMapPrecision.address),
    String(c.onMapPrecision.street),
    String(c.onMapPrecision.area),
    String(c.onMapGroup[1]),
    String(c.onMapGroup[2]),
    String(c.onMapGroup[3]),
    String(c.forSaleOnMap),
    ...SIZE_CODES.map((size) => String(c.sizesForSaleOnMap[size])),
  ];
  const rows = [columns];
  for (const source of SOURCE_ORDER) {
    const counts = stats.bySource[source];
    if (counts) rows.push(row(source, stats.read[source], counts));
  }
  const readTotal = Object.values(stats.read).reduce((sum, n) => sum + (n ?? 0), 0);
  rows.push(row('all', readTotal, stats.all));
  const widths = columns.map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const lines = rows.map((r) => r.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  '));

  const list = (counter: Record<string, number>): string =>
    Object.entries(counter)
      .sort((a, b) => b[1] - a[1])
      .map(([key, n]) => `${key} ${n}`)
      .join(', ') || 'none';
  const c = stats.commons;
  return [
    'Images on the map per source: precision, rights group, for sale, and the sizes of those for sale.',
    ...lines,
    `Off the map: ${stats.all.offMap} (${list(stats.all.offMapBy)})`,
    `Without a place: ${stats.all.total - stats.all.withPlace} (${list(stats.all.unplaced)})`,
    `Commons copies of archive images: ${c.files} files, ${c.joined} joined to an archive record, ${c.keptArchiveRights} left out for the archive's own rights, ` +
      `${c.sameNumberDropped} smaller copies left out, ${c.sameAsRijksmuseum} left out because a Rijksmuseum record that is kept has the same object number, ` +
      `${c.ownImage} images of their own (${c.ownImageNoNumber} without a number, ${c.ownImageNoArchiveRecord} without an archive record, ${c.ownImageNotJoined} on the do-not-join list)`,
    `Rijksmuseum: ${stats.rijksmuseum.read} records, ${stats.rijksmuseum.samePictureDropped} left out because another record has the same picture ` +
      `(${stats.rijksmuseum.picturesRightsDiffer} shared pictures with records that do not agree on the rights); ` +
      `${stats.rijksmuseum.withObjectNumber} of the ${stats.rijksmuseum.read - stats.rijksmuseum.samePictureDropped} kept records carry an object number`,
    ...handCorrectionLines(stats),
  ];
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  merge: async () => {
    const log = (line: string): void => console.error(`[merge] ${line}`);
    const stats = await runMerge({ log });
    for (const line of summaryLines(stats)) console.log(line);
    log(`most memory in use at one time: ${Math.round(process.resourceUsage().maxRSS / 1024)} MB (the lookups alone take most of it)`);
  },
};
