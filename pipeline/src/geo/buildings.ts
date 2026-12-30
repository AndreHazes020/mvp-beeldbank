/**
 * Buildings: the outlines of the building register (BAG) with their year of construction, and
 * the named buildings of Adamlink with a position.
 *
 * `yearAt` answers "which building stands here, and since when": the placeholder years of the
 * register (1005, 9999) and anything before 1200 are 'unknown', never a year.
 *
 * Also here: the optional list of Wikidata positions inside the city box, and the stages that
 * cover all three geo modules: `fetch:geo`, `build:geo`, `fetch:wikidata`.
 */
import { existsSync, readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { openJsonlWriter, readJsonl, writeFileAtomic } from '../lib/files.ts';
import { centroid, distanceM, parseWkt, pointInPolygon } from '../lib/geo.ts';
import { politeFetch } from '../lib/http.ts';
import {
  BAG_BBOX,
  BAG_ITEMS,
  buildAddresses,
  fetchAddressFiles,
  harvestOgcItems,
  loadGeocoder,
  readHarvestState,
  readHarvestedFeatures,
  scoutLogSaysComplete,
  type AddressStats,
  type Geocoder,
} from './addresses.ts';
import {
  GEO_DIRS,
  TURTLE,
  bagIdFromUri,
  buildStreets,
  ensureRawFile,
  fetchStreetFiles,
  irisOf,
  isFilledFile,
  loadStreets,
  namesOfSubject,
  normaliseName,
  parseTurtle,
  requireRawFile,
  round7,
  stageLog,
  wikidataId,
  type GeoDirs,
  type NetOpts,
  type RawFile,
  type StreetStats,
} from './streets.ts';

// The plan lists this reader under buildings; it lives with the other address code.
export { loadBagAddresses } from './addresses.ts';

export interface BuildingIndex {
  /** Year of construction of the building at this position; 'unknown' when the register has none; undefined when no building is there. */
  yearAt(lon: number, lat: number): number | 'unknown' | undefined;
  /** A named building of Adamlink, when it has a position. */
  adamlinkBuilding(uri: string): { name: string; point: [number, number]; wikidata?: string } | undefined;
  /** Adamlink buildings that carry this name (as name or other name) and have a position. Compared on `normaliseName`. */
  byName(normalised: string): { uri: string; point: [number, number] }[];
  /** The Adamlink building with this Wikidata number (`Q…`), when it has a position. */
  byWikidata?(qid: string): { uri: string; point: [number, number] } | undefined;
}

/** One outline of the register. `year` is the register's own value, placeholders included. */
export interface BagBuilding {
  id: string;
  year: number;
  status: string;
  /** Outline first, then holes. `[lon, lat]`. */
  rings: [number, number][][];
}

export interface AdamlinkBuilding {
  uri: string;
  name: string;
  altNames: string[];
  point?: [number, number];
  wikidata?: string;
  /** Register number of the building, when Adamlink links one. */
  bagPand?: string;
}

export const BUILDING_FILES = {
  ttl: { name: 'buildings.ttl', scout: 'buildings.ttl', url: 'https://adamlink.nl/data/rdf/buildings' },
} satisfies Record<string, RawFile>;

/** The id prefix is the municipality that issued the number: 0363 Amsterdam, 0457 Weesp. */
export const BAG_BUILDING_URL =
  `${BAG_ITEMS}/pand/items?f=json&limit=1000&profile=rel-as-key&bbox=${BAG_BBOX}` +
  `&filter=${encodeURIComponent("identificatie LIKE '0363%' OR identificatie LIKE '0457%'").replace(/'/g, '%27')}`;

const BAG_BUILDING_FOLDER = 'bag-pand';
const SCOUT_BUILDING_FOLDER = 'bagbbox';
const SCOUT_BUILDING_LOG = join(SCOUT_BUILDING_FOLDER, 'amsbbox.log');

const WORK_FILES = {
  bag: 'bag-buildings.jsonl.gz',
  adamlink: 'adamlink-buildings.json',
  wikidata: 'wikidata-coords.json',
  stats: 'stats.json',
} as const;

const STANDING = new Set(['Pand in gebruik', 'Pand in gebruik (niet ingemeten)', 'Verbouwing pand', 'Sloopvergunning verleend']);
const DEMOLISHED = 'Pand gesloopt';

/** A building that stands or stood: the other statuses (never built, not finished, entered by mistake) are no building. */
export function isIndexedStatus(status: string): boolean {
  return STANDING.has(status) || status === DEMOLISHED;
}

const MIN_BUILDING_YEAR = 1200;
const MAX_BUILDING_YEAR = 2100;

/** The register's year as a year, or 'unknown': 1005 and 9999 are placeholders, and nothing here was built before 1200. */
export function buildingYear(value: unknown): number | 'unknown' {
  if (typeof value !== 'number' || !Number.isInteger(value)) return 'unknown';
  if (value === 1005 || value === 9999) return 'unknown';
  return value >= MIN_BUILDING_YEAR && value <= MAX_BUILDING_YEAR ? value : 'unknown';
}

// ---------------------------------------------------------------------------------------------
// Shapes

/** Centre of area of a ring; the mean of its corners when the ring has no area. */
export function polygonCentroid(ring: [number, number][]): [number, number] {
  if (ring.length === 0) throw new Error('polygonCentroid: empty ring');
  const [ox, oy] = ring[0]; // work relative to the first corner: the differences are tiny next to the values
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ax = a[0] - ox, ay = a[1] - oy;
    const bx = b[0] - ox, by = b[1] - oy;
    const cross = ax * by - bx * ay;
    area2 += cross;
    cx += (ax + bx) * cross;
    cy += (ay + by) * cross;
  }
  if (Math.abs(area2) < 1e-14) {
    const open = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring;
    return centroid(open);
  }
  return [ox + cx / (3 * area2), oy + cy / (3 * area2)];
}

function ringArea2(ring: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += (a[0] - ring[0][0]) * (b[1] - ring[0][1]) - (b[0] - ring[0][0]) * (a[1] - ring[0][1]);
  }
  return Math.abs(sum);
}

/** A position for a point, an outline, or several outlines (then the centre of the largest). */
function pointOfWkt(wkt: string): [number, number] | undefined {
  let shape: ReturnType<typeof parseWkt>;
  try {
    shape = parseWkt(wkt);
  } catch {
    return undefined;
  }
  let p: [number, number] | undefined;
  if (shape.type === 'Point') {
    p = shape.coordinates as [number, number];
  } else if (shape.type === 'Polygon') {
    const outer = (shape.coordinates as [number, number][][])[0];
    if (outer?.length) p = polygonCentroid(outer);
  } else if (shape.type === 'MultiPolygon') {
    let best: [number, number][] | undefined;
    for (const polygon of shape.coordinates as [number, number][][][]) {
      const outer = polygon[0];
      if (outer?.length && (best === undefined || ringArea2(outer) > ringArea2(best))) best = outer;
    }
    if (best) p = polygonCentroid(best);
  } else {
    const first = shape.type === 'LineString' ? (shape.coordinates as [number, number][]) : (shape.coordinates as [number, number][][])[0];
    if (first?.length) p = centroid(first);
  }
  return p && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? [round7(p[0]), round7(p[1])] : undefined;
}

// ---------------------------------------------------------------------------------------------
// Reading the sources

/** A feature of the register's `pand` collection. Nothing when it has no number or no outline. */
export function bagBuildingFromFeature(feature: unknown): BagBuilding | null {
  const f = feature as { properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } | null } | null;
  const p = f?.properties;
  const g = f?.geometry;
  if (!p || typeof p.identificatie !== 'string' || p.identificatie === '') return null;
  if (!g || g.type !== 'Polygon' || !Array.isArray(g.coordinates)) return null;
  const rings: [number, number][][] = [];
  for (const ring of g.coordinates as unknown[]) {
    if (!Array.isArray(ring)) continue;
    const out: [number, number][] = [];
    for (const pos of ring) {
      if (Array.isArray(pos) && typeof pos[0] === 'number' && typeof pos[1] === 'number') out.push([round7(pos[0]), round7(pos[1])]);
    }
    if (out.length >= 3) rings.push(out);
    else if (rings.length === 0) return null; // no usable outline
  }
  if (rings.length === 0) return null;
  return {
    id: p.identificatie,
    year: typeof p.bouwjaar === 'number' ? p.bouwjaar : Number.NaN,
    status: typeof p.status === 'string' ? p.status : '',
    rings,
  };
}

/** The buildings of the Adamlink Turtle file. */
export function adamlinkBuildingsFromTurtle(text: string): AdamlinkBuilding[] {
  const buildings: AdamlinkBuilding[] = [];
  for (const subject of parseTurtle(text)) {
    if (!subject.iri.includes('/geo/building/')) continue;
    const { name, altNames } = namesOfSubject(subject.props);
    const building: AdamlinkBuilding = { uri: subject.iri, name: name ?? decodeURIComponent(subject.iri.split('/').at(-2) ?? subject.iri), altNames };
    for (const geometry of subject.props.get(TURTLE.hasGeometry) ?? []) {
      if (building.point !== undefined || !('node' in geometry)) continue;
      for (const wkt of geometry.node.get(TURTLE.asWkt) ?? []) {
        if ('literal' in wkt) building.point ??= pointOfWkt(wkt.literal);
      }
    }
    for (const same of irisOf(subject.props.get(TURTLE.sameAs))) {
      building.wikidata ??= wikidataId(same);
      building.bagPand ??= bagIdFromUri(same, 'pand');
    }
    buildings.push(building);
  }
  return buildings;
}

// ---------------------------------------------------------------------------------------------
// The index

// Grid cells of about 68 m by 67 m; a building is listed in every cell its box touches.
const CELL_LON = 0.001;
const CELL_LAT = 0.0006;
const cellX = (lon: number): number => Math.floor(lon / CELL_LON);
const cellY = (lat: number): number => Math.floor(lat / CELL_LAT);
const cellKey = (x: number, y: number): number => x * 1_000_000 + y;

/** Outlines in one block of numbers, found through a grid. */
class OutlineGrid {
  private coords = new Float64Array(1 << 16);
  private used = 0;
  /** Per building: `[minLon, minLat, maxLon, maxLat]`. */
  private boxes: number[] = [];
  /** Per building: start and end (in numbers) of each ring in `coords`. */
  private ringSpans: number[][] = [];
  private years: (number | 'unknown')[] = [];
  private standing: boolean[] = [];
  private cells = new Map<number, number[]>();

  get size(): number {
    return this.years.length;
  }

  add(b: BagBuilding): void {
    if (!isIndexedStatus(b.status)) return;
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    const spans: number[] = [];
    for (const ring of b.rings) {
      const need = this.used + ring.length * 2;
      if (need > this.coords.length) {
        const grown = new Float64Array(Math.max(need, this.coords.length * 2));
        grown.set(this.coords.subarray(0, this.used));
        this.coords = grown;
      }
      spans.push(this.used);
      for (const [lon, lat] of ring) {
        this.coords[this.used++] = lon;
        this.coords[this.used++] = lat;
        if (ring === b.rings[0]) {
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
      }
      spans.push(this.used);
    }
    if (minLon === Infinity) return;
    const index = this.years.length;
    this.years.push(buildingYear(b.year));
    this.standing.push(STANDING.has(b.status));
    this.ringSpans.push(spans);
    this.boxes.push(minLon, minLat, maxLon, maxLat);
    for (let x = cellX(minLon); x <= cellX(maxLon); x++) {
      for (let y = cellY(minLat); y <= cellY(maxLat); y++) {
        const key = cellKey(x, y);
        const list = this.cells.get(key);
        if (list) list.push(index);
        else this.cells.set(key, [index]);
      }
    }
  }

  private contains(index: number, lon: number, lat: number): boolean {
    const b = index * 4;
    if (lon < this.boxes[b] || lat < this.boxes[b + 1] || lon > this.boxes[b + 2] || lat > this.boxes[b + 3]) return false;
    const spans = this.ringSpans[index];
    const rings: [number, number][][] = [];
    for (let s = 0; s < spans.length; s += 2) {
      const ring: [number, number][] = [];
      for (let i = spans[s]; i < spans[s + 1]; i += 2) ring.push([this.coords[i], this.coords[i + 1]]);
      rings.push(ring);
    }
    return pointInPolygon([lon, lat], rings);
  }

  /**
   * Where outlines lie on top of each other: a standing building before a demolished one, then a
   * known year before an unknown one, then the older year.
   */
  yearAt(lon: number, lat: number): number | 'unknown' | undefined {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
    const candidates = this.cells.get(cellKey(cellX(lon), cellY(lat)));
    if (!candidates) return undefined;
    let best = -1;
    for (const index of candidates) {
      if (!this.contains(index, lon, lat)) continue;
      if (best < 0 || this.rank(index) < this.rank(best)) best = index;
    }
    return best < 0 ? undefined : this.years[best];
  }

  private rank(index: number): number {
    const year = this.years[index];
    return (this.standing[index] ? 0 : 2 * 10_000) + (year === 'unknown' ? 10_000 : year);
  }
}

function adamlinkLookups(adamlink: AdamlinkBuilding[]): Pick<BuildingIndex, 'adamlinkBuilding' | 'byName' | 'byWikidata'> {
  const byUri = new Map<string, AdamlinkBuilding & { point: [number, number] }>();
  const names = new Map<string, { uri: string; point: [number, number] }[]>();
  const byQid = new Map<string, { uri: string; point: [number, number] }>();
  for (const b of adamlink) {
    if (b.point === undefined) continue;
    const placed = { ...b, point: b.point };
    byUri.set(b.uri, placed);
    const entry = { uri: b.uri, point: b.point };
    if (b.wikidata !== undefined && !byQid.has(b.wikidata)) byQid.set(b.wikidata, entry);
    for (const key of new Set([b.name, ...b.altNames].map(normaliseName))) {
      if (key === '') continue;
      const list = names.get(key);
      if (list) list.push(entry);
      else names.set(key, [entry]);
    }
  }
  const copy = (e: { uri: string; point: [number, number] }): { uri: string; point: [number, number] } => ({ uri: e.uri, point: [e.point[0], e.point[1]] });
  return {
    adamlinkBuilding(uri) {
      const b = byUri.get(uri);
      if (!b) return undefined;
      return b.wikidata === undefined ? { name: b.name, point: [b.point[0], b.point[1]] } : { name: b.name, point: [b.point[0], b.point[1]], wikidata: b.wikidata };
    },
    byName: (normalised) => (names.get(normalised) ?? names.get(normaliseName(normalised)) ?? []).map(copy),
    byWikidata(qid) {
      const e = byQid.get(qid);
      return e ? copy(e) : undefined;
    },
  };
}

export function makeBuildingIndex(outlines: Iterable<BagBuilding>, adamlink: AdamlinkBuilding[]): BuildingIndex {
  const grid = new OutlineGrid();
  for (const outline of outlines) grid.add(outline);
  return { yearAt: (lon, lat) => grid.yearAt(lon, lat), ...adamlinkLookups(adamlink) };
}

// ---------------------------------------------------------------------------------------------
// Fetch, build, load

type BagSource = { from: 'download'; dir: string } | { from: 'scout'; dir: string; pages: number };

/** The number of pages the scout's pager says it saved (`DONE pages N …`), when its log has that line. */
function scoutLogPageCount(logPath: string): number | undefined {
  try {
    const m = /^DONE pages (\d+)\b/m.exec(readFileSync(logPath, 'utf8'));
    return m ? Number(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An own, finished harvest first; else the scout's pages when its log says it reached the last
 * page and every page it counted is on disk (a folder with a page missing is not a full set).
 */
function findBagBuildingSource(dirs: GeoDirs): BagSource | undefined {
  const own = join(dirs.raw, BAG_BUILDING_FOLDER);
  if (readHarvestState(own)?.done) return { from: 'download', dir: own };
  const logPath = join(dirs.scout, SCOUT_BUILDING_LOG);
  if (!scoutLogSaysComplete(logPath)) return undefined;
  const dir = join(dirs.scout, SCOUT_BUILDING_FOLDER);
  let pages = 0;
  while (isFilledFile(join(dir, scoutPageName(pages)))) pages++;
  const counted = scoutLogPageCount(logPath);
  if (counted !== undefined && pages !== counted) return undefined;
  return pages > 0 ? { from: 'scout', dir, pages } : undefined;
}

function scoutPageName(page: number): string {
  return `amsbbox_${String(page).padStart(4, '0')}.json.gz`;
}

async function* bagBuildingFeatures(source: BagSource): AsyncGenerator<unknown> {
  if (source.from === 'download') {
    yield* readHarvestedFeatures(source.dir);
    return;
  }
  for (let page = 0; page < source.pages; page++) {
    const body = gunzipSync(await fsp.readFile(join(source.dir, scoutPageName(page))));
    for (const feature of (JSON.parse(body.toString('utf8')) as { features?: unknown[] }).features ?? []) yield feature;
  }
}

/** Makes sure the inputs of the building build are on disk. Asks a host only for what is nowhere. */
export async function fetchBuildingFiles(dirs: GeoDirs = GEO_DIRS, net: NetOpts = {}): Promise<{ name: string; from: string }[]> {
  const got: { name: string; from: string }[] = [];
  got.push({ name: BUILDING_FILES.ttl.name, from: await ensureRawFile(BUILDING_FILES.ttl, dirs, net) });
  const source = findBagBuildingSource(dirs);
  if (source) {
    got.push({ name: BAG_BUILDING_FOLDER, from: source.from });
  } else {
    (net.log ?? stageLog)(`${BAG_BUILDING_FOLDER}: paging through the building outlines (about 215 requests)`);
    const state = await harvestOgcItems(BAG_BUILDING_URL, join(dirs.raw, BAG_BUILDING_FOLDER), net);
    got.push({ name: BAG_BUILDING_FOLDER, from: state.done ? 'fetched' : 'incomplete' });
  }
  return got;
}

export interface BuildingStats {
  bag: {
    source: 'download' | 'scout';
    /** Distinct outlines written, every status. */
    buildings: number;
    duplicates: number;
    withoutOutline: number;
    perStatus: Record<string, number>;
    /** With a year the register means as a year / with a placeholder or impossible year. */
    realYear: number;
    unknownYear: number;
    /** How the unknown years are written in the register. */
    unknownYearValues: Record<string, number>;
    /** Outlines `yearAt` looks at: standing and demolished buildings. */
    indexed: number;
    indexedRealYear: number;
    indexedUnknownYear: number;
    /** Standing buildings only. */
    standing: number;
    standingRealYear: number;
    standingUnknownYear: number;
  };
  adamlink: {
    buildings: number;
    withOwnPosition: number;
    /** No outline or point in the Adamlink file; position taken from the register's outline of the linked building. */
    positionFromRegister: number;
    withoutPosition: number;
    withWikidata: number;
    withOtherNames: number;
  };
}

/** Writes `<work>/bag-buildings.jsonl.gz` (one outline per line) and `<work>/adamlink-buildings.json`. */
export async function buildBuildings(dirs: GeoDirs = GEO_DIRS): Promise<BuildingStats> {
  const adamlink = adamlinkBuildingsFromTurtle(await fsp.readFile(requireRawFile(BUILDING_FILES.ttl, dirs), 'utf8'));
  const withOwnPosition = adamlink.filter((b) => b.point !== undefined).length;
  const wanted = new Map<string, AdamlinkBuilding[]>();
  for (const b of adamlink) {
    if (b.point !== undefined || b.bagPand === undefined) continue;
    const list = wanted.get(b.bagPand);
    if (list) list.push(b);
    else wanted.set(b.bagPand, [b]);
  }

  const source = findBagBuildingSource(dirs);
  if (!source) {
    throw new Error(`the building outlines are not in ${join(dirs.raw, BAG_BUILDING_FOLDER)} and not (complete) in ${dirs.scout}: run "npm run pipeline -- fetch:geo" first`);
  }
  const bag: BuildingStats['bag'] = {
    source: source.from, buildings: 0, duplicates: 0, withoutOutline: 0, perStatus: {}, realYear: 0, unknownYear: 0, unknownYearValues: {},
    indexed: 0, indexedRealYear: 0, indexedUnknownYear: 0, standing: 0, standingRealYear: 0, standingUnknownYear: 0,
  };
  const seen = new Set<string>();
  let positionFromRegister = 0;
  const writer = openJsonlWriter(join(dirs.work, WORK_FILES.bag));
  for await (const feature of bagBuildingFeatures(source)) {
    const b = bagBuildingFromFeature(feature);
    if (b === null) {
      bag.withoutOutline++;
      continue;
    }
    if (seen.has(b.id)) {
      bag.duplicates++;
      continue;
    }
    seen.add(b.id);
    bag.buildings++;
    bag.perStatus[b.status] = (bag.perStatus[b.status] ?? 0) + 1;
    const known = buildingYear(b.year) !== 'unknown';
    if (known) bag.realYear++;
    else {
      bag.unknownYear++;
      bag.unknownYearValues[String(b.year)] = (bag.unknownYearValues[String(b.year)] ?? 0) + 1;
    }
    if (isIndexedStatus(b.status)) {
      bag.indexed++;
      if (known) bag.indexedRealYear++;
      else bag.indexedUnknownYear++;
      if (STANDING.has(b.status)) {
        bag.standing++;
        if (known) bag.standingRealYear++;
        else bag.standingUnknownYear++;
      }
      for (const building of wanted.get(b.id) ?? []) {
        if (building.point !== undefined) continue;
        const [lon, lat] = polygonCentroid(b.rings[0]);
        building.point = [round7(lon), round7(lat)];
        positionFromRegister++;
      }
    }
    await writer.write(b);
  }
  await writer.close();
  await writeFileAtomic(join(dirs.work, WORK_FILES.adamlink), JSON.stringify(adamlink));

  return {
    bag,
    adamlink: {
      buildings: adamlink.length,
      withOwnPosition,
      positionFromRegister,
      withoutPosition: adamlink.filter((b) => b.point === undefined).length,
      withWikidata: adamlink.filter((b) => b.wikidata !== undefined).length,
      withOtherNames: adamlink.filter((b) => b.altNames.length > 0).length,
    },
  };
}

/** The building index, from the files of `build:geo`. */
export async function loadBuildings(dirs: GeoDirs = GEO_DIRS): Promise<BuildingIndex> {
  const bagPath = join(dirs.work, WORK_FILES.bag);
  const adamlinkPath = join(dirs.work, WORK_FILES.adamlink);
  for (const path of [bagPath, adamlinkPath]) {
    if (!isFilledFile(path)) throw new Error(`${path} is missing: run "npm run pipeline -- build:geo" first`);
  }
  const grid = new OutlineGrid();
  for await (const outline of readJsonl<BagBuilding>(bagPath)) grid.add(outline);
  const adamlink = JSON.parse(await fsp.readFile(adamlinkPath, 'utf8')) as AdamlinkBuilding[];
  return { yearAt: (lon, lat) => grid.yearAt(lon, lat), ...adamlinkLookups(adamlink) };
}

// ---------------------------------------------------------------------------------------------
// Wikidata positions (optional)

/** The box every placement in the pipeline uses for "in Amsterdam". */
export const CITY_BOX = { west: 4.72, south: 52.27, east: 5.11, north: 52.44 } as const;

const WIKIDATA_QUERY =
  'SELECT ?item ?coord WHERE { SERVICE wikibase:box { ?item wdt:P625 ?coord . ' +
  `bd:serviceParam wikibase:cornerSouthWest "Point(${CITY_BOX.west} ${CITY_BOX.south})"^^geo:wktLiteral . ` +
  `bd:serviceParam wikibase:cornerNorthEast "Point(${CITY_BOX.east} ${CITY_BOX.north})"^^geo:wktLiteral . } }`;
const WIKIDATA_URL = 'https://query.wikidata.org/sparql?query=' + encodeURIComponent(WIKIDATA_QUERY);
const WIKIDATA_RAW = 'wikidata-box.csv';

/** `item,coord` rows of the query service: `Q…` → `[lon, lat]`. The first position of an item counts; positions outside the box are dropped. */
export function parseWikidataCsv(text: string): Map<string, [number, number]> {
  const coords = new Map<string, [number, number]>();
  for (const line of text.split('\n')) {
    const m = /\/entity\/(Q[1-9]\d*)"?,\s*"?point\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/i.exec(line);
    if (!m || coords.has(m[1])) continue;
    const lon = Number(m[2]);
    const lat = Number(m[3]);
    if (!(lon >= CITY_BOX.west && lon <= CITY_BOX.east && lat >= CITY_BOX.south && lat <= CITY_BOX.north)) continue;
    coords.set(m[1], [round7(lon), round7(lat)]);
  }
  return coords;
}

/**
 * One request for every Wikidata item with a position inside the city box, tried once: a refusal
 * or a limit is an error for the caller to report, not something to push against. The answer is
 * kept under raw, the list is written to `<work>/wikidata-coords.json`. Returns the number of items.
 */
export async function fetchWikidataCoords(dirs: GeoDirs = GEO_DIRS, net: NetOpts = {}): Promise<number> {
  const answer = await politeFetch(WIKIDATA_URL, {
    cachePath: join(dirs.raw, WIKIDATA_RAW),
    headers: { Accept: 'text/csv' },
    maxTries: 1,
    fetchImpl: net.fetchImpl,
    sleepImpl: net.sleepImpl,
  });
  const coords = parseWikidataCsv(answer.body.toString('utf8'));
  if (coords.size === 0) throw new Error(`${WIKIDATA_RAW}: the answer holds no positions: ${answer.body.subarray(0, 200).toString('utf8')}`);
  await writeFileAtomic(join(dirs.work, WORK_FILES.wikidata), JSON.stringify(Object.fromEntries(coords)));
  return coords.size;
}

/** `Q…` → `[lon, lat]` from `data/work/geo/wikidata-coords.json`; an empty map when that file was never made. */
export async function loadWikidataCoords(dirs: GeoDirs = GEO_DIRS): Promise<Map<string, [number, number]>> {
  const path = join(dirs.work, WORK_FILES.wikidata);
  if (!existsSync(path)) return new Map();
  return new Map(Object.entries(JSON.parse(await fsp.readFile(path, 'utf8')) as Record<string, [number, number]>));
}

// ---------------------------------------------------------------------------------------------
// Checks and stages

/** Three addresses with today's position according to the address register, to check the lookups against. */
const CHECK_ADDRESSES = [
  { label: 'Keizersgracht 467', street: 'https://adamlink.nl/geo/street/keizersgracht/2337', number: '467', hisgis: 'https://hisgis.nl/resource/atm/lp-117732', today: [4.887054, 52.365928] },
  { label: 'Kloveniersburgwal 56', street: 'https://adamlink.nl/geo/street/kloveniersburgwal/2409', number: '56', hisgis: 'https://hisgis.nl/resource/atm/lp-105020', today: [4.897453, 52.370108] },
  { label: 'Prins Hendrikkade 93', street: 'https://adamlink.nl/geo/street/prins-hendrikkade/3680', number: '93', hisgis: 'https://hisgis.nl/resource/atm/lp-100001', today: [4.902066, 52.376599] },
] as const;

export interface AddressCheck {
  label: string;
  /** `byStreetNumber` without a year. */
  method?: string;
  lon?: number;
  lat?: number;
  /** Metres between that answer and today's position. */
  offM?: number;
  /** Metres between the corrected HISGIS point and today's position. */
  hisgisOffM?: number;
}

export function checkAddresses(geocoder: Geocoder): AddressCheck[] {
  return CHECK_ADDRESSES.map((c) => {
    const check: AddressCheck = { label: c.label };
    const hit = geocoder.byStreetNumber(c.street, c.number);
    if (hit) {
      check.method = hit.method;
      check.lon = hit.lon;
      check.lat = hit.lat;
      check.offM = Math.round(distanceM(hit.lon, hit.lat, c.today[0], c.today[1]) * 10) / 10;
    }
    const p = geocoder.hisgisPoint(c.hisgis);
    if (p) check.hisgisOffM = Math.round(distanceM(p[0], p[1], c.today[0], c.today[1]) * 10) / 10;
    return check;
  });
}

export interface GeoStats { streets: StreetStats; addresses: AddressStats; buildings: BuildingStats; checks: AddressCheck[] }

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  /** Puts every input on disk: scout copies count, only what is nowhere is requested. */
  'fetch:geo': async () => {
    const got = [...(await fetchStreetFiles()), ...(await fetchAddressFiles()), ...(await fetchBuildingFiles())];
    for (const g of got) stageLog(`${g.name}: ${g.from === 'fetched' ? 'fetched now' : g.from === 'scout' ? 'scout copy' : g.from === 'download' ? 'own download' : g.from}`);
    if (got.some((g) => g.from === 'incomplete')) throw new Error('fetch:geo: a harvest is not complete; run the stage again to continue it');
  },
  /** Streets, addresses and buildings, then `stats.json` with the counts and the three check addresses. */
  'build:geo': async () => {
    const streets = await buildStreets();
    stageLog(`streets: ${streets.streets} (${streets.withLine} with a line, ${streets.withSince} with a first year)`);
    const addresses = await buildAddresses();
    stageLog(`addresses: ${addresses.hisgisPoints} points, ${addresses.historical.streetNumbers} historical street numbers, ${addresses.bag.addresses} of today`);
    const buildings = await buildBuildings();
    stageLog(`buildings: ${buildings.bag.buildings} outlines (${buildings.bag.realYear} with a real year), ${buildings.adamlink.buildings} named`);
    const checks = checkAddresses(await loadGeocoder(await loadStreets()));
    for (const c of checks) stageLog(`check ${c.label}: ${c.method ?? 'not found'}${c.offM === undefined ? '' : `, ${c.offM} m from today's position`}`);
    const stats: GeoStats = { streets, addresses, buildings, checks };
    await writeFileAtomic(join(GEO_DIRS.work, WORK_FILES.stats), JSON.stringify(stats, null, 2));
  },
  'build:geo-buildings': async () => {
    const stats = await buildBuildings();
    stageLog(`buildings: ${JSON.stringify(stats)}`);
  },
  /** Optional. One request; a refusal is reported and the pipeline goes on without the list. */
  'fetch:wikidata': async () => {
    try {
      const n = await fetchWikidataCoords();
      stageLog(`wikidata: ${n} items with a position inside the city box`);
    } catch (e) {
      stageLog(`wikidata: NOT fetched, the pipeline goes on without it: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
};
