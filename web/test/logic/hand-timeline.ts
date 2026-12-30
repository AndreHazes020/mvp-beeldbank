/**
 * A small timeline made by hand, for the tests of counting and of "which places belong to this
 * place". It is written and read back with the real file format, so the tests work on exactly
 * what the app gets.
 *
 * The scene: an address on the Lindengracht (street 10), with pins at 40 m, 120 m and 200 m on
 * that street, one at 90 m on another street (street 20), the street's own marker, a street
 * place of the other street, an area, and one address pin far away on a street of its own.
 */
import { makeFlags, readTimeline, writeTimeline, type Timeline, type TimelinePlace } from '../../../shared/timeline-format.ts';
import { moveM } from '../../src/logic/geo.ts';
import { DEFAULT_SETTINGS, type Settings } from '../../src/data/settings.ts';

export const HOME: [number, number] = [4.88417, 52.37912];
export const STREET = 10;
export const OTHER_STREET = 20;
export const FAR_STREET = 30;
export const AREA = 3;

/** Kinds by their place in `KINDS`. */
export const PHOTO = 0;
export const POSTCARD = 1;
export const PRINT = 2;
export const DRAWING = 5;

type Img = TimelinePlace['images'][number];

/** One image: years, and what it is. Everything not named is "group 3, no picture, primary, a photo". */
export function img(yearFrom: number, yearTo: number, o: { sale?: boolean; group?: 1 | 2 | 3; picture?: boolean; primary?: boolean; sensitive?: boolean; kind?: number } = {}): Img {
  const group = o.group ?? (o.sale ? 1 : 3);
  return {
    yearFrom,
    yearTo,
    kind: o.kind ?? PHOTO,
    flags: makeFlags({ sale: o.sale ?? false, sensitive: o.sensitive ?? false, group, picture: o.picture ?? (group === 1), primary: o.primary ?? true }),
  };
}

function at(eastM: number, northM: number): { lon: number; lat: number } {
  const [lon, lat] = moveM(HOME, eastM, northM);
  // 5 decimals, as in the index
  return { lon: Math.round(lon * 1e5) / 1e5, lat: Math.round(lat * 1e5) / 1e5 };
}

/** The numbers of the places below, in order. */
export const P = { at40: 0, at120: 1, at200: 2, other90: 3, streetMarker: 4, otherStreetMarker: 5, area: 6, far: 7, at450: 8 } as const;

export const PLACES: TimelinePlace[] = [
  // 0: 40 m away on the street: a print for sale from 1905, and an archive photo with a picture code (group 2) from 1910-1915
  { ...at(40, 0), type: 0, ref: STREET, images: [img(1905, 1905, { sale: true, kind: PRINT }), img(1910, 1915, { group: 2, picture: true })] },
  // 1: 120 m away on the street: a photo for sale of 1925, a record without picture of 1890
  { ...at(120, 0), type: 0, ref: STREET, images: [img(1925, 1925, { sale: true }), img(1890, 1890)] },
  // 2: 200 m away on the street: an open photo that is not for sale, of 1930
  { ...at(200, 0), type: 0, ref: STREET, images: [img(1930, 1930, { group: 1 })] },
  // 3: 90 m away on another street: a postcard for sale of 1900-1905
  { ...at(0, 90), type: 0, ref: OTHER_STREET, images: [img(1900, 1905, { sale: true, kind: POSTCARD })] },
  // 4: the street's own marker: two street-level images; the second is also linked to the other street and counts here
  { ...at(150, 5), type: 1, ref: STREET, images: [img(1650, 1660, { sale: true, kind: DRAWING }), img(1920, 1920, { group: 2, picture: true })] },
  // 5: the other street's marker: the same shared image, not primary here
  { ...at(-60, 200), type: 1, ref: OTHER_STREET, images: [img(1920, 1920, { group: 2, picture: true, primary: false })] },
  // 6: an area
  { ...at(-300, -300), type: 2, ref: AREA, images: [img(1700, 1710, { sale: true, kind: PRINT }), img(1960, 1960)] },
  // 7: an address pin 2 km away on a street of its own
  { ...at(2000, 0), type: 0, ref: FAR_STREET, images: [img(1975, 1975)] },
  // 8: an address pin 440 m away without any street
  { ...at(0, -440), type: 0, ref: 0, images: [img(1800, 1800, { sale: true, kind: PRINT })] },
];

export function handTimeline(places: TimelinePlace[] = PLACES): Timeline {
  return readTimeline(writeTimeline(places).buffer);
}

export const NO_FILTERS = { saleOnly: false, photosOnly: false };

/** Settings as the repository has them: archive pictures off. */
export const PICTURES_OFF: Settings = { ...DEFAULT_SETTINGS, archivePictures: false, archivePictureTemplate: '' };
/** Archive pictures on, with a made-up address for them. */
export const PICTURES_ON: Settings = { ...DEFAULT_SETTINGS, archivePictures: true, archivePictureTemplate: 'https://pictures.invalid/small/{uuid}.jpg' };

/** A square outline around the point `eastM, northM` from the home address, `halfM` metres each way. */
export function outlineAround(eastM: number, northM: number, halfM: number): GeoJSON.Polygon {
  const [w, s] = moveM(HOME, eastM - halfM, northM - halfM);
  const [e, n] = moveM(HOME, eastM + halfM, northM + halfM);
  return { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
}
