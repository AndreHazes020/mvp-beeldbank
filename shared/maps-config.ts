/**
 * `maps.json` (`data/out/maps.json`): the maps the time bar moves through, oldest first, and
 * where their tiles are. The pipeline writes it (stage `maps:config`, from the part files the
 * map stages leave under `data/out/tiles/parts/`), the web app reads it.
 *
 * Types only. Used by the pipeline (Node) and by the web app (a browser).
 *
 * Which map lies under which (design rule 16): the Kadaster map of 1815 under the city maps of
 * 1625 and 1724; 1850 under 1876, 1909 and 1943; 1965 under 1985. Today's map lies under
 * everything.
 */

export interface MapEntry {
  id: 'berckenrode-1625' | 'debroen-1724' | 'kadaster-1815' | 'kadaster-1850' | 'loman-1876' | 'pw-1909' | 'pw-1943' | 'kadaster-1965' | 'pw-1985' | 'today';
  year: number;               // 1625 … 1985; today: 2000 (from a period ending in 2000 on, today's map shows)
  kind: 'city' | 'kadaster' | 'today';
  name: { nl: string; en: string };      // 'kaart van 1909' / 'map of 1909'; today: 'kaart van nu' / 'today's map'
  credit: string;
  tiles?: string[];           // URL templates; own copies start with /data/tiles/
  minzoom?: number; maxzoom?: number;    // tile zooms really available
  bounds?: [number, number, number, number];
  outline?: string;           // city maps: /data/tiles/outlines/<id>.geojson, one polygon of the sheet
  under?: MapEntry['id'];     // city maps: the Kadaster map shown outside the sheet (rule 16)
  frame?: { tiles: string[]; minzoom: number; maxzoom: number; bounds: [number, number, number, number] }; // live city maps: tiles of the 'under' map that cover the fill around the sheet
  live: boolean;              // true: tiles come from someone else's server
  ok: boolean;                // false: left out of the time bar
  reason?: string;
}

export interface MapsFile {
  maps: MapEntry[];                                   // oldest first, today last
  buildings?: { tiles: string[]; minzoom: number; maxzoom: number; layer: 'b'; sheets: MapEntry['id'][] }; // sheets[k] belongs to property s<k>
}
