import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetHostState } from '../../src/lib/http.ts';
import { CITY_MAPS } from '../../src/maps/check.ts';
import {
  ATM_HOST,
  BLOCK_PX,
  CITY_SHEETS,
  MAX_POINTS,
  OUTLINE_ZOOM,
  cityEntries,
  cleanShare,
  countCrossings,
  isFill,
  lonLatToPixel,
  mapShare,
  measureSheet,
  openTileSource,
  outlineFromGrid,
  pickSheets,
  pixelToLonLat,
  runOutlines,
  simplifyRing,
  stages,
  thinRings,
  traceRings,
  type ShareGrid,
} from '../../src/maps/outlines.ts';
import { PAPER, distanceToRing, onSheet, sheetCorners, standInHost, testSheet, testWorld, type World } from './standin-tiles.ts';

let dir: string;
const noSleep = async (): Promise<void> => {};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'outlines-'));
  resetHostState();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The outer ring of an outline in pixels of the outline zoom. */
function ringInPixels(ring: [number, number][]): [number, number][] {
  return ring.map(([lon, lat]) => lonLatToPixel(lon, lat, OUTLINE_ZOOM));
}

/** A grid of blocks filled from a function that says which share of each block is map. */
function gridOf(cols: number, rows: number, share: (i: number, j: number) => number): ShareGrid {
  const data = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) data[j * cols + i] = share(i, j);
  return { zoom: OUTLINE_ZOOM, blockPx: BLOCK_PX, x0: 16828, y0: 10768, cols, rows, share: data };
}

/** The share of a block that lies on the sheet of `world`, from 8 by 8 samples. */
function worldShare(world: World, x0: number, y0: number): (i: number, j: number) => number {
  return (i, j) => {
    let inside = 0;
    for (let b = 0; b < 8; b++) {
      for (let a = 0; a < 8; a++) {
        if (onSheet(world, x0 * 256 + i * BLOCK_PX + a + 0.5, y0 * 256 + j * BLOCK_PX + b + 0.5)) inside++;
      }
    }
    return inside / 64;
  };
}

describe('the six city maps', () => {
  it('are the maps of the map check, with the ids of maps.json, oldest first', () => {
    expect(CITY_SHEETS.map((s) => s.id)).toEqual(['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909', 'pw-1943', 'pw-1985']);
    for (const sheet of CITY_SHEETS) {
      const checked = CITY_MAPS.find((m) => m.id === sheet.layer);
      expect(checked, sheet.layer).toBeDefined();
      expect(sheet.template).toBe(checked?.template);
      expect(sheet.minzoom).toBe(checked?.minzoom);
      expect(sheet.maxzoom).toBe(checked?.maxzoom);
      expect(sheet.year).toBe(checked?.year);
      expect(new URL(sheet.template).hostname).toBe(ATM_HOST);
      expect(sheet.template.endsWith(`.${sheet.ext}`)).toBe(true);
      expect(sheet.start.z).toBe(sheet.minzoom);
    }
  });

  it('copies the four oldest and leaves 1943 and 1985 on their own server (rule 19), with the right map under each (rule 16)', () => {
    expect(CITY_SHEETS.filter((s) => s.own).map((s) => s.year)).toEqual([1625, 1724, 1876, 1909]);
    expect(CITY_SHEETS.map((s) => s.under)).toEqual(['kadaster-1815', 'kadaster-1815', 'kadaster-1850', 'kadaster-1850', 'kadaster-1850', 'kadaster-1965']);
  });

  it('start at the tiles of table 3A of the maps contract', () => {
    const start = Object.fromEntries(CITY_SHEETS.map((s) => [s.layer, s.start]));
    expect(start.berckenrode).toEqual({ z: 14, x: [8413, 8416], y: [5382, 5385] });
    expect(start.debroen).toEqual({ z: 14, x: [8412, 8417], y: [5382, 5386] });
    expect(start.loman).toEqual({ z: 12, x: [2103, 2104], y: [1345, 1346] });
    expect(start['pw-1909']).toEqual({ z: 12, x: [2103, 2104], y: [1345, 1346] });
    expect(start['pw-1943']).toEqual({ z: 12, x: [2102, 2104], y: [1345, 1347] });
    expect(start['pw-1985']).toEqual({ z: 12, x: [2102, 2105], y: [1344, 1347] });
  });
});

describe('map or fill', () => {
  const png = { dark: 8, light: 250 };
  it('takes pure black, pure white and transparent for fill, and paper and colours for map', () => {
    expect(isFill(0, 0, 0, 255, png)).toBe(true);
    expect(isFill(255, 255, 255, 255, png)).toBe(true);
    expect(isFill(254, 254, 254, 255, png)).toBe(true); // the white around the 1909 map is partly 254
    expect(isFill(120, 80, 40, 0, png)).toBe(true);
    expect(isFill(PAPER[0], PAPER[1], PAPER[2], 255, png)).toBe(false);
    expect(isFill(255, 254, 232, 255, png)).toBe(false); // the paper of the 1625 map
    expect(isFill(30, 30, 30, 255, png)).toBe(false);
    expect(isFill(255, 0, 0, 255, png)).toBe(false);
  });

  it('knows the grey band of the 1625 sheet, and only on that map', () => {
    const berckenrode = CITY_SHEETS[0].fill;
    expect(berckenrode.grey).toEqual([186, 191, 194]);
    expect(isFill(186, 191, 194, 255, berckenrode)).toBe(true);
    expect(isFill(187, 190, 195, 255, berckenrode)).toBe(true);
    expect(isFill(198, 195, 184, 255, berckenrode)).toBe(false);
    for (const other of CITY_SHEETS.slice(1)) expect(isFill(186, 191, 194, 255, other.fill)).toBe(false);
  });

  it('is lenient about black and white in a JPEG, where they are never quite pure', () => {
    const loman = CITY_SHEETS[2].fill;
    expect(isFill(3, 1, 6, 255, loman)).toBe(true);
    expect(isFill(251, 253, 250, 255, loman)).toBe(true);
    expect(isFill(235, 225, 200, 255, loman)).toBe(false);
  });

  it('gives the share of map per block of pixels', () => {
    const rgba = new Uint8Array(16 * 16 * 4);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const at = (y * 16 + x) * 4;
        const paper = x < 8 || (x < 12 && y >= 8); // left half, and half of the block bottom right
        rgba.set(paper ? [...PAPER, 255] : [0, 0, 0, 255], at);
      }
    }
    expect([...mapShare(rgba, 8, png, 16)]).toEqual([1, 0, 1, 0.5]);
  });
});

describe('from blocks to one outline', () => {
  it('finds a rotated rectangle again within one block, as one ring of few points', () => {
    const world = testWorld();
    const outline = outlineFromGrid(gridOf(128, 128, worldShare(world, 16828, 10768)));
    expect(outline.rings).toHaveLength(1);
    expect(outline.points).toBeLessThanOrEqual(40);
    const ring = ringInPixels(outline.rings[0]);
    const truth = [...sheetCorners(world), sheetCorners(world)[0]];
    for (const corner of sheetCorners(world)) expect(distanceToRing(corner, ring)).toBeLessThanOrEqual(BLOCK_PX);
    for (const point of ring) expect(distanceToRing(point, truth)).toBeLessThanOrEqual(BLOCK_PX);
    // the same along the sides, not only at the corners
    for (let k = 0; k < 4; k++) {
      const [a, b] = [truth[k], truth[k + 1]];
      for (let t = 0.05; t < 1; t += 0.05) {
        expect(distanceToRing([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], ring)).toBeLessThanOrEqual(BLOCK_PX);
      }
    }
    // first point repeated at the end, counter-clockwise on the map (as GeoJSON asks)
    expect(outline.rings[0][0]).toEqual(outline.rings[0].at(-1));
    let twiceArea = 0;
    for (let i = 0; i + 1 < outline.rings[0].length; i++) {
      twiceArea += outline.rings[0][i][0] * outline.rings[0][i + 1][1] - outline.rings[0][i + 1][0] * outline.rings[0][i][1];
    }
    expect(twiceArea).toBeGreaterThan(0);
    // 600 by 360 pixels of zoom 15
    const pixelM = (40075016.686 * Math.cos((52.37 * Math.PI) / 180)) / (256 * 2 ** 15);
    expect(outline.areaKm2).toBeCloseTo((600 * 360 * pixelM * pixelM) / 1e6, 1);
  });

  it('never cuts into the fill: the outline lies on the map side of the true edge or within a quarter block of it', () => {
    const world = testWorld({ angle: 0 });
    const outline = outlineFromGrid(gridOf(128, 128, worldShare(world, 16828, 10768)));
    for (const [px, py] of ringInPixels(outline.rings[0])) {
      expect(Math.abs(px - world.cx)).toBeLessThanOrEqual(world.halfA + BLOCK_PX / 4);
      expect(Math.abs(py - world.cy)).toBeLessThanOrEqual(world.halfB + BLOCK_PX / 4);
    }
  });

  it('keeps the largest piece only, closes small holes and keeps a large one', () => {
    const big = (i: number, j: number): boolean => i >= 10 && i < 70 && j >= 10 && j < 50;
    const speck = (i: number, j: number): boolean => i >= 90 && i < 93 && j >= 20 && j < 23;
    const smallHole = (i: number, j: number): boolean => i === 20 && j === 20;
    const largeHole = (i: number, j: number): boolean => i >= 40 && i < 50 && j >= 20 && j < 30;
    const grid = gridOf(100, 60, (i, j) => (speck(i, j) || (big(i, j) && !smallHole(i, j) && !largeHole(i, j)) ? 1 : 0));
    const cleaned = cleanShare(grid.share, grid.cols, grid.rows, 0.5, 4);
    expect(cleaned.droppedGroups).toBe(1);
    expect(cleaned.droppedBlocks).toBe(9);
    expect(cleaned.filledHoles).toBe(1);
    expect(cleaned.share[20 * 100 + 20]).toBe(1);
    expect(cleaned.share[21 * 100 + 91]).toBe(0);

    const outline = outlineFromGrid(grid);
    expect(outline.rings).toHaveLength(2); // the outline and the large hole
    expect(outline.droppedGroups).toBe(1);
    // every point lies on the large piece (its edge included, to half a pixel), none around the speck
    const inside = (lon: number, lat: number): boolean => {
      const [px, py] = lonLatToPixel(lon, lat, OUTLINE_ZOOM);
      const [bx, by] = [(px - grid.x0 * 256) / BLOCK_PX, (py - grid.y0 * 256) / BLOCK_PX];
      return bx > 10 - 0.07 && bx < 70 + 0.07 && by > 10 - 0.07 && by < 50 + 0.07;
    };
    for (const [lon, lat] of outline.rings.flat()) expect(inside(lon, lat)).toBe(true);
    expect(outline.holes).toBe(1);
    expect(outline.filledHoles).toBe(1);
    expect(outline.crossings).toBe(0);
  });

  it('never has more than 400 points, however ragged the sheet', () => {
    // a disc with 300 teeth
    const grid = gridOf(200, 200, (i, j) => {
      const dx = i + 0.5 - 100;
      const dy = j + 0.5 - 100;
      const teeth = 70 + 12 * Math.sign(Math.sin(Math.atan2(dy, dx) * 150));
      return Math.hypot(dx, dy) < teeth ? 1 : 0;
    });
    expect(traceRings(grid.share, grid.cols, grid.rows, 0.5)[0].length).toBeGreaterThan(MAX_POINTS);
    const outline = outlineFromGrid(grid);
    expect(MAX_POINTS).toBe(400);
    expect(outline.points).toBeLessThanOrEqual(MAX_POINTS);
    expect(outline.points).toBe(outline.rings.reduce((sum, ring) => sum + ring.length, 0));
    expect(outline.rings[0].length).toBeGreaterThan(50);
  });

  it('traces closed rings between the middles of the blocks', () => {
    // one full block in a 3 by 3 grid: a diamond around its middle
    const rings = traceRings(new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 0]), 3, 3, 0.5);
    expect(rings).toHaveLength(1);
    expect(rings[0][0]).toEqual(rings[0].at(-1));
    expect(new Set(rings[0].map((p) => p.join(',')))).toEqual(new Set(['1.5,1', '2,1.5', '1.5,2', '1,1.5']));
  });

  it('simplifies a ring without moving it more than the tolerance', () => {
    const ring: [number, number][] = [];
    for (let i = 0; i <= 40; i++) ring.push([i, i % 2 === 0 ? 0 : 0.2]);
    for (let i = 40; i >= 0; i--) ring.push([i, 10]);
    ring.push(ring[0]);
    const simple = simplifyRing(ring, 0.25);
    expect(simple.length).toBeLessThanOrEqual(6);
    expect(simple[0]).toEqual(simple.at(-1));
    for (const p of ring) expect(distanceToRing(p, simple)).toBeLessThanOrEqual(0.25 + 1e-9);
  });

  it('thins several rings within one count of points, and never below a triangle', () => {
    const circle = (cx: number, cy: number, r: number, n: number): [number, number][] => {
      const ring: [number, number][] = [];
      for (let k = 0; k < n; k++) ring.push([cx + r * Math.cos((2 * Math.PI * k) / n), cy + r * Math.sin((2 * Math.PI * k) / n)]);
      ring.push(ring[0]);
      return ring;
    };
    const rings = [circle(0, 0, 100, 720), circle(0, 0, 10, 90), circle(40, 0, 5, 90)];
    const tight = thinRings(rings, 0.01, 60);
    expect(tight.rings.reduce((sum, ring) => sum + ring.length, 0)).toBe(60);
    for (const ring of tight.rings) {
      expect(ring.length).toBeGreaterThanOrEqual(4);
      expect(ring[0]).toEqual(ring.at(-1));
    }
    // the large ring gets most of the points, and what is left out is reported
    expect(tight.rings[0].length).toBeGreaterThan(30);
    expect(tight.off).toBeGreaterThan(0.01);
    expect(tight.off).toBeLessThan(2);
    for (const p of rings[0]) expect(distanceToRing(p, tight.rings[0])).toBeLessThanOrEqual(tight.off + 1e-9);
    // with room to spare the tolerance decides
    const loose = thinRings(rings, 1, 400);
    expect(loose.off).toBeLessThanOrEqual(1);
    expect(loose.rings.reduce((sum, ring) => sum + ring.length, 0)).toBeLessThan(80);
    // a count too small for three rings still leaves three triangles
    expect(thinRings(rings, 0.01, 5).rings.map((ring) => ring.length)).toEqual([4, 4, 4]);
  });

  it('counts sides that cross', () => {
    expect(countCrossings([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]])).toBe(0);
    expect(countCrossings([[[0, 0], [10, 10], [10, 0], [0, 10], [0, 0]]])).toBe(1); // a bow tie
  });

  it('refuses a grid without any map', () => {
    expect(() => outlineFromGrid(gridOf(20, 20, () => 0))).toThrow(/no map/);
  });

  it('turns pixels into positions and back', () => {
    const [px, py] = lonLatToPixel(4.893, 52.373, 15);
    expect(Math.floor(px / 256)).toBe(16829);
    expect(Math.floor(py / 256)).toBe(10768);
    const [lon, lat] = pixelToLonLat(px, py, 15);
    expect(lon).toBeCloseTo(4.893, 9);
    expect(lat).toBeCloseTo(52.373, 9);
  });
});

describe('walking the tiles', () => {
  it('measures a sheet from tiles of zoom 14 and 15 and finds its outline within one block', async () => {
    const world = testWorld();
    const sheet = testSheet();
    const host = standInHost(world, sheet);
    const source = openTileSource({ rawDir: dir, fetchImpl: host.fetchImpl, sleepImpl: noSleep });
    const grid = await measureSheet(sheet, source);
    expect(grid.zoom).toBe(15);
    expect(grid.blockPx).toBe(BLOCK_PX);

    const ring = ringInPixels(outlineFromGrid(grid).rings[0]);
    const truth = [...sheetCorners(world), sheetCorners(world)[0]];
    for (const corner of sheetCorners(world)) expect(distanceToRing(corner, ring)).toBeLessThanOrEqual(BLOCK_PX);
    for (const point of ring) expect(distanceToRing(point, truth)).toBeLessThanOrEqual(BLOCK_PX);

    // one tile of zoom 13, its four children, and the sixteen tiles of zoom 15 under them
    expect(host.calls.filter((url) => url.includes('/13/'))).toHaveLength(1);
    expect(host.calls.filter((url) => url.includes('/14/'))).toHaveLength(4);
    expect(host.calls.filter((url) => url.includes('/15/'))).toHaveLength(16);
    expect(host.calls.some((url) => url.includes('/16/'))).toBe(false);
    expect(source.counts.requests).toBe(21);
    for (const url of host.calls) expect(new URL(url).hostname).toBe(ATM_HOST);
  });

  it('does not go below a tile that is all fill, and not below one that answers 403', async () => {
    // two tiles of zoom 12 to start from: 2103/1346 holds the sheet, 2104/1346 is black all over
    const world = testWorld({ rect15: { x0: 16824, x1: 16839, y0: 10768, y1: 10775 }, forbidden: new Set(['13/4206/2693']) });
    const sheet = testSheet({ minzoom: 12, start: { z: 12, x: [2103, 2104], y: [1346, 1346] } });
    const host = standInHost(world, sheet);
    const source = openTileSource({ rawDir: dir, fetchImpl: host.fetchImpl, sleepImpl: noSleep });
    const grid = await measureSheet(sheet, source);

    const asked = host.calls.map((url) => /(\d+\/\d+\/\d+)\.png$/.exec(url)?.[1]);
    expect(asked).toContain('12/2104/1346');
    expect(asked.some((t) => t?.startsWith('13/4208/') || t?.startsWith('13/4209/'))).toBe(false); // children of the black tile
    expect(asked).toContain('13/4206/2693');
    expect(asked.some((t) => t?.startsWith('14/8412/5386') || t?.startsWith('14/8413/5387'))).toBe(false); // children of the refused tile
    expect(source.counts.forbidden).toBe(1);

    const ring = ringInPixels(outlineFromGrid(grid).rings[0]);
    for (const corner of sheetCorners(world)) expect(distanceToRing(corner, ring)).toBeLessThanOrEqual(BLOCK_PX);
  });

  it('uses the tile of zoom 14 where its child of zoom 15 is refused', async () => {
    const world = testWorld({ forbidden: new Set(['15/16829/10769', '15/16830/10770']) });
    const sheet = testSheet();
    const host = standInHost(world, sheet);
    const source = openTileSource({ rawDir: dir, fetchImpl: host.fetchImpl, sleepImpl: noSleep });
    const ring = ringInPixels(outlineFromGrid(await measureSheet(sheet, source)).rings[0]);
    const truth = [...sheetCorners(world), sheetCorners(world)[0]];
    for (const corner of sheetCorners(world)) expect(distanceToRing(corner, ring)).toBeLessThanOrEqual(BLOCK_PX);
    for (const point of ring) expect(distanceToRing(point, truth)).toBeLessThanOrEqual(BLOCK_PX);
    expect(source.counts.forbidden).toBe(2);
  });

  it('asks nothing of zoom 15 under a tile of zoom 14 that is map all over', async () => {
    // a sheet so large that tile 14/8414/5385 lies wholly inside it
    const world = testWorld({ cx: 16829 * 256, cy: 10771 * 256, halfA: 700, halfB: 600, angle: 0, rect15: { x0: 16824, x1: 16835, y0: 10764, y1: 10775 } });
    const sheet = testSheet({ minzoom: 12, start: { z: 12, x: [2103, 2104], y: [1345, 1346] } });
    const host = standInHost(world, sheet);
    const source = openTileSource({ rawDir: dir, fetchImpl: host.fetchImpl, sleepImpl: noSleep });
    const grid = await measureSheet(sheet, source);
    const asked = host.calls.map((url) => /(\d+\/\d+\/\d+)\.png$/.exec(url)?.[1]);
    expect(asked).toContain('14/8414/5385');
    for (const child of ['15/16828/10770', '15/16829/10770', '15/16828/10771', '15/16829/10771']) expect(asked).not.toContain(child);
    expect(asked).toContain('15/16826/10770'); // an edge tile is measured at zoom 15
    const outline = outlineFromGrid(grid);
    expect(outline.rings).toHaveLength(1);
    const ring = ringInPixels(outline.rings[0]);
    for (const corner of sheetCorners(world)) expect(distanceToRing(corner, ring)).toBeLessThanOrEqual(BLOCK_PX);
  });

  it('sends no request on a second run', async () => {
    const world = testWorld({ forbidden: new Set(['15/16829/10769']) });
    const sheet = testSheet();
    const first = standInHost(world, sheet);
    const a = await measureSheet(sheet, openTileSource({ rawDir: dir, fetchImpl: first.fetchImpl, sleepImpl: noSleep }));
    expect(first.calls.length).toBeGreaterThan(0);

    resetHostState();
    const second = standInHost(world, sheet);
    const source = openTileSource({ rawDir: dir, fetchImpl: second.fetchImpl, sleepImpl: noSleep });
    const b = await measureSheet(sheet, source);
    expect(second.calls).toEqual([]);
    expect(source.counts.requests).toBe(0);
    expect(source.counts.fromDisk).toBe(first.calls.length);
    expect([...b.share]).toEqual([...a.share]);
    // the answers are kept under the name of the host
    expect(existsSync(join(dir, ATM_HOST, 'webmapper', 'maps', 'standin', '13', '4207', '2692.png'))).toBe(true);
  });

  it('refuses any other host, also when a redirect points there', async () => {
    const sheet = testSheet();
    const calls: string[] = [];
    const redirecting = (async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      return new Response('', { status: 302, headers: { location: url.replace(ATM_HOST, 'images.diginfra.net') } });
    }) as typeof fetch;
    const source = openTileSource({ rawDir: dir, fetchImpl: redirecting, sleepImpl: noSleep });
    await expect(measureSheet(sheet, source)).rejects.toThrow(/other host|another host/);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]).hostname).toBe(ATM_HOST);

    const elsewhere = testSheet({ template: 'https://images.diginfra.net/webmapper/maps/standin/{z}/{x}/{y}.png' });
    await expect(measureSheet(elsewhere, openTileSource({ rawDir: dir, fetchImpl: redirecting, sleepImpl: noSleep }))).rejects.toThrow(/host/);
    expect(calls).toHaveLength(1);
  });
});

describe('stage maps:outlines', () => {
  it('is offered under that name', () => {
    expect(Object.keys(stages)).toEqual(['maps:outlines']);
  });

  it('takes the maps named after --only, and refuses a name it does not know', () => {
    expect(pickSheets([]).map((s) => s.id)).toEqual(CITY_SHEETS.map((s) => s.id));
    expect(pickSheets(['--only', 'pw-1943,loman-1876']).map((s) => s.id)).toEqual(['loman-1876', 'pw-1943']);
    expect(() => pickSheets(['--only', 'pw-1900'])).toThrow(/unknown map: pw-1900/);
  });

  it('writes one polygon per map, a report and the part file with every map still on its own server', async () => {
    const world = testWorld();
    const sheets = [testSheet({ id: 'pw-1909', year: 1909 }), testSheet({ id: 'pw-1943', year: 1943, own: false, layer: 'standin43', template: 'https://images.huygens.knaw.nl/webmapper/maps/standin43/{z}/{x}/{y}.png' })];
    const calls: string[] = [];
    const hosts = sheets.map((sheet) => standInHost(world, sheet));
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      calls.push(url);
      return (url.includes('/standin43/') ? hosts[1] : hosts[0]).fetchImpl(input);
    }) as typeof fetch;

    const report = await runOutlines({ outDir: join(dir, 'out'), rawDir: join(dir, 'raw'), fetchImpl, sleepImpl: noSleep, sheets });
    expect(report.maps.map((m) => m.id)).toEqual(['pw-1909', 'pw-1943']);
    expect(report.requests).toBe(42);

    for (const sheet of sheets) {
      const file = JSON.parse(readFileSync(join(dir, 'out', 'tiles', 'outlines', `${sheet.id}.geojson`), 'utf8'));
      expect(file.type).toBe('Feature');
      expect(file.geometry.type).toBe('Polygon');
      expect(file.properties.id).toBe(sheet.id);
      expect(file.properties.year).toBe(sheet.year);
      const points = file.geometry.coordinates.reduce((sum: number, ring: unknown[]) => sum + ring.length, 0);
      expect(points).toBeLessThanOrEqual(400);
      expect(file.properties.points).toBe(points);
      // six decimals, and the box around the polygon
      for (const [lon, lat] of file.geometry.coordinates[0]) {
        expect(Number(lon.toFixed(6))).toBe(lon);
        expect(Number(lat.toFixed(6))).toBe(lat);
        expect(lon).toBeGreaterThanOrEqual(file.bbox[0]);
        expect(lon).toBeLessThanOrEqual(file.bbox[2]);
        expect(lat).toBeGreaterThanOrEqual(file.bbox[1]);
        expect(lat).toBeLessThanOrEqual(file.bbox[3]);
      }
      const ring = ringInPixels(file.geometry.coordinates[0]);
      for (const corner of sheetCorners(world)) expect(distanceToRing(corner, ring)).toBeLessThanOrEqual(BLOCK_PX);
    }

    const part = JSON.parse(readFileSync(join(dir, 'out', 'tiles', 'parts', 'city.json'), 'utf8'));
    expect(part.maps.map((m: { id: string }) => m.id)).toEqual(['pw-1909', 'pw-1943']);
    expect(part.maps[0]).toMatchObject({
      id: 'pw-1909',
      year: 1909,
      kind: 'city',
      name: { nl: 'kaart van 1909', en: 'map of 1909' },
      tiles: [sheets[0].template],
      minzoom: 13,
      maxzoom: 20,
      outline: '/data/tiles/outlines/pw-1909.geojson',
      under: 'kadaster-1850',
      live: true,
      ok: true,
    });
    expect(part.maps[0].credit).toContain('Amsterdam Time Machine');
    expect(part.maps[0].bounds).toHaveLength(4);
    expect(existsSync(join(dir, 'out', 'report', 'maps-outlines.json'))).toBe(true);

    // a second run: the same files, no request
    const before = readFileSync(join(dir, 'out', 'tiles', 'outlines', 'pw-1909.geojson'), 'utf8');
    resetHostState();
    calls.length = 0;
    const again = await runOutlines({ outDir: join(dir, 'out'), rawDir: join(dir, 'raw'), fetchImpl, sleepImpl: noSleep, sheets });
    expect(calls).toEqual([]);
    expect(again.requests).toBe(0);
    expect(readFileSync(join(dir, 'out', 'tiles', 'outlines', 'pw-1909.geojson'), 'utf8')).toBe(before);
  });

  it('measures only the maps it is asked for, and still writes every map into the part file', async () => {
    const world = testWorld();
    const sheets = [testSheet({ id: 'pw-1909', year: 1909 }), testSheet({ id: 'pw-1943', year: 1943, own: false, layer: 'standin43', template: 'https://images.huygens.knaw.nl/webmapper/maps/standin43/{z}/{x}/{y}.png' })];
    const host = standInHost(world, sheets[1]);
    const report = await runOutlines({ outDir: join(dir, 'out'), rawDir: join(dir, 'raw'), fetchImpl: host.fetchImpl, sleepImpl: noSleep, sheets, only: ['pw-1943'] });
    expect(report.maps.map((m) => m.id)).toEqual(['pw-1943']);
    expect(existsSync(join(dir, 'out', 'tiles', 'outlines', 'pw-1909.geojson'))).toBe(false);
    const part = JSON.parse(readFileSync(join(dir, 'out', 'tiles', 'parts', 'city.json'), 'utf8'));
    expect(part.maps.map((m: { id: string }) => m.id)).toEqual(['pw-1909', 'pw-1943']);
    // the map that was not measured keeps the box of the maps contract
    expect(part.maps[0].bounds).toEqual(sheets[0].contractBounds);
    expect(part.maps[1].bounds).toEqual(JSON.parse(readFileSync(join(dir, 'out', 'tiles', 'outlines', 'pw-1943.geojson'), 'utf8')).bbox);
  });

  it('describes the six real maps for maps.json: 1943 stops at zoom 17, and bounds come from the outline when there is one', () => {
    const entries = cityEntries(CITY_SHEETS, new Map([['pw-1943', { bounds: [4.78, 52.31, 4.99, 52.42] }]]), new Map());
    expect(entries.map((e) => e.id)).toEqual(['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909', 'pw-1943', 'pw-1985']);
    expect(entries.map((e) => e.under)).toEqual(['kadaster-1815', 'kadaster-1815', 'kadaster-1850', 'kadaster-1850', 'kadaster-1850', 'kadaster-1965']);
    const by = Object.fromEntries(entries.map((e) => [e.id, e]));
    expect(by['pw-1943']).toMatchObject({ minzoom: 12, maxzoom: 17, live: true, bounds: [4.78, 52.31, 4.99, 52.42] });
    expect(by['pw-1985']).toMatchObject({ minzoom: 12, maxzoom: 20, live: true, bounds: [4.7406, 52.2698, 5.0482, 52.4376] });
    expect(by['berckenrode-1625'].tiles).toEqual(['https://images.huygens.knaw.nl/webmapper/maps/berckenrode/{z}/{x}/{y}.png']);
    expect(by['loman-1876'].name).toEqual({ nl: 'kaart van 1876', en: 'map of 1876' });
    for (const entry of entries) {
      expect(entry.kind).toBe('city');
      expect(entry.outline).toBe(`/data/tiles/outlines/${entry.id}.geojson`);
      expect(entry.ok).toBe(true);
    }
    // an own copy, once the mirror stage has made it
    const own = cityEntries(CITY_SHEETS, new Map(), new Map([['pw-1909', { minzoom: 11, maxzoom: 17, bounds: [4.83, 52.33, 4.97, 52.42], contentTiles: 2000 }]]));
    expect(own[3]).toMatchObject({ tiles: ['/data/tiles/pw-1909/{z}/{x}/{y}.webp'], minzoom: 11, maxzoom: 17, live: false, ok: true, bounds: [4.83, 52.33, 4.97, 52.42] });
    expect(own[2].live).toBe(true);
  });
});
