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

const HAND_CHECKED_FILE = fileURLToPath(new URL('./hand-checked.txt', import.meta.url));

/** A photo or postcard dated in this year or later is sold only from the hand-checked list (rule 13). */
export const FIRST_YEAR_TO_CHECK = 1946;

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
 *   no size sharp enough, sensitive, or a photo or postcard from 1946 on that is not hand-checked.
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
  const lastYear = r.yearTo ?? r.yearFrom;
  if (
    (r.kind === 'photo' || r.kind === 'postcard') &&
    lastYear !== undefined &&
    lastYear >= FIRST_YEAR_TO_CHECK &&
    !ctx.handChecked.has(r.id)
  ) {
    blocks.push('after-1945-unchecked');
  }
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
