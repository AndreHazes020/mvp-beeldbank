/**
 * The address of the page: every place, period and image has its own link (design rule 27).
 *
 *   /<lang>/?p=<place>&t=<from>-<to>&i=<image id>&f=<filters>
 *
 *   p   a~<lon>~<lat>~<label>~<streetSlug>~<houseNumber>   an address (the last parts may be empty or left off)
 *       s~<slug>                                           a street
 *       r~<slug>                                           an area
 *       h~<code>                                           a neighbourhood
 *       x~<lon>~<lat>~<label>                              a spot
 *       Positions have 5 decimals. A `~` inside a label is written `%7E`.
 *   t   1900-1925
 *   i   the id of the image that is open
 *   f   s (for sale only), p (photos only) or sp
 *
 * Reading never throws: a part that is unknown or broken is dropped and the rest is still read.
 *
 * This file knows nothing of the store itself; `store/sync.ts` ties the two together.
 */
import { clampPeriod } from '../logic/period.ts';
import type { AppState, Lang, Place } from './types.ts';

/** The part of the state that is written in the address. */
export type UrlState = Pick<AppState, 'lang' | 'place' | 'period' | 'periodFromLink' | 'filters' | 'imageId' | 'touched'>;

const LABEL_MAX = 200;

/** One part of the address: everything escaped that could be read as something else, `~` included. */
function part(text: string): string {
  return encodeURIComponent(text).replace(/~/g, '%7E').replace(/%3A/gi, ':');
}

/** A position with 5 decimals, without zeros at the end. */
function degrees(n: number): string {
  return String(Math.round(n * 1e5) / 1e5);
}

function placeText(place: Place): string {
  switch (place.type) {
    case 'address': {
      const parts = ['a', degrees(place.lon), degrees(place.lat), part(place.label.slice(0, LABEL_MAX)), part(place.streetSlug ?? ''), part(place.houseNumber ?? '')];
      while (parts.length > 4 && parts[parts.length - 1] === '') parts.pop();
      return parts.join('~');
    }
    case 'street':
      return `s~${part(place.slug)}`;
    case 'area':
      return `r~${part(place.slug)}`;
    case 'hood':
      return `h~${part(place.code)}`;
    case 'spot':
      return ['x', degrees(place.lon), degrees(place.lat), part(place.label.slice(0, LABEL_MAX))].join('~');
  }
}

/**
 * The address for a state: path and query, starting with `/`.
 *
 * The period is written once the visitor has a place, has touched anything, or arrived with a
 * period in the link. Until then the address stays `/<lang>/`, so that the slow drift through
 * the centuries on arrival does not turn into a link with a fixed period.
 */
export function stateToUrl(s: UrlState): string {
  const query: string[] = [];
  if (s.place !== null) query.push(`p=${placeText(s.place)}`);
  if (s.place !== null || s.touched || s.periodFromLink) query.push(`t=${s.period.from}-${s.period.to}`);
  if (s.imageId !== null && s.imageId !== '') query.push(`i=${part(s.imageId)}`);
  const filters = (s.filters.saleOnly ? 's' : '') + (s.filters.photosOnly ? 'p' : '');
  if (filters !== '') query.push(`f=${filters}`);
  return `/${s.lang}/${query.length > 0 ? `?${query.join('&')}` : ''}`;
}

/** The text of one escaped part, or undefined when it is broken. `+` is a space, as forms write it. */
function text(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return undefined;
  }
}

function position(lonText: string | undefined, latText: string | undefined): [number, number] | undefined {
  const plain = /^-?\d{1,3}(\.\d+)?$/;
  if (lonText === undefined || latText === undefined || !plain.test(lonText) || !plain.test(latText)) return undefined;
  const lon = Math.round(Number(lonText) * 1e5) / 1e5;
  const lat = Math.round(Number(latText) * 1e5) / 1e5;
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return undefined;
  return [lon, lat];
}

function readPlace(raw: string): Place | undefined {
  // Split on the bare `~` first: a `~` inside a label was written `%7E` and is still escaped here.
  const rawParts = raw.split('~');
  const parts: string[] = [];
  for (const rawPart of rawParts) {
    const one = text(rawPart);
    if (one === undefined) return undefined;
    parts.push(one);
  }
  const kind = parts[0];
  if (kind === 's' || kind === 'r' || kind === 'h') {
    const name = parts.slice(1).join('~');
    if (name === '' || name.length > LABEL_MAX) return undefined;
    if (kind === 's') return { type: 'street', slug: name };
    if (kind === 'r') return { type: 'area', slug: name };
    return { type: 'hood', code: name };
  }
  if (kind !== 'a' && kind !== 'x') return undefined;
  const at = position(parts[1], parts[2]);
  if (at === undefined) return undefined;
  const rest = parts.slice(3);
  if (kind === 'x') return { type: 'spot', label: rest.join('~').slice(0, LABEL_MAX), lon: at[0], lat: at[1] };
  // An address: label, street, number. Should a `%7E` in the label have been turned back into
  // `~` on the way, there are more parts than three: the last two are street and number, the
  // label is everything before them.
  const label = rest.length <= 3 ? (rest[0] ?? '') : rest.slice(0, rest.length - 2).join('~');
  const streetSlug = rest.length <= 3 ? rest[1] : rest[rest.length - 2];
  const houseNumber = rest.length <= 3 ? rest[2] : rest[rest.length - 1];
  const place: Place = { type: 'address', label: label.slice(0, LABEL_MAX), lon: at[0], lat: at[1] };
  if (streetSlug !== undefined && streetSlug !== '') place.streetSlug = streetSlug;
  if (houseNumber !== undefined && houseNumber !== '') place.houseNumber = houseNumber;
  return place;
}

/**
 * What an address says about the state: only the parts it really carries. `url` is a whole
 * address or just path and query. A period in the address also sets `periodFromLink`.
 */
export function urlToState(url: string): Partial<AppState> {
  const state: Partial<AppState> = {};
  const withoutHash = url.split('#')[0];
  const withoutOrigin = withoutHash.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?]*/i, '');
  const questionMark = withoutOrigin.indexOf('?');
  const path = questionMark === -1 ? withoutOrigin : withoutOrigin.slice(0, questionMark);
  const query = questionMark === -1 ? '' : withoutOrigin.slice(questionMark + 1);

  const lang = /^\/(nl|en)(?:\/|$)/.exec(path)?.[1];
  if (lang === 'nl' || lang === 'en') state.lang = lang;

  for (const pair of query.split('&')) {
    const equals = pair.indexOf('=');
    if (equals === -1) continue;
    const key = pair.slice(0, equals);
    const raw = pair.slice(equals + 1);
    if (key === 'p') {
      const place = readPlace(raw);
      if (place !== undefined) state.place = place;
    } else if (key === 't') {
      const years = /^(\d{3,4})-(\d{3,4})$/.exec(raw);
      if (years !== null && Number(years[1]) < Number(years[2])) {
        state.period = clampPeriod({ from: Number(years[1]), to: Number(years[2]) });
        state.periodFromLink = true;
      }
    } else if (key === 'i') {
      const id = text(raw);
      if (id !== undefined && id !== '' && id.length <= LABEL_MAX) state.imageId = id;
    } else if (key === 'f') {
      if (raw === 's' || raw === 'p' || raw === 'sp' || raw === 'ps') state.filters = { saleOnly: raw.includes('s'), photosOnly: raw.includes('p') };
    }
  }
  return state;
}

// ---------------------------------------------------------------------------------------------
// The language of a first visit

const LANGUAGE_KEY = 'lang';

/** The language the visitor chose with the switch on an earlier visit, when the browser kept it. */
export function rememberedLanguage(): Lang | undefined {
  try {
    const stored = globalThis.localStorage?.getItem(LANGUAGE_KEY);
    return stored === 'nl' || stored === 'en' ? stored : undefined;
  } catch {
    return undefined; // a browser that keeps nothing
  }
}

/** Keeps the visitor's choice of language for the next visit. */
export function rememberLanguage(lang: Lang): void {
  try {
    globalThis.localStorage?.setItem(LANGUAGE_KEY, lang);
  } catch {
    // a browser that keeps nothing: the choice lasts as long as the address carries it
  }
}

/**
 * The language a visit starts in: the one in the address (`/nl/`, `/en/`); without one, the
 * choice remembered from an earlier visit; without that, the browser's language: Dutch for
 * `nl*`, English for everything else. What is not given is looked up in the browser.
 */
export function firstLanguage(o: { fromUrl?: Lang; remembered?: Lang; browser?: string } = {}): Lang {
  if (o.fromUrl !== undefined) return o.fromUrl;
  const remembered = o.remembered ?? rememberedLanguage();
  if (remembered !== undefined) return remembered;
  const browser = o.browser ?? (typeof navigator === 'undefined' ? '' : navigator.language) ?? '';
  return /^nl(-|$)/i.test(browser) ? 'nl' : 'en';
}
