/**
 * Design rules 8, 9 and 13: the rights group of an image and whether it is for sale.
 *
 * Group 1: an image of an open collection whose own record states public domain or CC0.
 * Group 2: an archive record with the 2018 copyright-free mark, shown without a print offer.
 * Group 3: everything else.
 *
 * The careful answer is always "not open, not for sale": a record counts as open only when the
 * source module set `rightsOpen` to true and the record carries the source's rights value.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ImageRecord, SaleBlock, Settings, SizeCode } from '../schema.ts';
import { yearsWithoutTypingError } from './dates.ts';

const HAND_CHECKED_FILE = fileURLToPath(new URL('./hand-checked.txt', import.meta.url));

/**
 * An image dated in this year or later is sold only from the hand-checked list (rule 13). So is
 * a photo or postcard without a date: nothing shows that it is older.
 *
 * Rule 13 names photos. After the audit of the real output the check on the year holds for every
 * kind: posters of 1991 and prints of 1950 were for sale. Holding them back is the careful side
 * until the team lead decides; the list lifts the block one image at a time.
 */
export const FIRST_YEAR_TO_CHECK = 1946;

/**
 * The year of the first photographs. A photo or postcard whose last year lies before it is dated
 * by what it shows (a painting of 1667), or by a typing error: when the photo itself was made is
 * not known, so the year proves nothing for the sale. The image keeps its years on the time bar.
 */
export const FIRST_YEAR_OF_PHOTOGRAPHY = 1839;

/** Copyright ends 70 years after the death of the maker, on the first of January after that. */
export const YEARS_AFTER_DEATH = 70;

/** The last death year of a maker whose work is free in `year`: 1955 in 2026, 1958 in 2029. */
export function lastFreeDeathYear(year: number): number {
  return year - YEARS_AFTER_DEATH - 1;
}

export interface ClassifyContext {
  settings: Settings;
  /** Result of `isSensitive` for this image. */
  sensitive: boolean;
  /** Result of `passingSizes` for the print file. */
  sizes: SizeCode[];
  /** Image ids checked by a person, from `hand-checked.txt`. */
  handChecked: Set<string>;
  /** True when a Commons file was joined to this archive record (picture and rights are the file's). */
  joinedCommons: boolean;
  /** The year the index is built in, for the 70 years after the death of the maker. Left out: this year. */
  buildYear?: number;
  /**
   * For a joined image: the rights text of the archive record itself, as it was before the join
   * put the rights of the Commons file in its place, and whether that text is the archive's
   * copyright-free mark of 2018.
   */
  archiveRights?: { text: string; isMark: boolean };
}

export interface Classification {
  group: 1 | 2 | 3;
  forSale: boolean;
  /** Empty exactly when `forSale`. Outside group 1 it holds the one reason the image is not in group 1. */
  saleBlockedBy: SaleBlock[];
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Rights group and sale status of one image.
 *
 * - Open collection = source `rijksmuseum`, any `commons-*`, or a record joined to a Commons file.
 * - Open collection and open rights: group 1. It is for sale unless a block applies: no print file,
 *   no size sharp enough, sensitive, an image that is not hand-checked and is dated 1946 or later
 *   (a photo or postcard also when it is not dated at all, or only by a year before photography;
 *   all give the block `after-1945-unchecked`), a maker who by the record's own death year
 *   died less than 70 years ago and whose image is not hand-checked (`maker-rights`), or, for a
 *   joined image, an archive record that names a rights holder while no death year on record
 *   shows that the work is free (`archive-names-holder`).
 * - The setting "archive photos for sale" off moves the Commons copies of archive images (joined
 *   records, and `commons-saa` files that found no archive record) from group 1 to group 2.
 * - An archive record with the mark and no Commons file: group 2. It has no open print file.
 * - Everything else, and every record whose rights are not stated as open: group 3.
 */
export function classify(r: ImageRecord, ctx: ClassifyContext): Classification {
  const notOpen: Classification = { group: 3, forSale: false, saleBlockedBy: ['not-open'] };

  // Open only on the source's own statement. No statement, or a flag that is not exactly true: not open.
  if (r.rightsOpen !== true || !hasText(r.rightsRaw)) return notOpen;

  const joined = ctx.joinedCommons === true;
  const openCollection = joined || r.source === 'rijksmuseum' || r.source.startsWith('commons-');

  if (!openCollection) {
    const archive = r.source === 'saa' || r.source === 'saa-monuments';
    return archive ? { group: 2, forSale: false, saleBlockedBy: ['no-print-file'] } : notOpen;
  }

  const archiveCopy = joined || r.source === 'commons-saa';
  if (archiveCopy && ctx.settings.archivePhotosForSale !== true) {
    return { group: 2, forSale: false, saleBlockedBy: ['setting-off'] };
  }

  const blocks: SaleBlock[] = [];
  if (!hasText(r.printUrl)) blocks.push('no-print-file');
  if (ctx.sizes.length === 0) blocks.push('not-sharp');
  if (ctx.sensitive) blocks.push('sensitive');
  // A photo or postcard needs a year that shows it is from before 1946. Dated later, or not dated
  // at all, it waits for the check by hand. A year that is a typing error (1069 on a photo) is no date.
  // Every year the record carries has to lie before 1946: years the wrong way round (1960 to 1930)
  // or one end that is no number show nothing.
  const years = yearsWithoutTypingError(r.kind, r);
  const given = [years.yearFrom, years.yearTo].filter((year) => year !== undefined);
  const shownOlder = given.length > 0 && given.every((year) => typeof year === 'number' && year < FIRST_YEAR_TO_CHECK);
  const checked = ctx.handChecked.has(r.id);
  const isPhoto = r.kind === 'photo' || r.kind === 'postcard';
  // The years of a photo that all lie before photography are the years of what it shows.
  const fromBeforePhotos = isPhoto && typeof years.yearTo === 'number' && years.yearTo < FIRST_YEAR_OF_PHOTOGRAPHY;
  // Every other kind is held back only by a year that says 1946 or later: a print without a date is left alone.
  const datedLater = given.some((year) => typeof year === 'number' && year >= FIRST_YEAR_TO_CHECK);
  if (!checked && (isPhoto ? !shownOlder || fromBeforePhotos : datedLater)) blocks.push('after-1945-unchecked');
  // The source's own data on the maker goes before its public-domain mark: a death year less than
  // 70 years back means the work is still protected. A wrong person link in the source is lifted
  // by hand, through the same list.
  const buildYear = ctx.buildYear ?? new Date().getFullYear();
  if (!checked && typeof r.makerDeathYear === 'number' && r.makerDeathYear > lastFreeDeathYear(buildYear)) blocks.push('maker-rights');
  // A joined image is sold on the word of the page at Commons. Where the archive's own record
  // does not carry its copyright-free mark but names a holder (an heir, a firm, the archive
  // itself), the two sources do not agree, and the image is sold only when a death year on record
  // settles it: a maker who died 71 or more years before the year of the build. The record
  // carries the latest death year known, so that is the one that counts. No death year: not for
  // sale. The hand-checked list does not lift this block; it says nothing about a holder.
  const namesHolder = joined && ctx.archiveRights !== undefined && ctx.archiveRights.isMark !== true && hasText(ctx.archiveRights.text);
  const makerFree = typeof r.makerDeathYear === 'number' && r.makerDeathYear <= lastFreeDeathYear(buildYear);
  if (namesHolder && !makerFree) blocks.push('archive-names-holder');
  return { group: 1, forSale: blocks.length === 0, saleBlockedBy: blocks };
}

/** The ids of a list file: one id per line, text after `#` is a note. */
export function parseIdList(text: string): Set<string> {
  const ids = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const hash = line.indexOf('#');
    const id = (hash < 0 ? line : line.slice(0, hash)).trim();
    if (id !== '') ids.add(id);
  }
  return ids;
}

/** The hand-checked image ids of the repository's list (`hand-checked.txt`), for `ClassifyContext.handChecked`. */
export function loadHandChecked(): Set<string> {
  return parseIdList(readFileSync(HAND_CHECKED_FILE, 'utf8'));
}
