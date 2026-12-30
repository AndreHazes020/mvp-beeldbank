/**
 * City map outlines (stage `maps:outlines`).
 *
 * The six city maps are scans of paper sheets inside a rectangle of tiles. Around the sheet the
 * tiles are filled: pure black, pure white, transparent, and on the 1625 map a grey band along
 * two sides. This stage finds where the sheet really is and writes it as one polygon per map:
 *
 *   data/out/tiles/outlines/<id>.geojson   a Feature with one Polygon (holes allowed), with `bbox`
 *   data/out/tiles/parts/city.json         the six city entries for maps.json
 *   data/out/report/maps-outlines.json     what was measured, per map and zoom
 *
 * How: the tiles are walked from the lowest zoom of each map down to tile zoom 15, starting at
 * the tiles of table 3A of the maps contract. A tile that is fill all over, or that the host does
 * not have (404) or refuses (403), ends its branch. A tile of zoom 14 that is map all over is not
 * looked at more closely. Every tile that is read paints its part of a grid of blocks (8 by 8
 * pixels of zoom 15, about 23 m): the share of each block that is map. A coarser tile paints
 * first and a finer one paints over it, so a refused tile leaves what its parent showed.
 *
 * From the grid: the largest piece is kept, small holes are closed, the edge is traced between
 * the middles of the blocks (so a straight edge is found to a fraction of a block), and the line
 * is thinned to at most 400 points.
 *
 * The tiles are read for measuring only. Requests go to one host, through politeFetch, and every
 * answer (also "not there" and "refused") is kept under data/raw/maps/, so a second run sends
 * nothing. To ask again for a tile that was refused, remove its `.403` file there.
 */
import { existsSync, readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import sharp from 'sharp';
import type { MapEntry } from '../../../shared/maps-config.ts';
import { OUT, RAW } from '../config.ts';
import { writeFileAtomic } from '../lib/files.ts';
import { GATE_DIR, HttpError, politeFetch } from '../lib/http.ts';
import { CITY_MAPS } from './check.ts';

// ---------------------------------------------------------------------------------------------
// The six maps

/** The only host this stage and the copy stage send requests to. */
export const ATM_HOST = 'images.huygens.knaw.nl';
/** The tile zoom the outline is measured at. */
export const OUTLINE_ZOOM = 15;
/** A block is this many pixels of the outline zoom on a side. */
export const BLOCK_PX = 8;
/** An outline never has more points than this, all rings together. */
export const MAX_POINTS = 400;
/** A block counts as map when at least this share of its pixels is map. */
export const MAP_SHARE = 0.5;
/** A hole of fewer blocks than this is closed. */
export const MIN_HOLE_BLOCKS = 16;
/** The traced edge is thinned without moving it more than this many blocks, as long as the points allow. */
export const BASE_TOLERANCE_BLOCKS = 0.25;
/** A tile of zoom 14 whose every block is at least this much map is taken as map all over. */
const WHOLE_MAP_SHARE = 0.75;
const TILE_PX = 256;

/** Which pixels are fill. */
export interface FillRule {
  /** Every channel at or below this: black fill. */
  dark: number;
  /** Every channel at or above this: white fill. */
  light: number;
  /** A flat colour that is fill too (the grey band of the 1625 sheet). */
  grey?: [number, number, number];
}

export interface CitySheet {
  /** The id in maps.json. */
  id: MapEntry['id'];
  /** The name of the map in the address of its tiles. */
  layer: string;
  year: number;
  maker: string;
  /** `{z}/{x}/{y}` address of the tiles on the source's server. */
  template: string;
  ext: 'png' | 'jpeg';
  /** Tile zooms the source has. */
  minzoom: number;
  maxzoom: number;
  /** The highest tile zoom the app asks the source for, when that is lower than `maxzoom`. */
  appMaxzoom?: number;
  /** The box of the sheet as the maps contract measured it (west, south, east, north). */
  contractBounds: [number, number, number, number];
  /** The tiles to start from: zoom, and the first and last column and row. */
  start: { z: number; x: [number, number]; y: [number, number] };
  /** True: the app gets its own copy (design rule 19). */
  own: boolean;
  /** The Kadaster map that shows outside the sheet (design rule 16). */
  under: MapEntry['id'];
  fill: FillRule;
}

const PNG_FILL: FillRule = { dark: 8, light: 250 };

/** What the map check does not know: ids, start tiles (table 3A of the maps contract), rules 16 and 19. */
const SHEET_EXTRA: Record<string, Pick<CitySheet, 'id' | 'start' | 'own' | 'under' | 'fill' | 'appMaxzoom'>> = {
  berckenrode: { id: 'berckenrode-1625', start: { z: 14, x: [8413, 8416], y: [5382, 5385] }, own: true, under: 'kadaster-1815', fill: { ...PNG_FILL, grey: [186, 191, 194] } },
  debroen: { id: 'debroen-1724', start: { z: 14, x: [8412, 8417], y: [5382, 5386] }, own: true, under: 'kadaster-1815', fill: PNG_FILL },
  // a JPEG: black and white are never quite pure
  loman: { id: 'loman-1876', start: { z: 12, x: [2103, 2104], y: [1345, 1346] }, own: true, under: 'kadaster-1850', fill: { dark: 16, light: 248 } },
  'pw-1909': { id: 'pw-1909', start: { z: 12, x: [2103, 2104], y: [1345, 1346] }, own: true, under: 'kadaster-1850', fill: PNG_FILL },
  // above zoom 17 this map is another series of sheets with large gaps (pitfall A4 of the maps contract)
  'pw-1943': { id: 'pw-1943', start: { z: 12, x: [2102, 2104], y: [1345, 1347] }, own: false, under: 'kadaster-1850', fill: PNG_FILL, appMaxzoom: 17 },
  'pw-1985': { id: 'pw-1985', start: { z: 12, x: [2102, 2105], y: [1344, 1347] }, own: false, under: 'kadaster-1965', fill: PNG_FILL },
};

/** The six city maps, oldest first: address, format and zooms as the map check of step 1 has them. */
export const CITY_SHEETS: CitySheet[] = CITY_MAPS.map((map) => {
  const extra = SHEET_EXTRA[map.id];
  if (!extra) throw new Error(`outlines: no start tiles for the map "${map.id}"`);
  return {
    ...extra,
    layer: map.id,
    year: map.year,
    maker: map.title,
    template: map.template,
    ext: map.template.endsWith('.jpeg') ? 'jpeg' : 'png',
    minzoom: map.minzoom,
    maxzoom: map.maxzoom,
    contractBounds: map.bounds,
  };
});

// ---------------------------------------------------------------------------------------------
// Pixels and positions

type Pt = [number, number];

const WORLD_M = 40075016.686;

/** A position as pixels of a tile zoom (256 px tiles, y counted from the top). */
export function lonLatToPixel(lon: number, lat: number, zoom: number): Pt {
  const size = TILE_PX * 2 ** zoom;
  const s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * size, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size];
}

export function pixelToLonLat(px: number, py: number, zoom: number): Pt {
  const size = TILE_PX * 2 ** zoom;
  const lon = (px / size) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / size))) * 180) / Math.PI;
  return [lon, lat];
}

/** Is this pixel fill (not map)? */
export function isFill(r: number, g: number, b: number, a: number, fill: FillRule): boolean {
  if (a < 128) return true;
  if (r <= fill.dark && g <= fill.dark && b <= fill.dark) return true;
  if (r >= fill.light && g >= fill.light && b >= fill.light) return true;
  if (fill.grey) {
    const [gr, gg, gb] = fill.grey;
    if (Math.abs(r - gr) <= 3 && Math.abs(g - gg) <= 3 && Math.abs(b - gb) <= 3) return true;
  }
  return false;
}

/**
 * The share of map per block of `blockPx` by `blockPx` pixels, row by row. `rgba` holds rows of
 * `width` pixels.
 */
export function mapShare(rgba: Uint8Array, blockPx: number, fill: FillRule, width: number = TILE_PX): Float32Array {
  const height = rgba.length / 4 / width;
  const cols = width / blockPx;
  const rows = height / blockPx;
  if (!Number.isInteger(cols) || !Number.isInteger(rows)) throw new Error(`mapShare: ${width} by ${height} pixels do not divide into blocks of ${blockPx}`);
  const counts = new Uint32Array(cols * rows);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / blockPx) * cols;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (!isFill(rgba[at], rgba[at + 1], rgba[at + 2], rgba[at + 3], fill)) counts[row + Math.floor(x / blockPx)]++;
    }
  }
  const share = new Float32Array(cols * rows);
  for (let i = 0; i < share.length; i++) share[i] = counts[i] / (blockPx * blockPx);
  return share;
}

// ---------------------------------------------------------------------------------------------
// Tiles: from disk when they are there, from the host otherwise

export type TileAnswer =
  | { ok: true; rgba: Uint8Array; bytes: number; fromDisk: boolean }
  | { ok: false; status: 403 | 404; fromDisk: boolean };

export interface SourceCounts {
  /** Requests really sent in this run. */
  requests: number;
  /** Answers taken from disk. */
  fromDisk: number;
  /** Tiles with a picture. */
  ok: number;
  /** Tiles the host does not have (404). */
  missing: number;
  /** Tiles the host refuses (403). */
  forbidden: number;
  /** Bytes of the pictures, from disk or not. */
  bytes: number;
}

export interface TileSource {
  counts: SourceCounts;
  /** One tile, decoded to 256 by 256 pixels RGBA. Never asks for the same tile twice. */
  get(sheet: Pick<CitySheet, 'template'>, z: number, x: number, y: number): Promise<TileAnswer>;
  /** Where the answer for a tile is kept. */
  pathOf(sheet: Pick<CitySheet, 'template'>, z: number, x: number, y: number): string;
}

export interface SourceOpts {
  /** Folder that keeps the answers, by host and path. Default data/raw/maps. */
  rawDir?: string;
  /** For tests: stands in for the network. */
  fetchImpl?: typeof fetch;
  /** For tests: stands in for waiting. */
  sleepImpl?: (ms: number) => Promise<void>;
  /** Progress lines. */
  log?: (line: string) => void;
}

/** A request, the first one or one a redirect asks for, was about to leave for another host. */
export class OtherHostError extends Error {
  constructor(target: string) {
    super(`not requested: the address is on another host than ${ATM_HOST} (${target})`);
    this.name = 'OtherHostError';
  }
}

function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.hostname.toLowerCase() : `${parsed.protocol}//${parsed.hostname.toLowerCase()}`;
  } catch {
    return '';
  }
}

/** politeFetch follows a redirect to any host it does not refuse; this stage talks to one host only. */
function onlyOneHost(inner: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (hostOf(url) !== ATM_HOST) throw new OtherHostError(hostOf(url) || url);
    return inner(input, init);
  }) as typeof fetch;
}

export function tileUrl(template: string, z: number, x: number, y: number): string {
  return template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

async function decodeTile(body: Buffer, what: string): Promise<Uint8Array> {
  const { data, info } = await sharp(body).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== TILE_PX || info.height !== TILE_PX || info.channels !== 4) {
    throw new Error(`${what}: expected a picture of ${TILE_PX} by ${TILE_PX} pixels, got ${info.width} by ${info.height}`);
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export function openTileSource(opts: SourceOpts = {}): TileSource {
  const rawDir = resolve(opts.rawDir ?? join(RAW, 'maps'));
  const counts: SourceCounts = { requests: 0, fromDisk: 0, ok: 0, missing: 0, forbidden: 0, bytes: 0 };
  const inner = opts.fetchImpl ?? globalThis.fetch;
  const fetchImpl = onlyOneHost((input, init) => {
    counts.requests++;
    return inner(input, init);
  });
  // as politeFetch itself does it: real requests take turns with other processes, a stand-in does not
  const gateDir = opts.fetchImpl ? null : GATE_DIR;

  const pathOf: TileSource['pathOf'] = (sheet, z, x, y) => {
    const url = tileUrl(sheet.template, z, x, y);
    if (hostOf(url) !== ATM_HOST) throw new OtherHostError(hostOf(url) || url);
    const parsed = new URL(url);
    const path = resolve(join(rawDir, parsed.hostname, ...parsed.pathname.split('/').filter((part) => part !== '')));
    if (!path.startsWith(rawDir + sep)) throw new Error(`outlines: ${url} would be kept outside ${rawDir}`);
    return path;
  };

  const get: TileSource['get'] = async (sheet, z, x, y) => {
    const url = tileUrl(sheet.template, z, x, y);
    const cachePath = pathOf(sheet, z, x, y);
    const onDisk = existsSync(cachePath) || existsSync(cachePath + '.404');
    if (!onDisk && existsSync(cachePath + '.403')) {
      counts.fromDisk++;
      counts.forbidden++;
      return { ok: false, status: 403, fromDisk: true };
    }
    let result;
    try {
      result = await politeFetch(url, { cachePath, accept404: true, fetchImpl, sleepImpl: opts.sleepImpl, gateDir });
    } catch (e) {
      if (e instanceof HttpError && e.status === 403) {
        // pitfall A3 of the maps contract: a ring of tiles around the 1943 map answers 403. Remembered like a 404.
        await writeFileAtomic(cachePath + '.403', '');
        counts.forbidden++;
        return { ok: false, status: 403, fromDisk: false };
      }
      throw e;
    }
    if (result.fromCache) counts.fromDisk++;
    if (result.status === 404) {
      counts.missing++;
      return { ok: false, status: 404, fromDisk: result.fromCache };
    }
    let rgba: Uint8Array;
    try {
      rgba = await decodeTile(result.body, url);
    } catch (e) {
      // not a picture: do not keep it, so that the next run asks again
      await fsp.rm(cachePath, { force: true });
      throw new Error(`${url}: the answer is not a usable picture (${(e as Error).message}); it was not kept`, { cause: e });
    }
    counts.ok++;
    counts.bytes += result.body.length;
    return { ok: true, rgba, bytes: result.body.length, fromDisk: result.fromCache };
  };

  return { counts, get, pathOf };
}

// ---------------------------------------------------------------------------------------------
// Measuring one sheet

export interface ZoomTally {
  z: number;
  /** Tiles asked for (from the host or from disk). */
  asked: number;
  /** Tiles with map on them. */
  map: number;
  /** Tiles that are fill all over. */
  fill: number;
  /** Tiles the host does not have (404) or refuses (403). */
  missing: number;
  forbidden: number;
  /** Bytes of the tiles with map on them. */
  mapBytes: number;
}

/** Share of map per block, for the rectangle of tiles a sheet starts from. */
export interface ShareGrid {
  /** Tile zoom of the pixels the blocks are counted in. */
  zoom: number;
  blockPx: number;
  /** Tile numbers (of `zoom`) of the top left corner. */
  x0: number;
  y0: number;
  /** Blocks across and down. */
  cols: number;
  rows: number;
  /** Row by row: 0 fill, 1 map. */
  share: Float32Array;
  /** What was read, per zoom. */
  tally?: ZoomTally[];
}

export async function measureSheet(sheet: CitySheet, source: TileSource, log: (line: string) => void = () => {}): Promise<ShareGrid> {
  const { start } = sheet;
  if (start.z > OUTLINE_ZOOM) throw new Error(`outlines: ${sheet.id} starts above zoom ${OUTLINE_ZOOM}`);
  const up = 2 ** (OUTLINE_ZOOM - start.z);
  const blocksPerTile = TILE_PX / BLOCK_PX;
  const x0 = start.x[0] * up;
  const y0 = start.y[0] * up;
  const cols = (start.x[1] - start.x[0] + 1) * up * blocksPerTile;
  const rows = (start.y[1] - start.y[0] + 1) * up * blocksPerTile;
  const share = new Float32Array(cols * rows);
  const tally: ZoomTally[] = [];

  let level: [number, number][] = [];
  for (let y = start.y[0]; y <= start.y[1]; y++) for (let x = start.x[0]; x <= start.x[1]; x++) level.push([x, y]);

  for (let z = start.z; z <= OUTLINE_ZOOM && level.length > 0; z++) {
    const t: ZoomTally = { z, asked: 0, map: 0, fill: 0, missing: 0, forbidden: 0, mapBytes: 0 };
    tally.push(t);
    const next: [number, number][] = [];
    // one pixel of this zoom is `scale` pixels of the outline zoom on a side
    const scale = 2 ** (OUTLINE_ZOOM - z);
    const blockPx = BLOCK_PX / scale;
    for (const [x, y] of level) {
      const answer = await source.get(sheet, z, x, y);
      t.asked++;
      if (t.asked % 50 === 0) log(`${sheet.id}: zoom ${z}, ${t.asked} of ${level.length} tiles`);
      if (!answer.ok) {
        if (answer.status === 403) t.forbidden++;
        else t.missing++;
        continue; // what the parent showed stays
      }
      // below one pixel per block (a start zoom under 12) a block takes the nearest pixel
      const tileShare = blockPx >= 1 ? mapShare(answer.rgba, blockPx, sheet.fill) : mapShare(answer.rgba, 1, sheet.fill);
      const perTile = blockPx >= 1 ? TILE_PX / blockPx : TILE_PX;
      const blocksAcross = blocksPerTile * scale; // blocks of the grid this tile covers, on a side
      const gx = (x * scale - x0) * blocksPerTile;
      const gy = (y * scale - y0) * blocksPerTile;
      let any = false;
      let lowest = 1;
      for (let j = 0; j < blocksAcross; j++) {
        const from = Math.floor((j * perTile) / blocksAcross) * perTile;
        for (let i = 0; i < blocksAcross; i++) {
          const v = tileShare[from + Math.floor((i * perTile) / blocksAcross)];
          share[(gy + j) * cols + gx + i] = v;
          if (v > 0) any = true;
          if (v < lowest) lowest = v;
        }
      }
      if (!any) {
        t.fill++;
        continue;
      }
      t.map++;
      t.mapBytes += answer.bytes;
      if (z === OUTLINE_ZOOM) continue;
      if (z === OUTLINE_ZOOM - 1 && lowest >= WHOLE_MAP_SHARE) continue; // map all over: the finer tiles would say the same
      next.push([2 * x, 2 * y], [2 * x + 1, 2 * y], [2 * x, 2 * y + 1], [2 * x + 1, 2 * y + 1]);
    }
    level = next;
  }
  return { zoom: OUTLINE_ZOOM, blockPx: BLOCK_PX, x0, y0, cols, rows, share, tally };
}

// ---------------------------------------------------------------------------------------------
// From the grid to one outline

export interface Cleaned {
  share: Float32Array;
  /** Pieces of map that were dropped because a larger one exists, and the blocks in them. */
  droppedGroups: number;
  droppedBlocks: number;
  /** Holes that were closed because they are smaller than the limit. */
  filledHoles: number;
  /** Holes that stay. */
  holes: number;
}

/**
 * Keeps the largest piece of map (blocks that touch by a side belong together), and closes every
 * hole of fewer than `minHoleBlocks` blocks. A hole is fill that does not reach the edge of the
 * grid, also not by a corner.
 */
export function cleanShare(share: Float32Array, cols: number, rows: number, threshold: number, minHoleBlocks: number): Cleaned {
  const n = cols * rows;
  const out = Float32Array.from(share);
  const label = new Int32Array(n).fill(-1);
  const stack: number[] = [];
  const isMap = (i: number): boolean => out[i] >= threshold;

  // pieces of map
  const sizes: number[] = [];
  for (let seed = 0; seed < n; seed++) {
    if (!isMap(seed) || label[seed] >= 0) continue;
    const id = sizes.length;
    let size = 0;
    label[seed] = id;
    stack.push(seed);
    while (stack.length > 0) {
      const at = stack.pop() as number;
      size++;
      const x = at % cols;
      const y = (at - x) / cols;
      const visit = (to: number): void => {
        if (isMap(to) && label[to] < 0) {
          label[to] = id;
          stack.push(to);
        }
      };
      if (x > 0) visit(at - 1);
      if (x + 1 < cols) visit(at + 1);
      if (y > 0) visit(at - cols);
      if (y + 1 < rows) visit(at + cols);
    }
    sizes.push(size);
  }
  let largest = -1;
  for (let id = 0; id < sizes.length; id++) if (largest < 0 || sizes[id] > sizes[largest]) largest = id;
  let droppedBlocks = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] >= 0 && label[i] !== largest) {
      out[i] = 0;
      droppedBlocks++;
    }
  }

  // holes: fill that does not reach the edge of the grid
  const seen = new Uint8Array(n);
  let filledHoles = 0;
  let holes = 0;
  for (let seed = 0; seed < n; seed++) {
    if (isMap(seed) || seen[seed]) continue;
    const members: number[] = [];
    let open = false;
    seen[seed] = 1;
    stack.push(seed);
    while (stack.length > 0) {
      const at = stack.pop() as number;
      members.push(at);
      const x = at % cols;
      const y = (at - x) / cols;
      if (x === 0 || y === 0 || x === cols - 1 || y === rows - 1) open = true;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const to = ny * cols + nx;
          if (!isMap(to) && !seen[to]) {
            seen[to] = 1;
            stack.push(to);
          }
        }
      }
    }
    if (open) continue;
    if (members.length < minHoleBlocks) {
      for (const at of members) out[at] = 1;
      filledHoles++;
    } else {
      holes++;
    }
  }
  return { share: out, droppedGroups: Math.max(0, sizes.length - 1), droppedBlocks, filledHoles, holes };
}

/**
 * The edges between map and fill as closed rings (first point repeated at the end), in blocks:
 * the middle of block (i, j) is at (i + 0.5, j + 0.5). The line runs between the middles of
 * neighbouring blocks, at the spot where the share would pass `threshold`. Around the grid lies
 * fill. Two blocks of map that touch only by a corner are not joined.
 */
export function traceRings(share: Float32Array, cols: number, rows: number, threshold: number): Pt[][] {
  const W = cols + 2;
  const value = (i: number, j: number): number => (i < 0 || j < 0 || i >= cols || j >= rows ? 0 : share[j * cols + i]);
  const inside = (i: number, j: number): boolean => value(i, j) >= threshold;
  // an edge between two neighbouring middles: H from (i, j) to (i + 1, j), V from (i, j) to (i, j + 1)
  const H = (i: number, j: number): number => ((j + 1) * W + (i + 1)) * 2;
  const V = (i: number, j: number): number => ((j + 1) * W + (i + 1)) * 2 + 1;
  const cross = (a: number, b: number): number => {
    const t = (threshold - a) / (b - a);
    return Math.min(1, Math.max(0, t));
  };
  const pointOf = (key: number): Pt => {
    const vertical = key % 2 === 1;
    const cell = (key - (vertical ? 1 : 0)) / 2;
    const i = (cell % W) - 1;
    const j = Math.floor(cell / W) - 1;
    if (vertical) return [i + 0.5, j + 0.5 + cross(value(i, j), value(i, j + 1))];
    return [i + 0.5 + cross(value(i, j), value(i + 1, j)), j + 0.5];
  };

  // every piece of line goes from one edge of a cell to another, with the map on its left hand
  const next = new Map<number, number>();
  for (let cj = -1; cj < rows; cj++) {
    for (let ci = -1; ci < cols; ci++) {
      const kind = (inside(ci, cj) ? 8 : 0) | (inside(ci + 1, cj) ? 4 : 0) | (inside(ci + 1, cj + 1) ? 2 : 0) | (inside(ci, cj + 1) ? 1 : 0);
      if (kind === 0 || kind === 15) continue;
      const T = H(ci, cj);
      const B = H(ci, cj + 1);
      const L = V(ci, cj);
      const R = V(ci + 1, cj);
      switch (kind) {
        case 1: next.set(B, L); break;
        case 2: next.set(R, B); break;
        case 3: next.set(R, L); break;
        case 4: next.set(T, R); break;
        case 5: next.set(T, R); next.set(B, L); break;
        case 6: next.set(T, B); break;
        case 7: next.set(T, L); break;
        case 8: next.set(L, T); break;
        case 9: next.set(B, T); break;
        case 10: next.set(L, T); next.set(R, B); break;
        case 11: next.set(R, T); break;
        case 12: next.set(L, R); break;
        case 13: next.set(B, R); break;
        case 14: next.set(L, B); break;
      }
    }
  }

  const rings: Pt[][] = [];
  const done = new Set<number>();
  for (const first of next.keys()) {
    if (done.has(first)) continue;
    const ring: Pt[] = [];
    let at = first;
    do {
      done.add(at);
      const p = pointOf(at);
      const last = ring[ring.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) ring.push(p);
      const to = next.get(at);
      if (to === undefined) throw new Error('traceRings: an edge does not close');
      at = to;
    } while (at !== first);
    if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
    if (ring.length < 3) continue;
    ring.push([ring[0][0], ring[0][1]]);
    rings.push(ring);
  }
  return rings;
}

function distanceToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

interface Stretch { ring: number; from: number; to: number; far: number; dist: number }

function stretchOf(ring: number, points: Pt[], from: number, to: number): Stretch {
  let far = -1;
  let dist = -1;
  for (let i = from + 1; i < to; i++) {
    const d = distanceToSegment(points[i], points[from], points[to]);
    if (d > dist) {
      dist = d;
      far = i;
    }
  }
  return { ring, from, to, far, dist };
}

/**
 * Thins closed rings: the point that lies farthest from the thinned line is put back first, until
 * no point is farther off than `tolerance` or `maxPoints` points are in use (all rings together,
 * the repeated first point of each ring counted). Returns the rings and how far the farthest
 * point that was left out lies from the line.
 */
export function thinRings(rings: Pt[][], tolerance: number, maxPoints: number = Infinity): { rings: Pt[][]; off: number } {
  const kept: Set<number>[] = [];
  const stretches: Stretch[] = [];
  let used = 0;
  rings.forEach((points, r) => {
    const n = points.length - 1; // points[n] repeats points[0]
    let far = 0;
    let dist = -1;
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(points[i][0] - points[0][0], points[i][1] - points[0][1]);
      if (d > dist) {
        dist = d;
        far = i;
      }
    }
    kept.push(new Set([0, far, n]));
    used += 3;
    if (far > 0) stretches.push(stretchOf(r, points, 0, far), stretchOf(r, points, far, n));
  });

  const distinct = (r: number): number => kept[r].size - 1;
  for (;;) {
    // a ring needs three different points before anything else counts
    let pick = -1;
    let pickNeedy = false;
    for (let s = 0; s < stretches.length; s++) {
      const stretch = stretches[s];
      if (stretch.far < 0) continue;
      const needy = distinct(stretch.ring) < 3;
      if (pick < 0 || (needy && !pickNeedy) || (needy === pickNeedy && stretch.dist > stretches[pick].dist)) {
        pick = s;
        pickNeedy = needy;
      }
    }
    if (pick < 0) break;
    const stretch = stretches[pick];
    if (!pickNeedy && (stretch.dist <= tolerance || used + 1 > maxPoints)) break;
    kept[stretch.ring].add(stretch.far);
    used++;
    const points = rings[stretch.ring];
    stretches.splice(pick, 1, stretchOf(stretch.ring, points, stretch.from, stretch.far), stretchOf(stretch.ring, points, stretch.far, stretch.to));
  }

  let off = 0;
  for (const stretch of stretches) if (stretch.far >= 0 && stretch.dist > off) off = stretch.dist;
  return {
    rings: rings.map((points, r) => [...kept[r]].sort((a, b) => a - b).map((i) => [points[i][0], points[i][1]] as Pt)),
    off,
  };
}

/** One closed ring, thinned without moving it more than `tolerance`. */
export function simplifyRing(ring: Pt[], tolerance: number): Pt[] {
  return thinRings([ring], tolerance).rings[0];
}

function signedArea(ring: Pt[]): number {
  let twice = 0;
  for (let i = 0; i + 1 < ring.length; i++) twice += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return twice / 2;
}

function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const side = (p: Pt, q: Pt, r: Pt): number => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** How many pairs of sides of these rings cross each other. 0 for a sound polygon. */
export function countCrossings(rings: Pt[][]): number {
  const sides: [Pt, Pt][] = [];
  for (const ring of rings) for (let i = 0; i + 1 < ring.length; i++) sides.push([ring[i], ring[i + 1]]);
  let crossings = 0;
  for (let i = 0; i < sides.length; i++) {
    for (let j = i + 1; j < sides.length; j++) {
      if (segmentsCross(sides[i][0], sides[i][1], sides[j][0], sides[j][1])) crossings++;
    }
  }
  return crossings;
}

export interface Outline {
  /** The outer ring first, then the holes. Positions `[lon, lat]` with 6 decimals; first point repeated at the end. */
  rings: Pt[][];
  /** Points of all rings together. */
  points: number;
  /** West, south, east, north. */
  bounds: [number, number, number, number];
  /** Area of the sheet without its holes. */
  areaKm2: number;
  /** Smaller pieces of map that are not part of the outline, their blocks and their area. */
  droppedGroups: number;
  droppedBlocks: number;
  droppedKm2: number;
  filledHoles: number;
  holes: number;
  /** Points of the traced edge before thinning. */
  tracedPoints: number;
  /** How far the thinned line lies from the traced edge at most, in blocks and in metres. */
  offBlocks: number;
  offM: number;
  /** Sides of the outline that cross each other. Must be 0. */
  crossings: number;
}

export function outlineFromGrid(grid: ShareGrid, opts: { maxPoints?: number; minHoleBlocks?: number; tolerance?: number } = {}): Outline {
  const { cols, rows, blockPx, zoom } = grid;
  const cleaned = cleanShare(grid.share, cols, rows, MAP_SHARE, opts.minHoleBlocks ?? MIN_HOLE_BLOCKS);
  const traced = traceRings(cleaned.share, cols, rows, MAP_SHARE);
  if (traced.length === 0) throw new Error('outlines: no map found on these tiles');
  // the outer ring is the largest; every other ring is a hole in it
  traced.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  const tracedPoints = traced.reduce((sum, ring) => sum + ring.length, 0);
  const thinned = thinRings(traced, opts.tolerance ?? BASE_TOLERANCE_BLOCKS, opts.maxPoints ?? MAX_POINTS);

  const toLonLat = (p: Pt): Pt => {
    const [lon, lat] = pixelToLonLat(grid.x0 * TILE_PX + p[0] * blockPx, grid.y0 * TILE_PX + p[1] * blockPx, zoom);
    return [Number(lon.toFixed(6)), Number(lat.toFixed(6))];
  };
  const rings = thinned.rings.map((ring, r) => {
    const out: Pt[] = [];
    for (const p of ring.slice(0, -1).map(toLonLat)) {
      const last = out[out.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
    }
    out.push([out[0][0], out[0][1]]);
    // the outer ring against the clock, a hole with it, as GeoJSON asks
    const area = signedArea(out);
    if ((r === 0 && area < 0) || (r > 0 && area > 0)) out.reverse();
    return out;
  });

  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of rings[0]) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  const pixelM = (WORLD_M * Math.cos((((south + north) / 2) * Math.PI) / 180)) / (TILE_PX * 2 ** zoom);
  const blockKm2 = (blockPx * pixelM) ** 2 / 1e6;
  let blocks = 0;
  thinned.rings.forEach((ring, r) => {
    blocks += (r === 0 ? 1 : -1) * Math.abs(signedArea(ring));
  });

  return {
    rings,
    points: rings.reduce((sum, ring) => sum + ring.length, 0),
    bounds: [west, south, east, north],
    areaKm2: blocks * blockKm2,
    droppedGroups: cleaned.droppedGroups,
    droppedBlocks: cleaned.droppedBlocks,
    droppedKm2: cleaned.droppedBlocks * blockKm2,
    filledHoles: cleaned.filledHoles,
    holes: rings.length - 1,
    tracedPoints,
    offBlocks: thinned.off,
    offM: thinned.off * blockPx * pixelM,
    crossings: countCrossings(rings),
  };
}

// ---------------------------------------------------------------------------------------------
// The entries for maps.json

/** An own copy of a map, as the copy stage reports it. */
export interface OwnCopy {
  minzoom: number;
  maxzoom: number;
  bounds: [number, number, number, number];
  /** Tiles with map on them. 0: there is no usable copy. */
  contentTiles: number;
}

/**
 * The six city entries of maps.json. A map with an own copy points at `/data/tiles/<id>/`; every
 * other map points at the source's server. Bounds come from the own copy, else from the outline,
 * else from the maps contract.
 */
export function cityEntries(
  sheets: CitySheet[],
  outlines: Map<string, { bounds: [number, number, number, number] }>,
  own: Map<string, OwnCopy>,
): MapEntry[] {
  return sheets.map((sheet): MapEntry => {
    const copy = sheet.own ? own.get(sheet.id) : undefined;
    const hasCopy = copy !== undefined && copy.contentTiles > 0;
    const measured = outlines.get(sheet.id)?.bounds;
    return {
      id: sheet.id,
      year: sheet.year,
      kind: 'city',
      name: { nl: `kaart van ${sheet.year}`, en: `map of ${sheet.year}` },
      // the source asks for a mention of where the tiles come from
      credit: `${sheet.maker}, ${sheet.year} · Amsterdam Time Machine (Webmapper, Islands of Meaning, CLARIAH)`,
      tiles: [hasCopy ? `/data/tiles/${sheet.id}/{z}/{x}/{y}.webp` : sheet.template],
      minzoom: hasCopy ? copy.minzoom : sheet.minzoom,
      maxzoom: hasCopy ? copy.maxzoom : (sheet.appMaxzoom ?? sheet.maxzoom),
      bounds: hasCopy ? copy.bounds : (measured ?? sheet.contractBounds),
      outline: `/data/tiles/outlines/${sheet.id}.geojson`,
      under: sheet.under,
      live: !hasCopy,
      ok: true,
    };
  });
}

/** The box of an outline file that is on disk, or undefined. */
export function readOutlineBounds(path: string): [number, number, number, number] | undefined {
  try {
    const file = JSON.parse(readFileSync(path, 'utf8')) as { bbox?: unknown };
    if (Array.isArray(file.bbox) && file.bbox.length === 4 && file.bbox.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      return file.bbox as [number, number, number, number];
    }
  } catch {
    // no file, or not ours
  }
  return undefined;
}

/** The own copies the copy stage reported last time, by map id. Empty when it has not run. */
export function readOwnCopies(outDir: string): Map<string, OwnCopy> {
  const copies = new Map<string, OwnCopy>();
  try {
    const report = JSON.parse(readFileSync(join(outDir, 'report', 'maps-mirror.json'), 'utf8')) as { maps?: { id?: unknown; copy?: OwnCopy }[] };
    for (const map of report.maps ?? []) {
      if (typeof map.id === 'string' && map.copy && existsSync(join(outDir, 'tiles', map.id))) copies.set(map.id, map.copy);
    }
  } catch {
    // the copy stage has not run
  }
  return copies;
}

/** Writes `tiles/parts/city.json` from what is on disk: the outlines and, when there are any, the own copies. */
export async function writeCityPart(outDir: string, sheets: CitySheet[], own: Map<string, OwnCopy> = readOwnCopies(outDir)): Promise<MapEntry[]> {
  const outlines = new Map<string, { bounds: [number, number, number, number] }>();
  for (const sheet of sheets) {
    const bounds = readOutlineBounds(join(outDir, 'tiles', 'outlines', `${sheet.id}.geojson`));
    if (bounds) outlines.set(sheet.id, { bounds });
  }
  const maps = cityEntries(sheets, outlines, own);
  await writeFileAtomic(join(outDir, 'tiles', 'parts', 'city.json'), JSON.stringify({ maps }, null, 2) + '\n');
  return maps;
}

// ---------------------------------------------------------------------------------------------
// The stage

export interface OutlineOpts extends SourceOpts {
  /** Where `tiles/` and `report/` go. Default data/out. */
  outDir?: string;
  /** The maps of the part file. Default: the six city maps. */
  sheets?: CitySheet[];
  /** Measure only these (ids). Default: every map of `sheets`. */
  only?: string[];
}

export interface OutlineReport {
  /** Requests sent in this run. */
  requests: number;
  fromDisk: number;
  maps: (Omit<Outline, 'rings'> & { id: string; year: number; file: string; requests: number; tally: ZoomTally[] })[];
}

function outlineFile(sheet: CitySheet, outline: Outline): string {
  const feature = {
    type: 'Feature',
    bbox: outline.bounds,
    properties: { id: sheet.id, year: sheet.year, points: outline.points, areaKm2: Number(outline.areaKm2.toFixed(3)), holes: outline.holes },
    geometry: { type: 'Polygon', coordinates: outline.rings },
  };
  return JSON.stringify(feature) + '\n';
}

export async function runOutlines(opts: OutlineOpts = {}): Promise<OutlineReport> {
  const outDir = opts.outDir ?? OUT;
  const sheets = opts.sheets ?? CITY_SHEETS;
  const log = opts.log ?? (() => {});
  const source = openTileSource(opts);
  const maps: OutlineReport['maps'] = [];

  // the maps that stay on the source's server first: their outlines are waited for by the frame tiles
  const order = sheets.filter((sheet) => opts.only === undefined || opts.only.includes(sheet.id)).sort((a, b) => Number(a.own) - Number(b.own));
  for (const sheet of order) {
    const before = source.counts.requests;
    const grid = await measureSheet(sheet, source, log);
    const outline = outlineFromGrid(grid);
    const file = join(outDir, 'tiles', 'outlines', `${sheet.id}.geojson`);
    await writeFileAtomic(file, outlineFile(sheet, outline));
    const { rings: _rings, ...numbers } = outline;
    maps.push({ id: sheet.id, year: sheet.year, file, requests: source.counts.requests - before, ...numbers, tally: grid.tally ?? [] });
    log(
      `${sheet.id}: ${outline.points} points, ${outline.areaKm2.toFixed(2)} km2, ${outline.holes} holes, ` +
        `${outline.droppedGroups} smaller pieces left out (${outline.droppedKm2.toFixed(3)} km2), off by at most ${outline.offM.toFixed(1)} m, ` +
        `${source.counts.requests - before} requests; written ${file}`,
    );
  }
  maps.sort((a, b) => sheets.findIndex((s) => s.id === a.id) - sheets.findIndex((s) => s.id === b.id));

  await writeCityPart(outDir, sheets);
  const report: OutlineReport = { requests: source.counts.requests, fromDisk: source.counts.fromDisk, maps };
  await writeFileAtomic(join(outDir, 'report', 'maps-outlines.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

function argValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

/** The sheets named after `--only` (ids, comma separated), or all of them. */
export function pickSheets(args: string[], sheets: CitySheet[] = CITY_SHEETS): CitySheet[] {
  const only = argValue(args, '--only');
  if (only === undefined) return sheets;
  const ids = only.split(',').map((id) => id.trim());
  const unknown = ids.filter((id) => !sheets.some((s) => s.id === id));
  if (unknown.length > 0) throw new Error(`unknown map: ${unknown.join(', ')} (there are: ${sheets.map((s) => s.id).join(', ')})`);
  return sheets.filter((s) => ids.includes(s.id));
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  /** `maps:outlines [--only id,id] [--out folder]` */
  'maps:outlines': async (args) => {
    const report = await runOutlines({
      outDir: argValue(args, '--out'),
      only: args.includes('--only') ? pickSheets(args).map((sheet) => sheet.id) : undefined,
      log: (line) => process.stderr.write(`[outlines] ${line}\n`),
    });
    for (const map of report.maps) {
      console.log(
        `${map.id.padEnd(17)} ${String(map.points).padStart(3)} points  ${map.areaKm2.toFixed(2).padStart(7)} km2  ${map.holes} holes  ` +
          `box ${map.bounds.join(', ')}  off <= ${map.offM.toFixed(1)} m  crossings ${map.crossings}`,
      );
    }
    console.log(`${report.requests} requests sent, ${report.fromDisk} answers from disk.`);
  },
};
