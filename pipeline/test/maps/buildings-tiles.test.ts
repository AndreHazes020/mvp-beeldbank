import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import type { MultiPolygon, Polygon } from 'geojson';
import { PbfReader } from 'pbf';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BagBuilding } from '../../src/geo/buildings.ts';
import { openJsonlWriter } from '../../src/lib/files.ts';
import { distanceM, lonLatToTile, pointInPolygon } from '../../src/lib/geo.ts';
import {
  EMPTY_TILE,
  LAYER,
  MAX_TILE_BYTES,
  MAX_ZOOM,
  MIN_ZOOM,
  MissingOutlinesError,
  SHEET_IDS,
  SMALL_BUILDING_M2,
  SQUARE_M,
  areaM2,
  buildingProps,
  encodeTile,
  loadSheets,
  parseArgs,
  readOutline,
  runBuildings,
  sheetMask,
  simplifyOutline,
  simplifyRing,
  squareIndex,
  squareRing,
  squaresOf,
  stages,
  type Sheet,
  type TileShape,
} from '../../src/maps/buildings-tiles.ts';

type Pos = [number, number];

// Dam square. One metre is this many degrees there.
const DAM: Pos = [4.893, 52.373];
const LAT_PER_M = 1 / 111195.08;
const LON_PER_M = LAT_PER_M / Math.cos((DAM[1] * Math.PI) / 180);

/** A point `east` and `north` metres from `from`. */
function offset(from: Pos, east: number, north: number): Pos {
  return [Number((from[0] + east * LON_PER_M).toFixed(7)), Number((from[1] + north * LAT_PER_M).toFixed(7))];
}

/** A closed rectangle of `w` by `h` metres around `centre`, turned by `turn` degrees. */
function rect(centre: Pos, w: number, h: number, turn = 0): Pos[] {
  const c = Math.cos((turn * Math.PI) / 180);
  const s = Math.sin((turn * Math.PI) / 180);
  const corners: Pos[] = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  const ring = corners.map(([x, y]) => offset(centre, x * c - y * s, x * s + y * c));
  return [...ring, ring[0]];
}

function building(id: string, year: number, ring: Pos[], status = 'Pand in gebruik', holes: Pos[][] = []): BagBuilding {
  return { id, year, status, rings: [ring, ...holes] };
}

/** A box in degrees as one closed ring. */
function box(w: number, s: number, e: number, n: number): Pos[] {
  return [[w, s], [e, s], [e, n], [w, n], [w, s]];
}

/** Six outlines: only the 1909 sheet (the fourth) lies around Dam square, the others are far to the west. */
function testOutlines(): Record<string, Pos[]> {
  const far = box(4.8, 52.3, 4.801, 52.301);
  return {
    'berckenrode-1625': far,
    'debroen-1724': far,
    'loman-1876': far,
    'pw-1909': box(4.8915, 52.3722, 4.8945, 52.3738),
    'pw-1943': far,
    'pw-1985': far,
  };
}

let dir: string;
let outDir: string;
let buildingsFile: string;
const quiet = (): void => {};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'buildings-tiles-'));
  outDir = join(dir, 'out');
  buildingsFile = join(dir, 'work', 'geo', 'bag-buildings.jsonl.gz');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeOutlines(outlines: Record<string, Pos[]> = testOutlines()): void {
  const folder = join(outDir, 'tiles', 'outlines');
  mkdirSync(folder, { recursive: true });
  for (const [id, ring] of Object.entries(outlines)) {
    writeFileSync(join(folder, `${id}.geojson`), JSON.stringify({ type: 'Feature', properties: { id }, geometry: { type: 'Polygon', coordinates: [ring] } }));
  }
}

async function writeBuildings(list: BagBuilding[]): Promise<void> {
  const writer = openJsonlWriter(buildingsFile);
  for (const b of list) await writer.write(b);
  await writer.close();
}

interface Decoded { props: Record<string, unknown>; polygons: Pos[][][] }

/** The features of layer `b` of a tile file, each with its polygons in degrees. */
function decode(bytes: Uint8Array, z: number, x: number, y: number): Decoded[] {
  const tile = new VectorTile(new PbfReader(bytes));
  // a reader leaves out a layer that holds nothing
  if (Buffer.from(bytes).equals(Buffer.from(EMPTY_TILE))) {
    expect(tile.layers).toEqual({});
    return [];
  }
  expect(Object.keys(tile.layers)).toEqual([LAYER]);
  const layer = tile.layers[LAYER];
  expect(layer.extent).toBe(4096);
  expect(layer.length).toBeGreaterThan(0);
  const out: Decoded[] = [];
  for (let i = 0; i < layer.length; i++) {
    const feature: VectorTileFeature = layer.feature(i);
    expect(feature.type).toBe(3);
    const geometry = feature.toGeoJSON(x, y, z).geometry as Polygon | MultiPolygon;
    const polygons = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates) as Pos[][][];
    out.push({ props: feature.properties, polygons });
  }
  return out;
}

function tilePath(z: number, x: number, y: number): string {
  return join(outDir, 'tiles', 'buildings', String(z), String(x), `${y}.pbf`);
}

/** The decoded tile that holds `p` at zoom `z`. */
function tileAt(p: Pos, z: number): Decoded[] {
  const { x, y } = lonLatToTile(p[0], p[1], z);
  return decode(readFileSync(tilePath(z, x, y)), z, x, y);
}

/** The features of a tile that have a polygon around `p`. */
function featuresAround(tile: Decoded[], p: Pos): Decoded[] {
  return tile.filter((f) => f.polygons.some((rings) => pointInPolygon(p, rings)));
}

function allTileFiles(): string[] {
  const root = join(outDir, 'tiles', 'buildings');
  const found: string[] = [];
  for (const z of readdirSync(root)) {
    for (const x of readdirSync(join(root, z))) {
      for (const file of readdirSync(join(root, z, x))) found.push(join(z, x, file));
    }
  }
  return found.sort();
}

describe('what a building carries', () => {
  it('has its year as y, and none for the placeholders and for anything before 1200', () => {
    expect(buildingProps(1890, 0)).toEqual({ y: 1890 });
    expect(buildingProps(1005, 0)).toEqual({});
    expect(buildingProps(9999, 0)).toEqual({});
    expect(buildingProps(8, 0)).toEqual({});
    expect(buildingProps(1199, 0)).toEqual({});
    expect(buildingProps(1200, 0)).toEqual({ y: 1200 });
    expect(buildingProps(Number.NaN, 0)).toEqual({});
  });

  it('has s<k> for every city sheet its centre lies in, in the order of the six city maps', () => {
    expect(SHEET_IDS).toEqual(['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909', 'pw-1943', 'pw-1985']);
    expect(buildingProps(1890, 0b001000)).toEqual({ y: 1890, s3: 1 });
    expect(buildingProps(1005, 0b111000)).toEqual({ s3: 1, s4: 1, s5: 1 });
    expect(buildingProps(1650, 0b111111)).toEqual({ y: 1650, s0: 1, s1: 1, s2: 1, s3: 1, s4: 1, s5: 1 });
  });

  it('knows which sheets a point lies in, holes and second parts included', () => {
    const sheets: Sheet[] = SHEET_IDS.map((id) => ({ id, polygons: [[box(4.8, 52.3, 4.801, 52.301)]] }));
    sheets[3] = { id: 'pw-1909', polygons: [[box(4.89, 52.37, 4.9, 52.38), box(4.894, 52.374, 4.896, 52.376)]] };
    sheets[5] = { id: 'pw-1985', polygons: [[box(4.7, 52.2, 4.71, 52.21)], [box(4.88, 52.36, 4.91, 52.39)]] };
    expect(sheetMask([4.893, 52.373], sheets)).toBe(0b101000);
    expect(sheetMask([4.895, 52.375], sheets)).toBe(0b100000); // in the hole of the 1909 sheet
    expect(sheetMask([4.8005, 52.3005], sheets)).toBe(0b010111);
    expect(sheetMask([5.0, 52.4], sheets)).toBe(0);
  });
});

describe('reading an outline', () => {
  const ring = box(4.89, 52.37, 4.9, 52.38);

  it('takes a feature, a bare shape or a collection with one feature', () => {
    const polygon = { type: 'Polygon', coordinates: [ring] };
    expect(readOutline(JSON.stringify({ type: 'Feature', properties: {}, geometry: polygon }))).toEqual([[ring]]);
    expect(readOutline(JSON.stringify(polygon))).toEqual([[ring]]);
    expect(readOutline(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: polygon }] }))).toEqual([[ring]]);
  });

  it('takes a shape of several parts', () => {
    const other = box(4.8, 52.3, 4.81, 52.31);
    expect(readOutline(JSON.stringify({ type: 'MultiPolygon', coordinates: [[ring], [other]] }))).toEqual([[ring], [other]]);
  });

  it('refuses anything that is not an outline', () => {
    expect(() => readOutline('{"type":"Feature","geometry":null}')).toThrow();
    expect(() => readOutline('{"type":"Point","coordinates":[4.9,52.4]}')).toThrow();
    expect(() => readOutline('{"type":"Polygon","coordinates":[[[4.9,52.4],[4.91,52.4]]]}')).toThrow();
    expect(() => readOutline('{"type":"Polygon","coordinates":[[[4.9,52.4],[4.91,"x"],[4.9,52.41],[4.9,52.4]]]}')).toThrow();
    expect(() => readOutline('{"type":"Polygon","coord')).toThrow();
  });

  it('names every outline that is missing or broken', async () => {
    writeOutlines();
    rmSync(join(outDir, 'tiles', 'outlines', 'pw-1943.geojson'));
    writeFileSync(join(outDir, 'tiles', 'outlines', 'loman-1876.geojson'), '{"type":"Feat');
    const failure = await loadSheets(join(outDir, 'tiles', 'outlines')).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(MissingOutlinesError);
    expect((failure as MissingOutlinesError).missing).toEqual(['loman-1876', 'pw-1943']);
    expect((failure as Error).message).toContain('pw-1943');
  });

  it('gives the six sheets in the order of s0 to s5', async () => {
    writeOutlines();
    const sheets = await loadSheets(join(outDir, 'tiles', 'outlines'));
    expect(sheets.map((s) => s.id)).toEqual([...SHEET_IDS]);
    expect(sheetMask(DAM, sheets)).toBe(0b001000);
  });
});

describe('sizes and simpler outlines', () => {
  it('measures a floor area in square metres, holes taken off', () => {
    expect(areaM2([rect(DAM, 10, 10)])).toBeCloseTo(100, 0);
    expect(areaM2([rect(DAM, 8, 5, 30)])).toBeCloseTo(40, 0);
    expect(areaM2([rect(DAM, 20, 20), rect(DAM, 10, 10)])).toBeCloseTo(300, 0);
  });

  it('drops corners that lie on a straight wall or stick out less than the tolerance', () => {
    const corners = rect(DAM, 20, 10).slice(0, 4);
    const busy: Pos[] = [
      corners[0], offset(corners[0], 10, 0.2), corners[1], offset(corners[1], 0, 5), corners[2], offset(corners[2], -10, 0), corners[3], corners[0],
    ];
    const simple = simplifyRing(busy, 1);
    expect(simple).toHaveLength(5);
    expect(simple[0]).toEqual(simple[4]);
    expect(new Set(simple.map(String))).toEqual(new Set(corners.map(String)));
  });

  it('keeps every corner that sticks out more than the tolerance', () => {
    const l: Pos[] = [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]].map(([x, y]) => offset(DAM, x, y));
    expect(simplifyRing([...l, l[0]], 0.5)).toHaveLength(7);
  });

  it('never flattens a narrow house into a line or a triangle', () => {
    // 4 by 15 metres: every corner is nearer than 4.4 m to the diagonal
    for (const turn of [0, 20, 45, 77]) {
      const house = rect(DAM, 4, 15, turn);
      const simple = simplifyRing(house, 4.4);
      expect(simple).toHaveLength(5);
      expect(areaM2([simple])).toBeCloseTo(60, 0);
    }
  });

  it('gives nothing for a ring without three different corners', () => {
    expect(simplifyRing([DAM, offset(DAM, 5, 0), DAM], 1)).toEqual([]);
    expect(simplifyRing([DAM, DAM, DAM, DAM], 1)).toEqual([]);
    expect(simplifyRing([], 1)).toEqual([]);
  });

  it('keeps a courtyard and loses a hole that is too small to see', () => {
    const block = rect(DAM, 40, 40);
    expect(simplifyOutline([block, rect(DAM, 20, 20)], 1)).toHaveLength(2);
    expect(simplifyOutline([block, rect(DAM, 1, 1)], 1)).toHaveLength(1);
    expect(simplifyOutline([[DAM, DAM, DAM], rect(DAM, 1, 1)], 1)).toEqual([]);
  });
});

describe('squares of 50 metres', () => {
  it('are 50 metres wide and high and fit edge to edge', () => {
    expect(SQUARE_M).toBe(50);
    const { i, j } = squareIndex(DAM[0], DAM[1]);
    const ring = squareRing(i, j);
    expect(ring).toHaveLength(5);
    expect(ring[0]).toEqual(ring[4]);
    expect(pointInPolygon(DAM, [ring])).toBe(true);
    expect(distanceM(ring[0][0], ring[0][1], ring[1][0], ring[1][1])).toBeCloseTo(50, 0);
    expect(distanceM(ring[1][0], ring[1][1], ring[2][0], ring[2][1])).toBeCloseTo(50, 0);
    // the square to the east starts where this one ends, the one to the north too
    const east = squareRing(i + 1, j);
    const north = squareRing(i, j + 1);
    expect(new Set(east.map(String)).has(String(ring[1]))).toBe(true);
    expect(new Set(east.map(String)).has(String(ring[2]))).toBe(true);
    expect(new Set(north.map(String)).has(String(ring[2]))).toBe(true);
    expect(new Set(north.map(String)).has(String(ring[3]))).toBe(true);
  });

  it('carry the earliest known year of the buildings in them', () => {
    const { i, j } = squareIndex(DAM[0], DAM[1]);
    const ring = squareRing(i, j);
    const centre: Pos = [(ring[0][0] + ring[2][0]) / 2, (ring[0][1] + ring[2][1]) / 2];
    const elsewhere = offset(centre, 200, 0);
    const squares = squaresOf([
      { centre: offset(centre, -8, 0), year: 1920, mask: 0 },
      { centre: offset(centre, 8, 0), year: 1890, mask: 0 },
      { centre: offset(centre, 0, 8), year: 'unknown', mask: 0 },
      { centre: elsewhere, year: 'unknown', mask: 0 },
    ]);
    expect(squares).toHaveLength(2);
    const here = squares.find((s) => s.i === i && s.j === j);
    expect(here).toMatchObject({ year: 1890, mask: 0, buildings: 3 });
    const there = squares.find((s) => s !== here);
    expect(there).toMatchObject({ year: 'unknown', mask: 0, buildings: 1 });
  });

  it('are kept apart for buildings inside and outside a city sheet, so the edge of a sheet stays true', () => {
    const squares = squaresOf([
      { centre: offset(DAM, 1, 1), year: 1650, mask: 0b001000 },
      { centre: offset(DAM, 3, 3), year: 1930, mask: 0 },
    ]);
    expect(squares).toHaveLength(2);
    expect(squares.map((s) => [s.mask, s.year]).sort()).toEqual([[0, 1930], [0b001000, 1650]]);
    expect(squares[0].i).toBe(squares[1].i);
    expect(squares[0].j).toBe(squares[1].j);
  });

  it('come in the same order whatever the order of the buildings', () => {
    const list = [
      { centre: offset(DAM, 1, 1), year: 1650 as const, mask: 8 },
      { centre: offset(DAM, 300, 3), year: 1930 as const, mask: 0 },
      { centre: offset(DAM, -300, 90), year: 'unknown' as const, mask: 0 },
    ];
    expect(squaresOf([...list].reverse())).toEqual(squaresOf(list));
  });
});

describe('a tile', () => {
  it('decodes with layer b, buildings with the same properties as one feature with a polygon each', () => {
    const square = (x: number, y: number, size: number): Pos[] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
    const bytes = encodeTile([
      { props: { y: 1890, s3: 1 }, rings: [square(100, 100, 40)] },
      { props: { y: 1890, s3: 1 }, rings: [square(3000, 3000, 40)] },
      { props: { y: 1890, s3: 1 }, rings: [square(160, 100, 40), square(170, 110, 10)] }, // with a courtyard
      { props: {}, rings: [square(500, 500, 20)] },
    ]);
    const tile = new VectorTile(new PbfReader(bytes));
    expect(Object.keys(tile.layers)).toEqual(['b']);
    const layer = tile.layers.b;
    expect(layer.version).toBe(2);
    expect(layer.length).toBe(2);
    const features = [layer.feature(0), layer.feature(1)];
    const grey = features.find((f) => Object.keys(f.properties).length === 0);
    const dated = features.find((f) => f.properties.y === 1890);
    expect(grey?.loadGeometry()).toHaveLength(1);
    expect(dated?.properties).toEqual({ y: 1890, s3: 1 });
    const geometry = dated?.toGeoJSON(0, 0, 0).geometry as MultiPolygon;
    expect(geometry.type).toBe('MultiPolygon');
    expect(geometry.coordinates).toHaveLength(3);
    expect(geometry.coordinates.map((rings) => rings.length).sort()).toEqual([1, 1, 2]);
  });

  it('is the same bytes whatever the order of the buildings', () => {
    const square = (x: number, y: number, size: number): Pos[] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
    const list: TileShape[] = [
      { props: { y: 1890 }, rings: [square(100, 100, 40)] },
      { props: { y: 1700, s0: 1 }, rings: [square(900, 100, 40)] },
      { props: { y: 1890 }, rings: [square(3000, 3000, 40)] },
      { props: {}, rings: [square(500, 500, 20)] },
    ];
    expect(Buffer.from(encodeTile([...list].reverse())).equals(Buffer.from(encodeTile(list)))).toBe(true);
  });

  it('without buildings is ten bytes: layer b, version 2, 4096 units, nothing in it', () => {
    expect(Buffer.from(encodeTile([])).equals(Buffer.from(EMPTY_TILE))).toBe(true);
    //                               layer, 8 bytes | version 2 | name "b"        | extent 4096
    expect(Array.from(EMPTY_TILE)).toEqual([0x1a, 0x08, 0x78, 0x02, 0x0a, 0x01, 0x62, 0x28, 0x80, 0x20]);
    // a reader takes it and finds no feature
    expect(new VectorTile(new PbfReader(EMPTY_TILE)).layers).toEqual({});
    // shapes without any area are no buildings either
    expect(Buffer.from(encodeTile([{ props: { y: 1900 }, rings: [[[5, 5], [9, 5], [5, 5]]] }])).equals(Buffer.from(EMPTY_TILE))).toBe(true);
  });
});

describe('stage maps:buildings', () => {
  // five buildings near Dam square: two inside the 1909 sheet of the test, the rest 300 m east of it
  const inSheet = offset(DAM, 0, 0);
  const outside = offset(DAM, 300, 0);
  const old = building('0363100000000001', 1890, rect(inSheet, 8, 12, 15));
  const noYear = building('0363100000000002', 1005, rect(outside, 8, 12));
  const shed = building('0363100000000003', 1930, rect(offset(outside, 20, 0), 5, 6));
  const neverBuilt = building('0363100000000004', 1950, rect(offset(outside, 40, 0), 10, 10), 'Niet gerealiseerd pand');
  const gone = building('0363100000000005', 1880, rect(offset(outside, 60, 0), 10, 10), 'Pand gesloopt');
  const court = building('0363100000000006', 1921, rect(offset(inSheet, 0, 60), 30, 30), 'Pand in gebruik', [rect(offset(inSheet, 0, 60), 12, 12)]);
  const all = [old, noYear, shed, neverBuilt, gone, court];

  it('is offered under that name', () => {
    expect(Object.keys(stages)).toEqual(['maps:buildings']);
  });

  it('reads how long to wait from its arguments', () => {
    expect(parseArgs([])).toEqual({ waitMinutes: 0 });
    expect(parseArgs(['--wait-minutes', '60'])).toEqual({ waitMinutes: 60 });
    expect(parseArgs(['--wait-minutes=5'])).toEqual({ waitMinutes: 5 });
    expect(() => parseArgs(['--wait-minutes', 'long'])).toThrow();
    expect(() => parseArgs(['--fast'])).toThrow();
  });

  it('writes one polygon per building at zoom 12 to 15, with the year and the sheets', async () => {
    writeOutlines();
    await writeBuildings(all);
    const report = await runBuildings({ buildingsFile, outDir, log: quiet });

    for (const z of [12, 13, 14, 15]) {
      const tile = tileAt(DAM, z);
      const atOld = featuresAround(tile, inSheet);
      expect(atOld, `zoom ${z}`).toHaveLength(1);
      expect(atOld[0].props).toEqual({ y: 1890, s3: 1 });

      const atNoYear = featuresAround(tileAt(outside, z), outside);
      expect(atNoYear, `zoom ${z}`).toHaveLength(1);
      expect(atNoYear[0].props).toEqual({});

      // never built: not a building. Demolished: it stood, so it is drawn.
      expect(featuresAround(tileAt(outside, z), offset(outside, 40, 0))).toEqual([]);
      const atGone = featuresAround(tileAt(outside, z), offset(outside, 60, 0));
      expect(atGone.map((f) => f.props)).toEqual([{ y: 1880 }]);

      // the courtyard stays open
      const atCourt = featuresAround(tile, offset(inSheet, 12, 60));
      expect(atCourt.map((f) => f.props)).toEqual([{ y: 1921, s3: 1 }]);
      expect(featuresAround(tile, offset(inSheet, 0, 60))).toEqual([]);
    }
    expect(report.buildings).toMatchObject({ read: 6, drawn: 5, withYear: 4, withoutYear: 1, notABuilding: 1 });
    expect(report.buildings.inSheet).toEqual({ 'berckenrode-1625': 0, 'debroen-1724': 0, 'loman-1876': 0, 'pw-1909': 2, 'pw-1943': 0, 'pw-1985': 0 });
  });

  it('leaves buildings under 40 square metres out at zoom 12 and 13 only', async () => {
    expect(SMALL_BUILDING_M2).toBe(40);
    writeOutlines();
    await writeBuildings(all);
    await runBuildings({ buildingsFile, outDir, log: quiet });
    const at = offset(outside, 20, 0);
    expect(featuresAround(tileAt(at, 12), at)).toEqual([]);
    expect(featuresAround(tileAt(at, 13), at)).toEqual([]);
    expect(featuresAround(tileAt(at, 14), at).map((f) => f.props)).toEqual([{ y: 1930 }]);
    expect(featuresAround(tileAt(at, 15), at).map((f) => f.props)).toEqual([{ y: 1930 }]);
  });

  it('writes squares of 50 metres at zoom 10 and 11, each with the earliest known year in it', async () => {
    writeOutlines();
    // next to the building without a year: one of 1950 and one of 1910, all three in one square
    const { i, j } = squareIndex(outside[0], outside[1]);
    const ring = squareRing(i, j);
    const centre: Pos = [(ring[0][0] + ring[2][0]) / 2, (ring[0][1] + ring[2][1]) / 2];
    await writeBuildings([
      old,
      building('1', 1005, rect(offset(centre, -12, 0), 8, 12)),
      building('2', 1950, rect(offset(centre, 0, 0), 8, 12)),
      building('3', 1910, rect(offset(centre, 12, 0), 8, 12)),
      building('4', 1005, rect(offset(centre, 500, 0), 8, 12)),
      building('5', 1700, rect(offset(centre, 500, 15), 5, 6)), // a shed: too small to count from far away
    ]);
    const report = await runBuildings({ buildingsFile, outDir, log: quiet });
    for (const z of [10, 11]) {
      const tile = tileAt(centre, z);
      const here = featuresAround(tile, centre);
      expect(here.map((f) => f.props), `zoom ${z}`).toEqual([{ y: 1910 }]);
      const square = here[0].polygons.find((rings) => pointInPolygon(centre, rings));
      // a square of about 50 m: its corners are the corners of the grid, to the nearest tile unit
      const unit = 40075016.686 * Math.cos((DAM[1] * Math.PI) / 180) / 2 ** z / 4096;
      for (const corner of ring.slice(0, 4)) {
        const nearest = Math.min(...(square?.[0] ?? []).map((p) => distanceM(p[0], p[1], corner[0], corner[1])));
        expect(nearest).toBeLessThan(unit);
      }
      expect(featuresAround(tile, inSheet).map((f) => f.props)).toEqual([{ y: 1890, s3: 1 }]);
      expect(featuresAround(tile, offset(centre, 500, 0)).map((f) => f.props)).toEqual([{}]);
    }
    expect(report.squares).toMatchObject({ count: 3, withYear: 2, withoutYear: 1, minAreaM2: 40 });
  });

  it('writes the part file, and a tile for every place inside its bounds', async () => {
    writeOutlines();
    await writeBuildings([old, building('9', 1960, rect(offset(DAM, 3000, 2500), 10, 10))]);
    const report = await runBuildings({ buildingsFile, outDir, log: quiet });

    const part = JSON.parse(readFileSync(join(outDir, 'tiles', 'parts', 'buildings.json'), 'utf8'));
    expect(Object.keys(part)).toEqual(['buildings', 'outlines']);
    expect(part.buildings).toEqual({
      tiles: ['/data/tiles/buildings/{z}/{x}/{y}.pbf'],
      minzoom: 10,
      maxzoom: 15,
      layer: 'b',
      sheets: ['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909', 'pw-1943', 'pw-1985'],
      bounds: report.bounds,
    });
    expect(MIN_ZOOM).toBe(10);
    expect(MAX_ZOOM).toBe(15);
    expect(Object.keys(part.outlines)).toEqual([...SHEET_IDS]);
    expect(part.outlines['pw-1909']).toMatch(/^[0-9a-f]{64}$/);

    // the bounds hold both buildings, with four decimals
    const [w, s, e, n] = report.bounds;
    expect(w).toBeLessThan(DAM[0]);
    expect(e).toBeGreaterThan(offset(DAM, 3000, 2500)[0]);
    expect(s).toBeLessThan(DAM[1]);
    expect(n).toBeGreaterThan(offset(DAM, 3000, 2500)[1]);
    for (const v of report.bounds) expect(Number(v.toFixed(4))).toBe(v);

    // every tile that touches the bounds is on disk, with or without buildings, and can be read
    let files = 0;
    let empty = 0;
    for (let z = 10; z <= 15; z++) {
      const a = lonLatToTile(w, n, z);
      const b = lonLatToTile(e, s, z);
      for (let x = a.x; x <= b.x; x++) {
        for (let y = a.y; y <= b.y; y++) {
          expect(existsSync(tilePath(z, x, y)), `${z}/${x}/${y}`).toBe(true);
          const bytes = readFileSync(tilePath(z, x, y));
          if (decode(bytes, z, x, y).length === 0) empty++;
          files++;
        }
      }
    }
    expect(allTileFiles()).toHaveLength(files);
    expect(empty).toBeGreaterThan(0);
    expect(report.zooms.map((zoom) => zoom.z)).toEqual([10, 11, 12, 13, 14, 15]);
    expect(report.zooms.reduce((sum, zoom) => sum + zoom.tiles, 0)).toBe(files);
    expect(report.zooms.reduce((sum, zoom) => sum + zoom.empty, 0)).toBe(empty);
    const bytesOnDisk = allTileFiles().reduce((sum, file) => sum + readFileSync(join(outDir, 'tiles', 'buildings', file)).length, 0);
    expect(report.zooms.reduce((sum, zoom) => sum + zoom.bytes, 0)).toBe(bytesOnDisk);
    expect(JSON.parse(readFileSync(join(outDir, 'report', 'maps-buildings.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(report)));
  });

  it('writes no tile above 500 KB: a tile that would be larger leaves out its smallest buildings', async () => {
    expect(MAX_TILE_BYTES).toBe(500_000);
    writeOutlines();
    // 400 buildings in a block of 400 m (inside one tile of zoom 12), each of another year and a little larger than the one before
    const list: BagBuilding[] = [];
    const place = (k: number): Pos => offset(DAM, 400 + (k % 20) * 20, -400 + Math.floor(k / 20) * 20);
    for (let k = 0; k < 400; k++) {
      const side = 7 + k * 0.02;
      list.push(building(String(k), 1500 + k, rect(place(k), side, side)));
    }
    expect(lonLatToTile(...place(0), 12)).toEqual(lonLatToTile(...place(399), 12));
    await writeBuildings(list);
    const limit = 3000;
    const report = await runBuildings({ buildingsFile, outDir, log: quiet, maxTileBytes: limit });

    for (const file of allTileFiles()) {
      expect(readFileSync(join(outDir, 'tiles', 'buildings', file)).length, file).toBeLessThanOrEqual(limit);
    }
    expect(report.largest.bytes).toBeLessThanOrEqual(limit);
    expect(report.fitted.length).toBeGreaterThan(0);
    for (const fit of report.fitted) {
      expect(fit.leftOut).toBeGreaterThan(0);
      expect(fit.neverDrawn).toBe(0);
      expect(fit.smallestKeptM2).toBeGreaterThan(49);
    }
    // in a tile that had to shrink, the largest building is still there and the smallest is not
    const first = report.fitted.find((fit) => fit.tile.startsWith('12/'));
    expect(first).toBeDefined();
    const [z, x, y] = (first?.tile ?? '').split('/').map(Number);
    const tile = decode(readFileSync(tilePath(z, x, y)), z, x, y);
    expect(tile.some((f) => f.props.y === 1899)).toBe(true);
    expect(tile.some((f) => f.props.y === 1500)).toBe(false);

    // with the real limit nothing is left out
    const roomy = await runBuildings({ buildingsFile, outDir, log: quiet });
    expect(roomy.fitted).toEqual([]);
    expect(roomy.largest.bytes).toBeLessThanOrEqual(500_000);
    expect(tileAt(place(0), 12).some((f) => f.props.y === 1500)).toBe(true);
  });

  it('leaves out first what the map never draws: buildings inside all six city sheets', async () => {
    // all six sheets around Dam square; 200 small buildings inside them and 200 larger ones 600 m to the east
    const around = box(4.8915, 52.3722, 4.8945, 52.3738);
    writeOutlines(Object.fromEntries(SHEET_IDS.map((id) => [id, around])));
    const list: BagBuilding[] = [];
    for (let k = 0; k < 200; k++) {
      list.push(building(`in${k}`, 1600 + k, rect(offset(DAM, -90 + (k % 20) * 9, -80 + Math.floor(k / 20) * 16), 8, 8 + k * 0.01)));
      list.push(building(`out${k}`, 1800 + k, rect(offset(DAM, 600 + (k % 20) * 12, -80 + Math.floor(k / 20) * 16), 7, 7 - k * 0.001)));
    }
    await writeBuildings(list);
    const whole = await runBuildings({ buildingsFile, outDir, log: quiet });
    expect(whole.buildings.inSheet['pw-1985']).toBe(200);
    const z12 = whole.zooms.find((zoom) => zoom.z === 12);
    expect(z12?.polygons).toBe(400);

    // room for about three quarters of the tile of zoom 12
    const limit = Math.round((z12?.largest.bytes ?? 0) * 0.75);
    const report = await runBuildings({ buildingsFile, outDir, log: quiet, maxTileBytes: limit });
    const fit = report.fitted.find((f) => f.tile === z12?.largest.tile);
    expect(fit).toBeDefined();
    expect(fit?.leftOut).toBeGreaterThan(50);
    expect(fit?.neverDrawn).toBe(fit?.leftOut);
    expect(fit?.smallestKeptM2).toBeUndefined();
    const tile = tileAt(DAM, 12);
    // every building outside the sheets is still there, though they are the smaller ones
    expect(tile.filter((f) => f.props.s0 === undefined).reduce((sum, f) => sum + f.polygons.length, 0)).toBe(200);
    expect(tile.filter((f) => f.props.s0 === 1).reduce((sum, f) => sum + f.polygons.length, 0)).toBe(200 - (fit?.leftOut ?? 0));
    // of the ones inside, the smallest went
    expect(tile.some((f) => f.props.y === 1600)).toBe(false);
    expect(tile.some((f) => f.props.y === 1799)).toBe(true);

    // with room for a fifth, buildings that can be drawn go too, and the report says how small the smallest left is
    const tight = await runBuildings({ buildingsFile, outDir, log: quiet, maxTileBytes: Math.round((z12?.largest.bytes ?? 0) * 0.2) });
    const tightFit = tight.fitted.find((f) => f.tile === z12?.largest.tile);
    expect(tightFit?.neverDrawn).toBe(200);
    expect(tightFit?.leftOut).toBeGreaterThan(200);
    expect(tightFit?.smallestKeptM2).toBeGreaterThan(48);
    const left = tileAt(DAM, 12);
    expect(left.some((f) => f.props.s0 === 1)).toBe(false);
    expect(left.some((f) => f.props.y === 1800)).toBe(true); // the largest of those outside
    expect(left.some((f) => f.props.y === 1999)).toBe(false);
  });

  it('puts a building on the edge of two tiles in both, cut off just outside each', async () => {
    writeOutlines();
    // the line between tiles 16829 and 16830 of zoom 15 runs just east of Dam square
    const edgeLon = (16830 / 32768) * 360 - 180;
    const onEdge: Pos = [edgeLon, DAM[1]];
    expect(lonLatToTile(edgeLon - 1e-6, DAM[1], 15).x).toBe(16829);
    expect(lonLatToTile(edgeLon + 1e-6, DAM[1], 15).x).toBe(16830);
    // 400 m wide: wider than the margin of a tile (64 units, 12 m at zoom 15)
    await writeBuildings([building('wide', 1955, rect(onEdge, 400, 30)), building('far', 1960, rect(offset(onEdge, 2000, 0), 10, 10))]);
    await runBuildings({ buildingsFile, outDir, log: quiet });
    const y = lonLatToTile(edgeLon, DAM[1], 15).y;
    for (const [x, inside] of [[16829, offset(onEdge, -150, 0)], [16830, offset(onEdge, 150, 0)]] as [number, Pos][]) {
      const bytes = readFileSync(tilePath(15, x, y));
      expect(featuresAround(decode(bytes, 15, x, y), inside).map((f) => f.props)).toEqual([{ y: 1955 }]);
      const layer = new VectorTile(new PbfReader(bytes)).layers[LAYER];
      for (let i = 0; i < layer.length; i++) {
        for (const ring of layer.feature(i).loadGeometry()) {
          for (const p of ring) {
            expect(p.x).toBeGreaterThanOrEqual(-64);
            expect(p.x).toBeLessThanOrEqual(4096 + 64);
          }
        }
      }
      // the cut lies outside the tile itself
      const xs = layer.feature(0).loadGeometry()[0].map((p) => p.x);
      expect(x === 16829 ? Math.max(...xs) : Math.min(...xs)).toBe(x === 16829 ? 4096 + 64 : -64);
    }
    // a tile the building does not reach into has nothing of it
    expect(decode(readFileSync(tilePath(15, 16831, y)), 15, 16831, y).some((f) => f.props.y === 1955)).toBe(false);
  });

  it('counts in its report the polygons that are in the tiles, also where a cut leaves nothing', async () => {
    writeOutlines();
    // the corner shared by four tiles of zoom 15, and places counted from it in tile units (east, south)
    const scale = 4096 * 2 ** 15;
    const corner = { x: 16830 * 4096, y: (lonLatToTile(DAM[0], DAM[1], 15).y + 1) * 4096 };
    const at = (east: number, south: number): Pos => [
      ((corner.x + east) / scale - 0.5) * 360,
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (corner.y + south)) / scale))) * 180) / Math.PI,
    ];
    // a triangle in the north-west tile whose long side touches the margin of the south-east tile in one point only
    const triangle = [at(-400, -400), at(12, -140), at(-140, 12), at(-400, -400)];
    await writeBuildings([building('touching', 1930, triangle)]);
    const report = await runBuildings({ buildingsFile, outDir, log: quiet });
    const inTiles = new Map<number, number>();
    for (const file of allTileFiles()) {
      const [z, x, name] = file.split(sep);
      const y = name.replace('.pbf', '');
      const count = decode(readFileSync(tilePath(Number(z), Number(x), Number(y))), Number(z), Number(x), Number(y)).reduce((sum, f) => sum + f.polygons.length, 0);
      inTiles.set(Number(z), (inTiles.get(Number(z)) ?? 0) + count);
    }
    for (const zoom of report.zooms) expect(zoom.polygons, `zoom ${zoom.z}`).toBe(inTiles.get(zoom.z));
    // north-west, north-east and south-west; nothing of it in the south-east tile
    expect(inTiles.get(15)).toBe(3);
    const southEast = lonLatToTile(...at(100, 100), 15);
    expect(decode(readFileSync(tilePath(15, southEast.x, southEast.y)), 15, southEast.x, southEast.y)).toEqual([]);
  });

  it('gives the same files on a second run and clears tiles of an earlier run', async () => {
    writeOutlines();
    await writeBuildings(all);
    await runBuildings({ buildingsFile, outDir, log: quiet });
    const read = (): Map<string, string> => new Map(allTileFiles().map((file) => [file, readFileSync(join(outDir, 'tiles', 'buildings', file)).toString('base64')]));
    const before = read();
    const partBefore = readFileSync(join(outDir, 'tiles', 'parts', 'buildings.json'), 'utf8');

    const stale = join(outDir, 'tiles', 'buildings', '15', '1', '1.pbf');
    mkdirSync(join(outDir, 'tiles', 'buildings', '15', '1'), { recursive: true });
    writeFileSync(stale, 'old');
    await runBuildings({ buildingsFile, outDir, log: quiet });
    expect(existsSync(stale)).toBe(false);
    expect(read()).toEqual(before);
    expect(readFileSync(join(outDir, 'tiles', 'parts', 'buildings.json'), 'utf8')).toBe(partBefore);
    // nothing of the swap is left behind
    expect(readdirSync(join(outDir, 'tiles')).sort()).toEqual(['buildings', 'outlines', 'parts']);
  });

  it('writes nothing without the six outlines', async () => {
    writeOutlines();
    rmSync(join(outDir, 'tiles', 'outlines', 'pw-1985.geojson'));
    await writeBuildings(all);
    const failure = await runBuildings({ buildingsFile, outDir, log: quiet }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(MissingOutlinesError);
    expect((failure as Error).message).toMatch(/BLOCKED/);
    expect((failure as Error).message).toContain('pw-1985');
    expect(existsSync(join(outDir, 'tiles', 'buildings'))).toBe(false);
    expect(existsSync(join(outDir, 'tiles', 'parts', 'buildings.json'))).toBe(false);
  });

  it('keeps the tiles of an earlier run when the outlines have gone', async () => {
    writeOutlines();
    await writeBuildings(all);
    await runBuildings({ buildingsFile, outDir, log: quiet });
    const before = allTileFiles();
    rmSync(join(outDir, 'tiles', 'outlines', 'pw-1985.geojson'));
    await expect(runBuildings({ buildingsFile, outDir, log: quiet })).rejects.toBeInstanceOf(MissingOutlinesError);
    expect(allTileFiles()).toEqual(before);
  });

  it('waits for the outlines when asked, looking once a minute', async () => {
    await writeBuildings(all);
    const waits: number[] = [];
    const sleepImpl = async (ms: number): Promise<void> => {
      waits.push(ms);
      if (waits.length === 3) writeOutlines();
    };
    const report = await runBuildings({ buildingsFile, outDir, log: quiet, waitMinutes: 60, sleepImpl });
    expect(waits).toEqual([60_000, 60_000, 60_000]);
    expect(report.buildings.drawn).toBe(5);
    expect(existsSync(join(outDir, 'tiles', 'parts', 'buildings.json'))).toBe(true);
  });

  it('gives up when the outlines have not come after the wait', async () => {
    await writeBuildings(all);
    const waits: number[] = [];
    const sleepImpl = async (ms: number): Promise<void> => {
      waits.push(ms);
    };
    const failure = await runBuildings({ buildingsFile, outDir, log: quiet, waitMinutes: 4, sleepImpl }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(MissingOutlinesError);
    expect((failure as MissingOutlinesError).missing).toEqual([...SHEET_IDS]);
    expect(waits).toHaveLength(4);
    expect(existsSync(join(outDir, 'tiles', 'buildings'))).toBe(false);
  });

  it('says so when the buildings of the register are not on disk', async () => {
    writeOutlines();
    await expect(runBuildings({ buildingsFile, outDir, log: quiet })).rejects.toThrow(/build:geo/);
    expect(existsSync(join(outDir, 'tiles', 'buildings'))).toBe(false);
  });
});
