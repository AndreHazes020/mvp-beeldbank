/**
 * `maps.json` (stage `maps:config`): the ten maps of the time bar, oldest first, and where their
 * tiles are. The web app reads this one file to know which maps it may show.
 *
 * The map stages each leave a part file under `data/out/tiles/parts/`:
 *
 *   city.json        { maps: [six city entries] }                          stages maps:outlines / maps:mirror
 *   kadaster.json    { maps: [three Kadaster entries], frames: { <city id>: frame }, outlines: { <city id>: sha256 } }   the Kadaster tile tool
 *   buildings.json   { buildings: {...}, outlines: { <city id>: sha256 } }  stage maps:buildings
 *
 * This stage reads whatever part files are there (any `*.json` in that folder), adds today's map,
 * and writes `data/out/maps.json`. It asks nothing from the network.
 *
 * What is fixed here and never taken from a part: the ten ids and their order, year, kind, name,
 * and which Kadaster map lies under which city map (design rule 16). What a part brings: credit,
 * tile address, zooms, bounds, outline, frame.
 *
 * A map gets `ok: false` with a `reason`, and no tile address, when
 * - no part speaks of it:                      "tiles not made yet"
 * - its own stage could not make it:           the reason that stage gave
 * - the part names no tile address or zooms, or its own copy is not on disk:   "no usable tiles: ..."
 * - its tiles come from someone else's server and that server failed the map check of step 1
 *   (`data/out/report/maps.json`, stage maps:check):   "its server failed the map check: ..."
 * Own copies do not depend on the map check. Without a check report no map is taken off.
 *
 * Everything that was left out or set right is said in a note (to the log), never silently.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MapEntry, MapsFile } from '../../../shared/maps-config.ts';
import { OUT } from '../config.ts';
import { writeFileAtomic } from '../lib/files.ts';

type Id = MapEntry['id'];
type Bounds = [number, number, number, number];

// ---------------------------------------------------------------------------------------------
// The ten maps

export interface MapDef {
  id: Id;
  year: number;
  kind: MapEntry['kind'];
  name: { nl: string; en: string };
  /** The credit when no part (or, for today's map, no check report) brings one. */
  credit: string;
  /** City maps: the Kadaster map shown outside the sheet (rule 16). */
  under?: Id;
  /** What `live` is as long as no part gives a tile address: only the city maps of 1943 and 1985 stay on the server of their source. */
  live: boolean;
}

const CITY_CREDIT = 'Amsterdam Time Machine / Webmapper / CLARIAH';
const KADASTER_CREDIT = 'Kadaster';
const TODAY_CREDIT = 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap';

function city(id: Id, year: number, under: Id, live = false): MapDef {
  return { id, year, kind: 'city', name: { nl: `kaart van ${year}`, en: `map of ${year}` }, credit: CITY_CREDIT, under, live };
}

function kadaster(year: 1815 | 1850 | 1965): MapDef {
  return { id: `kadaster-${year}`, year, kind: 'kadaster', name: { nl: `kaart van ${year}`, en: `map of ${year}` }, credit: KADASTER_CREDIT, live: false };
}

/** The maps of the time bar, oldest first, today last. Rule 16: 1815 under 1625 and 1724; 1850 under 1876, 1909 and 1943; 1965 under 1985. */
export const MAP_DEFS: readonly MapDef[] = [
  city('berckenrode-1625', 1625, 'kadaster-1815'),
  city('debroen-1724', 1724, 'kadaster-1815'),
  kadaster(1815),
  kadaster(1850),
  city('loman-1876', 1876, 'kadaster-1850'),
  city('pw-1909', 1909, 'kadaster-1850'),
  city('pw-1943', 1943, 'kadaster-1850', true),
  kadaster(1965),
  city('pw-1985', 1985, 'kadaster-1965', true),
  // from a period that ends in 2000 on, today's map shows
  { id: 'today', year: 2000, kind: 'today', name: { nl: 'kaart van nu', en: "today's map" }, credit: TODAY_CREDIT, live: true },
];

/** The reason of a map no part speaks of. */
export const NOT_MADE_YET = 'tiles not made yet';

/** The six city maps by year: property `s<k>` of the building tiles belongs to the k-th. */
const CITY_IDS: Id[] = MAP_DEFS.filter((d) => d.kind === 'city').map((d) => d.id);
const PART_IDS = new Set<string>(MAP_DEFS.filter((d) => d.kind !== 'today').map((d) => d.id));

/** The map check of step 1 names three city maps without their year. */
const CHECK_IDS: Partial<Record<Id, string>> = { 'berckenrode-1625': 'berckenrode', 'debroen-1724': 'debroen', 'loman-1876': 'loman' };

// ---------------------------------------------------------------------------------------------
// Reading values a part may hold

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** A list of at least one address. */
function asTiles(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const list: string[] = [];
  for (const item of value) {
    const text = asText(item);
    if (text === undefined) return undefined;
    list.push(text);
  }
  return list;
}

function asZoom(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 24 ? value : undefined;
}

/** West, south, east, north in degrees. */
function asBounds(value: unknown): Bounds | undefined {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((v) => typeof v === 'number' && Number.isFinite(v))) return undefined;
  const [west, south, east, north] = value as Bounds;
  if (west >= east || south >= north || west < -180 || east > 180 || south < -90 || north > 90) return undefined;
  return [west, south, east, north];
}

/** `/data/tiles/<folder>/{z}/{x}/{y}.<ext>`: an own copy. Group 1 is the folder with its last slash, group 2 the extension with its dot. */
const OWN_TEMPLATE = /^(\/data\/tiles\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+)\{z\}\/\{x\}\/\{y\}(\.[a-z0-9]+)$/;
/** A tile address on someone else's server. */
const LIVE_TEMPLATE = /^https:\/\/([A-Za-z0-9.-]+)(?::\d+)?\/\S*$/;

/** Own copies are served from the app's own `/data/` folder; anything else comes from another server. */
function isOwn(address: string): boolean {
  return address.startsWith('/data/');
}

function ownFolder(address: string): string {
  return OWN_TEMPLATE.exec(address)?.[1] ?? address;
}

function hostOf(address: string): string | undefined {
  return LIVE_TEMPLATE.exec(address)?.[1]?.toLowerCase();
}

function list(ids: string[]): string {
  return ids.length <= 1 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;
}

// ---------------------------------------------------------------------------------------------
// The part files

/** What a part says about one map. A field that could not be read as what it should be is left out. */
export interface PartEntry {
  id: Id;
  /** The part file it comes from. */
  from: string;
  /** false: the stage of this map says it could not make it. */
  ok: boolean;
  reason?: string;
  credit?: string;
  tiles?: string[];
  minzoom?: number;
  maxzoom?: number;
  bounds?: Bounds;
  outline?: string;
  under?: string;
  live?: boolean;
}

/** Tiles of the map under a city map that cover the fill around its sheet. */
export interface PartFrame {
  from: string;
  tiles: string[];
  minzoom: number;
  maxzoom: number;
  bounds: Bounds;
  /** The Kadaster map the frame was cut from, when the part says so. */
  under?: string;
  /** The hash of the outline file the frame was cut with, when the part says so. */
  outlineSha?: string;
}

export interface Parts {
  /** By map id, in the order the parts were read. */
  maps: Map<Id, PartEntry>;
  /** By city map id. */
  frames: Map<Id, PartFrame>;
  buildings?: { from: string; value: Record<string, unknown>; outlines?: Record<string, unknown> };
  /** What was skipped while reading, and why. */
  notes: string[];
}

/** How much an entry is worth when two parts speak of one map: an own copy, tiles on another server, nothing to show. */
function worth(entry: PartEntry): number {
  if (!entry.ok || !entry.tiles) return 0;
  return entry.tiles.every(isOwn) ? 2 : 1;
}

const WORTH_NAMES = ['has nothing to show', 'points at another server', 'is an own copy'];

function readEntry(raw: Record<string, unknown>, id: Id, from: string, notes: string[]): PartEntry {
  const entry: PartEntry = { id, from, ok: raw.ok !== false };
  const reason = asText(raw.reason);
  if (reason !== undefined) entry.reason = reason;
  const credit = asText(raw.credit);
  if (credit !== undefined) entry.credit = credit;
  const tiles = asTiles(raw.tiles);
  if (tiles !== undefined) entry.tiles = tiles;
  const minzoom = asZoom(raw.minzoom);
  if (minzoom !== undefined) entry.minzoom = minzoom;
  const maxzoom = asZoom(raw.maxzoom);
  if (maxzoom !== undefined) entry.maxzoom = maxzoom;
  const bounds = asBounds(raw.bounds);
  if (bounds !== undefined) entry.bounds = bounds;
  else if (raw.bounds !== undefined && raw.bounds !== null) notes.push(`${id}: the bounds in ${from} are not west, south, east, north in degrees; left out`);
  const outline = asText(raw.outline);
  if (outline !== undefined) entry.outline = outline;
  const under = asText(raw.under);
  if (under !== undefined) entry.under = under;
  if (typeof raw.live === 'boolean') entry.live = raw.live;
  return entry;
}

function addEntry(parts: Parts, entry: PartEntry): void {
  const before = parts.maps.get(entry.id);
  if (!before) {
    parts.maps.set(entry.id, entry);
    return;
  }
  const [kept, dropped] = worth(entry) > worth(before) ? [entry, before] : [before, entry];
  parts.maps.set(entry.id, kept);
  const why = worth(kept) > worth(dropped) ? `it ${WORTH_NAMES[worth(kept)]}, the other ${WORTH_NAMES[worth(dropped)]}` : 'it was read first';
  parts.notes.push(`${entry.id}: in two parts (${before.from} and ${entry.from}); the entry of ${kept.from} is used: ${why}`);
}

function addFrame(parts: Parts, id: unknown, raw: unknown, from: string, cutWith?: Record<string, unknown>): void {
  if (typeof id !== 'string' || !CITY_IDS.includes(id as Id)) {
    parts.notes.push(`${from}: a frame for ${JSON.stringify(id)}, which is not one of the six city maps; skipped`);
    return;
  }
  const tiles = isRecord(raw) ? asTiles(raw.tiles) : undefined;
  const minzoom = isRecord(raw) ? asZoom(raw.minzoom) : undefined;
  const maxzoom = isRecord(raw) ? asZoom(raw.maxzoom) : undefined;
  const bounds = isRecord(raw) ? asBounds(raw.bounds) : undefined;
  if (!isRecord(raw) || tiles === undefined || minzoom === undefined || maxzoom === undefined || bounds === undefined) {
    parts.notes.push(`${id}: the frame in ${from} cannot be used (a frame needs tiles, minzoom, maxzoom and bounds); skipped`);
    return;
  }
  const frame: PartFrame = { from, tiles, minzoom, maxzoom, bounds };
  const under = asText(raw.under);
  if (under !== undefined) frame.under = under;
  const outlineSha = asText(cutWith?.[id]);
  if (outlineSha !== undefined) frame.outlineSha = outlineSha;
  const before = parts.frames.get(id as Id);
  if (!before) {
    parts.frames.set(id as Id, frame);
    return;
  }
  const same = JSON.stringify({ ...before, from: '' }) === JSON.stringify({ ...frame, from: '' });
  if (!same) parts.notes.push(`${id}: two different frames (${before.from} and ${from}); the one of ${before.from} is used: it was read first`);
}

/**
 * Reads the part files, whatever is there. Each file is `{ maps: [...] }` or a bare list of
 * entries, and may hold `frames` (an object by city map id, or a list with `id`) and `buildings`.
 * A file that is not JSON is skipped with a note; the others are still read.
 */
export function collectParts(files: { name: string; text: string }[]): Parts {
  const parts: Parts = { maps: new Map(), frames: new Map(), notes: [] };
  for (const { name, text } of files) {
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch (e) {
      parts.notes.push(`${name}: cannot be read as JSON (${(e as Error).message}); skipped`);
      continue;
    }
    const entries = Array.isArray(doc) ? doc : isRecord(doc) && Array.isArray(doc.maps) ? doc.maps : undefined;
    const frames = isRecord(doc) ? doc.frames : undefined;
    const buildings = isRecord(doc) ? doc.buildings : undefined;
    // by city map id: the hash of the outline file that the frames and the building tiles of this part were made with
    const madeWith = isRecord(doc) && isRecord(doc.outlines) ? doc.outlines : undefined;
    if (entries === undefined && frames === undefined && buildings === undefined) {
      parts.notes.push(`${name}: holds no maps, no frames and no buildings; skipped`);
      continue;
    }

    for (const raw of entries ?? []) {
      if (!isRecord(raw) || typeof raw.id !== 'string') {
        parts.notes.push(`${name}: an entry without an id (${JSON.stringify(raw)?.slice(0, 60)}); skipped`);
        continue;
      }
      if (raw.id === 'today') {
        parts.notes.push(`${name}: an entry for today's map; skipped (today's map has no part: its entry comes from the map check of step 1)`);
        continue;
      }
      if (!PART_IDS.has(raw.id)) {
        parts.notes.push(`${name}: "${raw.id}" is not one of the nine old maps of the time bar; skipped`);
        continue;
      }
      addEntry(parts, readEntry(raw, raw.id as Id, name, parts.notes));
      if (raw.frame !== undefined && raw.frame !== null) addFrame(parts, raw.id, raw.frame, name, madeWith);
    }

    if (Array.isArray(frames)) {
      for (const raw of frames) addFrame(parts, isRecord(raw) ? raw.id : undefined, raw, name, madeWith);
    } else if (isRecord(frames)) {
      for (const [id, raw] of Object.entries(frames)) addFrame(parts, id, raw, name, madeWith);
    } else if (frames !== undefined && frames !== null) {
      parts.notes.push(`${name}: "frames" is neither an object by city map nor a list; skipped`);
    }

    if (isRecord(buildings)) {
      if (parts.buildings) {
        parts.notes.push(`buildings: in two parts (${parts.buildings.from} and ${name}); the one of ${parts.buildings.from} is used: it was read first`);
      } else {
        parts.buildings = madeWith ? { from: name, value: buildings, outlines: madeWith } : { from: name, value: buildings };
      }
    } else if (buildings !== undefined && buildings !== null) {
      parts.notes.push(`${name}: "buildings" is not an object; skipped`);
    }
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------
// From the parts to maps.json

/** What is on disk under the folder the app serves as `/data/`. Addresses are the ones of maps.json (`/data/tiles/...`). */
export interface Disk {
  /** Does the folder of this zoom, under the folder of this tile address, hold a tile? */
  hasTiles(template: string, zoom: number): boolean;
  hasFile(url: string): boolean;
  /** The hash of a file, or undefined when it is not there. */
  sha256(url: string): string | undefined;
}

/** A line of the map check report of step 1, with only what this stage reads. */
export interface CheckLine {
  id: string;
  ok: boolean;
  note: string;
  credit?: string;
  /** The server that was tested. */
  host?: string;
}

/** The buildings object of maps.json, with the box of the tiles so the app asks for no tile outside it. */
export type BuildingsEntry = NonNullable<MapsFile['buildings']> & { bounds?: Bounds };
export type MapsFileOut = Omit<MapsFile, 'buildings'> & { buildings?: BuildingsEntry };

/**
 * Why these tile addresses cannot be shown, or undefined when they can: every address is an own
 * copy with tiles on disk at the lowest zoom, or an https address with {z}, {x} and {y}.
 */
function tilesProblem(tiles: string[], minzoom: number, disk: Disk): string | undefined {
  for (const address of tiles) {
    if (isOwn(address)) {
      if (!OWN_TEMPLATE.test(address)) return `"${address}" is not an address like /data/tiles/<name>/{z}/{x}/{y}.webp`;
      if (!disk.hasTiles(address, minzoom)) return `none on disk under ${ownFolder(address)}`;
    } else if (!LIVE_TEMPLATE.test(address) || !['{z}', '{x}', '{y}'].every((part) => address.includes(part))) {
      return `"${address}" is neither an own copy under /data/tiles/ nor an https address with {z}, {x} and {y}`;
    }
  }
  return undefined;
}

function oldMapEntry(def: MapDef, parts: Parts, line: CheckLine | undefined, checked: boolean, disk: Disk, notes: string[]): MapEntry {
  const head = { id: def.id, year: def.year, kind: def.kind, name: { ...def.name } };
  const under = def.under ? { under: def.under } : {};
  const part = parts.maps.get(def.id);
  if (!part) return { ...head, credit: def.credit, ...under, live: def.live, ok: false, reason: NOT_MADE_YET };

  const credit = part.credit ?? def.credit;
  if (part.under !== undefined && part.under !== def.under) {
    notes.push(
      def.under
        ? `${def.id}: the part (${part.from}) names ${part.under} as the map under it; rule 16 says ${def.under}, and maps.json keeps to the rule`
        : `${def.id}: the part (${part.from}) names ${part.under} as a map under it; a Kadaster map has none, and maps.json gives it none`,
    );
  }
  // an entry that is not ok carries no tile address: there is nothing for the app to load
  const off = (reason: string, live: boolean): MapEntry => ({ ...head, credit, ...under, live, ok: false, reason });

  if (!part.ok) return off(part.reason ?? `its stage could not make it and gave no reason (${part.from})`, def.live);
  if (!part.tiles) return off(`no usable tiles: the part (${part.from}) names no tile address`, def.live);
  const live = !part.tiles.every(isOwn);
  if (part.live !== undefined && part.live !== live) {
    notes.push(`${def.id}: the part (${part.from}) says live: ${part.live}, but its tile address is ${live ? 'on another server' : 'an own copy under /data/'}; maps.json says live: ${live}`);
  }
  if (part.minzoom === undefined || part.maxzoom === undefined) return off(`no usable tiles: the part (${part.from}) gives no zoom levels`, live);
  if (part.minzoom > part.maxzoom) return off(`no usable tiles: lowest zoom ${part.minzoom} lies above highest zoom ${part.maxzoom}`, live);
  const problem = tilesProblem(part.tiles, part.minzoom, disk);
  if (problem !== undefined) return off(`no usable tiles: ${problem}`, live);

  if (live) {
    const host = part.tiles.map(hostOf).find((h) => h !== undefined);
    if (line && !line.ok) {
      if (line.host === undefined || line.host === host) return off(`its server failed the map check: ${line.note}`, live);
      notes.push(`${def.id}: the map check of step 1 failed for ${line.host}, but the tiles come from ${host}, which that check does not judge; kept on the time bar`);
    } else if (!line && checked) {
      notes.push(`${def.id}: the map check of step 1 has no line for this map, so nothing is known about its server (${host}); kept on the time bar`);
    }
  }

  if (!part.bounds) notes.push(`${def.id}: no bounds in the part (${part.from}): the app will ask for tiles outside the map as well`);

  let outline: string | undefined;
  let frame: MapEntry['frame'];
  if (def.kind === 'city') {
    const agreed = `/data/tiles/outlines/${def.id}.geojson`;
    if (part.outline !== undefined && isOwn(part.outline) && disk.hasFile(part.outline)) {
      outline = part.outline;
    } else if (disk.hasFile(agreed)) {
      outline = agreed;
      if (part.outline !== undefined && part.outline !== agreed) notes.push(`${def.id}: the outline the part names (${part.outline}) is not there; the one at ${agreed} is used`);
    } else {
      notes.push(`${def.id}: no outline file at ${agreed}; the entry gets no outline, so the app cannot tell where the sheet ends`);
    }

    // an own copy has the fill around the sheet made transparent: only a map on another server needs a frame
    if (live) {
      const found = parts.frames.get(def.id);
      if (!found) {
        notes.push(`${def.id}: no frame tiles for it in the parts: around the sheet the app has nothing to cover the fill of the source with`);
      } else if (found.under !== undefined && found.under !== def.under) {
        notes.push(`${def.id}: its frame (${found.from}) was cut from ${found.under}, but rule 16 puts ${def.under} under this map; the frame is left out`);
      } else if (found.minzoom > found.maxzoom || !found.tiles.every((address) => OWN_TEMPLATE.test(address))) {
        notes.push(`${def.id}: its frame (${found.from}) is not an own copy under /data/tiles/ with zoom levels; the frame is left out`);
      } else if (!found.tiles.every((address) => disk.hasTiles(address, found.minzoom))) {
        notes.push(`${def.id}: no tiles on disk for its frame under ${ownFolder(found.tiles[0])}; the frame is left out`);
      } else {
        frame = { tiles: [...found.tiles], minzoom: found.minzoom, maxzoom: found.maxzoom, bounds: found.bounds };
        // the hole of a frame is the sheet as its outline was when the frame was cut
        if (found.outlineSha !== undefined && disk.sha256(agreed) !== found.outlineSha) {
          notes.push(`${def.id}: the outline changed or is gone since its frame tiles were cut (${found.from}), so the frame may no longer fit the sheet: cut the frames again (pipeline/tools/kadaster_tiles.py frames)`);
        }
      }
    }
  }

  return {
    ...head,
    credit,
    tiles: [...part.tiles],
    minzoom: part.minzoom,
    maxzoom: part.maxzoom,
    ...(part.bounds ? { bounds: part.bounds } : {}),
    ...(outline !== undefined ? { outline } : {}),
    ...under,
    ...(frame ? { frame } : {}),
    live,
    ok: true,
  };
}

/** Today's map has no part: the app reads its tile address from the source itself (it changes with every data release). */
function todayEntry(def: MapDef, line: CheckLine | undefined, checked: boolean, notes: string[]): MapEntry {
  const entry: MapEntry = { id: def.id, year: def.year, kind: def.kind, name: { ...def.name }, credit: asText(line?.credit) ?? def.credit, live: true, ok: true };
  if (line && !line.ok) return { ...entry, ok: false, reason: `failed the map check: ${line.note}` };
  if (!line && checked) notes.push("today: the map check of step 1 has no line for today's map; kept on the time bar with its usual credit");
  return entry;
}

function buildingsEntry(part: NonNullable<Parts['buildings']>, disk: Disk, notes: string[]): BuildingsEntry | undefined {
  const value = part.value;
  const leaveOut = (why: string): undefined => {
    notes.push(`buildings: ${why} (${part.from}); left out of maps.json`);
    return undefined;
  };
  const tiles = asTiles(value.tiles);
  if (!tiles) return leaveOut('the part names no tile address');
  const notOwn = tiles.find((address) => !OWN_TEMPLATE.test(address));
  if (notOwn !== undefined) return leaveOut(`"${notOwn}" is not an address like /data/tiles/<name>/{z}/{x}/{y}.pbf`);
  const minzoom = asZoom(value.minzoom);
  const maxzoom = asZoom(value.maxzoom);
  if (minzoom === undefined || maxzoom === undefined || minzoom > maxzoom) return leaveOut('the part gives no usable zoom levels');
  if (value.layer !== 'b') return leaveOut(`the layer is called ${JSON.stringify(value.layer)}, and the app reads the layer "b"`);
  const sheets = Array.isArray(value.sheets) ? value.sheets : [];
  if (sheets.length !== CITY_IDS.length || CITY_IDS.some((id, k) => sheets[k] !== id)) {
    return leaveOut(`the sheets are not the six city maps by year (${CITY_IDS.join(', ')})`);
  }
  const empty = tiles.find((address) => !disk.hasTiles(address, minzoom));
  if (empty !== undefined) return leaveOut(`no tiles on disk under ${ownFolder(empty)}`);

  const bounds = asBounds(value.bounds);
  if (!bounds && value.bounds !== undefined && value.bounds !== null) notes.push(`buildings: the bounds in ${part.from} are not west, south, east, north in degrees; left out`);

  // property s<k> says "inside sheet k" for the outline as it was when the tiles were made
  const made = part.outlines;
  if (!made) {
    notes.push(`buildings: the part (${part.from}) does not say which outlines its tiles were made with, so it cannot be seen whether they still fit`);
  } else {
    const changed = CITY_IDS.filter((id) => typeof made[id] !== 'string' || disk.sha256(`/data/tiles/outlines/${id}.geojson`) !== made[id]);
    if (changed.length > 0) {
      notes.push(`buildings: the outline of ${list(changed)} changed or is gone since the building tiles were made, so the sheet properties (s0 … s5) may no longer fit: run maps:buildings again`);
    }
  }
  return { tiles: [...tiles], minzoom, maxzoom, layer: 'b', sheets: [...CITY_IDS], ...(bounds ? { bounds } : {}) };
}

/**
 * maps.json from the parts, the map check report of step 1 (null: there is none) and what is on
 * disk. Always ten entries, oldest first. `notes` holds everything that was skipped, left out or
 * set right, the notes of reading the parts included.
 */
export function buildMapsFile(parts: Parts, check: { maps: CheckLine[] } | null, disk: Disk): { file: MapsFileOut; notes: string[] } {
  const notes = [...parts.notes];
  const lines = new Map<string, CheckLine>();
  if (check === null) {
    notes.push("no map check report of step 1 to read (report/maps.json, written by stage maps:check): no map is taken off for a failing server, and today's map gets its usual credit");
  } else {
    for (const line of check.maps) lines.set(line.id, line);
  }
  const checked = check !== null;
  const maps = MAP_DEFS.map((def) =>
    def.kind === 'today'
      ? todayEntry(def, lines.get(def.id), checked, notes)
      : oldMapEntry(def, parts, lines.get(CHECK_IDS[def.id] ?? def.id), checked, disk, notes),
  );

  // a city map whose Kadaster map is missing still shows; outside its sheet there is then only today's map
  const byId = new Map(maps.map((m) => [m.id, m]));
  for (const below of MAP_DEFS.filter((d) => d.kind === 'kadaster')) {
    if (byId.get(below.id)?.ok) continue;
    const above = maps.filter((m) => m.ok && m.under === below.id).map((m) => m.id);
    if (above.length > 0) notes.push(`${below.id} is not on the time bar, and it is the map under ${list(above)}: outside ${above.length > 1 ? 'those sheets' : 'that sheet'} only today's map shows`);
  }

  const buildings = parts.buildings ? buildingsEntry(parts.buildings, disk, notes) : undefined;
  return { file: buildings ? { maps, buildings } : { maps }, notes };
}

// ---------------------------------------------------------------------------------------------
// The stage

/** The files under `<outDir>`, which the app serves as `/data/`. */
function diskOf(outDir: string): Disk {
  /** The path of a `/data/...` address, or undefined for anything that is not a plain path below it. */
  const pathOf = (url: string): string | undefined => {
    if (!url.startsWith('/data/')) return undefined;
    const steps = url.slice('/data/'.length).split('/');
    if (steps.some((step) => step === '' || step === '.' || step === '..' || step.includes('\\'))) return undefined;
    return join(outDir, ...steps);
  };
  return {
    hasTiles(template, zoom) {
      const match = OWN_TEMPLATE.exec(template);
      const folder = match ? pathOf(match[1] + String(zoom)) : undefined;
      if (!match || folder === undefined) return false;
      try {
        // <zoom>/<x>/<y>.<ext>: one tile is enough
        for (const column of readdirSync(folder, { withFileTypes: true })) {
          if (!column.isDirectory()) continue;
          for (const tile of readdirSync(join(folder, column.name), { withFileTypes: true })) {
            if (tile.isFile() && tile.name.endsWith(match[2])) return true;
          }
        }
      } catch {
        // no such folder
      }
      return false;
    },
    hasFile(url) {
      const path = pathOf(url);
      try {
        return path !== undefined && statSync(path).isFile();
      } catch {
        return false;
      }
    },
    sha256(url) {
      const path = pathOf(url);
      try {
        return path === undefined ? undefined : createHash('sha256').update(readFileSync(path)).digest('hex');
      } catch {
        return undefined;
      }
    },
  };
}

/** The part files of a folder by name, with their text. A file that cannot be opened counts as unreadable text. */
function readPartFiles(dir: string): { name: string; text: string }[] {
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return []; // no stage has left a part yet
  }
  return names.map((name) => {
    try {
      return { name, text: readFileSync(join(dir, name), 'utf8') };
    } catch {
      return { name, text: '' };
    }
  });
}

/** The lines of the map check report, or null when there is no report that can be read. */
function readCheck(path: string): { maps: CheckLine[] } | null {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (!isRecord(doc) || !Array.isArray(doc.maps)) return null;
  const maps: CheckLine[] = [];
  for (const raw of doc.maps) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.ok !== 'boolean') continue;
    const line: CheckLine = { id: raw.id, ok: raw.ok, note: asText(raw.note) ?? 'no note in the report' };
    const credit = asText(raw.credit);
    if (credit !== undefined) line.credit = credit;
    const host = asText(raw.host);
    if (host !== undefined) line.host = host.toLowerCase();
    maps.push(line);
  }
  return { maps };
}

export interface ConfigOpts {
  /** The folder the app serves as `/data/`. Default data/out. */
  outDir?: string;
  log?: (line: string) => void;
}

export interface ConfigResult {
  file: MapsFileOut;
  notes: string[];
  /** Where maps.json was written. */
  path: string;
  /** The part files that were there, by name. */
  partsRead: string[];
}

/** The part files the three map stages leave; any other `*.json` in the folder is read as well. */
const EXPECTED_PARTS = ['buildings.json', 'city.json', 'kadaster.json'];

/** Reads the parts and the map check report under `outDir`, and writes `<outDir>/maps.json`. */
export async function runConfig(opts: ConfigOpts = {}): Promise<ConfigResult> {
  const outDir = opts.outDir ?? OUT;
  const log = opts.log ?? (() => {});
  const partsDir = join(outDir, 'tiles', 'parts');
  const partFiles = readPartFiles(partsDir);
  const partsRead = partFiles.map((file) => file.name);
  const missing = EXPECTED_PARTS.filter((name) => !partsRead.includes(name));
  log(partsRead.length > 0 ? `parts read from ${partsDir}: ${partsRead.join(', ')}` : `no part files in ${partsDir}`);
  if (missing.length > 0) log(`parts not there yet: ${missing.join(', ')}`);

  const { file, notes } = buildMapsFile(collectParts(partFiles), readCheck(join(outDir, 'report', 'maps.json')), diskOf(outDir));
  for (const note of notes) log(`note: ${note}`);
  for (const map of file.maps) {
    log(
      map.ok
        ? `on   ${map.id}: ${map.tiles ? `${map.live ? 'tiles on the server of the source' : 'own copy'}, zoom ${map.minzoom} to ${map.maxzoom}${map.frame ? ', with frame' : ''}` : 'read by the app from its source'}`
        : `off  ${map.id}: ${map.reason}`,
    );
  }
  log(file.buildings ? `buildings: zoom ${file.buildings.minzoom} to ${file.buildings.maxzoom}` : 'buildings: none');

  const path = join(outDir, 'maps.json');
  await writeFileAtomic(path, JSON.stringify(file, null, 2) + '\n');
  log(`written: ${path}`);
  return { file, notes, path, partsRead };
}

export const stages: Record<string, (args: string[]) => Promise<void>> = {
  /** `maps:config`: writes data/out/maps.json and prints it. What was read and every note go to the error stream. */
  'maps:config': async (args) => {
    if (args.length > 0) throw new Error(`maps:config takes no arguments (got: ${args.join(' ')})`);
    const result = await runConfig({ log: (line) => process.stderr.write(`[maps:config] ${line}\n`) });
    process.stdout.write(readFileSync(result.path, 'utf8'));
  },
};
