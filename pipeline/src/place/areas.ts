/**
 * The area table (decision F3): neighbourhoods, former villages, polders, parks, waters and
 * harbours that the place labels of the records name, each with one position to show it by.
 * The table is `rules/areas.tsv`; this file reads it.
 *
 * A place label counts when the whole label is the name of an area or one of its other
 * spellings. A name inside a title or a description is not looked up here: "Noord", "Centrum"
 * and "Sloten" are words of many other things.
 */
import { promises as fsp } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normaliseName } from '../geo/streets.ts';

export interface Area {
  /** Stable key: `wd:Q…`, an Adamlink district URI, or `name:<name>` when neither is known. */
  areaKey: string;
  /** The name to show. */
  areaName: string;
  /** Other spellings of the label, as the records write them. */
  otherNames: string[];
  point: [number, number];
  /** Where the position comes from, in words. */
  source: string;
}

export interface AreaTable {
  all: Area[];
  /** The area with this name or other spelling, in the compared form of `normaliseName`. */
  byName(normalised: string): Area | undefined;
  byKey(areaKey: string): Area | undefined;
}

export const AREAS_FILE = fileURLToPath(new URL('../rules/areas.tsv', import.meta.url));

/**
 * The key of the Amsterdamse Bos in the table. The park was laid out by Amsterdam and belongs to
 * it, but most of it lies in the municipality of Amstelveen, and the archive labels its images
 * "Amstelveen" as well. The placement rules need the key to know that this one area is no other town.
 */
export const AMSTERDAMSE_BOS = 'https://adamlink.nl/geo/district/amsterdamse-bos/764';

/** Reads the table. A line that is not complete is an error: the file is ours, and a silent gap would cost images. */
export function parseAreas(tsv: string): AreaTable {
  const all: Area[] = [];
  const names = new Map<string, Area>();
  const keys = new Map<string, Area>();
  tsv.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === '' || line.startsWith('#')) return;
    const where = `areas table, line ${index + 1}`;
    const cells = line.split('\t').map((cell) => cell.trim());
    if (cells.length !== 6) throw new Error(`${where}: 6 columns expected, ${cells.length} found`);
    const [areaKey, areaName, other, lon, lat, source] = cells;
    const point: [number, number] = [Number(lon), Number(lat)];
    if (areaKey === '' || areaName === '' || source === '') throw new Error(`${where}: the key, the name and the source of the position must be filled in`);
    if (lon === '' || lat === '' || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) throw new Error(`${where}: "${lon}", "${lat}" is no position`);
    if (keys.has(areaKey)) throw new Error(`${where}: the key ${areaKey} comes twice`);
    const area: Area = { areaKey, areaName, otherNames: other === '' ? [] : other.split('|').map((name) => name.trim()).filter((name) => name !== ''), point, source };
    for (const name of [area.areaName, ...area.otherNames]) {
      const compared = normaliseName(name);
      if (compared === '') throw new Error(`${where}: "${name}" is no name`);
      if (names.has(compared)) throw new Error(`${where}: the name "${name}" comes twice`);
      names.set(compared, area);
    }
    keys.set(areaKey, area);
    all.push(area);
  });
  return { all, byName: (normalised) => names.get(normalised), byKey: (areaKey) => keys.get(areaKey) };
}

/** The table of the repository. */
export async function loadAreas(path: string = AREAS_FILE): Promise<AreaTable> {
  return parseAreas(await fsp.readFile(path, 'utf8'));
}
