/**
 * Hand corrections of the place of single images (decision F1). The list is
 * `rules/place-overrides.tsv`; this file reads it. A correction is applied last: it decides,
 * whatever the links and the text of the record say.
 *
 * One line per image, four columns separated by tabs: image id, action, value, a note.
 *  - `off`: the image stays off the map. No value;
 *  - `street`: the image is shown on a street. Value: the Adamlink URI of the street;
 *  - `point`: the image is shown at one spot, at address level. Value: `lon,lat`;
 *  - `area`: the image is shown in an area. Value: the key of the area in `rules/areas.tsv`.
 * The note says why, for whoever reads the list later. Lines that start with # are skipped.
 */
import { promises as fsp } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type PlaceOverride = { id: string; note: string } & (
  | { action: 'off' }
  | { action: 'street'; streetUri: string }
  | { action: 'point'; lon: number; lat: number }
  | { action: 'area'; areaKey: string }
);

export interface PlaceOverrides {
  byId: Map<string, PlaceOverride>;
  /** The ids of the list that the placement step has met in a record. Filled while records are placed. */
  seen: Set<string>;
}

export const OVERRIDES_FILE = fileURLToPath(new URL('../rules/place-overrides.tsv', import.meta.url));

/** Reads the list. A line that cannot be read is an error: a correction that is silently skipped leaves an image on a wrong spot. */
export function parseOverrides(tsv: string): PlaceOverrides {
  const byId = new Map<string, PlaceOverride>();
  tsv.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === '' || line.startsWith('#')) return;
    const where = `place corrections, line ${index + 1}`;
    const cells = line.split('\t').map((cell) => cell.trim());
    if (cells.length !== 4) throw new Error(`${where}: 4 columns expected (image id, action, value, note), ${cells.length} found`);
    const [id, action, value, note] = cells;
    if (id === '') throw new Error(`${where}: no image id`);
    if (byId.has(id)) throw new Error(`${where}: the image ${id} comes twice`);
    if (action === 'off') {
      if (value !== '') throw new Error(`${where}: "off" takes no value`);
      byId.set(id, { id, action, note });
    } else if (action === 'street') {
      if (!/^https?:\/\/\S+$/.test(value)) throw new Error(`${where}: "street" needs the URI of the street`);
      byId.set(id, { id, action, streetUri: value, note });
    } else if (action === 'point') {
      const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(value);
      const lon = Number(m?.[1]);
      const lat = Number(m?.[2]);
      // Longitude first. In and around Amsterdam the longitude is about 5 and the latitude about 52.
      if (m === null || !(lon > -180 && lon < 180) || !(lat > -90 && lat < 90) || lon > lat) throw new Error(`${where}: "point" needs "lon,lat", the longitude first`);
      byId.set(id, { id, action, lon, lat, note });
    } else if (action === 'area') {
      if (value === '') throw new Error(`${where}: "area" needs the key of the area`);
      byId.set(id, { id, action, areaKey: value, note });
    } else {
      throw new Error(`${where}: "${action}" is no action (off, street, point or area)`);
    }
  });
  return { byId, seen: new Set() };
}

/** The list of the repository. */
export async function loadOverrides(path: string = OVERRIDES_FILE): Promise<PlaceOverrides> {
  return parseOverrides(await fsp.readFile(path, 'utf8'));
}

/**
 * The ids of the list that no record had, in the order of the list. Ask after every record has
 * been placed. Such an id is reported, not an error: the record may have left the source, or the
 * source may not have been read in this run.
 */
export function unknownOverrideIds(overrides: PlaceOverrides): string[] {
  return [...overrides.byId.keys()].filter((id) => !overrides.seen.has(id));
}
