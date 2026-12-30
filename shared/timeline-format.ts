/**
 * `timeline.bin`: every place on the map with the years of its images, in one small binary file
 * (`data/out/app/timeline.bin`). The app loads it at the start and counts from it: how many
 * images a place has in a period, per decade, for sale, with a picture. The details of an image
 * (title, maker, picture) are not in here; they come from the index files.
 *
 * The pipeline writes it with `writeTimeline`, the app reads it with `readTimeline`. This file
 * is used by both (Node and a browser): keep it free of anything that only one of them has.
 *
 * The bytes, all numbers little-endian:
 *
 *   bytes 0-3    'TLN1'
 *   uint32       nPlaces
 *   uint32       nImages
 *   float64 × 4  west, south, east, north         west and south are multiples of 0.00001
 *   places       nPlaces × 16 bytes: uint16 x, uint16 y, uint8 type, uint8 0, uint16 0, uint32 ref, uint32 count
 *   images       nImages × 6 bytes, in the order of the places: uint16 yearFrom, uint16 yearTo, uint8 flags, uint8 kind
 *
 * Position: x and y count steps of 0.00001 degree from the west and south edge, so
 * `lon = (round(west × 1e5) + x) / 1e5` and the same for `lat` with south and y. That is the very
 * number the index gives as `IndexImage.p`, so a place can be matched to its images exactly.
 * One file spans at most 65,535 steps (about 0.65 degree) each way.
 *
 * A place (`type`):
 *   0  an address: one position together with the first street of its images. `ref` is that
 *      street's id, 0 when the images have no street. Two places can share a position.
 *   1  a street, at the street's label point, holding its street-level images. `ref` is the street id.
 *   2  an area, holding the images of that area. `ref` is the area id.
 *
 * An image: first and last year, `flags` (the bits are in `FLAG`), and `kind` as its place in
 * `KINDS`. A street-level image linked to two streets is stored under both street places and is
 * "primary" only under the first; every address and area image is primary. Counts for the whole
 * city use primary images only, so that no image counts twice.
 */
import { KINDS } from './index-format.ts';

export { KINDS };

/**
 * The bits of `flags`. `sale`: for sale. `sensitive`: design rule 12. The rights group (1, 2 or
 * 3) sits in the two bits from `groupShift` on: `(flags >> FLAG.groupShift) & 3`, or `groupOf`.
 * `picture`: there is a picture to show (a small picture or a print file, or an archive image of
 * group 2 with a picture code). `primary`: see above.
 */
export const FLAG = { sale: 1, sensitive: 2, groupShift: 2, picture: 16, primary: 32 } as const;

/** One place as the writer takes it. `lon` and `lat` with 5 decimals, as in the index. */
export interface TimelinePlace { lon: number; lat: number; type: 0 | 1 | 2; ref: number; images: { yearFrom: number; yearTo: number; flags: number; kind: number }[] }

/** The file as the reader gives it: one list per column, so that counting is a plain loop. */
export interface Timeline {
  nPlaces: number; nImages: number;
  lon: Float64Array; lat: Float64Array; type: Uint8Array; ref: Uint32Array;
  first: Uint32Array;            // length nPlaces + 1; images of place i are first[i] … first[i+1]-1
  yearFrom: Uint16Array; yearTo: Uint16Array; flags: Uint8Array; kind: Uint8Array;
}

const MAGIC = 'TLN1';
const HEADER_BYTES = 44;
const PLACE_BYTES = 16;
const IMAGE_BYTES = 6;
/** Steps per degree: positions have 5 decimals. */
const STEPS = 1e5;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

/** Packs the facts of one image into its `flags` byte. */
export function makeFlags(o: { sale: boolean; sensitive: boolean; group: 1 | 2 | 3; picture: boolean; primary: boolean }): number {
  return (o.sale ? FLAG.sale : 0) | (o.sensitive ? FLAG.sensitive : 0) | (o.group << FLAG.groupShift) | (o.picture ? FLAG.picture : 0) | (o.primary ? FLAG.primary : 0);
}

/** The rights group in a `flags` byte. */
export function groupOf(flags: number): 1 | 2 | 3 {
  return ((flags >> FLAG.groupShift) & 3) as 1 | 2 | 3;
}

function isWhole(v: unknown, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
}

/**
 * The bytes of `timeline.bin` for these places, in the order given.
 *
 * A position with more than 5 decimals is rounded to 5. Throws when the places span more than
 * 65,535 steps of 0.00001 degree from west to east or from south to north, when a place holds
 * more than 2³² − 1 images (or all places together do), and when a value does not fit its bytes:
 * a position that is not on earth, a type other than 0, 1 or 2, a `ref` or a year that is not a
 * whole number in range, flags without a rights group, a kind that is not in `KINDS`.
 */
export function writeTimeline(places: TimelinePlace[]): Uint8Array<ArrayBuffer> {
  const nPlaces = places.length;
  if (nPlaces > MAX_UINT32) throw new Error(`timeline: ${nPlaces} places, the file holds at most ${MAX_UINT32}`);

  // First pass: positions in whole steps, the box around them, and the number of images.
  const xs = new Int32Array(nPlaces);
  const ys = new Int32Array(nPlaces);
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  let nImages = 0;
  for (let i = 0; i < nPlaces; i++) {
    const place = places[i];
    if (!Number.isFinite(place.lon) || !Number.isFinite(place.lat) || Math.abs(place.lon) > 180 || Math.abs(place.lat) > 90) {
      throw new Error(`timeline: place ${i} has no position on earth (lon ${place.lon}, lat ${place.lat})`);
    }
    if (place.type !== 0 && place.type !== 1 && place.type !== 2) throw new Error(`timeline: place ${i} has type ${String(place.type)}, it must be 0, 1 or 2`);
    if (!isWhole(place.ref, MAX_UINT32)) throw new Error(`timeline: place ${i} has ref ${place.ref}, it must be a whole number from 0 to ${MAX_UINT32}`);
    const count = place.images.length;
    if (!isWhole(count, MAX_UINT32)) throw new Error(`timeline: place ${i} holds ${count} images, the file holds at most ${MAX_UINT32} per place`);
    nImages += count;
    if (nImages > MAX_UINT32) throw new Error(`timeline: more than ${MAX_UINT32} images in all (reached at place ${i})`);
    const x = Math.round(place.lon * STEPS);
    const y = Math.round(place.lat * STEPS);
    xs[i] = x;
    ys[i] = y;
    if (x < west) west = x;
    if (x > east) east = x;
    if (y < south) south = y;
    if (y > north) north = y;
  }
  if (nPlaces === 0) west = south = east = north = 0;
  if (east - west > MAX_UINT16) {
    throw new Error(`timeline: the places span ${east - west} steps of 0.00001 degree from west to east (${west / STEPS} to ${east / STEPS}), the file holds at most 65,535`);
  }
  if (north - south > MAX_UINT16) {
    throw new Error(`timeline: the places span ${north - south} steps of 0.00001 degree from south to north (${south / STEPS} to ${north / STEPS}), the file holds at most 65,535`);
  }

  const bytes = new Uint8Array(HEADER_BYTES + nPlaces * PLACE_BYTES + nImages * IMAGE_BYTES);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < MAGIC.length; i++) bytes[i] = MAGIC.charCodeAt(i);
  view.setUint32(4, nPlaces, true);
  view.setUint32(8, nImages, true);
  view.setFloat64(12, west / STEPS, true);
  view.setFloat64(20, south / STEPS, true);
  view.setFloat64(28, east / STEPS, true);
  view.setFloat64(36, north / STEPS, true);

  let at = HEADER_BYTES;
  for (let i = 0; i < nPlaces; i++) {
    const place = places[i];
    view.setUint16(at, xs[i] - west, true);
    view.setUint16(at + 2, ys[i] - south, true);
    view.setUint8(at + 4, place.type);
    // bytes 5, 6 and 7 stay 0
    view.setUint32(at + 8, place.ref, true);
    view.setUint32(at + 12, place.images.length, true);
    at += PLACE_BYTES;
  }
  for (let i = 0; i < nPlaces; i++) {
    const images = places[i].images;
    for (let j = 0; j < images.length; j++) {
      const image = images[j];
      const where = `place ${i}, image ${j}`;
      if (!isWhole(image.yearFrom, MAX_UINT16) || !isWhole(image.yearTo, MAX_UINT16)) {
        throw new Error(`timeline: ${where} has the years ${image.yearFrom} to ${image.yearTo}, a year must be a whole number from 0 to 65,535`);
      }
      if (!isWhole(image.flags, 0xff)) throw new Error(`timeline: ${where} has flags ${image.flags}, they must be a whole number from 0 to 255`);
      if (((image.flags >> FLAG.groupShift) & 3) === 0) throw new Error(`timeline: ${where} has flags ${image.flags} without a rights group (1, 2 or 3)`);
      if (!isWhole(image.kind, KINDS.length - 1)) throw new Error(`timeline: ${where} has kind ${image.kind}, it must be a place in the list of ${KINDS.length} kinds`);
      view.setUint16(at, image.yearFrom, true);
      view.setUint16(at + 2, image.yearTo, true);
      view.setUint8(at + 4, image.flags);
      view.setUint8(at + 5, image.kind);
      at += IMAGE_BYTES;
    }
  }
  return bytes;
}

/**
 * Reads `timeline.bin`. Takes the bytes as they come: an `ArrayBuffer` (from `fetch`) or a view
 * on one (a `Uint8Array`, a Node `Buffer`).
 *
 * Throws when the bytes are not a timeline file or not a whole one: a wrong start, a length
 * that does not match the counts in the header, counts per place that do not add up.
 */
export function readTimeline(buf: ArrayBuffer | ArrayBufferView): Timeline {
  // A DataView, because the numbers in the header do not start at multiples of their size and
  // a view may begin anywhere inside its buffer.
  const view = ArrayBuffer.isView(buf) ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength) : new DataView(buf);
  const length = view.byteLength;
  if (length < HEADER_BYTES) throw new Error(`timeline: ${length} bytes is too short for a timeline file`);
  for (let i = 0; i < MAGIC.length; i++) {
    if (view.getUint8(i) !== MAGIC.charCodeAt(i)) throw new Error('timeline: the file does not start with TLN1, so it is not a timeline file');
  }
  const nPlaces = view.getUint32(4, true);
  const nImages = view.getUint32(8, true);
  const expected = HEADER_BYTES + nPlaces * PLACE_BYTES + nImages * IMAGE_BYTES;
  if (length !== expected) {
    throw new Error(`timeline: the file has ${length} bytes, but ${nPlaces} places and ${nImages} images need ${expected} bytes`);
  }
  const west = Math.round(view.getFloat64(12, true) * STEPS);
  const south = Math.round(view.getFloat64(20, true) * STEPS);

  const lon = new Float64Array(nPlaces);
  const lat = new Float64Array(nPlaces);
  const type = new Uint8Array(nPlaces);
  const ref = new Uint32Array(nPlaces);
  const first = new Uint32Array(nPlaces + 1);
  let at = HEADER_BYTES;
  let seen = 0;
  for (let i = 0; i < nPlaces; i++) {
    lon[i] = (west + view.getUint16(at, true)) / STEPS;
    lat[i] = (south + view.getUint16(at + 2, true)) / STEPS;
    type[i] = view.getUint8(at + 4);
    ref[i] = view.getUint32(at + 8, true);
    first[i] = seen;
    seen += view.getUint32(at + 12, true);
    at += PLACE_BYTES;
  }
  if (seen !== nImages) throw new Error(`timeline: the places hold ${seen} images together, but the file says it has ${nImages} images`);
  first[nPlaces] = nImages;

  const yearFrom = new Uint16Array(nImages);
  const yearTo = new Uint16Array(nImages);
  const flags = new Uint8Array(nImages);
  const kind = new Uint8Array(nImages);
  for (let j = 0; j < nImages; j++) {
    yearFrom[j] = view.getUint16(at, true);
    yearTo[j] = view.getUint16(at + 2, true);
    flags[j] = view.getUint8(at + 4);
    kind[j] = view.getUint8(at + 5);
    at += IMAGE_BYTES;
  }
  return { nPlaces, nImages, lon, lat, type, ref, first, yearFrom, yearTo, flags, kind };
}
