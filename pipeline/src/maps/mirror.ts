/**
 * Own copies of the old city maps (stage `maps:mirror`, design rule 19).
 *
 * The maps of 1625, 1724, 1876 and 1909 are copied to `data/out/tiles/<id>/{z}/{x}/{y}.webp`, so
 * the app does not depend on someone else's server for them. The maps of 1943 and 1985 are not
 * copied; the app loads those from the source.
 *
 * Per map, with the outline that stage `maps:outlines` wrote:
 *
 * 1. The tiles are walked from the lowest zoom the source has down to tile zoom 17. Only tiles
 *    that touch the outline are asked for, and only below a tile that had map on it: a tile that
 *    is fill all over, that the host does not have (404) or that it refuses (403) ends its branch.
 * 2. In every tile the fill is made transparent: everything outside the outline; in a strip of
 *    one block along the inside of the outline every pixel that is still fill (the outline is a
 *    thinned line, the edge of the paper is not); and deeper inside every solid patch of fill (a
 *    gap between two sheets that is too small to be a hole in the outline). The rest is kept.
 * 3. Overview tiles from the source's lowest zoom down to tile zoom 11 are made by halving: one
 *    pixel is the mean of four, transparent pixels left out of the colour.
 * 4. Every tile that touches the box of the outline exists afterwards, at every zoom from 11 to
 *    17: a tile without map is the same small transparent tile each time, so the app never meets
 *    a missing file. Files in the map's folder that are not part of this set are removed.
 *
 * Writes `data/out/report/maps-mirror.json` and `data/out/tiles/parts/city.json`. Requests go to
 * one host through politeFetch; the answers are kept under data/raw/maps/, shared with the outline
 * stage, so a second run sends nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { OUT } from '../config.ts';
import { writeFileAtomic } from '../lib/files.ts';
import {
  BLOCK_PX,
  CITY_SHEETS,
  OUTLINE_ZOOM,
  type CitySheet,
  type FillRule,
  type OwnCopy,
  type SourceOpts,
  isFill,
  lonLatToPixel,
  openTileSource,
  pickSheets,
  readOwnCopies,
  writeCityPart,
} from './outlines.ts';

/** The highest tile zoom that is copied. */
export const COPY_MAXZOOM = 17;
/** Overviews are made down to this tile zoom. */
export const OVERVIEW_MINZOOM = 11;
export const WEBP_QUALITY = 82;
/** Along the inside of the outline, fill is cleared pixel by pixel in a strip this many blocks wide. */
export const STRIP_BLOCKS = 1;

const TILE_PX = 256;
const TILE_PIXELS = TILE_PX * TILE_PX;

type Pt = [number, number];
type Box = [number, number, number, number];

// ---------------------------------------------------------------------------------------------
// The outline

/** The rings of an outline file (`[lon, lat]`, outer ring first) and its box (west, south, east, north). */
export function readOutline(path: string): { rings: Pt[][]; bounds: Box } {
  let file: { type?: string; bbox?: unknown; geometry?: { type?: string; coordinates?: unknown } };
  try {
    file = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`no outline at ${path} (${(e as Error).message}): run stage maps:outlines first`);
  }
  const rings = file.geometry?.type === 'Polygon' ? (file.geometry.coordinates as Pt[][]) : undefined;
  if (!Array.isArray(rings) || rings.length === 0 || rings.some((ring) => !Array.isArray(ring) || ring.length < 4)) {
    throw new Error(`${path}: not an outline (a Feature with one Polygon is expected)`);
  }
  let bounds: Box;
  if (Array.isArray(file.bbox) && file.bbox.length === 4 && file.bbox.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    bounds = file.bbox as Box;
  } else {
    const lons = rings[0].map((p) => p[0]);
    const lats = rings[0].map((p) => p[1]);
    bounds = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  }
  return { rings, bounds };
}

/** The rings in pixels of a tile zoom. */
export function ringsAtZoom(rings: Pt[][], zoom: number): Pt[][] {
  return rings.map((ring) => ring.map(([lon, lat]) => lonLatToPixel(lon, lat, zoom)));
}

/** The tiles of a zoom that a box touches: first and last column and row. */
export function tilesOfBox(bounds: Box, zoom: number): { x0: number; x1: number; y0: number; y1: number } {
  const [left, top] = lonLatToPixel(bounds[0], bounds[3], zoom);
  const [right, bottom] = lonLatToPixel(bounds[2], bounds[1], zoom);
  return { x0: Math.floor(left / TILE_PX), x1: Math.floor(right / TILE_PX), y0: Math.floor(top / TILE_PX), y1: Math.floor(bottom / TILE_PX) };
}

/**
 * One byte per pixel of a tile: 1 when the middle of the pixel lies inside the outline (inside
 * the outer ring and in no hole), else 0. `ringsPx` are in pixels of the tile's zoom.
 */
export function insideMask(ringsPx: Pt[][], tileX: number, tileY: number): Uint8Array {
  const mask = new Uint8Array(TILE_PIXELS);
  const ox = tileX * TILE_PX;
  const oy = tileY * TILE_PX;
  // the sides that pass the rows of this tile
  const sides: [number, number, number, number][] = [];
  for (const ring of ringsPx) {
    for (let k = 0; k + 1 < ring.length; k++) {
      const [ax, ay] = ring[k];
      const [bx, by] = ring[k + 1];
      if (Math.max(ay, by) <= oy || Math.min(ay, by) >= oy + TILE_PX || ay === by) continue;
      sides.push([ax, ay, bx, by]);
    }
  }
  if (sides.length === 0) return mask;
  const crossings: number[] = [];
  for (let j = 0; j < TILE_PX; j++) {
    const y = oy + j + 0.5;
    crossings.length = 0;
    for (const [ax, ay, bx, by] of sides) {
      if (ay <= y === by <= y) continue;
      crossings.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
    }
    if (crossings.length === 0) continue;
    crossings.sort((a, b) => a - b);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      // pixels whose middle ox + i + 0.5 lies in [from, to)
      const first = Math.max(0, Math.ceil(crossings[k] - ox - 0.5));
      const last = Math.min(TILE_PX - 1, Math.ceil(crossings[k + 1] - ox - 0.5) - 1);
      for (let i = first; i <= last; i++) mask[j * TILE_PX + i] = 1;
    }
  }
  return mask;
}

function pointInRings(ringsPx: Pt[][], x: number, y: number): boolean {
  let inside = false;
  for (const ring of ringsPx) {
    for (let k = 0; k + 1 < ring.length; k++) {
      const [ax, ay] = ring[k];
      const [bx, by] = ring[k + 1];
      if (ay <= y !== by <= y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) inside = !inside;
    }
  }
  return inside;
}

/** Does the line from a to b pass through the box? (Liang and Barsky's clipping test.) */
function segmentInBox(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay);
}

/** Does the outline touch this tile: does a side of it run through the tile, or does the tile lie wholly inside? */
export function tileTouches(ringsPx: Pt[][], tileX: number, tileY: number): boolean {
  const x0 = tileX * TILE_PX;
  const y0 = tileY * TILE_PX;
  const x1 = x0 + TILE_PX;
  const y1 = y0 + TILE_PX;
  for (const ring of ringsPx) {
    for (let k = 0; k + 1 < ring.length; k++) {
      if (segmentInBox(ring[k][0], ring[k][1], ring[k + 1][0], ring[k + 1][1], x0, y0, x1, y1)) return true;
    }
  }
  return pointInRings(ringsPx, x0 + TILE_PX / 2, y0 + TILE_PX / 2);
}

// ---------------------------------------------------------------------------------------------
// One tile

export interface Cleared {
  rgba: Uint8Array;
  /** Pixels that are still visible. */
  kept: number;
  /** Pixels made transparent because they lie outside the outline. */
  clearedOutside: number;
  /** Fill pixels made transparent in the strip along the inside of the outline. */
  clearedStrip: number;
  /** Fill pixels made transparent deeper inside, because they are part of a solid patch of fill. */
  clearedSolid: number;
}

/**
 * The fill pixels that are part of a solid patch: a patch that holds at least one square of three
 * by three fill pixels. A line of one or two pixels and a single dot are not solid. Beyond the
 * edge of the tile the nearest pixel of the tile is taken.
 */
function solidFill(isFillPixel: Uint8Array): Uint8Array {
  const W = TILE_PX;
  // a pixel is in the core when it and its eight neighbours are fill: first along the row, then down the column
  const row = new Uint8Array(TILE_PIXELS);
  for (let j = 0; j < W; j++) {
    const from = j * W;
    for (let i = 0; i < W; i++) {
      const p = from + i;
      row[p] = isFillPixel[p] & isFillPixel[i > 0 ? p - 1 : p] & isFillPixel[i < W - 1 ? p + 1 : p];
    }
  }
  const core = new Uint8Array(TILE_PIXELS);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const p = j * W + i;
      core[p] = row[p] & row[j > 0 ? p - W : p] & row[j < W - 1 ? p + W : p];
    }
  }
  // the patch: the core and the fill pixels right around it
  const wide = new Uint8Array(TILE_PIXELS);
  for (let j = 0; j < W; j++) {
    const from = j * W;
    for (let i = 0; i < W; i++) {
      const p = from + i;
      wide[p] = core[p] | (i > 0 ? core[p - 1] : 0) | (i < W - 1 ? core[p + 1] : 0);
    }
  }
  const solid = new Uint8Array(TILE_PIXELS);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const p = j * W + i;
      solid[p] = (wide[p] | (j > 0 ? wide[p - W] : 0) | (j < W - 1 ? wide[p + W] : 0)) & isFillPixel[p];
    }
  }
  return solid;
}

/**
 * A copy of the pixels of a tile with the fill made transparent:
 *
 * - every pixel outside the outline;
 * - inside the outline, every fill pixel that lies less than `stripPx` pixels from the line of
 *   the outline (the line is thinned, the edge of the paper is not);
 * - inside the outline, every fill pixel that is part of a solid patch of fill (a gap between two
 *   sheets that was too small to become a hole in the outline).
 *
 * A thin black line or a black dot of the map itself stays, except in the strip.
 */
export function clearFill(rgba: Uint8Array, ringsPx: Pt[][], tileX: number, tileY: number, fill: FillRule, stripPx: number): Cleared {
  const out = Uint8Array.from(rgba);
  const mask = insideMask(ringsPx, tileX, tileY);
  const ox = tileX * TILE_PX;
  const oy = tileY * TILE_PX;
  // the sides of the outline that come near this tile
  const near: [number, number, number, number][] = [];
  if (stripPx > 0) {
    for (const ring of ringsPx) {
      for (let k = 0; k + 1 < ring.length; k++) {
        const [ax, ay] = ring[k];
        const [bx, by] = ring[k + 1];
        if (segmentInBox(ax, ay, bx, by, ox - stripPx, oy - stripPx, ox + TILE_PX + stripPx, oy + TILE_PX + stripPx)) near.push([ax, ay, bx, by]);
      }
    }
  }
  const isFillPixel = new Uint8Array(TILE_PIXELS);
  let fillInside = 0;
  for (let p = 0; p < TILE_PIXELS; p++) {
    const at = p * 4;
    if (isFill(out[at], out[at + 1], out[at + 2], out[at + 3], fill)) {
      isFillPixel[p] = 1;
      if (mask[p] === 1) fillInside++;
    }
  }
  const solid = fillInside > 0 ? solidFill(isFillPixel) : null;

  const result: Cleared = { rgba: out, kept: 0, clearedOutside: 0, clearedStrip: 0, clearedSolid: 0 };
  for (let p = 0; p < TILE_PIXELS; p++) {
    const at = p * 4;
    let clear = false;
    if (mask[p] === 0) {
      clear = true;
      result.clearedOutside++;
    } else if (isFillPixel[p] === 1) {
      const x = ox + (p % TILE_PX) + 0.5;
      const y = oy + Math.floor(p / TILE_PX) + 0.5;
      for (const [ax, ay, bx, by] of near) {
        const dx = bx - ax;
        const dy = by - ay;
        const length2 = dx * dx + dy * dy;
        const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2));
        if (Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < stripPx) {
          clear = true;
          break;
        }
      }
      if (clear) {
        if (out[at + 3] > 0) result.clearedStrip++;
      } else if (solid !== null && solid[p] === 1) {
        clear = true;
        if (out[at + 3] > 0) result.clearedSolid++;
      }
    }
    if (clear) {
      out[at] = out[at + 1] = out[at + 2] = out[at + 3] = 0;
    } else if (out[at + 3] > 0) {
      result.kept++;
    }
  }
  return result;
}

/**
 * The tile above four tiles (top left, top right, bottom left, bottom right; null for a tile
 * without map): every pixel is the mean of two by two pixels of the child in that quarter. The
 * colour is the mean of the visible pixels only. Null when nothing is visible.
 */
export function overviewTile(children: (Uint8Array | null)[]): Uint8Array | null {
  const out = new Uint8Array(TILE_PIXELS * 4);
  const half = TILE_PX / 2;
  let any = false;
  for (let q = 0; q < 4; q++) {
    const child = children[q];
    if (!child) continue;
    const qx = (q % 2) * half;
    const qy = Math.floor(q / 2) * half;
    for (let j = 0; j < half; j++) {
      for (let i = 0; i < half; i++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let dj = 0; dj < 2; dj++) {
          for (let di = 0; di < 2; di++) {
            const at = ((2 * j + dj) * TILE_PX + 2 * i + di) * 4;
            const alpha = child[at + 3];
            r += child[at] * alpha;
            g += child[at + 1] * alpha;
            b += child[at + 2] * alpha;
            a += alpha;
          }
        }
        if (a === 0) continue;
        const to = ((qy + j) * TILE_PX + qx + i) * 4;
        out[to] = Math.round(r / a);
        out[to + 1] = Math.round(g / a);
        out[to + 2] = Math.round(b / a);
        out[to + 3] = Math.round(a / 4);
        if (out[to + 3] > 0) any = true;
      }
    }
  }
  return any ? out : null;
}

async function encodeTile(rgba: Uint8Array): Promise<Buffer> {
  let opaque = true;
  for (let at = 3; at < rgba.length; at += 4) {
    if (rgba[at] !== 255) {
      opaque = false;
      break;
    }
  }
  const picture = sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), { raw: { width: TILE_PX, height: TILE_PX, channels: 4 } });
  return (opaque ? picture.removeAlpha() : picture).webp({ quality: WEBP_QUALITY, alphaQuality: 100, effort: 4 }).toBuffer();
}

let blankTile: Promise<Buffer> | undefined;

/** The one small tile that stands for "no map here": 256 by 256 transparent pixels. */
export function transparentTile(): Promise<Buffer> {
  blankTile ??= sharp({ create: { width: TILE_PX, height: TILE_PX, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .webp({ lossless: true, effort: 4 })
    .toBuffer();
  return blankTile;
}

// ---------------------------------------------------------------------------------------------
// The stage

export interface MirrorOpts extends SourceOpts {
  /** Where `tiles/` and `report/` are. Default data/out. */
  outDir?: string;
  /** The maps of the part file; those with `own` are copied. Default: the six city maps. */
  sheets?: CitySheet[];
  /** Copy only these (ids). Default: every map with `own`. */
  only?: string[];
  /** Default 17. */
  maxzoom?: number;
  /** Default 11. */
  overviewMinzoom?: number;
}

export interface ZoomCopy {
  z: number;
  /** Tiles asked for (from the host or from disk). */
  asked: number;
  /** Requests really sent in this run. */
  requests: number;
  /** Tiles the host does not have, refuses, or that are fill all over. */
  missing: number;
  forbidden: number;
  allFill: number;
  /** Tiles written with map on them, and their bytes. */
  content: number;
  contentBytes: number;
  /** Bytes of the source tiles behind them. */
  sourceBytes: number;
  /** Transparent tiles written, and their bytes. */
  transparent: number;
  transparentBytes: number;
}

export interface MapCopy {
  id: string;
  year: number;
  requests: number;
  copy: OwnCopy;
  /** Files removed because they are no longer part of the copy. */
  removed: number;
  zooms: ZoomCopy[];
}

export interface MirrorReport {
  /** Requests sent in this run. */
  requests: number;
  fromDisk: number;
  maps: MapCopy[];
}

function newZoom(z: number): ZoomCopy {
  return { z, asked: 0, requests: 0, missing: 0, forbidden: 0, allFill: 0, content: 0, contentBytes: 0, sourceBytes: 0, transparent: 0, transparentBytes: 0 };
}

async function listFiles(folder: string): Promise<string[]> {
  if (!existsSync(folder)) return [];
  const entries = await fsp.readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

async function copyOne(sheet: CitySheet, source: ReturnType<typeof openTileSource>, outDir: string, maxzoom: number, overviewMinzoom: number, log: (line: string) => void): Promise<MapCopy> {
  const outline = readOutline(join(outDir, 'tiles', 'outlines', `${sheet.id}.geojson`));
  const folder = join(outDir, 'tiles', sheet.id);
  const pathOf = (z: number, x: number, y: number): string => join(folder, String(z), String(x), `${y}.webp`);
  const written = new Set<string>();
  const zooms = new Map<number, ZoomCopy>();
  for (let z = Math.min(overviewMinzoom, sheet.minzoom); z <= maxzoom; z++) zooms.set(z, newZoom(z));
  const zoomOf = (z: number): ZoomCopy => zooms.get(z) as ZoomCopy;
  const requestsBefore = source.counts.requests;

  const writeContent = async (z: number, x: number, y: number, rgba: Uint8Array): Promise<void> => {
    const bytes = await encodeTile(rgba);
    await writeFileAtomic(pathOf(z, x, y), bytes);
    written.add(pathOf(z, x, y));
    zoomOf(z).content++;
    zoomOf(z).contentBytes += bytes.length;
  };

  // 1 and 2: from the source's lowest zoom down
  const { start } = sheet;
  let level: [number, number][] = [];
  for (let y = start.y[0]; y <= start.y[1]; y++) for (let x = start.x[0]; x <= start.x[1]; x++) level.push([x, y]);
  /** The cleared pixels of the tiles of the lowest source zoom, for the overviews. */
  let lowest = new Map<string, Uint8Array>();
  for (let z = start.z; z <= maxzoom && level.length > 0; z++) {
    const tally = zoomOf(z);
    const ringsPx = ringsAtZoom(outline.rings, z);
    const stripPx = STRIP_BLOCKS * BLOCK_PX * 2 ** (z - OUTLINE_ZOOM);
    const wanted = level.filter(([x, y]) => tileTouches(ringsPx, x, y));
    const next: [number, number][] = [];
    const before = source.counts.requests;
    for (const [x, y] of wanted) {
      const answer = await source.get(sheet, z, x, y);
      tally.asked++;
      if (tally.asked % 100 === 0) log(`${sheet.id}: zoom ${z}, ${tally.asked} of ${wanted.length} tiles`);
      if (!answer.ok) {
        if (answer.status === 403) tally.forbidden++;
        else tally.missing++;
        continue;
      }
      let anyMap = false;
      for (let at = 0; at < answer.rgba.length; at += 4) {
        if (!isFill(answer.rgba[at], answer.rgba[at + 1], answer.rgba[at + 2], answer.rgba[at + 3], sheet.fill)) {
          anyMap = true;
          break;
        }
      }
      if (!anyMap) {
        tally.allFill++;
        continue;
      }
      const cleared = clearFill(answer.rgba, ringsPx, x, y, sheet.fill, stripPx);
      if (cleared.kept > 0) {
        await writeContent(z, x, y, cleared.rgba);
        tally.sourceBytes += answer.bytes;
        if (z === start.z) lowest.set(`${x}/${y}`, cleared.rgba);
      }
      if (z < maxzoom) next.push([2 * x, 2 * y], [2 * x + 1, 2 * y], [2 * x, 2 * y + 1], [2 * x + 1, 2 * y + 1]);
    }
    tally.requests = source.counts.requests - before;
    log(`${sheet.id}: zoom ${z}: ${tally.asked} tiles asked, ${tally.content} with map, ${tally.requests} requests`);
    level = next;
  }

  // 3: overviews by halving
  for (let z = start.z - 1; z >= overviewMinzoom; z--) {
    const parents = new Map<string, Uint8Array>();
    const seen = new Set<string>();
    for (const key of lowest.keys()) {
      const [cx, cy] = key.split('/').map(Number);
      const px = Math.floor(cx / 2);
      const py = Math.floor(cy / 2);
      if (seen.has(`${px}/${py}`)) continue;
      seen.add(`${px}/${py}`);
      const children = [
        [2 * px, 2 * py],
        [2 * px + 1, 2 * py],
        [2 * px, 2 * py + 1],
        [2 * px + 1, 2 * py + 1],
      ].map(([x, y]) => lowest.get(`${x}/${y}`) ?? null);
      const parent = overviewTile(children);
      if (parent === null) continue;
      await writeContent(z, px, py, parent);
      parents.set(`${px}/${py}`, parent);
    }
    lowest = parents;
  }

  // 4: every tile of the box exists; what does not belong goes
  const blank = await transparentTile();
  for (let z = overviewMinzoom; z <= maxzoom; z++) {
    const box = tilesOfBox(outline.bounds, z);
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        const path = pathOf(z, x, y);
        if (written.has(path)) continue;
        await writeFileAtomic(path, blank);
        written.add(path);
        zoomOf(z).transparent++;
        zoomOf(z).transparentBytes += blank.length;
      }
    }
  }
  let removed = 0;
  for (const path of await listFiles(folder)) {
    if (written.has(path)) continue;
    await fsp.rm(path, { force: true });
    removed++;
  }

  const list = [...zooms.values()].filter((z) => z.z >= overviewMinzoom).sort((a, b) => a.z - b.z);
  const contentTiles = list.reduce((sum, z) => sum + z.content, 0);
  return {
    id: sheet.id,
    year: sheet.year,
    requests: source.counts.requests - requestsBefore,
    copy: { minzoom: overviewMinzoom, maxzoom, bounds: outline.bounds, contentTiles },
    removed,
    zooms: list,
  };
}

export async function runMirror(opts: MirrorOpts = {}): Promise<MirrorReport> {
  const outDir = opts.outDir ?? OUT;
  const sheets = opts.sheets ?? CITY_SHEETS;
  const log = opts.log ?? (() => {});
  const maxzoom = opts.maxzoom ?? COPY_MAXZOOM;
  const overviewMinzoom = opts.overviewMinzoom ?? OVERVIEW_MINZOOM;
  const mine = sheets.filter((sheet) => sheet.own && (opts.only === undefined || opts.only.includes(sheet.id)));
  // before anything is asked for: every outline must be there
  for (const sheet of mine) readOutline(join(outDir, 'tiles', 'outlines', `${sheet.id}.geojson`));

  const source = openTileSource(opts);
  const reportPath = join(outDir, 'report', 'maps-mirror.json');
  // copies of an earlier run that are not made again now stay in the report and the part file
  let earlier: MapCopy[] = [];
  try {
    earlier = ((JSON.parse(readFileSync(reportPath, 'utf8')) as MirrorReport).maps ?? []).filter((map) => !mine.some((sheet) => sheet.id === map.id));
  } catch {
    // no earlier run
  }
  const maps: MapCopy[] = [];
  for (const sheet of mine) {
    const copy = await copyOne(sheet, source, outDir, maxzoom, overviewMinzoom, log);
    maps.push(copy);
    const report: MirrorReport = { requests: source.counts.requests, fromDisk: source.counts.fromDisk, maps: [...earlier, ...maps] };
    await writeFileAtomic(reportPath, JSON.stringify(report, null, 2) + '\n');
    const own = readOwnCopies(outDir);
    await writeCityPart(outDir, sheets, own);
    log(`${sheet.id}: ${copy.copy.contentTiles} tiles with map, ${copy.requests} requests, ${copy.removed} old files removed`);
  }
  if (mine.length === 0) await writeCityPart(outDir, sheets);
  return { requests: source.counts.requests, fromDisk: source.counts.fromDisk, maps };
}

function mb(bytes: number): string {
  return (bytes / 1e6).toFixed(2);
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  /** `maps:mirror [--only id,id] [--out folder]` */
  'maps:mirror': async (args) => {
    const at = args.indexOf('--out');
    const picked = pickSheets(args);
    const report = await runMirror({
      outDir: at >= 0 ? args[at + 1] : undefined,
      only: args.includes('--only') ? picked.map((sheet) => sheet.id) : undefined,
      log: (line) => process.stderr.write(`[mirror] ${line}\n`),
    });
    for (const map of report.maps) {
      console.log(`${map.id}: ${map.requests} requests, ${map.copy.contentTiles} tiles with map, tile zoom ${map.copy.minzoom} to ${map.copy.maxzoom}`);
      for (const z of map.zooms) {
        console.log(
          `  zoom ${String(z.z).padStart(2)}  asked ${String(z.asked).padStart(5)}  with map ${String(z.content).padStart(5)} (${mb(z.contentBytes).padStart(7)} MB, source ${mb(z.sourceBytes).padStart(7)} MB)  ` +
            `transparent ${String(z.transparent).padStart(5)}  refused ${z.forbidden}  not there ${z.missing}  all fill ${z.allFill}`,
        );
      }
    }
    console.log(`${report.requests} requests sent, ${report.fromDisk} answers from disk.`);
  },
};
