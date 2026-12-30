/**
 * Gives an image its place on the map (design rules 2 and 4): an address when the record says
 * where exactly, a street when it only says which street, an area when it only says which water,
 * neighbourhood or park, and nothing when it is not clear. When in doubt an image goes to a
 * coarser level or stays off the map; it never goes to a spot that may be wrong.
 *
 * The first of these that applies decides:
 *  1. address points: at most 20 of them, at most 50 m from their centre -> that centre.
 *     A record with more points or points farther apart shows a whole street or is linked
 *     wrongly: it never becomes an address pin and goes on at rule 5. The same goes for a point
 *     that lies far from every linked street (`judgeFarPoint`).
 *  2. a linked street and a title that starts with its name and a house number -> that address,
 *     from the address table nearest in time to the image (`AddressBook.find`).
 *  3. coordinates of the object (not of the camera) inside the Amsterdam box.
 *  4. a linked building, or a Wikidata item that is a listed building or, by its name, a bridge,
 *     gate, church, statue or other structure with coordinates.
 *  5. linked streets -> the street the title names first, half way along its line. A linked
 *     street without a line: the middle of its known addresses, else where Wikidata puts it.
 *  5b. a linked area: a Wikidata item with coordinates that is no structure (a water, a
 *     neighbourhood, an island, a former village, or a name that does not say what it is), or a
 *     park, polder or cemetery of the building list -> that area.
 *  6. no usable link: the text hints, in the order category, place label, title, description.
 *     The first field that names a street or building decides. One place: as in 2, 4 or 5.
 *     Several places that lie together: the first building, else the first street. Several
 *     places apart: not placed. A street without a line is shown as in 5 when a place label
 *     names it, not when only a title or a description does. When no field names a street or
 *     building, or the street it names cannot be shown, the first field that names an area
 *     decides: one area -> that area, two -> not placed.
 *  7. not placed.
 *
 * Before all of these: a title that says the image shows another town keeps the record off the
 * map, whatever it links (`titleNamesOtherTown`).
 *
 * The rules were tightened after an audit of the real output, where a link and the title of a
 * record disagreed and the link had won:
 *  - rule 1: when the title names a linked street, the address point is measured against that
 *    street, not against every linked street; a point far from it gives way to the street;
 *  - rule 4: of several linked buildings and other structures the one the title names counts.
 *    When the title names none and they lie apart, or names one that has no known position, the
 *    record gets no address from its links; a linked street may still show it;
 *  - rule 4: a Wikidata item with a position of its own, far from the listed building that has
 *    its name, is that other building; a building that moved is the old one for an old image;
 *  - rule 4: when the title names a linked street and not the linked building, and the building
 *    lies far from that street, the record goes to the street.
 */
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { loadGeocoder, parseHouseNumber, type Geocoder } from '../geo/addresses.ts';
import { loadBuildings, loadWikidataCoords, type BuildingIndex } from '../geo/buildings.ts';
import {
  GEO_DIRS,
  STREET_FILES,
  TURTLE,
  findRawFile,
  literalsOf,
  loadStreets,
  normaliseName,
  parseStreetYear,
  parseTurtle,
  type GeoDirs,
  type Street,
  type StreetIndex,
} from '../geo/streets.ts';
import { centroid, distanceM, lineMidpoint, spreadM } from '../lib/geo.ts';
import type { ImageRecord, PlaceHint, Placement } from '../schema.ts';
import {
  MOVED_BUILDINGS,
  findPlacesWithDoubts,
  firstMention,
  houseNumberAfterStreet,
  isBuildingName,
  isOlderPlace,
  isOtherTown,
  nameOfKnownArea,
  nearestOnStreet,
  titleNamesOtherTown,
  type AreaMatch,
  type ImageYears,
  type TextMatch,
} from './matcher.ts';

export interface PlaceContext {
  streets: StreetIndex;
  geocoder: Geocoder;
  buildings: BuildingIndex;
  /** Wikidata item (`Q…`) to `[lon, lat]`. */
  wikidataCoords?: Map<string, [number, number]>;
  /**
   * The last year in which a street carried one of its former names (compared form), from the
   * street list. Without it a street that has a name today always goes before a street that
   * once had it (decision D2).
   */
  nameUntil?: (streetUri: string, name: string) => number | undefined;
  /**
   * The address tables, for the rules that need more than one answer per house number
   * (decisions D5, D6, D7 and D9). Without it those rules are not applied: house numbers come
   * from `geocoder` as before, every address point is kept, and a street without a line has no position.
   */
  addresses?: AddressBook;
}

export interface PlaceResult {
  placement?: Placement;
  /** The rule that placed the image, or the reason why it has no place. */
  why: string;
}

/** Coordinates outside this box are not Amsterdam. */
export const AMSTERDAM_BOX = { west: 4.72, east: 5.11, south: 52.27, north: 52.44 } as const;
/** Rule 1: more linked address points than this is a whole street, not an address. */
export const MAX_HISGIS_POINTS = 20;
/** Rule 1: address points farther than this from their centre are not one address. */
export const MAX_HISGIS_SPREAD_M = 50;
/** Rule 6: several places count as one spot when none is farther than this from their centre. */
export const MAX_PLACES_SPREAD_M = 250;

/** The values of `why`. A placed image has one of the first group, an unplaced image one of the second. */
export const WHY = {
  points: 'address points',
  houseNumber: 'linked street and house number',
  coords: 'coordinates',
  building: 'linked building',
  wikidataBuilding: 'wikidata building',
  wikidataCoords: 'wikidata coordinates',
  area: 'linked area',
  wikidataArea: 'wikidata area',
  street: 'linked street',
  streetNotPoints: 'linked street, address points too many or too far apart',
  streetFarPoint: 'linked street, address point far from the street',
  streetFarBuilding: 'linked street, building far from the street in the title',
  text: (field: TextField): string => `text: ${field}`,

  several: 'several places',
  none: 'no place',
  ambiguous: 'ambiguous name',
  noGeometry: 'no geometry',
  otherTown: 'other town',
  outside: 'coordinates outside the area',
  pointsRefused: 'address points too many or too far apart',
} as const;

type Pos = [number, number];
type TextField = Extract<PlaceHint, { type: 'text' }>['field'];
const TEXT_FIELDS: readonly TextField[] = ['category', 'place-label', 'title', 'description'];

// ---------------------------------------------------------------------------------------------
// What the rules need to know besides the street, address and building lists

/**
 * Until which year a street carried each of its former names: street -> compared name -> year.
 * The street list gives a former name an earliest and a latest year in which it ended; the
 * latest is taken, so that a street stays in the race for as long as it may have had the name.
 */
export function nameYearsFromTurtle(turtle: string): Map<string, Map<string, number>> {
  const years = new Map<string, Map<string, number>>();
  for (const subject of parseTurtle(turtle)) {
    for (const value of subject.props.get(TURTLE.schemaName) ?? []) {
      if (!('node' in value)) continue;
      const until = parseStreetYear(literalsOf(value.node.get(TURTLE.latestEnd))[0]) ?? parseStreetYear(literalsOf(value.node.get(TURTLE.earliestEnd))[0]);
      if (until === undefined) continue;
      for (const label of literalsOf(value.node.get(TURTLE.label))) {
        const name = normaliseName(label);
        if (name === '') continue;
        let ofStreet = years.get(subject.iri);
        if (ofStreet === undefined) years.set(subject.iri, (ofStreet = new Map()));
        ofStreet.set(name, Math.max(until, ofStreet.get(name) ?? until));
      }
    }
  }
  return years;
}

// The address tables. `geocoder` answers one question per house number and hides its tables;
// the rules below need all rows of a street, so the same two files of `build:geo` are read here.

/** Historical rows: street -> house number -> `[year of the table, lon, lat]`, oldest first. */
export type HistRows = Record<string, Record<string, [year: number, lon: number, lat: number][]>>;
/** Today's register: register number of the street -> house number -> `[lon, lat]`. */
export type RegisterRows = Record<string, Record<string, [lon: number, lat: number]>>;

/** Decision D7: today's register counts as the table of this year. */
export const REGISTER_YEAR = 2020;
/** Decision D6: a historical row farther than this from the line of its street may be a wrong row. */
export const WRONG_ROW_FROM_LINE_M = 500;
/** Decision D6: such a row is a wrong row when no trusted address of the street lies within this distance. */
export const WRONG_ROW_FROM_ADDRESS_M = 300;
/** Decision D6: a wrong row lies in another street with the same name when that street's line is this near. */
export const NAMESAKE_M = 100;
/** Decision D5: an address point farther than this from every linked street and its addresses is far. */
export const FAR_POINT_M = 300;
/** Decision D5: a street has an address point "in it" when one of its historical rows lies this close. */
export const OWN_STREET_M = 15;
/** A Wikidata item whose own position lies farther than this from the listed building with its name is another building. */
export const NAMESAKE_BUILDING_M = 300;

type Found = { lon: number; lat: number; method: 'housenumber-hist' | 'housenumber-bag'; number: string };

export interface AddressBook {
  /**
   * The position of a house number, from the table nearest in time to `year` that has the
   * number (decision D7), never from a wrong row (decision D6). `number` in the answer is the
   * number as that table has it: "12" when "12a" was asked and only 12 is known.
   */
  find(streetUri: string, number: string, year?: number): Found | undefined;
  /** True when the historical table of `tableYear` has this number of the street in a wrong row. */
  isWrongRow(streetUri: string, number: string, tableYear: number): boolean;
  /** Every position of the street that can be trusted: today's register and the historical rows that are not wrong. */
  trusted(streetUri: string): [number, number][];
  /** The middle of the trusted positions of the street. */
  centre(streetUri: string): [number, number] | undefined;
  /** The streets that have a historical row within `withinM` metres of `p`, the nearest first. */
  streetsAt(p: [number, number], withinM: number): string[];
}

interface BookRow {
  number: string;
  year: number;
  pos: [number, number];
  wrong: boolean;
  /** A wrong row that plainly belongs to another street: the table has nothing to say about this number. */
  elsewhere: boolean;
}
interface BookStreet { rows: Map<string, BookRow[]>; register: Map<string, [number, number]>; trusted: [number, number][] }

function middle(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The address book over the two tables.
 *
 * A wrong row (decision D6) is a historical row that lies more than 500 m from the line of its
 * street and is cut off from the street: no chain of addresses of that street, each within 300 m
 * of the next, leads from it to today's register or to a row near the line. The decision asked
 * for "more than 300 m from every other address of that street", but wrong rows come in groups
 * (the 53 rows that the table of 1876 gives the Middenweg lie together, 4.5 km away), so each
 * has neighbours; the chain is what tells such a group from a quay that was longer once
 * (Oostelijke Handelskade). The rows of a street without a line cannot be judged and are trusted.
 *
 * A wrong row never gives a position. What happens next depends on what the row is:
 *  - it plainly belongs to another street: a street with the same name lies at the row (the
 *    other Middenweg; the Korte Wagenstraat, once called Schapensteeg), or the table is older
 *    than the street (Kenau Simons Hasselaarstraat of 1955 in the table of 1876). Then the table
 *    does not know the number and the next nearest table is asked, down to today's register;
 *  - anything else may be the old course of the street itself, with the numbers of that time
 *    (Zuidelijke Wandelweg 30 in 1943 stood 1.1 km west of today's number 30). Then today's
 *    number may be another house: no table is asked after this one, and the image goes to the
 *    street. Only an image for which another table lies nearer in time gets that table's answer.
 */
export function makeAddressBook(tables: { hist: HistRows; register: RegisterRows }, streets: StreetIndex): AddressBook {
  const cache = new Map<string, BookStreet>();

  const of = (streetUri: string): BookStreet => {
    let known = cache.get(streetUri);
    if (known !== undefined) return known;
    const street = streets.byUri.get(streetUri);
    const register = new Map<string, [number, number]>();
    for (const [number, pos] of Object.entries((street?.bagId !== undefined && tables.register[street.bagId]) || {})) {
      if (isPos(pos)) register.set(number, [pos[0], pos[1]]);
    }
    const rows = new Map<string, BookRow[]>();
    const trusted: [number, number][] = [...register.values()];
    let cutOff: BookRow[] = [];
    for (const [number, entries] of Object.entries(tables.hist[streetUri] ?? {})) {
      const ofNumber: BookRow[] = [];
      for (const entry of entries) {
        if (!Array.isArray(entry) || !Number.isFinite(entry[0]) || !Number.isFinite(entry[1]) || !Number.isFinite(entry[2])) continue;
        const row: BookRow = { number, year: entry[0], pos: [entry[1], entry[2]], wrong: false, elsewhere: false };
        ofNumber.push(row);
        const fromLine = street === undefined ? undefined : nearestOnStreet(street, row.pos)?.distanceM;
        if (fromLine !== undefined && fromLine > WRONG_ROW_FROM_LINE_M) cutOff.push(row);
        else trusted.push(row.pos);
      }
      if (ofNumber.length > 0) rows.set(number, ofNumber);
    }
    // Rows far from the line join the street when a trusted address is near, one after the other.
    for (let joined = true; joined && cutOff.length > 0; ) {
      joined = false;
      const still: BookRow[] = [];
      const nowTrusted: [number, number][] = [];
      for (const row of cutOff) {
        if (trusted.some((t) => distanceM(t[0], t[1], row.pos[0], row.pos[1]) <= WRONG_ROW_FROM_ADDRESS_M)) nowTrusted.push(row.pos);
        else still.push(row);
      }
      if (nowTrusted.length > 0) {
        trusted.push(...nowTrusted);
        joined = true;
      }
      cutOff = still;
    }
    if (cutOff.length > 0 && street !== undefined) {
      // The other streets that carry one of the names of this street.
      const namesakes = new Map<string, Street>();
      for (const name of namesOf(street)) {
        for (const other of streets.byName(normaliseName(name))) {
          if (other.uri !== street.uri) namesakes.set(other.uri, other);
        }
      }
      for (const row of cutOff) {
        row.wrong = true;
        const olderThanStreet = street.since !== undefined && row.year < street.since;
        row.elsewhere = olderThanStreet || [...namesakes.values()].some((other) => (nearestOnStreet(other, row.pos)?.distanceM ?? Number.POSITIVE_INFINITY) <= NAMESAKE_M);
      }
    }
    known = { rows, register, trusted };
    cache.set(streetUri, known);
    return known;
  };

  // Every historical row on a grid, to find the streets that have an address at a point.
  const CELL_LON = 0.001;
  const CELL_LAT = 0.0005;
  let grid: Map<string, { uri: string; lon: number; lat: number }[]> | undefined;
  const cellsAround = (p: [number, number]): string[] => {
    const x = Math.floor(p[0] / CELL_LON);
    const y = Math.floor(p[1] / CELL_LAT);
    const cells: string[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) cells.push(`${x + dx},${y + dy}`);
    return cells;
  };
  const gridOfRows = (): NonNullable<typeof grid> => {
    if (grid !== undefined) return grid;
    grid = new Map();
    for (const [uri, numbers] of Object.entries(tables.hist)) {
      for (const entries of Object.values(numbers)) {
        for (const entry of entries) {
          if (!Number.isFinite(entry[1]) || !Number.isFinite(entry[2])) continue;
          const cell = `${Math.floor(entry[1] / CELL_LON)},${Math.floor(entry[2] / CELL_LAT)}`;
          const list = grid.get(cell);
          if (list) list.push({ uri, lon: entry[1], lat: entry[2] });
          else grid.set(cell, [{ uri, lon: entry[1], lat: entry[2] }]);
        }
      }
    }
    return grid;
  };

  return {
    find(streetUri, number, year) {
      const n = parseHouseNumber(number);
      if (!n) return undefined;
      const keys = n.letter ? [n.digits + n.letter, n.digits] : [n.digits];
      const street = of(streetUri);
      // Every table that has the number, under the number with its letter or without it. A wrong
      // row that belongs to another street is left out: that table does not have the number. Any
      // other wrong row stays in as an answer "not known": it may be the house on the old course
      // of the street, and then no later table may answer in its place.
      const candidates: { year: number; key: number; register: boolean; found?: Found }[] = [];
      keys.forEach((number, key) => {
        for (const row of street.rows.get(number) ?? []) {
          if (!row.wrong) candidates.push({ year: row.year, key, register: false, found: { lon: row.pos[0], lat: row.pos[1], method: 'housenumber-hist', number } });
          else if (!row.elsewhere) candidates.push({ year: row.year, key, register: false });
        }
        const today = street.register.get(number);
        if (today) candidates.push({ year: REGISTER_YEAR, key, register: true, found: { lon: today[0], lat: today[1], method: 'housenumber-bag', number } });
      });
      if (candidates.length === 0) return undefined;
      if (year === undefined || !Number.isFinite(year)) {
        // No year: as before D7. A historical row first (with the letter before without, the
        // latest table before an earlier one), then the register.
        candidates.sort((a, b) => Number(a.register) - Number(b.register) || a.key - b.key || b.year - a.year);
      } else {
        // The table nearest in time, on a tie the earlier one; in one table the number with its letter first.
        candidates.sort((a, b) => Math.abs(a.year - year) - Math.abs(b.year - year) || a.year - b.year || a.key - b.key);
      }
      return candidates[0].found;
    },
    isWrongRow(streetUri, number, tableYear) {
      return (of(streetUri).rows.get(number) ?? []).some((row) => row.year === tableYear && row.wrong);
    },
    trusted(streetUri) {
      return of(streetUri).trusted;
    },
    centre(streetUri) {
      const { trusted } = of(streetUri);
      return trusted.length === 0 ? undefined : [middle(trusted.map((p) => p[0])), middle(trusted.map((p) => p[1]))];
    },
    streetsAt(p, withinM) {
      const rows = gridOfRows();
      const nearest = new Map<string, number>();
      for (const cell of cellsAround(p)) {
        for (const row of rows.get(cell) ?? []) {
          const d = distanceM(p[0], p[1], row.lon, row.lat);
          if (d <= withinM && d < (nearest.get(row.uri) ?? Number.POSITIVE_INFINITY)) nearest.set(row.uri, d);
        }
      }
      return [...nearest].sort((a, b) => a[1] - b[1]).map(([uri]) => uri);
    },
  };
}

/** The address book from the files of `build:geo`. */
export async function loadAddressBook(streets: StreetIndex, dirs: GeoDirs = GEO_DIRS): Promise<AddressBook> {
  const read = async <T>(name: string): Promise<T> => {
    const path = join(dirs.work, name);
    try {
      return JSON.parse(await fsp.readFile(path, 'utf8')) as T;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      throw new Error(`${path} is missing: run "npm run pipeline -- build:geo" first`);
    }
  };
  return makeAddressBook({ hist: await read<HistRows>('hist-addresses.json'), register: await read<RegisterRows>('bag-numbers.json') }, streets);
}

/** `nameYearsFromTurtle` of the downloaded street list; empty when that file is not there. */
export async function loadNameYears(dirs: GeoDirs = GEO_DIRS): Promise<Map<string, Map<string, number>>> {
  const path = findRawFile(STREET_FILES.ttl, dirs);
  return path === undefined ? new Map() : nameYearsFromTurtle(await fsp.readFile(path, 'utf8'));
}

/**
 * Everything `placeRecord` needs, from the files of `build:geo` and the downloaded street list.
 * Use this instead of the single loaders: a context without the extras still places images, but
 * with the careful fall-backs of the rules.
 */
export async function loadPlaceContext(dirs: GeoDirs = GEO_DIRS): Promise<PlaceContext> {
  const streets = await loadStreets(dirs);
  const nameYears = await loadNameYears(dirs);
  return {
    streets,
    geocoder: await loadGeocoder(streets, dirs),
    buildings: await loadBuildings(dirs),
    wikidataCoords: await loadWikidataCoords(dirs),
    nameUntil: (streetUri, name) => nameYears.get(streetUri)?.get(name),
    addresses: await loadAddressBook(streets, dirs),
  };
}

// ---------------------------------------------------------------------------------------------
// Small helpers

const round7 = (v: number): number => Math.round(v * 1e7) / 1e7;
const round1 = (v: number): number => Math.round(v * 10) / 10;

function isPos(p: unknown): p is Pos {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

function inBox(lon: number, lat: number): boolean {
  return lon >= AMSTERDAM_BOX.west && lon <= AMSTERDAM_BOX.east && lat >= AMSTERDAM_BOX.south && lat <= AMSTERDAM_BOX.north;
}

/** The year used to choose between streets with one name and between address tables. */
function middleYear(r: ImageRecord): number | undefined {
  if (r.yearFrom !== undefined && r.yearTo !== undefined) return Math.round((r.yearFrom + r.yearTo) / 2);
  return r.yearFrom ?? r.yearTo;
}

/**
 * A point on the street to show it by: half way along its longest line, or its point. A street
 * that the street list knows without either (decision D9) has a rough position: the middle of
 * its known addresses, else the position that Wikidata gives the street.
 *
 * `rough` is false to leave that second kind of position out: only a line or a point counts then.
 * The text rule asks so for a street that only a title or a description names (see there).
 */
function streetPosition(street: Street, ctx: PlaceContext, rough = true): Pos | undefined {
  const lines = (street.lines ?? []).filter((line) => line.length > 0);
  if (lines.length > 0) return lineMidpoint(lines);
  if (isPos(street.point)) return [street.point[0], street.point[1]];
  if (!rough) return undefined;
  const centre = ctx.addresses?.centre(street.uri);
  if (isPos(centre) && inBox(centre[0], centre[1])) return centre;
  const qid = qidOf(street.wikidata);
  const listed = qid === undefined ? undefined : ctx.wikidataCoords?.get(qid);
  return isPos(listed) && inBox(listed[0], listed[1]) ? [listed[0], listed[1]] : undefined;
}

function namesOf(street: Street): string[] {
  return [street.name, ...(street.altNames ?? [])];
}

function qidOf(value: string | undefined): string | undefined {
  return value === undefined ? undefined : /Q\d+/i.exec(value)?.[0].toUpperCase();
}

function distinct(uris: (string | undefined)[]): string[] {
  return [...new Set(uris.filter((uri): uri is string => uri !== undefined))];
}

function address(method: Placement['method'], p: Pos, streetUris: string[], extra: Partial<Placement> = {}): Placement {
  return { precision: 'address', method, lon: round7(p[0]), lat: round7(p[1]), streetUris, ...extra };
}

function onStreet(p: Pos, streetUris: string[]): Placement {
  return { precision: 'street', method: 'street', lon: round7(p[0]), lat: round7(p[1]), streetUris };
}

/** A water, neighbourhood or other area: the image belongs there, not at one address or street (decision D1). */
function inArea(p: Pos, areaKey: string, areaName: string, streetUris: string[]): Placement {
  return { precision: 'area', method: 'area', lon: round7(p[0]), lat: round7(p[1]), streetUris, areaKey, areaName };
}

/**
 * The position of a house number. With the address tables: from the table nearest in time, never
 * from a wrong row (decisions D6 and D7). Without them the geocoder is asked for the number as
 * written, then with a capital letter, then without the letter.
 */
function geocode(ctx: PlaceContext, streetUri: string, number: string, year: number | undefined): Found | undefined {
  if (ctx.addresses) return ctx.addresses.find(streetUri, number, year);
  const geocoder = ctx.geocoder;
  const digits = /^\d+/.exec(number)?.[0];
  const tries = digits !== undefined && digits !== number ? [number, number.toUpperCase(), digits] : [number];
  for (const tried of new Set(tries)) {
    const found = geocoder.byStreetNumber(streetUri, tried, year);
    if (found && Number.isFinite(found.lon) && Number.isFinite(found.lat)) return { ...found, number: tried };
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Links

const streetsByItem = new WeakMap<StreetIndex, Map<string, Street[]>>();

/** The street of the list that carries this Wikidata item; of several, the first that existed in `year`. */
function streetOfItem(streets: StreetIndex, qid: string, year: number | undefined): Street | undefined {
  let byItem = streetsByItem.get(streets);
  if (byItem === undefined) {
    byItem = new Map();
    for (const s of streets.all ?? []) {
      const item = qidOf(s.wikidata);
      if (item === undefined) continue;
      const list = byItem.get(item);
      if (list) list.push(s);
      else byItem.set(item, [s]);
    }
    streetsByItem.set(streets, byItem);
  }
  const carriers = byItem.get(qid);
  if (carriers === undefined) return undefined;
  const then = year === undefined ? undefined : carriers.find((s) => (s.since === undefined || year >= s.since) && (s.until === undefined || year <= s.until));
  return then ?? carriers[0];
}

/**
 * Every street of the list that the record is linked to, by its address or by a Wikidata item,
 * once, in the order of the links. A link to a street that took the name of an older place is
 * not followed for an image from before that street (`lastYear` is the last year of the image).
 */
function linkedStreets(hints: PlaceHint[], ctx: PlaceContext, year: number | undefined, lastYear: number | undefined): Street[] {
  const linked: Street[] = [];
  const seen = new Set<string>();
  for (const hint of hints) {
    let street: Street | undefined;
    if (hint.type === 'adamlink-street') {
      street = ctx.streets.byUri.get(hint.uri);
    } else if (hint.type === 'wikidata') {
      const qid = qidOf(hint.qid);
      if (qid !== undefined) street = streetOfItem(ctx.streets, qid, year);
    }
    if (street !== undefined && isOlderPlace(street, lastYear)) continue;
    if (street === undefined || seen.has(street.uri)) continue;
    seen.add(street.uri);
    linked.push(street);
  }
  return linked;
}

/**
 * The same streets with the primary street first: the one whose name comes first in the title,
 * else the first link. A street without geometry cannot show the image, so the next one that
 * has geometry takes its place.
 */
function primaryFirst(linked: Street[], title: string, ctx: PlaceContext): Street[] {
  if (linked.length < 2) return linked;
  const ranked = linked
    .map((street, link) => ({ street, link, mention: firstMention(title, namesOf(street)) }))
    .sort((a, b) => {
      if (a.mention && b.mention) return a.mention.at - b.mention.at || b.mention.letters - a.mention.letters || a.link - b.link;
      if (a.mention) return -1;
      if (b.mention) return 1;
      return a.link - b.link;
    });
  const primary = (ranked.find((r) => streetPosition(r.street, ctx) !== undefined) ?? ranked[0]).street;
  return [primary, ...linked.filter((s) => s !== primary)];
}

// A water that runs on for kilometres beyond the street that has its name. "Amstel" in a title
// is the river as often as the street, so it does not say how near a point or building must be.
const WATERS_LONGER_THAN_THEIR_STREET: ReadonlySet<string> = new Set(['Amstel'].map((name) => normaliseName(name)));

/**
 * The linked streets that the title names, for the question how near a point or building must
 * lie. None when one of them is such a water: the title then does not narrow the place down.
 */
function namedInTitle(linked: Street[], title: string): Street[] {
  const named = linked.filter((street) => firstMention(title, namesOf(street)) !== undefined);
  return named.some((street) => WATERS_LONGER_THAN_THEIR_STREET.has(normaliseName(street.name))) ? [] : named;
}

/**
 * Decision D5: is the address point of a record to be believed when it lies far from every
 * street the record is linked to? "Far" is more than 300 m from the line of each linked street
 * and from every trusted address of those streets.
 *
 * When the title names one or more of the linked streets, only those count: the archive also
 * links the street the photographer stood in and the building in the background, and gives the
 * point of that one ("Overhoeks", with a point at the harbour building across the water).
 *  - 'keep': the point is not far, or it cannot be judged (no address tables, no linked street,
 *    or a linked street of which neither a line nor an address is known);
 *  - a street: the point is far, but it lies in this other street and the title or description
 *    names that street. The point is right and the link is wrong: the record goes to this street;
 *  - 'drop': every other far point. Also when the title names the street the point lies in but
 *    that street has the same name as a linked street: then the point belongs to a namesake
 *    elsewhere (the tables of 1876 and 1909 mix up the streets called Middenweg).
 */
function judgeFarPoint(p: Pos, linked: Street[], title: string, hints: PlaceHint[], ctx: PlaceContext): 'keep' | 'drop' | Street {
  const book = ctx.addresses;
  if (book === undefined || linked.length === 0) return 'keep';
  const inTitle = namedInTitle(linked, title);
  for (const street of inTitle.length > 0 ? inTitle : linked) {
    const fromLine = nearestOnStreet(street, p)?.distanceM;
    const trusted = book.trusted(street.uri);
    if (fromLine === undefined && trusted.length === 0) return 'keep';
    if (fromLine !== undefined && fromLine <= FAR_POINT_M) return 'keep';
    if (trusted.some((t) => distanceM(p[0], p[1], t[0], t[1]) <= FAR_POINT_M)) return 'keep';
  }
  const own: Street[] = [];
  for (const uri of book.streetsAt(p, OWN_STREET_M)) {
    const street = ctx.streets.byUri.get(uri);
    if (street) own.push(street);
  }
  const linkedNames = new Set(linked.map((s) => normaliseName(s.name)));
  const namesake = own.some((s) => linked.includes(s) || namesOf(s).some((name) => linkedNames.has(normaliseName(name))));
  if (namesake) return 'drop';
  const texts = [];
  for (const hint of hints) {
    if (hint.type === 'text' && (hint.field === 'title' || hint.field === 'description') && typeof hint.text === 'string') texts.push(hint.text);
  }
  for (const street of own) {
    const names = namesOf(street).filter((name) => normaliseName(name).replace(/ /g, '').length >= 4);
    if (texts.some((t) => firstMention(t, names) !== undefined)) return street;
  }
  return 'drop';
}

// What a position from Wikidata or from the building list stands for (decision D8). The lists do
// not say what kind of thing an entry is, so the name has to: a word that ends on one of these
// is something built, with one spot on the map.
const STRUCTURE_WORD = new RegExp(
  '(?:' +
    [
      'brug', 'sluis', 'poort', 'poortje', 'kerk', 'kerkje', 'kapel', 'basiliek', 'kathedraal', 'klooster', 'synagoge',
      'moskee', 'toren', 'molen', 'huis', 'huys', 'huisje', 'hofje', 'station', 'monument', 'standbeeld', 'fontein',
      'schouwburg', 'theater', 'bioscoop', 'museum', 'hotel', 'herberg', 'logement', 'doelen', 'beurs', 'waag',
      'kazerne', 'fabriek', 'gesticht', 'school', 'lyceum', 'academie', 'universiteit', 'paleis', 'kasteel', 'fort',
      'bunker', 'magazijn', 'lijnbaan', 'kiosk', 'bank', 'stadion', 'gebouw', 'kantoor', 'paviljoen', 'bad', 'hal',
      'dome', 'kliniek', 'gemaal',
    ].join('|') +
    ')$',
);
/** The last word of an entry of the building list that is no building after all. */
const AREA_WORD = /(?:park|plantsoen|polder|begraafplaats|kerkhof|tuin|bos)$/;

/**
 * True when the name says the place is something built: a building, bridge, gate, church,
 * statue or other structure ("Blauwbrug", "Basiliek van de Heilige Nicolaas", "Vondelmonument").
 * False for every other name: a water, a neighbourhood, a park, and also a name that does not
 * say what it is ("Artis", "De Liefde").
 */
export function isStructureName(name: string): boolean {
  return normaliseName(name)
    .split(' ')
    .some((word) => STRUCTURE_WORD.test(word));
}

/**
 * True for an entry of the building list that is a park, a polder or a cemetery: "Gijsbrecht van
 * Aemstelpark", "Nieuwe Oosterbegraafplaats". The list holds buildings, so every other entry is
 * one, whatever its name ("Metrostation Weesperplein", "Stadion De Meer").
 */
export function isAreaOfBuildingList(name: string): boolean {
  const words = normaliseName(name).split(' ');
  return AREA_WORD.test(words[words.length - 1]) && !isStructureName(name);
}

/**
 * The listed building that a Wikidata item stands for: the building that the list ties to the
 * item, else the building that carries the name the hint gives the item.
 *
 * `own` is the position the table of Wikidata positions gives the item itself. When the one
 * building with the item's name lies far from it, the item is another building with that name
 * (the old Burgerweeshuis in the Kalverstraat, not the one of 1960 at the IJsbaanpad; the
 * medieval Onze Lieve Vrouwe Gasthuis, not today's hospital): no listed building then, and the
 * caller uses the item's own position.
 */
function buildingOfItem(qid: string, label: string | undefined, buildings: BuildingIndex, own?: Pos): { uri: string; point: Pos } | undefined {
  const tied = buildings.byWikidata?.(qid);
  if (tied && isPos(tied.point)) return tied;
  if (label === undefined) return undefined;
  const named = buildings.byName(normaliseName(label)).filter((b) => isPos(b.point));
  for (const b of named) {
    if (qidOf(buildings.adamlinkBuilding(b.uri)?.wikidata) === qid) return b;
  }
  // The name alone is enough only when it is the name of a building and of nothing else
  // ("Holland" is a warehouse in the list and a region in the hint), one building has it,
  // and the list ties that building to no other item.
  if (!isBuildingName(label)) return undefined;
  if (named.length !== 1 || buildings.adamlinkBuilding(named[0].uri)?.wikidata !== undefined) return undefined;
  if (own !== undefined && distanceM(own[0], own[1], named[0].point[0], named[0].point[1]) > NAMESAKE_BUILDING_M) return undefined;
  return named[0];
}

/**
 * Areas whose marker is set by hand, by Wikidata item. The table of positions gives a river one
 * point for its whole length; for the Amstel (Q185405) that point lies about 9.5 km south of the
 * Dam, outside the city, while the images show the river in town. The marker stands in the middle
 * of the river at the Magere Brug: half way between the east end of the Kerkstraat and the west
 * end of the Nieuwe Kerkstraat in the street list.
 */
export const AREA_POINTS: ReadonlyMap<string, Pos> = new Map<string, Pos>([['Q185405', [4.90234, 52.36358]]]);

interface LinkedAddress {
  point: Pos;
  method: 'building' | 'coords';
  why: string;
  /** True when the title names this building or structure. */
  inTitle: boolean;
}
interface LinkedArea { point: Pos; areaKey: string; areaName: string; why: string }
/** Why the linked buildings and structures of a record give no address, when they are there but cannot be used. */
type NoAddress = 'apart' | 'no position';

/** How far `p` lies from the street: from its line and from its trusted addresses. Undefined when neither is known. */
function distanceToStreet(p: Pos, street: Street, ctx: PlaceContext): number | undefined {
  let nearest = nearestOnStreet(street, p)?.distanceM;
  for (const t of ctx.addresses?.trusted(street.uri) ?? []) {
    const d = distanceM(p[0], p[1], t[0], t[1]);
    if (nearest === undefined || d < nearest) nearest = d;
  }
  return nearest;
}

/**
 * The listed building to use for a link to a building that moved (`MOVED_BUILDINGS`): the old
 * building when the image is from before the new one and no linked street lies at the new
 * building (a photo of the IJsbaanpad of 1940 is linked to the orphanage that was built there later).
 */
function beforeTheMove(uri: string, point: Pos, streets: Street[], lastYear: number | undefined, ctx: PlaceContext): Pos | undefined {
  if (lastYear === undefined) return undefined;
  for (const moved of MOVED_BUILDINGS) {
    if (lastYear > moved.lastYearThere) continue;
    if (!ctx.buildings.byName(normaliseName(moved.now)).some((b) => b.uri === uri)) continue;
    if (streets.some((street) => (distanceToStreet(point, street, ctx) ?? Number.POSITIVE_INFINITY) <= FAR_POINT_M)) return undefined;
    const old = ctx.buildings.byName(normaliseName(moved.before)).find((b) => isPos(b.point));
    return old?.point;
  }
  return undefined;
}

/**
 * Rule 4 and decision D8: what the linked buildings and Wikidata items of a record say. A
 * structure gives an address, anything else an area; the caller uses the area only when the
 * record has no address and no street.
 *
 * Of several structures the one the title names first counts. When the title names none, the
 * first link counts as long as they all lie together (within 250 m of their middle); apart, the
 * record shows several places and gets no address (`noAddress: 'apart'`). When the title names
 * a linked item that has no known position, the image is of that item and not of the others
 * (`noAddress: 'no position'`): "Gezicht op het Willige Rasphuis" is not at the Oosterkerk.
 */
function linkedPlaces(
  hints: PlaceHint[],
  title: string,
  streets: Street[],
  ctx: PlaceContext,
  lastYear: number | undefined,
): { address?: LinkedAddress; area?: LinkedArea; noAddress?: NoAddress } {
  let area: LinkedArea | undefined;
  const structures: { point: Pos; method: 'building' | 'coords'; why: string; names: string[] }[] = [];
  /** Names of linked items of which nothing is known but the name. */
  const withoutPosition: string[] = [];

  // Linked entries of the building list.
  for (const hint of hints) {
    if (hint.type !== 'adamlink-building') continue;
    const b = ctx.buildings.adamlinkBuilding(hint.uri);
    if (b === undefined || !isPos(b.point)) continue;
    if (isAreaOfBuildingList(b.name)) {
      area ??= { point: b.point, areaKey: hint.uri, areaName: b.name, why: WHY.area };
      continue;
    }
    structures.push({ point: beforeTheMove(hint.uri, b.point, streets, lastYear, ctx) ?? b.point, method: 'building', why: WHY.building, names: [b.name] });
  }

  // Wikidata items that are not one of the linked streets: listed buildings first, then the others by their coordinates.
  const items: { qid: string; label?: string }[] = [];
  for (const hint of hints) {
    if (hint.type !== 'wikidata') continue;
    const qid = qidOf(hint.qid);
    if (qid === undefined || streets.some((s) => qidOf(s.wikidata) === qid)) continue;
    items.push({ qid, label: typeof hint.label === 'string' && hint.label.trim() !== '' ? hint.label.trim() : undefined });
  }
  const unlisted: typeof items = [];
  for (const item of items) {
    const own = ctx.wikidataCoords?.get(item.qid);
    const listed = buildingOfItem(item.qid, item.label, ctx.buildings, isPos(own) && inBox(own[0], own[1]) ? own : undefined);
    if (listed === undefined) {
      unlisted.push(item);
      continue;
    }
    const name = ctx.buildings.adamlinkBuilding(listed.uri)?.name ?? item.label ?? '';
    if (isAreaOfBuildingList(name)) area ??= { point: listed.point, areaKey: listed.uri, areaName: name, why: WHY.wikidataArea };
    else structures.push({ point: listed.point, method: 'building', why: WHY.wikidataBuilding, names: item.label === undefined ? [name] : [name, item.label] });
  }
  for (const item of unlisted) {
    const areaKey = `wd:${item.qid}`;
    const byHand = AREA_POINTS.get(item.qid);
    if (byHand !== undefined) {
      area ??= { point: byHand, areaKey, areaName: nameOfKnownArea(areaKey) ?? item.label ?? item.qid, why: WHY.wikidataArea };
      continue;
    }
    const point = ctx.wikidataCoords?.get(item.qid);
    if (!isPos(point) || !inBox(point[0], point[1])) {
      if (item.label !== undefined && isStructureName(item.label)) withoutPosition.push(item.label);
      continue;
    }
    // Only a name that says "something built" makes an address; a water, a neighbourhood and
    // an item without a telling name are an area.
    if (item.label !== undefined && isStructureName(item.label)) structures.push({ point, method: 'coords', why: WHY.wikidataCoords, names: [item.label] });
    else area ??= { point, areaKey, areaName: nameOfKnownArea(areaKey) ?? item.label ?? item.qid, why: WHY.wikidataArea };
  }
  if (structures.length === 0) return { area };

  // The one the title names first; a linked item without a position that the title names before it wins.
  let named: { at: number; structure: (typeof structures)[number] } | undefined;
  for (const structure of structures) {
    const at = firstMention(title, structure.names)?.at;
    if (at !== undefined && (named === undefined || at < named.at)) named = { at, structure };
  }
  const lost = firstMention(title, withoutPosition)?.at;
  if (lost !== undefined && (named === undefined || lost < named.at)) return { area, noAddress: 'no position' };
  if (named === undefined && structures.length > 1 && spreadM(structures.map((structure) => structure.point)) > MAX_PLACES_SPREAD_M) return { area, noAddress: 'apart' };
  const { point, method, why } = (named?.structure ?? structures[0]);
  return { address: { point, method, why, inTitle: named !== undefined }, area };
}

// ---------------------------------------------------------------------------------------------
// Text

/** A place named in the text, with what is known about where it is. */
interface Spot {
  match: TextMatch;
  street?: Street;
  /** The house number after the street name, when the geocoder knows it. */
  numbered?: Found;
  buildingPoint?: Pos;
  /** The house or the building: a position that does not depend on the other places. */
  fixed?: Pos;
}

function pointOfBuilding(match: TextMatch, buildings: BuildingIndex): Pos | undefined {
  if (match.buildingUri === undefined) return undefined;
  const listed = buildings.adamlinkBuilding(match.buildingUri)?.point;
  if (isPos(listed)) return listed;
  const named = buildings.byName(normaliseName(match.matched)).find((b) => b.uri === match.buildingUri)?.point;
  return isPos(named) ? named : undefined;
}

/**
 * A place label that is a term of a thesaurus, not a name somebody wrote for this image:
 * "Amsterdam - straten [TOPTERM]", "Amsterdam topografie [topterm]", "Amsterdam (Netherlands)".
 * Such a term is never read as the name of a street or building (decision D10).
 */
const THESAURUS_TERM = /\[topterm\]|\(netherlands\)/i;

export function isThesaurusTerm(label: string): boolean {
  return THESAURUS_TERM.test(label);
}

/** The places that the hints of one field name, each once, and the names that could not be told apart. */
function placesOfField(
  hints: PlaceHint[],
  field: TextField,
  ctx: PlaceContext,
  years: ImageYears,
): { matches: TextMatch[]; areas: AreaMatch[]; doubt: boolean } {
  const matches: TextMatch[] = [];
  const areas: AreaMatch[] = [];
  let doubt = false;
  for (const hint of hints) {
    if (hint.type !== 'text' || hint.field !== field || typeof hint.text !== 'string') continue;
    const found = findPlacesWithDoubts(hint.text, ctx, years);
    for (const area of found.areas) {
      if (!areas.some((a) => a.areaKey === area.areaKey)) areas.push(area);
    }
    // A term of a thesaurus may say which area, never which street or building.
    if (field === 'place-label' && isThesaurusTerm(hint.text)) continue;
    if (found.doubtful.length > 0) doubt = true;
    for (const match of found.matches) {
      // A park or a cemetery of the building list is an area, not an address (decision D8).
      const listed = match.buildingUri === undefined ? undefined : ctx.buildings.adamlinkBuilding(match.buildingUri);
      if (match.buildingUri !== undefined && listed !== undefined && isAreaOfBuildingList(listed.name)) {
        if (!areas.some((a) => a.areaKey === match.buildingUri)) {
          areas.push({ areaKey: match.buildingUri, areaName: listed.name, matched: match.matched, point: isPos(listed.point) ? listed.point : undefined });
        }
        continue;
      }
      const earlier = matches.find(
        (m) => (match.streetUri !== undefined && m.streetUri === match.streetUri) || (match.buildingUri !== undefined && m.buildingUri === match.buildingUri),
      );
      if (earlier === undefined) matches.push({ ...match });
      else if (earlier.houseNumber === undefined && match.houseNumber !== undefined && earlier.streetUri === match.streetUri) earlier.houseNumber = match.houseNumber;
    }
  }
  return { matches, areas, doubt };
}

/** The position of an area named in the text: the one set by hand, else where the table of Wikidata positions puts it, else its own point. */
function pointOfArea(area: AreaMatch, ctx: PlaceContext): Pos | undefined {
  const qid = area.areaKey.startsWith('wd:') ? qidOf(area.areaKey) : undefined;
  const byHand = qid === undefined ? undefined : AREA_POINTS.get(qid);
  if (byHand !== undefined) return [byHand[0], byHand[1]];
  const listed = qid === undefined ? undefined : ctx.wikidataCoords?.get(qid);
  if (isPos(listed) && inBox(listed[0], listed[1])) return [listed[0], listed[1]];
  return isPos(area.point) ? [area.point[0], area.point[1]] : undefined;
}

/**
 * Rule 6 for the places of one field. `mayBeAddress` is false for a record whose address points
 * were refused: then only streets count.
 */
function placeFromText(matches: TextMatch[], field: TextField, linked: Street[], ctx: PlaceContext, year: number | undefined, mayBeAddress: boolean): PlaceResult {
  const spots: Spot[] = matches.map((match) => {
    const street = match.streetUri === undefined ? undefined : ctx.streets.byUri.get(match.streetUri);
    const numbered = mayBeAddress && street && match.houseNumber !== undefined ? geocode(ctx, street.uri, match.houseNumber, year) : undefined;
    const buildingPoint = mayBeAddress ? pointOfBuilding(match, ctx.buildings) : undefined;
    return { match, street, numbered, buildingPoint, fixed: numbered ? [numbered.lon, numbered.lat] : buildingPoint };
  });

  // A street without a line (decision D9) has only a rough position: the middle of its addresses,
  // or the position that Wikidata gives it. The image is shown there when the record links the
  // street or a place label names it: there the source itself says what the image is about. A
  // title or a description is not enough, as before the decision: the entries without a line are
  // often no streets but estates and polders, and their names are words of other things too
  // ("Searching for Utopia", "omroep Eldorado"). The rough position still serves to measure
  // whether the places of a caption lie together.
  const saysThePlace = field === 'place-label';
  const positionOf = (street: Street): Pos | undefined => streetPosition(street, ctx, saysThePlace || linked.includes(street));
  const roughPositionOf = (street: Street): Pos | undefined => streetPosition(street, ctx);
  const canBeShown = (spot: Spot): boolean => spot.fixed !== undefined || (spot.street !== undefined && positionOf(spot.street) !== undefined);

  let chosen = spots[0];
  if (spots.length > 1) {
    // Do they lie together? A house or a building has its own position; a street is measured
    // where it comes nearest to those, or half way along its line when the text names only streets.
    const anchors = spots.filter((s) => s.fixed !== undefined).map((s) => s.fixed!);
    const anchor = anchors.length > 0 ? centroid(anchors) : undefined;
    const positions: Pos[] = [];
    for (const spot of spots) {
      const position = spot.fixed ?? (spot.street === undefined ? undefined : anchor ? (nearestOnStreet(spot.street, anchor)?.point ?? roughPositionOf(spot.street)) : roughPositionOf(spot.street));
      if (position === undefined) return { why: WHY.several }; // one of them has no known position: cannot tell
      positions.push(position);
    }
    if (spreadM(positions) > MAX_PLACES_SPREAD_M) return { why: WHY.several };
    // They lie together: a building first, else the first place named that the image can be shown at.
    chosen = spots.find((s) => s.buildingPoint !== undefined) ?? spots.find(canBeShown) ?? spots[0];
  }

  const streetUris = distinct([chosen.street?.uri, ...spots.map((s) => s.street?.uri), ...linked.map((s) => s.uri)]);
  const why = WHY.text(field);
  if (chosen.numbered) {
    return { placement: address(chosen.numbered.method, [chosen.numbered.lon, chosen.numbered.lat], streetUris, { houseNumber: chosen.numbered.number }), why };
  }
  if (chosen.buildingPoint) return { placement: address('building', chosen.buildingPoint, streetUris), why };
  const position = chosen.street ? positionOf(chosen.street) : undefined;
  if (position) return { placement: onStreet(position, streetUris), why };
  return { why: WHY.noGeometry };
}

// ---------------------------------------------------------------------------------------------

/**
 * Design rule 2 for one street: the house number that follows the name of the street at the
 * start of the title. Not when the title starts with an old name of this street that another
 * street has as its name today, and a place label of the record names that other street: then
 * the number is a house in that street ("Zandstraat 2 - 28" on a record linked to the
 * Zanddwarsstraat, once called Zandstraat too).
 */
function numberInTitle(title: string, street: Street, hints: PlaceHint[], ctx: PlaceContext): string | undefined {
  const number = houseNumberAfterStreet(title, street);
  if (number === undefined) return undefined;
  if (houseNumberAfterStreet(title, { ...street, altNames: [] }) !== undefined) return number;
  for (const other of street.altNames ?? []) {
    if (houseNumberAfterStreet(title, { ...street, name: other, altNames: [] }) === undefined) continue;
    const key = normaliseName(other);
    const hasItToday = ctx.streets.byName(key).some((s) => s.uri !== street.uri && normaliseName(s.name) === key);
    if (hasItToday && hints.some((h) => h.type === 'text' && h.field === 'place-label' && typeof h.text === 'string' && normaliseName(h.text) === key)) return undefined;
  }
  return number;
}

// "Kaart 2 van kaartboek B van het Burgerweeshuis met drie kavels gelegen ...": a sheet of the
// map books of the city orphanage. Its land lay in polders and villages across Holland and
// Utrecht. The map books of the city and of the hospitals show plots in the city: those are read.
const MAP_BOOK_SHEET = /(?<![\p{L}])kaartboek(?:\s+[\p{L}\p{N}]+)?\s+van\s+het\s+Burgerweeshuis(?![\p{L}])/iu;

/** The place of one image, or the reason why it has none. */
export function placeRecord(r: ImageRecord, ctx: PlaceContext): PlaceResult {
  const hints = r.placeHints ?? [];
  const title = r.title ?? '';
  const year = middleYear(r);
  const lastYear = r.yearTo ?? r.yearFrom;

  // A title that says the image shows another town: no link and no name can place it in Amsterdam.
  if (titleNamesOtherTown(title)) return { why: WHY.otherTown };

  const linked = primaryFirst(linkedStreets(hints, ctx, year, lastYear), title, ctx);
  const streetUris = linked.map((s) => s.uri);

  // 1. Address points.
  let mayBeAddress = true;
  let farPoint = false;
  const pointUris = distinct(hints.map((h) => (h.type === 'hisgis-point' ? h.uri : undefined)));
  if (pointUris.length > 0) {
    const points = pointUris.map((uri) => ctx.geocoder.hisgisPoint(uri)).filter(isPos);
    if (points.length > 0) {
      const spread = spreadM(points);
      if (pointUris.length <= MAX_HISGIS_POINTS && spread <= MAX_HISGIS_SPREAD_M) {
        const centre = centroid(points);
        const verdict = judgeFarPoint(centre, linked, title, hints, ctx);
        if (verdict !== 'drop') {
          const uris = verdict === 'keep' ? streetUris : [verdict.uri];
          return { placement: address('hisgis', centre, uris, { pointCount: pointUris.length, spreadM: round1(spread) }), why: WHY.points };
        }
        farPoint = true;
      }
      mayBeAddress = false;
    }
  }

  let outsideBox = false;
  let farBuilding = false;
  const places = linkedPlaces(hints, title, linked, ctx, lastYear);
  if (mayBeAddress) {
    // 2. A linked street and its house number at the start of the title.
    for (const street of linked) {
      const number = numberInTitle(title, street, hints, ctx);
      if (number === undefined) continue;
      const found = geocode(ctx, street.uri, number, year);
      if (found === undefined) continue;
      const uris = [street.uri, ...streetUris.filter((uri) => uri !== street.uri)];
      return { placement: address(found.method, [found.lon, found.lat], uris, { houseNumber: found.number }), why: WHY.houseNumber };
    }

    // 3. Coordinates of the object.
    for (const hint of hints) {
      if (hint.type !== 'coords' || hint.of === 'camera' || !Number.isFinite(hint.lon) || !Number.isFinite(hint.lat)) continue;
      if (inBox(hint.lon, hint.lat)) return { placement: address('coords', [hint.lon, hint.lat], streetUris), why: WHY.coords };
      outsideBox = true;
    }

    // 4. A building or another structure. Not when the title names a linked street and not the
    // building, and the building lies far from that street: then the title and the street agree
    // and the building is something else in the picture, or another building with that name.
    if (places.address) {
      const spot = places.address;
      const inTitle = namedInTitle(linked, title);
      farBuilding =
        !spot.inTitle &&
        inTitle.includes(linked[0]) &&
        inTitle.every((street) => (distanceToStreet(spot.point, street, ctx) ?? 0) > FAR_POINT_M);
      if (!farBuilding) return { placement: address(spot.method, spot.point, streetUris), why: spot.why };
    }
  }

  // 5. Linked streets.
  if (linked.length > 0) {
    const position = streetPosition(linked[0], ctx);
    if (position) {
      const why = !mayBeAddress ? (farPoint ? WHY.streetFarPoint : WHY.streetNotPoints) : farBuilding ? WHY.streetFarBuilding : WHY.street;
      return { placement: onStreet(position, streetUris), why };
    }
    // Every linked "street" is the name of another town (the street list has a Diemen): the record is of that town.
    if (linked.every((street) => isOtherTown(street.name))) return { why: WHY.otherTown };
  }

  // The object lies outside Amsterdam: a street name in its caption is a street somewhere else.
  if (outsideBox) return { why: WHY.outside };

  // The record links several structures and none of them is the place of the image. Its area
  // link is then one of several places too, and its place labels repeat the links: neither is used.
  const linksRefused = mayBeAddress && places.noAddress !== undefined;

  // 5b. A linked water, neighbourhood, park or other area.
  if (places.area && !linksRefused) return { placement: inArea(places.area.point, places.area.areaKey, places.area.areaName, streetUris), why: places.area.why };

  // 6. Text. A record whose place label is another town is about that town.
  let doubt = false;
  // A sheet of a map book of the orphanage shows land in polders and other places: the street
  // and building names in its caption are namesakes more often than not ("aan de Achterweg" in Castricum).
  const readText = !MAP_BOOK_SHEET.test(title);
  for (const hint of hints) {
    if (hint.type === 'text' && hint.field === 'place-label' && typeof hint.text === 'string' && isOtherTown(hint.text)) return { why: WHY.otherTown };
  }
  // A photograph shows the years it was made in; a print, a drawing or a painting may show an earlier time.
  const years: ImageYears = { yearFrom: r.yearFrom, yearTo: r.yearTo, showsOwnTime: r.kind === 'photo' || r.kind === 'postcard' };
  let named: { field: TextField; areas: AreaMatch[] } | undefined;
  let notShown = false;
  for (const field of readText ? TEXT_FIELDS : []) {
    if (linksRefused && field === 'place-label') continue;
    const found = placesOfField(hints, field, ctx, years);
    if (found.doubt) doubt = true;
    const matches = mayBeAddress ? found.matches : found.matches.filter((m) => m.streetUri !== undefined);
    if (named === undefined && found.areas.length > 0) named = { field, areas: found.areas };
    if (matches.length === 0) continue;
    // Design rule 6: one place found in the text is handled as in rule 2. A place label gives the
    // street without a number; the number is the one the title gives that street at its start.
    if (field === 'place-label' && matches.length === 1 && matches[0].streetUri !== undefined && matches[0].houseNumber === undefined) {
      const street = ctx.streets.byUri.get(matches[0].streetUri);
      const number = street === undefined ? undefined : numberInTitle(title, street, [], ctx);
      if (number !== undefined) matches[0] = { ...matches[0], houseNumber: number };
    }
    const placed = placeFromText(matches, field, linked, ctx, year, mayBeAddress);
    if (placed.placement !== undefined || placed.why !== WHY.noGeometry) return placed;
    // The street that this field names cannot be shown. It still decides: no later field is
    // read for another street. An area named up to here is the place that is left.
    notShown = true;
    break;
  }

  // No field names a street or a building that can be shown. An area that the text names is the
  // coarsest place there is: the first field that names one decides, and two areas in it cannot
  // be told apart.
  if (named !== undefined) {
    if (named.areas.length > 1) return { why: WHY.several };
    const point = pointOfArea(named.areas[0], ctx);
    if (point) return { placement: inArea(point, named.areas[0].areaKey, named.areas[0].areaName, streetUris), why: WHY.text(named.field) };
  }
  if (notShown) return { why: WHY.noGeometry };

  // 7. Nothing.
  if (!mayBeAddress) return { why: WHY.pointsRefused };
  if (linksRefused) return { why: places.noAddress === 'apart' ? WHY.several : WHY.noGeometry };
  if (linked.length > 0) return { why: WHY.noGeometry };
  if (doubt) return { why: WHY.ambiguous };
  return { why: WHY.none };
}
