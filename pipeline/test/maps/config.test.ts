import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MapEntry, MapsFile } from '../../../shared/maps-config.ts';
import { SHEET_IDS } from '../../src/maps/buildings-tiles.ts';
import { MAP_DEFS, NOT_MADE_YET, buildMapsFile, collectParts, runConfig, stages, type Disk } from '../../src/maps/config.ts';

type Bounds = [number, number, number, number];

const ATM = 'https://images.huygens.knaw.nl/webmapper/maps';
const CITY_IDS = ['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909', 'pw-1943', 'pw-1985'] as const;
const ALL_IDS = ['berckenrode-1625', 'debroen-1724', 'kadaster-1815', 'kadaster-1850', 'loman-1876', 'pw-1909', 'pw-1943', 'kadaster-1965', 'pw-1985', 'today'];
const BOUNDS: Bounds = [4.84, 52.33, 4.97, 52.42];

/** A city entry as stage maps:mirror leaves it: an own copy. */
function ownCity(id: string, year: number, under: string): Record<string, unknown> {
  return {
    id, year, kind: 'city', name: { nl: `kaart van ${year}`, en: `map of ${year}` }, credit: 'Amsterdam Time Machine / Webmapper / CLARIAH',
    tiles: [`/data/tiles/${id}/{z}/{x}/{y}.webp`], minzoom: 11, maxzoom: 17, bounds: BOUNDS, outline: `/data/tiles/outlines/${id}.geojson`, under, live: false, ok: true,
  };
}

/** A city entry whose tiles stay on the server of the source. */
function liveCity(id: string, year: number, under: string, maxzoom: number): Record<string, unknown> {
  return {
    id, year, kind: 'city', name: { nl: `kaart van ${year}`, en: `map of ${year}` }, credit: 'Amsterdam Time Machine / Webmapper / CLARIAH',
    tiles: [`${ATM}/${id}/{z}/{x}/{y}.png`], minzoom: 12, maxzoom, bounds: BOUNDS, outline: `/data/tiles/outlines/${id}.geojson`, under, live: true, ok: true,
  };
}

function kadasterEntry(year: number): Record<string, unknown> {
  return {
    id: `kadaster-${year}`, year, kind: 'kadaster', name: { nl: `kaart van ${year}`, en: `map of ${year}` }, credit: 'Kadaster',
    tiles: [`/data/tiles/kadaster-${year}/{z}/{x}/{y}.webp`], minzoom: 10, maxzoom: 15, bounds: [4.7254, 52.2702, 5.0942, 52.4424], live: false, ok: true,
  };
}

function frame(city: string, under: string): Record<string, unknown> {
  return { tiles: [`/data/tiles/frame-${city}/{z}/{x}/{y}.webp`], minzoom: 12, maxzoom: 15, bounds: BOUNDS, under };
}

const cityPart = {
  maps: [
    ownCity('berckenrode-1625', 1625, 'kadaster-1815'),
    ownCity('debroen-1724', 1724, 'kadaster-1815'),
    ownCity('loman-1876', 1876, 'kadaster-1850'),
    ownCity('pw-1909', 1909, 'kadaster-1850'),
    liveCity('pw-1943', 1943, 'kadaster-1850', 17),
    liveCity('pw-1985', 1985, 'kadaster-1965', 20),
  ],
};
const kadasterPart = {
  maps: [kadasterEntry(1815), kadasterEntry(1850), kadasterEntry(1965)],
  frames: { 'pw-1943': frame('pw-1943', 'kadaster-1850'), 'pw-1985': frame('pw-1985', 'kadaster-1965') },
};
const buildingsPart = {
  buildings: {
    tiles: ['/data/tiles/buildings/{z}/{x}/{y}.pbf'], minzoom: 10, maxzoom: 15, layer: 'b', sheets: [...CITY_IDS], bounds: [4.7314, 52.2785, 5.1018, 52.4305],
  },
  outlines: Object.fromEntries(CITY_IDS.map((id) => [id, `hash of ${id}`])),
};

function files(parts: Record<string, unknown>): { name: string; text: string }[] {
  return Object.entries(parts).map(([name, value]) => ({ name, text: typeof value === 'string' ? value : JSON.stringify(value) }));
}

/** Everything is on disk, and the outlines are the ones the building tiles were made with. */
const fullDisk: Disk = {
  hasTiles: () => true,
  hasFile: () => true,
  sha256: (url) => `hash of ${url.replace(/^.*\/([^/]+)\.geojson$/, '$1')}`,
};

/** A map check report with only the fields the stage reads. */
function check(overrides: Record<string, { ok: boolean; note?: string; credit?: string }> = {}): { maps: { id: string; ok: boolean; note: string; credit?: string; host?: string }[] } {
  const ids = ['berckenrode', 'debroen', 'kadaster-1815', 'kadaster-1850', 'loman', 'pw-1909', 'kadaster-1909', 'pw-1943', 'kadaster-1965', 'pw-1985', 'today'];
  return {
    maps: ids.map((id) => ({
      id,
      ok: overrides[id]?.ok ?? true,
      note: overrides[id]?.note ?? '3 tiles at Dam square load',
      credit: overrides[id]?.credit ?? (id === 'today' ? 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap' : 'a credit of the check'),
    })),
  };
}

function byId(file: MapsFile): Record<string, MapEntry> {
  return Object.fromEntries(file.maps.map((m) => [m.id, m]));
}

describe('the ten maps', () => {
  it('are fixed: oldest first, today last, with the pairs of rule 16', () => {
    expect(MAP_DEFS.map((d) => d.id)).toEqual(ALL_IDS);
    expect(MAP_DEFS.map((d) => d.year)).toEqual([1625, 1724, 1815, 1850, 1876, 1909, 1943, 1965, 1985, 2000]);
    expect(MAP_DEFS.map((d) => d.kind)).toEqual(['city', 'city', 'kadaster', 'kadaster', 'city', 'city', 'city', 'kadaster', 'city', 'today']);
    expect(Object.fromEntries(MAP_DEFS.filter((d) => d.under).map((d) => [d.id, d.under]))).toEqual({
      'berckenrode-1625': 'kadaster-1815',
      'debroen-1724': 'kadaster-1815',
      'loman-1876': 'kadaster-1850',
      'pw-1909': 'kadaster-1850',
      'pw-1943': 'kadaster-1850',
      'pw-1985': 'kadaster-1965',
    });
    expect(MAP_DEFS.find((d) => d.id === 'pw-1909')?.name).toEqual({ nl: 'kaart van 1909', en: 'map of 1909' });
    expect(MAP_DEFS.at(-1)?.name).toEqual({ nl: 'kaart van nu', en: "today's map" });
  });

  it('have the six city maps in the order the building tiles number their sheets (s0 … s5)', () => {
    expect(MAP_DEFS.filter((d) => d.kind === 'city').map((d) => d.id)).toEqual([...SHEET_IDS]);
  });
});

describe('maps.json from the parts', () => {
  it('gives ten entries, oldest first, when every part is there', () => {
    const { file, notes } = buildMapsFile(collectParts(files({ 'buildings.json': buildingsPart, 'city.json': cityPart, 'kadaster.json': kadasterPart })), check(), fullDisk);
    expect(file.maps.map((m) => m.id)).toEqual(ALL_IDS);
    expect(file.maps.map((m) => m.year)).toEqual([1625, 1724, 1815, 1850, 1876, 1909, 1943, 1965, 1985, 2000]);
    expect(file.maps.every((m) => m.ok)).toBe(true);
    expect(file.maps.every((m) => m.reason === undefined)).toBe(true);
    expect(notes).toEqual([]);

    const maps = byId(file);
    expect(maps['pw-1909']).toEqual({
      id: 'pw-1909', year: 1909, kind: 'city', name: { nl: 'kaart van 1909', en: 'map of 1909' }, credit: 'Amsterdam Time Machine / Webmapper / CLARIAH',
      tiles: ['/data/tiles/pw-1909/{z}/{x}/{y}.webp'], minzoom: 11, maxzoom: 17, bounds: BOUNDS, outline: '/data/tiles/outlines/pw-1909.geojson', under: 'kadaster-1850', live: false, ok: true,
    });
    expect(Object.keys(maps['pw-1909'])).toEqual(['id', 'year', 'kind', 'name', 'credit', 'tiles', 'minzoom', 'maxzoom', 'bounds', 'outline', 'under', 'live', 'ok']);
    expect(maps['kadaster-1850']).toEqual({
      id: 'kadaster-1850', year: 1850, kind: 'kadaster', name: { nl: 'kaart van 1850', en: 'map of 1850' }, credit: 'Kadaster',
      tiles: ['/data/tiles/kadaster-1850/{z}/{x}/{y}.webp'], minzoom: 10, maxzoom: 15, bounds: [4.7254, 52.2702, 5.0942, 52.4424], live: false, ok: true,
    });
    expect(maps['pw-1943']).toMatchObject({ tiles: [`${ATM}/pw-1943/{z}/{x}/{y}.png`], minzoom: 12, maxzoom: 17, live: true, ok: true });
    expect(maps.today).toEqual({
      id: 'today', year: 2000, kind: 'today', name: { nl: 'kaart van nu', en: "today's map" }, credit: 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap', live: true, ok: true,
    });
    expect(file.buildings).toEqual(buildingsPart.buildings);
    expect(Object.keys(file)).toEqual(['maps', 'buildings']);
  });

  it('sets ok to false with the reason "tiles not made yet" for a map without a part', () => {
    expect(NOT_MADE_YET).toBe('tiles not made yet');
    const { file } = buildMapsFile(collectParts(files({ 'city.json': cityPart })), check(), fullDisk);
    expect(file.maps.map((m) => m.id)).toEqual(ALL_IDS);
    const maps = byId(file);
    for (const id of ['kadaster-1815', 'kadaster-1850', 'kadaster-1965']) {
      expect(maps[id]).toEqual({ id, year: Number(id.slice(-4)), kind: 'kadaster', name: { nl: `kaart van ${id.slice(-4)}`, en: `map of ${id.slice(-4)}` }, credit: 'Kadaster', live: false, ok: false, reason: 'tiles not made yet' });
    }
    for (const id of CITY_IDS) expect(maps[id].ok).toBe(true);
    expect(maps['pw-1943'].frame).toBeUndefined();
    expect(file.buildings).toBeUndefined();
    expect(Object.keys(file)).toEqual(['maps']);
  });

  it('still gives ten entries when no part is there at all: only today is ok', () => {
    const { file } = buildMapsFile(collectParts([]), check(), fullDisk);
    expect(file.maps.map((m) => m.id)).toEqual(ALL_IDS);
    expect(file.maps.filter((m) => m.ok).map((m) => m.id)).toEqual(['today']);
    for (const m of file.maps.slice(0, 9)) expect(m.reason).toBe('tiles not made yet');
    const maps = byId(file);
    // what is known without a part: the pairs, the credit, and which maps stay on the server of the source (rule 19)
    expect(maps['berckenrode-1625']).toEqual({
      id: 'berckenrode-1625', year: 1625, kind: 'city', name: { nl: 'kaart van 1625', en: 'map of 1625' }, credit: 'Amsterdam Time Machine / Webmapper / CLARIAH',
      under: 'kadaster-1815', live: false, ok: false, reason: 'tiles not made yet',
    });
    expect(maps['pw-1943'].live).toBe(true);
    expect(maps['pw-1985'].live).toBe(true);
    expect(file.buildings).toBeUndefined();
  });

  it('keeps the pairs of rule 16, whatever a part says', () => {
    // every city map with the wrong map under it, the first with none
    const wrong = { maps: cityPart.maps.map((m, k): Record<string, unknown> => ({ ...m, under: k === 0 ? undefined : 'kadaster-1965' })) };
    const { file, notes } = buildMapsFile(collectParts(files({ 'city.json': wrong, 'kadaster.json': kadasterPart })), check(), fullDisk);
    expect(file.maps.map((m) => [m.id, m.under])).toEqual([
      ['berckenrode-1625', 'kadaster-1815'],
      ['debroen-1724', 'kadaster-1815'],
      ['kadaster-1815', undefined],
      ['kadaster-1850', undefined],
      ['loman-1876', 'kadaster-1850'],
      ['pw-1909', 'kadaster-1850'],
      ['pw-1943', 'kadaster-1850'],
      ['kadaster-1965', undefined],
      ['pw-1985', 'kadaster-1965'],
      ['today', undefined],
    ]);
    expect(notes.some((n) => n.includes('pw-1909') && n.includes('kadaster-1850'))).toBe(true);
    // name, year and kind are the fixed ones too
    const odd = { maps: [{ ...cityPart.maps[3], year: 1910, kind: 'kadaster', name: { nl: 'x', en: 'y' } }] };
    const again = byId(buildMapsFile(collectParts(files({ 'city.json': odd })), check(), fullDisk).file);
    expect(again['pw-1909']).toMatchObject({ year: 1909, kind: 'city', name: { nl: 'kaart van 1909', en: 'map of 1909' }, ok: true });
  });

  it('gives a city map on the server of its source the frame of the map under it, and an own copy none', () => {
    const { file } = buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': kadasterPart })), check(), fullDisk);
    const maps = byId(file);
    expect(maps['pw-1943'].frame).toEqual({ tiles: ['/data/tiles/frame-pw-1943/{z}/{x}/{y}.webp'], minzoom: 12, maxzoom: 15, bounds: BOUNDS });
    expect(maps['pw-1985'].frame).toEqual({ tiles: ['/data/tiles/frame-pw-1985/{z}/{x}/{y}.webp'], minzoom: 12, maxzoom: 15, bounds: BOUNDS });
    expect(Object.keys(maps['pw-1943'])).toEqual(['id', 'year', 'kind', 'name', 'credit', 'tiles', 'minzoom', 'maxzoom', 'bounds', 'outline', 'under', 'frame', 'live', 'ok']);
    for (const id of ['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909']) expect(maps[id].frame).toBeUndefined();

    // an own copy has its fill made transparent: a frame for it is not used
    const own = { maps: [...cityPart.maps.slice(0, 4), ownCity('pw-1943', 1943, 'kadaster-1850'), cityPart.maps[5]] };
    const copied = byId(buildMapsFile(collectParts(files({ 'city.json': own, 'kadaster.json': kadasterPart })), check(), fullDisk).file);
    expect(copied['pw-1943'].frame).toBeUndefined();
    expect(copied['pw-1985'].frame).toBeDefined();

    // a frame made for another map under it, or without its tiles on disk, is left out and said
    const swapped = { ...kadasterPart, frames: { 'pw-1943': frame('pw-1943', 'kadaster-1965'), 'pw-1985': frame('pw-1985', 'kadaster-1965') } };
    const result = buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': swapped })), check(), fullDisk);
    expect(byId(result.file)['pw-1943'].frame).toBeUndefined();
    expect(byId(result.file)['pw-1943'].ok).toBe(true);
    expect(result.notes.some((n) => n.includes('pw-1943') && n.includes('frame'))).toBe(true);
    const noFrameTiles: Disk = { ...fullDisk, hasTiles: (template) => !template.includes('frame-pw-1985') };
    const missing = buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': kadasterPart })), check(), noFrameTiles);
    expect(byId(missing.file)['pw-1985'].frame).toBeUndefined();
    expect(byId(missing.file)['pw-1943'].frame).toBeDefined();
    expect(missing.notes.some((n) => n.includes('pw-1985') && n.includes('frame'))).toBe(true);
  });

  it('says so when the outline of a sheet changed after its frame was cut', () => {
    // the Kadaster tool notes, next to its frames, the hash of the outline file each one was cut with
    const cutWith = { ...kadasterPart, outlines: { 'pw-1943': 'hash of pw-1943', 'pw-1985': 'hash of an older outline' } };
    const { file, notes } = buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': cutWith })), check(), fullDisk);
    // the frame stays: it is said, not hidden
    expect(byId(file)['pw-1985'].frame).toEqual({ tiles: ['/data/tiles/frame-pw-1985/{z}/{x}/{y}.webp'], minzoom: 12, maxzoom: 15, bounds: BOUNDS });
    expect(byId(file)['pw-1943'].frame).toBeDefined();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('pw-1985');
    expect(notes[0]).toContain('frame');
    expect(notes[0]).toContain('outline');

    // the outline file is gone: the same note
    const gone: Disk = { ...fullDisk, hasFile: (url) => !url.includes('outlines/pw-1943'), sha256: (url) => (url.includes('pw-1943') ? undefined : fullDisk.sha256(url)) };
    const same = { ...kadasterPart, outlines: { 'pw-1943': 'hash of pw-1943', 'pw-1985': 'hash of pw-1985' } };
    const without = buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': same })), check(), gone);
    expect(without.notes.some((n) => n.includes('pw-1943') && n.includes('frame') && n.includes('changed or is gone'))).toBe(true);
    expect(without.notes.some((n) => n.includes('pw-1985') && n.includes('frame'))).toBe(false);

    // a part that does not say which outline a frame was cut with: nothing to compare, no note
    expect(buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': kadasterPart })), check(), fullDisk).notes).toEqual([]);
    // an own copy uses no frame, so a changed outline is nothing to say about it
    const own = { maps: [...cityPart.maps.slice(0, 5), ownCity('pw-1985', 1985, 'kadaster-1965')] };
    expect(buildMapsFile(collectParts(files({ 'city.json': own, 'kadaster.json': cutWith })), check(), fullDisk).notes).toEqual([]);
  });

  it('takes a frame that a city entry carries itself, or a list of frames', () => {
    const inside = { maps: cityPart.maps.map((m) => (m.id === 'pw-1943' ? { ...m, frame: frame('pw-1943', 'kadaster-1850') } : m)) };
    const a = byId(buildMapsFile(collectParts(files({ 'city.json': inside, 'kadaster.json': { maps: kadasterPart.maps } })), check(), fullDisk).file);
    expect(a['pw-1943'].frame).toEqual({ tiles: ['/data/tiles/frame-pw-1943/{z}/{x}/{y}.webp'], minzoom: 12, maxzoom: 15, bounds: BOUNDS });
    const listed = { maps: kadasterPart.maps, frames: [{ id: 'pw-1985', ...frame('pw-1985', 'kadaster-1965') }] };
    const b = byId(buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': listed })), check(), fullDisk).file);
    expect(b['pw-1985'].frame).toEqual({ tiles: ['/data/tiles/frame-pw-1985/{z}/{x}/{y}.webp'], minzoom: 12, maxzoom: 15, bounds: BOUNDS });
  });

  it('keeps a map out that its own stage could not make, with the reason of that stage', () => {
    const failed = { maps: [{ id: 'kadaster-1815', year: 1815, kind: 'kadaster', name: { nl: 'kaart van 1815', en: 'map of 1815' }, credit: 'Kadaster', live: false, ok: false, reason: 'Requested Service not available.' }, kadasterEntry(1850)] };
    const maps = byId(buildMapsFile(collectParts(files({ 'kadaster.json': failed })), check(), fullDisk).file);
    expect(maps['kadaster-1815']).toMatchObject({ ok: false, reason: 'Requested Service not available.' });
    expect(maps['kadaster-1815'].tiles).toBeUndefined();
    expect(maps['kadaster-1850'].ok).toBe(true);
    expect(maps['kadaster-1965']).toMatchObject({ ok: false, reason: 'tiles not made yet' });
  });

  it('sets ok to false for a map without usable tiles: no address, no zooms, or nothing on disk', () => {
    const noAddress = { ...kadasterEntry(1815), tiles: [] };
    const noZooms = { ...kadasterEntry(1850), minzoom: undefined };
    const upsideDown = { ...kadasterEntry(1965), minzoom: 15, maxzoom: 10 };
    const a = byId(buildMapsFile(collectParts(files({ 'kadaster.json': { maps: [noAddress, noZooms, upsideDown] } })), check(), fullDisk).file);
    for (const id of ['kadaster-1815', 'kadaster-1850', 'kadaster-1965']) {
      expect(a[id].ok, id).toBe(false);
      expect(a[id].reason, id).toMatch(/^no usable tiles/);
    }

    const emptyDisk: Disk = { ...fullDisk, hasTiles: (template) => !template.includes('loman-1876') };
    const b = byId(buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': kadasterPart })), check(), emptyDisk).file);
    expect(b['loman-1876']).toMatchObject({ ok: false, reason: 'no usable tiles: none on disk under /data/tiles/loman-1876/' });
    expect(b['pw-1909'].ok).toBe(true);
    // tiles on another server are not looked for on disk
    const nothing: Disk = { ...fullDisk, hasTiles: () => false };
    const c = byId(buildMapsFile(collectParts(files({ 'city.json': cityPart })), check(), nothing).file);
    expect(c['pw-1943'].ok).toBe(true);
    expect(c['pw-1909'].ok).toBe(false);
  });

  it('reads "live" from the tile address, not from what the part says', () => {
    const odd = { maps: [{ ...ownCity('pw-1909', 1909, 'kadaster-1850'), live: true }, { ...liveCity('pw-1985', 1985, 'kadaster-1965', 20), live: false }] };
    const { file, notes } = buildMapsFile(collectParts(files({ 'city.json': odd })), check(), fullDisk);
    expect(byId(file)['pw-1909'].live).toBe(false);
    expect(byId(file)['pw-1985'].live).toBe(true);
    expect(notes.filter((n) => n.includes('live'))).toHaveLength(2);
  });

  it('leaves the outline out when its file is not there', () => {
    const noOutline: Disk = { ...fullDisk, hasFile: (url) => !url.includes('pw-1909') };
    const { file, notes } = buildMapsFile(collectParts(files({ 'city.json': cityPart })), check(), noOutline);
    expect(byId(file)['pw-1909'].outline).toBeUndefined();
    expect(byId(file)['pw-1909'].ok).toBe(true);
    expect(byId(file)['loman-1876'].outline).toBe('/data/tiles/outlines/loman-1876.geojson');
    expect(notes.some((n) => n.includes('pw-1909') && n.includes('outline'))).toBe(true);
    // a part that names no outline gets the agreed address when the file is there
    const silent = { maps: cityPart.maps.map((m) => ({ ...m, outline: undefined })) };
    expect(byId(buildMapsFile(collectParts(files({ 'city.json': silent })), check(), fullDisk).file)['pw-1943'].outline).toBe('/data/tiles/outlines/pw-1943.geojson');
  });
});

describe('the map check of step 1', () => {
  const parts = (): ReturnType<typeof collectParts> => collectParts(files({ 'city.json': cityPart, 'kadaster.json': kadasterPart }));

  it('takes a map off the time bar when its tiles come from a server that failed the check', () => {
    const report = check({ 'pw-1943': { ok: false, note: 'z14 8414/5384: HTTP 503' }, 'pw-1909': { ok: false, note: 'no answer' }, 'kadaster-1850': { ok: false, note: 'no answer' } });
    const maps = byId(buildMapsFile(parts(), report, fullDisk).file);
    expect(maps['pw-1943']).toMatchObject({ ok: false, reason: 'its server failed the map check: z14 8414/5384: HTTP 503' });
    // own copies do not depend on the server they were copied from
    expect(maps['pw-1909'].ok).toBe(true);
    expect(maps['kadaster-1850'].ok).toBe(true);
    expect(maps['pw-1985'].ok).toBe(true);
  });

  it('does not take a map off for a server its tiles do not come from', () => {
    const report = check({ 'pw-1943': { ok: false, note: 'no answer' } });
    report.maps = report.maps.map((line) => (line.id === 'pw-1943' ? { ...line, host: 'images.example.org' } : line));
    const elsewhere = buildMapsFile(parts(), report, fullDisk);
    expect(byId(elsewhere.file)['pw-1943'].ok).toBe(true);
    expect(elsewhere.notes.some((n) => n.includes('pw-1943') && n.includes('images.example.org'))).toBe(true);
    // the same server: off
    report.maps = report.maps.map((line) => (line.id === 'pw-1943' ? { ...line, host: 'images.huygens.knaw.nl' } : line));
    expect(byId(buildMapsFile(parts(), report, fullDisk).file)['pw-1943'].ok).toBe(false);
  });

  it('says so when the map under a city map is not there', () => {
    const { file, notes } = buildMapsFile(collectParts(files({ 'city.json': cityPart, 'kadaster.json': { maps: [kadasterEntry(1850), kadasterEntry(1965)] } })), check(), fullDisk);
    expect(byId(file)['berckenrode-1625']).toMatchObject({ ok: true, under: 'kadaster-1815' });
    const said = notes.filter((n) => n.includes('kadaster-1815'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('berckenrode-1625');
    expect(said[0]).toContain('debroen-1724');
    expect(notes.some((n) => n.includes('kadaster-1850'))).toBe(false);
  });

  it('gives today its credit, and takes today off when it failed', () => {
    const fine = byId(buildMapsFile(parts(), check({ today: { ok: true, credit: 'A credit © of today' } }), fullDisk).file);
    expect(fine.today).toMatchObject({ credit: 'A credit © of today', ok: true, live: true });
    expect(fine.today.tiles).toBeUndefined(); // its tile address changes with every data release: the app reads it from the source itself
    const failed = byId(buildMapsFile(parts(), check({ today: { ok: false, note: 'style: HTTP 500' } }), fullDisk).file);
    expect(failed.today).toMatchObject({ ok: false, reason: 'failed the map check: style: HTTP 500' });
  });

  it('is not needed: without a report nothing is taken off, and a note says so', () => {
    const { file, notes } = buildMapsFile(parts(), null, fullDisk);
    expect(file.maps.every((m) => m.ok)).toBe(true);
    expect(byId(file).today.credit).toBe('OpenFreeMap © OpenMapTiles Data from OpenStreetMap');
    expect(notes.some((n) => n.includes('map check'))).toBe(true);
  });
});

describe('the buildings', () => {
  const all = { 'buildings.json': buildingsPart, 'city.json': cityPart, 'kadaster.json': kadasterPart };

  it('are left out when their tiles are not on disk or the part is not a buildings object', () => {
    const noTiles: Disk = { ...fullDisk, hasTiles: (template) => !template.includes('/buildings/') };
    const a = buildMapsFile(collectParts(files(all)), check(), noTiles);
    expect(a.file.buildings).toBeUndefined();
    expect(a.notes.some((n) => n.includes('buildings'))).toBe(true);

    for (const broken of [
      { ...buildingsPart.buildings, layer: 'buildings' },
      { ...buildingsPart.buildings, tiles: [] },
      { ...buildingsPart.buildings, sheets: ['pw-1909'] },
      { ...buildingsPart.buildings, sheets: [...CITY_IDS.slice(0, 5), 'today'] },
      { ...buildingsPart.buildings, minzoom: '10' },
    ]) {
      const b = buildMapsFile(collectParts(files({ ...all, 'buildings.json': { buildings: broken } })), check(), fullDisk);
      expect(b.file.buildings, JSON.stringify(broken)).toBeUndefined();
      expect(b.notes.some((n) => n.includes('buildings'))).toBe(true);
    }
  });

  it('come with a note when an outline changed after the building tiles were made', () => {
    const changed: Disk = { ...fullDisk, sha256: (url) => (url.includes('pw-1943') ? 'another hash' : fullDisk.sha256(url)) };
    const { file, notes } = buildMapsFile(collectParts(files(all)), check(), changed);
    expect(file.buildings).toEqual(buildingsPart.buildings);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('pw-1943');
    expect(notes[0]).toContain('maps:buildings');
  });

  it('keep the box of their tiles, and nothing else that is not agreed', () => {
    const extra = { buildings: { ...buildingsPart.buildings, secret: 1 } };
    const { file } = buildMapsFile(collectParts(files({ ...all, 'buildings.json': extra })), check(), fullDisk);
    expect(Object.keys(file.buildings ?? {})).toEqual(['tiles', 'minzoom', 'maxzoom', 'layer', 'sheets', 'bounds']);
    const noBox = { buildings: { ...buildingsPart.buildings, bounds: undefined } };
    expect(Object.keys(buildMapsFile(collectParts(files({ ...all, 'buildings.json': noBox })), check(), fullDisk).file.buildings ?? {})).toEqual(['tiles', 'minzoom', 'maxzoom', 'layer', 'sheets']);
  });
});

describe('reading the part files', () => {
  it('goes on with the other parts when one cannot be read', () => {
    const parts = collectParts(files({ 'buildings.json': '{"buildings": {"til', 'city.json': cityPart, 'kadaster.json': '[1, 2' }));
    expect([...parts.maps.keys()]).toEqual([...CITY_IDS]);
    expect(parts.buildings).toBeUndefined();
    expect(parts.notes).toHaveLength(2);
    expect(parts.notes[0]).toContain('buildings.json');
    expect(parts.notes[1]).toContain('kadaster.json');
  });

  it('takes a bare list of entries, and skips what is not one of the nine maps', () => {
    const parts = collectParts(files({ 'city.json': [cityPart.maps[0], { id: 'kadaster-1909', ok: true }, { id: 'today', ok: true }, 'text', null, { year: 1625 }] }));
    expect([...parts.maps.keys()]).toEqual(['berckenrode-1625']);
    expect(parts.notes).toHaveLength(5);
    expect(parts.notes.join('\n')).toContain('kadaster-1909');
  });

  it('prefers, of two entries for one map, the own copy over the live one and a usable one over a failed one', () => {
    const live = { maps: [liveCity('pw-1909', 1909, 'kadaster-1850', 20)] };
    const own = { maps: [ownCity('pw-1909', 1909, 'kadaster-1850')] };
    const failed = { maps: [{ id: 'pw-1909', ok: false, reason: 'no answer' }] };
    for (const order of [{ 'a.json': live, 'b.json': own, 'c.json': failed }, { 'a.json': failed, 'b.json': own, 'c.json': live }, { 'a.json': own, 'b.json': failed, 'c.json': live }]) {
      const parts = collectParts(files(order));
      expect(parts.maps.get('pw-1909')?.tiles).toEqual(['/data/tiles/pw-1909/{z}/{x}/{y}.webp']);
      expect(parts.notes).toHaveLength(2);
    }
    expect(collectParts(files({ 'a.json': failed, 'b.json': live })).maps.get('pw-1909')?.ok).toBe(true);
  });
});

describe('stage maps:config', () => {
  let dir: string;
  let outDir: string;
  const lines: string[] = [];
  const log = (line: string): void => {
    lines.push(line);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'maps-config-'));
    outDir = join(dir, 'out');
    lines.length = 0;
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function put(path: string, content: string | object): void {
    const full = join(outDir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }

  /** Hand-made parts with the files they speak of. */
  function putEverything(): void {
    const outlines: Record<string, string> = {};
    for (const id of CITY_IDS) {
      const text = JSON.stringify({ type: 'Feature', properties: { id }, geometry: { type: 'Polygon', coordinates: [[[4.8, 52.3], [4.9, 52.3], [4.9, 52.4], [4.8, 52.3]]] } });
      put(`tiles/outlines/${id}.geojson`, text);
      outlines[id] = createHash('sha256').update(text).digest('hex');
    }
    put('tiles/parts/city.json', cityPart);
    put('tiles/parts/kadaster.json', kadasterPart);
    put('tiles/parts/buildings.json', { ...buildingsPart, outlines });
    for (const id of ['berckenrode-1625', 'debroen-1724', 'loman-1876', 'pw-1909']) put(`tiles/${id}/11/1051/673.webp`, 'tile');
    for (const year of [1815, 1850, 1965]) put(`tiles/kadaster-${year}/10/525/336.webp`, 'tile');
    for (const id of ['pw-1943', 'pw-1985']) put(`tiles/frame-${id}/12/2103/1346.webp`, 'tile');
    put('tiles/buildings/10/525/336.pbf', 'tile');
    put('report/maps.json', check());
  }

  it('is offered under that name', () => {
    expect(Object.keys(stages)).toEqual(['maps:config']);
  });

  it('writes maps.json from the parts on disk', async () => {
    putEverything();
    const result = await runConfig({ outDir, log });
    expect(result.path).toBe(join(outDir, 'maps.json'));
    const text = readFileSync(join(outDir, 'maps.json'), 'utf8');
    expect(text.endsWith('}\n')).toBe(true);
    const file = JSON.parse(text) as MapsFile;
    expect(file).toEqual(result.file);
    expect(file.maps.map((m) => m.id)).toEqual(ALL_IDS);
    expect(file.maps.every((m) => m.ok)).toBe(true);
    expect(byId(file)['pw-1943'].frame?.tiles).toEqual(['/data/tiles/frame-pw-1943/{z}/{x}/{y}.webp']);
    expect(file.buildings?.sheets).toEqual([...CITY_IDS]);
    expect(result.notes).toEqual([]);
    expect(result.partsRead).toEqual(['buildings.json', 'city.json', 'kadaster.json']);

    // a second run: the same bytes
    await runConfig({ outDir, log });
    expect(readFileSync(join(outDir, 'maps.json'), 'utf8')).toBe(text);
    expect(existsSync(join(outDir, 'maps.json.tmp'))).toBe(false);
  });

  it('looks on disk: a map whose tiles are gone is not ok, a changed outline is said', async () => {
    putEverything();
    rmSync(join(outDir, 'tiles', 'kadaster-1850'), { recursive: true });
    mkdirSync(join(outDir, 'tiles', 'loman-1876', '12'), { recursive: true }); // another zoom than the lowest does not count
    rmSync(join(outDir, 'tiles', 'loman-1876', '11'), { recursive: true });
    writeFileSync(join(outDir, 'tiles', 'outlines', 'pw-1985.geojson'), JSON.stringify({ type: 'Polygon', coordinates: [[[4.7, 52.2], [5, 52.2], [5, 52.5], [4.7, 52.2]]] }));
    const { file, notes } = await runConfig({ outDir, log });
    const maps = byId(file);
    expect(maps['kadaster-1850']).toMatchObject({ ok: false, reason: 'no usable tiles: none on disk under /data/tiles/kadaster-1850/' });
    expect(maps['loman-1876'].ok).toBe(false);
    expect(maps['pw-1909'].ok).toBe(true);
    expect(notes.filter((n) => n.includes('maps:buildings'))).toHaveLength(1);
    expect(notes.find((n) => n.includes('maps:buildings'))).toContain('pw-1985');
    expect(lines.join('\n')).toContain('pw-1985');
  });

  it('works with whatever parts are there, and with none', async () => {
    const empty = await runConfig({ outDir, log });
    expect(empty.partsRead).toEqual([]);
    expect(empty.file.maps.map((m) => m.id)).toEqual(ALL_IDS);
    expect(empty.file.maps.filter((m) => m.ok).map((m) => m.id)).toEqual(['today']);
    expect(empty.file.buildings).toBeUndefined();
    expect(JSON.parse(readFileSync(join(outDir, 'maps.json'), 'utf8'))).toEqual(empty.file);

    // only the buildings so far
    put('tiles/parts/buildings.json', buildingsPart);
    put('tiles/buildings/10/525/336.pbf', 'tile');
    const some = await runConfig({ outDir, log });
    expect(some.partsRead).toEqual(['buildings.json']);
    expect(some.file.maps.filter((m) => m.ok).map((m) => m.id)).toEqual(['today']);
    expect(some.file.buildings?.tiles).toEqual(['/data/tiles/buildings/{z}/{x}/{y}.pbf']);
    // the outlines the tiles were made with are gone: said, not hidden
    expect(some.notes.some((n) => n.includes('maps:buildings'))).toBe(true);
  });

  it('reads the map check of step 1 from the report folder', async () => {
    putEverything();
    put('report/maps.json', check({ 'pw-1985': { ok: false, note: 'no answer' }, today: { ok: true, credit: 'Credit of today' } }));
    const maps = byId((await runConfig({ outDir, log })).file);
    expect(maps['pw-1985']).toMatchObject({ ok: false, reason: 'its server failed the map check: no answer' });
    expect(maps.today.credit).toBe('Credit of today');
    // a report that cannot be read counts as no report
    put('report/maps.json', '{"maps": [');
    const again = await runConfig({ outDir, log });
    expect(byId(again.file)['pw-1985'].ok).toBe(true);
    expect(again.notes.some((n) => n.includes('map check'))).toBe(true);
  });
});
