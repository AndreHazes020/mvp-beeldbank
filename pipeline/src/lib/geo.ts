/**
 * Small geometry helpers. Positions are `[lon, lat]` in WGS84 degrees unless said otherwise.
 */
import proj4 from 'proj4';

const EARTH_RADIUS_M = 6371008.8;
const RAD = Math.PI / 180;
const M_PER_DEG = EARTH_RADIUS_M * RAD;

type Pos = [number, number];

/** Great-circle distance in metres (haversine). */
export function distanceM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Mean position of the points. Throws for an empty list. */
export function centroid(points: [number, number][]): [number, number] {
  if (points.length === 0) throw new Error('centroid: no points');
  let lon = 0;
  let lat = 0;
  for (const p of points) {
    lon += p[0];
    lat += p[1];
  }
  return [lon / points.length, lat / points.length];
}

/** Largest distance from the centroid, in metres. 0 for one point or none. */
export function spreadM(points: [number, number][]): number {
  if (points.length < 2) return 0;
  const [cLon, cLat] = centroid(points);
  let max = 0;
  for (const p of points) {
    const d = distanceM(cLon, cLat, p[0], p[1]);
    if (d > max) max = d;
  }
  return max;
}

/**
 * The point of the line nearest to `p`, and its distance in metres.
 * Worked out on a flat plane around `p`, which is exact enough at city scale.
 */
export function nearestPointOnLine(line: [number, number][], p: [number, number]): { point: [number, number]; distanceM: number } {
  if (line.length === 0) throw new Error('nearestPointOnLine: empty line');
  const kx = Math.cos(p[1] * RAD) * M_PER_DEG;
  const ky = M_PER_DEG;
  const toX = (q: Pos) => (q[0] - p[0]) * kx;
  const toY = (q: Pos) => (q[1] - p[1]) * ky;

  let best: Pos = [line[0][0], line[0][1]];
  let bestSq = toX(line[0]) ** 2 + toY(line[0]) ** 2;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    const ax = toX(a), ay = toY(a);
    const dx = toX(b) - ax, dy = toY(b) - ay;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq === 0 ? 0 : -(ax * dx + ay * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const x = ax + t * dx, y = ay + t * dy;
    const sq = x * x + y * y;
    if (sq < bestSq) {
      bestSq = sq;
      best = t === 0 ? [a[0], a[1]] : t === 1 ? [b[0], b[1]] : [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    }
  }
  return { point: best, distanceM: distanceM(p[0], p[1], best[0], best[1]) };
}

function lengthM(line: Pos[]): number {
  let sum = 0;
  for (let i = 0; i + 1 < line.length; i++) sum += distanceM(line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]);
  return sum;
}

/** The point half way along the longest part (the first one when parts are equally long). */
export function lineMidpoint(lines: [number, number][][]): [number, number] {
  let longest: Pos[] | undefined;
  let longestM = -1;
  for (const line of lines) {
    if (line.length === 0) continue;
    const m = lengthM(line);
    if (m > longestM) {
      longestM = m;
      longest = line;
    }
  }
  if (longest === undefined) throw new Error('lineMidpoint: no points');
  if (longestM === 0) return [longest[0][0], longest[0][1]];

  const half = longestM / 2;
  let walked = 0;
  for (let i = 0; i + 1 < longest.length; i++) {
    const a = longest[i];
    const b = longest[i + 1];
    const seg = distanceM(a[0], a[1], b[0], b[1]);
    if (seg > 0 && walked + seg >= half) {
      const t = (half - walked) / seg;
      return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    }
    walked += seg;
  }
  const last = longest[longest.length - 1]; // only reached through rounding
  return [last[0], last[1]];
}

function inRing(p: Pos, ring: Pos[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** `rings[0]` is the outline, the others are holes. True inside the outline and outside every hole. */
export function pointInPolygon(p: [number, number], rings: [number, number][][]): boolean {
  if (rings.length === 0 || !inRing(p, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (inRing(p, rings[i])) return false;
  }
  return true;
}

// EPSG:28992 (Amersfoort / RD New) with the seven-parameter shift to WGS84 published with RDNAPTRANS:
// translation in metres, rotation in arc seconds (position-vector convention), scale in parts per million.
const RD_NEW =
  '+proj=sterea +lat_0=52.15616055555555 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel ' +
  '+towgs84=565.4171,50.3319,465.5524,-0.398957,0.343988,-1.87740,4.0725 +units=m +no_defs';
const rdConverter = proj4(RD_NEW, 'WGS84');

/** Dutch grid coordinates (EPSG:28992, metres) to `[lon, lat]`. */
export function rdToWgs84(x: number, y: number): [number, number] {
  const [lon, lat] = rdConverter.forward([x, y]);
  return [lon, lat];
}

type WktType = 'Point' | 'LineString' | 'MultiLineString' | 'Polygon' | 'MultiPolygon';
const WKT_TYPES: Record<string, { type: WktType; depth: number }> = {
  POINT: { type: 'Point', depth: 1 },
  LINESTRING: { type: 'LineString', depth: 1 },
  MULTILINESTRING: { type: 'MultiLineString', depth: 2 },
  POLYGON: { type: 'Polygon', depth: 2 },
  MULTIPOLYGON: { type: 'MultiPolygon', depth: 3 },
};

function wktError(wkt: string, why: string): Error {
  return new Error(`parseWkt: ${why}: ${wkt.length > 80 ? wkt.slice(0, 80) + '…' : wkt}`);
}

/**
 * Parses well-known text in both dialects of the sources: `Point (4.88 52.36)` and `MULTILINESTRING((...))`.
 * A reference-system prefix (`<iri> ` or `SRID=n;`) is skipped; a third number per position is dropped.
 * `coordinates` has the GeoJSON shape for the type. Throws when the text is not one of the five shapes.
 */
export function parseWkt(wkt: string): { type: WktType; coordinates: any } {
  let s = wkt.trim();
  if (s.startsWith('<')) {
    const end = s.indexOf('>');
    if (end < 0) throw wktError(wkt, 'unclosed prefix');
    s = s.slice(end + 1).trim();
  }
  const srid = /^SRID=\d+;\s*/i.exec(s);
  if (srid) s = s.slice(srid[0].length);

  const open = s.indexOf('(');
  if (open < 0) throw wktError(wkt, 'no coordinates');
  const name = s.slice(0, open).trim().toUpperCase().replace(/\s+(ZM|Z|M)$/, '');
  const known = WKT_TYPES[name];
  if (known === undefined) throw wktError(wkt, 'unknown shape');

  let i = open;
  const n = s.length;
  const skip = () => {
    while (i < n && (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9 || s.charCodeAt(i) === 10 || s.charCodeAt(i) === 13)) i++;
  };

  // A group is "( group , group … )" above the last level and "( x y , x y … )" at the last level.
  const readGroup = (depth: number): any[] => {
    if (s[i] !== '(') throw wktError(wkt, 'expected "("');
    i++;
    const items: any[] = [];
    for (;;) {
      skip();
      if (depth > 1) {
        items.push(readGroup(depth - 1));
      } else {
        const start = i;
        while (i < n && s[i] !== ',' && s[i] !== ')' && s[i] !== '(') i++;
        const numbers = s.slice(start, i).trim().split(/\s+/).map(Number);
        if (numbers.length < 2 || numbers.some((v) => !Number.isFinite(v))) throw wktError(wkt, 'bad position');
        items.push([numbers[0], numbers[1]]);
      }
      skip();
      if (s[i] === ',') {
        i++;
        continue;
      }
      if (s[i] === ')') {
        i++;
        return items;
      }
      throw wktError(wkt, 'expected "," or ")"');
    }
  };

  const groups = readGroup(known.depth);
  skip();
  if (i !== n) throw wktError(wkt, 'text after the shape');
  if (known.type === 'Point') {
    if (groups.length !== 1) throw wktError(wkt, 'a point has one position');
    return { type: 'Point', coordinates: groups[0] };
  }
  return { type: known.type, coordinates: groups };
}

const MAX_MERCATOR_LAT = 85.0511287798066;

/** The web-mercator tile (XYZ scheme) that holds the position at zoom `z`. */
export function lonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const latRad = clampedLat * RAD;
  const fx = ((lon + 180) / 360) * n;
  const fy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const clamp = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v)));
  return { x: clamp(fx), y: clamp(fy) };
}
