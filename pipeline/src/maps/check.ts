/**
 * Map and layer check: does every map of the time slider still answer with a picture?
 *
 * Stage `maps:check` asks each map for three tiles at Dam square (web zoom 12, 14 and 16, or the
 * nearest zoom the map has) and writes `data/out/report/maps.json`:
 *
 * - the six city maps of the Amsterdam Time Machine (web-mercator tiles), with the bounds of each
 *   sheet; the 1943 map is tested on its second host as well, together with a handful of tiles at
 *   the edge of the sheet that its first host refused (HTTP 403) when the contract was written;
 * - the Kadaster map services of four years (Dutch grid: first the service description, which
 *   answers HTTP 200 with an error object when a year is missing, then the tiles);
 * - today's map: the style, the source description it points to, and vector tiles.
 *
 * A map is `ok` when every request for it was answered 200 with something usable. A tile that is
 * one flat colour does not count: PNG pixels are read, a JPEG is judged by the size of its data,
 * and any body under 400 bytes is refused. The second host and the edge tiles of the 1943 map are
 * reported next to the map and do not change its `ok`.
 *
 * Every request goes through politeFetch and only to the four hosts in CHECK_HOSTS (a redirect
 * that leads anywhere else, or to plain http, is not followed and the tile counts as not loaded):
 * about 75 small requests in a run, each tried at most three times. A host that leaves two requests in a row
 * without any answer is not asked again in that run. The tiles of the last run are kept under
 * `data/raw/maps/`. One failing map never stops the others.
 */
import fsp from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { gunzipSync, inflateSync } from 'node:zlib';
import { OUT, RAW } from '../config.ts';
import { writeFileAtomic } from '../lib/files.ts';
import { lonLatToTile } from '../lib/geo.ts';
import { GATE_DIR, HostOnHoldError, HttpError, RefusedHostError, politeFetch } from '../lib/http.ts';

// ---------------------------------------------------------------------------------------------
// What is tested

/** The place every map is tested at. */
export const DAM = { name: 'Dam square', lon: 4.893, lat: 52.373 } as const;
/** The same place in the Dutch grid (EPSG:28992, metres). */
export const DAM_RD: [number, number] = [121344.9, 487350.8];
/** Web zooms asked for; a map without one of them is asked for the nearest it has. */
export const WANTED_ZOOMS: number[] = [12, 14, 16];
/** Sent as `Origin`, because one host only shows its CORS header to a request that has one. */
export const CHECK_ORIGIN = 'https://example.org';
/** A tile body smaller than this cannot hold a picture. */
export const MIN_TILE_BYTES = 400;
/** The only hosts this check sends requests to. */
export const CHECK_HOSTS: string[] = ['images.huygens.knaw.nl', 'images.diginfra.net', 'tiles.arcgis.com', 'tiles.openfreemap.org'];
/** Tries per request: a check does not keep knocking on a host that is down. */
const CHECK_TRIES = 3;
/** A host that left this many requests in a row without any answer is not asked again in the same run. */
const GIVE_UP_AFTER = 2;

export interface CityMapDef {
  id: string;
  year: number;
  title: string;
  /** `{z}/{x}/{y}` address, web-mercator, y counted from the top. */
  template: string;
  minzoom: number;
  maxzoom: number;
  /** The part of the sheet that holds map: west, south, east, north. */
  bounds: [number, number, number, number];
  /** The same tiles on another host. */
  alternativeTemplates?: string[];
  /** Tiles at the edge of the sheet to test on every host: `[z, x, y]`. */
  edgeSample?: [number, number, number][];
}

const ATM = 'https://images.huygens.knaw.nl/webmapper/maps';
const ATM_SECOND = 'https://images.diginfra.net/webmapper/maps';
const CITY_CREDIT = 'Amsterdam Time Machine / Webmapper / CLARIAH';

/** The six city maps: zoom range and sheet bounds as measured for the data contract. */
export const CITY_MAPS: CityMapDef[] = [
  {
    id: 'berckenrode',
    year: 1625,
    title: 'Balthasar Florisz. van Berckenrode',
    template: `${ATM}/berckenrode/{z}/{x}/{y}.png`,
    minzoom: 14,
    maxzoom: 19,
    bounds: [4.8608, 52.3563, 4.9232, 52.3945],
  },
  {
    id: 'debroen',
    year: 1724,
    title: 'Gerrit de Broen',
    template: `${ATM}/debroen/{z}/{x}/{y}.png`,
    minzoom: 14,
    maxzoom: 19,
    bounds: [4.8532, 52.3458, 4.9445, 52.397],
  },
  {
    id: 'loman',
    year: 1876,
    title: 'Buurtatlas Loman',
    template: `${ATM}/loman/{z}/{x}/{y}.jpeg`,
    minzoom: 12,
    maxzoom: 21,
    bounds: [4.8642, 52.3521, 4.9329, 52.3991],
  },
  {
    id: 'pw-1909',
    year: 1909,
    title: 'Dienst der Publieke Werken',
    template: `${ATM}/pw-1909/{z}/{x}/{y}.png`,
    minzoom: 12,
    maxzoom: 20,
    bounds: [4.8395, 52.3353, 4.9658, 52.4192],
  },
  {
    id: 'pw-1943',
    year: 1943,
    title: 'Dienst der Publieke Werken',
    template: `${ATM}/pw-1943/{z}/{x}/{y}.png`,
    minzoom: 12,
    maxzoom: 20,
    bounds: [4.7818, 52.3152, 4.9933, 52.4175],
    alternativeTemplates: [`${ATM_SECOND}/pw-1943/{z}/{x}/{y}.png`],
    // all sixteen answered 403 on the first host when the contract was written
    edgeSample: [
      [14, 8404, 5380], [14, 8408, 5384], [14, 8420, 5383], [14, 8423, 5387], [14, 8406, 5386], [14, 8421, 5381],
      [15, 16818, 10768], [15, 16839, 10768], [15, 16829, 10760], [15, 16829, 10777], [15, 16820, 10760], [15, 16839, 10777],
      [16, 33654, 21522], [16, 33678, 21537],
      [17, 67268, 43078], [17, 67354, 43090],
    ],
  },
  {
    id: 'pw-1985',
    year: 1985,
    title: 'Dienst Openbare Werken',
    template: `${ATM}/pw-1985/{z}/{x}/{y}.png`,
    minzoom: 12,
    maxzoom: 20,
    bounds: [4.7406, 52.2698, 5.0482, 52.4376],
  },
];

/** Years of the national Kadaster map that are tested. */
export const KADASTER_YEARS: number[] = [1815, 1850, 1909, 1965];
const KADASTER_SERVICES = 'https://tiles.arcgis.com/tiles/nSZVuSZjHpEZZbRo/arcgis/rest/services';

/**
 * The tile grid of the Kadaster map services (EPSG:28992). The origin is not the usual one of
 * Dutch tile services, so a service is only asked for tiles after its description showed this grid.
 */
export const KADASTER_GRID = {
  originX: -30515500.0,
  originY: 31112399.999999993,
  tileSize: 256,
  /** Metres per pixel, by level. */
  resolutions: [
    3251.206502413005, 1625.6032512065026, 812.8016256032513, 406.40081280162565, 203.20040640081282, 101.60020320040641,
    50.800101600203206, 25.400050800101603, 12.700025400050801, 6.350012700025401, 3.1750063500127004, 1.5875031750063502,
  ],
  /** Web zoom z is drawn from level z - 5. */
  zoomOffset: 5,
} as const;

/** Today's map: the style to test. Its tile address is read from the source description on every run. */
export const TODAY_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';

// ---------------------------------------------------------------------------------------------
// Tile numbers

/**
 * Up to three different zooms between `minzoom` and `maxzoom`, each as near as possible to a
 * wanted one. Sorted.
 */
export function pickZooms(minzoom: number, maxzoom: number, wanted: number[] = WANTED_ZOOMS): number[] {
  const picked: number[] = [];
  for (const want of wanted) {
    let best: number | undefined;
    for (let z = minzoom; z <= maxzoom; z++) {
      if (picked.includes(z)) continue;
      if (best === undefined || Math.abs(z - want) < Math.abs(best - want)) best = z;
    }
    if (best !== undefined) picked.push(best);
  }
  return picked.sort((a, b) => a - b);
}

/** The Kadaster tile that holds the Dutch-grid position at `level`. */
export function rdTile(x: number, y: number, level: number): { row: number; col: number } {
  const resolution: number | undefined = KADASTER_GRID.resolutions[level];
  if (resolution === undefined) throw new Error(`rdTile: there is no level ${level}`);
  const span = KADASTER_GRID.tileSize * resolution;
  return { row: Math.floor((KADASTER_GRID.originY - y) / span), col: Math.floor((x - KADASTER_GRID.originX) / span) };
}

function fillTemplate(template: string, z: number, x: number, y: number): string {
  return template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

// ---------------------------------------------------------------------------------------------
// Pictures

/**
 * What a picture holds: `none` = a real picture, `flat` = one colour, `edge` = nothing but pure
 * black, pure white and transparent (the filling around a map sheet), `damaged` = cut off or not
 * readable, `unknown` = a form this reader does not look into.
 */
export type Fill = 'none' | 'flat' | 'edge' | 'damaged' | 'unknown';

export interface PictureInfo { format: 'png' | 'jpeg'; width: number; height: number; fill: Fill }

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Samples per pixel by PNG colour type. */
const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Larger pictures are not unpacked (a tile is 256 or 512 pixels wide). */
const MAX_PICTURE_SIDE = 1024;
/** A packed vector tile is not unpacked beyond this size. */
const MAX_VECTOR_BYTES = 64 * 1024 * 1024;
/**
 * A JPEG of one colour spends well under one byte per 8 x 8 block (5 to 6 bits with the usual
 * code tables); a picture with any detail spends several.
 */
const JPEG_FLAT_BYTES_PER_BLOCK = 1;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

interface PngHead { width: number; height: number; bitDepth: number; colorType: number; interlace: number }

/** Start and step of the seven passes of an interlaced PNG: x0, y0, dx, dy. */
const PNG_PASSES: [number, number, number, number][] = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];

function pngFill(head: PngHead, palette: Buffer | undefined, trns: Buffer | undefined, packed: Buffer): Fill {
  const { width, height, bitDepth, colorType } = head;
  const channels = PNG_CHANNELS[colorType];
  if (channels === undefined || head.interlace > 1) return 'unknown';
  if (width === 0 || height === 0) return 'damaged';
  if (width > MAX_PICTURE_SIDE || height > MAX_PICTURE_SIDE) return 'unknown';
  const depthAllowed = colorType === 0 ? [1, 2, 4, 8, 16] : colorType === 3 ? [1, 2, 4, 8] : [8, 16];
  if (!depthAllowed.includes(bitDepth)) return 'damaged';

  // The rows are stored as one picture, or as seven smaller ones of growing detail. Where a pixel
  // sits does not matter here, so each pass is simply read as a picture of its own.
  const passes: { width: number; height: number }[] =
    head.interlace === 0
      ? [{ width, height }]
      : PNG_PASSES.map(([x0, y0, dx, dy]) => ({ width: Math.ceil((width - x0) / dx), height: Math.ceil((height - y0) / dy) })).filter(
          (pass) => pass.width > 0 && pass.height > 0,
        );
  const bitsPerPixel = channels * bitDepth;
  const step = Math.max(1, bitsPerPixel >> 3);
  const rowBytesOf = (pixels: number): number => Math.ceil((pixels * bitsPerPixel) / 8);
  const total = passes.reduce((sum, pass) => sum + (rowBytesOf(pass.width) + 1) * pass.height, 0);
  let data: Buffer;
  try {
    data = inflateSync(packed, { maxOutputLength: total });
  } catch {
    return 'damaged';
  }
  if (data.length < total) return 'damaged';

  const sampleBytes = bitDepth === 16 ? 2 : 1;
  const maxSmall = (1 << bitDepth) - 1;
  let first: number | undefined;
  let flat = true;
  let fillOnly = true;
  let offset = 0;
  for (const pass of passes) {
    const rowBytes = rowBytesOf(pass.width);
    const stride = rowBytes + 1;
    for (let y = 0; y < pass.height; y++) {
      const row = offset + y * stride + 1;

      // undo the row filter, in place
      const filter = data[row - 1];
      if (filter > 4) return 'damaged';
      if (filter !== 0) {
        for (let i = 0; i < rowBytes; i++) {
          const left = i >= step ? data[row + i - step] : 0;
          const up = y > 0 ? data[row + i - stride] : 0;
          const upLeft = y > 0 && i >= step ? data[row + i - stride - step] : 0;
          const predicted = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, upLeft);
          data[row + i] = (data[row + i] + predicted) & 0xff;
        }
      }

      for (let x = 0; x < pass.width && (flat || fillOnly); x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 255;
        let value: number; // first sample: grey value or palette index
        if (bitDepth < 8) {
          const bit = x * bitDepth;
          value = (data[row + (bit >> 3)] >> (8 - bitDepth - (bit & 7))) & maxSmall;
        } else {
          value = data[row + x * channels * sampleBytes]; // of a 16-bit sample: the high byte
        }
        if (colorType === 3) {
          const p = value * 3;
          if (palette !== undefined && p + 2 < palette.length) {
            r = palette[p];
            g = palette[p + 1];
            b = palette[p + 2];
          }
          if (trns !== undefined && value < trns.length) a = trns[value];
        } else if (colorType === 0 || colorType === 4) {
          r = g = b = bitDepth < 8 ? Math.round((value * 255) / maxSmall) : value;
          if (colorType === 4) a = data[row + (x * channels + 1) * sampleBytes];
          else if (trns !== undefined && trns.length >= 2 && bitDepth <= 8 && trns.readUInt16BE(0) === value) a = 0;
        } else {
          const at = row + x * channels * sampleBytes;
          r = value;
          g = data[at + sampleBytes];
          b = data[at + 2 * sampleBytes];
          if (colorType === 6) a = data[at + 3 * sampleBytes];
          else if (trns !== undefined && trns.length >= 6 && bitDepth === 8 && trns[1] === r && trns[3] === g && trns[5] === b) a = 0;
        }

        // every fully transparent pixel looks the same, whatever colour is stored under it
        const key = a === 0 ? -1 : r * 16777216 + g * 65536 + b * 256 + a;
        if (first === undefined) first = key;
        else if (key !== first) flat = false;
        if (!(a === 0 || (a === 255 && r === g && g === b && (r === 0 || r === 255)))) fillOnly = false;
      }
      if (!flat && !fillOnly) return 'none';
    }
    offset += stride * pass.height;
  }
  return flat ? 'flat' : 'edge';
}

function pngInfo(body: Buffer): PictureInfo | null {
  if (body.length < 24 || !body.subarray(0, 8).equals(PNG_SIGNATURE) || body.toString('latin1', 12, 16) !== 'IHDR') return null;
  const size = { format: 'png' as const, width: body.readUInt32BE(16), height: body.readUInt32BE(20) };
  if (body.length < 33) return { ...size, fill: 'damaged' };
  const head: PngHead = { ...size, bitDepth: body[24], colorType: body[25], interlace: body[28] };

  let palette: Buffer | undefined;
  let trns: Buffer | undefined;
  const packed: Buffer[] = [];
  let complete = false;
  for (let pos = 8; pos + 8 <= body.length; ) {
    const end = pos + 8 + body.readUInt32BE(pos);
    if (end > body.length) break; // cut off inside this part
    const type = body.toString('latin1', pos + 4, pos + 8);
    const data = body.subarray(pos + 8, end);
    if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') packed.push(data);
    else if (type === 'IEND') {
      complete = true;
      break;
    }
    pos = end + 4; // skip the checksum
  }
  if (!complete || packed.length === 0) return { ...size, fill: 'damaged' };
  return { ...size, fill: pngFill(head, palette, trns, Buffer.concat(packed)) };
}

function jpegInfo(body: Buffer): PictureInfo | null {
  if (body.length < 4 || body[0] !== 0xff || body[1] !== 0xd8) return null;
  let width = 0;
  let height = 0;
  let blocksPerUnit = 0;
  let hMax = 1;
  let vMax = 1;
  let scanStart: number | undefined;
  for (let pos = 2; pos + 4 <= body.length; ) {
    if (body[pos] !== 0xff) break;
    const marker = body[pos + 1];
    if (marker === 0xff) {
      pos++; // padding
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos += 2; // markers without a length
      continue;
    }
    if (marker === 0xd9) break;
    const length = body.readUInt16BE(pos + 2);
    const end = pos + 2 + length;
    if (length < 2 || end > body.length) break;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame && length >= 8) {
      height = body.readUInt16BE(pos + 5);
      width = body.readUInt16BE(pos + 7);
      const parts = body[pos + 9];
      blocksPerUnit = 0;
      for (let i = 0; i < parts && pos + 11 + 3 * i < end; i++) {
        const sampling = body[pos + 11 + 3 * i];
        const h = sampling >> 4 || 1;
        const v = sampling & 15 || 1;
        blocksPerUnit += h * v;
        hMax = Math.max(hMax, h);
        vMax = Math.max(vMax, v);
      }
    }
    if (marker === 0xda) {
      scanStart = end;
      break;
    }
    pos = end;
  }
  const size = { format: 'jpeg' as const, width, height };
  if (width === 0 || height === 0 || blocksPerUnit === 0 || scanStart === undefined) return { ...size, fill: 'damaged' };
  const endMark = body[body.length - 2] === 0xff && body[body.length - 1] === 0xd9 ? 2 : 0;
  const dataBytes = body.length - scanStart - endMark;
  const blocks = Math.ceil(width / (8 * hMax)) * Math.ceil(height / (8 * vMax)) * blocksPerUnit;
  return { ...size, fill: dataBytes <= blocks * JPEG_FLAT_BYTES_PER_BLOCK ? 'flat' : 'none' };
}

/**
 * Size and content of a PNG or JPEG; null when the bytes are neither. The pixels of a PNG are
 * read. A JPEG is not unpacked: it counts as flat when its picture data is no larger than a
 * picture of one colour needs.
 */
export function pictureInfo(body: Buffer): PictureInfo | null {
  return pngInfo(body) ?? jpegInfo(body);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** "code message" of an `{"error": {...}}` document, which some services send with status 200. */
function errorObjectText(body: Buffer): string | undefined {
  if (body.length > 100_000) return undefined;
  const text = body.subarray(0, 64).toString('latin1').trimStart();
  if (!text.startsWith('{')) return undefined;
  const error = asRecord(asRecord(parseJson(body))?.error);
  if (!error) return undefined;
  return [error.code, error.message].filter((v) => typeof v === 'number' || typeof v === 'string').join(' ') || 'no message';
}

export interface TileVerdict { ok: boolean; note: string; format?: 'png' | 'jpeg' | 'pbf'; width?: number; height?: number }

/** Is this answer a tile a map can show? `note` says why not. */
export function examineTile(kind: 'raster' | 'vector', status: number, body: Buffer): TileVerdict {
  if (status !== 200) return { ok: false, note: `HTTP ${status}` };
  if (body.length === 0) return { ok: false, note: 'HTTP 200 with an empty body' };

  if (kind === 'vector') {
    let data = body;
    if (body[0] === 0x1f && body[1] === 0x8b) {
      try {
        data = gunzipSync(body, { maxOutputLength: MAX_VECTOR_BYTES });
      } catch {
        return { ok: false, note: 'the packed tile cannot be unpacked' };
      }
    }
    const error = errorObjectText(data);
    if (error !== undefined) return { ok: false, note: `error object in an HTTP 200 answer: ${error}` };
    // a vector tile is a list of layers, and each layer starts with this byte
    if (data[0] !== 0x1a) return { ok: false, note: 'not a vector tile' };
    if (body.length < MIN_TILE_BYTES) return { ok: false, note: `body under ${MIN_TILE_BYTES} bytes` };
    return { ok: true, note: '', format: 'pbf' };
  }

  const picture = pictureInfo(body);
  if (!picture) {
    const error = errorObjectText(body);
    return { ok: false, note: error !== undefined ? `error object in an HTTP 200 answer: ${error}` : 'not a PNG or JPEG picture' };
  }
  const size = { format: picture.format, width: picture.width, height: picture.height };
  if (body.length < MIN_TILE_BYTES) return { ok: false, note: `flat colour at best: body under ${MIN_TILE_BYTES} bytes`, ...size };
  if (picture.fill === 'flat') return { ok: false, note: 'one flat colour', ...size };
  if (picture.fill === 'edge') return { ok: false, note: 'only black, white or transparent filling, no map', ...size };
  if (picture.fill === 'damaged') return { ok: false, note: 'the picture is cut off or damaged', ...size };
  return { ok: true, note: picture.fill === 'unknown' ? 'pixels not read: a form of picture this check does not unpack' : '', ...size };
}

// ---------------------------------------------------------------------------------------------
// The report

export interface TileCheck {
  url: string;
  /** Web zoom this tile stands for. */
  z: number;
  /** Web-mercator tile numbers (city maps and today's map). */
  x?: number;
  y?: number;
  /** Dutch-grid tile numbers (Kadaster). */
  level?: number;
  row?: number;
  col?: number;
  ok: boolean;
  /** HTTP status; 0 when there was no answer. */
  status: number;
  /** Bytes of the body as unpacked. */
  bytes: number;
  /** Bytes sent, when the host packed the body. */
  transferBytes?: number;
  contentType: string;
  /** `Access-Control-Allow-Origin` of the answer, null when absent. */
  cors: string | null;
  width?: number;
  height?: number;
  note: string;
}

/** A document a map depends on: service description, style, source description. */
export interface DocCheck {
  what: string;
  url: string;
  ok: boolean;
  status: number;
  bytes: number;
  contentType: string;
  cors: string | null;
  note: string;
}

export interface Summary {
  ok: boolean;
  /** 200 when every request was answered 200; otherwise the first other status (0: no answer). */
  status: number;
  /** The tile bodies together, as unpacked. */
  bytes: number;
  /** The tile bodies together as sent, when the host packed them. */
  transferBytes?: number;
  /** Content type of the tiles; several are joined with ", ". */
  contentType: string;
  /** `Access-Control-Allow-Origin` of the tiles; null when a tile came without. */
  cors: string | null;
  note: string;
}

export interface AlternativeCheck extends Summary {
  host: string;
  template: string;
  tiles: TileCheck[];
}

export interface EdgeHostCheck {
  host: string;
  tested: number;
  /** Answered 403. */
  forbidden: number;
  /** Answered 200. */
  loaded: number;
  /** Answered 200 with a picture that is not just filling. */
  withMap: number;
  /** No answer at all (status 0). */
  noAnswer: number;
  /** Any other status. */
  other: number;
  tiles: TileCheck[];
}

export interface EdgeCheck {
  hosts: EdgeHostCheck[];
  /** Every tested tile got the same status on every host. null: a host gave no answer, so there is nothing to compare. */
  sameOnAllHosts: boolean | null;
  note: string;
}

export interface MapCheck extends Summary {
  id: string;
  /** null: today's map. */
  year: number | null;
  source: 'amsterdam-time-machine' | 'kadaster' | 'openfreemap';
  title: string;
  /** `xyz`: web-mercator tiles a web map shows as they are. `rd`: Dutch grid, to be converted first. */
  grid: 'xyz' | 'rd';
  format: 'raster' | 'vector';
  host: string;
  /** Tile address of the city maps and the Kadaster services. */
  template?: string;
  /** Style address of today's map. Its tile address changes with every data release and is not kept. */
  styleUrl?: string;
  /** Web zooms the map has (city maps and today's map). */
  minzoom?: number;
  maxzoom?: number;
  /** Levels of the Dutch-grid service (Kadaster). Level L is drawn at web zoom L + 5. */
  minLevel?: number;
  maxLevel?: number;
  /** City maps: the part of the sheet that holds map (west, south, east, north), from the data contract. */
  bounds?: [number, number, number, number];
  credit?: string;
  documents: DocCheck[];
  tiles: TileCheck[];
  alternatives?: AlternativeCheck[];
  edgeTiles?: EdgeCheck;
}

export interface MapsReport {
  checkedAt: string;
  point: { name: string; lon: number; lat: number };
  /** The `Origin` header sent with every request. */
  origin: string;
  wantedZooms: number[];
  maps: MapCheck[];
}

export interface CheckOpts {
  /** For tests: stands in for the network. */
  fetchImpl?: typeof fetch;
  /** For tests: stands in for waiting. */
  sleepImpl?: (ms: number) => Promise<void>;
  /** Folder that keeps the tiles of the last run, by host and path. `null`: keep nothing. Default data/raw/maps. */
  rawDir?: string | null;
  /** Progress lines. */
  log?: (line: string) => void;
}

interface Ctx {
  /** Lets a request through only to the hosts of this check (see `onlyCheckHosts`). */
  fetchImpl: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** The folder through which separate processes take turns per host; null in tests. */
  gateDir: string | null;
  rawDir: string | null;
  log: (line: string) => void;
  /** Requests in a row that a host left without any answer, in this run. */
  unanswered: Map<string, number>;
}

// ---------------------------------------------------------------------------------------------
// Requests

interface Answer {
  url: string;
  status: number;
  body: Buffer;
  headers: Record<string, string>;
  /** Why there is no answer (status 0). */
  failure?: string;
}

function allowedHost(url: string): { host: string; allowed: boolean } {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return { host, allowed: parsed.protocol === 'https:' && CHECK_HOSTS.includes(host) };
  } catch {
    return { host: '', allowed: false };
  }
}

/** A redirect pointed outside CHECK_HOSTS (or to plain http): stopped before the request leaves. */
class OtherHostError extends Error {
  constructor(target: string) {
    super(`a redirect leads outside the hosts of this check (${target})`);
    this.name = 'OtherHostError';
  }
}

/**
 * politeFetch follows a redirect to any host it does not refuse. This check only talks to
 * CHECK_HOSTS, so every request, the first one and each one a redirect asks for, passes here
 * just before it would leave.
 */
function onlyCheckHosts(inner: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!allowedHost(url).allowed) {
      let target = url;
      try {
        target = new URL(url).origin;
      } catch {
        // not an address: named as it came
      }
      throw new OtherHostError(target);
    }
    return inner(input, init);
  }) as typeof fetch;
}

function otherHostError(e: Error): OtherHostError | undefined {
  let inner: unknown = e;
  for (let depth = 0; depth < 6 && inner instanceof Error; depth++) {
    if (inner instanceof OtherHostError) return inner;
    inner = inner.cause;
  }
  return undefined;
}

/** Why a request brought no answer, in a few words. */
function describeFailure(e: unknown): string {
  if (!(e instanceof Error)) return `no answer (${String(e)})`;
  if (e instanceof HostOnHoldError || e instanceof RefusedHostError) return `not requested: ${e.message}`;
  const other = otherHostError(e);
  if (other) return `not requested: ${other.message}`;
  if (e.message.includes('the proxy refused this host')) return 'no answer (the proxy of this machine refused the host)';
  let inner: Error = e;
  for (let depth = 0; depth < 6 && inner.cause instanceof Error; depth++) inner = inner.cause;
  const reason = (inner === e ? e.message.replace(/^(GET|POST) \S+ /, '') : inner.message).replace(/\s+/g, ' ').trim().slice(0, 200);
  const tries = /failed after (\d+) tries/.exec(e.message)?.[1];
  return `no answer (${reason}${tries !== undefined ? `, ${tries} tries` : ''})`;
}

/**
 * One request. Never throws: a refusal, an error status and a dead line all come back as an answer.
 * A host that stays silent GIVE_UP_AFTER requests in a row is left alone for the rest of the run.
 */
async function ask(url: string, ctx: Ctx): Promise<Answer> {
  const none = { url, status: 0, body: Buffer.alloc(0), headers: {} };
  const { host, allowed } = allowedHost(url);
  if (!allowed) return { ...none, failure: `not requested: the address is on another host (${host || url})` };
  if ((ctx.unanswered.get(host) ?? 0) >= GIVE_UP_AFTER) {
    return { ...none, failure: `not requested: ${host} gave no answer ${GIVE_UP_AFTER} times in a row` };
  }
  try {
    const result = await politeFetch(url, {
      headers: { Origin: CHECK_ORIGIN },
      fetchImpl: ctx.fetchImpl,
      sleepImpl: ctx.sleepImpl,
      maxTries: CHECK_TRIES,
      gateDir: ctx.gateDir,
    });
    ctx.unanswered.set(host, 0);
    return { url, status: result.status, body: result.body, headers: result.headers };
  } catch (e) {
    if (e instanceof HttpError) {
      ctx.unanswered.set(host, 0);
      return { url, status: e.status, body: e.body, headers: e.headers };
    }
    const failure = describeFailure(e);
    if (failure.startsWith('no answer')) ctx.unanswered.set(host, (ctx.unanswered.get(host) ?? 0) + 1);
    return { ...none, failure };
  }
}

/** Keeps the body of a good tile under `rawDir/<host>/<path>` and removes an older copy of one that failed. */
async function keepTile(answer: Answer, ctx: Ctx): Promise<void> {
  if (ctx.rawDir === null) return;
  try {
    const parsed = new URL(answer.url);
    const root = resolve(ctx.rawDir);
    const path = resolve(join(root, parsed.hostname, ...parsed.pathname.split('/').filter((part) => part !== '')));
    if (!path.startsWith(root + sep)) return;
    if (answer.status === 200 && answer.body.length > 0) await writeFileAtomic(path, answer.body);
    else await fsp.rm(path, { force: true });
  } catch (e) {
    ctx.log(`could not keep ${answer.url}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

type TilePlace = Pick<TileCheck, 'z' | 'x' | 'y' | 'level' | 'row' | 'col'>;

async function checkTile(kind: 'raster' | 'vector', url: string, place: TilePlace, ctx: Ctx): Promise<TileCheck> {
  const answer = await ask(url, ctx);
  const verdict: TileVerdict = answer.failure !== undefined ? { ok: false, note: answer.failure } : examineTile(kind, answer.status, answer.body);
  await keepTile(answer, ctx);
  const tile: TileCheck = {
    url,
    ...place,
    ok: verdict.ok,
    status: answer.status,
    bytes: answer.body.length,
    contentType: answer.headers['content-type'] ?? '',
    cors: answer.headers['access-control-allow-origin'] ?? null,
    note: verdict.note,
  };
  const sent = Number(answer.headers['content-length']);
  if (answer.headers['content-encoding'] && Number.isFinite(sent) && sent > 0) tile.transferBytes = sent;
  if (verdict.width !== undefined) tile.width = verdict.width;
  if (verdict.height !== undefined) tile.height = verdict.height;
  ctx.log(`${verdict.ok ? 'ok ' : 'NOT'} ${answer.status} ${String(tile.bytes).padStart(7)} ${url}${verdict.note ? `  (${verdict.note})` : ''}`);
  return tile;
}

/** A JSON document a map depends on. `judge` returns a complaint, or undefined when the document is fine. */
async function checkDoc(
  what: string,
  url: string,
  ctx: Ctx,
  judge: (json: Record<string, unknown>) => string | undefined,
): Promise<{ doc: DocCheck; json: Record<string, unknown> | null }> {
  const answer = await ask(url, ctx);
  let json: Record<string, unknown> | null = null;
  let note = '';
  if (answer.failure !== undefined) note = answer.failure;
  else if (answer.status !== 200) note = `HTTP ${answer.status}`;
  else {
    json = asRecord(parseJson(answer.body));
    const error = asRecord(json?.error);
    if (json === null) note = 'not a JSON document';
    else if (error) note = `error object in an HTTP 200 answer: ${[error.code, error.message].filter((v) => v !== undefined && v !== null).join(' ')}`;
    else note = judge(json) ?? '';
  }
  const ok = note === '';
  ctx.log(`${ok ? 'ok ' : 'NOT'} ${answer.status} ${String(answer.body.length).padStart(7)} ${url}${note ? `  (${note})` : ''}`);
  return {
    doc: {
      what,
      url,
      ok,
      status: answer.status,
      bytes: answer.body.length,
      contentType: answer.headers['content-type'] ?? '',
      cors: answer.headers['access-control-allow-origin'] ?? null,
      note,
    },
    json: ok ? json : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Per map

function distinct(values: string[]): string[] {
  return [...new Set(values)];
}

function tileLabel(tile: TileCheck): string {
  return tile.level !== undefined ? `z${tile.z} (level ${tile.level}) ${tile.row}/${tile.col}` : `z${tile.z} ${tile.x}/${tile.y}`;
}

/** The fields every map has, from its documents and tiles. `fine` is the note of a map without complaints. */
function summarise(documents: DocCheck[], tiles: TileCheck[], fine: string): Summary {
  const parts: { ok: boolean; status: number }[] = [...documents, ...tiles];
  const ok = parts.every((p) => p.ok) && tiles.length > 0;

  // one complaint per failing document; tiles with the same complaint are named together
  const complaints = documents.filter((d) => !d.ok).map((d) => `${d.what}: ${d.note}`);
  const byNote = new Map<string, string[]>();
  for (const tile of tiles.filter((t) => !t.ok)) byNote.set(tile.note, [...(byNote.get(tile.note) ?? []), tileLabel(tile)]);
  for (const [note, labels] of byNote) complaints.push(`${labels.join(', ')}: ${note}`);
  if (complaints.length === 0 && tiles.length === 0) complaints.push('no tile was tested');

  const cors = tiles.length > 0 && tiles.every((t) => t.cors !== null) ? distinct(tiles.map((t) => t.cors ?? '')).join(', ') : null;
  let note = ok ? fine : complaints.join('; ');
  if (ok && cors === null) note += '; no CORS header on the tiles';
  const summary: Summary = {
    ok,
    status: parts.find((p) => p.status !== 200)?.status ?? (parts.length > 0 ? 200 : 0),
    bytes: tiles.reduce((sum, t) => sum + t.bytes, 0),
    contentType: distinct(tiles.map((t) => t.contentType).filter((type) => type !== '')).join(', '),
    cors,
    note,
  };
  if (tiles.some((t) => t.transferBytes !== undefined)) summary.transferBytes = tiles.reduce((sum, t) => sum + (t.transferBytes ?? t.bytes), 0);
  return summary;
}

function hostOf(url: string): string {
  return new URL(url).hostname;
}

async function damTiles(template: string, zooms: number[], kind: 'raster' | 'vector', ctx: Ctx): Promise<TileCheck[]> {
  const tiles: TileCheck[] = [];
  for (const z of zooms) {
    const { x, y } = lonLatToTile(DAM.lon, DAM.lat, z);
    tiles.push(await checkTile(kind, fillTemplate(template, z, x, y), { z, x, y }, ctx));
  }
  return tiles;
}

async function checkEdge(def: CityMapDef, templates: string[], ctx: Ctx): Promise<EdgeCheck> {
  const sample = def.edgeSample ?? [];
  const hosts: EdgeHostCheck[] = [];
  for (const template of templates) {
    const tiles: TileCheck[] = [];
    for (const [z, x, y] of sample) tiles.push(await checkTile('raster', fillTemplate(template, z, x, y), { z, x, y }, ctx));
    const forbidden = tiles.filter((t) => t.status === 403).length;
    const loaded = tiles.filter((t) => t.status === 200).length;
    const noAnswer = tiles.filter((t) => t.status === 0).length;
    hosts.push({
      host: hostOf(template),
      tested: tiles.length,
      forbidden,
      loaded,
      withMap: tiles.filter((t) => t.ok).length,
      noAnswer,
      other: tiles.length - forbidden - loaded - noAnswer,
      tiles,
    });
  }
  const silent = hosts.filter((h) => h.noAnswer > 0);
  const sameOnAllHosts = silent.length > 0 ? null : sample.every((_, i) => hosts.every((h) => h.tiles[i].status === hosts[0].tiles[i].status));
  const perHost = hosts.map((h) => {
    const rest = [
      h.loaded > 0 ? `${h.loaded} load, ${h.withMap} of them with map on it` : '',
      h.noAnswer > 0 ? `${h.noAnswer} without any answer` : '',
      h.other > 0 ? `${h.other} with another status` : '',
    ].filter((text) => text !== '');
    return `${h.host} ${h.forbidden} of ${h.tested}${rest.length > 0 ? ` (${rest.join('; ')})` : ''}`;
  });
  const verdict =
    hosts.length < 2
      ? ''
      : sameOnAllHosts === null
        ? `; the hosts cannot be compared: no answer from ${silent.map((h) => h.host).join(', ')}`
        : sameOnAllHosts
          ? '; the same on every host'
          : '; the hosts differ';
  return { hosts, sameOnAllHosts, note: `tiles at the edge of the sheet that answer 403: ${perHost.join(', ')}${verdict}` };
}

async function checkCityMap(def: CityMapDef, ctx: Ctx): Promise<MapCheck> {
  ctx.log(`${def.id} (${def.year})`);
  const zooms = pickZooms(def.minzoom, def.maxzoom);
  const fine = `${zooms.length} tiles at ${DAM.name} load (${zooms.map((z) => `z${z}`).join(', ')})`;
  const tiles = await damTiles(def.template, zooms, 'raster', ctx);
  const map: MapCheck = {
    id: def.id,
    year: def.year,
    ...summarise([], tiles, fine),
    source: 'amsterdam-time-machine',
    title: def.title,
    grid: 'xyz',
    format: 'raster',
    host: hostOf(def.template),
    template: def.template,
    minzoom: def.minzoom,
    maxzoom: def.maxzoom,
    bounds: def.bounds,
    credit: CITY_CREDIT,
    documents: [],
    tiles,
  };

  const others = def.alternativeTemplates ?? [];
  if (others.length > 0) {
    map.alternatives = [];
    for (const template of others) {
      const otherTiles = await damTiles(template, zooms, 'raster', ctx);
      map.alternatives.push({ host: hostOf(template), template, ...summarise([], otherTiles, fine), tiles: otherTiles });
    }
    map.note += `; ${map.alternatives.map((a) => `second host ${a.host}: ${a.ok ? 'the same tiles load' : `fails (${a.note})`}`).join('; ')}`;
  }
  if (def.edgeSample && def.edgeSample.length > 0) {
    map.edgeTiles = await checkEdge(def, [def.template, ...others], ctx);
    map.note += `; ${map.edgeTiles.note}`;
  }
  return map;
}

/** A complaint when the service does not have the tile grid of KADASTER_GRID. */
function kadasterGridComplaint(json: Record<string, unknown>): string | undefined {
  const differs = (what: string): string => `the tile grid is not the one the tile numbers are worked out for (${what})`;
  const tileInfo = asRecord(json.tileInfo);
  if (!tileInfo) return differs('no tileInfo');
  const wkid = asRecord(tileInfo.spatialReference)?.wkid ?? asRecord(json.spatialReference)?.wkid;
  if (wkid !== 28992) return differs(`reference system ${String(wkid)}`);
  if (tileInfo.rows !== KADASTER_GRID.tileSize || tileInfo.cols !== KADASTER_GRID.tileSize) return differs('tile size');
  const origin = asRecord(tileInfo.origin);
  const near = (value: unknown, expected: number): boolean => typeof value === 'number' && Math.abs(value - expected) < 1e-3;
  if (!origin || !near(origin.x, KADASTER_GRID.originX) || !near(origin.y, KADASTER_GRID.originY)) return differs('origin');
  const lods = Array.isArray(tileInfo.lods) ? tileInfo.lods.map(asRecord) : [];
  for (const [level, resolution] of KADASTER_GRID.resolutions.entries()) {
    const lod = lods.find((l) => l?.level === level);
    const found = lod?.resolution;
    if (typeof found !== 'number' || Math.abs(found - resolution) > resolution * 1e-9) return differs(`level ${level}`);
  }
  return undefined;
}

async function checkKadaster(year: number, ctx: Ctx): Promise<MapCheck> {
  ctx.log(`kadaster-${year}`);
  const base = `${KADASTER_SERVICES}/Historische_tijdreis_${year}/MapServer`;
  const template = `${base}/tile/{level}/{row}/{col}`;
  const { doc, json } = await checkDoc('service description', `${base}?f=json`, ctx, kadasterGridComplaint);

  const tiles: TileCheck[] = [];
  let levels: number[] = [];
  const top = KADASTER_GRID.resolutions.length - 1;
  const minLevel = Math.max(0, typeof json?.minLOD === 'number' ? json.minLOD : 0);
  const maxLevel = Math.min(top, typeof json?.maxLOD === 'number' ? json.maxLOD : top);
  if (json) {
    const zooms = pickZooms(minLevel + KADASTER_GRID.zoomOffset, maxLevel + KADASTER_GRID.zoomOffset);
    levels = zooms.map((z) => z - KADASTER_GRID.zoomOffset);
    for (const z of zooms) {
      const level = z - KADASTER_GRID.zoomOffset;
      const { row, col } = rdTile(DAM_RD[0], DAM_RD[1], level);
      const url = template.replace('{level}', String(level)).replace('{row}', String(row)).replace('{col}', String(col));
      tiles.push(await checkTile('raster', url, { z, level, row, col }, ctx));
    }
  }
  const fine = `${tiles.length} tiles at ${DAM.name} load (levels ${levels.join(', ')}); Dutch grid, to be converted before a web map can show it`;
  const summary = summarise([doc], tiles, fine);
  if (summary.ok && summary.cors === CHECK_ORIGIN) summary.note += '; the CORS header repeats the Origin of the request';
  const map: MapCheck = {
    id: `kadaster-${year}`,
    year,
    ...summary,
    source: 'kadaster',
    title: `Kadaster national map, ${year}`,
    grid: 'rd',
    format: 'raster',
    host: hostOf(base),
    template,
    documents: [doc],
    tiles,
  };
  if (json) {
    map.minLevel = minLevel;
    map.maxLevel = maxLevel;
    if (typeof json.copyrightText === 'string' && json.copyrightText.trim() !== '') map.credit = json.copyrightText.trim();
  }
  return map;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/&copy;/g, '©').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

async function checkToday(ctx: Ctx): Promise<MapCheck> {
  ctx.log('today');
  const documents: DocCheck[] = [];
  let tiles: TileCheck[] = [];
  let zooms: number[] = [];
  let minzoom: number | undefined;
  let maxzoom: number | undefined;
  let credit: string | undefined;

  let sourceUrl: string | undefined;
  const style = await checkDoc('style', TODAY_STYLE_URL, ctx, (json) => {
    if (json.version !== 8 || !Array.isArray(json.layers) || json.layers.length === 0) return 'not a map style (version 8 with layers)';
    const vector = Object.values(asRecord(json.sources) ?? {}).map(asRecord).find((source) => source?.type === 'vector');
    if (!vector || typeof vector.url !== 'string') return 'the style names no vector source with an address';
    sourceUrl = vector.url;
    return undefined;
  });
  documents.push(style.doc);

  if (style.json && sourceUrl !== undefined) {
    let template: string | undefined;
    const source = await checkDoc('source description', sourceUrl, ctx, (json) => {
      const first: unknown = Array.isArray(json.tiles) ? json.tiles[0] : undefined;
      if (typeof first !== 'string' || !first.includes('{z}') || !first.includes('{x}') || !first.includes('{y}')) return 'no tile address in the source description';
      const { host, allowed } = allowedHost(first);
      if (!allowed) return `the tile address is on another host (${host || first}), not requested`;
      template = first;
      return undefined;
    });
    documents.push(source.doc);
    if (source.json && template !== undefined) {
      minzoom = typeof source.json.minzoom === 'number' ? source.json.minzoom : 0;
      maxzoom = typeof source.json.maxzoom === 'number' ? source.json.maxzoom : 14;
      if (typeof source.json.attribution === 'string') credit = stripTags(source.json.attribution);
      zooms = pickZooms(minzoom, maxzoom);
      tiles = await damTiles(template, zooms, 'vector', ctx);
    }
  }

  const fine = `style, source description and ${tiles.length} vector tiles at ${DAM.name} load (${zooms.map((z) => `z${z}`).join(', ')})`;
  const map: MapCheck = {
    id: 'today',
    year: null,
    ...summarise(documents, tiles, fine),
    source: 'openfreemap',
    title: "Today's map",
    grid: 'xyz',
    format: 'vector',
    host: hostOf(TODAY_STYLE_URL),
    styleUrl: TODAY_STYLE_URL,
    documents,
    tiles,
  };
  if (minzoom !== undefined) map.minzoom = minzoom;
  if (maxzoom !== undefined) map.maxzoom = maxzoom;
  if (credit !== undefined && credit !== '') map.credit = credit;
  return map;
}

// ---------------------------------------------------------------------------------------------

/** Tests every map and returns the report. One failing map never stops the others. */
export async function checkMaps(opts: CheckOpts = {}): Promise<MapsReport> {
  const ctx: Ctx = {
    fetchImpl: onlyCheckHosts(opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))),
    sleepImpl: opts.sleepImpl,
    // as politeFetch itself does it: real requests take turns with other processes, a stand-in does not
    gateDir: opts.fetchImpl ? null : GATE_DIR,
    rawDir: opts.rawDir === undefined ? join(RAW, 'maps') : opts.rawDir,
    log: opts.log ?? (() => {}),
    unanswered: new Map(),
  };
  const checkedAt = new Date().toISOString();
  const maps: MapCheck[] = [];
  for (const def of CITY_MAPS) maps.push(await checkCityMap(def, ctx));
  for (const year of KADASTER_YEARS) maps.push(await checkKadaster(year, ctx));
  maps.push(await checkToday(ctx));
  // by year, today last; a city map before the national map of the same year
  maps.sort((a, b) => (a.year ?? Infinity) - (b.year ?? Infinity));
  return { checkedAt, point: { name: DAM.name, lon: DAM.lon, lat: DAM.lat }, origin: CHECK_ORIGIN, wantedZooms: [...WANTED_ZOOMS], maps };
}

export async function writeMapsReport(report: MapsReport, path: string): Promise<void> {
  await writeFileAtomic(path, JSON.stringify(report, null, 2) + '\n');
}

/** The report as lines of text: one per map, and one under it for each second host. */
export function formatTable(report: MapsReport): string {
  const rows: string[][] = [['id', 'year', 'ok', 'status', 'bytes', 'content type', 'cors', 'note']];
  const row = (id: string, year: string, s: Summary): string[] => [id, year, s.ok ? 'yes' : 'no', String(s.status), String(s.bytes), s.contentType || '-', s.cors ?? '-', s.note];
  for (const map of report.maps) {
    rows.push(row(map.id, map.year === null ? 'today' : String(map.year), map));
    for (const other of map.alternatives ?? []) rows.push(row(`  on ${other.host}`, '', other));
  }
  const last = rows[0].length - 1;
  const widths = rows[0].map((head, column) => (column === last ? head.length : Math.max(...rows.map((r) => r[column].length))));
  const lines = rows.map((r) => r.map((cell, column) => (column === last ? cell : cell.padEnd(widths[column]))).join('  ').trimEnd());
  lines.splice(1, 0, widths.map((w) => '-'.repeat(w)).join('  '));
  return lines.join('\n');
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  'maps:check': async () => {
    const report = await checkMaps({ log: (line) => process.stderr.write(`[maps] ${line}\n`) });
    const path = join(OUT, 'report', 'maps.json');
    await writeMapsReport(report, path);
    console.log(formatTable(report));
    const good = report.maps.filter((m) => m.ok).length;
    console.log(`\n${good} of ${report.maps.length} maps are fine. Written: ${path}`);
  },
};
