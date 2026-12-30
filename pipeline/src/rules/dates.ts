/**
 * Years of an image, from the three ways the sources write a date.
 *
 * Every function returns `{ yearFrom, yearTo }` with both ends, or `{}` for "undated".
 * A year that cannot be real (a placeholder, a year after `LATEST_YEAR`, a range that ends
 * before it starts) is never returned: the image is then undated instead of plotted in a wrong year.
 *
 * "After" and "before" mean the same in every source: "na 1885" is 1885 to 1910 and "voor 1905" is
 * 1880 to 1905. The three readers know nothing about the kind of image; the one rule that needs
 * the kind (`yearsWithoutTypingError`) is applied by the code that has both.
 */
import type { Kind, YearRange } from '../schema.ts';

/** The latest year an image can have. A later year in a source is a placeholder or a mistake. */
export const LATEST_YEAR = 2026;

/** Years the sources use for "no value": the archive's begin 4712 and end 9999, and the year 0. */
const PLACEHOLDER_YEARS: ReadonlySet<number> = new Set([0, 4712, 9999]);

/** How far "ca." widens a year, on each side. */
const CIRCA_YEARS = 5;
/** How far "after" and "before" reach when the other end is not given. */
const OPEN_END_YEARS = 25;
/**
 * The words for "this year or later" and "this year or earlier", Dutch and English. They stand
 * directly before the year (a "ca." may come between). The longer forms come first.
 */
const AFTER_WORDS = 'in of na|in or after|na|after';
const BEFORE_WORDS = 'in of voor|in or before|voor|vóór|before';
/** Free text: a four-digit number below this is not read as a year. */
const FREE_TEXT_FIRST_YEAR = 1400;
/**
 * A photo or postcard that carries a year before this one was not dated that way on purpose: the
 * year is a typing error (1069, 1085 and 1190 occur on archive photos). The line is not drawn at
 * the first photographs, because a photo of an old painting is often dated by the painting.
 */
export const FIRST_YEAR_ON_A_PHOTO = 1400;

function isRealYear(year: number): boolean {
  return Number.isInteger(year) && year <= LATEST_YEAR && !PLACEHOLDER_YEARS.has(year);
}

// ---------------------------------------------------------------------------------------------
// Archive: begin and end as ISO dates
// ---------------------------------------------------------------------------------------------

const ISO_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ]\S.*)?)?)?$/;

interface IsoParts { year: number; month?: number; day?: number }

/** A date `YYYY`, `YYYY-MM` or `YYYY-MM-DD` (a time may follow) with a real year; anything else is no value. */
function parseIso(text: string | undefined): IsoParts | undefined {
  if (typeof text !== 'string') return undefined;
  const m = ISO_DATE.exec(text.trim());
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = m[2] === undefined ? undefined : Number(m[2]);
  const day = m[3] === undefined ? undefined : Number(m[3]);
  if (!isRealYear(year)) return undefined;
  if (month !== undefined && (month < 1 || month > 12)) return undefined;
  if (day !== undefined && (day < 1 || day > 31)) return undefined;
  return { year, month, day };
}

/**
 * Years of an archive record from its begin and end date (`'1894-01-01'`, `'1894-12-31'`).
 * A placeholder side (begin 4712, end 9999) is dropped and the other side is used for both:
 * the record gets the one year the source gives, it is not widened the way "voor 1900" is in text.
 * Begin after end is undated.
 */
export function yearsFromIsoRange(begin?: string, end?: string): YearRange {
  const b = parseIso(begin);
  const e = parseIso(end);
  if (b && e) {
    // A missing month or day counts as the first day for a begin and the last day for an end.
    const beginKey = b.year * 10_000 + (b.month ?? 1) * 100 + (b.day ?? 1);
    const endKey = e.year * 10_000 + (e.month ?? 12) * 100 + (e.day ?? 31);
    if (beginKey > endKey) return {};
    return { yearFrom: b.year, yearTo: e.year };
  }
  const one = b ?? e;
  return one ? { yearFrom: one.year, yearTo: one.year } : {};
}

// ---------------------------------------------------------------------------------------------
// Rijksmuseum: display strings
// ---------------------------------------------------------------------------------------------

/**
 * One side of a display string: `[qualifier] [ca.] YYYY[-MM[-DD]]`.
 * Group 1 = "after" words, 2 = "before" words, 3 = circa, 4 = year (1 to 4 digits, a minus for years
 * before the common era). Month and day are matched and not used.
 */
const RIJKS_PART = new RegExp(
  `^(?:(${AFTER_WORDS})|(${BEFORE_WORDS}))?\\s*(ca\\.|c\\.|circa)?\\s*(-?\\d{1,4})(?:-\\d{2}(?:-\\d{2})?)?$`,
  'iu',
);

interface Span { from: number; to: number }

function rijksPart(text: string): Span | undefined {
  const m = RIJKS_PART.exec(text);
  if (!m) return undefined;
  const year = Number(m[4]);
  if (!isRealYear(year)) return undefined;
  let from = year;
  let to = year;
  if (m[1] !== undefined) to = year + OPEN_END_YEARS;
  if (m[2] !== undefined) from = year - OPEN_END_YEARS;
  if (m[3] !== undefined) {
    from -= CIRCA_YEARS;
    to += CIRCA_YEARS;
  }
  return { from, to };
}

/** One display string: a single side, or two sides joined by " - ". Unreadable or impossible: undefined. */
function rijksSpan(text: string): Span | undefined {
  const parts = text.replace(/\s+/g, ' ').trim().split(' - ');
  if (parts.length > 2) return undefined;
  const first = rijksPart(parts[0]);
  if (!first) return undefined;
  let span = first;
  if (parts.length === 2) {
    const second = rijksPart(parts[1]);
    if (!second) return undefined;
    // The first side gives the start, the second side the end.
    span = { from: first.from, to: second.to };
  }
  if (span.from > span.to) return undefined;
  return { from: span.from, to: Math.min(span.to, LATEST_YEAR) };
}

/**
 * Years from the Rijksmuseum's display strings, one or more per record
 * (`'1816'`, `'1892-03'`, `'1796 - 1849'`, `'ca. 1825'`, `'na 1675'`, `'in of na 1837 - in of voor 1850'`,
 * and the English forms `c.`, `after`, `before`, `in or after`, `in or before`).
 *
 * "ca." widens by 5 years on each side; "after" runs from the year to 25 years later, "before" from
 * 25 years earlier to the year. In a range the first side gives the start and the second the end.
 * Several strings give the overall earliest and latest. A string that does not fit this grammar
 * adds nothing.
 */
export function yearsFromRijksDate(texts: string[]): YearRange {
  let from: number | undefined;
  let to: number | undefined;
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    const span = rijksSpan(text);
    if (!span) continue;
    from = from === undefined ? span.from : Math.min(from, span.from);
    to = to === undefined ? span.to : Math.max(to, span.to);
  }
  return from === undefined || to === undefined ? {} : { yearFrom: from, yearTo: to };
}

// ---------------------------------------------------------------------------------------------
// Free text (Commons date field and similar)
// ---------------------------------------------------------------------------------------------

/** An element that is not shown, with what is inside it. Commons hides a machine-readable date this way. */
const HIDDEN_ELEMENT = /<([a-z][a-z0-9]*)\b[^>]*\bdisplay\s*:\s*none[^>]*>[\s\S]*?<\/\1\s*>/gi;
/** The same machine-readable date when the tags were removed before: `date QS:P571,+1893-00-00T00:00:00Z/9`. */
const MACHINE_DATE_TAIL = /date\s+QS:[\s\S]*$/i;
const TAG = /<[^>]*>/g;
const CHARACTER_REFERENCE = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi;
/** "25 juli 2005 (originele uploaddatum)": the day the file was uploaded, not the date of the picture. */
const UPLOAD_DATE = /upload[\s-]?(?:date|datum)/i;
/**
 * Four digits that stand alone: not glued to a letter or to more digits (`P1480`, `20011913`,
 * `1600x1200` are no years). A final "s" is allowed (`1940s`).
 */
const LONE_FOUR_DIGITS = String.raw`(?<![\p{L}\p{N}])(\d{4})(?:(?![\p{L}\p{N}])|(?=s(?![\p{L}\p{N}])))`;
/**
 * A year with the word that may stand directly before it: "na 1885", "voor ca. 1905", "in of na 1837".
 * Group 1 = an "after" word, 2 = a "before" word, 3 = the year. The word has to be a word of its
 * own ("voorjaar 1905" and "Panorama 1905" carry none) and only white space and a "ca." may stand
 * between it and the year.
 */
const YEAR_WITH_WORD = new RegExp(
  String.raw`(?:(?<![\p{L}\p{N}])(?:(${AFTER_WORDS})|(${BEFORE_WORDS}))\s+(?:(?:circa|ca\.?|c\.)\s*)?)?${LONE_FOUR_DIGITS}`,
  'giu',
);
/** `circa`, `ca.`, `ca` as a word, or `c.` directly before a number. Not the end of a word or of initials. */
const CIRCA = /(?<![\p{L}\p{N}.])(?:circa|ca\.?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.])c\.\s*(?=\d)/iu;

/**
 * Years from free text. HTML is stripped, every four-digit number from 1400 to `LATEST_YEAR` that
 * stands alone is a year, and the result runs from the earliest to the latest.
 *
 * "na" (after) directly before the latest year lets the result run 25 years past it, "voor" (before)
 * directly before the earliest year lets it start 25 years earlier: "na 1885" is 1885 to 1910 and
 * "voor 1905" is 1880 to 1905, as in the Rijksmuseum's strings. The word does nothing for an end
 * that another year gives: "na 1880 en voor 1900" is 1880 to 1900.
 *
 * `circa`, `ca.` or `c.` anywhere in the text widens the result by 5 years on each side. No year: undated.
 * Hidden machine-readable dates are ignored, and an upload date is not the date of the picture.
 */
export function yearsFromFreeText(text: string): YearRange {
  if (typeof text !== 'string') return {};
  const plain = text
    .replace(HIDDEN_ELEMENT, ' ')
    .replace(MACHINE_DATE_TAIL, ' ')
    .replace(TAG, ' ')
    .replace(CHARACTER_REFERENCE, ' ')
    .normalize('NFC');
  if (UPLOAD_DATE.test(plain)) return {};
  // The earliest and the latest year named, and how far the word before each lets the range reach.
  let firstYear: number | undefined;
  let lastYear: number | undefined;
  let from = 0;
  let to = 0;
  for (const m of plain.matchAll(YEAR_WITH_WORD)) {
    const year = Number(m[3]);
    if (year < FREE_TEXT_FIRST_YEAR || !isRealYear(year)) continue;
    const start = m[2] !== undefined ? year - OPEN_END_YEARS : year;
    const end = m[1] !== undefined ? year + OPEN_END_YEARS : year;
    if (firstYear === undefined || year < firstYear) {
      firstYear = year;
      from = start;
    } else if (year === firstYear) {
      from = Math.min(from, start);
    }
    if (lastYear === undefined || year > lastYear) {
      lastYear = year;
      to = end;
    } else if (year === lastYear) {
      to = Math.max(to, end);
    }
  }
  if (firstYear === undefined || lastYear === undefined) return {};
  if (CIRCA.test(plain)) {
    from -= CIRCA_YEARS;
    to += CIRCA_YEARS;
  }
  return { yearFrom: from, yearTo: Math.min(to, LATEST_YEAR) };
}

// ---------------------------------------------------------------------------------------------
// Kind and year together
// ---------------------------------------------------------------------------------------------

/**
 * The years of a record, checked against its kind. A photo or postcard with a year before
 * `FIRST_YEAR_ON_A_PHOTO` at either end is undated: the year is a typing error, and an image is
 * better off the time bar than plotted nine centuries early. Every other kind keeps its years
 * (a print or a map can be that old).
 *
 * Only the years come back. The source's own wording (`dateText`) is the caller's to keep.
 * The readers above do not know the kind, so the code that builds or merges a record calls this.
 */
export function yearsWithoutTypingError(kind: Kind, years: YearRange): YearRange {
  const kept: YearRange = {};
  if (years.yearFrom !== undefined) kept.yearFrom = years.yearFrom;
  if (years.yearTo !== undefined) kept.yearTo = years.yearTo;
  if (kind !== 'photo' && kind !== 'postcard') return kept;
  const tooEarly = (year: number | undefined): boolean => year !== undefined && year < FIRST_YEAR_ON_A_PHOTO;
  return tooEarly(kept.yearFrom) || tooEarly(kept.yearTo) ? {} : kept;
}
