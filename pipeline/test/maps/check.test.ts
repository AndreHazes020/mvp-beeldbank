import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REFUSED_HOSTS, USER_AGENT } from '../../src/config.ts';
import { lonLatToTile, rdToWgs84, distanceM } from '../../src/lib/geo.ts';
import { resetHostState } from '../../src/lib/http.ts';
import { seededRandom } from '../../src/lib/rng.ts';
import {
  CHECK_HOSTS,
  CHECK_ORIGIN,
  CITY_MAPS,
  DAM,
  DAM_RD,
  KADASTER_GRID,
  KADASTER_YEARS,
  checkMaps,
  examineTile,
  formatTable,
  pickZooms,
  pictureInfo,
  rdTile,
  stages,
  writeMapsReport,
  type MapCheck,
  type MapsReport,
} from '../../src/maps/check.ts';

// ---------------------------------------------------------------------------------------------
// Pictures made here, so no downloaded tile sits in the repository

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

interface PngSpec {
  width?: number;
  height?: number;
  /** 0 grey, 2 RGB, 3 palette, 6 RGBA */
  colorType: 0 | 2 | 3 | 6;
  bitDepth?: 1 | 2 | 4 | 8;
  /** Row filter used for every row. */
  filter?: 0 | 1 | 2 | 3 | 4;
  palette?: [number, number, number][];
  /** Alpha per palette entry. */
  trns?: number[];
  /** 0 stores the rows unpacked, as a simple tile writer does. Default: packed as small as possible. */
  level?: number;
  /** Store the picture in seven passes of growing detail (Adam7), as the two oldest city maps are. */
  interlaced?: boolean;
  /** The samples of one pixel (1, 3 or 4 numbers). */
  pixel: (x: number, y: number) => number[];
}

function makePng(spec: PngSpec): Buffer {
  const width = spec.width ?? 256;
  const height = spec.height ?? 256;
  const bitDepth = spec.bitDepth ?? 8;
  const channels = spec.colorType === 2 ? 3 : spec.colorType === 6 ? 4 : 1;
  const bitsPerPixel = channels * bitDepth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const filter = spec.filter ?? 0;

  // the rows of one pass: the pixels at x0, x0 + dx, ... of the lines y0, y0 + dy, ...
  const rows: Buffer[] = [];
  const pass = (x0: number, y0: number, dx: number, dy: number): void => {
    const passWidth = Math.ceil((width - x0) / dx);
    const passHeight = Math.ceil((height - y0) / dy);
    if (passWidth <= 0 || passHeight <= 0) return;
    const passBytes = Math.ceil((passWidth * bitsPerPixel) / 8);
    let previous = Buffer.alloc(passBytes);
    for (let j = 0; j < passHeight; j++) {
      const raw = Buffer.alloc(passBytes);
      for (let i = 0; i < passWidth; i++) {
        const samples = spec.pixel(x0 + i * dx, y0 + j * dy);
        if (bitDepth === 8) {
          for (let c = 0; c < channels; c++) raw[i * channels + c] = samples[c];
        } else {
          const bit = i * bitDepth;
          raw[bit >> 3] |= samples[0] << (8 - bitDepth - (bit & 7));
        }
      }
      const line = Buffer.alloc(passBytes + 1);
      line[0] = filter;
      for (let i = 0; i < passBytes; i++) {
        const left = i >= bpp ? raw[i - bpp] : 0;
        const up = previous[i];
        const upLeft = i >= bpp ? previous[i - bpp] : 0;
        const predicted = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, upLeft);
        line[i + 1] = (raw[i] - predicted) & 0xff;
      }
      rows.push(line);
      previous = raw;
    }
  };
  if (spec.interlaced) {
    for (const [x0, y0, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]) pass(x0, y0, dx, dy);
  } else {
    pass(0, 0, 1, 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = spec.colorType;
  ihdr[12] = spec.interlaced ? 1 : 0;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr)];
  if (spec.palette) parts.push(pngChunk('PLTE', Buffer.from(spec.palette.flat())));
  if (spec.trns) parts.push(pngChunk('tRNS', Buffer.from(spec.trns)));
  parts.push(pngChunk('IDAT', deflateSync(Buffer.concat(rows), { level: spec.level ?? 9 })), pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/** A JPEG as far as its markers go: real headers, `scanBytes` of filler where the picture data would be. */
function makeJpegShell(width: number, height: number, sampling: [number, number][], scanBytes: number): Buffer {
  const segment = (marker: number, data: Buffer): Buffer => {
    const head = Buffer.alloc(4);
    head[0] = 0xff;
    head[1] = marker;
    head.writeUInt16BE(data.length + 2, 2);
    return Buffer.concat([head, data]);
  };
  const sof = Buffer.alloc(6 + 3 * sampling.length);
  sof[0] = 8;
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  sof[5] = sampling.length;
  sampling.forEach(([h, v], i) => {
    sof[6 + 3 * i] = i + 1;
    sof[7 + 3 * i] = (h << 4) | v;
    sof[8 + 3 * i] = i === 0 ? 0 : 1;
  });
  const sos = Buffer.alloc(1 + 2 * sampling.length + 3);
  sos[0] = sampling.length;
  sampling.forEach((_, i) => {
    sos[1 + 2 * i] = i + 1;
    sos[2 + 2 * i] = i === 0 ? 0x00 : 0x11;
  });
  sos[sos.length - 2] = 63;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    segment(0xdb, Buffer.alloc(65, 16)),
    segment(0xc0, sof),
    segment(0xc4, Buffer.alloc(29, 1)),
    segment(0xda, sos),
    Buffer.alloc(scanBytes, 0x55),
    Buffer.from([0xff, 0xd9]),
  ]);
}

const random = seededRandom(7);
/** 256 x 256 grey noise: a tile with a picture on it. */
const NOISE_PNG = makePng({ colorType: 0, pixel: () => [Math.floor(random() * 256)] });
/** One colour, but stored unpacked: far over the 400 bytes that give a flat tile away by size alone. */
const BLACK_PNG = makePng({ colorType: 3, palette: [[0, 0, 0], [255, 255, 255]], level: 0, pixel: () => [0] });
const DETAIL_JPEG = makeJpegShell(256, 256, [[2, 2], [1, 1], [1, 1]], 20_000);
const FLAT_JPEG = makeJpegShell(256, 256, [[2, 2], [1, 1], [1, 1]], 1_030);
/** The start of a vector tile: one layer message, then filler. */
const VECTOR_TILE = Buffer.concat([Buffer.from([0x1a, 0xcc, 0x07]), Buffer.alloc(972, 0x20)]);

// ---------------------------------------------------------------------------------------------
// A stand-in for the four map hosts

const ARCGIS = 'https://tiles.arcgis.com/tiles/nSZVuSZjHpEZZbRo/arcgis/rest/services';
const TILE_SEGMENT = '20990101_000000_pt';

function serviceJson(year: number): string {
  return JSON.stringify({
    name: `Historische_tijdreis_${year}`,
    copyrightText: 'Esri Nederland; Kadaster; test',
    minLOD: 0,
    maxLOD: 11,
    spatialReference: { wkid: 28992, latestWkid: 28992 },
    tileInfo: {
      rows: 256,
      cols: 256,
      format: 'MIXED',
      origin: { x: KADASTER_GRID.originX, y: KADASTER_GRID.originY },
      spatialReference: { wkid: 28992, latestWkid: 28992 },
      lods: KADASTER_GRID.resolutions.map((resolution, level) => ({ level, resolution, scale: 12288000 / 2 ** level })),
    },
  });
}

const STYLE_JSON = JSON.stringify({
  version: 8,
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  sprite: 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm',
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  layers: [{ id: 'background', type: 'background' }],
});

const TILE_JSON = JSON.stringify({
  tilejson: '3.0.0',
  tiles: [`https://tiles.openfreemap.org/planet/${TILE_SEGMENT}/{z}/{x}/{y}.pbf`],
  attribution: 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap',
  minzoom: 0,
  maxzoom: 14,
});

interface Call { url: string; headers: Record<string, string> }
type Override = (url: URL, headers: Record<string, string>) => Response | undefined | never;

function respond(body: Buffer | string, status: number, headers: Record<string, string>): Response {
  return new Response(typeof body === 'string' ? body : new Uint8Array(body), { status, headers });
}

const forbidden = (): Response =>
  respond('<html><head><title>403 Forbidden</title></head><body><h1>Forbidden</h1></body></html>', 403, {
    'content-type': 'text/html; charset=iso-8859-1',
  });

/** Every host answers well, unless `override` returns something else for the address. */
function fakeHosts(override: Override = () => undefined) {
  const calls: Call[] = [];
  const impl = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ url: url.href, headers });
    const other = override(url, headers);
    if (other) return other;

    if (url.hostname === 'images.huygens.knaw.nl' || url.hostname === 'images.diginfra.net') {
      const jpeg = url.pathname.endsWith('.jpeg');
      return respond(jpeg ? DETAIL_JPEG : NOISE_PNG, 200, {
        'content-type': jpeg ? 'image/jpeg' : 'image/png',
        'access-control-allow-origin': '*',
      });
    }
    if (url.hostname === 'tiles.arcgis.com') {
      const cors = headers.origin ? { 'access-control-allow-origin': headers.origin } : undefined;
      const service = /Historische_tijdreis_(\d+)\/MapServer$/.exec(url.pathname);
      if (service) return respond(serviceJson(Number(service[1])), 200, { 'content-type': 'application/json; charset=utf-8', ...cors });
      return respond(DETAIL_JPEG, 200, { 'content-type': 'image/jpeg', ...cors });
    }
    if (url.hostname === 'tiles.openfreemap.org') {
      const cors = { 'access-control-allow-origin': '*' };
      if (url.pathname === '/styles/positron') return respond(STYLE_JSON, 200, { 'content-type': 'application/json', ...cors });
      if (url.pathname === '/planet') return respond(TILE_JSON, 200, { 'content-type': 'application/json', ...cors });
      return respond(VECTOR_TILE, 200, { 'content-type': 'application/vnd.mapbox-vector-tile', ...cors });
    }
    throw new Error(`the test did not expect a request to ${url.href}`);
  }) as typeof fetch;
  return { impl, calls };
}

/** Tiles around the 1943 map that its first host refused when the contract was written (none of them is a Dam square tile). */
const EDGE_1943 = /\/pw-1943\/(14\/84[02]\d\/|15\/168(18|20|39)\/|15\/16829\/107(60|77)\.|16\/336(54|78)\/|17\/67(268|354)\/)/;

async function run(override?: Override): Promise<{ report: MapsReport; calls: Call[] }> {
  const hosts = fakeHosts(override);
  const report = await checkMaps({ fetchImpl: hosts.impl, sleepImpl: async () => {}, rawDir: null });
  return { report, calls: hosts.calls };
}

function mapOf(report: MapsReport, id: string): MapCheck {
  const found = report.maps.find((m) => m.id === id);
  if (!found) throw new Error(`no map ${id} in the report`);
  return found;
}

beforeEach(() => {
  resetHostState();
});

// ---------------------------------------------------------------------------------------------

describe('pickZooms', () => {
  it('takes 12, 14 and 16 when the map has them', () => {
    expect(pickZooms(12, 20)).toEqual([12, 14, 16]);
    expect(pickZooms(12, 21)).toEqual([12, 14, 16]);
  });

  it('takes the nearest zoom that exists, three different ones', () => {
    expect(pickZooms(14, 19)).toEqual([14, 15, 16]);
    expect(pickZooms(0, 14)).toEqual([12, 13, 14]);
  });

  it('gives fewer than three when the map has fewer levels', () => {
    expect(pickZooms(15, 16)).toEqual([15, 16]);
    expect(pickZooms(13, 13)).toEqual([13]);
  });
});

describe('the place that is tested', () => {
  it('is Dam square, in the tile the contract names', () => {
    expect(lonLatToTile(DAM.lon, DAM.lat, 15)).toEqual({ x: 16829, y: 10768 });
    expect(lonLatToTile(DAM.lon, DAM.lat, 14)).toEqual({ x: 8414, y: 5384 });
  });

  it('has the same position in the Dutch grid', () => {
    const [lon, lat] = rdToWgs84(DAM_RD[0], DAM_RD[1]);
    expect(distanceM(lon, lat, DAM.lon, DAM.lat)).toBeLessThan(2);
  });

  it('falls in the Kadaster tiles the contract names', () => {
    expect(rdTile(DAM_RD[0], DAM_RD[1], 9)).toEqual({ row: 18839, col: 18846 });
    expect(rdTile(DAM_RD[0], DAM_RD[1], 10)).toEqual({ row: 37678, col: 37692 });
    expect(rdTile(DAM_RD[0], DAM_RD[1], 11)).toEqual({ row: 75356, col: 75385 });
  });

  it('lies inside the sheet of every city map', () => {
    for (const map of CITY_MAPS) {
      const [west, south, east, north] = map.bounds;
      expect(DAM.lon > west && DAM.lon < east && DAM.lat > south && DAM.lat < north, map.id).toBe(true);
    }
  });
});

describe('pictureInfo', () => {
  it('reads the size of a PNG and of a JPEG', () => {
    expect(pictureInfo(NOISE_PNG)).toMatchObject({ format: 'png', width: 256, height: 256, fill: 'none' });
    expect(pictureInfo(DETAIL_JPEG)).toMatchObject({ format: 'jpeg', width: 256, height: 256, fill: 'none' });
    expect(pictureInfo(makePng({ width: 20, height: 10, colorType: 2, pixel: (x, y) => [x * 9, y * 20, 7] }))).toMatchObject({
      width: 20,
      height: 10,
      fill: 'none',
    });
  });

  it('is null for something that is no picture', () => {
    expect(pictureInfo(Buffer.from('<html>no</html>'))).toBeNull();
    expect(pictureInfo(Buffer.alloc(0))).toBeNull();
  });

  it('sees one flat colour in a PNG, whatever row filter wrote it', () => {
    for (const filter of [0, 1, 2, 3, 4] as const) {
      expect(pictureInfo(makePng({ colorType: 6, filter, pixel: () => [10, 120, 200, 255] }))?.fill, `filter ${filter}`).toBe('flat');
      expect(pictureInfo(makePng({ colorType: 2, filter, pixel: () => [200, 200, 190] }))?.fill, `filter ${filter}`).toBe('flat');
    }
    expect(pictureInfo(BLACK_PNG)?.fill).toBe('flat');
    expect(pictureInfo(makePng({ colorType: 3, bitDepth: 1, palette: [[0, 0, 0], [255, 255, 255]], pixel: () => [1] }))?.fill).toBe('flat');
  });

  it('does not call a ramp flat that is stored as equal bytes', () => {
    // with the "left neighbour" filter every stored byte of a ramp is 1
    for (const filter of [1, 3, 4] as const) {
      expect(pictureInfo(makePng({ colorType: 0, filter, pixel: (x) => [x] }))?.fill, `filter ${filter}`).toBe('none');
    }
    expect(pictureInfo(makePng({ colorType: 0, filter: 2, pixel: (_, y) => [y] }))?.fill).toBe('none');
    expect(pictureInfo(makePng({ colorType: 3, bitDepth: 4, palette: [[0, 0, 0], [90, 90, 90], [255, 255, 255]], pixel: (x) => [x % 3] }))?.fill).toBe('none');
  });

  it('sees a tile that is only black, white and transparent fill', () => {
    const blackAndClear = makePng({ colorType: 6, pixel: (x) => (x < 100 ? [0, 0, 0, 255] : [0, 0, 0, 0]) });
    expect(pictureInfo(blackAndClear)?.fill).toBe('edge');
    const blackAndWhite = makePng({ colorType: 3, palette: [[0, 0, 0], [255, 255, 255]], pixel: (x, y) => [x > y ? 1 : 0] });
    expect(pictureInfo(blackAndWhite)?.fill).toBe('edge');
    const clearOnly = makePng({ colorType: 3, palette: [[9, 9, 9], [70, 80, 90]], trns: [0, 0], pixel: (x) => [x & 1] });
    expect(pictureInfo(clearOnly)?.fill).toBe('flat');
    const withGrey = makePng({ colorType: 6, pixel: (x) => (x === 5 ? [128, 128, 128, 255] : [0, 0, 0, 255]) });
    expect(pictureInfo(withGrey)?.fill).toBe('none');
  });

  it('reads a PNG stored in seven passes, as the two oldest city maps are', () => {
    for (const filter of [0, 1, 4] as const) {
      expect(pictureInfo(makePng({ colorType: 6, interlaced: true, filter, level: 0, pixel: () => [0, 0, 0, 255] }))).toMatchObject({
        width: 256,
        height: 256,
        fill: 'flat',
      });
      expect(pictureInfo(makePng({ colorType: 6, interlaced: true, filter, pixel: (x, y) => [x, y, 99, 255] }))?.fill, `filter ${filter}`).toBe('none');
      // one pixel that differs, in the last pass only
      expect(pictureInfo(makePng({ colorType: 6, interlaced: true, filter, pixel: (x, y) => (x === 200 && y === 37 ? [0, 0, 1, 255] : [0, 0, 0, 255]) }))?.fill).toBe('none');
    }
    const blackAndClear = makePng({ colorType: 6, interlaced: true, filter: 4, pixel: (x, y) => (x + y < 300 ? [0, 0, 0, 255] : [50, 60, 70, 0]) });
    expect(pictureInfo(blackAndClear)?.fill).toBe('edge');
    // sizes that leave some passes without a single pixel
    expect(pictureInfo(makePng({ width: 5, height: 3, colorType: 2, interlaced: true, pixel: () => [7, 7, 7] }))).toMatchObject({ width: 5, height: 3, fill: 'flat' });
    expect(pictureInfo(makePng({ width: 1, height: 1, colorType: 0, interlaced: true, pixel: () => [7] }))?.fill).toBe('flat');
    expect(pictureInfo(makePng({ width: 3, height: 9, colorType: 3, bitDepth: 2, interlaced: true, palette: [[0, 0, 0], [5, 5, 5]], pixel: (x, y) => [y === 8 && x === 2 ? 1 : 0] }))?.fill).toBe('none');
  });

  it('sees a JPEG without picture detail by the size of its data', () => {
    expect(pictureInfo(FLAT_JPEG)).toMatchObject({ format: 'jpeg', width: 256, height: 256, fill: 'flat' });
    expect(pictureInfo(makeJpegShell(256, 256, [[1, 1], [1, 1], [1, 1]], 1_800))?.fill).toBe('flat');
    expect(pictureInfo(makeJpegShell(256, 256, [[1, 1], [1, 1], [1, 1]], 5_000))?.fill).toBe('none');
  });

  it('calls a PNG that stops half way damaged', () => {
    expect(pictureInfo(NOISE_PNG.subarray(0, 30_000))?.fill).toBe('damaged');
    expect(pictureInfo(NOISE_PNG.subarray(0, 20))).toBeNull();
    expect(pictureInfo(NOISE_PNG.subarray(0, 30))).toMatchObject({ width: 256, height: 256, fill: 'damaged' });
    expect(examineTile('raster', 200, NOISE_PNG.subarray(0, 30_000))).toMatchObject({ ok: false, note: 'the picture is cut off or damaged' });
  });

  it('does not unpack a picture far larger than a tile, and never throws on broken bytes', () => {
    const huge = Buffer.from(NOISE_PNG);
    huge.writeUInt32BE(50_000, 16);
    huge.writeUInt32BE(50_000, 20);
    expect(pictureInfo(huge)).toMatchObject({ width: 50_000, height: 50_000, fill: 'unknown' });
    expect(examineTile('raster', 200, huge)).toMatchObject({ ok: true, note: 'pixels not read: a form of picture this check does not unpack' });

    const noise = seededRandom(99);
    for (const good of [NOISE_PNG, BLACK_PNG, DETAIL_JPEG]) {
      for (let round = 0; round < 40; round++) {
        const broken = Buffer.from(good);
        for (let i = 0; i < 6; i++) broken[Math.floor(noise() * Math.min(broken.length, 400))] = Math.floor(noise() * 256);
        expect(() => examineTile('raster', 200, broken)).not.toThrow();
        expect(() => examineTile('raster', 200, broken.subarray(0, Math.floor(noise() * broken.length)))).not.toThrow();
      }
    }
  });
});

describe('examineTile', () => {
  it('accepts a picture and a vector tile', () => {
    expect(examineTile('raster', 200, NOISE_PNG)).toMatchObject({ ok: true, width: 256, height: 256 });
    expect(examineTile('raster', 200, DETAIL_JPEG).ok).toBe(true);
    expect(examineTile('vector', 200, VECTOR_TILE).ok).toBe(true);
  });

  it('rejects every status but 200', () => {
    expect(examineTile('raster', 403, Buffer.from('<html>Forbidden</html>'))).toMatchObject({ ok: false, note: 'HTTP 403' });
    expect(examineTile('raster', 404, Buffer.alloc(0))).toMatchObject({ ok: false, note: 'HTTP 404' });
    expect(examineTile('vector', 204, Buffer.alloc(0)).ok).toBe(false);
  });

  it('rejects a 200 with one flat colour', () => {
    expect(BLACK_PNG.length).toBeGreaterThan(400); // not caught by the size alone
    expect(examineTile('raster', 200, BLACK_PNG)).toMatchObject({ ok: false, width: 256 });
    expect(examineTile('raster', 200, BLACK_PNG).note).toMatch(/flat colour/);
    expect(examineTile('raster', 200, FLAT_JPEG).note).toMatch(/flat colour/);
  });

  it('rejects a body under 400 bytes', () => {
    const tiny = makePng({ width: 8, height: 8, colorType: 0, pixel: (x, y) => [x * 30 + y] });
    expect(tiny.length).toBeLessThan(400);
    expect(pictureInfo(tiny)?.fill).toBe('none');
    expect(examineTile('raster', 200, tiny)).toMatchObject({ ok: false });
    expect(examineTile('raster', 200, tiny).note).toMatch(/under 400 bytes/);
    expect(examineTile('vector', 200, Buffer.from([0x1a, 0x02, 0x00, 0x00])).ok).toBe(false);
  });

  it('rejects an empty body, which is how a vector tile above the top zoom arrives', () => {
    expect(examineTile('vector', 200, Buffer.alloc(0))).toMatchObject({ ok: false, note: 'HTTP 200 with an empty body' });
  });

  it('rejects an error object and a web page sent with status 200', () => {
    const error = Buffer.from('{"error":{"code":499,"message":"Token Required.","details":null}}' + ' '.repeat(500));
    expect(examineTile('raster', 200, error)).toMatchObject({ ok: false });
    expect(examineTile('raster', 200, error).note).toMatch(/499.*Token Required/);
    expect(examineTile('raster', 200, Buffer.from('<html>' + 'x'.repeat(600) + '</html>')).ok).toBe(false);
    expect(examineTile('vector', 200, Buffer.from('<html>' + 'x'.repeat(600) + '</html>')).ok).toBe(false);
  });
});

describe('checkMaps', () => {
  it('reports the six city maps, four Kadaster years and today, all fine when every host answers well', async () => {
    const { report, calls } = await run();

    expect(report.maps.map((m) => m.id)).toEqual([
      'berckenrode',
      'debroen',
      'kadaster-1815',
      'kadaster-1850',
      'loman',
      'pw-1909',
      'kadaster-1909',
      'pw-1943',
      'kadaster-1965',
      'pw-1985',
      'today',
    ]);
    expect(report.maps.map((m) => m.year)).toEqual([1625, 1724, 1815, 1850, 1876, 1909, 1909, 1943, 1965, 1985, null]);
    expect(KADASTER_YEARS).toEqual([1815, 1850, 1909, 1965]);

    for (const map of report.maps) {
      expect(map.ok, `${map.id}: ${map.note}`).toBe(true);
      expect(map.status).toBe(200);
      expect(map.tiles).toHaveLength(3);
      expect(map.bytes).toBe(map.tiles.reduce((sum, t) => sum + t.bytes, 0));
      expect(typeof map.note).toBe('string');
    }

    const pw1909 = mapOf(report, 'pw-1909');
    expect(pw1909).toMatchObject({ contentType: 'image/png', cors: '*', bytes: 3 * NOISE_PNG.length, source: 'amsterdam-time-machine' });
    expect(pw1909.bounds).toEqual([4.8395, 52.3353, 4.9658, 52.4192]);
    expect(pw1909.tiles.map((t) => t.url)).toEqual([
      'https://images.huygens.knaw.nl/webmapper/maps/pw-1909/12/2103/1346.png',
      'https://images.huygens.knaw.nl/webmapper/maps/pw-1909/14/8414/5384.png',
      'https://images.huygens.knaw.nl/webmapper/maps/pw-1909/16/33658/21536.png',
    ]);
    expect(mapOf(report, 'loman')).toMatchObject({ contentType: 'image/jpeg', bounds: [4.8642, 52.3521, 4.9329, 52.3991] });
    expect(mapOf(report, 'berckenrode').tiles.map((t) => t.z)).toEqual([14, 15, 16]);
    expect(mapOf(report, 'berckenrode').bounds).toEqual([4.8608, 52.3563, 4.9232, 52.3945]);
    expect(mapOf(report, 'debroen').bounds).toEqual([4.8532, 52.3458, 4.9445, 52.397]);
    expect(mapOf(report, 'pw-1943').bounds).toEqual([4.7818, 52.3152, 4.9933, 52.4175]);
    expect(mapOf(report, 'pw-1985').bounds).toEqual([4.7406, 52.2698, 5.0482, 52.4376]);

    // only the city maps have a sheet
    expect(report.maps.filter((m) => m.bounds).map((m) => m.id).sort()).toEqual(CITY_MAPS.map((m) => m.id).sort());

    // the hosts of this check and no other; the fixed user agent and a neutral Origin on every request
    const hosts = new Set(calls.map((c) => new URL(c.url).hostname));
    expect([...hosts].sort()).toEqual([...CHECK_HOSTS].sort());
    for (const refused of REFUSED_HOSTS) expect(CHECK_HOSTS).not.toContain(refused);
    for (const call of calls) {
      expect(call.headers['user-agent']).toBe(USER_AGENT);
      expect(call.headers.origin).toBe(CHECK_ORIGIN);
    }
    expect(new Set(calls.map((c) => c.url)).size).toBe(calls.length); // nothing asked twice
  });

  it('gives ok false with the status when a tile answers 403', async () => {
    const { report } = await run((url) => (url.pathname === '/webmapper/maps/pw-1985/14/8414/5384.png' ? forbidden() : undefined));
    const map = mapOf(report, 'pw-1985');
    expect(map.ok).toBe(false);
    expect(map.status).toBe(403);
    expect(map.note).toMatch(/z14.*HTTP 403/);
    expect(map.tiles.map((t) => [t.z, t.ok, t.status])).toEqual([[12, true, 200], [14, false, 403], [16, true, 200]]);
    expect(map.tiles[1]).toMatchObject({ contentType: 'text/html; charset=iso-8859-1', cors: null });
    expect(map.cors).toBeNull();
    // the other maps are not touched by it
    expect(report.maps.filter((m) => !m.ok).map((m) => m.id)).toEqual(['pw-1985']);
  });

  it('gives ok false when the Kadaster service answers 200 with an error object', async () => {
    const { report, calls } = await run((url) =>
      url.pathname.endsWith('/Historische_tijdreis_1850/MapServer')
        ? respond('{"error":{"code":404,"message":"Requested Service not available.","details":null}}', 200, { 'content-type': 'application/json' })
        : undefined,
    );
    const map = mapOf(report, 'kadaster-1850');
    expect(map.ok).toBe(false);
    expect(map.status).toBe(200);
    expect(map.note).toMatch(/error object.*404.*Requested Service not available/);
    expect(map.tiles).toEqual([]);
    expect(calls.some((c) => c.url.includes('Historische_tijdreis_1850/MapServer/tile/'))).toBe(false);
    expect(mapOf(report, 'kadaster-1815').ok).toBe(true);
  });

  it('gives ok false when a Kadaster tile is an error object with status 200', async () => {
    const { report } = await run((url) =>
      url.pathname.includes('/Historische_tijdreis_1965/MapServer/tile/9/')
        ? respond('{"error":{"code":499,"message":"Token Required.","details":null}}' + ' '.repeat(600), 200, { 'content-type': 'application/json' })
        : undefined,
    );
    const map = mapOf(report, 'kadaster-1965');
    expect(map.ok).toBe(false);
    expect(map.note).toMatch(/Token Required/);
  });

  it('asks the Kadaster service for levels 7, 9 and 11 at Dam square, after its description', async () => {
    const { report, calls } = await run();
    const asked = calls.map((c) => c.url).filter((u) => u.includes('Historische_tijdreis_1815'));
    expect(asked).toEqual([
      `${ARCGIS}/Historische_tijdreis_1815/MapServer?f=json`,
      `${ARCGIS}/Historische_tijdreis_1815/MapServer/tile/7/4709/4711`,
      `${ARCGIS}/Historische_tijdreis_1815/MapServer/tile/9/18839/18846`,
      `${ARCGIS}/Historische_tijdreis_1815/MapServer/tile/11/75356/75385`,
    ]);
    const map = mapOf(report, 'kadaster-1815');
    expect(map).toMatchObject({ source: 'kadaster', grid: 'rd', cors: CHECK_ORIGIN, contentType: 'image/jpeg', credit: 'Esri Nederland; Kadaster; test' });
    expect(map).toMatchObject({ minLevel: 0, maxLevel: 11 });
    expect(map.minzoom).toBeUndefined();
    expect(map.bounds).toBeUndefined();
    expect(map.tiles.map((t) => [t.z, t.level, t.row, t.col])).toEqual([[12, 7, 4709, 4711], [14, 9, 18839, 18846], [16, 11, 75356, 75385]]);
  });

  it('does not ask for tiles when the Kadaster tile grid is not the one the tile numbers are worked out for', async () => {
    const { report, calls } = await run((url) => {
      if (!url.pathname.endsWith('/Historische_tijdreis_1909/MapServer')) return undefined;
      const moved = JSON.parse(serviceJson(1909)) as { tileInfo: { origin: { x: number } } };
      moved.tileInfo.origin.x = -285401.92;
      return respond(JSON.stringify(moved), 200, { 'content-type': 'application/json' });
    });
    const map = mapOf(report, 'kadaster-1909');
    expect(map.ok).toBe(false);
    expect(map.note).toMatch(/tile grid/);
    expect(calls.some((c) => c.url.includes('Historische_tijdreis_1909/MapServer/tile/'))).toBe(false);
  });

  it('gives ok false for a tile that answers 200 with one flat colour', async () => {
    const { report } = await run((url) =>
      url.pathname === '/webmapper/maps/debroen/15/16829/10768.png'
        ? respond(BLACK_PNG, 200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' })
        : undefined,
    );
    const map = mapOf(report, 'debroen');
    expect(map.ok).toBe(false);
    expect(map.status).toBe(200);
    expect(map.note).toMatch(/z15.*flat colour/);
  });

  it("takes today's tile address from the source description and stays at or under its top zoom", async () => {
    const { report, calls } = await run();
    const asked = calls.map((c) => c.url).filter((u) => u.startsWith('https://tiles.openfreemap.org/'));
    expect(asked).toEqual([
      'https://tiles.openfreemap.org/styles/positron',
      'https://tiles.openfreemap.org/planet',
      `https://tiles.openfreemap.org/planet/${TILE_SEGMENT}/12/2103/1346.pbf`,
      `https://tiles.openfreemap.org/planet/${TILE_SEGMENT}/13/4207/2692.pbf`,
      `https://tiles.openfreemap.org/planet/${TILE_SEGMENT}/14/8414/5384.pbf`,
    ]);
    const today = mapOf(report, 'today');
    expect(today).toMatchObject({ source: 'openfreemap', ok: true, cors: '*', contentType: 'application/vnd.mapbox-vector-tile', maxzoom: 14 });
    expect(today.bytes).toBe(3 * VECTOR_TILE.length);
    expect(JSON.stringify(report)).not.toContain(TILE_SEGMENT.slice(0, 8) + '_000000_pt/{z}'); // the dated template is not stored
  });

  it("gives ok false for today's map when a vector tile comes back empty or the style is missing", async () => {
    const empty = await run((url) =>
      url.pathname.endsWith('/14/8414/5384.pbf') ? respond('', 200, { 'content-type': 'application/vnd.mapbox-vector-tile' }) : undefined,
    );
    expect(mapOf(empty.report, 'today')).toMatchObject({ ok: false, status: 200 });
    expect(mapOf(empty.report, 'today').note).toMatch(/z14.*empty body/);

    resetHostState();
    const noStyle = await run((url) => (url.pathname === '/styles/positron' ? respond('not found', 404, { 'content-type': 'text/plain' }) : undefined));
    expect(mapOf(noStyle.report, 'today')).toMatchObject({ ok: false, status: 404, tiles: [] });
    expect(noStyle.calls.some((c) => c.url.endsWith('.pbf'))).toBe(false);
  });

  it('does not follow a tile address that leads to another host', async () => {
    const { report, calls } = await run((url) =>
      url.pathname === '/planet'
        ? respond(JSON.stringify({ tiles: ['https://elsewhere.example/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14 }), 200, { 'content-type': 'application/json' })
        : undefined,
    );
    expect(mapOf(report, 'today').ok).toBe(false);
    expect(mapOf(report, 'today').note).toMatch(/elsewhere\.example/);
    expect(calls.some((c) => c.url.includes('elsewhere.example'))).toBe(false);
  });

  it('never follows a redirect to a refused host, and the tile counts as not loaded', async () => {
    for (const refused of REFUSED_HOSTS) {
      resetHostState();
      const { report, calls } = await run((url) =>
        url.pathname === '/webmapper/maps/pw-1985/14/8414/5384.png' ? respond('', 302, { location: `https://${refused}/tile.png` }) : undefined,
      );
      expect(calls.map((c) => new URL(c.url).hostname), refused).not.toContain(refused);
      const map = mapOf(report, 'pw-1985');
      expect(map).toMatchObject({ ok: false, status: 0 });
      expect(map.tiles.map((t) => [t.z, t.ok, t.status])).toEqual([[12, true, 200], [14, false, 0], [16, true, 200]]);
      expect(map.tiles[1].note).toMatch(/^not requested: refused host /);
      expect(report.maps.filter((m) => !m.ok).map((m) => m.id)).toEqual(['pw-1985']);
    }
  });

  it('does not follow a redirect to any host outside this check, and does not take it for silence of the host', async () => {
    const { report, calls } = await run((url) => {
      // two redirects in a row, then a tile that loads
      if (/^\/webmapper\/maps\/loman\/1[24]\//.test(url.pathname)) return respond('', 302, { location: 'https://elsewhere.example/tile.jpeg' });
      if (url.hostname === 'elsewhere.example') return respond(DETAIL_JPEG, 200, { 'content-type': 'image/jpeg', 'access-control-allow-origin': '*' });
      return undefined;
    });
    expect(calls.some((c) => c.url.includes('elsewhere.example'))).toBe(false);
    expect([...new Set(calls.map((c) => new URL(c.url).hostname))].sort()).toEqual([...CHECK_HOSTS].sort());

    const map = mapOf(report, 'loman');
    expect(map).toMatchObject({ ok: false, status: 0 });
    expect(map.tiles.map((t) => [t.z, t.ok, t.status])).toEqual([[12, false, 0], [14, false, 0], [16, true, 200]]);
    expect(map.tiles[0].note).toBe('not requested: a redirect leads outside the hosts of this check (https://elsewhere.example)');
    expect(map.note).toBe('z12 2103/1346, z14 8414/5384: not requested: a redirect leads outside the hosts of this check (https://elsewhere.example)');
    // each redirecting address was asked once, and the maps after it on the same host are tested as usual
    expect(calls.filter((c) => /\/loman\/1[24]\//.test(c.url))).toHaveLength(2);
    expect(report.maps.filter((m) => !m.ok).map((m) => m.id)).toEqual(['loman']);
  });

  it('does not follow a redirect from https to plain http', async () => {
    const { report, calls } = await run((url) => {
      if (url.protocol === 'https:' && url.pathname === '/webmapper/maps/debroen/16/33658/21536.png') {
        return respond('', 301, { location: 'http://images.huygens.knaw.nl/webmapper/maps/debroen/16/33658/21536.png' });
      }
      return undefined;
    });
    expect(calls.every((c) => c.url.startsWith('https://'))).toBe(true);
    expect(mapOf(report, 'debroen').tiles[2]).toMatchObject({
      ok: false,
      status: 0,
      note: 'not requested: a redirect leads outside the hosts of this check (http://images.huygens.knaw.nl)',
    });
  });

  it('tests the 1943 map on its second host too, with the tiles at the edge that were refused before', async () => {
    const { report, calls } = await run((url) => (url.hostname === 'images.huygens.knaw.nl' && EDGE_1943.test(url.pathname) ? forbidden() : undefined));
    const map = mapOf(report, 'pw-1943');
    expect(map.ok).toBe(true); // the tiles at Dam square load
    expect(map.alternatives).toHaveLength(1);
    const second = map.alternatives![0];
    expect(second).toMatchObject({ host: 'images.diginfra.net', ok: true, status: 200, cors: '*', contentType: 'image/png' });
    expect(second.tiles.map((t) => t.url)).toEqual([
      'https://images.diginfra.net/webmapper/maps/pw-1943/12/2103/1346.png',
      'https://images.diginfra.net/webmapper/maps/pw-1943/14/8414/5384.png',
      'https://images.diginfra.net/webmapper/maps/pw-1943/16/33658/21536.png',
    ]);

    const edge = map.edgeTiles!;
    expect(edge.hosts.map((h) => h.host)).toEqual(['images.huygens.knaw.nl', 'images.diginfra.net']);
    const [first, alt] = edge.hosts;
    expect(first.tested).toBeGreaterThanOrEqual(12);
    expect(first).toMatchObject({ forbidden: first.tested, loaded: 0 });
    expect(alt).toMatchObject({ tested: first.tested, forbidden: 0, loaded: first.tested, withMap: first.tested, noAnswer: 0 });
    expect(edge.sameOnAllHosts).toBe(false);
    expect(first.tiles.every((t) => t.status === 403 && !t.ok)).toBe(true);
    expect(map.note).toMatch(/403/);
    expect(edge.note).toBe(
      'tiles at the edge of the sheet that answer 403: images.huygens.knaw.nl 16 of 16, images.diginfra.net 0 of 16 (16 load, 16 of them with map on it); the hosts differ',
    );
    expect(map.note).toBe(`3 tiles at Dam square load (z12, z14, z16); second host images.diginfra.net: the same tiles load; ${edge.note}`);

    // no other map is tested on the second host
    const second404 = calls.filter((c) => c.url.startsWith('https://images.diginfra.net/') && !c.url.includes('/pw-1943/'));
    expect(second404).toEqual([]);
  });

  it('says so when the edge tiles are refused on both hosts', async () => {
    const { report } = await run((url) => (EDGE_1943.test(url.pathname) ? forbidden() : undefined));
    const edge = mapOf(report, 'pw-1943').edgeTiles!;
    expect(edge.hosts.every((h) => h.forbidden === h.tested && h.tested > 0)).toBe(true);
    expect(edge.sameOnAllHosts).toBe(true);
    expect(edge.note).toMatch(/the same on every host/);
  });

  it('names every failing tile once, tiles with the same complaint together', async () => {
    const { report } = await run((url) => (url.pathname.startsWith('/webmapper/maps/loman/') ? forbidden() : undefined));
    expect(mapOf(report, 'loman')).toMatchObject({
      ok: false,
      status: 403,
      note: 'z12 2103/1346, z14 8414/5384, z16 33658/21536: HTTP 403',
    });
  });

  it('counts the bytes sent when a host packs its tiles', async () => {
    const { report } = await run((url) =>
      url.pathname.endsWith('.pbf')
        ? respond(VECTOR_TILE, 200, { 'content-type': 'application/vnd.mapbox-vector-tile', 'content-encoding': 'gzip', 'content-length': '321', 'access-control-allow-origin': '*' })
        : undefined,
    );
    const today = mapOf(report, 'today');
    expect(today.tiles.map((t) => t.transferBytes)).toEqual([321, 321, 321]);
    expect(today).toMatchObject({ ok: true, bytes: 3 * VECTOR_TILE.length, transferBytes: 963 });
    expect(mapOf(report, 'loman').transferBytes).toBeUndefined();
  });

  it('stops asking a host that gave no answer twice in a row, and says the edge cannot be compared', async () => {
    const { report, calls } = await run((url) => {
      if (url.hostname === 'images.diginfra.net') throw new TypeError('fetch failed', { cause: new Error('read ECONNRESET') });
      return EDGE_1943.test(url.pathname) ? forbidden() : undefined;
    });
    const toSecond = calls.map((c) => c.url).filter((u) => u.startsWith('https://images.diginfra.net/'));
    expect(new Set(toSecond).size).toBe(2); // two addresses,
    expect(toSecond).toHaveLength(6); // each tried three times, and then no more

    const map = mapOf(report, 'pw-1943');
    expect(map.ok).toBe(true);
    const second = map.alternatives![0];
    expect(second).toMatchObject({ ok: false, status: 0, bytes: 0, cors: null });
    expect(second.tiles.map((t) => t.note)).toEqual([
      'no answer (read ECONNRESET, 3 tries)',
      'no answer (read ECONNRESET, 3 tries)',
      'not requested: images.diginfra.net gave no answer 2 times in a row',
    ]);
    const edge = map.edgeTiles!;
    expect(edge.hosts[0]).toMatchObject({ host: 'images.huygens.knaw.nl', tested: 16, forbidden: 16, noAnswer: 0 });
    expect(edge.hosts[1]).toMatchObject({ host: 'images.diginfra.net', tested: 16, forbidden: 0, loaded: 0, noAnswer: 16 });
    expect(edge.sameOnAllHosts).toBeNull();
    expect(edge.note).toMatch(/cannot be compared.*images\.diginfra\.net/);
    expect(report.maps.every((m) => m.ok)).toBe(true);
  });

  it('goes on with a host that fails once and then answers again', async () => {
    const { report, calls } = await run((url) => {
      if (url.pathname === '/webmapper/maps/berckenrode/14/8414/5384.png') throw new TypeError('fetch failed');
      return undefined;
    });
    expect(mapOf(report, 'berckenrode')).toMatchObject({ ok: false, status: 0, note: 'z14 8414/5384: no answer (fetch failed, 3 tries)' });
    expect(mapOf(report, 'berckenrode').tiles.map((t) => t.ok)).toEqual([false, true, true]);
    expect(mapOf(report, 'debroen').ok).toBe(true);
    expect(calls.filter((c) => c.url.endsWith('/berckenrode/14/8414/5384.png'))).toHaveLength(3);
  });

  it('gives status 0 and goes on with the other maps when a host does not answer', async () => {
    const { report } = await run((url) => {
      if (url.hostname === 'tiles.arcgis.com') throw new TypeError('fetch failed');
      return undefined;
    });
    for (const year of KADASTER_YEARS) {
      const map = mapOf(report, `kadaster-${year}`);
      expect(map).toMatchObject({ ok: false, status: 0, bytes: 0 });
      expect(map.note).toMatch(/no answer/);
    }
    expect(mapOf(report, 'loman').ok).toBe(true);
    expect(mapOf(report, 'today').ok).toBe(true);
  });
});

describe('the report', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'maps-check-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is written as maps.json with the fields per map', async () => {
    const { report } = await run();
    const path = join(dir, 'report', 'maps.json');
    await writeMapsReport(report, path);
    const read = JSON.parse(readFileSync(path, 'utf8')) as MapsReport;
    expect(read.maps).toHaveLength(11);
    for (const map of read.maps) {
      for (const key of ['id', 'year', 'ok', 'status', 'bytes', 'contentType', 'cors', 'note']) expect(map, `${map.id}.${key}`).toHaveProperty(key);
    }
    expect(read.point).toEqual({ name: 'Dam square', lon: DAM.lon, lat: DAM.lat });
    expect(readdirSync(join(dir, 'report'))).toEqual(['maps.json']); // no half-written file left
  });

  it('keeps the tiles of a run in the folder it is given, and drops one that no longer loads', async () => {
    const raw = join(dir, 'raw');
    const good = fakeHosts();
    await checkMaps({ fetchImpl: good.impl, sleepImpl: async () => {}, rawDir: raw });
    const kept = join(raw, 'images.huygens.knaw.nl', 'webmapper', 'maps', 'loman', '14', '8414', '5384.jpeg');
    expect(readFileSync(kept).equals(DETAIL_JPEG)).toBe(true);

    resetHostState();
    const bad = fakeHosts((url) => (url.pathname === '/webmapper/maps/loman/14/8414/5384.jpeg' ? forbidden() : undefined));
    await checkMaps({ fetchImpl: bad.impl, sleepImpl: async () => {}, rawDir: raw });
    expect(existsSync(kept)).toBe(false);
  });

  it('prints one line per map', async () => {
    const { report } = await run((url) => (url.pathname === '/webmapper/maps/pw-1985/14/8414/5384.png' ? forbidden() : undefined));
    const lines = formatTable(report).split('\n');
    expect(lines.filter((l) => /^(berckenrode|debroen|loman|pw-19\d\d|kadaster-\d{4}|today)\s/.test(l))).toHaveLength(11);
    expect(lines.find((l) => l.startsWith('pw-1985'))).toMatch(/\bno\b.*403/);
    expect(lines.find((l) => l.startsWith('loman'))).toMatch(/\byes\b.*200/);
  });

  it('is offered as the stage maps:check', () => {
    expect(Object.keys(stages)).toEqual(['maps:check']);
    expect(typeof stages['maps:check']).toBe('function');
  });
});
