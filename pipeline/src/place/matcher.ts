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
 *  - a name carried by several streets counts only when one of them is clearly meant: the one
 *    that existed in the years of the image, the one in Amsterdam (a street in Weesp is meant
 *    only when the text names Weesp), the one that has the name today (see `oneStreet`);
 *    otherwise it is no match;
 *  - a building name of one word counts only when the word says what it is ("Burgerweeshuis",
 *    "Haarlemmerpoort"): the building list has warehouses, mills and cinemas called Holland,
 *    October, Apollo and De Ruyter, and captions use those words for something else;
 *  - a name with another town near it is no match: "Kerkstraat te Haarlem", "Kerkstraat (Haarlem)",
 *    "Haarlem, Kerkstraat", "Gezicht op Ouderkerk aan de Amstel";
 *  - a name shorter than four letters matches at the start of the text, and in the middle of it
 *    only when it is on a short list and stands after its article: "de Dam", "in de Nes", "het IJ";
 *  - a name written without a capital in a text that does use capitals is a common word: the
 *    street list has a Galerij, a Bolwerk and an Overslag, and captions are full of those words.
 *
 * And three things keep the name of a person or a country from becoming a street (decision D4):
 *  - a name after "van" that follows a name or an initial is part of that name: "Czaar Peter van
 *    Rusland", "Gijsbrecht van Amstel", "J. van Marken";
 *  - another name of a street that is the street's name without its ending is the person or thing
 *    the street is called after: "Den Tex" of the Den Texstraat, "Rubens" of the Rubensstraat;
 *  - "Rusland" is the country unless a house number follows.
 *
 * Some names are an area, not a street or a building: the water IJ (also written Y) and the
 * Bijlmermeer. They come back apart from the streets and buildings, see `AreaMatch`.
 *
 * Added after the audit of the real output, each for a group of images that stood at a wrong place:
 *  - a title that says the image shows another town ("te Haarlem", "Duivendrecht, Rijksstraatweg",
 *    "..., Oostzaan") keeps the record off the map on every route (`titleNamesOtherTown`);
 *  - some other names of streets and some names of buildings are words for any village street,
 *    island or church ("Dorpsstraat", "Marken", "N.H. kerk"): they are not read from a text;
 *  - a street name that goes on with "van" and a name is part of a longer name ("Singel van Noord");
 *  - a building that moved keeps its name: "Burgerweeshuis" is one of two buildings, by the years;
 *  - a map from the map book of an institution shows land elsewhere, not the institution;
 *  - a street that took the name of an older place is not that place (`OLDER_PLACES`).
 */
import type { BuildingIndex } from '../geo/buildings.ts';
import { normaliseName, type Street, type StreetIndex } from '../geo/streets.ts';
import { distanceM, nearestPointOnLine } from '../lib/geo.ts';
import type { YearRange } from '../schema.ts';

export interface TextMatch {
  streetUri?: string;
  buildingUri?: string;
  houseNumber?: string;
  /** The words of the text that were matched, as written. */
  matched: string;
}

/** A water, neighbourhood or other area that the text names: the image belongs there, not at one address or street. */
export interface AreaMatch {
  /** Stable key of the area: `wd:Q…` or an Adamlink URI. */
  areaKey: string;
  areaName: string;
  /** The words of the text that were matched, as written. */
  matched: string;
  /** A point to show the area by when no list of positions knows the key. */
  point?: [number, number];
}

export interface PlacesFound {
  /** Distinct streets and buildings named in the text, in the order of the text. */
  matches: TextMatch[];
  /** Names (as written) that several streets or buildings carry and that could not be told apart: no match. */
  doubtful: string[];
  /** Distinct areas named in the text, in the order of the text. */
  areas: AreaMatch[];
}

/** The years of an image, and what they say about the time it shows. */
export interface ImageYears extends YearRange {
  /**
   * False when the image may show an earlier time than the years it was made in: a print, a
   * drawing or a painting ("Overbrengen der Zegetekenen op het Stadhuis, 1 Aug. 1806", printed
   * in 1816). True, also when left out, for an image that shows its own time: a photograph.
   */
  showsOwnTime?: boolean;
}

/** The lists that names are looked up in. */
export interface PlaceLists {
  streets: StreetIndex;
  buildings: BuildingIndex;
  /**
   * The last year in which a street carried one of its former names (compared form), when the
   * street list says so. Without it a street that has the name today always goes first.
   */
  nameUntil?: (streetUri: string, name: string) => number | undefined;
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
  // found next to "Kerkstraat" once that name was matched again (decision D2)
  'Rijnsburg',
  'Bolsward',
  'Eemnes',
  // found by the audit of the real output: villages whose streets, churches and court houses
  // stood on streets and buildings of Amsterdam with the same name
  'Woerden',
  'Breukelen',
  'Zuiderwoude',
  'Broek in Waterland',
  'Oostzaan',
  'Landsmeer',
  'Westzaan',
  'IJsselstein',
  'Montfoort',
  'Nigtevecht',
  'Oosthuizen',
];

/** A town this many words or fewer before or after a name makes the name no match. */
const TOWN_REACH_WORDS = 10;

/** No name of a street or building is longer than this many words. */
const MAX_NAME_WORDS = 8;
/** A name with fewer letters matches only at the start of the text, or as `SHORT_NAMES` says. */
const MIN_LETTERS_ANYWHERE = 4;

/**
 * The names of fewer than four letters that also match in the middle of a text (decision D3),
 * each with the words it must directly follow. The written name must have a capital and must
 * not be tied to another word with a hyphen ("Dam-plan", "IJ-tunnel", "Buiten-IJ").
 *
 * This is the whole list of such names in the street and building lists, checked against the
 * captions of the records:
 *  - Dam, Nes: after "de" or "den" they are the square and the street. Without the article they
 *    are mostly surnames ("Jan Dam", "A. van Nes");
 *  - IJ, Y: after "het" or "'t" they are the water. Without it they are an initial ("IJ. Jansen"),
 *    part of a longer word or a letter ("Plan Y");
 *  - Hol ('t Hol): in captions only the composer Richard Hol. Left out;
 *  - A10 (Ringweg): after "de" and "Rijksweg" it is the motorway, 32 km long, no place for a pin. Left out;
 *  - buildings Bio, Bul, iT, Kat, Kop, M, Mei, N, OBA, P, Rex, SIC, WE, Zon, ZSC: common words,
 *    letters and abbreviations. Left out.
 */
const SHORT_NAMES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['dam', new Set(['de', 'den'])],
  ['nes', new Set(['de', 'den'])],
  ['ij', new Set(['het', 't'])],
  ['y', new Set(['het', 't'])],
]);

/**
 * Names that are an area. They win from a street that carries the same name: the street list
 * calls the ring ditch of the polder "Bijlmermeer" as well. `point` is where Wikidata puts the area.
 */
const AREAS: readonly { areaKey: string; areaName: string; names: readonly string[]; point: [number, number] }[] = [
  { areaKey: 'wd:Q338137', areaName: 'IJ', names: ['IJ', 'Y', 'Afgesloten IJ'], point: [4.91642, 52.37976] },
  { areaKey: 'wd:Q128498', areaName: 'Bijlmermeer', names: ['Bijlmermeer'], point: [4.96528, 52.31861] },
];
const AREA_BY_NAME = new Map(AREAS.flatMap((area) => area.names.map((name) => [normaliseName(name), area] as const)));

/** The name to show for an area that the text rules know, whoever names it: `wd:Q128498` is "Bijlmermeer". */
export function nameOfKnownArea(areaKey: string): string | undefined {
  return AREAS.find((area) => area.areaKey === areaKey)?.areaName;
}

/** The point of an area that the text rules know, for a hand correction that names its key. */
export function pointOfKnownArea(areaKey: string): [number, number] | undefined {
  const point = AREAS.find((area) => area.areaKey === areaKey)?.point;
  return point === undefined ? undefined : [point[0], point[1]];
}

/** A street with one of these names is meant only when a house number follows: it is also a country. */
const NAMES_OF_COUNTRIES = new Set(['rusland']);

/**
 * Municipalities next to Amsterdam whose name ends on the name of a street here. The whole name
 * is the municipality, never the street: "de gemeente Nieuwer-Amstel" is not the Amstel. In
 * `OTHER_TOWNS` such a name would not work: the street name inside it is found first.
 *
 * `otherTown` says whether a name near it is a street or building of that town, as for `OTHER_TOWNS`:
 *  - Ouder-Amstel is another town to this day (Ouderkerk and Duivendrecht, both in `OTHER_TOWNS`);
 *  - most of Nieuwer-Amstel is Amsterdam today (its town hall stood at Amsteldijk 67), so the
 *    names next to it are looked up as usual.
 */
const MUNICIPALITIES: ReadonlyMap<string, { otherTown: boolean }> = new Map([
  [normaliseName('Nieuwer-Amstel'), { otherTown: false }],
  [normaliseName('Ouder-Amstel'), { otherTown: true }],
  // A village south of the city; without this line its name is read as the street Nes and the river.
  [normaliseName('Nes aan de Amstel'), { otherTown: true }],
]);

/**
 * Other names of streets that are a word for something every village has, or the name of a place
 * elsewhere: the Velserweg was once "Dorpsstraat", the Valkenburgerstraat "Marken" (also an
 * island), the Schans "Veste" (the town wall), the Kromme Waal and the Oude Waal "Waal" (also a
 * river). A text with such a word is hardly ever about that street: of 103 images placed this way
 * about 100 stood wrong. The name still counts for a street that has it as its name today, and
 * for a record that links the street.
 */
const GENERAL_OTHER_NAMES: ReadonlySet<string> = new Set(['Dorpsstraat', 'Marken', 'Veste', 'Waal', 'Klooster'].map((name) => normaliseName(name)));

/**
 * Names of the building list that are a word for a building every village has, or for a thing
 * on many buildings. A text with such a name is not read as that one building: a "N.H. kerk" in
 * IJsselstein stood on the church of Durgerdam, a "Rechthuis te Westzaan" in the east of the city.
 * A record that links the building still gets it.
 */
const GENERAL_BUILDING_NAMES: ReadonlySet<string> = new Set(
  ['N.H. kerk', 'NH kerk', 'Rechthuis', 'Gemeenlandshuis', 'Bethlehem', 'Gevelsteen met jaartal', 'Montessorischool'].map((name) => normaliseName(name)),
);

/**
 * A building that moved and took its name along. The building list has both; the bare name is
 * the old one up to `lastYearThere`, the new one from `firstYearHere`, and in between (the years
 * the new one was being built) nobody can tell. `before` and `now` are the names in the building list.
 */
export interface MovedBuilding { name: string; lastYearThere: number; firstYearHere: number; before: string; now: string }
export const MOVED_BUILDINGS: readonly MovedBuilding[] = [
  // The city orphanage: in the Kalverstraat from 1580, at the IJsbaanpad (built 1955 to 1960) from 1960.
  { name: 'Burgerweeshuis', lastYearThere: 1954, firstYearHere: 1960, before: 'Burgerweeshuis (Kalverstraat)', now: 'Burgerweeshuis' },
];
const MOVED_BY_NAME = new Map(MOVED_BUILDINGS.map((moved) => [normaliseName(moved.name), moved] as const));

/**
 * Streets that took the name of an older place somewhere else, with the first year of the
 * street. Before that year the name, and a link of the archive to the street, mean the older
 * place, which the street list does not have: "Dubbele Buurt" was a hamlet at the Overtoomse
 * Sluis, the street of 1963 lies 7 km to the west of it.
 */
export const OLDER_PLACES: ReadonlyMap<string, number> = new Map([['https://adamlink.nl/geo/street/dubbele-buurt/1104', 1963]]);

/** True when the street carries the name of an older place and the image is from before the street. */
export function isOlderPlace(street: Street, lastYear: number | undefined): boolean {
  const since = OLDER_PLACES.get(street.uri);
  return since !== undefined && lastYear !== undefined && lastYear < since;
}

/** "Stadhuis" alone is one of three buildings, by the years of the image (decision D4). */
const TOWN_HALL = 'stadhuis';
/** Up to and including this year the town hall stood on the Dam. */
const TOWN_HALL_LEFT_DAM = 1808;
/** Up to and including this year the town hall was the Prinsenhof. */
const TOWN_HALL_LEFT_PRINSENHOF = 1988;
/** The three buildings as the building list names them. */
const TOWN_HALLS = { dam: 'Paleis op de Dam', prinsenhof: 'Prinsenhof', amstel: 'Stadhuis-Muziektheater' } as const;
// "(1655-1808)", "(14e eeuw-1652)" behind the name, also after "van Amsterdam".
const YEARS_BEHIND_NAME = /^(?:[ \t]+van[ \t]+Amsterdam)?[ \t]*\((?:(\d{4})|[^()\d]*\d{1,2}e[ \t]+eeuw)[ \t]*-[ \t]*(\d{4})\)/i;

/** The ends that make a street name of the name of a person or a thing: "Den Tex" + "straat". */
const STREET_ENDINGS = new Set([
  'straat', 'dwarsstraat', 'kade', 'plein', 'laan', 'weg', 'gracht', 'burgwal', 'steeg', 'singel', 'dijk', 'pad',
  'hof', 'park', 'plantsoen', 'markt', 'brug', 'sluis', 'wal', 'dreef', 'vaart', 'haven', 'erf',
]);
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
/** Weesp is the one other town whose streets are in the street list (see `liesInWeesp`). */
const WEESP_KEY = 'weesp';

/** Where the text names another town: `[from, to)` in words. */
interface TownMention {
  from: number;
  to: number;
  weesp: boolean;
}
const MAX_TOWN_WORDS = Math.max(...[...TOWN_KEYS].map((key) => key.split(' ').length));

/** True when the text is the name of one of the other towns and nothing else. */
export function isOtherTown(text: string): boolean {
  const key = normaliseName(text);
  return TOWN_KEYS.has(key) || MUNICIPALITIES.get(key)?.otherTown === true;
}

// A title that says where the image was made, when that is another town. Weesp is left out: its
// streets are in the street list (see `liesInWeesp`). Some names are added that only count here:
// in `OTHER_TOWNS` they would switch off names near them in every caption.
const TOWNS_IN_A_TITLE = [...OTHER_TOWNS.filter((town) => normaliseName(town) !== WEESP_KEY), 'Ouderkerk aan de Amstel', 'Nes aan de Amstel', 'Ouder-Amstel']
  .sort((a, b) => b.length - a.length)
  .map((town) => town.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const NO_LETTER_BEFORE = String.raw`(?<![\p{L}\p{N}-])`;
const NO_LETTER_AFTER = String.raw`(?![\p{L}\p{N}-])`;
/** "te Haarlem", "in Den Haag". */
const TOWN_AFTER_TE_OR_IN = new RegExp(`${NO_LETTER_BEFORE}(?:[Tt]e|[Ii]n)\\s+(?:${TOWNS_IN_A_TITLE})${NO_LETTER_AFTER}`, 'gu');
/** "de gemeente Ouder-Amstel", "(gemeente Diemen)". */
const TOWN_AFTER_GEMEENTE = new RegExp(`${NO_LETTER_BEFORE}[Gg]emeente\\s+(?:${TOWNS_IN_A_TITLE})${NO_LETTER_AFTER}`, 'u');
/** "Duivendrecht, Rijksstraatweg 226", "Ouderkerk aan de Amstel. Roeiwedstrijden". */
const TOWN_AT_THE_START = new RegExp(`^\\s*(?:${TOWNS_IN_A_TITLE})\\s*[,.:]`, 'u');
/** "Zuideinde 196, Oostzaan". */
const TOWN_AT_THE_END = new RegExp(`[,;]\\s*(?:${TOWNS_IN_A_TITLE})\\.?\\s*$`, 'u');
/** "De Dam (Zaandam)", "Nes (bij Uithoorn)", "(gemeente Ouder-Amstel)". */
const TOWN_IN_BRACKETS = new RegExp(`\\(\\s*(?:(?:bij|gemeente)\\s+)?(?:${TOWNS_IN_A_TITLE})\\s*\\)`, 'u');
/** A postcard names its publisher and his town last: "Uitgave N.V. Rembrandt, Utrecht". */
const IMPRINT = /(?<![\p{L}])(?:uitgave|uitg|uitgever|uitgeverij|druk|drukker|drukkerij|lichtdruk|foto|fotograaf)(?![\p{L}])/iu;
// Words after which a town is the town of a maker, a client, an object or another event, not of
// the image: "vervaardigd door de firma Figee in Haarlem", "in opdracht van de heer Cohen te
// Rotterdam", "gevelsteen afkomstig uit ... te Ouderkerk", "op de achtergrond ... in Zaandam".
const ABOUT_SOMETHING_ELSE =
  /(?<![\p{L}])(?:firma|heer|heren|mevrouw|architect|tuinarchitect|vervaardigd|uit te voeren|afkomstig|in verband met|op de achtergrond|in opdracht van|brouwerij|bierbrouwerij)(?![\p{L}])/iu;
/** "Weenenk & Snel, Den Haag": the name of a firm before the town at the end. */
const FIRM_BEFORE_THE_END = /\s&\s[^,;]*[,;][^,;]*$/u;
const NAMES_THE_CITY = /(?<![\p{L}-])Amsterdam/u;

/**
 * True when the title says the image shows another town: "De Ossenmarkt te Haarlem",
 * "Beth Haim in Ouderkerk aan de Amstel", "Duivendrecht, Rijksstraatweg 226", "Zuideinde 196,
 * Oostzaan", "De haven en de Dam (Zaandam)". Such a record is not placed, whatever it links: the
 * archive links streets of Amsterdam with the same name to pictures of other towns.
 *
 * Not when the title also names Amsterdam ("van Amsterdam naar Haarlem"), not for the town of a
 * publisher at the end of a postcard caption, not for the town of a maker, a client or another
 * event (`ABOUT_SOMETHING_ELSE`), and not for "bij <town>": "Haarlemmerweg bij Halfweg" is in
 * Amsterdam. Former villages that are part of the city (Sloten, Sloterdijk, Nieuwendam) are not
 * on the list of towns.
 */
export function titleNamesOtherTown(title: string): boolean {
  if (typeof title !== 'string' || title === '' || NAMES_THE_CITY.test(title)) return false;
  if (TOWN_AT_THE_START.test(title) || TOWN_IN_BRACKETS.test(title) || TOWN_AFTER_GEMEENTE.test(title)) return true;
  for (const m of title.matchAll(TOWN_AFTER_TE_OR_IN)) {
    if (!ABOUT_SOMETHING_ELSE.test(title.slice(0, m.index))) return true;
  }
  return TOWN_AT_THE_END.test(title) && !IMPRINT.test(title) && !ABOUT_SOMETHING_ELSE.test(title) && !FIRM_BEFORE_THE_END.test(title);
}

/**
 * Where the text names another town: `[first word, word after the last)`. Words that belong to
 * a matched name do not count. In a text that uses capitals (`capitalsTell`) a town is written
 * with one: "leiden" is then the verb and "hoorn" the instrument, not the towns.
 */
function townMentions(words: Word[], inName: boolean[], capitalsTell: boolean): TownMention[] {
  const mentions: TownMention[] = [];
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
        // "Tuindorp Oostzaan" is a neighbourhood of Amsterdam, named after the village.
        if (at === 0 || words[at - 1].norm !== 'tuindorp') mentions.push({ from: at, to: at + n, weesp: key === WEESP_KEY });
        break;
      }
    }
  }
  return mentions;
}

/**
 * The other towns that a text names anywhere, each once, in their compared form ("ijmuiden",
 * "ouder amstel"). For a record that is placed in a whole area by its label: a title such as
 * "Het Noordzeekanaal bij IJmuiden" then says the image was made at the far end of that area.
 * "Tuindorp Oostzaan" is no town, as in `townMentions`.
 */
export function otherTownsIn(text: string): string[] {
  if (typeof text !== 'string' || text === '') return [];
  const words = wordsOf(text);
  if (words.length === 0) return [];
  const found = new Set<string>();
  for (const { from, to } of townMentions(words, [], words.some((w) => w.capital))) {
    found.add(words.slice(from, to).map((w) => w.norm).join(' '));
  }
  const compared = ` ${words.map((w) => w.norm).join(' ')} `;
  for (const [key, municipality] of MUNICIPALITIES) {
    if (municipality.otherTown && compared.includes(` ${key} `)) found.add(key);
  }
  return [...found];
}

/** The towns that stand within reach of the words `first` to `last`. */
function townsNear(mentions: TownMention[], first: number, last: number): TownMention[] {
  return mentions.filter(({ from, to }) => {
    const between = to <= first ? first - to : from - (last + 1);
    return between >= 0 && between <= TOWN_REACH_WORDS;
  });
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
 * Entries of one name that lie this near to each other are one street that was taken down and
 * built again (Oostenburgermiddenstraat: 39 m between the two, Laanweg: 9 m, Nieuwe Vijzelstraat:
 * 247 m). Farther apart they are two places that got the same name at different times (Veemarkt:
 * 1.7 km, Notweg: 5.9 km; none of the names in the street list lies between 247 and 547 m).
 */
const SAME_STREET_AGAIN_M = 300;

/** Metres between the nearest points of two streets; undefined when one of them has no geometry. */
function metresBetween(a: Street, b: Street): number | undefined {
  let best: number | undefined;
  const measure = (from: Street, to: Street): void => {
    const points: [number, number][] = [...(from.lines ?? []).flat(), ...(from.point ? [[from.point[0], from.point[1]] as [number, number]] : [])];
    for (const p of points) {
      const near = nearestOnStreet(to, p);
      if (near !== undefined && (best === undefined || near.distanceM < best)) best = near.distanceM;
    }
  };
  measure(a, b);
  measure(b, a);
  return best;
}

/**
 * True for two or more entries of one name that came one after the other in time: no two were
 * there in the same year. Entries that were there at the same time are different streets (the
 * street list has several alleys called Kuipersgang). An entry without any year overlaps every
 * other.
 */
function followEachOther(entries: Street[]): boolean {
  if (entries.length < 2) return false;
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      if (firstYearOf(entries[i]) <= lastYearOf(entries[j]) && firstYearOf(entries[j]) <= lastYearOf(entries[i])) return false;
    }
  }
  return true;
}

const firstYearOf = (s: Street): number => s.since ?? Number.NEGATIVE_INFINITY;
const lastYearOf = (s: Street): number => s.until ?? Number.POSITIVE_INFINITY;

/**
 * True when the entries are one street that was there, went and came back at the same spot:
 * they follow each other in time and every two of them lie within `SAME_STREET_AGAIN_M`.
 * An entry without geometry lies nowhere, so it lies together with nothing.
 */
export function isSameStreetAgain(entries: Street[]): boolean {
  if (!followEachOther(entries)) return false;
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const apart = metresBetween(entries[i], entries[j]);
      if (apart === undefined || apart > SAME_STREET_AGAIN_M) return false;
    }
  }
  return true;
}

/**
 * Decision F6: the entry meant by a name that the street list has two or more entries for, one
 * after the other in time (Oostenburgermiddenstraat: 1820-1984, and again from 2005). `entries`
 * are the entries that carry the name as their own name. The answer is the entry whose years hold
 * `year`; when none does, the entry nearest in time, and of two that are as near the earlier one.
 *
 * The nearest in time is taken only for entries that lie together (`isSameStreetAgain`). The
 * years of the street list are the years of the name in the registers, not of the place: the
 * cattle market at the Cruquiusweg is listed from 1984 and was there from the 1880s. A photo of
 * 1900 of that market is 11 years from the other Veemarkt of the list (1862-1889), 1.7 km away,
 * and does not show it. For the same street built again a wrong guess costs a few metres; for
 * two places far apart it puts the image in another part of the city, so there the years decide
 * only when an entry holds them.
 *
 * Undefined when the rule does not apply: fewer than two entries, no year, entries whose years
 * overlap (see `followEachOther`), or no entry that holds the year among entries far apart.
 */
export function entryOfItsTime(entries: Street[], year: number | undefined): Street | undefined {
  if (year === undefined || !Number.isFinite(year) || !followEachOther(entries)) return undefined;
  const yearsAway = (s: Street): number => (year < firstYearOf(s) ? firstYearOf(s) - year : year > lastYearOf(s) ? year - lastYearOf(s) : 0);
  const nearest = [...entries].sort((a, b) => yearsAway(a) - yearsAway(b) || firstYearOf(a) - firstYearOf(b))[0];
  if (yearsAway(nearest) === 0) return nearest;
  return isSameStreetAgain(entries) ? nearest : undefined;
}

/** What is known about the image and the text when one of several streets with a name has to be chosen. */
interface Choice {
  /** The compared form of the name as written. */
  key: string;
  /** The middle of the years of the image. */
  year: number | undefined;
  /** The last year of the image. */
  yearTo: number | undefined;
  /** The text names Weesp next to this name. */
  inWeesp: boolean;
  nameUntil?: (streetUri: string, name: string) => number | undefined;
}

/**
 * The one street meant by a name (decision D2). Of several carriers, in this order:
 *  1. the streets that existed in the year of the image;
 *  2. the streets of Amsterdam. A street in Weesp counts only when the text names Weesp, and then
 *     it is the only one that counts: its Herengracht, Singel and Kerkstraat do not stand between
 *     a caption and the street of Amsterdam;
 *  3. the street that has the name today, before streets that carry it as a former or other name.
 *     Such another street stays in the race only when the street list says until which year it
 *     had the name and the years of the image end before that year.
 * Still several, or several that only carry it as another name: no match.
 *
 * Decision F6 adds one case to step 1: when no carrier existed in the year of the image, and the
 * name has entries of its own one after the other in time that lie together (one street built
 * again), the entry nearest in time is meant (`entryOfItsTime`). Entries far apart: no match.
 */
function oneStreet(carriers: Street[], choice: Choice): Street | undefined {
  const there = (s: Street): boolean => liesInWeesp(s) === choice.inWeesp;
  if (carriers.length <= 1) return carriers[0] && there(carriers[0]) ? carriers[0] : undefined;
  const left = carriers.filter((s) => existedIn(s, choice.year) && there(s));
  if (left.length === 0) {
    return entryOfItsTime(
      carriers.filter((s) => there(s) && normaliseName(s.name) === choice.key),
      choice.year,
    );
  }
  if (left.length <= 1) return left[0];
  const named = left.filter((s) => normaliseName(s.name) === choice.key);
  if (named.length !== 1) return undefined;
  const hadItThen = left.some((s) => {
    if (s === named[0] || choice.yearTo === undefined) return false;
    const until = choice.nameUntil?.(s.uri, choice.key);
    return until !== undefined && choice.yearTo < until;
  });
  return hadItThen ? undefined : named[0];
}

/**
 * True when `key` is another name of the street that is its current name without the ending:
 * "Den Tex" of the Den Texstraat, "Oosterdok" of the Oosterdokskade. A caption with that name
 * is about the person or thing, not about the street called after it.
 */
function isNameWithoutEnding(key: string, street: Street): boolean {
  const current = wordsOfName(street.name);
  if (current.length === 0 || current.join(' ') === key) return false;
  const last = current[current.length - 1];
  const lastOfKey = key.slice(key.lastIndexOf(' ') + 1);
  if (lastOfKey === '' || !last.startsWith(lastOfKey)) return false;
  const ending = last.slice(lastOfKey.length);
  return STREET_ENDINGS.has(ending) || (ending.startsWith('s') && STREET_ENDINGS.has(ending.slice(1)));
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

/** The years of the image as the rules use them: the middle one, and the last one. */
function yearsOf(when: number | YearRange | undefined): { from: number | undefined; to: number | undefined; middle: number | undefined } {
  const known = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  if (typeof when === 'number' || when === undefined) {
    const year = known(when);
    return { from: year, to: year, middle: year };
  }
  const from = known(when.yearFrom) ?? known(when.yearTo);
  const to = known(when.yearTo) ?? known(when.yearFrom);
  return { from, to, middle: from !== undefined && to !== undefined ? Math.round((from + to) / 2) : undefined };
}

interface Hit {
  first: number;
  count: number;
  letters: number;
  /** The name in its compared form. */
  key: string;
  streets: Street[];
  buildings: FoundBuilding[];
  area?: (typeof AREAS)[number];
  /** "Stadhuis" alone: the building is chosen by the years. */
  townHall?: boolean;
  /** The bare name of a building that moved: the building is chosen by the years. */
  moved?: MovedBuilding;
  /** A name of `MUNICIPALITIES`: it keeps its words from the shorter names inside it and is no place itself. */
  noPlace?: boolean;
  /** A name of `MUNICIPALITIES` that is another town: the names near it are streets and buildings of that town. */
  otherTown?: boolean;
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** True when the written words `first` to `last` are tied to another word with a hyphen: "Dam-plan", "Buiten-IJ". */
function isPartOfCompound(text: string, words: Word[], first: number, last: number): boolean {
  const before = words[first].start;
  const after = words[last].end;
  if (text[after] === '-' && LETTER_OR_DIGIT.test(text[after + 1] ?? '')) return true;
  return text[before - 1] === '-' && LETTER_OR_DIGIT.test(text[before - 2] ?? '');
}

/**
 * Decision D3: may this name of fewer than four letters be matched here? At the start of the
 * text as before, but not as an initial ("IJ. Jansen") or as part of a longer word; in the
 * middle only a name of `SHORT_NAMES`, written with a capital, directly after its article.
 */
function shortNameCounts(text: string, words: Word[], first: number, count: number, key: string): boolean {
  const last = first + count - 1;
  const compound = isPartOfCompound(text, words, first, last);
  if (first === 0) {
    // A street as before ("Dam-zuidzijde" is the Dam); the water not as "IJ-tunnel" or "IJ. Jansen".
    if (!AREA_BY_NAME.has(key)) return true;
    return !compound && !(text[words[last].end] === '.' && words.length > count);
  }
  const after = SHORT_NAMES.get(key);
  return after !== undefined && !compound && words[first].capital && after.has(words[first - 1].norm);
}

const PARTICLES = new Set(['den', 'der']);
const VAN = new Set(['van', 'von']);

/**
 * Decision D4: true when the name at `first` is the last part of the name of a person or ruler:
 * it follows "van", "van den" or "van der", and before that "van" stands a name or an initial:
 * "Czaar Peter van Rusland", "Gijsbrecht van Amstel", "J. van den Dam". The first word of a
 * text has a capital anyway and says nothing: "Luchtfoto van Marken". "Van de" and "van het"
 * are left alone: they stand before a river, a square or a building far more often than inside
 * a surname ("Bronnen van de Amstel").
 */
function isEndOfPersonName(words: Word[], first: number): boolean {
  let at = first - 1;
  if (at >= 0 && PARTICLES.has(words[at].norm)) at--;
  if (at < 1 || !VAN.has(words[at].norm)) return false;
  const before = at - 1;
  return words[before].capital && before > 0;
}

/**
 * Which of its two buildings the bare name of a building that moved stands for (`MOVED_BUILDINGS`):
 * the old one for an image up to the last year it was there, the new one for an image that shows
 * its own time from the first year of the new one. Years in between or on both sides, no years,
 * or a print or drawing made later (it may show the old building): undefined.
 */
function movedBuildingOf(moved: MovedBuilding, years: { from: number | undefined; to: number | undefined }, buildings: BuildingIndex, showsOwnTime: boolean): FoundBuilding | undefined {
  const { from, to } = years;
  if (to === undefined) return undefined;
  let name: string | undefined;
  if (to <= moved.lastYearThere) name = moved.before;
  else if (!showsOwnTime) return undefined;
  else if (from !== undefined && from >= moved.firstYearHere) name = moved.now;
  return name === undefined ? undefined : oneBuilding(distinctByUri(buildings.byName(normaliseName(name))));
}

/** "Kaart 2 van kaartboek B van het ...": the words before the name of the institution that owned the map book. */
const OWNER_OF_MAP_BOOK = /kaartboek(?:[ \t]+[\p{L}\p{N}]+){0,2}[ \t]+van[ \t]+(?:(?:het|de|den)[ \t]+)?$/iu;

/**
 * True when the name that starts at word `first` is the owner of a map book: "Kaart 2 van
 * kaartboek B van het Burgerweeshuis". Such a map shows land that the institution owned, in the
 * polders around the city, not the institution itself.
 */
function isOwnerOfMapBook(text: string, words: Word[], first: number): boolean {
  const start = words[first].start;
  return OWNER_OF_MAP_BOOK.test(text.slice(Math.max(0, start - 60), start));
}

/**
 * True when the name that ends at word `last` goes on with "van" and a name: "Singel van Noord"
 * is a building project, "het Oosteinde van Amsterdam" the east end of the town. "Singel van de
 * Brouwersgracht af" is the street: there no name follows directly.
 */
function goesOnWithVanAndName(text: string, words: Word[], last: number): boolean {
  const van = words[last + 1];
  const name = words[last + 2];
  if (van === undefined || name === undefined || van.norm !== 'van' || !name.capital) return false;
  return /^[ \t\u00a0]+$/.test(text.slice(words[last].end, van.start)) && /^[ \t\u00a0]+$/.test(text.slice(van.end, name.start));
}

/** The years written behind "Stadhuis", when the text gives them: "Stadhuis van Amsterdam (1655-1808)". */
function yearsBehindName(text: string, from: number): { from: number | undefined; to: number } | undefined {
  const m = YEARS_BEHIND_NAME.exec(text.slice(from, from + 60));
  return m ? { from: m[1] === undefined ? undefined : Number(m[1]), to: Number(m[2]) } : undefined;
}

/**
 * Decision D4: which building "Stadhuis" is. Up to 1808 the building on the Dam (now the palace),
 * from 1808 to 1988 the Prinsenhof on the Oudezijds Voorburgwal, after 1988 the building at the
 * Amstel. Years on both sides of a move, or no years: undefined.
 *
 * `showsOwnTime` is false for years that only say when the image was made. An image made up to
 * 1808 can show no other town hall than the one on the Dam. A print or drawing made later shows
 * the old town hall as often as the one of its own day, so it is undefined as well.
 */
function townHallOf(years: { from: number | undefined; to: number | undefined }, buildings: BuildingIndex, showsOwnTime: boolean): FoundBuilding | undefined {
  const { from, to } = years;
  if (to === undefined) return undefined;
  let name: string | undefined;
  if (to <= TOWN_HALL_LEFT_DAM) name = TOWN_HALLS.dam;
  else if (!showsOwnTime) return undefined;
  else if (from !== undefined && from >= TOWN_HALL_LEFT_DAM && to <= TOWN_HALL_LEFT_PRINSENHOF) name = TOWN_HALLS.prinsenhof;
  else if (from !== undefined && from > TOWN_HALL_LEFT_PRINSENHOF) name = TOWN_HALLS.amstel;
  return name === undefined ? undefined : oneBuilding(distinctByUri(buildings.byName(normaliseName(name))));
}

/**
 * `findPlaces`, and also the names that were left out because several streets or buildings
 * carry them: the caller can count what that rule costs.
 */
export function findPlacesWithDoubts(text: string, idx: PlaceLists, when?: number | ImageYears): PlacesFound {
  const words = wordsOf(text);
  const found: PlacesFound = { matches: [], doubtful: [], areas: [] };
  if (words.length === 0) return found;
  const years = yearsOf(when);
  const showsOwnTime = typeof when === 'object' && when !== null ? when.showsOwnTime !== false : true;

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
      if (letters < MIN_LETTERS_ANYWHERE && !shortNameCounts(text, words, first, count, key)) continue;
      if (capitalsTell && !capital) continue;
      if (TOWN_KEYS.has(key)) continue;
      const municipality = MUNICIPALITIES.get(key);
      if (municipality !== undefined) {
        hits.push({ first, count, letters, key, streets: [], buildings: [], noPlace: true, otherTown: municipality.otherTown });
        continue;
      }
      const area = AREA_BY_NAME.get(key);
      if (area !== undefined) {
        hits.push({ first, count, letters, key, streets: [], buildings: [], area });
        continue;
      }
      if (key === TOWN_HALL) {
        hits.push({ first, count, letters, key, streets: [], buildings: [], townHall: true });
        continue;
      }
      const moved = MOVED_BY_NAME.get(key);
      if (moved !== undefined) {
        // The owner of a map book is no place; any other mention is one of the two buildings.
        if (isOwnerOfMapBook(text, words, first)) hits.push({ first, count, letters, key, streets: [], buildings: [], noPlace: true });
        else hits.push({ first, count, letters, key, streets: [], buildings: [], moved });
        continue;
      }
      const carriers = known === null || known.has(key) ? distinctByUri(idx.streets.byName(key)) : [];
      // Not: the person or thing a street is called after, a general word that was once the name
      // of a street, the older place a street took its name from, or the start of a longer name.
      const general = GENERAL_OTHER_NAMES.has(key);
      const partOfLongerName = carriers.length > 0 && goesOnWithVanAndName(text, words, first + count - 1) && numberAfter(text, word.end) === undefined;
      const streets = partOfLongerName
        ? []
        : carriers.filter((s) => !isNameWithoutEnding(key, s) && !(general && normaliseName(s.name) !== key) && !isOlderPlace(s, years.to));
      // A name of the street list is the street; the building list is asked for the other names.
      const mayBeBuilding = carriers.length === 0 && saysBuilding(words, first, count) && !GENERAL_BUILDING_NAMES.has(key);
      const buildings = mayBeBuilding ? distinctByUri(idx.buildings.byName(key)) : [];
      if (streets.length === 0 && buildings.length === 0) continue;
      // The owner of a map book is no place. Its name keeps its words, so that the street inside
      // "Paleis op de Dam" is not read on its own.
      if (buildings.length > 0 && isOwnerOfMapBook(text, words, first)) {
        hits.push({ first, count, letters, key, streets: [], buildings: [], noPlace: true });
        continue;
      }
      // A street name that is the end of the name of a person, or the name of a country, unless a
      // house number says it is an address after all. Buildings are left alone: "de toren van de
      // Westerkerk" is written with capitals often enough.
      const person = streets.length > 0 && capitalsTell && isEndOfPersonName(words, first);
      if ((person || NAMES_OF_COUNTRIES.has(key)) && numberAfter(text, word.end) === undefined) continue;
      hits.push({ first, count, letters, key, streets, buildings });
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

  // A name with another town near it is a street or building of that town, wherever else the
  // text repeats it. Next to Weesp it is the street of Weesp, when the street list has one.
  const towns = townMentions(words, used, capitalsTell);
  for (const hit of kept) {
    if (hit.otherTown) towns.push({ from: hit.first, to: hit.first + hit.count, weesp: false });
  }
  const elsewhere = new Set<string>();
  const inWeesp = new Set<string>();
  if (towns.length > 0) {
    for (const hit of kept) {
      const near = townsNear(towns, hit.first, hit.first + hit.count - 1);
      if (near.length === 0) continue;
      if (near.every((town) => town.weesp) && hit.streets.some(liesInWeesp)) inWeesp.add(hit.key);
      else elsewhere.add(hit.key);
    }
  }

  const byPlace = new Map<string, TextMatch>();
  const doubts = new Set<string>();
  const areas = new Set<string>();
  for (const hit of kept) {
    if (hit.noPlace || elsewhere.has(hit.key)) continue;
    const last = hit.first + hit.count - 1;
    const matched = text.slice(words[hit.first].start, words[last].end);
    if (hit.area) {
      if (!areas.has(hit.area.areaKey)) {
        areas.add(hit.area.areaKey);
        found.areas.push({ areaKey: hit.area.areaKey, areaName: hit.area.areaName, matched, point: [hit.area.point[0], hit.area.point[1]] });
      }
      continue;
    }
    const street = oneStreet(hit.streets, { key: hit.key, year: years.middle, yearTo: years.to, inWeesp: inWeesp.has(hit.key), nameUntil: idx.nameUntil });
    // Years written behind "Stadhuis" are the years of the building itself, whatever the kind of image.
    const behind = hit.townHall ? yearsBehindName(text, words[last].end) : undefined;
    let building: FoundBuilding | undefined;
    if (hit.townHall) building = behind ? townHallOf(behind, idx.buildings, true) : townHallOf(years, idx.buildings, showsOwnTime);
    else if (hit.moved) building = movedBuildingOf(hit.moved, years, idx.buildings, showsOwnTime);
    else building = oneBuilding(hit.buildings);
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
export function findPlaces(text: string, idx: PlaceLists, year?: number | ImageYears): TextMatch[] {
  return findPlacesWithDoubts(text, idx, year).matches;
}
