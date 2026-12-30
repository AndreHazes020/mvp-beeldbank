/**
 * Distances and shapes on the map, in metres. Positions are `[lon, lat]` in degrees, as in the
 * index files and in GeoJSON.
 *
 * Everything here is for the scale of one city: lines and circles are worked out on a flat
 * sheet around the point in question, which is right to well under a metre over a few kilometres.
 */

export type Position = readonly [number, number] | number[];
/** One line (a list of positions) or several (a street can be made of parts). */
export type Line = Position[];
export type Lines = Position[][];

/** Radius of the earth in metres (the mean radius). */
const EARTH_M = 6371008.8;
const RAD = Math.PI / 180;

/** Metres between two positions, as the crow flies. */
export function distanceM(a: Position, b: Position): number {
  const lat1 = a[1] * RAD;
  const lat2 = b[1] * RAD;
  const dLat = lat2 - lat1;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The position a number of metres east and north of `p` (negative: west, south). */
export function moveM(p: Position, eastM: number, northM: number): [number, number] {
  const lat = p[1] + northM / EARTH_M / RAD;
  const lon = p[0] + eastM / (EARTH_M * Math.cos(p[1] * RAD)) / RAD;
  return [lon, lat];
}

function isLines(line: Line | Lines): line is Lines {
  const first = line[0] as unknown;
  return Array.isArray(first) && Array.isArray((first as unknown[])[0]);
}

/**
 * The point of a line that lies nearest to `p`, and how far that is. `line` is one line or a
 * list of lines. A line of one point counts as that point; without any point the distance is
 * `Infinity` and the point is `p` itself.
 */
export function nearestOnLine(p: Position, line: Line | Lines): { point: [number, number]; distanceM: number } {
  const lines: Lines = isLines(line) ? line : [line as Line];
  // A flat sheet in metres with `p` at its origin.
  const kx = EARTH_M * RAD * Math.cos(p[1] * RAD);
  const ky = EARTH_M * RAD;
  let best = Infinity;
  let bestX = 0;
  let bestY = 0;
  for (const part of lines) {
    for (let i = 0; i < part.length; i++) {
      const ax = (part[i][0] - p[0]) * kx;
      const ay = (part[i][1] - p[1]) * ky;
      let x = ax;
      let y = ay;
      if (i + 1 < part.length) {
        const bx = (part[i + 1][0] - p[0]) * kx;
        const by = (part[i + 1][1] - p[1]) * ky;
        const dx = bx - ax;
        const dy = by - ay;
        const length2 = dx * dx + dy * dy;
        // How far along the piece the nearest point lies: 0 at its start, 1 at its end.
        const along = length2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2));
        x = ax + along * dx;
        y = ay + along * dy;
      } else if (part.length > 1) {
        continue; // the last point was the end of the piece before it
      }
      const d2 = x * x + y * y;
      if (d2 < best) {
        best = d2;
        bestX = x;
        bestY = y;
      }
    }
  }
  if (best === Infinity) return { point: [p[0], p[1]], distanceM: Infinity };
  return { point: [p[0] + bestX / kx, p[1] + bestY / ky], distanceM: Math.sqrt(best) };
}

/** Metres from `p` to the nearest point of a line (or of several lines). */
export function pointToLineM(p: Position, line: Line | Lines): number {
  return nearestOnLine(p, line).distanceM;
}

/** A circle as a closed GeoJSON polygon of `steps` sides, for drawing on the map. */
export function circlePolygon(center: Position, radiusM: number, steps = 64): GeoJSON.Polygon {
  const ring: number[][] = [];
  for (let i = 0; i < steps; i++) {
    const angle = (2 * Math.PI * i) / steps;
    ring.push(moveM(center, radiusM * Math.sin(angle), radiusM * Math.cos(angle)));
  }
  ring.push([ring[0][0], ring[0][1]]);
  return { type: 'Polygon', coordinates: [ring] };
}

/** The box `[west, south, east, north]` around a circle. */
export function bboxAround(center: Position, radiusM: number): [number, number, number, number] {
  const [east] = moveM(center, radiusM, 0);
  const [, north] = moveM(center, 0, radiusM);
  return [2 * center[0] - east, 2 * center[1] - north, east, north];
}

function inRing(p: Position, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether `p` lies inside an outline. A hole in the outline counts as outside. */
export function pointInPolygon(p: Position, polygon: GeoJSON.Polygon | GeoJSON.MultiPolygon): boolean {
  const parts = polygon.type === 'Polygon' ? [polygon.coordinates] : polygon.coordinates;
  for (const rings of parts) {
    if (rings.length === 0 || !inRing(p, rings[0])) continue;
    let inHole = false;
    for (let i = 1; i < rings.length; i++) {
      if (inRing(p, rings[i])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}
