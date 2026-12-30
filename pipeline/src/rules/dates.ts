/**
 * Years of an image, from the three ways the sources write a date.
 *
 * Every function returns `{ yearFrom, yearTo }` with both ends, or `{}` for "undated".
 * A year that cannot be real (a placeholder, a year after `LATEST_YEAR`, a range that ends
 * before it starts) is never returned: the image is then undated instead of plotted in a wrong year.
 */
import type { YearRange } from '../schema.ts';

/** The latest year an image can have. A later year in a source is a placeholder or a mistake. */
export const LATEST_YEAR = 2026;

/** Years the sources use for "no value": the archive's begin 4712 and end 9999, and the year 0. */
const PLACEHOLDER_YEARS: ReadonlySet<number> = new Set([0, 4712, 9999]);

/** How far "ca." widens a year, on each side. */
const CIRCA_YEARS = 5;
/** How far "after" and "before" reach when the other end is not given. */
const OPEN_END_YEARS = 25;
/** Free text: a four-digit number below this is not read as a year. */
const FREE_TEXT_FIRST_YEAR = 1400;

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
 * A placeholder side (begin 4712, end 9999) is dropped and the other side is used for both.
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
const RIJKS_PART =
  /^(?:(in of na|in or after|na|after)|(in of voor|in or before|voor|before))?\s*(ca\.|c\.|circa)?\s*(-?\d{1,4})(?:-\d{2}(?:-\d{2})?)?$/i;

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
const LONE_FOUR_DIGITS = /(?<![\p{L}\p{N}])\d{4}(?:(?![\p{L}\p{N}])|(?=s(?![\p{L}\p{N}])))/gu;
/** `circa`, `ca.`, `ca` as a word, or `c.` directly before a number. Not the end of a word or of initials. */
const CIRCA = /(?<![\p{L}\p{N}.])(?:circa|ca\.?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.])c\.\s*(?=\d)/iu;

/**
 * Years from free text. HTML is stripped, every four-digit number from 1400 to `LATEST_YEAR` that
 * stands alone is a year, and the result runs from the earliest to the latest. `circa`, `ca.` or `c.`
 * anywhere in the text widens the result by 5 years on each side. No year: undated.
 * Hidden machine-readable dates are ignored, and an upload date is not the date of the picture.
 */
export function yearsFromFreeText(text: string): YearRange {
  if (typeof text !== 'string') return {};
  const plain = text
    .replace(HIDDEN_ELEMENT, ' ')
    .replace(MACHINE_DATE_TAIL, ' ')
    .replace(TAG, ' ')
    .replace(CHARACTER_REFERENCE, ' ');
  if (UPLOAD_DATE.test(plain)) return {};
  let from: number | undefined;
  let to: number | undefined;
  for (const m of plain.matchAll(LONE_FOUR_DIGITS)) {
    const year = Number(m[0]);
    if (year < FREE_TEXT_FIRST_YEAR || !isRealYear(year)) continue;
    from = from === undefined ? year : Math.min(from, year);
    to = to === undefined ? year : Math.max(to, year);
  }
  if (from === undefined || to === undefined) return {};
  if (CIRCA.test(plain)) {
    from -= CIRCA_YEARS;
    to = Math.min(to + CIRCA_YEARS, LATEST_YEAR);
  }
  return { yearFrom: from, yearTo: to };
}
