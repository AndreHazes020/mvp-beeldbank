/**
 * How an image is written and addressed: its years as text, the address of its picture at a
 * width, and the link to its record at the source.
 */
import type { IndexImage } from '../../../shared/index-format.ts';
import archiveHosts from '../data/archive-hosts.json';
import { UUID_MARK, type Settings } from '../data/settings.ts';
import type { Lang, Period } from '../store/types.ts';
import { archivePicturesShown } from './filters.ts';

// ---------------------------------------------------------------------------------------------
// The archive's own hosts

/**
 * The hosts of the Stadsarchief. Nothing the builders run ever sends a request to them (the e2e
 * harness reads the same list and fails a run that tries). The app itself builds an address on
 * one of them in two cases only, both behind a setting: the small picture of an archive image
 * (`archivePictures` and `archivePictureTemplate`) and the link to an archive record (`archiveLink`).
 */
export const ARCHIVE_HOSTS: readonly string[] = archiveHosts;

/** Whether an address is on one of the archive's hosts (or a sub-host of one). */
export function isArchiveAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return ARCHIVE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

// ---------------------------------------------------------------------------------------------
// Years

/** `circa`, `ca.`, `ca` as a word, or `c.` directly before a number; not the end of a word or of initials. The same reading as the pipeline's date rules. */
const ABOUT = /(?<![\p{L}\p{N}.])(?:circa|ca\.?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.])c\.\s*(?=\d)/iu;

/**
 * The years of an image as text: `1895`, `1890–1900`, and `ca. 1895` when the source's own
 * wording (`dt`) says "about". The index widens an "about" year by five years each way; the
 * text gives back the year the source names. "ca." is written the same in Dutch and English.
 */
export function yearsText(img: { y: [number, number]; dt?: string }, _lang: Lang): string {
  const [from, to] = img.y;
  const range = (a: number, b: number): string => (a === b ? String(a) : `${a}–${b}`);
  if (img.dt === undefined || !ABOUT.test(img.dt)) return range(from, to);
  // The years the source names, as far as they lie inside the years of the index.
  const named = (img.dt.match(/(?<!\d)\d{3,4}(?!\d)/g) ?? []).map(Number).filter((y) => y >= from && y <= to);
  if (named.length === 0) return `ca. ${range(from, to)}`;
  return `ca. ${range(Math.min(...named), Math.max(...named))}`;
}

/** A period as text: `1900–1925`. The same in both languages. */
export function periodText(p: Period): string {
  return `${p.from}–${p.to}`;
}

// ---------------------------------------------------------------------------------------------
// Pictures

/**
 * The widths a Wikimedia Commons picture is asked at. 960 and up are the steps the Commons
 * data contract saw its server hand out; 500 is the width the index itself carries for every
 * Commons picture. Other widths are not asked for.
 */
export const COMMONS_WIDTHS = [500, 960, 1280, 1920, 3840] as const;

const COMMONS_SMALL = /^https:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\/([^?#]+)/;
const COMMONS_FILE = /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/[0-9a-f]\/[0-9a-f]{2}\/([^?#/]+)$/;
const IIIF = /^https:\/\/iiif\.micr\.io\/([A-Za-z0-9_-]+)\/full\//;
/** The narrowest picture asked from the Rijksmuseum's image server. */
const IIIF_MIN_WIDTH = 100;

/** The file name of the Commons picture of an image, as it is written in an address; undefined when its picture is not on Commons. */
function commonsName(img: IndexImage): string | undefined {
  return (img.th !== undefined ? COMMONS_SMALL.exec(img.th)?.[1] : undefined) ?? (img.pu !== undefined ? COMMONS_FILE.exec(img.pu)?.[1] : undefined);
}

/**
 * The address of the picture of an image at about `widthPx` pixels wide (the width on screen
 * times the pixel ratio of the screen), or undefined when there is no picture to show.
 *
 *  - Wikimedia Commons: the smallest of `COMMONS_WIDTHS` that is at least `widthPx`.
 *  - Rijksmuseum: exactly that width (never wider than the picture itself).
 *  - an archive image of group 2: `s.archivePictureTemplate` with the picture's code, only when
 *    `s.archivePictures` is on. Its size is fixed by the template, whatever `widthPx` says.
 *  - group 3: never a picture.
 *
 * It never gives the print file (`pu`): that is fetched only when an order is placed.
 */
export function pictureUrl(img: IndexImage, widthPx: number, s: Settings): string | undefined {
  if (img.g === 3) return undefined;
  const want = Number.isFinite(widthPx) && widthPx > 0 ? Math.ceil(widthPx) : 1;

  const name = commonsName(img);
  if (name !== undefined) {
    const width = COMMONS_WIDTHS.find((w) => w >= want) ?? COMMONS_WIDTHS[COMMONS_WIDTHS.length - 1];
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${name}?width=${width}`;
  }

  const iiif = (img.th !== undefined ? IIIF.exec(img.th)?.[1] : undefined) ?? (img.pu !== undefined ? IIIF.exec(img.pu)?.[1] : undefined);
  if (iiif !== undefined) {
    const widest = img.w !== undefined && img.w > 0 ? img.w : Infinity;
    const width = Math.min(Math.max(want, IIIF_MIN_WIDTH), widest);
    return `https://iiif.micr.io/${iiif}/full/${width},/0/default.jpg`;
  }

  // A small picture from somewhere else: as the index gives it, but never from the archive's hosts.
  if (img.th !== undefined) return /^https:\/\//i.test(img.th) && !isArchiveAddress(img.th) ? img.th : undefined;

  if (img.g === 2 && img.au !== undefined && archivePicturesShown(s)) {
    const template = s.archivePictureTemplate;
    // Rule 10: only a small picture. The 640 × 480 file of the 2018 copy is never loaded.
    if (!template.startsWith('https://') || !template.includes(UUID_MARK) || /640\s*[x×]\s*480/i.test(template)) return undefined;
    return template.split(UUID_MARK).join(encodeURIComponent(img.au));
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Links to the source

const SOURCE_NAMES: Partial<Record<IndexImage['s'], string>> = {
  'adamnet-am': 'Amsterdam Museum',
  'adamnet-nha': 'Noord-Hollands Archief',
  'adamnet-iisg': 'Internationaal Instituut voor Sociale Geschiedenis',
};
const ARCHIVE_NAME = 'Stadsarchief Amsterdam';

/**
 * The front page of the archive's image bank, for design rule 11: while no form of link to a
 * record is known to work (`archiveLink: 'none'`), an archive record shows its image number as
 * text and this one link, never a guessed search link. The builders have not opened this address
 * (nothing here requests the archive's hosts): it is to be checked on a phone with the phone test.
 */
export const ARCHIVE_FRONT_PAGE: { href: string; label: string } = { href: 'https://archief.amsterdam/beeldbank/', label: 'Beeldbank Stadsarchief Amsterdam' };

function webAddress(url: string | undefined): string | undefined {
  return url !== undefined && /^https?:\/\/[^\s]+$/i.test(url) ? url : undefined;
}

/**
 * Where the record of an image can be found at its source. `label` is the name of the source
 * (a proper name, the same in both languages), to put in a sentence such as "Bekijk bij {label}".
 *
 *  - a picture from Wikimedia Commons (also an archive record that shows its Commons copy): the
 *    Commons page, by its page number (`cp`) when the index has it;
 *  - a Rijksmuseum image: its record;
 *  - an archive record without Commons copy, design rule 11: per `s.archiveLink`. 'afbeelding':
 *    the address of the 2018 copy with the image number. 'detail': the detail page with the
 *    picture code, and no link when the record has no code. 'none': no link (show the image
 *    number as text, with `ARCHIVE_FRONT_PAGE`);
 *  - a record of another collection: its own page.
 */
export function sourceLink(img: IndexImage, s: Settings): { href: string; label: string } | undefined {
  if (Number.isInteger(img.cp) && (img.cp as number) > 0) {
    return { href: `https://commons.wikimedia.org/wiki/Special:Redirect/page/${img.cp}`, label: 'Wikimedia Commons' };
  }
  const name = commonsName(img);
  if (name !== undefined) return { href: `https://commons.wikimedia.org/wiki/File:${name}`, label: 'Wikimedia Commons' };

  if (img.s === 'commons-saa' || img.s === 'commons-na' || img.s === 'commons-rce' || img.s === 'commons-other') {
    const page = webAddress(img.u);
    return page !== undefined && page.startsWith('https://commons.wikimedia.org/') ? { href: page, label: 'Wikimedia Commons' } : undefined;
  }

  if (img.s === 'saa' || img.s === 'saa-monuments') {
    if (s.archiveLink === 'afbeelding') {
      const stored = webAddress(img.u);
      if (stored !== undefined && /^https?:\/\/beeldbank\.amsterdam\.nl\/afbeelding\/[^/?#]+$/i.test(stored)) return { href: stored, label: ARCHIVE_NAME };
      return img.an !== undefined ? { href: `http://beeldbank.amsterdam.nl/afbeelding/${encodeURIComponent(img.an)}`, label: ARCHIVE_NAME } : undefined;
    }
    if (s.archiveLink === 'detail') {
      return img.au !== undefined ? { href: `https://archief.amsterdam/beeldbank/detail/${encodeURIComponent(img.au)}`, label: ARCHIVE_NAME } : undefined;
    }
    return undefined;
  }

  const page = webAddress(img.u);
  if (page === undefined || isArchiveAddress(page)) return undefined;
  if (img.s === 'rijksmuseum') return { href: page, label: 'Rijksmuseum' };
  return { href: page, label: SOURCE_NAMES[img.s] ?? img.c };
}
