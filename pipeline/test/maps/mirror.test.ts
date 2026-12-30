import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetHostState } from '../../src/lib/http.ts';
import {
  COPY_MAXZOOM,
  OVERVIEW_MINZOOM,
  STRIP_BLOCKS,
  WEBP_QUALITY,
  clearFill,
  insideMask,
  overviewTile,
  readOutline,
  ringsAtZoom,
  runMirror,
  stages,
  tileTouches,
  tilesOfBox,
  transparentTile,
} from '../../src/maps/mirror.ts';
import { ATM_HOST, BLOCK_PX, isFill, lonLatToPixel, pixelToLonLat, runOutlines, type CitySheet } from '../../src/maps/outlines.ts';
import { PAPER, onSheet, renderTile, sheetCorners, standInHost, testSheet, testWorld, type World } from './standin-tiles.ts';

let dir: string;
const noSleep = async (): Promise<void> => {};
type Pt = [number, number];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mirror-'));
  resetHostState();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes an outline file from corners given in pixels of zoom 15, with every decimal kept. */
function writeOutline(outDir: string, id: string, ...ringsPx: Pt[][]): Pt[][] {
  const rings = ringsPx.map((ring) => [...ring, ring[0]].map(([px, py]) => pixelToLonLat(px, py, 15)));
  const lons = rings[0].map((p) => p[0]);
  const lats = rings[0].map((p) => p[1]);
  const feature = {
    type: 'Feature',
    bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
    properties: { id },
    geometry: { type: 'Polygon', coordinates: rings },
  };
  mkdirSync(join(outDir, 'tiles', 'outlines'), { recursive: true });
  writeFileSync(join(outDir, 'tiles', 'outlines', `${id}.geojson`), JSON.stringify(feature));
  return rings;
}

async function pixelsOf(path: string): Promise<Uint8Array> {
  const { data, info } = await sharp(readFileSync(path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  expect([info.width, info.height, info.channels]).toEqual([256, 256, 4]);
  return new Uint8Array(data);
}

function tilePath(outDir: string, id: string, z: number, x: number, y: number): string {
  return join(outDir, 'tiles', id, String(z), String(x), `${y}.webp`);
}

function tileOf(url: string): string {
  return /(\d+\/\d+\/\d+)\.(png|jpeg)$/.exec(url)?.[1] ?? url;
}

/** A square ring in pixels. */
function square(x0: number, y0: number, x1: number, y1: number): Pt[] {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
}

interface Run { world: World; sheet: CitySheet; out: string; raw: string; calls: string[]; fetchImpl: typeof fetch }

function setUp(world: World = testWorld(), sheet: CitySheet = testSheet()): Run {
  const host = standInHost(world, sheet);
  return { world, sheet, out: join(dir, 'out'), raw: join(dir, 'raw'), calls: host.calls, fetchImpl: host.fetchImpl };
}

function mirror(run: Run, more: { maxzoom?: number; sheets?: CitySheet[] } = {}): ReturnType<typeof runMirror> {
  return runMirror({ outDir: run.out, rawDir: run.raw, fetchImpl: run.fetchImpl, sleepImpl: noSleep, sheets: more.sheets ?? [run.sheet], maxzoom: more.maxzoom ?? 15 });
}

describe('the numbers of the plan', () => {
  it('copies up to tile zoom 17, makes overviews down to 11, and writes WebP of quality 82', () => {
    expect(COPY_MAXZOOM).toBe(17);
    expect(OVERVIEW_MINZOOM).toBe(11);
    expect(WEBP_QUALITY).toBe(82);
    expect(STRIP_BLOCKS).toBe(1);
  });
});

describe('inside or outside the outline', () => {
  const tile = { x: 16829, y: 10769 };
  const ox = tile.x * 256;
  const oy = tile.y * 256;

  it('marks the pixels whose middle lies inside, and leaves a hole out', () => {
    const outer = square(ox + 10, oy + 20, ox + 200.4, oy + 100.6);
    const hole = square(ox + 50, oy + 40, ox + 60, oy + 50);
    const mask = insideMask([outer, hole], tile.x, tile.y);
    const at = (i: number, j: number): number => mask[j * 256 + i];
    expect(at(9, 50)).toBe(0);
    expect(at(10, 50)).toBe(1);
    expect(at(199, 50)).toBe(1); // middle at 199.5
    expect(at(200, 50)).toBe(0); // middle at 200.5, the edge at 200.4
    expect(at(100, 19)).toBe(0);
    expect(at(100, 20)).toBe(1);
    expect(at(100, 100)).toBe(1); // middle at 100.5, the edge at 100.6
    expect(at(100, 101)).toBe(0);
    expect(at(55, 45)).toBe(0); // in the hole
    expect(at(49, 45)).toBe(1);
    expect(mask.reduce((sum, v) => sum + v, 0)).toBe(190 * 81 - 10 * 10);
  });

  it('follows a slanted edge pixel by pixel', () => {
    const world = testWorld();
    const ring = [...sheetCorners(world), sheetCorners(world)[0]];
    for (const [x, y] of [[16829, 10769], [16828, 10770], [16831, 10769]]) {
      const mask = insideMask([ring], x, y);
      let differ = 0;
      for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) if ((mask[j * 256 + i] === 1) !== onSheet(world, x * 256 + i + 0.5, y * 256 + j + 0.5)) differ++;
      expect(differ).toBe(0);
    }
  });

  it('knows which tiles an outline touches', () => {
    const outer = square(ox + 10, oy + 20, ox + 700, oy + 600);
    const hole = square(ox + 300, oy + 300, ox + 520, oy + 520);
    expect(tileTouches([outer, hole], tile.x, tile.y)).toBe(true); // a corner of the outline lies in it
    expect(tileTouches([outer, hole], tile.x + 1, tile.y)).toBe(true); // wholly inside
    expect(tileTouches([outer, hole], tile.x + 2, tile.y)).toBe(true); // an edge runs through it
    expect(tileTouches([outer, hole], tile.x + 3, tile.y)).toBe(false);
    expect(tileTouches([outer, hole], tile.x - 1, tile.y)).toBe(false);
    expect(tileTouches([outer, hole], tile.x + 1, tile.y + 1)).toBe(true); // the edge of the hole runs through it
    expect(tileTouches([outer, square(ox + 250, oy + 250, ox + 520, oy + 520)], tile.x + 1, tile.y + 3)).toBe(false);
    // a tile wholly inside a hole is not touched
    const wide = square(ox - 1000, oy - 1000, ox + 1000, oy + 1000);
    expect(tileTouches([wide, square(ox - 10, oy - 10, ox + 266, oy + 266)], tile.x, tile.y)).toBe(false);
    expect(tileTouches([wide], tile.x, tile.y)).toBe(true);
  });

  it('scales an outline to the pixels of any zoom', () => {
    const rings = [[pixelToLonLat(ox + 10, oy + 20, 15), pixelToLonLat(ox + 200, oy + 20, 15), pixelToLonLat(ox + 200, oy + 100, 15), pixelToLonLat(ox + 10, oy + 20, 15)]];
    const at15 = ringsAtZoom(rings, 15);
    const at17 = ringsAtZoom(rings, 17);
    expect(at15[0][0][0]).toBeCloseTo(ox + 10, 6);
    expect(at15[0][2][1]).toBeCloseTo(oy + 100, 6);
    expect(at17[0][1][0]).toBeCloseTo((ox + 200) * 4, 5);
    expect(at17[0][1][0]).toBeCloseTo(lonLatToPixel(rings[0][1][0], rings[0][1][1], 17)[0], 6);
  });

  it('lists the tiles of a box', () => {
    const [west, north] = pixelToLonLat(ox + 10, oy + 20, 15);
    const [east, south] = pixelToLonLat(ox + 300, oy + 100, 15);
    expect(tilesOfBox([west, south, east, north], 15)).toEqual({ x0: tile.x, x1: tile.x + 1, y0: tile.y, y1: tile.y });
    expect(tilesOfBox([west, south, east, north], 14)).toEqual({ x0: 8414, x1: 8415, y0: 5384, y1: 5384 });
    expect(tilesOfBox([west, south, east, north], 11)).toEqual({ x0: 1051, x1: 1051, y0: 673, y1: 673 });
  });
});

describe('making the fill of one tile transparent', () => {
  const fill = { dark: 8, light: 250 };
  const tile = { x: 16830, y: 10770 };
  const ox = tile.x * 256;
  const oy = tile.y * 256;
  // paper with ink all over the tile
  const paperWorld = testWorld({ cx: ox + 128, cy: oy + 128, halfA: 4000, halfB: 4000, angle: 0 });
  // paper on the left 100 pixels only, black beside it
  const halfWorld = testWorld({ cx: ox - 300, cy: oy + 128, halfA: 400, halfB: 4000, angle: 0 });

  it('is transparent exactly outside the outline, and leaves the map inside as it was', () => {
    const source = renderTile(paperWorld, 15, tile.x, tile.y);
    const ring: Pt[] = [[ox + 30.2, oy - 50], [ox + 400, oy + 128.3], [ox + 30.2, oy + 300], [ox + 30.2, oy - 50]];
    const mask = insideMask([ring], tile.x, tile.y);
    const cleared = clearFill(source, [ring], tile.x, tile.y, fill, STRIP_BLOCKS * BLOCK_PX);
    let inside = 0;
    for (let p = 0; p < 256 * 256; p++) {
      const ink = isFill(source[p * 4], source[p * 4 + 1], source[p * 4 + 2], source[p * 4 + 3], fill);
      if (mask[p] === 0) {
        expect([...cleared.rgba.subarray(p * 4, p * 4 + 4)]).toEqual([0, 0, 0, 0]);
      } else if (!ink) {
        inside++;
        expect([...cleared.rgba.subarray(p * 4, p * 4 + 4)]).toEqual([...PAPER, 255]);
      }
    }
    expect(inside).toBeGreaterThan(20000);
    expect(cleared.kept).toBe(cleared.rgba.filter((v, k) => k % 4 === 3 && v > 0).length);
    // the source is not changed
    expect([...source]).toEqual([...renderTile(paperWorld, 15, tile.x, tile.y)]);
  });

  it('clears fill that is left in a strip along the inside of the outline, and no ink deeper in', () => {
    const source = renderTile(halfWorld, 15, tile.x, tile.y);
    expect(onSheet(halfWorld, ox + 99.5, oy + 10)).toBe(true);
    expect(onSheet(halfWorld, ox + 100.5, oy + 10)).toBe(false);
    // the outline is 5 pixels too wide on the right: a strip of black is inside it
    const ring = square(ox - 500, oy - 500, ox + 105, oy + 500);
    const strip = STRIP_BLOCKS * BLOCK_PX;
    const cleared = clearFill(source, [ring], tile.x, tile.y, fill, strip);
    const alpha = (i: number, j: number): number => cleared.rgba[(j * 256 + i) * 4 + 3];
    for (let j = 0; j < 256; j++) {
      for (let i = 100; i < 256; i++) expect(alpha(i, j)).toBe(0); // black inside the outline, and everything outside it
      for (let i = 0; i < 100; i++) {
        const p = (j * 256 + i) * 4;
        const ink = source[p] === 0;
        const nearEdge = 105 - (i + 0.5) < strip;
        // paper stays; ink stays too, except in the strip, where black counts as fill
        expect(alpha(i, j)).toBe(ink && nearEdge ? 0 : 255);
      }
    }
    expect(cleared.clearedStrip).toBeGreaterThan(5 * 256);
    // without a strip the black beside the paper still goes (it is a solid patch), the ink near the edge stays
    const plain = clearFill(source, [ring], tile.x, tile.y, fill, 0);
    let inkNearEdge = 0;
    for (let j = 0; j < 256; j++) {
      for (let i = 100; i < 256; i++) expect(plain.rgba[(j * 256 + i) * 4 + 3]).toBe(0);
      for (let i = 90; i < 99; i++) {
        if (source[(j * 256 + i) * 4] !== 0) continue;
        inkNearEdge++;
        expect(plain.rgba[(j * 256 + i) * 4 + 3]).toBe(255);
      }
    }
    expect(inkNearEdge).toBeGreaterThan(50);
    expect(plain.clearedStrip).toBe(0);
    expect(plain.clearedSolid).toBe(5 * 256);
  });

  it('clears a solid patch of fill anywhere inside the outline, and leaves thin black lines and specks alone', () => {
    const band = (from: number, to: number) => (px: number, py: number): boolean => px >= ox + from && px < ox + to && py >= oy + 30 && py < oy + 200;
    const gap = band(60, 66); // a gap between two sheets, six pixels wide
    const thin = band(150, 151);
    const double = band(180, 182);
    const world = testWorld({ cx: ox + 128, cy: oy + 128, halfA: 4000, halfB: 4000, angle: 0, hole: (px, py) => gap(px, py) || thin(px, py) || double(px, py) });
    const source = renderTile(world, 15, tile.x, tile.y);
    expect([...source.subarray((100 * 256 + 62) * 4, (100 * 256 + 62) * 4 + 4)]).toEqual([0, 0, 0, 255]);
    // the outline is far away: no strip in this tile
    const cleared = clearFill(source, [square(ox - 800, oy - 800, ox + 900, oy + 900)], tile.x, tile.y, fill, STRIP_BLOCKS * BLOCK_PX);
    const alpha = (i: number, j: number): number => cleared.rgba[(j * 256 + i) * 4 + 3];
    for (let j = 30; j < 200; j++) {
      for (let i = 60; i < 66; i++) expect(alpha(i, j)).toBe(0);
      expect(alpha(150, j)).toBe(255);
      expect(alpha(180, j)).toBe(255);
      expect(alpha(181, j)).toBe(255);
    }
    // nothing else was cleared: not the ink, not the paper beside the gap
    expect(cleared.kept).toBe(256 * 256 - 6 * 170);
    expect(cleared.clearedSolid).toBe(6 * 170);
    expect(cleared.clearedStrip).toBe(0);
    expect(cleared.clearedOutside).toBe(0);
  });

  it('says so when nothing is left', () => {
    const source = renderTile(halfWorld, 15, tile.x + 1, tile.y); // black all over
    const cleared = clearFill(source, [square(ox - 500, oy - 500, ox + 262, oy + 500)], tile.x + 1, tile.y, fill, 8);
    expect(cleared.kept).toBe(0);
  });
});

describe('an overview tile', () => {
  const flat = (r: number, g: number, b: number, a: number): Uint8Array => {
    const out = new Uint8Array(256 * 256 * 4);
    for (let p = 0; p < 256 * 256; p++) out.set([r, g, b, a], p * 4);
    return out;
  };

  it('is the average of its four children, each in its own quarter', () => {
    const stripes = new Uint8Array(256 * 256 * 4);
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) stripes.set(i % 2 === 0 ? [200, 100, 0, 255] : [100, 200, 50, 255], (j * 256 + i) * 4);
    const parent = overviewTile([flat(10, 20, 30, 255), stripes, null, flat(250, 240, 230, 255)]);
    if (parent === null) throw new Error('no overview');
    const at = (i: number, j: number): number[] => [...parent.subarray((j * 256 + i) * 4, (j * 256 + i) * 4 + 4)];
    expect(at(0, 0)).toEqual([10, 20, 30, 255]); // top left child
    expect(at(127, 127)).toEqual([10, 20, 30, 255]);
    expect(at(128, 0)).toEqual([150, 150, 25, 255]); // top right child: the mean of two stripes
    expect(at(255, 127)).toEqual([150, 150, 25, 255]);
    expect(at(0, 128)).toEqual([0, 0, 0, 0]); // no child at the bottom left
    expect(at(127, 255)).toEqual([0, 0, 0, 0]);
    expect(at(128, 128)).toEqual([250, 240, 230, 255]);
  });

  it('does not let transparent pixels darken the edge', () => {
    const half = new Uint8Array(256 * 256 * 4);
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) if (i % 2 === 0) half.set([200, 100, 40, 255], (j * 256 + i) * 4);
    const parent = overviewTile([half, null, null, null]);
    if (parent === null) throw new Error('no overview');
    expect([...parent.subarray(0, 4)]).toEqual([200, 100, 40, 128]);
  });

  it('is nothing when no child has map on it', () => {
    expect(overviewTile([null, null, null, null])).toBeNull();
    expect(overviewTile([flat(0, 0, 0, 0), null, null, null])).toBeNull();
  });
});

describe('stage maps:mirror', () => {
  it('is offered under that name', () => {
    expect(Object.keys(stages)).toEqual(['maps:mirror']);
  });

  it('refuses to start without the outline', async () => {
    const run = setUp();
    await expect(mirror(run)).rejects.toThrow(/outline/);
    expect(run.calls).toEqual([]);
  });

  it('copies a sheet: every tile of its box is there, map where the sheet is and the same transparent tile elsewhere', async () => {
    const run = setUp();
    const corners = sheetCorners(run.world);
    const rings = writeOutline(run.out, 'pw-1909', corners);
    const report = await mirror(run);
    const blank = await transparentTile();
    expect(blank.length).toBeLessThan(400);
    expect([...(await sharp(blank).ensureAlpha().raw().toBuffer())].every((v) => v === 0)).toBe(true);

    const map = report.maps[0];
    expect(map.id).toBe('pw-1909');
    expect(map.copy).toMatchObject({ minzoom: 11, maxzoom: 15, bounds: readOutline(join(run.out, 'tiles', 'outlines', 'pw-1909.geojson')).bounds });
    expect(map.copy.contentTiles).toBeGreaterThan(10);

    // zoom 15: the sixteen tiles of the box; the sheet touches ten of them (1, 4, 4 and 1 per row)
    const box = tilesOfBox(map.copy.bounds, 15);
    expect(box).toEqual({ x0: 16828, x1: 16831, y0: 10768, y1: 10771 });
    let withMap = 0;
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        const path = tilePath(run.out, 'pw-1909', 15, x, y);
        expect(existsSync(path), path).toBe(true);
        const bytes = readFileSync(path);
        expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF');
        expect(bytes.subarray(8, 12).toString('latin1')).toBe('WEBP');
        if (!bytes.equals(blank)) withMap++;
      }
    }
    expect(readFileSync(tilePath(run.out, 'pw-1909', 15, 16828, 10768)).equals(blank)).toBe(true);
    expect(readFileSync(tilePath(run.out, 'pw-1909', 15, 16831, 10771)).equals(blank)).toBe(true);
    expect(withMap).toBe(10);
    // a corner tile of the box that the sheet does not touch is never asked for
    expect(run.calls.map(tileOf)).not.toContain('15/16828/10768');
    expect(run.calls.map(tileOf)).toContain('15/16829/10769');

    // a tile on the edge: transparent exactly outside the outline, paper inside it
    const ring15 = ringsAtZoom(rings, 15);
    for (const [x, y] of [[16829, 10769], [16828, 10770], [16831, 10769]]) {
      const got = await pixelsOf(tilePath(run.out, 'pw-1909', 15, x, y));
      const mask = insideMask(ring15, x, y);
      const source = renderTile(run.world, 15, x, y);
      let paper = 0;
      for (let p = 0; p < 256 * 256; p++) {
        if (mask[p] === 0) {
          expect(got[p * 4 + 3]).toBe(0);
        } else if (source[p * 4] !== 0) {
          paper++;
          expect(got[p * 4 + 3]).toBe(255);
          for (let c = 0; c < 3; c++) expect(Math.abs(got[p * 4 + c] - PAPER[c])).toBeLessThanOrEqual(70); // lossy, next to ink
        }
      }
      expect(paper).toBeGreaterThan(1000);
    }
    expect(report.requests).toBe(run.calls.length);
    for (const url of run.calls) expect(new URL(url).hostname).toBe(ATM_HOST);
  });

  it('makes overviews by halving, down to tile zoom 11', async () => {
    const run = setUp();
    writeOutline(run.out, 'pw-1909', sheetCorners(run.world));
    const report = await mirror(run);
    // the source starts at zoom 13: 12 and 11 are made here, and never asked for
    expect(run.calls.map(tileOf).some((t) => t.startsWith('12/') || t.startsWith('11/'))).toBe(false);
    expect(report.maps[0].zooms.map((z) => z.z)).toEqual([11, 12, 13, 14, 15]);
    expect(report.maps[0].zooms.find((z) => z.z === 12)).toMatchObject({ asked: 0, content: 1 });

    const child = await pixelsOf(tilePath(run.out, 'pw-1909', 13, 4207, 2692));
    const parent = await pixelsOf(tilePath(run.out, 'pw-1909', 12, 2103, 1346));
    // tile 13/4207/2692 is the top right quarter of 12/2103/1346
    let compared = 0;
    for (let j = 0; j < 128; j += 3) {
      for (let i = 0; i < 128; i += 3) {
        let alpha = 0;
        for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) alpha += child[((2 * j + dj) * 256 + 2 * i + di) * 4 + 3];
        const got = parent[(j * 256 + 128 + i) * 4 + 3];
        expect(Math.abs(got - alpha / 4)).toBeLessThanOrEqual(1);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(1000);
    // the other three quarters have no child: transparent
    for (const [i, j] of [[10, 10], [10, 200], [200, 200]]) expect(parent[(j * 256 + i) * 4 + 3]).toBe(0);
    expect(existsSync(tilePath(run.out, 'pw-1909', 11, 1051, 673))).toBe(true);
    const top = await pixelsOf(tilePath(run.out, 'pw-1909', 11, 1051, 673));
    expect(top.some((v, k) => k % 4 === 3 && v > 0)).toBe(true);
  });

  it('writes the transparent tile for a tile that is all fill, and asks for nothing below it', async () => {
    // the sheet lies in the left half of tile 13/4207/2692 only
    const world = testWorld({ cx: 16829 * 256, cy: 10770 * 256, halfA: 200, halfB: 300, angle: 0 });
    const run = setUp(world);
    const o = { x: 16828 * 256, y: 10768 * 256 };
    writeOutline(run.out, 'pw-1909', square(o.x + 5, o.y + 5, o.x + 1019, o.y + 1019).slice(0, 4));
    await mirror(run);
    const asked = run.calls.map(tileOf);
    expect(asked).toContain('14/8415/5384'); // inside the outline, black all over
    expect(asked).toContain('14/8415/5385');
    expect(asked.some((t) => t.startsWith('15/16830/') || t.startsWith('15/16831/'))).toBe(false);
    expect(asked).toContain('15/16829/10770');
    const blank = await transparentTile();
    expect(readFileSync(tilePath(run.out, 'pw-1909', 14, 8415, 5384)).equals(blank)).toBe(true);
    expect(readFileSync(tilePath(run.out, 'pw-1909', 15, 16831, 10769)).equals(blank)).toBe(true);
    expect(readFileSync(tilePath(run.out, 'pw-1909', 15, 16829, 10770)).equals(blank)).toBe(false);
  });

  it('takes 403 and 404 for "no map here": the branch stops and the transparent tile is written', async () => {
    const world = testWorld({ forbidden: new Set(['14/8414/5384']), rect15: { x0: 16828, x1: 16831, y0: 10768, y1: 10770 } });
    const run = setUp(world);
    writeOutline(run.out, 'pw-1909', sheetCorners(world));
    const report = await mirror(run);
    const asked = run.calls.map(tileOf);
    expect(asked).toContain('14/8414/5384');
    for (const child of ['15/16828/10768', '15/16829/10768', '15/16828/10769', '15/16829/10769']) expect(asked).not.toContain(child);
    const blank = await transparentTile();
    expect(readFileSync(tilePath(run.out, 'pw-1909', 14, 8414, 5384)).equals(blank)).toBe(true);
    expect(readFileSync(tilePath(run.out, 'pw-1909', 15, 16829, 10769)).equals(blank)).toBe(true);
    // the bottom row of zoom 15 is not on the host (404)
    expect(asked).toContain('15/16830/10771');
    expect(readFileSync(tilePath(run.out, 'pw-1909', 15, 16830, 10771)).equals(blank)).toBe(true);
    expect(readFileSync(tilePath(run.out, 'pw-1909', 15, 16830, 10770)).equals(blank)).toBe(false);
    const z14 = report.maps[0].zooms.find((z) => z.z === 14);
    expect(z14).toMatchObject({ asked: 4, forbidden: 1, content: 3 });
    expect(report.maps[0].zooms.find((z) => z.z === 15)?.missing).toBeGreaterThan(0);
  });

  it('sends no request on a second run and writes the same bytes; a tile that is no longer wanted goes', async () => {
    const run = setUp();
    writeOutline(run.out, 'pw-1909', sheetCorners(run.world));
    const first = await mirror(run);
    expect(first.requests).toBeGreaterThan(10);
    const folder = join(run.out, 'tiles', 'pw-1909');
    const list = (): string[] => (readdirSync(folder, { recursive: true }) as string[]).filter((f) => f.endsWith('.webp')).sort();
    const before = new Map(list().map((f) => [f, readFileSync(join(folder, f))]));
    const stray = tilePath(run.out, 'pw-1909', 15, 1, 1);
    mkdirSync(join(folder, '15', '1'), { recursive: true });
    writeFileSync(stray, 'old');

    resetHostState();
    const again = setUp();
    const second = await runMirror({ outDir: run.out, rawDir: run.raw, fetchImpl: again.fetchImpl, sleepImpl: noSleep, sheets: [run.sheet], maxzoom: 15 });
    expect(again.calls).toEqual([]);
    expect(second.requests).toBe(0);
    expect(existsSync(stray)).toBe(false);
    expect(list()).toEqual([...before.keys()]);
    for (const [file, bytes] of before) expect(readFileSync(join(folder, file)).equals(bytes), file).toBe(true);
    expect(second.maps[0].copy).toEqual(first.maps[0].copy);
  });

  it('copies only the maps that may be copied, and writes the part file for all of them', async () => {
    const world = testWorld();
    const mine = testSheet({ id: 'pw-1909', year: 1909 });
    const theirs = testSheet({ id: 'pw-1943', year: 1943, own: false, layer: 'standin43', template: 'https://images.huygens.knaw.nl/webmapper/maps/standin43/{z}/{x}/{y}.png' });
    const run = setUp(world, mine);
    writeOutline(run.out, 'pw-1909', sheetCorners(world));
    writeOutline(run.out, 'pw-1943', sheetCorners(world));
    const report = await mirror(run, { sheets: [mine, theirs] });
    expect(report.maps.map((m) => m.id)).toEqual(['pw-1909']);
    expect(existsSync(join(run.out, 'tiles', 'pw-1943'))).toBe(false);
    expect(run.calls.some((url) => url.includes('standin43'))).toBe(false);

    const part = JSON.parse(readFileSync(join(run.out, 'tiles', 'parts', 'city.json'), 'utf8'));
    expect(part.maps.map((m: { id: string }) => m.id)).toEqual(['pw-1909', 'pw-1943']);
    expect(part.maps[0]).toMatchObject({
      id: 'pw-1909',
      kind: 'city',
      tiles: ['/data/tiles/pw-1909/{z}/{x}/{y}.webp'],
      minzoom: 11,
      maxzoom: 15,
      outline: '/data/tiles/outlines/pw-1909.geojson',
      under: 'kadaster-1850',
      live: false,
      ok: true,
    });
    expect(part.maps[0].bounds).toEqual(report.maps[0].copy.bounds);
    expect(part.maps[1]).toMatchObject({ id: 'pw-1943', tiles: [theirs.template], live: true, ok: true });
    const saved = JSON.parse(readFileSync(join(run.out, 'report', 'maps-mirror.json'), 'utf8'));
    expect(saved.maps[0].zooms.length).toBe(5);
    expect(saved.requests).toBe(report.requests);
  });

  it('keeps its copies in the part file when the outlines are measured again afterwards', async () => {
    const run = setUp();
    writeOutline(run.out, 'pw-1909', sheetCorners(run.world));
    const report = await mirror(run);
    resetHostState();
    await runOutlines({ outDir: run.out, rawDir: run.raw, fetchImpl: run.fetchImpl, sleepImpl: noSleep, sheets: [run.sheet] });
    const part = JSON.parse(readFileSync(join(run.out, 'tiles', 'parts', 'city.json'), 'utf8'));
    expect(part.maps[0]).toMatchObject({ id: 'pw-1909', tiles: ['/data/tiles/pw-1909/{z}/{x}/{y}.webp'], live: false, minzoom: 11, maxzoom: 15 });
    expect(part.maps[0].bounds).toEqual(report.maps[0].copy.bounds);
    // without the folder of tiles the copy does not count
    rmSync(join(run.out, 'tiles', 'pw-1909'), { recursive: true });
    resetHostState();
    await runOutlines({ outDir: run.out, rawDir: run.raw, fetchImpl: run.fetchImpl, sleepImpl: noSleep, sheets: [run.sheet] });
    expect(JSON.parse(readFileSync(join(run.out, 'tiles', 'parts', 'city.json'), 'utf8')).maps[0]).toMatchObject({ live: true, tiles: [run.sheet.template] });
  });

  it('copies one map when asked for one, and leaves the report of the others', async () => {
    const world = testWorld();
    const a = testSheet({ id: 'pw-1909', year: 1909 });
    const b = testSheet({ id: 'loman-1876', year: 1876, layer: 'standin76', template: 'https://images.huygens.knaw.nl/webmapper/maps/standin76/{z}/{x}/{y}.png' });
    const hosts = [standInHost(world, a), standInHost(world, b)];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => (String(input).includes('/standin76/') ? hosts[1] : hosts[0]).fetchImpl(input)) as typeof fetch;
    const out = join(dir, 'out');
    for (const sheet of [a, b]) writeOutline(out, sheet.id, sheetCorners(world));
    const all = await runMirror({ outDir: out, rawDir: join(dir, 'raw'), fetchImpl, sleepImpl: noSleep, sheets: [b, a], maxzoom: 14 });
    expect(all.maps.map((m) => m.id)).toEqual(['loman-1876', 'pw-1909']);
    resetHostState();
    const one = await runMirror({ outDir: out, rawDir: join(dir, 'raw'), fetchImpl, sleepImpl: noSleep, sheets: [b, a], only: ['pw-1909'], maxzoom: 14 });
    expect(one.maps.map((m) => m.id)).toEqual(['pw-1909']);
    expect(one.requests).toBe(0);
    const saved = JSON.parse(readFileSync(join(out, 'report', 'maps-mirror.json'), 'utf8'));
    expect(saved.maps.map((m: { id: string }) => m.id).sort()).toEqual(['loman-1876', 'pw-1909']);
    const part = JSON.parse(readFileSync(join(out, 'tiles', 'parts', 'city.json'), 'utf8'));
    expect(part.maps.map((m: { live: boolean }) => m.live)).toEqual([false, false]);
  });

  it('reads an outline with a hole', () => {
    const o = { x: 16828 * 256, y: 10768 * 256 };
    writeOutline(join(dir, 'o'), 'pw-1909', square(o.x, o.y, o.x + 900, o.y + 900).slice(0, 4), square(o.x + 300, o.y + 300, o.x + 600, o.y + 600).slice(0, 4));
    const outline = readOutline(join(dir, 'o', 'tiles', 'outlines', 'pw-1909.geojson'));
    expect(outline.rings).toHaveLength(2);
    expect(outline.bounds[0]).toBeCloseTo(pixelToLonLat(o.x, o.y, 15)[0], 9);
    expect(outline.bounds[3]).toBeCloseTo(pixelToLonLat(o.x, o.y, 15)[1], 9);
    const mask = insideMask(ringsAtZoom(outline.rings, 15), 16829, 10769);
    expect(mask[10 * 256 + 10]).toBe(1);
    expect(mask[100 * 256 + 100]).toBe(0);
  });
});
