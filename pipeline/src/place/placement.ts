/**
 * Gives an image its place on the map (design rules 2 and 4): an address when the record says
 * where exactly, a street when it only says which street, and nothing when it is not clear.
 *
 * The first of these that applies decides:
 *  1. address points: at most 20 of them, at most 50 m from their centre -> that centre.
 *     A record with more points or points farther apart shows a whole street or is linked
 *     wrongly: it never becomes an address pin and goes on at rule 5.
 *  2. a linked street and a title that starts with its name and a house number -> that address.
 *  3. coordinates of the object (not of the camera) inside the Amsterdam box.
 *  4. a linked building, or a Wikidata item that is a listed building or has coordinates.
 *  5. linked streets -> the street the title names first, half way along its line.
 *  6. no usable link: the text hints, in the order category, place label, title, description.
 *     The first field that names a place decides. One place: as in 2, 4 or 5. Several places
 *     that lie together: the first building, else the first street. Several places apart:
 *     not placed.
 *  7. not placed.
 */
import type { Geocoder } from '../geo/addresses.ts';
import type { BuildingIndex } from '../geo/buildings.ts';
import { normaliseName, type Street, type StreetIndex } from '../geo/streets.ts';
import { centroid, lineMidpoint, spreadM } from '../lib/geo.ts';
import type { ImageRecord, PlaceHint, Placement } from '../schema.ts';
import { findPlacesWithDoubts, firstMention, houseNumberAfterStreet, isBuildingName, isOtherTown, nearestOnStreet, type TextMatch } from './matcher.ts';

export interface PlaceContext {
  streets: StreetIndex;
  geocoder: Geocoder;
  buildings: BuildingIndex;
  /** Wikidata item (`Q…`) to `[lon, lat]`. */
  wikidataCoords?: Map<string, [number, number]>;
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
  street: 'linked street',
  streetNotPoints: 'linked street, address points too many or too far apart',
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
type Found = { lon: number; lat: number; method: 'housenumber-hist' | 'housenumber-bag'; number: string };

const TEXT_FIELDS: readonly TextField[] = ['category', 'place-label', 'title', 'description'];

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

/** A point on the street to show it by: half way along its longest line, or its point. */
function streetPosition(street: Street): Pos | undefined {
  const lines = (street.lines ?? []).filter((line) => line.length > 0);
  if (lines.length > 0) return lineMidpoint(lines);
  return isPos(street.point) ? [street.point[0], street.point[1]] : undefined;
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

/** Asks the geocoder for the number as written, then with a capital letter, then without the letter. */
function geocode(geocoder: Geocoder, streetUri: string, number: string, year: number | undefined): Found | undefined {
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

/** Every street of the list that the record is linked to, by its address or by a Wikidata item, once, in the order of the links. */
function linkedStreets(hints: PlaceHint[], ctx: PlaceContext, year: number | undefined): Street[] {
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
function primaryFirst(linked: Street[], title: string): Street[] {
  if (linked.length < 2) return linked;
  const ranked = linked
    .map((street, link) => ({ street, link, mention: firstMention(title, namesOf(street)) }))
    .sort((a, b) => {
      if (a.mention && b.mention) return a.mention.at - b.mention.at || b.mention.letters - a.mention.letters || a.link - b.link;
      if (a.mention) return -1;
      if (b.mention) return 1;
      return a.link - b.link;
    });
  const primary = (ranked.find((r) => streetPosition(r.street) !== undefined) ?? ranked[0]).street;
  return [primary, ...linked.filter((s) => s !== primary)];
}

/**
 * The listed building that a Wikidata item stands for: the building that the list ties to the
 * item, else the building that carries the name the hint gives the item.
 */
function buildingOfItem(qid: string, label: string | undefined, buildings: BuildingIndex): Pos | undefined {
  const tied = buildings.byWikidata?.(qid);
  if (tied && isPos(tied.point)) return tied.point;
  if (label === undefined) return undefined;
  const named = buildings.byName(normaliseName(label)).filter((b) => isPos(b.point));
  for (const b of named) {
    if (qidOf(buildings.adamlinkBuilding(b.uri)?.wikidata) === qid) return b.point;
  }
  // The name alone is enough only when it is the name of a building and of nothing else
  // ("Holland" is a warehouse in the list and a region in the hint), one building has it,
  // and the list ties that building to no other item.
  if (!isBuildingName(label)) return undefined;
  if (named.length === 1 && buildings.adamlinkBuilding(named[0].uri)?.wikidata === undefined) return named[0].point;
  return undefined;
}

/** Rule 4. */
function linkedBuilding(hints: PlaceHint[], title: string, streets: Street[], ctx: PlaceContext): { point: Pos; method: 'building' | 'coords'; why: string } | undefined {
  // A linked building: the one the title names first, else the first link.
  let best: { point: Pos; at: number } | undefined;
  for (const hint of hints) {
    if (hint.type !== 'adamlink-building') continue;
    const b = ctx.buildings.adamlinkBuilding(hint.uri);
    if (b === undefined || !isPos(b.point)) continue;
    const at = firstMention(title, [b.name])?.at ?? Number.POSITIVE_INFINITY;
    if (best === undefined || at < best.at) best = { point: b.point, at };
  }
  if (best) return { point: best.point, method: 'building', why: WHY.building };

  // A Wikidata item that is not one of the linked streets: a listed building first, else its coordinates.
  const items: { qid: string; label?: string }[] = [];
  for (const hint of hints) {
    if (hint.type !== 'wikidata') continue;
    const qid = qidOf(hint.qid);
    if (qid === undefined || streets.some((s) => qidOf(s.wikidata) === qid)) continue;
    items.push({ qid, label: hint.label });
  }
  for (const item of items) {
    const point = buildingOfItem(item.qid, item.label, ctx.buildings);
    if (point) return { point, method: 'building', why: WHY.wikidataBuilding };
  }
  for (const item of items) {
    const point = ctx.wikidataCoords?.get(item.qid);
    if (isPos(point) && inBox(point[0], point[1])) return { point, method: 'coords', why: WHY.wikidataCoords };
  }
  return undefined;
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

/** The places that the hints of one field name, each once, and the names that could not be told apart. */
function placesOfField(hints: PlaceHint[], field: TextField, ctx: PlaceContext, year: number | undefined): { matches: TextMatch[]; doubt: boolean } {
  const matches: TextMatch[] = [];
  let doubt = false;
  for (const hint of hints) {
    if (hint.type !== 'text' || hint.field !== field || typeof hint.text !== 'string') continue;
    const found = findPlacesWithDoubts(hint.text, ctx, year);
    if (found.doubtful.length > 0) doubt = true;
    for (const match of found.matches) {
      const earlier = matches.find(
        (m) => (match.streetUri !== undefined && m.streetUri === match.streetUri) || (match.buildingUri !== undefined && m.buildingUri === match.buildingUri),
      );
      if (earlier === undefined) matches.push({ ...match });
      else if (earlier.houseNumber === undefined && match.houseNumber !== undefined && earlier.streetUri === match.streetUri) earlier.houseNumber = match.houseNumber;
    }
  }
  return { matches, doubt };
}

/**
 * Rule 6 for the places of one field. `mayBeAddress` is false for a record whose address points
 * were refused: then only streets count.
 */
function placeFromText(matches: TextMatch[], field: TextField, linked: Street[], ctx: PlaceContext, year: number | undefined, mayBeAddress: boolean): PlaceResult {
  const spots: Spot[] = matches.map((match) => {
    const street = match.streetUri === undefined ? undefined : ctx.streets.byUri.get(match.streetUri);
    const numbered = mayBeAddress && street && match.houseNumber !== undefined ? geocode(ctx.geocoder, street.uri, match.houseNumber, year) : undefined;
    const buildingPoint = mayBeAddress ? pointOfBuilding(match, ctx.buildings) : undefined;
    return { match, street, numbered, buildingPoint, fixed: numbered ? [numbered.lon, numbered.lat] : buildingPoint };
  });

  let chosen = spots[0];
  if (spots.length > 1) {
    // Do they lie together? A house or a building has its own position; a street is measured
    // where it comes nearest to those, or half way along its line when the text names only streets.
    const anchors = spots.filter((s) => s.fixed !== undefined).map((s) => s.fixed!);
    const anchor = anchors.length > 0 ? centroid(anchors) : undefined;
    const positions: Pos[] = [];
    for (const spot of spots) {
      const position = spot.fixed ?? (spot.street === undefined ? undefined : anchor ? nearestOnStreet(spot.street, anchor)?.point : streetPosition(spot.street));
      if (position === undefined) return { why: WHY.several }; // one of them has no known position: cannot tell
      positions.push(position);
    }
    if (spreadM(positions) > MAX_PLACES_SPREAD_M) return { why: WHY.several };
    chosen = spots.find((s) => s.buildingPoint !== undefined) ?? spots[0];
  }

  const streetUris = distinct([chosen.street?.uri, ...spots.map((s) => s.street?.uri), ...linked.map((s) => s.uri)]);
  const why = WHY.text(field);
  if (chosen.numbered) {
    return { placement: address(chosen.numbered.method, [chosen.numbered.lon, chosen.numbered.lat], streetUris, { houseNumber: chosen.numbered.number }), why };
  }
  if (chosen.buildingPoint) return { placement: address('building', chosen.buildingPoint, streetUris), why };
  const position = chosen.street ? streetPosition(chosen.street) : undefined;
  if (position) return { placement: onStreet(position, streetUris), why };
  return { why: WHY.noGeometry };
}

// ---------------------------------------------------------------------------------------------

/** The place of one image, or the reason why it has none. */
export function placeRecord(
  r: ImageRecord,
  ctx: { streets: StreetIndex; geocoder: Geocoder; buildings: BuildingIndex; wikidataCoords?: Map<string, [number, number]> },
): { placement?: Placement; why: string } {
  const hints = r.placeHints ?? [];
  const title = r.title ?? '';
  const year = middleYear(r);

  const linked = primaryFirst(linkedStreets(hints, ctx, year), title);
  const streetUris = linked.map((s) => s.uri);

  // 1. Address points.
  let mayBeAddress = true;
  const pointUris = distinct(hints.map((h) => (h.type === 'hisgis-point' ? h.uri : undefined)));
  if (pointUris.length > 0) {
    const points = pointUris.map((uri) => ctx.geocoder.hisgisPoint(uri)).filter(isPos);
    if (points.length > 0) {
      const spread = spreadM(points);
      if (pointUris.length <= MAX_HISGIS_POINTS && spread <= MAX_HISGIS_SPREAD_M) {
        return { placement: address('hisgis', centroid(points), streetUris, { pointCount: pointUris.length, spreadM: round1(spread) }), why: WHY.points };
      }
      mayBeAddress = false;
    }
  }

  let outsideBox = false;
  if (mayBeAddress) {
    // 2. A linked street and its house number at the start of the title.
    for (const street of linked) {
      const number = houseNumberAfterStreet(title, street);
      if (number === undefined) continue;
      const found = geocode(ctx.geocoder, street.uri, number, year);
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

    // 4. A building.
    const building = linkedBuilding(hints, title, linked, ctx);
    if (building) return { placement: address(building.method, building.point, streetUris), why: building.why };
  }

  // 5. Linked streets.
  if (linked.length > 0) {
    const position = streetPosition(linked[0]);
    if (position) return { placement: onStreet(position, streetUris), why: mayBeAddress ? WHY.street : WHY.streetNotPoints };
  }

  // The object lies outside Amsterdam: a street name in its caption is a street somewhere else.
  if (outsideBox) return { why: WHY.outside };

  // 6. Text. A record whose place label is another town is about that town.
  let doubt = false;
  for (const hint of hints) {
    if (hint.type === 'text' && hint.field === 'place-label' && typeof hint.text === 'string' && isOtherTown(hint.text)) return { why: WHY.otherTown };
  }
  for (const field of TEXT_FIELDS) {
    const found = placesOfField(hints, field, ctx, year);
    if (found.doubt) doubt = true;
    const matches = mayBeAddress ? found.matches : found.matches.filter((m) => m.streetUri !== undefined);
    if (matches.length > 0) return placeFromText(matches, field, linked, ctx, year, mayBeAddress);
  }

  // 7. Nothing.
  if (!mayBeAddress) return { why: WHY.pointsRefused };
  if (linked.length > 0) return { why: WHY.noGeometry };
  if (doubt) return { why: WHY.ambiguous };
  return { why: WHY.none };
}
