/**
 * Buildings by year, as vector tiles for the time-travel map (stage `maps:buildings`).
 *
 * The map draws the buildings of the register outside the sheet of an old city map, and only
 * those that stood at the end of the chosen period (design rule 17). This stage turns the
 * register's outlines (`data/work/geo/bag-buildings.jsonl.gz`, made by `build:geo`) into
 * `data/out/tiles/buildings/{z}/{x}/{y}.pbf`, layer `b`:
 *
 * - zoom 12 to 15: one polygon per building, simpler at the lower zooms. Buildings under 40 m2
 *   are left out at zoom 12 and 13.
 * - zoom 10 and 11: squares of 50 m that hold a building of at least 40 m2, each with the
 *   earliest known year in it, so the growing city shows from far away.
 *
 * Properties: `y`, the year built (left out when the register does not know it: 1005, 9999 and
 * anything before 1200), and `s0` to `s5`, set to 1 when the centre of the building lies inside
 * that city sheet (the six city maps by year, `SHEET_IDS`). The sheets come from the outlines of
 * stage `maps:outlines`; without all six no tile is written.
 *
 * Buildings with the same properties share one feature of a tile, each as its own polygon: the
 * map only tests and colours by `y` and `s<k>`, and a tile of the old centre is about half the
 * size this way. No tile is larger than 500 KB: a tile that would be leaves out buildings until
 * it fits, first the ones inside all six city sheets (the map never draws those), then the
 * smallest of the others, and the report names it. Every tile inside the bounds of the part
 * file exists, also where there is no building, so the map never meets a missing file.
 *
 * The tiles are cut here and not by geojson-vt: that library builds every zoom from 0 up for each
 * set of outlines, which took 3.7 GB of memory for the real buildings. A building is small, so
 * cutting is a matter of finding the one or two tiles it touches. vt-pbf writes the bytes.
 *
 * A building counts when it stands or stood (the statuses of `isIndexedStatus`). The register has
 * no year of demolition: a demolished building is drawn from its year of construction on.
 *
 * Also written: `data/out/tiles/parts/buildings.json` for stage `maps:config`, and the counts in
 * `data/out/report/maps-buildings.json`. No request is sent.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fromGeojsonVt } from 'vt-pbf';
import type { MapEntry, MapsFile } from '../../../shared/maps-config.ts';
import { OUT, WORK } from '../config.ts';
import { buildingYear, isIndexedStatus, polygonCentroid, type BagBuilding } from '../geo/buildings.ts';
import { readJsonl, writeFileAtomic } from '../lib/files.ts';
import { lonLatToTile, pointInPolygon } from '../lib/geo.ts';

type Pos = [number, number];

// ---------------------------------------------------------------------------------------------
// What is made

/** The six city maps by year. A building inside sheet k carries `s<k>`. */
export const SHEET_IDS = ['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909', 'pw-1943', 'pw-1985'] as const satisfies readonly MapEntry['id'][];
/** Name of the layer in every tile. */
export const LAYER = 'b';
export const MIN_ZOOM = 10;
export const MAX_ZOOM = 15;
/** Side of the squares of zoom 10 and 11, in metres. */
export const SQUARE_M = 50;
/** Buildings smaller than this are left out at zoom 12 and 13, and do not fill a square. Square metres. */
export const SMALL_BUILDING_M2 = 40;
/** No tile file is larger than this. */
export const MAX_TILE_BYTES = 500_000;
/** Units along the side of a tile, and how far outlines run on past its edge. */
const EXTENT = 4096;
const BUFFER = 64;

/** Zooms with squares. Both are cut from the same squares. */
const SQUARE_ZOOMS = [10, 11];

interface OutlineZoom {
  z: number;
  /** Smaller buildings are left out. Square metres. */
  minAreaM2: number;
  /** A corner that sticks out less than this is dropped: about a third of a screen pixel at the zoom the tile is made for. Metres. */
  toleranceM: number;
}

/** Zooms with one polygon per building. */
const OUTLINE_ZOOMS: OutlineZoom[] = [
  { z: 12, minAreaM2: SMALL_BUILDING_M2, toleranceM: 3 },
  { z: 13, minAreaM2: SMALL_BUILDING_M2, toleranceM: 1.5 },
  { z: 14, minAreaM2: 0, toleranceM: 0.75 },
  { z: 15, minAreaM2: 0, toleranceM: 0.3 },
];

const TILE_TEMPLATE = '/data/tiles/buildings/{z}/{x}/{y}.pbf';

/** The `buildings` object of maps.json, with the box that holds every tile. */
export type BuildingsPart = NonNullable<MapsFile['buildings']> & { bounds: [number, number, number, number] };

// ---------------------------------------------------------------------------------------------
// Measures on a flat plane (exact enough for one building)

const RAD = Math.PI / 180;
const M_PER_DEG = 6371008.8 * RAD;

interface Flat { x: number; y: number }

/** Metres east and north of `origin`. */
function toFlat(ring: Pos[], origin: Pos): Flat[] {
  const kx = Math.cos(origin[1] * RAD) * M_PER_DEG;
  return ring.map((p) => ({ x: (p[0] - origin[0]) * kx, y: (p[1] - origin[1]) * M_PER_DEG }));
}

/** Twice the area of a ring, with a sign for its direction. The ring may be closed or not. */
function area2(points: Flat[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum;
}

/** Floor area in square metres: the outline minus its holes. */
export function areaM2(rings: Pos[][]): number {
  if (rings.length === 0 || rings[0].length === 0) return 0;
  const origin = rings[0][0];
  let total = 0;
  rings.forEach((ring, i) => {
    const a = Math.abs(area2(toFlat(ring, origin))) / 2;
    total += i === 0 ? a : -a;
  });
  return Math.max(0, total);
}

// ---------------------------------------------------------------------------------------------
// Simpler outlines

/** Marks the points of `line[first..last]` that lie farther than the tolerance from the line through the points kept so far. */
function markCorners(line: Flat[], first: number, last: number, sqTolerance: number, keep: Uint8Array): void {
  const todo: [number, number][] = [[first, last]];
  while (todo.length > 0) {
    const [a, b] = todo.pop() as [number, number];
    if (b - a < 2) continue;
    const ax = line[a].x, ay = line[a].y;
    const dx = line[b].x - ax, dy = line[b].y - ay;
    const length2 = dx * dx + dy * dy;
    let worst = sqTolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      let px = line[i].x - ax;
      let py = line[i].y - ay;
      if (length2 > 0) {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / length2));
        px -= dx * t;
        py -= dy * t;
      }
      const d = px * px + py * py;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    todo.push([a, at], [at, b]);
  }
}

/** How often the tolerance is halved before the ring is kept as it is. */
const FINER_TRIES = 8;

/**
 * A closed ring with fewer corners: corners that stick out less than `toleranceM` metres are
 * dropped, the others stay where they are. A narrow house must not end as a line or a triangle:
 * when the result would lose or gain more than a third of the area, the tolerance is halved
 * until it does not. Nothing for a ring without three different corners.
 */
export function simplifyRing(ring: Pos[], toleranceM: number): Pos[] {
  // without the closing point and without points said twice
  const cycle: Pos[] = [];
  for (const p of ring) {
    const last = cycle[cycle.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) cycle.push(p);
  }
  if (cycle.length > 1 && cycle[0][0] === cycle[cycle.length - 1][0] && cycle[0][1] === cycle[cycle.length - 1][1]) cycle.pop();
  if (cycle.length < 3) return [];

  const flat = toFlat(cycle, cycle[0]);
  const whole = Math.abs(area2(flat));
  if (whole < 0.02) return []; // under a hundredth of a square metre: a line

  // start at the westernmost corner (the southern one of two), so the same ring gives the same result wherever it starts
  let start = 0;
  for (let i = 1; i < flat.length; i++) {
    if (flat[i].x < flat[start].x || (flat[i].x === flat[start].x && flat[i].y < flat[start].y)) start = i;
  }
  const n = cycle.length;
  const line: Flat[] = [];
  const source: Pos[] = [];
  for (let k = 0; k <= n; k++) {
    line.push(flat[(start + k) % n]);
    source.push(cycle[(start + k) % n]);
  }
  // the corner farthest from the start splits the ring into two lines
  let far = 1;
  let farthest = -1;
  for (let k = 1; k < n; k++) {
    const d = (line[k].x - line[0].x) ** 2 + (line[k].y - line[0].y) ** 2;
    if (d > farthest) {
      farthest = d;
      far = k;
    }
  }

  let tolerance = toleranceM;
  for (let attempt = 0; attempt <= FINER_TRIES; attempt++) {
    const keep = new Uint8Array(n + 1);
    keep[0] = keep[far] = keep[n] = 1;
    markCorners(line, 0, far, tolerance * tolerance, keep);
    markCorners(line, far, n, tolerance * tolerance, keep);
    const kept: Flat[] = [];
    const out: Pos[] = [];
    for (let k = 0; k <= n; k++) {
      if (!keep[k]) continue;
      if (k < n) kept.push(line[k]);
      out.push(source[k]);
    }
    if (kept.length >= 3) {
      const share = Math.abs(area2(kept)) / whole;
      if (share >= 2 / 3 && share <= 3 / 2) return out;
    }
    tolerance /= 2;
  }
  return [...source];
}

/**
 * The outline of a building (first ring) and its courtyards, simpler. A hole smaller than a
 * square of two tolerances is closed. Nothing when the outline itself is no shape.
 */
export function simplifyOutline(rings: Pos[][], toleranceM: number): Pos[][] {
  if (rings.length === 0) return [];
  const outer = simplifyRing(rings[0], toleranceM);
  if (outer.length === 0) return [];
  const out = [outer];
  const smallest = (2 * toleranceM) ** 2;
  for (let i = 1; i < rings.length; i++) {
    if (areaM2([rings[i]]) < smallest) continue;
    const hole = simplifyRing(rings[i], toleranceM);
    if (hole.length > 0) out.push(hole);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// City sheets

export interface Sheet {
  id: MapEntry['id'];
  /** The parts of the sheet: each an outline first, then its holes. */
  polygons: Pos[][][];
}

/** One outline of a city sheet could not be read, or is not there. */
export class MissingOutlinesError extends Error {
  readonly missing: string[];
  constructor(missing: string[], dir: string) {
    super(
      `BLOCKED: the outlines of the city maps are not all there (missing or unreadable in ${dir}: ${missing.join(', ')}). ` +
        'No building tiles were written. Stage maps:outlines makes them.',
    );
    this.name = 'MissingOutlinesError';
    this.missing = missing;
  }
}

function ringOf(value: unknown): Pos[] {
  if (!Array.isArray(value) || value.length < 3) throw new Error('an outline ring needs at least three points');
  return value.map((p) => {
    if (!Array.isArray(p) || typeof p[0] !== 'number' || typeof p[1] !== 'number' || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new Error('an outline point is not a pair of numbers');
    }
    return [p[0], p[1]] as Pos;
  });
}

function polygonOf(value: unknown): Pos[][] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('an outline polygon has no ring');
  return value.map(ringOf);
}

/**
 * The polygons of an outline file: a GeoJSON feature, a collection with one feature, or the bare
 * shape; `Polygon` or `MultiPolygon`. Throws for anything else.
 */
export function readOutline(text: string): Pos[][][] {
  let value = JSON.parse(text) as { type?: unknown; features?: unknown; geometry?: unknown; coordinates?: unknown } | null;
  if (value?.type === 'FeatureCollection') {
    if (!Array.isArray(value.features) || value.features.length !== 1) throw new Error('an outline file holds exactly one shape');
    value = value.features[0] as typeof value;
  }
  if (value?.type === 'Feature') value = value.geometry as typeof value;
  if (value?.type === 'Polygon') return [polygonOf(value.coordinates)];
  if (value?.type === 'MultiPolygon') {
    if (!Array.isArray(value.coordinates) || value.coordinates.length === 0) throw new Error('an outline without polygons');
    return value.coordinates.map(polygonOf);
  }
  throw new Error('an outline is a Polygon or a MultiPolygon');
}

/** The six sheets from `<dir>/<id>.geojson`, in the order of `s0` to `s5`. Throws `MissingOutlinesError` naming every file that is not there or cannot be read. */
export async function loadSheets(dir: string): Promise<Sheet[]> {
  return (await loadSheetFiles(dir)).map((s) => ({ id: s.id, polygons: s.polygons }));
}

async function loadSheetFiles(dir: string): Promise<(Sheet & { sha256: string })[]> {
  const sheets: (Sheet & { sha256: string })[] = [];
  const missing: string[] = [];
  for (const id of SHEET_IDS) {
    try {
      const bytes = await fsp.readFile(join(dir, `${id}.geojson`));
      sheets.push({ id, polygons: readOutline(bytes.toString('utf8')), sha256: createHash('sha256').update(bytes).digest('hex') });
    } catch {
      missing.push(id);
    }
  }
  if (missing.length > 0) throw new MissingOutlinesError(missing, dir);
  return sheets;
}

/** Bit k is set when `p` lies inside sheet k. */
export function sheetMask(p: Pos, sheets: Sheet[]): number {
  let mask = 0;
  sheets.forEach((sheet, k) => {
    if (sheet.polygons.some((rings) => pointInPolygon(p, rings))) mask |= 1 << k;
  });
  return mask;
}

/** The same test with a box around every polygon first: most buildings lie outside most sheets. */
function fastMask(sheets: Sheet[]): (p: Pos) => number {
  const boxed = sheets.map((sheet) =>
    sheet.polygons.map((rings) => {
      let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
      for (const [lon, lat] of rings[0]) {
        if (lon < w) w = lon;
        if (lon > e) e = lon;
        if (lat < s) s = lat;
        if (lat > n) n = lat;
      }
      return { rings, w, s, e, n };
    }),
  );
  return (p) => {
    let mask = 0;
    boxed.forEach((polygons, k) => {
      if (polygons.some((b) => p[0] >= b.w && p[0] <= b.e && p[1] >= b.s && p[1] <= b.n && pointInPolygon(p, b.rings))) mask |= 1 << k;
    });
    return mask;
  };
}

/**
 * What a building carries in a tile: `y` when the register knows the year (1005 and 9999 are
 * placeholders, and nothing here was built before 1200), and `s<k>: 1` for every sheet of `mask`.
 */
export function buildingProps(year: unknown, mask: number): Record<string, number> {
  const props: Record<string, number> = {};
  const y = buildingYear(year);
  if (y !== 'unknown') props.y = y;
  for (let k = 0; k < SHEET_IDS.length; k++) {
    if (mask & (1 << k)) props[`s${k}`] = 1;
  }
  return props;
}

// ---------------------------------------------------------------------------------------------
// Squares

/** The squares are 50 m wide at this latitude (Dam square); a few centimetres more or less at the edges of the city. */
const SQUARE_REF_LAT = 52.373;
/** South-west corner of square 0, 0: well outside the city, so every index is positive. */
const SQUARE_ORIGIN: Pos = [4.5, 52.2];
const SQUARE_DLAT = SQUARE_M / M_PER_DEG;
const SQUARE_DLON = SQUARE_M / (M_PER_DEG * Math.cos(SQUARE_REF_LAT * RAD));

function round7(v: number): number {
  return Math.round(v * 1e7) / 1e7;
}

/** The square a position lies in: `i` counts east, `j` north. */
export function squareIndex(lon: number, lat: number): { i: number; j: number } {
  return { i: Math.floor((lon - SQUARE_ORIGIN[0]) / SQUARE_DLON), j: Math.floor((lat - SQUARE_ORIGIN[1]) / SQUARE_DLAT) };
}

/** The closed outline of a square, from its south-west corner against the clock. Neighbours share their corners exactly. */
export function squareRing(i: number, j: number): Pos[] {
  const w = round7(SQUARE_ORIGIN[0] + i * SQUARE_DLON);
  const e = round7(SQUARE_ORIGIN[0] + (i + 1) * SQUARE_DLON);
  const s = round7(SQUARE_ORIGIN[1] + j * SQUARE_DLAT);
  const n = round7(SQUARE_ORIGIN[1] + (j + 1) * SQUARE_DLAT);
  return [[w, s], [e, s], [e, n], [w, n], [w, s]];
}

export interface Square {
  i: number;
  j: number;
  /** The sheets every building of this square lies in. */
  mask: number;
  /** The earliest known year of its buildings. */
  year: number | 'unknown';
  buildings: number;
}

/**
 * The squares that hold a building. Buildings inside and outside a city sheet never share a
 * square: where the edge of a sheet cuts a square there are two, one for each side, so that
 * "outside the sheet" means the same at every zoom. Sorted south to north, west to east.
 */
export function squaresOf(buildings: Iterable<{ centre: Pos; year: number | 'unknown'; mask: number }>): Square[] {
  const found = new Map<string, Square>();
  for (const b of buildings) {
    const { i, j } = squareIndex(b.centre[0], b.centre[1]);
    const key = `${j}/${i}/${b.mask}`;
    const square = found.get(key);
    if (!square) {
      found.set(key, { i, j, mask: b.mask, year: b.year, buildings: 1 });
      continue;
    }
    square.buildings++;
    if (b.year !== 'unknown' && (square.year === 'unknown' || b.year < square.year)) square.year = b.year;
  }
  return [...found.values()].sort((a, b) => a.j - b.j || a.i - b.i || a.mask - b.mask);
}

// ---------------------------------------------------------------------------------------------
// Tiles

/** A building (or a square) inside one tile, in units of the tile: the outline first, then its holes. */
export interface TileShape {
  props: Record<string, number>;
  rings: Pos[][];
}

const keyOfProps = new WeakMap<object, string>();

function propsKey(props: Record<string, number>): string {
  let key = keyOfProps.get(props);
  if (key === undefined) {
    key = Object.keys(props).sort().map((name) => `${name}=${props[name]}`).join(',');
    keyOfProps.set(props, key);
  }
  return key;
}

/** Twice the area of a ring in tile units; above zero when it runs with the clock on screen (y points down). */
function tileArea2(ring: Pos[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return sum;
}

/** A closed ring without points said twice; nothing when it has no area left. */
function cleanTileRing(ring: readonly (readonly number[])[]): Pos[] {
  const out: Pos[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push([p[0], p[1]]);
  }
  if (out.length > 1 && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) out.push([out[0][0], out[0][1]]);
  if (out.length < 4 || tileArea2(out) === 0) return [];
  return out;
}

/** Places along a curve that keeps neighbours together, so the step from one polygon to the next stays short in the file. */
function curveOrder(p: Pos): number {
  const x = Math.max(0, Math.min(8191, Math.round(p[0]) + 2048));
  const y = Math.max(0, Math.min(8191, Math.round(p[1]) + 2048));
  let code = 0;
  for (let bit = 0; bit < 13; bit++) code += (((x >> bit) & 1) + ((y >> bit) & 1) * 2) * 4 ** bit;
  return code;
}

function compareRings(a: Pos[][], b: Pos[][]): number {
  const byPlace = curveOrder(a[0][0]) - curveOrder(b[0][0]);
  if (byPlace !== 0) return byPlace;
  const ta = JSON.stringify(a);
  const tb = JSON.stringify(b);
  return ta < tb ? -1 : ta > tb ? 1 : 0;
}

function encodeLayer(features: { type: 3; tags: Record<string, number>; geometry: Pos[][] }[]): Uint8Array {
  // the types of vt-pbf describe the tiles of an older tile cutter; what it reads is exactly this: features with type, tags and rings
  return fromGeojsonVt({ [LAYER]: { features } } as never, { version: 2, extent: EXTENT });
}

/** A tile without buildings: the layer, and nothing in it. */
export const EMPTY_TILE: Uint8Array = encodeLayer([]);

/**
 * The bytes of a tile. Shapes with the same properties become one feature with a polygon each
 * (outlines with the clock, holes against it, as the tile format asks). The same shapes give the
 * same bytes in whatever order they come.
 */
export function encodeTile(shapes: TileShape[]): Uint8Array {
  const groups = new Map<string, { props: Record<string, number>; polygons: Pos[][][] }>();
  for (const shape of shapes) {
    const outer = cleanTileRing(shape.rings[0] ?? []);
    if (outer.length === 0) continue;
    if (tileArea2(outer) < 0) outer.reverse();
    const polygon = [outer];
    for (let i = 1; i < shape.rings.length; i++) {
      const hole = cleanTileRing(shape.rings[i]);
      if (hole.length === 0) continue;
      if (tileArea2(hole) > 0) hole.reverse();
      polygon.push(hole);
    }
    const key = propsKey(shape.props);
    const group = groups.get(key);
    if (group) group.polygons.push(polygon);
    else groups.set(key, { props: shape.props, polygons: [polygon] });
  }
  const ordered = [...groups.entries()].sort(([ka, a], [kb, b]) => (a.props.y ?? 0) - (b.props.y ?? 0) || (ka < kb ? -1 : ka > kb ? 1 : 0));
  return encodeLayer(
    ordered.map(([, group]) => ({ type: 3 as const, tags: group.props, geometry: group.polygons.sort(compareRings).flat() })),
  );
}

/** A shape in degrees, on its way into the tiles. */
interface WorldShape {
  props: Record<string, number>;
  /** Floor area of the building, for the choice of what a tile that is too large leaves out. */
  areaM2: number;
  rings: Pos[][];
}

interface CutTile { x: number; y: number; shapes: (TileShape & { areaM2: number })[] }

/** A ring in tile units of zoom `z`, counted from the top-left corner of the world. Whole numbers, so a corner shared by two shapes stays shared. */
function projectRing(ring: Pos[], z: number): Pos[] {
  const scale = EXTENT * 2 ** z;
  return ring.map(([lon, lat]) => {
    const sin = Math.sin(lat * RAD);
    return [Math.round((lon / 360 + 0.5) * scale), Math.round((0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI) * scale)];
  });
}

/** The part of a ring (not closed) on one side of a line along an axis. */
function clipSide(points: Pos[], axis: 0 | 1, limit: number, keepBelow: boolean): Pos[] {
  const out: Pos[] = [];
  const inside = (p: Pos): boolean => (keepBelow ? p[axis] <= limit : p[axis] >= limit);
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const aIn = inside(a);
    if (aIn) out.push(a);
    if (aIn !== inside(b)) {
      const t = (limit - a[axis]) / (b[axis] - a[axis]);
      const other = Math.round(a[1 - axis] + (b[1 - axis] - a[1 - axis]) * t);
      out.push(axis === 0 ? [limit, other] : [other, limit]);
    }
  }
  return out;
}

/** A closed ring cut to the square from `lo` to `hi` on both axes; nothing when it lies outside. */
function clipRing(ring: Pos[], lo: number, hi: number): Pos[] {
  let points = ring.slice(0, -1);
  for (const axis of [0, 1] as const) {
    points = clipSide(points, axis, lo, false);
    points = clipSide(points, axis, hi, true);
    if (points.length < 3) return [];
  }
  return [...points, points[0]];
}

/**
 * Cuts shapes into the tiles of zoom `z` between two corner tiles. A shape is in every tile it
 * reaches into, cut off a little outside the edge of the tile so the cut never shows. Tiles
 * without a shape are in the list too.
 */
function cutTiles(shapes: WorldShape[], z: number, from: { x: number; y: number }, to: { x: number; y: number }): CutTile[] {
  const tiles = new Map<string, CutTile>();
  for (let x = from.x; x <= to.x; x++) {
    for (let y = from.y; y <= to.y; y++) tiles.set(`${x}/${y}`, { x, y, shapes: [] });
  }
  for (const shape of shapes) {
    const rings = shape.rings.map((ring) => projectRing(ring, z));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of rings[0]) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    // every tile whose own square the shape touches
    for (let tx = Math.floor(minX / EXTENT); tx <= Math.floor(maxX / EXTENT); tx++) {
      for (let ty = Math.floor(minY / EXTENT); ty <= Math.floor(maxY / EXTENT); ty++) {
        const tile = tiles.get(`${tx}/${ty}`);
        if (!tile) continue;
        const ox = tx * EXTENT;
        const oy = ty * EXTENT;
        const local = rings.map((ring) => ring.map(([x, y]): Pos => [x - ox, y - oy]));
        const inside = minX - ox >= -BUFFER && maxX - ox <= EXTENT + BUFFER && minY - oy >= -BUFFER && maxY - oy <= EXTENT + BUFFER;
        // a cut can leave a point or a line (a wall that only touches the margin of this tile): that is no shape of the tile
        const cut = (inside ? local : local.map((ring) => clipRing(ring, -BUFFER, EXTENT + BUFFER))).map(cleanTileRing);
        if (cut[0].length === 0) continue;
        tile.shapes.push({ props: shape.props, areaM2: shape.areaM2, rings: cut.filter((ring) => ring.length > 0) });
      }
    }
  }
  return [...tiles.values()];
}

/** True for a building inside all six city sheets: the map draws buildings only outside the sheet of the map that shows, so never this one. */
function neverDrawn(props: Record<string, number>): boolean {
  return SHEET_IDS.every((_, k) => props[`s${k}`] === 1);
}

/** Share of its buildings a tile over the limit loses per try. */
const FIT_STEP = 0.05;

interface Fit { bytes: Uint8Array; leftOut: number; neverDrawn: number; smallestKeptM2?: number }

/**
 * The bytes of a tile of buildings, under the limit. When all of them do not fit, buildings are
 * left out until they do: first the ones the map never draws (inside all six city sheets), the
 * smallest first, then the smallest of the others.
 */
function fitTile(shapes: CutTile['shapes'], limit: number): Fit {
  let bytes = encodeTile(shapes);
  if (bytes.length <= limit) return { bytes, leftOut: 0, neverDrawn: 0 };
  const hidden = new Map(shapes.map((shape) => [shape, neverDrawn(shape.props)]));
  // what goes first comes last
  const order = [...shapes].sort((a, b) => Number(hidden.get(a)) - Number(hidden.get(b)) || b.areaM2 - a.areaM2 || compareRings(a.rings, b.rings));
  let keep = order.length;
  while (bytes.length > limit && keep > 0) {
    keep = Math.min(keep - 1, Math.floor(keep * (1 - FIT_STEP)));
    bytes = encodeTile(order.slice(0, keep));
  }
  if (bytes.length > limit) throw new Error(`a tile without any building is ${bytes.length} bytes, over the limit of ${limit}`);
  const gone = order.slice(keep);
  const goneHidden = gone.filter((shape) => hidden.get(shape)).length;
  const keptToDraw = order.slice(0, keep).filter((shape) => !hidden.get(shape));
  return {
    bytes,
    leftOut: gone.length,
    neverDrawn: goneHidden,
    // only worth saying when a building that can be drawn had to go
    smallestKeptM2: gone.length > goneHidden && keptToDraw.length > 0 ? Math.round(keptToDraw[keptToDraw.length - 1].areaM2 * 10) / 10 : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// The stage

export interface BuildingsOpts {
  /** The register's outlines, one building per line. Default `data/work/geo/bag-buildings.jsonl.gz`. */
  buildingsFile?: string;
  /** Default `data/out`. */
  outDir?: string;
  /** Largest tile file, in bytes. Default 500,000. */
  maxTileBytes?: number;
  /** Minutes to wait for the six outlines, looking once a minute. Default 0: fail at once. */
  waitMinutes?: number;
  /** For tests: stands in for waiting. */
  sleepImpl?: (ms: number) => Promise<void>;
  /** Progress lines. */
  log?: (line: string) => void;
}

export interface ZoomReport {
  z: number;
  what: 'squares' | 'buildings';
  /** Tile files written, the ones without a building included. */
  tiles: number;
  /** Tiles without a building. */
  empty: number;
  /** Polygons in the tiles; a building at the edge of a tile is in both. */
  polygons: number;
  bytes: number;
  gzipBytes: number;
  largest: { tile: string; bytes: number; gzipBytes: number };
}

export interface BuildingsReport {
  buildings: {
    /** Lines of the input. */
    read: number;
    /** Never built, not finished or entered by mistake. */
    notABuilding: number;
    /** Without a usable outline. */
    noOutline: number;
    /** Standing or demolished, with an outline: these are in the tiles of zoom 14 and 15. */
    drawn: number;
    withYear: number;
    withoutYear: number;
    /** Of the drawn ones, under 40 m2: left out at zoom 12 and 13 and of the squares. */
    small: number;
    /** Drawn buildings with their centre inside each city sheet. */
    inSheet: Record<string, number>;
    earliestYear?: number;
    latestYear?: number;
  };
  squares: { sizeM: number; minAreaM2: number; count: number; withYear: number; withoutYear: number };
  zooms: ZoomReport[];
  largest: { tile: string; bytes: number; gzipBytes: number };
  maxTileBytes: number;
  /**
   * Tiles that left out buildings to stay under the limit: how many, how many of those the map
   * never draws anyway (inside all six city sheets), and, when a building that can be drawn had
   * to go, the size of the smallest one of those that stayed.
   */
  fitted: { tile: string; leftOut: number; neverDrawn: number; smallestKeptM2?: number }[];
  /** West, south, east, north: every building lies inside, and every tile that touches it is on disk. */
  bounds: [number, number, number, number];
  /** SHA-256 of each outline file the sheets were read from. */
  outlines: Record<string, string>;
  part: BuildingsPart;
}

interface Drawn {
  rings: Pos[][];
  centre: Pos;
  year: number | 'unknown';
  mask: number;
  areaM2: number;
  props: Record<string, number>;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The six sheets, looked for once a minute for as long as asked. */
async function sheetsWhenThere(dir: string, waitMinutes: number, sleep: (ms: number) => Promise<void>, log: (line: string) => void): Promise<(Sheet & { sha256: string })[]> {
  for (let minute = 0; ; minute++) {
    try {
      return await loadSheetFiles(dir);
    } catch (e) {
      if (!(e instanceof MissingOutlinesError) || minute >= waitMinutes) throw e;
      log(`outlines not there yet (${e.missing.join(', ')}); looking again in a minute (${minute + 1} of ${waitMinutes})`);
      await sleep(60_000);
    }
  }
}

function usableRings(rings: unknown): Pos[][] | null {
  if (!Array.isArray(rings) || !Array.isArray(rings[0]) || rings[0].length < 3) return null;
  return rings as Pos[][];
}

/** Makes the tiles, the part file and the report. Throws `MissingOutlinesError` before anything is written when an outline is missing. */
export async function runBuildings(opts: BuildingsOpts = {}): Promise<BuildingsReport> {
  const outDir = opts.outDir ?? OUT;
  const buildingsFile = opts.buildingsFile ?? join(WORK, 'geo', 'bag-buildings.jsonl.gz');
  const limit = opts.maxTileBytes ?? MAX_TILE_BYTES;
  const log = opts.log ?? (() => {});
  const tilesDir = join(outDir, 'tiles');

  const sheets = await sheetsWhenThere(join(tilesDir, 'outlines'), opts.waitMinutes ?? 0, opts.sleepImpl ?? realSleep, log);
  if (!existsSync(buildingsFile)) {
    throw new Error(`${buildingsFile} is not there: the buildings of the register are made by stage build:geo (after fetch:geo)`);
  }

  // 1. Read the buildings: year, sheets, size.
  const maskOf = fastMask(sheets);
  const propsOf = new Map<string, Record<string, number>>();
  const drawn: Drawn[] = [];
  const counts: BuildingsReport['buildings'] = {
    read: 0, notABuilding: 0, noOutline: 0, drawn: 0, withYear: 0, withoutYear: 0, small: 0,
    inSheet: Object.fromEntries(SHEET_IDS.map((id) => [id, 0])),
  };
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for await (const b of readJsonl<BagBuilding>(buildingsFile)) {
    counts.read++;
    if (!isIndexedStatus(b.status)) {
      counts.notABuilding++;
      continue;
    }
    const rings = usableRings(b.rings);
    if (!rings) {
      counts.noOutline++;
      continue;
    }
    const centre = polygonCentroid(rings[0]);
    const year = buildingYear(b.year);
    const mask = maskOf(centre);
    const key = `${year}|${mask}`;
    let props = propsOf.get(key);
    if (!props) {
      props = buildingProps(b.year, mask);
      propsOf.set(key, props);
    }
    const area = areaM2(rings);
    drawn.push({ rings, centre, year, mask, areaM2: area, props });
    counts.drawn++;
    if (year === 'unknown') counts.withoutYear++;
    else {
      counts.withYear++;
      if (counts.earliestYear === undefined || year < counts.earliestYear) counts.earliestYear = year;
      if (counts.latestYear === undefined || year > counts.latestYear) counts.latestYear = year;
    }
    if (area < SMALL_BUILDING_M2) counts.small++;
    SHEET_IDS.forEach((id, k) => {
      if (mask & (1 << k)) counts.inSheet[id]++;
    });
    for (const [lon, lat] of rings[0]) {
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }
  if (drawn.length === 0) throw new Error(`${buildingsFile} holds no building that stands or stood`);
  const bounds: BuildingsReport['bounds'] = [Math.floor(west * 1e4) / 1e4, Math.floor(south * 1e4) / 1e4, Math.ceil(east * 1e4) / 1e4, Math.ceil(north * 1e4) / 1e4];
  log(`${counts.read} buildings read, ${counts.drawn} stand or stood (${counts.withYear} with a year, ${counts.withoutYear} without)`);

  // 2. Cut and write, into a folder next to the final one.
  const finalDir = join(tilesDir, 'buildings');
  const newDir = join(tilesDir, 'buildings.new');
  const oldDir = join(tilesDir, 'buildings.old');
  await fsp.rm(newDir, { recursive: true, force: true });
  await fsp.rm(oldDir, { recursive: true, force: true });
  const zooms: ZoomReport[] = [];
  const fitted: BuildingsReport['fitted'] = [];
  let squareCounts: BuildingsReport['squares'];
  try {
    const writeZoom = async (z: number, what: ZoomReport['what'], tiles: CutTile[]): Promise<void> => {
      const report: ZoomReport = { z, what, tiles: 0, empty: 0, polygons: 0, bytes: 0, gzipBytes: 0, largest: { tile: '', bytes: 0, gzipBytes: 0 } };
      for (const tile of tiles) {
        const name = `${z}/${tile.x}/${tile.y}`;
        let bytes: Uint8Array;
        if (what === 'squares') {
          bytes = encodeTile(tile.shapes);
          if (bytes.length > limit) throw new Error(`tile ${name} of squares is ${bytes.length} bytes, over the limit of ${limit}: squares cannot be left out`);
        } else {
          const fit = fitTile(tile.shapes, limit);
          bytes = fit.bytes;
          if (fit.leftOut > 0) fitted.push({ tile: name, leftOut: fit.leftOut, neverDrawn: fit.neverDrawn, smallestKeptM2: fit.smallestKeptM2 });
          report.polygons -= fit.leftOut;
        }
        const folder = join(newDir, String(z), String(tile.x));
        await fsp.mkdir(folder, { recursive: true });
        await fsp.writeFile(join(folder, `${tile.y}.pbf`), bytes);
        const gzipBytes = gzipSync(bytes).length;
        report.tiles++;
        if (bytes.length === EMPTY_TILE.length) report.empty++;
        report.polygons += tile.shapes.length;
        report.bytes += bytes.length;
        report.gzipBytes += gzipBytes;
        if (bytes.length > report.largest.bytes) report.largest = { tile: name, bytes: bytes.length, gzipBytes };
      }
      zooms.push(report);
      log(`zoom ${z}: ${report.tiles} tiles (${report.empty} empty), ${report.bytes} bytes (${report.gzipBytes} gzip), largest ${report.largest.tile} with ${report.largest.bytes}`);
    };
    const corners = (z: number): [{ x: number; y: number }, { x: number; y: number }] => [lonLatToTile(bounds[0], bounds[3], z), lonLatToTile(bounds[2], bounds[1], z)];

    // squares of zoom 10 and 11
    const squares = squaresOf(drawn.filter((b) => b.areaM2 >= SMALL_BUILDING_M2));
    squareCounts = {
      sizeM: SQUARE_M,
      minAreaM2: SMALL_BUILDING_M2,
      count: squares.length,
      withYear: squares.filter((s) => s.year !== 'unknown').length,
      withoutYear: squares.filter((s) => s.year === 'unknown').length,
    };
    const squareShapes = squares.map((s): WorldShape => {
      const key = `${s.year}|${s.mask}`;
      let props = propsOf.get(key);
      if (!props) {
        props = buildingProps(s.year, s.mask);
        propsOf.set(key, props);
      }
      return { props, areaM2: SQUARE_M * SQUARE_M, rings: [squareRing(s.i, s.j)] };
    });
    for (const z of SQUARE_ZOOMS) await writeZoom(z, 'squares', cutTiles(squareShapes, z, ...corners(z)));

    // one polygon per building at zoom 12 to 15
    for (const plan of OUTLINE_ZOOMS) {
      const shapes: WorldShape[] = [];
      for (const b of drawn) {
        if (b.areaM2 < plan.minAreaM2) continue;
        const rings = simplifyOutline(b.rings, plan.toleranceM);
        if (rings.length > 0) shapes.push({ props: b.props, areaM2: b.areaM2, rings });
      }
      await writeZoom(plan.z, 'buildings', cutTiles(shapes, plan.z, ...corners(plan.z)));
    }

    // 3. Put the new folder in place of the old one.
    if (existsSync(finalDir)) await fsp.rename(finalDir, oldDir);
    await fsp.rename(newDir, finalDir);
    await fsp.rm(oldDir, { recursive: true, force: true });
  } catch (e) {
    await fsp.rm(newDir, { recursive: true, force: true });
    throw e;
  }

  // 4. The part for maps.json and the report.
  const part: BuildingsPart = { tiles: [TILE_TEMPLATE], minzoom: MIN_ZOOM, maxzoom: MAX_ZOOM, layer: LAYER, sheets: [...SHEET_IDS], bounds };
  const outlines = Object.fromEntries(sheets.map((s) => [s.id, s.sha256]));
  const largest = zooms.reduce((best, zoom) => (zoom.largest.bytes > best.bytes ? zoom.largest : best), { tile: '', bytes: 0, gzipBytes: 0 });
  const report: BuildingsReport = { buildings: counts, squares: squareCounts, zooms, largest, maxTileBytes: limit, fitted, bounds, outlines, part };
  await writeFileAtomic(join(tilesDir, 'parts', 'buildings.json'), JSON.stringify({ buildings: part, outlines }, null, 2) + '\n');
  await writeFileAtomic(join(outDir, 'report', 'maps-buildings.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

/** The report as lines of text. */
export function formatReport(report: BuildingsReport): string {
  const b = report.buildings;
  const lines = [
    `buildings: ${b.read} read, ${b.drawn} drawn (${b.withYear} with a year, ${b.earliestYear ?? '-'} to ${b.latestYear ?? '-'}; ${b.withoutYear} without), ` +
      `${b.notABuilding} never built or not finished, ${b.noOutline} without an outline, ${b.small} under ${SMALL_BUILDING_M2} m2`,
    `inside a city sheet: ${SHEET_IDS.map((id, k) => `s${k} ${id} ${b.inSheet[id]}`).join(', ')}`,
    `squares of ${report.squares.sizeM} m: ${report.squares.count} (${report.squares.withYear} with a year, ${report.squares.withoutYear} without)`,
    'zoom  what        tiles  empty  polygons       bytes        gzip  largest tile (bytes, gzip)',
  ];
  for (const z of report.zooms) {
    lines.push(
      `${String(z.z).padStart(4)}  ${z.what.padEnd(9)}  ${String(z.tiles).padStart(5)}  ${String(z.empty).padStart(5)}  ${String(z.polygons).padStart(8)}  ` +
        `${String(z.bytes).padStart(10)}  ${String(z.gzipBytes).padStart(10)}  ${z.largest.tile} (${z.largest.bytes}, ${z.largest.gzipBytes})`,
    );
  }
  const sum = (pick: (z: ZoomReport) => number): number => report.zooms.reduce((total, z) => total + pick(z), 0);
  lines.push(` all  ${''.padEnd(9)}  ${String(sum((z) => z.tiles)).padStart(5)}  ${String(sum((z) => z.empty)).padStart(5)}  ${String(sum((z) => z.polygons)).padStart(8)}  ${String(sum((z) => z.bytes)).padStart(10)}  ${String(sum((z) => z.gzipBytes)).padStart(10)}`);
  lines.push(`largest tile: ${report.largest.tile}, ${report.largest.bytes} bytes (${report.largest.gzipBytes} gzip); limit ${report.maxTileBytes}`);
  if (report.fitted.length === 0) lines.push('no tile had to leave out buildings to fit');
  for (const fit of report.fitted) {
    lines.push(
      `tile ${fit.tile} left out ${fit.leftOut} buildings to fit: ${fit.neverDrawn} inside all six city sheets (never drawn)` +
        (fit.leftOut > fit.neverDrawn ? `, and the ${fit.leftOut - fit.neverDrawn} smallest of the others (smallest kept: ${fit.smallestKeptM2 ?? '-'} m2)` : ''),
    );
  }
  lines.push(`bounds: ${report.bounds.join(', ')}`);
  return lines.join('\n');
}

/** `--wait-minutes N`: how long to wait for the outlines. */
export function parseArgs(args: string[]): { waitMinutes: number } {
  let waitMinutes = 0;
  for (let i = 0; i < args.length; i++) {
    let value: string | undefined;
    if (args[i] === '--wait-minutes') value = args[++i];
    else if (args[i].startsWith('--wait-minutes=')) value = args[i].slice('--wait-minutes='.length);
    else throw new Error(`maps:buildings: unknown argument "${args[i]}" (known: --wait-minutes N)`);
    if (value === undefined || !/^\d+$/.test(value)) throw new Error('maps:buildings: --wait-minutes needs a whole number of minutes');
    waitMinutes = Number(value);
  }
  return { waitMinutes };
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  'maps:buildings': async (args) => {
    const { waitMinutes } = parseArgs(args);
    const report = await runBuildings({ waitMinutes, log: (line) => process.stderr.write(`[buildings] ${line}\n`) });
    console.log(formatReport(report));
    console.log(`\nWritten: ${join(OUT, 'tiles', 'buildings')}, ${join(OUT, 'tiles', 'parts', 'buildings.json')}, ${join(OUT, 'report', 'maps-buildings.json')}`);
  },
};
