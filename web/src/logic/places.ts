/**
 * Which places of the timeline belong to the place the visitor chose (design rules 6 and 7).
 *
 * The timeline holds three types of place: an address pin (type 0, with the street of its
 * images in `ref`), the marker of a street (type 1, holding the street-level images) and the
 * marker of an area (type 2). The results of a search are lists of their numbers.
 */
import type { Timeline } from '../../../shared/timeline-format.ts';
import { RADII, type Place, type Radius } from '../store/types.ts';
import { distanceM, pointInPolygon } from './geo.ts';

/** What the caller has looked up for the place: the id of its street or area in the index, the outline of its neighbourhood. */
export interface PlaceContext {
  streetId?: number;
  areaId?: number;
  hood?: GeoJSON.Polygon | GeoJSON.MultiPolygon;
}

export interface PlacesOfPlace {
  /** Address or spot: the address pins within the radius, on any street. Empty for every other type of place. */
  near: number[];
  /** Address or street: the marker of the street and the address pins on it that are not in `near`. */
  street: number[];
  /** Everything that belongs to the place: `near` followed by `street`; for an area, a neighbourhood or the whole city, their places. */
  all: number[];
}

const ADDRESS = 0;
const STREET = 1;
const AREA = 2;
/** Metres per degree of latitude. */
const M_PER_DEGREE = 111195;

/**
 * The places of the timeline that belong to `place`. Each list is in the order of the timeline.
 *
 *  - address or spot: `near` = address pins within `radiusM` (on any street); `street` = the
 *    marker of the street `ctx.streetId` plus the address pins on that street that are not near.
 *  - street: `near` is empty; `street` = its marker plus every address pin on it (`ctx.streetId`).
 *  - area: its own place (`ctx.areaId`).
 *  - neighbourhood: every address pin and street marker inside the outline `ctx.hood`.
 *  - null: every place.
 *
 * A street or area whose id is not given, or a neighbourhood without outline, gives empty lists.
 */
export function placesOf(t: Timeline, place: Place | null, radiusM: number, ctx: PlaceContext): PlacesOfPlace {
  const n = t.nPlaces;
  if (place === null) {
    const all = new Array<number>(n);
    for (let i = 0; i < n; i++) all[i] = i;
    return { near: [], street: [], all };
  }

  // Street id 0 means "no street" in the timeline: it never names a street.
  const streetId = ctx.streetId !== undefined && ctx.streetId > 0 ? ctx.streetId : undefined;

  if (place.type === 'address' || place.type === 'spot') {
    const near: number[] = [];
    const street: number[] = [];
    const here: [number, number] = [place.lon, place.lat];
    // A box around the circle first: most places of the city are far outside it.
    const dLat = radiusM / M_PER_DEGREE;
    const dLon = dLat / Math.max(0.01, Math.cos((place.lat * Math.PI) / 180));
    for (let i = 0; i < n; i++) {
      const type = t.type[i];
      if (type === ADDRESS) {
        const inBox = Math.abs(t.lat[i] - place.lat) <= dLat && Math.abs(t.lon[i] - place.lon) <= dLon;
        if (inBox && distanceM(here, [t.lon[i], t.lat[i]]) <= radiusM) near.push(i);
        else if (streetId !== undefined && t.ref[i] === streetId) street.push(i);
      } else if (type === STREET && streetId !== undefined && t.ref[i] === streetId) {
        street.push(i);
      }
    }
    return { near, street, all: near.concat(street) };
  }

  if (place.type === 'street') {
    const street: number[] = [];
    if (streetId !== undefined) {
      for (let i = 0; i < n; i++) {
        if (t.ref[i] === streetId && (t.type[i] === ADDRESS || t.type[i] === STREET)) street.push(i);
      }
    }
    return { near: [], street, all: street };
  }

  if (place.type === 'area') {
    const all: number[] = [];
    if (ctx.areaId !== undefined) {
      for (let i = 0; i < n; i++) {
        if (t.type[i] === AREA && t.ref[i] === ctx.areaId) all.push(i);
      }
    }
    return { near: [], street: [], all };
  }

  // A neighbourhood.
  const all: number[] = [];
  if (ctx.hood !== undefined) {
    for (let i = 0; i < n; i++) {
      if (t.type[i] !== AREA && pointInPolygon([t.lon[i], t.lat[i]], ctx.hood)) all.push(i);
    }
  }
  return { near: [], street: [], all };
}

function holdsImages(t: Timeline, places: number[]): boolean {
  for (const place of places) {
    if (t.first[place + 1] > t.first[place]) return true;
  }
  return false;
}

/**
 * Design rule 7: how far "near this address" has to reach. The first of 150, 300, 450 and 600 m
 * with any image near or on the street; 600 m when there is nothing at all. It looks at every
 * image, whatever the period and the filters. Only an address or a spot grows: every other type
 * of place gives 150.
 */
export function growRadius(t: Timeline, place: Place, ctx: PlaceContext): Radius {
  if (place.type !== 'address' && place.type !== 'spot') return 150;
  for (const radius of RADII) {
    if (holdsImages(t, placesOf(t, place, radius, ctx).all)) return radius;
  }
  return 600;
}
