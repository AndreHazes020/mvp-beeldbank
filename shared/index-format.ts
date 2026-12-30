/**
 * The image index: the files under `data/out/index/` that the pipeline writes (stage `index`)
 * and the web app reads. This file holds their shapes and limits, and nothing else, so that
 * both sides work from one description.
 *
 * It is used by the pipeline (Node) and by the web app (a browser): keep it free of anything
 * that only one of them has. Import it by its path with the `.ts` ending, for example
 * `import type { IndexImage } from '../../shared/index-format.ts'`.
 *
 * Only images that are on the map (a place and a year) are in the index. The files:
 *
 *   streets.json        every street with at least one image: `IndexStreet`, sorted by id
 *   streets.geojson     the shape of those streets, one feature per street with the same id:
 *                       its lines, or one point for a street without a line. A street whose
 *                       place is not known has no feature
 *   areas.json          every area (a water, a neighbourhood, ...) with at least one image: `IndexArea`
 *   points.json         the address pins: `IndexPoint`, one per position rounded to 5 decimals
 *   cells.json          the map tiles that hold the address images: `IndexCell`
 *   cells/<z>/<x>/<y>.json   the address images inside that tile: a list of `IndexImage`
 *   street/<id>.json    the images of that street: address pins on it and street-level images
 *   area/<id>.json      the images of that area
 *   manifest.json       counts, the limits used, and the size of every part: `IndexManifest`
 *
 * Detail files hold a list of `IndexImage`, sorted: for sale first, then group 1, 2, 3, and
 * within those the oldest first. No detail file is longer than a fixed number of images:
 *  - a street or area with more than `PAGE_SIZE` images continues in `<id>.2.json`,
 *    `<id>.3.json`, ... (`n` of the street or area tells how many pages: n / PAGE_SIZE rounded up);
 *  - a zoom-14 tile with more than `CELL_LIMIT` address images is replaced by its four children,
 *    and so on down to zoom `CELL_MAX_ZOOM`. cells.json lists the tiles that are left. A tile at
 *    the deepest zoom can still hold more: it continues in `<y>.2.json`, ... in files of
 *    `CELL_LIMIT` (the count in cells.json / CELL_LIMIT rounded up).
 *    To find the cell of a position: take its tile at zoom 14, 15, 16 and 17 (web-mercator, the
 *    usual x/y numbering); at most one of the four is in cells.json. None means no address
 *    image is there.
 *
 * The index builder (`pipeline/src/index-build.ts`) describes how each file is made.
 */

// ---------------------------------------------------------------------------------------------
// The values an image can have. They are the same lists as in the records of the pipeline
// (`pipeline/src/schema.ts`). When the two drift apart the type check fails (`npm run typecheck`,
// through `pipeline/test/shared/index-format.test.ts`); `npm test` alone does not notice.

/** Where a record comes from. */
export type SourceId =
  | 'saa' | 'saa-monuments'            // Stadsarchief records from the Adamlink copy
  | 'adamnet-am' | 'adamnet-nha' | 'adamnet-iisg' // other collections in the Adamlink copy
  | 'rijksmuseum'
  | 'commons-saa' | 'commons-na' | 'commons-rce' | 'commons-other';

/**
 * The kinds of image, in a fixed order: the timeline file (`shared/timeline-format.ts`) stores a
 * kind as its place in this list. Add a new kind at the end only.
 */
export const KINDS = ['photo', 'postcard', 'print', 'map', 'poster', 'drawing', 'building-drawing', 'painting', 'other'] as const;
export type Kind = (typeof KINDS)[number];

/** What the frame button calls the image. */
export type FrameKind = 'photo' | 'print' | 'drawing' | 'painting';

/** A print size in centimetres. */
export type SizeCode = '20x30' | '30x40' | '50x70' | '70x100';

// ---------------------------------------------------------------------------------------------
// Limits

/** Most images in one street or area file. */
export const PAGE_SIZE = 1000;
/** Most images in one cell file; a tile with more is split, down to `CELL_MAX_ZOOM`. */
export const CELL_LIMIT = 1500;
export const CELL_MIN_ZOOM = 14;
export const CELL_MAX_ZOOM = 17;

// ---------------------------------------------------------------------------------------------
// The shapes in the files

/** One image in a cell, street or area file. A field that is absent, empty or not allowed is left out. */
export interface IndexImage {
  /** `<source>:<id at the source>` */
  id: string;
  /** source */
  s: SourceId;
  /** kind */
  k: Kind;
  /** kind of frame */
  fk: FrameKind;
  /** title */
  t: string;
  /** makers; left out when none is known */
  m?: string[];
  /** first and last year */
  y: [number, number];
  /** `[lon, lat]`, 5 decimals. For a street or area image: the point of the street or area it is shown at. */
  p: [number, number];
  /** precision: address, street or area */
  pr: 'a' | 's' | 'r';
  /** ids of the streets it is linked to, the street it is shown on first; left out when none */
  st?: number[];
  /** id of its area; only with `pr: 'r'` */
  ar?: number[];
  /** rights group, design rule 8 */
  g: 1 | 2 | 3;
  /** for sale */
  fs: boolean;
  /** sizes that are sharp enough; left out when none; never for group 3 */
  sz?: SizeCode[];
  /** sensitive, design rule 12 */
  sn: boolean;
  /** small picture, https only; never for group 3 */
  th?: string;
  /** print file; never for group 3 */
  pu?: string;
  /** pixels of the print file; never for group 3 */
  w?: number;
  h?: number;
  /** credit line */
  c: string;
  /** page of the record at the source */
  u?: string;
  /** archive image number */
  an?: string;
  /** code from the archive's picture address or detail link */
  au?: string;
  /** short licence text, such as "Public domain" or "CC0" */
  l?: string;
  /** the source's own wording of the date */
  dt?: string;
  /** Commons page id, when the picture comes from Commons */
  cp?: number;
}

export interface IndexStreet {
  /** The number at the end of `uri`. Names the files `street/<id>.json` and the feature in streets.geojson (a street whose place is not known has no feature). */
  id: number;
  uri: string;
  name: string;
  /** First and last year the street existed, when the street list knows them. */
  since?: number;
  until?: number;
  /** Images in the street's file. */
  n: number;
  /**
   * The street-level images that are shown on this street first (`pr: 's'` and this street's id
   * first in `st`): the images behind the marker of the street. Every street-level image counts
   * for exactly one street, so the numbers of all streets add up to the street-level images of
   * the index. The file can hold more: address pins, area images, and street-level images that
   * are shown on another street first and only name this one. Those are not counted here.
   */
  streetLevel: number;
  /** How many of the `n` are for sale. */
  sale: number;
  /** First year of a decade to the number of images whose years touch it. One image can count in several. */
  decades: Record<string, number>;
  /**
   * The street's name in a link: the name part and the number of `uri` joined by a hyphen
   * (`…/street/aakstraat/7` gives `aakstraat-7`). Optional here because an index written before
   * slugs existed has none.
   */
  slug?: string;
}

export interface IndexArea {
  /** Names the files `area/<id>.json`. */
  id: number;
  /** `wd:Q…` or an Adamlink address: the same from run to run. */
  key: string;
  name: string;
  lon: number;
  lat: number;
  n: number;
  sale: number;
  decades: Record<string, number>;
  /**
   * The area's name in a link: the name in lower case, letters and digits kept, the rest as
   * hyphens, with `-2`, `-3` when two areas would get the same. Optional here because an index
   * written before slugs existed has none.
   */
  slug?: string;
}

/** One address pin: every address image at this position. */
export type IndexPoint = [lon: number, lat: number, n: number, sale: number, withPicture: number, firstYear: number, lastYear: number];

/** One leaf tile and the number of address images in it. */
export type IndexCell = [z: number, x: number, y: number, n: number];

export interface PartSize {
  files: number;
  bytes: number;
  gzipBytes: number;
}

export interface FolderSize extends PartSize {
  /** Images written in the files of the folder. An image linked to two streets is written twice. */
  entries: number;
  /** The file with the most bytes. */
  largest: { file: string; bytes: number; gzipBytes: number; images: number } | null;
}

export interface IndexManifest {
  pageSize: number;
  cellLimit: number;
  cellMinZoom: number;
  cellMaxZoom: number;
  /** The setting "archive pictures" this index was built with (it decides `withPicture`). */
  archivePictures: boolean;
  counts: {
    /** Lines read from the placed images. */
    read: number;
    notOnMap: number;
    /** Images in the index. */
    images: number;
    address: number;
    street: number;
    area: number;
    forSale: number;
    withPicture: number;
    perGroup: Record<string, number>;
    streets: number;
    streetsWithLine: number;
    streetsAsPoint: number;
    /** Streets with images but without a line or a known place: listed in streets.json, not in streets.geojson. */
    streetsWithoutShape: number;
    areas: number;
    points: number;
    cells: number;
    cellsPerZoom: Record<string, number>;
    largestCell: IndexCell | null;
    /** Every image once per decade its years touch. */
    decades: Record<string, number>;
  };
  /** Records that say they are on the map but cannot be shown as they are. All 0 on good input. */
  problems: {
    /** No placement, or a position that is not a number: left out. */
    onMapWithoutPlace: number;
    /** No year at all: left out. */
    onMapWithoutYear: number;
    /** A second record with an id that is already in the index: left out. */
    duplicateIds: number;
    /** Links to a street that is not in the street list: the link is skipped. */
    unknownStreetLinks: number;
    /** Street-level images none of whose streets is in the street list: left out. */
    streetImagesWithoutStreet: number;
    /** Area images without an area key: kept, under a key made from the name or the position. */
    areaImagesWithoutKey: number;
  };
  /** Size per part. A name that ends in `/` is a folder. */
  parts: Record<string, PartSize & Partial<FolderSize>>;
  /** Every file but this manifest. */
  total: PartSize;
}

// ---------------------------------------------------------------------------------------------
// Finding one image by its id

/**
 * The file that holds an image for a link opened cold: `data/out/app/image/<bucket>.json`.
 * The bucket is the first three hex digits of the FNV-1a hash (32 bits) of the id's UTF-8
 * bytes, so there are 4,096 files and an id always lands in the same one.
 */
export function imageBucket(id: string): string {
  let hash = 0x811c9dc5;
  const add = (byte: number): void => {
    hash = Math.imul(hash ^ byte, 0x01000193);
  };
  for (let i = 0; i < id.length; i++) {
    let c = id.charCodeAt(i);
    // The UTF-8 bytes of the character, without building a byte array first.
    if (c < 0x80) {
      add(c);
      continue;
    }
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < id.length) {
      const low = id.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    // Half of a pair on its own is not a character: it counts as U+FFFD, as TextEncoder does.
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x800) {
      add(0xc0 | (c >> 6));
    } else if (c < 0x10000) {
      add(0xe0 | (c >> 12));
      add(0x80 | ((c >> 6) & 0x3f));
    } else {
      add(0xf0 | (c >> 18));
      add(0x80 | ((c >> 12) & 0x3f));
      add(0x80 | ((c >> 6) & 0x3f));
    }
    add(0x80 | (c & 0x3f));
  }
  return ((hash >>> 20) + 0x1000).toString(16).slice(1);
}
