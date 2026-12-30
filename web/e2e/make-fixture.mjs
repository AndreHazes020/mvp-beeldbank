// A tiny made-up city for browser checks: a folder shaped like `data/out/`, complete enough for
// every loader of the app, small enough to read in one sitting. The harness serves it when the
// real files are not there (see harness.mjs).
//
//   node web/e2e/make-fixture.mjs [folder]        default: web/.e2e/fixture
//
// What it holds: a few streets around one address in the Jordaan (one of them vanished, one in
// Weesp with the same name as one in Amsterdam), one area, 25 images of every kind and rights
// group from 1640 to 1985 (with a long gap, so empty decades show), and the ten maps, each with
// one plain coloured tile that stands for all of its tiles. Everything is made up: no id, title
// or picture address here exists anywhere. The same call always writes the same bytes.
//
// The example of design rule 6 is in here, measured from HOME: address images at 40 m, 120 m
// and 200 m on the same street, one at 90 m on another street, street-level images, and records
// without a picture.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync, gzipSync } from 'node:zlib';
import { CELL_LIMIT, CELL_MAX_ZOOM, CELL_MIN_ZOOM, imageBucket, KINDS, PAGE_SIZE } from '../../shared/index-format.ts';
import { makeFlags, writeTimeline } from '../../shared/timeline-format.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The address everything is measured from: `[lon, lat]`. */
export const HOME = [4.88417, 52.37912];

/**
 * The streets. `id` only for a street with images; `line` is its shape. `bag` stands for the id
 * of the street in the national register: made up here (a real one never has 99 in the middle),
 * and starting with 0457 for the street in Weesp, as real ones do.
 */
export const STREETS = [
  { id: 11, name: 'Lindengracht', bag: '0363300000990001', line: [[4.8808, 52.3797], [4.8842, 52.3791], [4.8876, 52.3785]] },
  { id: 12, name: 'Brouwersgracht', bag: '0363300000990002', line: [[4.8805, 52.3812], [4.8842, 52.3806], [4.888, 52.38]] },
  { id: 13, name: 'Palmgracht', bag: '0363300000990003', line: [[4.88, 52.3823], [4.885, 52.3818]] },
  { name: 'Goudsbloemstraat', bag: '0363300000990004', line: [[4.881, 52.3803], [4.8872, 52.3793]] },
  { id: 15, name: 'Achter de Oude Wal', since: 1614, until: 1934, line: [[4.8884, 52.3777], [4.8896, 52.3773]] },
  { id: 16, name: 'Kerkstraat', bag: '0363300000990005', since: 1658, line: [[4.888, 52.3637], [4.8935, 52.3628], [4.899, 52.3618]] },
  { name: 'Kerkstraat', bag: '0457300000990006', town: 'Weesp', line: [[5.0405, 52.3081], [5.0425, 52.3075]] },
  { name: "Sint Antoniesbreestraat", alt: ['St. Antoniesbreestraat'], bag: '0363300000990007', since: 1544, line: [[4.9, 52.3712], [4.9012, 52.3698]] },
].map((street, index) => {
  const number = street.id ?? 100 + index;
  const key = street.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return { alt: [], ...street, uri: `https://adamlink.nl/geo/street/${key}/${number}`, slug: `${key}-${number}` };
});

export const AREAS = [{ id: 1, key: 'https://adamlink.nl/geo/district/jordaan/1', name: 'Jordaan', slug: 'jordaan', lon: 4.8822, lat: 52.3747 }];

const middle = (line) => line[Math.floor(line.length / 2)];
const streetById = new Map(STREETS.filter((s) => s.id !== undefined).map((s) => [s.id, s]));

// Positions of the address images: on the Lindengracht at HOME and 40, 120 and 200 m east of it,
// one on the Brouwersgracht 90 m north of HOME, one on the Palmgracht.
const AT = {
  home: HOME,
  m40: [4.88474, 52.37902],
  m120: [4.88587, 52.37882],
  m200: [4.887, 52.37862],
  other90: [4.88422, 52.37993],
  palm: [4.8825, 52.38205],
};

const UUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AN = (n) => `FX${String(n).padStart(8, '0')}`;

/** What a source gives besides the facts of the image: credit, licence, picture addresses. */
function fromSource(n, source, group, wide) {
  const name = `Fixture_${String(n).padStart(3, '0')}.jpg`;
  if (source === 'rijksmuseum') {
    return {
      c: 'Rijksmuseum',
      l: 'Public domain',
      u: `https://www.rijksmuseum.nl/nl/collectie/FX-${n}`,
      th: `https://iiif.micr.io/FX${n}/full/400,/0/default.jpg`,
      pu: `https://iiif.micr.io/FX${n}/full/max/0/default.jpg`,
      ...wide,
    };
  }
  if (source.startsWith('commons-')) {
    return {
      c: source === 'commons-na' ? 'Nationaal Archief, via Wikimedia Commons' : 'Stadsarchief Amsterdam, via Wikimedia Commons',
      l: n % 2 === 0 ? 'Public domain' : 'CC0',
      u: `https://commons.wikimedia.org/wiki/File:${name}`,
      cp: 900000 + n,
      th: `https://commons.wikimedia.org/wiki/Special:FilePath/${name}?width=500`,
      pu: `https://upload.wikimedia.org/wikipedia/commons/f/fx/${name}`,
      ...wide,
    };
  }
  if (source.startsWith('saa')) {
    const archive = { c: 'Stadsarchief Amsterdam', an: AN(n), u: `http://beeldbank.amsterdam.nl/afbeelding/${AN(n)}` };
    return group === 2 ? { ...archive, au: UUID(n) } : archive;
  }
  return { c: 'Amsterdam Museum', u: `https://collectie.example.org/fx-${n}` };
}

/**
 * The images, written short: number, source, kind, title, years, where, rights group, and what
 * is special. `where` is `{ at, st }` for an address, `{ st }` for somewhere on a street, or
 * `{ ar }` for an area.
 */
const SHORT = [
  [1, 'rijksmuseum', 'print', 'Gezicht op de Lindengracht met de Noorderkerk', [1640, 1650], { at: 'home', st: [11] }, 1, { fs: true, sz: ['20x30', '30x40'], w: 3000, h: 2200, m: ['A. Voorbeeld'], dt: 'ca. 1645' }],
  [2, 'commons-saa', 'photo', 'Lindengracht 93, gezien naar de Brouwersgracht', [1894, 1894], { at: 'home', st: [11] }, 1, { fs: true, sz: ['20x30', '30x40', '50x70', '70x100'], w: 7200, h: 5400, m: ['B. Voorbeeld'] }],
  [3, 'commons-na', 'photo', 'Markt op de Lindengracht', [1925, 1925], { at: 'm40', st: [11] }, 1, { fs: true, sz: ['20x30', '30x40', '50x70'], w: 5000, h: 3600 }],
  [4, 'saa', 'photo', 'Lindengracht 101, winkelpui', [1910, 1910], { at: 'm40', st: [11] }, 2, { m: ['C. Voorbeeld'] }],
  [5, 'saa', 'photo', 'Lindengracht 131, voorgevel', [1958, 1958], { at: 'm120', st: [11] }, 3, {}],
  [6, 'rijksmuseum', 'drawing', 'De Lindengracht bij de Goudsbloemdwarsstraat', [1765, 1765], { at: 'm120', st: [11] }, 1, { fs: true, sz: ['20x30'], w: 2400, h: 1700, m: ['D. Voorbeeld'] }],
  [7, 'saa', 'photo', 'Lindengracht 165, hoek Lijnbaansgracht', [1905, 1905], { at: 'm200', st: [11] }, 2, {}],
  [8, 'commons-saa', 'postcard', 'Groeten van de Lindengracht', [1903, 1903], { at: 'm200', st: [11] }, 1, { fs: true, sz: ['20x30', '30x40'], w: 3300, h: 2100 }],
  [9, 'saa', 'photo', 'Brouwersgracht 204, pakhuizen', [1921, 1921], { at: 'other90', st: [12] }, 2, { m: ['C. Voorbeeld'] }],
  [10, 'commons-saa', 'photo', 'Brouwersgracht, gezien naar de Lindengracht', [1898, 1898], { at: 'other90', st: [12] }, 1, { fs: true, sz: ['20x30', '30x40', '50x70'], w: 5200, h: 3900, m: ['B. Voorbeeld'] }],
  [11, 'saa', 'photo', 'Lindengracht tijdens de markt', [1900, 1910], { st: [11] }, 2, { dt: 'ca. 1905' }],
  [12, 'commons-saa', 'photo', 'Lindengracht, hoek Brouwersgracht, tijdens het ijsvermaak', [1915, 1915], { st: [11, 12] }, 1, { fs: true, sz: ['20x30', '30x40'], w: 3600, h: 2400 }],
  [13, 'saa', 'photo', 'Lindengracht, straatwerk', [1936, 1936], { st: [11] }, 3, {}],
  [14, 'saa', 'photo', 'Lindengracht, kinderen bij de pomp', [1947, 1947], { st: [11] }, 3, {}],
  [15, 'saa', 'photo', 'Lindengracht, zaterdagmarkt', [1968, 1968], { st: [11] }, 3, {}],
  [16, 'rijksmuseum', 'painting', 'Gezicht in de Jordaan', [1680, 1680], { ar: [1] }, 1, { fs: true, sz: ['20x30', '30x40', '50x70'], w: 5600, h: 4300, m: ['E. Voorbeeld'] }],
  [17, 'commons-other', 'photo', 'Jordaan vanuit de lucht', [1985, 1985], { ar: [1] }, 1, { w: 1200, h: 800 }],
  [18, 'saa', 'photo', 'Lindengracht 93 tijdens de bezetting', [1943, 1943], { at: 'home', st: [11] }, 2, { sn: true }],
  [19, 'saa-monuments', 'building-drawing', 'Lindengracht 93, bouwtekening van de voorgevel', [1887, 1887], { at: 'home', st: [11] }, 2, {}],
  [20, 'commons-saa', 'photo', 'Palmgracht gezien naar de Lijnbaansgracht', [1932, 1932], { at: 'palm', st: [13] }, 1, { fs: true, sz: ['20x30', '30x40'], w: 3400, h: 2500 }],
  [21, 'saa', 'photo', 'Achter de Oude Wal, kort voor de sloop', [1890, 1890], { st: [15] }, 2, {}],
  [22, 'adamnet-am', 'print', 'De Kerkstraat bij de Amstel', [1700, 1700], { st: [16] }, 3, {}],
  [23, 'commons-saa', 'photo', 'Lindengracht 93, na de restauratie', [1961, 1961], { at: 'home', st: [11] }, 1, { fs: true, sz: ['20x30', '30x40', '50x70'], w: 4800, h: 3600 }],
  [24, 'commons-na', 'photo', 'Lindengracht, optocht', [1975, 1975], { at: 'm40', st: [11] }, 1, { fs: true, sz: ['20x30', '30x40'], w: 3500, h: 2400 }],
  [25, 'rijksmuseum', 'map', 'Kaart van de Jordaan en omgeving', [1724, 1724], { ar: [1] }, 1, { fs: true, sz: ['20x30', '30x40', '50x70', '70x100'], w: 9000, h: 7000 }],
];

const FRAME_KIND = { photo: 'photo', postcard: 'photo', print: 'print', map: 'print', poster: 'print', drawing: 'drawing', 'building-drawing': 'drawing', painting: 'painting', other: 'photo' };

/** The images as the index holds them (`IndexImage`), in the order the index sorts them. */
export const IMAGES = SHORT.map(([n, s, k, t, y, where, g, extra]) => {
  const { fs = false, sn = false, sz, w, h, m, dt } = extra;
  const pr = where.at !== undefined ? 'a' : where.st !== undefined ? 's' : 'r';
  const p = where.at !== undefined ? AT[where.at] : where.st !== undefined ? middle(streetById.get(where.st[0]).line) : [AREAS[0].lon, AREAS[0].lat];
  const source = fromSource(n, s, g, w === undefined ? {} : { w, h });
  const image = { id: `${s}:fx-${String(n).padStart(3, '0')}`, s, k, fk: FRAME_KIND[k], t, ...(m === undefined ? {} : { m }), y, p, pr };
  if (where.st !== undefined) image.st = where.st;
  if (where.ar !== undefined) image.ar = where.ar;
  Object.assign(image, { g, fs, ...(sz === undefined ? {} : { sz }), sn, ...source, ...(dt === undefined ? {} : { dt }) });
  return image;
}).sort(inIndexOrder);

function inIndexOrder(a, b) {
  return Number(b.fs) - Number(a.fs) || a.g - b.g || a.y[0] - b.y[0] || (a.id < b.id ? -1 : 1);
}

const hasPicture = (image) => image.g === 1 && (image.th !== undefined || image.pu !== undefined);

function decadesOf(images) {
  const decades = {};
  for (const image of images) {
    for (let d = Math.floor(image.y[0] / 10) * 10; d <= image.y[1]; d += 10) decades[d] = (decades[d] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(decades).sort(([a], [b]) => Number(a) - Number(b)));
}

function tileOf([lon, lat], z) {
  const scale = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  return [Math.floor(((lon + 180) / 360) * scale), Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * scale)];
}

function boxOf(line) {
  const lons = line.map((p) => p[0]);
  const lats = line.map((p) => p[1]);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** A PNG of one flat colour with a darker edge, so the seams between tiles show. */
function tilePng([r, g, b]) {
  const size = 256;
  const rows = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 3);
    for (let x = 0; x < size; x++) {
      const edge = x === 0 || y === 0 || (x + y) % 64 === 0;
      const at = row + 1 + x * 3;
      rows[at] = edge ? Math.round(r * 0.86) : r;
      rows[at + 1] = edge ? Math.round(g * 0.86) : g;
      rows[at + 2] = edge ? Math.round(b * 0.86) : b;
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// The ten maps of the time bar. Each has one tile file that stands for all its tiles (a tile
// address without {z}, {x} and {y} is the same file everywhere), in its own tint.
const BOUNDS = [4.86, 52.355, 4.925, 52.395];
const MAPS = [
  ['berckenrode-1625', 1625, 'city', 'kadaster-1815', [226, 207, 170]],
  ['debroen-1724', 1724, 'city', 'kadaster-1815', [224, 212, 184]],
  ['kadaster-1815', 1815, 'kadaster', undefined, [232, 226, 206]],
  ['kadaster-1850', 1850, 'kadaster', undefined, [230, 228, 212]],
  ['loman-1876', 1876, 'city', 'kadaster-1850', [222, 214, 196]],
  ['pw-1909', 1909, 'city', 'kadaster-1850', [228, 218, 204]],
  ['pw-1943', 1943, 'city', 'kadaster-1850', [226, 222, 212]],
  ['kadaster-1965', 1965, 'kadaster', undefined, [234, 232, 224]],
  ['pw-1985', 1985, 'city', 'kadaster-1965', [230, 230, 226]],
];

function mapsFile() {
  const maps = MAPS.map(([id, year, kind, under]) => ({
    id,
    year,
    kind,
    name: { nl: `kaart van ${year}`, en: `map of ${year}` },
    credit: `Made-up map of ${year} (fixture)`,
    tiles: [`/data/tiles/${id}/tile.png`],
    minzoom: kind === 'city' ? 13 : 11,
    maxzoom: kind === 'city' ? 18 : 16,
    bounds: BOUNDS,
    ...(kind === 'city' ? { outline: `/data/tiles/outlines/${id}.geojson`, under } : {}),
    live: false,
    ok: true,
  }));
  maps.push({ id: 'today', year: 2000, kind: 'today', name: { nl: 'kaart van nu', en: "today's map" }, credit: '', live: true, ok: true });
  return { maps };
}

function outline() {
  const [w, s, e, n] = [4.872, 52.368, 4.905, 52.386];
  return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } }] };
}

function timelinePlaces() {
  const flags = (image, primary) => makeFlags({ sale: image.fs, sensitive: image.sn, group: image.g, picture: image.g === 1 ? hasPicture(image) : image.g === 2 && image.au !== undefined, primary });
  const entry = (image, primary) => ({ yearFrom: image.y[0], yearTo: image.y[1], flags: flags(image, primary), kind: KINDS.indexOf(image.k) });
  const places = [];
  const addresses = new Map();
  for (const image of IMAGES.filter((i) => i.pr === 'a')) {
    const ref = image.st?.[0] ?? 0;
    const key = `${image.p[0]},${image.p[1]},${ref}`;
    if (!addresses.has(key)) addresses.set(key, { lon: image.p[0], lat: image.p[1], type: 0, ref, images: [] });
    addresses.get(key).images.push(entry(image, true));
  }
  places.push(...addresses.values());
  for (const street of streetById.values()) {
    const images = IMAGES.filter((i) => i.pr === 's' && i.st.includes(street.id));
    if (images.length === 0) continue;
    const [lon, lat] = middle(street.line);
    places.push({ lon, lat, type: 1, ref: street.id, images: images.map((i) => entry(i, i.st[0] === street.id)) });
  }
  for (const area of AREAS) {
    const images = IMAGES.filter((i) => i.pr === 'r' && i.ar.includes(area.id));
    places.push({ lon: area.lon, lat: area.lat, type: 2, ref: area.id, images: images.map((i) => entry(i, true)) });
  }
  return places;
}

/**
 * Writes the fixture into `dir` (emptied first). Returns what it wrote: the folder, the number
 * of files, images and timeline places.
 */
export function makeFixture(dir = join(HERE, '../.e2e/fixture')) {
  const root = resolve(dir);
  rmSync(root, { recursive: true, force: true });
  let files = 0;
  const sizes = {};
  const write = (path, content) => {
    const bytes = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content);
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    sizes[path] = { bytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 9 }).length };
    files++;
  };
  const json = (path, value) => write(path, `${JSON.stringify(value)}\n`);

  // ---- index/ : what the pipeline stage `index` writes ----
  const address = IMAGES.filter((i) => i.pr === 'a');
  const indexStreets = [...streetById.values()].map((street) => {
    const images = IMAGES.filter((i) => i.st?.includes(street.id));
    return {
      id: street.id,
      uri: street.uri,
      name: street.name,
      ...(street.since === undefined ? {} : { since: street.since }),
      ...(street.until === undefined ? {} : { until: street.until }),
      n: images.length,
      streetLevel: images.filter((i) => i.pr === 's' && i.st[0] === street.id).length,
      sale: images.filter((i) => i.fs).length,
      decades: decadesOf(images),
      slug: street.slug,
    };
  });
  json('index/streets.json', indexStreets);
  for (const street of indexStreets) json(`index/street/${street.id}.json`, IMAGES.filter((i) => i.st?.includes(street.id)));
  json('index/streets.geojson', {
    type: 'FeatureCollection',
    features: [...streetById.values()].map((street) => ({ type: 'Feature', id: street.id, properties: { id: street.id }, geometry: { type: 'MultiLineString', coordinates: [street.line] } })),
  });
  const indexAreas = AREAS.map((area) => {
    const images = IMAGES.filter((i) => i.ar?.includes(area.id));
    return { id: area.id, key: area.key, name: area.name, lon: area.lon, lat: area.lat, n: images.length, sale: images.filter((i) => i.fs).length, decades: decadesOf(images), slug: area.slug };
  });
  json('index/areas.json', indexAreas);
  for (const area of indexAreas) json(`index/area/${area.id}.json`, IMAGES.filter((i) => i.ar?.includes(area.id)));

  const points = new Map();
  const cells = new Map();
  for (const image of address) {
    const key = image.p.join(',');
    const point = points.get(key) ?? [image.p[0], image.p[1], 0, 0, 0, image.y[0], image.y[1]];
    point[2]++;
    if (image.fs) point[3]++;
    if (hasPicture(image)) point[4]++;
    point[5] = Math.min(point[5], image.y[0]);
    point[6] = Math.max(point[6], image.y[1]);
    points.set(key, point);
    const [x, y] = tileOf(image.p, CELL_MIN_ZOOM);
    const cell = `${CELL_MIN_ZOOM}/${x}/${y}`;
    cells.set(cell, [...(cells.get(cell) ?? []), image]);
  }
  json('index/points.json', [...points.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
  const cellList = [...cells.entries()].map(([cell, images]) => [...cell.split('/').map(Number), images.length]);
  json('index/cells.json', cellList);
  for (const [cell, images] of cells) json(`index/cells/${cell}.json`, images);

  const perGroup = { 1: 0, 2: 0, 3: 0 };
  for (const image of IMAGES) perGroup[image.g]++;
  json('index/manifest.json', {
    pageSize: PAGE_SIZE,
    cellLimit: CELL_LIMIT,
    cellMinZoom: CELL_MIN_ZOOM,
    cellMaxZoom: CELL_MAX_ZOOM,
    archivePictures: false,
    counts: {
      read: IMAGES.length,
      notOnMap: 0,
      images: IMAGES.length,
      address: address.length,
      street: IMAGES.filter((i) => i.pr === 's').length,
      area: IMAGES.filter((i) => i.pr === 'r').length,
      forSale: IMAGES.filter((i) => i.fs).length,
      withPicture: IMAGES.filter(hasPicture).length,
      perGroup,
      streets: indexStreets.length,
      streetsWithLine: indexStreets.length,
      streetsAsPoint: 0,
      streetsWithoutShape: 0,
      areas: indexAreas.length,
      points: points.size,
      cells: cellList.length,
      cellsPerZoom: { [CELL_MIN_ZOOM]: cellList.length },
      largestCell: cellList.reduce((a, b) => (a === null || b[3] > a[3] ? b : a), null),
      decades: decadesOf(IMAGES),
    },
    problems: { onMapWithoutPlace: 0, onMapWithoutYear: 0, duplicateIds: 0, unknownStreetLinks: 0, streetImagesWithoutStreet: 0, areaImagesWithoutKey: 0 },
    parts: {},
    total: { files: 0, bytes: 0, gzipBytes: 0 },
  });

  // ---- app/ : what the pipeline stage `app-data` writes ----
  const places = timelinePlaces();
  write('app/timeline.bin', writeTimeline(places));
  json(
    'app/streets-all.json',
    STREETS.map((street) => ({
      slug: street.slug,
      ...(street.id === undefined ? {} : { id: street.id }),
      ...(street.bag === undefined ? {} : { bag: street.bag }),
      name: street.name,
      alt: street.alt,
      ...(street.since === undefined ? {} : { since: street.since }),
      ...(street.until === undefined ? {} : { until: street.until }),
      c: middle(street.line),
      bb: boxOf(street.line),
      n: street.id === undefined ? 0 : IMAGES.filter((i) => i.st?.includes(street.id)).length,
      ...(street.town === undefined ? {} : { town: street.town }),
    })),
  );
  json('app/streets-all.geojson', {
    type: 'FeatureCollection',
    features: STREETS.map((street) => ({ type: 'Feature', properties: { slug: street.slug }, geometry: { type: 'MultiLineString', coordinates: [street.line] } })),
  });
  json('app/spots.json', [
    { label: 'Noorderkerk', alt: ['Noorder Kerk'], lon: 4.88627, lat: 52.3797, n: 3 },
    { label: "Karthuizerhofje ('t Huys-zitten-weduwen-hofje)", alt: ['Karthuizerhof'], lon: 4.8817, lat: 52.3789, n: 1 },
    { label: 'Jordaan', alt: [], lon: AREAS[0].lon, lat: AREAS[0].lat, n: IMAGES.filter((i) => i.ar?.includes(1)).length, area: 'jordaan' },
  ]);
  const ring = (w, s, e, n) => [[[w, s], [e, s], [e, n], [w, n], [w, s]]];
  json('app/hoods.geojson', {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { code: 'WK0363AD', name: 'Jordaan', level: 'wijk' }, geometry: { type: 'Polygon', coordinates: ring(4.874, 52.366, 4.89, 52.3835) } },
      { type: 'Feature', properties: { code: 'BU0363AD03', name: 'Lindenbuurt', level: 'buurt' }, geometry: { type: 'Polygon', coordinates: ring(4.8795, 52.3775, 4.889, 52.3815) } },
      { type: 'Feature', properties: { code: 'BU0457AA01', name: 'Weesp Binnenstad', level: 'buurt' }, geometry: { type: 'Polygon', coordinates: ring(5.036, 52.304, 5.046, 52.311) } },
    ],
  });
  const buckets = new Map();
  for (const image of IMAGES) {
    const bucket = imageBucket(image.id);
    buckets.set(bucket, { ...(buckets.get(bucket) ?? {}), [image.id]: image });
  }
  for (const [bucket, images] of buckets) json(`app/image/${bucket}.json`, images);
  json(
    'app/phone-test.json',
    Array.from({ length: 10 }, (_, i) => ({ id: `saa:fx-test-${i + 1}`, an: AN(500 + i), au: UUID(500 + i), t: `Proefbeeld ${i + 1}`, y: [1650 + i * 35, 1650 + i * 35] })),
  );
  json('app/manifest.json', { files: Object.fromEntries(Object.entries(sizes).filter(([path]) => path.startsWith('app/'))) });

  // ---- maps, settings, prices ----
  json('maps.json', mapsFile());
  for (const [id, , kind, , tint] of MAPS) {
    write(`tiles/${id}/tile.png`, tilePng(tint));
    if (kind === 'city') json(`tiles/outlines/${id}.geojson`, outline());
  }
  write('settings.json', readFileSync(join(HERE, '../../settings.json')));
  write('prices.json', readFileSync(join(HERE, '../src/data/prices.example.json')));

  return { dir: root, files, images: IMAGES.length, places: places.length };
}

/**
 * For a unit test: the fixture in a new folder of the system's temporary files. `read(path)`
 * gives the bytes of one of its files (`'index/streets.json'`), or undefined when the file is
 * not there; `remove()` deletes the folder again. A test of the app can answer `fetch` from it
 * without importing anything of Node itself.
 */
export function makeFixtureInTemp() {
  const made = makeFixture(mkdtempSync(join(tmpdir(), 'photo-map-fixture-')));
  return {
    ...made,
    read(path) {
      const file = resolve(made.dir, path);
      if (!file.startsWith(made.dir)) return undefined; // never a file outside the folder
      try {
        return new Uint8Array(readFileSync(file));
      } catch {
        return undefined;
      }
    },
    remove() {
      rmSync(made.dir, { recursive: true, force: true });
    },
  };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const made = makeFixture(process.argv[2]);
  console.log(`fixture: ${made.files} files, ${made.images} images, ${made.places} timeline places in ${made.dir}`);
}
