/**
 * Wikimedia Commons: copies of Stadsarchief images (a category tree), press photos of the
 * Nationaal Archief and photos of the Rijksdienst voor het Cultureel Erfgoed.
 *
 * Stages
 *   fetch:commons-saa   the category tree, then the files of every category, then the files that
 *                       link to the archive from outside the tree, then the page text of archive
 *                       files that still have no image number
 *   fetch:commons-na    files found by searching, one listing per first letter of the file name
 *   fetch:commons-rce   the same for the third set
 *   normalize:commons   everything on disk to data/work/records/commons-*.jsonl.gz
 *
 * A listing that comes from a search is asked oldest file first, so that its order does not shift
 * between two pages. A listing that was started before that goes on in the order it was started in.
 *
 * Arguments of the fetch stages: --max-requests=N (answers taken in this run),
 * --per-listing=N (answers per category or letter in this run), --limit=N (files per request,
 * default 100), --no-outside, --no-wikitext.
 *
 * Every answer is saved as data/raw/commons/<set>/<part>/<name>/pNNNNN.json.gz next to a
 * state.json that holds the continue token, so a run that stops goes on with the next page.
 * The host limits this client to a few answers a minute: the harvester waits as long as it is
 * told, never asks twice at once and never shortens a wait.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { RAW, WORK } from '../config.ts';
import { openJsonlWriter, writeFileAtomic } from '../lib/files.ts';
import { HostOnHoldError, HttpError, RefusedHostError, politeFetch } from '../lib/http.ts';
import { yearsFromFreeText, yearsWithoutTypingError } from '../rules/dates.ts';
import { kindFromCommons } from '../rules/kind.ts';
import type { ImageRecord, PlaceHint, SourceId, YearRange } from '../schema.ts';

export type CommonsSet = 'saa' | 'na' | 'rce';

// ---------------------------------------------------------------------------------------------
// Text

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Parts of a value that a reader of the page does not see (machine-readable dates, English doubles). */
const HIDDEN_PART = /<(span|div|p|small|abbr|bdi)\b[^>]*\bstyle\s*=\s*"[^"]*display\s*:\s*none[^"]*"[^>]*>[\s\S]*?<\/\1\s*>/gi;

/** The visible lines of a value that holds HTML: hidden parts and tags gone, spaces collapsed, empty lines dropped. */
export function htmlToLines(html: string | undefined): string[] {
  if (typeof html !== 'string' || html === '') return [];
  const text = html
    .replace(HIDDEN_PART, ' ')
    .replace(/<\s*(?:br\s*\/?|\/?p|\/?div|\/?li|\/?tr|\/?h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '');
}

function htmlToText(html: string | undefined): string {
  return htmlToLines(html).join(' ');
}

function metaValue(extmetadata: unknown, key: string): string | undefined {
  const entry = (extmetadata as Record<string, { value?: unknown } | undefined> | undefined)?.[key];
  const value = entry?.value;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Image number and record code of the archive

/**
 * The shapes of an archive image number that are safe to pick out of a file name
 * (twelve digits, letters plus digits, digits-letter-digits, the KOG forms; an optional _001).
 */
const numberShapes = (beforeSuffix: string): string =>
  [
    String.raw`KOG-[A-Z]{2}-\d-\d{2}-\d{2,3}[A-Z]?(?:-\d{1,2})?`,
    String.raw`[A-Z]{1,5}\d{11,14}(?:${beforeSuffix}\d{3})?`,
    String.raw`\d{4,5}[A-Z]{1,2}\d{6}`,
    String.raw`\d{12}(?:${beforeSuffix}\d{3})?`,
  ].join('|');
const NUMBER_IN_NAME = new RegExp(`(?<![A-Za-z0-9])(?:${numberShapes('[ _]')})(?![A-Za-z0-9])`);
/** The same shapes in running text, where a space starts a new word. */
const NUMBER_IN_TEXT = new RegExp(`(?<![A-Za-z0-9])(?:${numberShapes('_')})(?![A-Za-z0-9])`);
/** The code of a record or a picture: its last block can be twelve digits, which is no image number. */
const RECORD_CODE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** Where the place of the number says what it is, the archive's own spelling is taken as it stands. */
const NUMBER_TOKEN = String.raw`([A-Za-z0-9][A-Za-z0-9_-]{2,23})`;
const NUMBER_IN_LINK = new RegExp(String.raw`(?:beeldbank\.amsterdam\.nl|archief\.amsterdam/beeldbank)/afbeelding/${NUMBER_TOKEN}`, 'i');
const NUMBER_IN_LINE = new RegExp(String.raw`Afbeeldingsbestand\s*:?\s*${NUMBER_TOKEN}`);
const NUMBER_IN_TEMPLATE = new RegExp(String.raw`\|\s*accession[ _]number\s*=\s*${NUMBER_TOKEN}`, 'i');

function token(re: RegExp, text: string | undefined): string | undefined {
  if (!text) return undefined;
  const found = re.exec(text)?.[1];
  return found !== undefined && /\d/.test(found) ? found : undefined;
}

/** A number of one of the safe shapes anywhere in `text`. */
function shaped(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return NUMBER_IN_TEXT.exec(text.replace(RECORD_CODE, ' '))?.[0];
}

/**
 * The Stadsarchief image number of a file: from the file name, else the picture link of the
 * source line, else the line "Afbeeldingsbestand" of the description, else a number of a safe
 * shape in the source line (older uploads write "record number 010056915123" there, or link to
 * a search for the number), else the page text (template field, link, line).
 */
export function extractImageNumber(o: { title: string; credit?: string; description?: string; wikitext?: string }): string | undefined {
  const inName = NUMBER_IN_NAME.exec(o.title ?? '')?.[0];
  if (inName !== undefined) return inName.replace(' ', '_'); // a file name shows "_001" as " 001"
  const description = htmlToLines(o.description).join('\n'); // line by line, so a tag between two values does not glue them
  const credit = htmlToLines(o.credit).join('\n');
  return (
    token(NUMBER_IN_LINK, o.credit) ??
    token(NUMBER_IN_LINK, o.description) ??
    token(NUMBER_IN_LINE, description) ??
    token(NUMBER_IN_LINE, credit) ??
    shaped(credit) ?? // the words of the source line
    shaped(o.credit ? decodeEntities(o.credit).replace(/%[0-9a-f]{2}/gi, ' ') : undefined) ?? // the addresses of its links
    token(NUMBER_IN_TEMPLATE, o.wikitext) ??
    token(NUMBER_IN_LINK, o.wikitext) ??
    token(NUMBER_IN_LINE, o.wikitext)
  );
}

const DETAIL_LINK = /archief\.amsterdam\/(?:beeldbank\/)?detail\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/** The code of the record in a link to the archive's detail page, lower case. */
export function extractArchiveUuid(o: { credit?: string; description?: string }): string | undefined {
  for (const text of [o.credit, o.description]) {
    const found = text ? DETAIL_LINK.exec(text)?.[1] : undefined;
    if (found) return found.toLowerCase();
  }
  return undefined;
}

const ARCHIVE_NAMED = /beeldbank\.amsterdam\.nl|archief\.amsterdam|stadsarchief\.amsterdam\.nl/i;
const ARCHIVE_NAMED_IN_PAGE_TEXT = /beeldbank\.amsterdam\.nl|archief\.amsterdam|stadsarchief\.amsterdam\.nl|Institution:Stadsarchief Amsterdam/i;

/**
 * The archive written out in words, for files that give no link to it: today's name, the name it
 * had before ("Gemeentearchief", also as two words) and the English names.
 */
const ARCHIVE_NAME = String.raw`(?:(?:Stadsarchief|Gemeente[- ]?archief)(?: van)? Amsterdam|Amsterdam (?:City|Municipal) Archives?|(?:City|Municipal) Archives?(?: of)? Amsterdam)`;
/** In the source line the name says where the file comes from: "Beeldbank Stadsarchief Amsterdam OSIM00007000678". */
const ARCHIVE_IN_WORDS = new RegExp(String.raw`(?<![\p{L}])${ARCHIVE_NAME}(?![\p{L}])`, 'iu');
/**
 * In a description the name alone can be what the picture shows (a photo of the building, a
 * press photo of its opening) or where a work went later ("geschonken aan het Stadsarchief
 * Amsterdam"). There it counts only where it is given as the holder of the picture:
 * "Instelling: Stadsarchief Amsterdam", "Bron: ...", "(foto Collectie Stadsarchief Amsterdam)",
 * and the caption form "Amsterdam, Stadsarchief Amsterdam, collectie tekeningen en prenten".
 */
const ARCHIVE_AS_HOLDER = new RegExp(String.raw`(?<![\p{L}])(?:(?:Instelling|Bron|Collectie)\s*:?|Amsterdam,)\s*${ARCHIVE_NAME}(?![\p{L}])`, 'iu');

/** Does the file name the archive as its source: by a link to one of its sites, or in words only? */
function namesTheArchive(o: { creditHtml?: string; descriptionHtml?: string; wikitext?: string }): boolean {
  if (ARCHIVE_NAMED.test(o.creditHtml ?? '') || ARCHIVE_NAMED.test(o.descriptionHtml ?? '') || ARCHIVE_NAMED_IN_PAGE_TEXT.test(o.wikitext ?? '')) return true;
  // Words are looked for in what a reader sees, not in the addresses of links.
  return ARCHIVE_IN_WORDS.test(htmlToText(o.creditHtml)) || ARCHIVE_AS_HOLDER.test(htmlToLines(o.descriptionHtml).join('\n'));
}

// ---------------------------------------------------------------------------------------------
// Licence

/**
 * The only values of LicenseShortName and License (compared in lower case) that count as open:
 * public domain and CC0. Anything else, also a value nobody has seen yet, is not open.
 */
export const OPEN_LICENCE_VALUES: string[] = [
  'public domain',
  'pd',
  'pd-old',
  'pd-art',
  'pdm',
  'pdm 1.0',
  'public domain mark',
  'public domain mark 1.0',
  'cc-pd-mark',
  'cc-pd-mark-1.0',
  'cc0',
  'cc0 1.0',
  'cc-zero',
];
const CC0_VALUES = new Set(['cc0', 'cc0 1.0', 'cc-zero']);
const OPEN_VALUES = new Set(OPEN_LICENCE_VALUES);

/**
 * What the file page states. `open` needs a stated value, and every stated value (label and
 * code) must be on the list: a label and a code that disagree are not open. The flag
 * "Copyrighted" is not used: it says "True" for CC0.
 */
export function licenceOf(extmetadata: Record<string, { value: string }>): { open: boolean; short: string } {
  const label = htmlToText(metaValue(extmetadata, 'LicenseShortName'));
  const code = htmlToText(metaValue(extmetadata, 'License'));
  const stated = [label, code].filter((v) => v !== '').map((v) => v.toLowerCase());
  const open = stated.length > 0 && stated.every((v) => OPEN_VALUES.has(v));
  if (!open) return { open: false, short: label || code };
  return { open: true, short: stated.some((v) => CC0_VALUES.has(v)) ? 'CC0' : 'Public domain' };
}

// ---------------------------------------------------------------------------------------------
// Makers

const NO_MAKER = /^(?:anoniem|anonymous|onbekend|onbekende maker|unknown|unknown author|unknown photographer|fotograaf onbekend|onbekende fotograaf|niet bekend|n\.?n\.?|[-?]+)$/i;
const ROLE_NOTE = /\s*\((?:fotograaf|photographer|tekenaar|graveur|uitgever|drukker|maker)\)$/i;
const LIFE_NOTE = /\s*\((?:[^()]*[,;]\s*)?(?:ca\.?\s*)?\d{4}\s*[-–]\s*(?:ca\.?\s*)?\d{4}\)$/;
/** A label of the archive's description block in front of a name ("Vervaardiger: Rijn, Ton van"). */
const MAKER_LABEL = /^(?:Vervaardiger(?![\p{L}])\s*:?|(?:Fotograaf|Maker)\s*:)\s*/iu;
/** The part of such a field that names who holds the rights, which is not the maker. */
const RIGHTS_HOLDER = /^(?:Rechthebbende(?![\p{L}])|Volgens\s.*Rechthebbende(?![\p{L}]))/iu;
const FIRM_NAME = /(?:^|\s)(?:en|&|gebr\.?|gebroeders|atelier|firma|fa\.|zonen|zoon|bureau|co\.?|n\.v\.|uitgeverij|drukkerij)(?:\s|$)/i;
const NAME_PARTICLE = /^(?:van|de|der|den|ter|ten|te|'t|la|le|du|von|v\.d\.|vd)$/;
const NAME_WORD = /^\p{Lu}[\p{L}.'’-]*$/u;

/** "Eck, J. van" to "J. van Eck", when the text after the comma can only be first names, initials and particles. */
function surnameLast(name: string, hadNote: boolean): string {
  const m = /^([^,]+),\s*([^,]+)$/.exec(name);
  if (!m) return name;
  const surname = m[1].trim();
  const rest = m[2].trim().split(' ');
  const surnameWords = surname.split(' ');
  if (surnameWords.length > 3 || rest.length > 5) return name;
  if (!rest.every((word) => NAME_PARTICLE.test(word) || NAME_WORD.test(word))) return name;
  const sure = hadNote || rest.some((word) => word.includes('.') || NAME_PARTICLE.test(word)) || (surnameWords.length === 1 && rest.length <= 2);
  return sure ? `${rest.join(' ')} ${surname}` : name;
}

/**
 * Display names from the field "Artist": without HTML and hidden text, several makers split,
 * placeholders dropped, and the latest year of death that a note in brackets gives.
 */
/**
 * The latest year of death that a note in brackets gives behind a name: "Misset, H.M.J. (Herman;
 * 1875-1958)". Years in brackets are a life span for a person; for a firm they say when it
 * existed, so a text that names a firm gives none.
 */
function deathYearIn(text: string): number | undefined {
  if (FIRM_NAME.test(htmlToText(text))) return undefined;
  let deathYear: number | undefined;
  for (const m of decodeEntities(text).matchAll(/\((?:[^()]*?[\s,])?(\d{4})\s*[-–]\s*(\d{4})\)/g)) {
    const born = Number(m[1]);
    const died = Number(m[2]);
    if (born >= 1300 && died - born >= 15 && died - born <= 110 && died <= 2026) deathYear = Math.max(deathYear ?? 0, died);
  }
  return deathYear;
}

export function makersFromArtist(html: string | undefined): { makers: string[]; deathYear?: number } {
  if (typeof html !== 'string' || html.trim() === '') return { makers: [] };

  const deathYear = deathYearIn(html);

  const makers: string[] = [];
  const add = (name: string): void => {
    const clean = name
      .replace(/^\[\s*(.*?)\s*\]$/, '$1')
      .replace(/[\s,;:]+$/, '')
      .trim();
    if (clean === '' || NO_MAKER.test(clean) || makers.includes(clean)) return;
    makers.push(clean.length > 120 ? `${clean.slice(0, 117)}...` : clean);
  };
  // A semicolon inside brackets belongs to the note of one name: "Philips Jacobsz., C. (Caspar; 1732-1789)".
  for (const part of htmlToText(html).split(/\s+\/\s+|\s*;(?![^()]*\))\s*/)) {
    let name = part.trim().replace(/^\/\s*/, '').replace(MAKER_LABEL, '');
    if (RIGHTS_HOLDER.test(name)) continue;
    let agency: string | undefined;
    const forAgency = /^(.*?)\s+voor\s+(Anefo)$/i.exec(name);
    if (forAgency) {
      name = forAgency[1].trim();
      agency = forAgency[2];
    }
    const before = name;
    name = name.replace(ROLE_NOTE, '').replace(LIFE_NOTE, '');
    add(surnameLast(name, name !== before));
    if (agency) add(agency);
  }
  return deathYear === undefined ? { makers } : { makers, deathYear };
}

// ---------------------------------------------------------------------------------------------
// The description block

/** Labels of the lines the archive's and the Nationaal Archief's descriptions are made of. */
const LINE_LABELS = [
  'Collectie / Archief',
  'Reportage / Serie',
  'Nummer archiefinventaris',
  'Geografische aanduiding',
  'Geografische naam',
  'Auteursrechthebbende',
  'Gebruiksvoorwaarden',
  'Afbeeldingsbestand',
  'Bestanddeelnummer',
  'Inventarisnummer',
  'Instellingsnaam',
  'Geportretteerde',
  'Materiaalsoort',
  'Rechthebbende',
  'Inventarissen',
  'Beschrijving',
  'Documenttype',
  'Vervaardiger',
  'Persoonsnaam',
  'Trefwoorden',
  'Annotatie',
  'Collectie',
  'Fotograaf',
  'Datering',
  'Locatie',
  'Gebouw',
  'Datum',
  'Titel',
];
const LABELLED_LINE = new RegExp(`^(${LINE_LABELS.map((l) => l.replace(/[/]/g, '\\/')).join('|')})(?:\\s*:\\s*|\\s+|$)(.*)$`);

interface Description {
  /** Every visible line. */
  lines: string[];
  /** Label to its values (the rest of its line and the lines up to the next label); empty when the text is not such a block. */
  fields: Map<string, string[]>;
  /** What the picture shows, without the other lines of the block. */
  caption: string;
}

function readDescription(html: string | undefined): Description {
  const lines = htmlToLines(html);
  const fields = new Map<string, string[]>();
  const before: string[] = [];
  let current: string[] | undefined;
  for (const line of lines) {
    const m = LABELLED_LINE.exec(line);
    if (m) {
      current = fields.get(m[1]) ?? [];
      fields.set(m[1], current);
      if (m[2].trim() !== '') current.push(m[2].trim());
    } else if (current) {
      current.push(line);
    } else {
      before.push(line);
    }
  }
  // One line that happens to start with such a word ("Gebouw aan de Dam") is not a block.
  if (fields.size < 2) return { lines, fields: new Map(), caption: lines.join(' ') };
  const caption = (fields.get('Beschrijving') ?? before).join(' ');
  return { lines, fields, caption };
}

// ---------------------------------------------------------------------------------------------
// One file page to one record

const PICTURE_MIMES = new Set(['image/jpeg', 'image/png', 'image/tiff']);
const COLLECTION_NAME: Record<SourceId, string | undefined> = {
  'commons-saa': 'Stadsarchief Amsterdam',
  'commons-na': 'Nationaal Archief',
  'commons-rce': 'Rijksdienst voor het Cultureel Erfgoed',
  'commons-other': undefined,
  saa: undefined,
  'saa-monuments': undefined,
  'adamnet-am': undefined,
  'adamnet-nha': undefined,
  'adamnet-iisg': undefined,
  rijksmuseum: undefined,
};
const DESCRIPTION_MAX = 4000;

/**
 * Towns outside the city that the archive's category tree and its place lines name. A file in a
 * category about one of them is not a picture of Amsterdam, however familiar its street name.
 */
const OTHER_TOWNS = [
  'Aalsmeer', 'Abcoude', 'Amersfoort', 'Amstelveen', 'Diemen', 'Duivendrecht', 'Hilversum', 'IJmuiden', 'Ouderkerk aan de Amstel', 'Wijk aan Zee',
  'La Haye', 'Den Haag', 'The Hague', "'s-Gravenhage", 'Rotterdam', 'Haarlem', 'Utrecht', 'Zaandam', 'Weesp', 'Frankrijk', 'France',
];
const OTHER_TOWN = new RegExp(`(?<![\\p{L}-])(?:${OTHER_TOWNS.join('|')})(?![\\p{L}-])`, 'u');
/** Institutions with the city in their name say nothing about what a picture shows. */
const NAMED_AFTER_THE_CITY = /(?:Stadsarchief|Rijksmuseum|Universiteit van|University of) Amsterdam|Amsterdam Museum/g;
/** The city as a word of its own: not "Amsterdam-Rijnkanaal", which runs through another province. */
const AMSTERDAM_WORD = /(?<![\p{L}-])Amsterdam(?:s|se|sche)?(?![\p{L}])(?!-Rijn)/u;

/** The town part of a file name of the third set: " - Amsterdam - 20011913 - RCE", also " - Amsterdam-Noord - ". */
const TOWN_PART_IS_THE_CITY = / - Amsterdam(?![\p{L}])(?!-Rijn)/u;
/** A category that places its files in the city: "Rijksmonumenten in Amsterdam", "Oude Kerk (Amsterdam)". */
const CATEGORY_IN_THE_CITY = / (?:in|of) Amsterdam(?![\p{L}])(?!-Rijn)|\(Amsterdam\)/u;

function saysAmsterdam(text: string | undefined): boolean {
  return typeof text === 'string' && AMSTERDAM_WORD.test(text.replace(NAMED_AFTER_THE_CITY, ' '));
}

/**
 * May the words of this file be used to find a street? Only for a picture of Amsterdam:
 * - an archive file, unless its place line ends in another town in brackets or one of its
 *   categories is about another town (a street category of the city outweighs that);
 * - a Nationaal Archief photo when its place line names the city (the search also finds
 *   "Amsterdam-Rijnkanaal" and people "uit Amsterdam"), or without that line its caption;
 * - a file of another collection in the archive's tree when its name, caption or a category
 *   names the city;
 * - a file of the third set when the town in its file name ("<what> - <town> - <number> - RCE")
 *   is the city, or a category places it there: the search for the word in the file name also
 *   finds Fort Amsterdam on Curaçao, Nieuw-Amsterdam and the Amsterdam-Rijnkanaal.
 */
function isOfAmsterdam(source: SourceId, o: { title: string; caption: string; categories: string[]; fields: Map<string, string[]> }): boolean {
  if (source === 'commons-na') {
    const place = o.fields.get('Locatie')?.[0];
    return place !== undefined ? saysAmsterdam(place) : saysAmsterdam(o.title) || saysAmsterdam(o.caption);
  }
  const names = o.categories.map((c) => c.replace(/^Category:/, ''));
  const streetOfTheCity = names.some((c) => /, Amsterdam$/.test(c));
  if (source === 'commons-rce') return streetOfTheCity || TOWN_PART_IS_THE_CITY.test(o.title) || names.some((c) => CATEGORY_IN_THE_CITY.test(c));
  const otherTown = names.some((c) => OTHER_TOWN.test(c));
  if (source === 'commons-saa') {
    const town = /\(([^()]+)\)\s*$/.exec(o.fields.get('Geografische naam')?.[0] ?? '')?.[1];
    if (town !== undefined && town.trim().toLowerCase() !== 'amsterdam') return false;
    return streetOfTheCity || !otherTown;
  }
  if (streetOfTheCity) return true;
  if (otherTown) return false;
  return saysAmsterdam(o.title) || saysAmsterdam(o.caption) || names.some(saysAmsterdam);
}

function hasBothYears(years: YearRange): boolean {
  return typeof years.yearFrom === 'number' && typeof years.yearTo === 'number';
}

/** A clock time in a date field: "2016-06-09 16:16:26" is the moment a scanner or camera saved the file. */
const CLOCK_TIME = /\d{1,2}:\d{2}:\d{2}|\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/;

/**
 * "voor 1946" and "voor 1948" as the whole date field: the upload of the archive's files wrote
 * the year 70 years before the upload there, as the ground for the public-domain label. It says
 * nothing about the year of the picture (a building that burned down in 1929 got "voor 1948").
 */
const LICENCE_GROUND = /^\s*voor\s+194[68]\s*$/i;

function encodeFileName(name: string): string {
  return encodeURIComponent(name.replace(/ /g, '_')).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function wikitextOf(page: any): string | undefined {
  const revision = page?.revisions?.[0];
  const text = revision?.slots?.main?.content ?? revision?.content;
  return typeof text === 'string' ? text : undefined;
}

/**
 * One file page of the API (formatversion 2, with imageinfo and extmetadata) as a record.
 * `set` is the harvest the page came from. Null when the page is not a JPEG, PNG or TIFF file.
 */
export function recordFromPage(page: any, set: CommonsSet): ImageRecord | null {
  if (!page || typeof page.pageid !== 'number' || page.missing === true) return null;
  if (page.ns !== undefined && page.ns !== 6) return null;
  const info = Array.isArray(page.imageinfo) ? page.imageinfo[0] : undefined;
  if (!info || typeof page.title !== 'string') return null;
  const mime = typeof info.mime === 'string' ? info.mime.trim().toLowerCase() : '';
  if (!PICTURE_MIMES.has(mime)) return null;

  const em = (info.extmetadata ?? {}) as Record<string, { value: string }>;
  const fileName = page.title.replace(/^File:/i, '');
  const title = fileName.replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/\s+/g, ' ').trim();
  const creditHtml = metaValue(em, 'Credit');
  const descriptionHtml = metaValue(em, 'ImageDescription');
  const wikitext = wikitextOf(page);
  const text = readDescription(descriptionHtml);

  let source: SourceId;
  if (set === 'na') source = 'commons-na';
  else if (set === 'rce') source = 'commons-rce';
  else if (namesTheArchive({ creditHtml, descriptionHtml, wikitext })) source = 'commons-saa';
  else source = 'commons-other';

  const licence = licenceOf(em);
  const rightsRaw = htmlToText(metaValue(em, 'LicenseShortName')) || htmlToText(metaValue(em, 'License'));
  const { makers, deathYear: deathYearOfArtist } = makersFromArtist(metaValue(em, 'Artist'));
  // The maker line of the archive's description block gives life years where the field "Artist"
  // has the bare name: "Vervaardiger Misset, H.M.J. (Herman; 1875-1958)". Only that line is read:
  // the block also holds the life years of a person portrayed.
  const deathYears = (text.fields.get('Vervaardiger') ?? []).map(deathYearIn).filter((year): year is number => year !== undefined);
  if (deathYearOfArtist !== undefined && makers.length > 0) deathYears.push(deathYearOfArtist);
  const deathYear = deathYears.length > 0 ? Math.max(...deathYears) : undefined;

  const categories: string[] = (Array.isArray(page.categories) ? page.categories : [])
    .filter((c: any) => c && typeof c.title === 'string' && c.hidden !== true)
    .map((c: any) => c.title as string);
  const kind = kindFromCommons({ documentType: text.fields.get('Documenttype')?.[0], categories, mime });

  // The date line of the description block when it gives years, else the date field of the page.
  // The line is the archive's own and often wider ("1900 ca. t/m 1917 ca." where the field says
  // 1900); the wording that is kept is the one the years come from, so the two always agree.
  // The field gives no date when it is the moment of a scan (it carries a clock time) or the
  // ground for the licence (see `LICENCE_GROUND`).
  // "voor 1900" and "na 1906" are read by the shared rule: 25 years to the open side. The kind is
  // known here and not there, so the check on a year that is a typing error is made here: a photo
  // or postcard whose range reaches back before 1400 stays undated. Its wording is kept below.
  const dateField = htmlToText(metaValue(em, 'DateTimeOriginal'));
  const dateLine = (text.fields.get('Datering') ?? text.fields.get('Datum'))?.[0] ?? '';
  const fromLine = dateLine ? yearsFromFreeText(dateLine) : {};
  const fromField = dateField && !CLOCK_TIME.test(dateField) && !LICENCE_GROUND.test(dateField) ? yearsFromFreeText(dateField) : {};
  const lineDates = hasBothYears(fromLine);
  const years = yearsWithoutTypingError(kind, lineDates ? fromLine : fromField);
  const dateText = lineDates ? dateLine : hasBothYears(fromField) ? dateField : dateLine || dateField;

  const placeHints: PlaceHint[] = [];
  for (const c of Array.isArray(page.coordinates) ? page.coordinates : []) {
    if (!c || typeof c.lat !== 'number' || typeof c.lon !== 'number' || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
    if (c.globe !== undefined && c.globe !== 'earth') continue;
    placeHints.push({ type: 'coords', lon: c.lon, lat: c.lat, of: c.type === 'camera' ? 'camera' : c.type === 'landmark' ? 'object' : 'unknown' });
  }
  if (isOfAmsterdam(source, { title, caption: text.caption, categories, fields: text.fields })) {
    for (const category of categories) {
      const m = /^(?:Category:)?(.+), Amsterdam$/.exec(category);
      if (m) placeHints.push({ type: 'text', field: 'category', text: m[1].trim() });
    }
    // A place line can list several streets; the first is the one the picture is filed under.
    const placeLabel = text.fields.get('Geografische naam')?.[0]?.replace(/\s*\(Amsterdam\)$/i, '');
    if (placeLabel) placeHints.push({ type: 'text', field: 'place-label', text: placeLabel });
    placeHints.push({ type: 'text', field: 'title', text: title });
    if (text.caption !== '') placeHints.push({ type: 'text', field: 'description', text: text.caption.slice(0, DESCRIPTION_MAX) });
  }

  const description = text.lines.join('\n').slice(0, DESCRIPTION_MAX);
  const who = makers.length > 0 ? makers.join(', ') : COLLECTION_NAME[source];
  const url = typeof info.url === 'string' ? info.url.split('?')[0] : '';
  const pageUrl = typeof info.descriptionurl === 'string' && info.descriptionurl.startsWith('https://commons.wikimedia.org/') ? info.descriptionurl : `https://commons.wikimedia.org/wiki/File:${encodeFileName(fileName)}`;

  const record: ImageRecord = {
    id: `${source}:${page.pageid}`,
    source,
    sourceId: String(page.pageid),
    kind,
    title,
    makers,
    rightsRaw,
    rightsOpen: licence.open,
    credit: who ? `${who}, via Wikimedia Commons` : 'Wikimedia Commons',
    recordUrl: pageUrl,
    thumbUrl: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeFileName(fileName)}?width=500`,
    placeHints,
  };
  if (description !== '') record.description = description;
  if (deathYear !== undefined) record.makerDeathYear = deathYear;
  if (years.yearFrom !== undefined && years.yearTo !== undefined) {
    record.yearFrom = years.yearFrom;
    record.yearTo = years.yearTo;
  }
  if (dateText !== '') record.dateText = dateText;
  if (licence.short !== '') record.licenseShort = licence.short;
  if (/^https:\/\/upload\.wikimedia\.org\//.test(url)) record.printUrl = url;
  if (Number.isInteger(info.width) && Number.isInteger(info.height) && info.width > 0 && info.height > 0) {
    record.width = info.width;
    record.height = info.height;
  }
  // The join with an archive record is for files that name the archive as their source.
  if (source === 'commons-saa') {
    const number = extractImageNumber({ title: page.title, credit: creditHtml, description: descriptionHtml, wikitext });
    if (number !== undefined) record.archiveImageNumber = number;
    const uuid = extractArchiveUuid({ credit: creditHtml, description: descriptionHtml }) ?? extractArchiveUuid({ description: wikitext });
    if (uuid !== undefined) record.archiveUuid = uuid;
  }
  return record;
}

/**
 * The file pages of several answers of one listing, by page id. The parts of one page that
 * arrive in later answers (more categories after a `clcontinue`) are joined to the first.
 */
export function mergePages(responses: any[], into: Map<number, any> = new Map()): Map<number, any> {
  for (const response of responses) {
    const pages = response?.query?.pages;
    if (!Array.isArray(pages)) continue;
    for (const page of pages) {
      if (!page || typeof page.pageid !== 'number') continue;
      const known = into.get(page.pageid);
      if (!known) {
        into.set(page.pageid, { ...page });
        continue;
      }
      for (const [key, value] of Object.entries(page)) {
        if (key === 'categories' && Array.isArray(value) && Array.isArray(known.categories)) {
          const have = new Set(known.categories.map((c: any) => c?.title));
          known.categories = [...known.categories, ...value.filter((c: any) => !have.has(c?.title))];
        } else if (known[key] === undefined) {
          known[key] = value;
        }
      }
    }
  }
  return into;
}

// ---------------------------------------------------------------------------------------------
// Requests

const API = 'https://commons.wikimedia.org/w/api.php';
const FIXED_PARAMS: Record<string, string> = { format: 'json', formatversion: '2', maxlag: '5' };

/** The address of one API request. format, formatversion and maxlag are always sent. */
export function apiUrl(params: Record<string, string>): string {
  const query = new URLSearchParams({ ...FIXED_PARAMS, ...params });
  return `${API}?${query.toString()}`;
}

/** What is asked per file (contract 1.1 (b)): no thumbnail, so one answer can hold the whole batch. */
const FILE_PROPS: Record<string, string> = {
  prop: 'imageinfo|coordinates|categories',
  iiprop: 'url|size|mime|sha1|extmetadata',
  iiextmetadatalanguage: 'nl',
  coprop: 'type|name|dim|globe',
  coprimary: 'all',
  colimit: '500',
  cllimit: '500',
  clshow: '!hidden',
};

const ROOT_CATEGORY = 'Category:Stadsarchief Amsterdam';
const OUTSIDE_TREE_SEARCH = 'insource:"archief.amsterdam" -deepcat:"Stadsarchief Amsterdam"';
const SCOUT_TREE = join(RAW, 'scout', 'commons', 'data', 'tree_final.json');

/** The sets that are no category: what to search for. A file name prefix is added per listing. */
const SEARCH_SETS: Record<'na' | 'rce', { key: string; search: string }[]> = {
  na: [
    { key: 'locatie', search: 'incategory:"Images from Nationaal Archief" insource:"Locatie : Amsterdam"' },
    { key: 'titel', search: 'incategory:"Images from Nationaal Archief" intitle:Amsterdam -insource:"Locatie : Amsterdam"' },
  ],
  rce: [{ key: 'titel', search: 'incategory:"Images from the Rijksdienst voor het Cultureel Erfgoed" intitle:Amsterdam' }],
};
/** A search pages through this many results and no further. */
const SEARCH_WINDOW = 10_000;
/**
 * The order a search listing is asked in: oldest file first. The search's own order (best match
 * first) can shift between two pages of a listing that takes hours, and files are then skipped
 * or repeated without any error. The moment a file page was made does not change.
 */
const SEARCH_ORDER = 'create_timestamp_asc';

/**
 * The request of one search listing: contract 1.1 (e) as a generator, with the file props of (b).
 * Without `ordered` it is, key for key, the request this code made before it asked for an order;
 * the state.json of a listing started then holds exactly that text.
 */
function searchListingParams(search: string, ordered: boolean): Record<string, string> {
  return { action: 'query', generator: 'search', gsrsearch: search, gsrnamespace: '6', ...(ordered ? { gsrsort: SEARCH_ORDER } : {}), ...FILE_PROPS };
}
/** First characters of a file name, the likely ones first: counting stops when every hit is accounted for. */
const FIRST_CHARS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', "'", '"', '(', '[', 'É', 'Ö', 'Ü', 'Å'];
const SECOND_CHARS = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', '.', ',', '-', "'", '(', 'é', 'ë', 'ö', 'ü'];
const MAX_TREE_DEPTH = 8;
const WIKITEXT_BATCH = 50;

/** The wait this module adds itself when the host refuses several times in a row (the http layer starts each call at 2 s). */
const REFUSAL_FIRST_MS = 2_000;
const REFUSAL_MAX_MS = 60_000;
const BUSY_WAIT_MS = 20_000;
const BUSY_WAIT_MAX_MS = 60_000;
const MAX_BUSY = 10;
const LAG_WAIT_MS = 5_000;
const MAX_LAGGED = 120;
const TRIES_PER_LIMIT = 2;
const TRIES_WITHOUT_LIMIT = 4;

export interface HarvestOptions {
  /** Folder of the downloads, default data/raw/commons. */
  rawDir?: string;
  /** For tests: stands in for the network. */
  fetchImpl?: typeof fetch;
  /** For tests: stands in for waiting. */
  sleepImpl?: (ms: number) => Promise<void>;
  /** Answers (HTTP 200) to take in this run; the run stops cleanly after that. */
  maxRequests?: number;
  /** Answers per category or per letter in this run, to spread a small run. */
  perListing?: number;
  /** Files per request, default 100. */
  limit?: number;
  /** How often in a row one request may be refused (HTTP 429) before the run stops. Default 40. */
  maxRateLimited?: number;
  /** A category list written by an earlier walk (name to depth, files, subcats, parents); null to walk. */
  scoutTree?: string | null;
  rootCategory?: string;
  log?: (line: string) => void;
}

export interface TreeCategory {
  title: string;
  files: number;
  subcats: number;
  depth: number;
  parents: string[];
}

interface ListingState {
  label: string;
  /** The request without its limit and continue token: a folder holds the pages of one request only. */
  query: string;
  done: boolean;
  pages: number;
  items: number;
  continue: Record<string, string> | null;
  updatedAt: string;
}

interface CountFile {
  search: string;
  total?: number;
  /** Hits per file name prefix. */
  prefixes: Record<string, number>;
  /** Hits that no listed prefix holds, per split prefix ('' for the whole set). */
  uncovered: Record<string, number>;
}

/** The request budget of this run is used up. */
class Stopped extends Error {}

/** `e` is an error of this class, also when the module that defines the class was loaded twice. */
function isNamed<T extends Error>(e: unknown, type: abstract new (...args: any[]) => T): e is T {
  return e instanceof type || (e instanceof Error && e.name === type.name);
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const pad5 = (n: number): string => String(n).padStart(5, '0');

/** A folder name for a category or prefix: readable, and unique through a short hash of the full name. */
export function slug(name: string): string {
  const readable = name
    .replace(/^Category:/, '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9.-]+/g, '_')
    .replace(/^[_.]+|_+$/g, '')
    .slice(0, 60);
  return `${readable || 'x'}-${createHash('sha1').update(name).digest('hex').slice(0, 8)}`;
}

function readJsonFile<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** The saved answers of one listing folder, in order, as far as its state says they are complete. */
function* savedAnswers(dir: string): Generator<any> {
  const state = readJsonFile<ListingState>(join(dir, 'state.json'));
  if (!state) return;
  for (let n = 1; n <= state.pages; n++) {
    yield JSON.parse(gunzipSync(readFileSync(join(dir, `p${pad5(n)}.json.gz`))).toString('utf8'));
  }
}

function listingDirs(base: string): string[] {
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(base, entry.name, 'state.json')))
    .map((entry) => join(base, entry.name))
    .sort();
}

export class CommonsHarvester {
  readonly rawDir: string;
  /** What this run did: answers taken, refusals (429), slow or failed requests, errors inside an answer. */
  readonly counts = { answered: 0, refused: 0, slow: 0, apiErrors: 0, pagesSaved: 0 };
  private readonly opts: HarvestOptions;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly limit: number;

  constructor(opts: HarvestOptions = {}) {
    this.opts = opts;
    this.rawDir = opts.rawDir ?? join(RAW, 'commons');
    this.sleep = opts.sleepImpl ?? realSleep;
    this.limit = Math.max(1, Math.floor(opts.limit ?? 100));
  }

  private log(line: string): void {
    (this.opts.log ?? (() => {}))(line);
  }

  // -------------------------------------------------------------------------------------------
  // One request

  /**
   * Sends one request and returns the parsed answer. Waiting between requests is done by
   * politeFetch (pause per host, Retry-After); this loop decides what to repeat:
   * - HTTP 429: the same request again, as often as `maxRateLimited`, with a wait that grows
   *   when the host asks for short waits only;
   * - HTTP 5xx, a timeout, a cut-off answer: once more, then with half the limit, down to 1;
   * - an error inside an HTTP 200 answer: again after a wait for a lagging or busy wiki,
   *   stop for anything else.
   */
  private async request(params: Record<string, string>, limitParam?: string, check?: (json: any) => string | undefined): Promise<{ json: any; body: Buffer }> {
    const maxRateLimited = Math.max(1, this.opts.maxRateLimited ?? 40);
    let limit = this.limit;
    let failuresAtLimit = 0;
    let refusedInARow = 0;
    let busy = 0;
    let lagged = 0;

    const failed = (error: Error): void => {
      this.counts.slow++;
      failuresAtLimit++;
      if (limitParam === undefined) {
        if (failuresAtLimit >= TRIES_WITHOUT_LIMIT) throw error;
        return;
      }
      if (failuresAtLimit < TRIES_PER_LIMIT) return;
      if (limit <= 1) throw error;
      limit = Math.max(1, Math.floor(limit / 2));
      failuresAtLimit = 0;
      this.log(`  slow or failing: asking for ${limit} per request now (${error.message.slice(0, 120)})`);
    };

    for (;;) {
      if (this.opts.maxRequests !== undefined && this.counts.answered >= this.opts.maxRequests) throw new Stopped();
      const url = apiUrl(limitParam === undefined ? params : { ...params, [limitParam]: String(limit) });

      let body: Buffer;
      let headers: Record<string, string>;
      try {
        ({ body, headers } = await politeFetch(url, { maxTries: 1, fetchImpl: this.opts.fetchImpl, sleepImpl: this.opts.sleepImpl }));
      } catch (e) {
        if (isNamed(e, RefusedHostError) || isNamed(e, HostOnHoldError)) throw e;
        if (isNamed(e, HttpError)) {
          if (e.status === 429) {
            this.counts.refused++;
            refusedInARow++;
            if (refusedInARow >= maxRateLimited) {
              throw new Error(`the host refused the same request ${refusedInARow} times in a row (HTTP 429, too many requests); stopped, run the stage again later`, { cause: e });
            }
            // politeFetch waits max(2 s, Retry-After) before the next request; add what is missing to a growing wait.
            const asked = Number(e.headers['retry-after']);
            const told = Math.max(REFUSAL_FIRST_MS, Number.isFinite(asked) ? asked * 1000 : 0);
            const wanted = Math.min(REFUSAL_MAX_MS, REFUSAL_FIRST_MS * 2 ** (refusedInARow - 1));
            if (wanted > told) await this.sleep(wanted - told);
            continue;
          }
          if (e.status >= 500 || e.status === 408) {
            failed(e);
            continue;
          }
          throw e;
        }
        const error = e instanceof Error ? e : new Error(String(e));
        if (/proxy refused|asked for a long wait|not an address|only http/i.test(error.message)) throw error;
        failed(error); // timeout or a broken connection
        continue;
      }
      this.counts.answered++;
      refusedInARow = 0;

      let json: any;
      try {
        json = JSON.parse(body.toString('utf8'));
      } catch {
        failed(new Error(`answer is not JSON (${body.length} bytes): ${url}`));
        continue;
      }
      const problem: string | undefined = json?.error ? String(json.error.code ?? 'error') : check?.(json);
      if (problem === undefined) return { json, body };

      this.counts.apiErrors++;
      const info = String(json?.error?.info ?? '').slice(0, 200);
      if (problem === 'maxlag') {
        lagged++;
        if (lagged >= MAX_LAGGED) throw new Error(`the wiki's databases lagged ${lagged} times in a row; stopped, run the stage again later (${url})`);
        // The answer says how long to wait; politeFetch keeps to that. Without it: five seconds.
        if (headers['retry-after'] === undefined) await this.sleep(LAG_WAIT_MS);
        continue;
      }
      if (problem === 'cirrussearch-too-busy-error' || problem === 'ratelimited' || problem === 'no-count') {
        busy++;
        if (busy >= MAX_BUSY) throw new Error(`the wiki answered "${problem}" ${busy} times in a row; stopped (${url})`);
        await this.sleep(Math.min(BUSY_WAIT_MAX_MS, BUSY_WAIT_MS * busy));
        continue;
      }
      if (/^internal_api_error|^readonly$|timeout/i.test(problem)) {
        failed(new Error(`API error ${problem}: ${info}`));
        continue;
      }
      throw new Error(`API error ${problem}: ${info} (${url})`);
    }
  }

  // -------------------------------------------------------------------------------------------
  // One listing: a request followed through all its continue tokens

  /**
   * Asks `params` page after page and saves each answer in `dir`. The state file is written
   * after the page it describes, so a run that stops in between asks that page once more and
   * writes it under the same name: no gap and no page twice.
   */
  async listing(dir: string, label: string, params: Record<string, string>, limitParam?: string): Promise<'done' | 'stopped'> {
    const query = JSON.stringify(params);
    const statePath = join(dir, 'state.json');
    const state: ListingState = readJsonFile<ListingState>(statePath) ?? { label, query, done: false, pages: 0, items: 0, continue: null, updatedAt: '' };
    if (state.query !== query) {
      throw new Error(`${dir}: the saved pages belong to another request than the one asked now; move the folder away to start it again`);
    }
    let taken = 0;
    while (!state.done) {
      if (this.opts.perListing !== undefined && taken >= this.opts.perListing) return 'stopped';
      let answer: { json: any; body: Buffer };
      try {
        // Only the newest continue token goes along: keys of an earlier answer would skip files.
        answer = await this.request({ ...params, ...(state.continue ?? {}) }, limitParam);
      } catch (e) {
        if (e instanceof Stopped) return 'stopped';
        throw e;
      }
      taken++;
      const page = state.pages + 1;
      await writeFileAtomic(join(dir, `p${pad5(page)}.json.gz`), gzipSync(answer.body));
      const next = answer.json.continue;
      state.pages = page;
      state.items += Array.isArray(answer.json.query?.pages) ? answer.json.query.pages.length : 0;
      state.continue = next && typeof next === 'object' ? Object.fromEntries(Object.entries(next).map(([k, v]) => [k, String(v)])) : null;
      state.done = state.continue === null;
      state.updatedAt = new Date().toISOString();
      await writeFileAtomic(statePath, JSON.stringify(state, null, 1));
      this.counts.pagesSaved++;
      this.log(`  ${label}: page ${page}, ${state.items} rows${state.done ? ', complete' : ''}`);
    }
    return 'done';
  }

  /** The files of one category (contract 1.1 (b)). */
  category(title: string): Promise<'done' | 'stopped'> {
    return this.listing(
      join(this.rawDir, 'saa', 'files', slug(title)),
      title,
      { action: 'query', generator: 'categorymembers', gcmtitle: title, gcmtype: 'file', ...FILE_PROPS },
      'gcmlimit',
    );
  }

  /**
   * The files a search finds, in the stable order. A listing that has saved pages from before the
   * order was asked for goes on as it was started, up to its last page: its continue token is a
   * place in the old order, and another order from there on would skip some files and repeat
   * others. A complete listing is never asked again, so it keeps the pages it has.
   */
  private searchListing(dir: string, label: string, search: string): Promise<'done' | 'stopped'> {
    const unordered = searchListingParams(search, false);
    const saved = readJsonFile<ListingState>(join(dir, 'state.json'));
    const startedUnordered = saved !== undefined && saved.query === JSON.stringify(unordered);
    if (startedUnordered && !saved.done) this.log(`  ${label}: started before a stable order was asked for, goes on in the order it was started in`);
    return this.listing(dir, label, startedUnordered ? unordered : searchListingParams(search, true), 'gsrlimit');
  }

  // -------------------------------------------------------------------------------------------
  // Set 1: the category tree of the archive

  /** The categories of the tree, top first. From tree.json, else from an earlier walk on disk, else by walking. */
  async tree(): Promise<{ complete: boolean; categories: TreeCategory[] }> {
    const treePath = join(this.rawDir, 'saa', 'tree.json');
    const saved = readJsonFile<{ complete: boolean; categories: TreeCategory[] }>(treePath);
    if (saved?.complete) return saved;

    const scoutPath = this.opts.scoutTree === undefined ? SCOUT_TREE : this.opts.scoutTree;
    if (scoutPath !== null && existsSync(scoutPath)) {
      const scout = JSON.parse(readFileSync(scoutPath, 'utf8')) as Record<string, Partial<TreeCategory>>;
      const categories = Object.entries(scout)
        .map(([title, c]) => ({ title, files: Number(c.files ?? 0), subcats: Number(c.subcats ?? 0), depth: Number(c.depth ?? 0), parents: (c.parents ?? []).map(String) }))
        .sort((a, b) => a.depth - b.depth);
      const result = { complete: true, from: scoutPath, categories };
      await writeFileAtomic(treePath, JSON.stringify(result, null, 1));
      this.log(`category list: ${categories.length} categories taken from ${scoutPath}`);
      return result;
    }

    // Walk, breadth first: one listing of subcategories per category that has some (contract 1.1 (a)).
    const root = this.opts.rootCategory ?? ROOT_CATEGORY;
    const rootDir = join(this.rawDir, 'saa', 'tree', `root-${slug(root)}`);
    if ((await this.listing(rootDir, `${root} (itself)`, { action: 'query', prop: 'categoryinfo', titles: root })) === 'stopped') return { complete: false, categories: [] };
    const rootPage = [...savedAnswers(rootDir)].flatMap((a) => a?.query?.pages ?? []).find((p: any) => p?.title === root);
    const byTitle = new Map<string, TreeCategory>();
    byTitle.set(root, { title: root, files: Number(rootPage?.categoryinfo?.files ?? 0), subcats: Number(rootPage?.categoryinfo?.subcats ?? 1), depth: 0, parents: [] });
    const queue = [root];
    for (let i = 0; i < queue.length; i++) {
      const parent = byTitle.get(queue[i]) as TreeCategory;
      if (parent.subcats <= 0 || parent.depth >= MAX_TREE_DEPTH) continue;
      const dir = join(this.rawDir, 'saa', 'tree', slug(parent.title));
      const params = { action: 'query', generator: 'categorymembers', gcmtitle: parent.title, gcmtype: 'subcat', prop: 'categoryinfo' };
      if ((await this.listing(dir, `${parent.title} (subcategories)`, params, 'gcmlimit')) === 'stopped') return { complete: false, categories: [...byTitle.values()] };
      for (const child of mergePages([...savedAnswers(dir)]).values()) {
        if (child.ns !== 14 || typeof child.title !== 'string') continue;
        const known = byTitle.get(child.title);
        if (known) {
          if (!known.parents.includes(parent.title)) known.parents.push(parent.title);
          continue;
        }
        byTitle.set(child.title, { title: child.title, files: Number(child.categoryinfo?.files ?? 0), subcats: Number(child.categoryinfo?.subcats ?? 0), depth: parent.depth + 1, parents: [parent.title] });
        queue.push(child.title);
      }
    }
    const result = { complete: true, from: 'walk', categories: queue.map((title) => byTitle.get(title) as TreeCategory) };
    await writeFileAtomic(treePath, JSON.stringify(result, null, 1));
    this.log(`category list: ${result.categories.length} categories walked`);
    return result;
  }

  /** Every saved file page of the tree set, joined per listing. */
  private *saaPages(): Generator<any> {
    for (const base of ['files', 'search']) {
      for (const dir of listingDirs(join(this.rawDir, 'saa', base))) yield* mergePages([...savedAnswers(dir)]).values();
    }
  }

  /**
   * Contract 5.1: the tree, the files of each category, the files outside the tree that link
   * to the archive, and the page text of archive files without an image number.
   */
  async saa(parts: { outsideTree?: boolean; wikitext?: boolean } = {}): Promise<{ complete: boolean; categories: number; categoriesDone: number }> {
    const tree = await this.tree();
    const withFiles = tree.categories.filter((c) => c.files > 0);
    if (!tree.complete) return { complete: false, categories: withFiles.length, categoriesDone: 0 };

    let categoriesDone = 0;
    for (const category of withFiles) {
      if ((await this.category(category.title)) === 'done') categoriesDone++;
    }
    let complete = categoriesDone === withFiles.length;

    if (parts.outsideTree !== false && complete) {
      const dir = join(this.rawDir, 'saa', 'search', 'outside-tree');
      if ((await this.searchListing(dir, 'files outside the tree that link to the archive', OUTSIDE_TREE_SEARCH)) === 'stopped') complete = false;
    }

    if (parts.wikitext !== false && complete) {
      // The batches are fixed once, when every listing is complete, so a later run asks the same ones.
      const planPath = join(this.rawDir, 'saa', 'wikitext', 'plan.json');
      let plan = readJsonFile<{ batches: number[][] }>(planPath);
      if (!plan) {
        const ids = new Set<number>();
        for (const page of this.saaPages()) {
          const record = recordFromPage(page, 'saa');
          if (record?.source === 'commons-saa' && record.archiveImageNumber === undefined) ids.add(page.pageid);
        }
        const sorted = [...ids].sort((a, b) => a - b);
        plan = { batches: [] };
        for (let i = 0; i < sorted.length; i += WIKITEXT_BATCH) plan.batches.push(sorted.slice(i, i + WIKITEXT_BATCH));
        await writeFileAtomic(planPath, JSON.stringify(plan));
        this.log(`page text: ${sorted.length} archive files without an image number, ${plan.batches.length} requests`);
      }
      for (const [i, ids] of plan.batches.entries()) {
        const dir = join(this.rawDir, 'saa', 'wikitext', `b${pad5(i + 1)}`);
        const params = { action: 'query', pageids: ids.join('|'), prop: 'revisions', rvprop: 'content', rvslots: 'main' };
        if ((await this.listing(dir, `page text, batch ${i + 1} of ${plan.batches.length}`, params)) === 'stopped') complete = false;
      }
    }
    return { complete, categories: withFiles.length, categoriesDone };
  }

  // -------------------------------------------------------------------------------------------
  // Sets 2 and 3: found by searching, one listing per first letter of the file name

  private async count(set: 'na' | 'rce', key: string, search: string, prefix: string): Promise<number> {
    const srsearch = prefix === '' ? search : `${search} prefix:File:${prefix}`;
    const { json, body } = await this.request(
      { action: 'query', list: 'search', srsearch, srnamespace: '6', srlimit: '1', srinfo: 'totalhits', srprop: '' },
      undefined,
      // An answer without a count is an error, not zero.
      (j) => (typeof j?.query?.searchinfo?.totalhits === 'number' ? undefined : 'no-count'),
    );
    await writeFileAtomic(join(this.rawDir, set, 'counts', key, `${slug(prefix === '' ? 'all' : `prefix ${prefix}`)}.json.gz`), gzipSync(body));
    return json.query.searchinfo.totalhits as number;
  }

  /** Counts hits per prefix until every hit of `parent` is accounted for; splits a prefix the search cannot page through. */
  private async countPrefixes(set: 'na' | 'rce', key: string, counts: CountFile, countsPath: string, parent: string, parentHits: number): Promise<void> {
    const candidates = parent === '' ? FIRST_CHARS : SECOND_CHARS.map((c) => parent + c);
    const save = (): Promise<void> => writeFileAtomic(countsPath, JSON.stringify(counts, null, 1));
    let sum = 0;
    for (const prefix of candidates) {
      if (sum >= parentHits) break;
      if (counts.prefixes[prefix] === undefined) {
        counts.prefixes[prefix] = await this.count(set, key, counts.search, prefix);
        await save();
      }
      sum += counts.prefixes[prefix];
    }
    counts.uncovered[parent] = Math.max(0, parentHits - sum);
    await save();
    if (counts.uncovered[parent] > 0) this.log(`  ${key}: ${counts.uncovered[parent]} hits under "${parent}" start with a character that is not on the list`);
    for (const prefix of candidates) {
      const hits = counts.prefixes[prefix];
      if (hits !== undefined && hits > SEARCH_WINDOW && [...prefix].length < 3) await this.countPrefixes(set, key, counts, countsPath, prefix, hits);
    }
  }

  /** Contract 5.2 and 5.3. */
  async searchSet(set: 'na' | 'rce'): Promise<{ complete: boolean; listings: number; listingsDone: number }> {
    let listings = 0;
    let listingsDone = 0;
    let complete = true;
    for (const { key, search } of SEARCH_SETS[set]) {
      const countsPath = join(this.rawDir, set, `counts-${key}.json`);
      const counts = readJsonFile<CountFile>(countsPath) ?? { search, prefixes: {}, uncovered: {} };
      if (counts.search !== search) throw new Error(`${countsPath}: the saved counts belong to another search; move the file away to start again`);
      try {
        if (counts.total === undefined) {
          counts.total = await this.count(set, key, search, '');
          await writeFileAtomic(countsPath, JSON.stringify(counts, null, 1));
        }
        await this.countPrefixes(set, key, counts, countsPath, '', counts.total);
      } catch (e) {
        if (e instanceof Stopped) return { complete: false, listings, listingsDone };
        throw e;
      }
      this.log(`${set} ${key}: ${counts.total} files to list`);
      // Leaves only: a prefix that was split is listed through its longer prefixes.
      const split = new Set(Object.keys(counts.uncovered));
      for (const [prefix, hits] of Object.entries(counts.prefixes)) {
        if (hits <= 0 || split.has(prefix)) continue;
        listings++;
        const dir = join(this.rawDir, set, 'files', `${key}-${slug(`prefix ${prefix}`)}`);
        if ((await this.searchListing(dir, `${set} ${key} "${prefix}" (${hits})`, `${search} prefix:File:${prefix}`)) === 'done') listingsDone++;
        else complete = false;
      }
    }
    return { complete, listings, listingsDone };
  }
}

// ---------------------------------------------------------------------------------------------
// Everything on disk to records

const COMMONS_SOURCES = ['commons-saa', 'commons-na', 'commons-rce', 'commons-other'] as const;
type CommonsSource = (typeof COMMONS_SOURCES)[number];

export interface SourceStats {
  records: number;
  /** The page states a licence at all. */
  withLicence: number;
  /** ... and it is public domain or CC0. */
  open: number;
  withPixelSize: number;
  /** At least 1181 x 1772 pixels in either direction: the smallest print at 150 pixels per inch. */
  printable: number;
  withImageNumber: number;
  withArchiveUuid: number;
  withYear: number;
  withCoordinates: number;
  withStreetCategory: number;
  withPlaceLabel: number;
  withMaker: number;
  kinds: Record<string, number>;
  licences: Record<string, number>;
}

export interface NormalizeStats {
  /** File rows read from the saved answers, a file once per category or listing it is in. */
  rows: number;
  /** Distinct files. */
  files: number;
  /** Files that are not a JPEG, PNG or TIFF picture, or have no file information. */
  notPictures: number;
  /** Folders read, and how many of them are complete. */
  listings: number;
  listingsComplete: number;
  pagesWithText: number;
  sources: Record<CommonsSource, SourceStats>;
}

const emptySourceStats = (): SourceStats => ({
  records: 0,
  withLicence: 0,
  open: 0,
  withPixelSize: 0,
  printable: 0,
  withImageNumber: 0,
  withArchiveUuid: 0,
  withYear: 0,
  withCoordinates: 0,
  withStreetCategory: 0,
  withPlaceLabel: 0,
  withMaker: 0,
  kinds: {},
  licences: {},
});

function countRecord(s: SourceStats, r: ImageRecord): void {
  s.records++;
  if (r.rightsRaw !== '') s.withLicence++;
  if (r.rightsOpen) s.open++;
  if (r.width !== undefined && r.height !== undefined) {
    s.withPixelSize++;
    if (Math.min(r.width, r.height) >= 1181 && Math.max(r.width, r.height) >= 1772) s.printable++;
  }
  if (r.archiveImageNumber !== undefined) s.withImageNumber++;
  if (r.archiveUuid !== undefined) s.withArchiveUuid++;
  if (r.yearFrom !== undefined) s.withYear++;
  if (r.placeHints.some((h) => h.type === 'coords')) s.withCoordinates++;
  if (r.placeHints.some((h) => h.type === 'text' && h.field === 'category')) s.withStreetCategory++;
  if (r.placeHints.some((h) => h.type === 'text' && h.field === 'place-label')) s.withPlaceLabel++;
  if (r.makers.length > 0) s.withMaker++;
  s.kinds[r.kind] = (s.kinds[r.kind] ?? 0) + 1;
  const licence = r.licenseShort ?? '(none)';
  s.licences[licence] = (s.licences[licence] ?? 0) + 1;
}

/**
 * Reads every saved answer and writes one record per file to
 * `<outDir>/commons-{saa,na,rce,other}.jsonl.gz`. A file that several listings hold is written
 * once: as an archive file when it names the archive, else under the set that found it, and
 * only then as "other".
 */
export async function normalizeCommons(o: { rawDir?: string; outDir?: string; statsPath?: string; log?: (line: string) => void } = {}): Promise<NormalizeStats> {
  const rawDir = o.rawDir ?? join(RAW, 'commons');
  const outDir = o.outDir ?? join(WORK, 'records');
  const statsPath = o.statsPath ?? join(WORK, 'commons', 'normalize-stats.json');
  const stats: NormalizeStats = {
    rows: 0,
    files: 0,
    notPictures: 0,
    listings: 0,
    listingsComplete: 0,
    pagesWithText: 0,
    sources: { 'commons-saa': emptySourceStats(), 'commons-na': emptySourceStats(), 'commons-rce': emptySourceStats(), 'commons-other': emptySourceStats() },
  };

  // Page text of the archive files that were asked for it.
  const pageText = new Map<number, any[]>();
  for (const dir of listingDirs(join(rawDir, 'saa', 'wikitext'))) {
    for (const page of mergePages([...savedAnswers(dir)]).values()) {
      if (Array.isArray(page.revisions) && page.revisions.length > 0) pageText.set(page.pageid, page.revisions);
    }
  }
  stats.pagesWithText = pageText.size;

  const writers = Object.fromEntries(COMMONS_SOURCES.map((s) => [s, openJsonlWriter(join(outDir, `${s}.jsonl.gz`))])) as Record<CommonsSource, ReturnType<typeof openJsonlWriter>>;
  const seen = new Set<number>(); // every file met
  const written = new Set<number>();
  const heldOther = new Map<number, ImageRecord>(); // tree members that do not name the archive: another set may know them better
  const notPictures = new Set<number>();

  const sets: [CommonsSet, string[]][] = [
    ['saa', ['files', 'search']],
    ['na', ['files']],
    ['rce', ['files']],
  ];
  for (const [set, bases] of sets) {
    for (const base of bases) {
      for (const dir of listingDirs(join(rawDir, set, base))) {
        stats.listings++;
        if (readJsonFile<ListingState>(join(dir, 'state.json'))?.done) stats.listingsComplete++;
        const answers = [...savedAnswers(dir)];
        for (const a of answers) stats.rows += Array.isArray(a?.query?.pages) ? a.query.pages.length : 0;
        for (const page of mergePages(answers).values()) {
          seen.add(page.pageid);
          if (written.has(page.pageid)) continue;
          if (set === 'saa' && page.revisions === undefined && pageText.has(page.pageid)) page.revisions = pageText.get(page.pageid);
          const record = recordFromPage(page, set);
          if (!record) {
            notPictures.add(page.pageid);
            continue;
          }
          if (record.source === 'commons-other') {
            if (!heldOther.has(page.pageid)) heldOther.set(page.pageid, record);
            continue;
          }
          heldOther.delete(page.pageid);
          written.add(page.pageid);
          countRecord(stats.sources[record.source as CommonsSource], record);
          await writers[record.source as CommonsSource].write(record);
        }
      }
    }
  }
  for (const record of heldOther.values()) {
    countRecord(stats.sources['commons-other'], record);
    await writers['commons-other'].write(record);
  }
  for (const writer of Object.values(writers)) await writer.close();

  stats.files = seen.size;
  stats.notPictures = [...notPictures].filter((id) => !written.has(id) && !heldOther.has(id)).length;
  await writeFileAtomic(statsPath, JSON.stringify(stats, null, 1));
  (o.log ?? (() => {}))(`commons: ${stats.rows} rows, ${stats.files} files, records ${COMMONS_SOURCES.map((s) => `${s} ${stats.sources[s].records}`).join(', ')}`);
  return stats;
}

// ---------------------------------------------------------------------------------------------
// Stages

function numberArg(args: string[], name: string): number | undefined {
  const found = args.find((a) => a.startsWith(`--${name}=`));
  if (found === undefined) return undefined;
  const n = Number(found.slice(name.length + 3));
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} needs a whole number`);
  return n;
}

function harvesterFor(args: string[]): CommonsHarvester {
  const known = /^--(?:max-requests|per-listing|limit)=|^--no-(?:outside|wikitext)$/;
  const unknown = args.filter((a) => !known.test(a));
  if (unknown.length > 0) throw new Error(`unknown argument ${unknown.join(' ')}; known: --max-requests=N --per-listing=N --limit=N --no-outside --no-wikitext`);
  return new CommonsHarvester({
    maxRequests: numberArg(args, 'max-requests'),
    perListing: numberArg(args, 'per-listing'),
    limit: numberArg(args, 'limit'),
    log: (line) => console.error(`[commons] ${line}`),
  });
}

function report(h: CommonsHarvester, result: object): void {
  console.log(JSON.stringify({ ...result, ...h.counts }));
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  'fetch:commons-saa': async (args) => {
    const h = harvesterFor(args);
    report(h, await h.saa({ outsideTree: !args.includes('--no-outside'), wikitext: !args.includes('--no-wikitext') }));
  },
  'fetch:commons-na': async (args) => {
    const h = harvesterFor(args);
    report(h, await h.searchSet('na'));
  },
  'fetch:commons-rce': async (args) => {
    const h = harvesterFor(args);
    report(h, await h.searchSet('rce'));
  },
  'normalize:commons': async () => {
    const stats = await normalizeCommons({ log: (line) => console.error(`[commons] ${line}`) });
    console.log(JSON.stringify(stats, null, 1));
  },
};
