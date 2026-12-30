/**
 * Finds the streets and buildings that a caption names (design rules 2 and 4).
 *
 * Names come from the street list (current, other and former names) and from the building list.
 * They are compared on `normaliseName`, as whole words, the longest name first, and a span of
 * text is used once: "Nieuwe Herengracht" is that canal, never also "Herengracht".
 *
 * A name that is in the street list is the street, also when a building carries it: a metro
 * station called after its street must not turn every mention of the street into an address.
 *
 * Five things keep a caption about something else off the map:
 *  - a name carried by several streets counts only when exactly one of them existed in the year
 *    of the image; otherwise it is no match. One exception: a street in Weesp gives way to the
 *    one street of Amsterdam with that name (Herengracht, Singel);
 *  - a building name of one word counts only when the word says what it is ("Burgerweeshuis",
 *    "Haarlemmerpoort"): the building list has warehouses, mills and cinemas called Holland,
 *    October, Apollo and De Ruyter, and captions use those words for something else;
 *  - a name with another town near it is no match: "Kerkstraat te Haarlem", "Kerkstraat (Haarlem)",
 *    "Haarlem, Kerkstraat", "Gezicht op Ouderkerk aan de Amstel";
 *  - a name shorter than four letters ("Dam", "Nes", "IJ") matches only at the start of the text;
 *  - a name written without a capital in a text that does use capitals is a common word: the
 *    street list has a Galerij, a Bolwerk and an Overslag, and captions are full of those words.
 */
import type { BuildingIndex } from '../geo/buildings.ts';
import { normaliseName, type Street, type StreetIndex } from '../geo/streets.ts';
import { distanceM, nearestPointOnLine } from '../lib/geo.ts';

export interface TextMatch {
  streetUri?: string;
  buildingUri?: string;
  houseNumber?: string;
  /** The words of the text that were matched, as written. */
  matched: string;
}

export interface PlacesFound {
  /** Distinct places named in the text, in the order of the text. */
  matches: TextMatch[];
  /** Names (as written) that several streets or buildings carry and that could not be told apart: no match. */
  doubtful: string[];
}

/**
 * Other towns. A caption that names one of them near a matched name is about that town, where
 * streets carry the same names as in Amsterdam.
 *
 * Left out on purpose: names that are also a common word (Huizen, Halfweg), a surname that is
 * frequent in the archive (Monnickendam), and places that are part of Amsterdam or share their
 * name with a street here (Sloten, Buiksloot, Durgerdam, Marken).
 */
export const OTHER_TOWNS: readonly string[] = [
  // the large towns
  'Haarlem',
  'Utrecht',
  'Rotterdam',
  'Den Haag',
  "'s-Gravenhage",
  'Leiden',
  'Delft',
  'Zaandam',
  'Weesp',
  'Amstelveen',
  'Hoorn',
  'Alkmaar',
  'Dordrecht',
  'Groningen',
  'Leeuwarden',
  'Middelburg',
  // found next to street names in the captions of the archive and museum records
  'Ouderkerk',
  'Duivendrecht',
  'Diemen',
  'Abcoude',
  'Nieuwersluis',
  'Uithoorn',
  'Schiphol',
  'Muiden',
  'Muiderberg',
  'Naarden',
  'Bussum',
  'Laren',
  'Hilversum',
  'Amersfoort',
  'Volendam',
  'Edam',
  'Purmerend',
  'Enkhuizen',
  'Velsen',
  'IJmuiden',
  'Zandvoort',
  'Gouda',
  'Schiedam',
  'Arnhem',
  'Nijmegen',
  'Maastricht',
  'Brugge',
  'Antwerpen',
  'Brussel',
  'Parijs',
  'Londen',
  'Berlijn',
  'New York',
];

/** A town this many words or fewer before or after a name makes the name no match. */
const TOWN_REACH_WORDS = 10;

/** No name of a street or building is longer than this many words. */
const MAX_NAME_WORDS = 8;
/** A name with fewer letters matches only at the start of the text. */
const MIN_LETTERS_ANYWHERE = 4;
/** Several entries of the building list with one name are one building when they lie this close together. */
const SAME_BUILDING_M = 100;

type Pos = [number, number];

// ---------------------------------------------------------------------------------------------
// Words

/** One word of the text in its compared form, with the place of the written word it came from. */
interface Word {
  norm: string;
  start: number;
  end: number;
  /** The written word has a capital letter. */
  capital: boolean;
}

const WRITTEN_WORD = /[\p{L}\p{N}\p{M}]+/gu;
const CAPITAL = /\p{Lu}/u;
const CACHE_LIMIT = 100_000;

const wordCache = new Map<string, string[]>();

/** The compared form of one written word; more than one part for the odd word that falls apart. */
function partsOfWord(written: string): string[] {
  let parts = wordCache.get(written);
  if (parts === undefined) {
    const norm = normaliseName(written);
    parts = norm === '' ? [] : norm.split(' ');
    if (wordCache.size >= CACHE_LIMIT) wordCache.clear();
    wordCache.set(written, parts);
  }
  return parts;
}

let lastText: string | undefined;
let lastWords: Word[] = [];

/** The words of a text. A full stop directly after a word goes with it, so that "Kerkstr." is written out. */
function wordsOf(text: string): Word[] {
  if (text === lastText) return lastWords;
  const words: Word[] = [];
  for (const m of text.matchAll(WRITTEN_WORD)) {
    const start = m.index;
    const end = start + m[0].length;
    const written = text.charCodeAt(end) === 46 ? m[0] + '.' : m[0];
    const capital = CAPITAL.test(m[0]);
    for (const norm of partsOfWord(written)) words.push({ norm, start, end, capital });
  }
  lastText = text;
  lastWords = words;
  return words;
}

const nameCache = new Map<string, string[]>();

/** The words of a name from one of the lists, in their compared form. */
function wordsOfName(name: string): string[] {
  let words = nameCache.get(name);
  if (words === undefined) {
    const norm = normaliseName(name);
    words = norm === '' ? [] : norm.split(' ');
    if (nameCache.size >= CACHE_LIMIT) nameCache.clear();
    nameCache.set(name, words);
  }
  return words;
}

function standsAt(words: Word[], at: number, name: string[]): boolean {
  if (name.length === 0 || at < 0 || at + name.length > words.length) return false;
  for (let k = 0; k < name.length; k++) {
    if (words[at + k].norm !== name[k]) return false;
  }
  return true;
}

function lettersOf(name: string[]): number {
  let n = 0;
  for (const word of name) n += word.length;
  return n;
}

/**
 * Where one of the names first stands in the text as whole words: the position of its first
 * word, counted in words from 0, and the number of letters of the name found there (the longest
 * when several start at that word). Undefined when the text has none of the names.
 */
export function firstMention(text: string, names: string[]): { at: number; letters: number } | undefined {
  const words = wordsOf(text);
  let best: { at: number; letters: number } | undefined;
  for (const written of names) {
    const name = wordsOfName(written);
    if (name.length === 0) continue;
    const letters = lettersOf(name);
    const last = best === undefined ? words.length - name.length : Math.min(best.at, words.length - name.length);
    for (let at = 0; at <= last; at++) {
      if (!standsAt(words, at, name)) continue;
      if (best === undefined || at < best.at || letters > best.letters) best = { at, letters };
      break;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// House numbers

// "<name> 467", "<name> 12a", "<name> 186-188" (the first number), "<name> nr. 5"; also after "Kerkstr.".
const NUMBER_AFTER_NAME = /^\.?[ \t\u00a0]+(?:(?:nrs?|no)\.?[ \t\u00a0]*)?(\d{1,4})([a-z])?(?![\p{L}\p{N}])/iu;

// "4 mei", "31 augustus", "5 May": the word after a day of the month. A short form counts only
// with its full stop or a year ("1 jan. 1900", "1 jan 1900"): "12 Jan Steen" is a house and a name.
const MONTH_AFTER_DAY =
  /^[ \t\u00a0]+(?:(?:januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|october|november|december|january|february|march|may|june|july|august)(?![\p{L}\p{N}])|(?:jan|febr?|mrt|apr|aug|sept?|okt|oct|nov|dec)(?:\.|[ \t\u00a0]+\d{4}(?!\d)))/iu;

/** The house number written directly after position `from`: 1 to 4 digits and at most one letter. */
function numberAfter(text: string, from: number): { value: string; end: number } | undefined {
  const m = NUMBER_AFTER_NAME.exec(text.slice(from, from + 24));
  if (!m) return undefined;
  const letter = (m[2] ?? '').toLowerCase();
  if (letter === 'e') return undefined; // "2e" is "tweede", not a house
  const end = from + m[0].length;
  // "Dam 4 mei 1960" is a date on the Dam, not the house Dam 4
  if (letter === '' && Number(m[1]) <= 31 && MONTH_AFTER_DAY.test(text.slice(end, end + 20))) return undefined;
  return { value: m[1] + letter, end };
}

/**
 * Design rule 2: the house number of a title that starts with the name of the street (or one of
 * its other names) and goes on with a number, as in "Keizersgracht 467" or "Singel 186-188"
 * (gives "186"). Undefined in every other case.
 */
export function houseNumberAfterStreet(title: string, street: Street): string | undefined {
  const words = wordsOf(title);
  let longest: string[] | undefined;
  for (const written of [street.name, ...(street.altNames ?? [])]) {
    const name = wordsOfName(written);
    if (!standsAt(words, 0, name)) continue;
    if (longest === undefined || lettersOf(name) > lettersOf(longest)) longest = name;
  }
  if (longest === undefined) return undefined;
  return numberAfter(title, words[longest.length - 1].end)?.value;
}

// ---------------------------------------------------------------------------------------------
// Building names

const ARTICLES = new Set(['de', 'het', 't', 'den']);

/**
 * The ends of a one-word name that say it is a building. The word must be longer than its end:
 * "Westerkerk" and "Muiderpoort" are buildings, "Kerk", "Toren" and "Paleis" alone are any of them.
 */
const BUILDING_WORD = new RegExp(
  '.(?:' +
    [
      'huis', 'huys', 'huisje', 'huizen', 'kerk', 'kerkje', 'kapel', 'klooster', 'synagoge',
      'poort', 'poortje', 'toren', 'tooren', 'molen', 'waag', 'beurs', 'doelen', 'hof', 'hofje',
      'gebouw', 'paleis', 'station', 'school', 'lyceum', 'academie', 'museum', 'theater',
      'schouwburg', 'bioscoop', 'hotel', 'herberg', 'fabriek', 'magazijn', 'kazerne', 'kliniek',
      'gesticht', 'bad', 'hal', 'paviljoen', 'stadion',
    ].join('|') +
    ')$',
);

/** Entries of the building list that are a word for a part or a sort of building, not a name. */
const GENERAL_WORDS = new Set([
  'trappenhuis', 'ketelhuis', 'woonhuis', 'woonhuys', 'pakhuis', 'poortgebouw', 'keukengebouw',
  'administratiegebouw', 'windmolen', 'watertoren',
]);

/**
 * True when the words `first` to `first + count - 1` can be the name of a building: two words
 * or more after a leading article, or one word that says what kind of building it is.
 */
function saysBuilding(words: { norm: string }[], first: number, count: number): boolean {
  const end = first + count;
  if (count < 1 || end > words.length) return false;
  let from = first;
  while (from < end - 1 && ARTICLES.has(words[from].norm)) from++;
  if (end - from >= 2) return true;
  const word = words[from].norm;
  return BUILDING_WORD.test(word) && !GENERAL_WORDS.has(word);
}

/**
 * True when a written name can be taken for a building: "Haarlemmerpoort", "Beurs van Berlage".
 * False for a name that is also just a word: "Holland", "De Ruyter", "Kerk".
 */
export function isBuildingName(name: string): boolean {
  const words = wordsOfName(name).map((norm) => ({ norm }));
  return saysBuilding(words, 0, words.length);
}

// ---------------------------------------------------------------------------------------------
// Towns

const TOWN_KEYS = new Set(OTHER_TOWNS.map((town) => normaliseName(town)));
const MAX_TOWN_WORDS = Math.max(...[...TOWN_KEYS].map((key) => key.split(' ').length));

/** True when the text is the name of one of the other towns and nothing else. */
export function isOtherTown(text: string): boolean {
  return TOWN_KEYS.has(normaliseName(text));
}

/**
 * Where the text names another town: `[first word, word after the last)`. Words that belong to
 * a matched name do not count. In a text that uses capitals (`capitalsTell`) a town is written
 * with one: "leiden" is then the verb and "hoorn" the instrument, not the towns.
 */
function townMentions(words: Word[], inName: boolean[], capitalsTell: boolean): [number, number][] {
  const mentions: [number, number][] = [];
  for (let at = 0; at < words.length; at++) {
    let key = '';
    let free = true;
    let capital = false;
    for (let n = 1; n <= MAX_TOWN_WORDS && at + n <= words.length; n++) {
      free &&= !inName[at + n - 1];
      if (!free) break;
      key = n === 1 ? words[at].norm : key + ' ' + words[at + n - 1].norm;
      capital ||= words[at + n - 1].capital;
      if (TOWN_KEYS.has(key) && (capital || !capitalsTell)) {
        mentions.push([at, at + n]);
        break;
      }
    }
  }
  return mentions;
}

/** True when a town stands within reach of the words `first` to `last`. */
function isNearTown(mentions: [number, number][], first: number, last: number): boolean {
  for (const [from, to] of mentions) {
    const between = to <= first ? first - to : from - (last + 1);
    if (between >= 0 && between <= TOWN_REACH_WORDS) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Streets and buildings behind a name

/** The point of the street nearest to `p` and how far that is; undefined for a street without geometry. */
export function nearestOnStreet(street: Street, p: [number, number]): { point: [number, number]; distanceM: number } | undefined {
  let best: { point: Pos; distanceM: number } | undefined;
  for (const line of street.lines ?? []) {
    if (line.length === 0) continue;
    const near = nearestPointOnLine(line, p);
    if (best === undefined || near.distanceM < best.distanceM) best = near;
  }
  if (street.point) {
    const d = distanceM(p[0], p[1], street.point[0], street.point[1]);
    if (best === undefined || d < best.distanceM) best = { point: [street.point[0], street.point[1]], distanceM: d };
  }
  return best;
}

function existedIn(street: Street, year: number | undefined): boolean {
  if (year === undefined) return true;
  if (street.since !== undefined && year < street.since) return false;
  if (street.until !== undefined && year > street.until) return false;
  return true;
}

/**
 * Weesp is one of the other towns, but it joined the municipality in 2022 and its streets are in
 * the street list. Their numbers in the national register of addresses start with the code of Weesp.
 */
const WEESP_STREET_PREFIX = '0457';

function liesInWeesp(street: Street): boolean {
  return typeof street.bagId === 'string' && street.bagId.startsWith(WEESP_STREET_PREFIX);
}

/**
 * The one street meant by a name: the only carrier, or the only carrier that existed in `year`.
 * When several existed, a street in Weesp gives way: its Herengracht, Singel and Stationsplein do
 * not stand between a caption and the street of Amsterdam. Several streets of Amsterdam: no match.
 */
function oneStreet(carriers: Street[], year: number | undefined): Street | undefined {
  if (carriers.length <= 1) return carriers[0];
  const then = carriers.filter((s) => existedIn(s, year));
  if (then.length === 1) return then[0];
  const here = then.filter((s) => !liesInWeesp(s));
  return here.length === 1 ? here[0] : undefined;
}

type FoundBuilding = { uri: string; point: Pos };

/** The one building meant by a name: the only carrier, or the first of entries that lie together. */
function oneBuilding(carriers: FoundBuilding[]): FoundBuilding | undefined {
  if (carriers.length <= 1) return carriers[0];
  const first = carriers[0];
  const together = carriers.every((b) => distanceM(first.point[0], first.point[1], b.point[0], b.point[1]) <= SAME_BUILDING_M);
  return together ? first : undefined;
}

function distinctByUri<T extends { uri: string }>(list: T[]): T[] {
  if (list.length < 2) return list;
  const seen = new Set<string>();
  return list.filter((item) => (seen.has(item.uri) ? false : (seen.add(item.uri), true)));
}

const streetNames = new WeakMap<StreetIndex, Set<string> | null>();

/**
 * Every compared name of the street list, to answer "no street has this name" without asking
 * the index for each run of words. Null when the index does not list its streets.
 */
function knownStreetNames(streets: StreetIndex): Set<string> | null {
  let names = streetNames.get(streets);
  if (names === undefined) {
    names = null;
    if (Array.isArray(streets.all) && streets.all.length > 0) {
      names = new Set<string>();
      for (const s of streets.all) {
        for (const written of [s.name, ...(s.altNames ?? [])]) {
          const key = normaliseName(written);
          if (key !== '') names.add(key);
        }
      }
    }
    streetNames.set(streets, names);
  }
  return names;
}

// ---------------------------------------------------------------------------------------------
// The search

interface Hit {
  first: number;
  count: number;
  letters: number;
  /** The name in its compared form. */
  key: string;
  streets: Street[];
  buildings: FoundBuilding[];
}

/**
 * `findPlaces`, and also the names that were left out because several streets or buildings
 * carry them: the caller can count what that rule costs.
 */
export function findPlacesWithDoubts(text: string, idx: { streets: StreetIndex; buildings: BuildingIndex }, year?: number): PlacesFound {
  const words = wordsOf(text);
  const found: PlacesFound = { matches: [], doubtful: [] };
  if (words.length === 0) return found;

  // Every run of words that is a name in one of the lists and is written as a name.
  const known = knownStreetNames(idx.streets);
  const capitalsTell = words.some((w) => w.capital);
  const hits: Hit[] = [];
  for (let first = 0; first < words.length; first++) {
    const most = Math.min(MAX_NAME_WORDS, words.length - first);
    let key = '';
    let letters = 0;
    let capital = false;
    for (let count = 1; count <= most; count++) {
      const word = words[first + count - 1];
      key = count === 1 ? word.norm : key + ' ' + word.norm;
      letters += word.norm.length;
      capital ||= word.capital;
      if (letters < MIN_LETTERS_ANYWHERE && first !== 0) continue;
      if (capitalsTell && !capital) continue;
      if (TOWN_KEYS.has(key)) continue;
      const streets = known === null || known.has(key) ? distinctByUri(idx.streets.byName(key)) : [];
      // A name of the street list is the street; the building list is asked for the other names.
      const buildings = streets.length === 0 && saysBuilding(words, first, count) ? distinctByUri(idx.buildings.byName(key)) : [];
      if (streets.length > 0 || buildings.length > 0) hits.push({ first, count, letters, key, streets, buildings });
    }
  }
  if (hits.length === 0) return found;

  // The longest name first; a word of the text serves one name only.
  hits.sort((a, b) => b.letters - a.letters || b.count - a.count || a.first - b.first);
  const used = new Array<boolean>(words.length).fill(false);
  const kept: Hit[] = [];
  for (const hit of hits) {
    let free = true;
    for (let k = hit.first; k < hit.first + hit.count; k++) free &&= !used[k];
    if (!free) continue;
    for (let k = hit.first; k < hit.first + hit.count; k++) used[k] = true;
    kept.push(hit);
  }
  kept.sort((a, b) => a.first - b.first);

  // A name with another town near it is a street or building of that town, wherever else the text repeats it.
  const towns = townMentions(words, used, capitalsTell);
  const elsewhere = new Set<string>();
  if (towns.length > 0) {
    for (const hit of kept) {
      if (isNearTown(towns, hit.first, hit.first + hit.count - 1)) elsewhere.add(hit.key);
    }
  }

  const byPlace = new Map<string, TextMatch>();
  const doubts = new Set<string>();
  for (const hit of kept) {
    if (elsewhere.has(hit.key)) continue;
    const last = hit.first + hit.count - 1;
    const matched = text.slice(words[hit.first].start, words[last].end);
    const street = oneStreet(hit.streets, year);
    const building = oneBuilding(hit.buildings);
    if (!street && !building) {
      if (!doubts.has(hit.key)) {
        doubts.add(hit.key);
        found.doubtful.push(matched);
      }
      continue;
    }
    const number = street ? numberAfter(text, words[last].end) : undefined;

    const earlier = (street && byPlace.get('street ' + street.uri)) ?? (building && byPlace.get('building ' + building.uri));
    if (earlier) {
      if (earlier.houseNumber === undefined && number && earlier.streetUri === street?.uri) earlier.houseNumber = number.value;
      continue;
    }
    const match: TextMatch = { matched };
    if (street) match.streetUri = street.uri;
    if (building) match.buildingUri = building.uri;
    if (number) match.houseNumber = number.value;
    if (street) byPlace.set('street ' + street.uri, match);
    if (building) byPlace.set('building ' + building.uri, match);
    found.matches.push(match);
  }
  return found;
}

/**
 * Design rule 4: the distinct places named in the text, in the order of the text. A street
 * match carries the house number that stands directly after the name, when there is one.
 * `year` is the year of the image; it decides between streets that share a name.
 */
export function findPlaces(text: string, idx: { streets: StreetIndex; buildings: BuildingIndex }, year?: number): TextMatch[] {
  return findPlacesWithDoubts(text, idx, year).matches;
}
