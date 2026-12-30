export type SourceId =
  | 'saa' | 'saa-monuments'            // Stadsarchief records from the Adamlink copy
  | 'adamnet-am' | 'adamnet-nha' | 'adamnet-iisg' // other collections in the Adamlink copy
  | 'rijksmuseum'
  | 'commons-saa' | 'commons-na' | 'commons-rce' | 'commons-other';

export type Kind = 'photo' | 'postcard' | 'print' | 'map' | 'poster' | 'drawing' | 'building-drawing' | 'painting' | 'other';
export type FrameKind = 'photo' | 'print' | 'drawing' | 'painting';
export type SizeCode = '20x30' | '30x40' | '50x70' | '70x100';

export type PlaceHint =
  | { type: 'adamlink-street'; uri: string }
  | { type: 'adamlink-building'; uri: string }
  | { type: 'hisgis-point'; uri: string }
  | { type: 'wikidata'; qid: string; label?: string }
  | { type: 'coords'; lon: number; lat: number; of: 'object' | 'camera' | 'unknown' }
  | { type: 'text'; field: 'title' | 'description' | 'place-label' | 'category'; text: string };

export interface ImageRecord {
  id: string;                 // `${source}:${sourceId}`
  source: SourceId;
  sourceId: string;           // archive image number, Rijksmuseum id number, Commons pageid
  kind: Kind;
  title: string;              // trimmed, line breaks collapsed
  description?: string;       // absent when empty
  makers: string[];           // display names; placeholders such as Anoniem, Onbekend, anonymous removed
  makerDeathYear?: number;    // latest known death year of a linked maker
  yearFrom?: number;          // inclusive; both absent = undated
  yearTo?: number;
  dateText?: string;          // the source's own wording
  rightsRaw: string;          // the source's own value, text or URI ('' when absent)
  rightsOpen: boolean;        // the source's record states public domain or CC0
  licenseShort?: string;      // 'Public domain' | 'CC0' | 'CC BY-SA 4.0' | ...
  credit: string;             // credit line to show
  recordUrl?: string;         // page of the record at the source (stored, never fetched for archive hosts)
  thumbUrl?: string;          // small picture address for hotlinking; never set for 'saa*' records
  printUrl?: string;          // openly downloadable full file
  width?: number;             // pixels of the print file
  height?: number;
  archiveImageNumber?: string; // Stadsarchief image number when the record or file carries one
  archiveUuid?: string;       // uuid from the archive's picture address or detail link
  placeHints: PlaceHint[];
}

export interface Placement {
  precision: 'address' | 'street' | 'area';
  method: 'hisgis' | 'housenumber-hist' | 'housenumber-bag' | 'building' | 'coords' | 'street' | 'area';
  lon: number;                // WGS84; for 'street' a representative point on the primary street, for 'area' the area's own point
  lat: number;
  streetUris: string[];       // every Adamlink street the image is linked to, primary first
  areaKey?: string;           // precision 'area': stable key of the water, neighbourhood or other area: 'wd:Q...', an Adamlink URI, or 'name:<name>' for an area of rules/areas.tsv that has neither
  areaName?: string;          // precision 'area': name to show
  houseNumber?: string;
  pointCount?: number;        // hisgis: number of linked points
  spreadM?: number;           // hisgis: largest distance from the centroid, metres
}

export type SaleBlock =
  | 'not-open' | 'no-print-file' | 'not-sharp' | 'sensitive' | 'after-1945-unchecked' | 'maker-rights'
  | 'archive-names-holder' // a joined image whose archive record names a rights holder, see `archiveRightsRaw`
  | 'setting-off';

export interface PlacedImage extends ImageRecord {
  placement?: Placement;
  onMap: boolean;             // has a placement and a year
  group: 1 | 2 | 3;           // design rule 8
  forSale: boolean;
  saleBlockedBy: SaleBlock[]; // empty when forSale
  sensitive: boolean;         // design rule 12
  sizes: SizeCode[];          // sizes that pass the sharpness rule
  frameKind: FrameKind;
  commonsPageId?: number;     // set when a Commons file was joined to an archive record
  archiveRightsRaw?: string;  // set with commonsPageId: the archive record's own rights text ('' when absent); rightsRaw then holds the file's
}

export interface YearRange { yearFrom?: number; yearTo?: number }

export interface Settings { name: string; archivePhotosForSale: boolean; archivePictures: boolean; contactEmail: string }
