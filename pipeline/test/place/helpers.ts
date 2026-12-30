/**
 * Small hand-made lookups for the placement tests. They follow the interfaces of geo/*.ts
 * and hold a handful of streets and buildings at roughly their real positions.
 */
import type { Geocoder } from '../../src/geo/addresses.ts';
import type { BuildingIndex } from '../../src/geo/buildings.ts';
import type { Street, StreetIndex } from '../../src/geo/streets.ts';
import type { ImageRecord, PlaceHint } from '../../src/schema.ts';

/** The same idea as the real name rule, enough for the plain names used here. */
function plain(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function street(o: Partial<Street> & { uri: string; name: string }): Street {
  return { altNames: [], lines: [], ...o };
}

export function makeStreets(list: Street[]): StreetIndex {
  const byUri = new Map(list.map((s) => [s.uri, s]));
  const names = new Map<string, Street[]>();
  for (const s of list) {
    for (const name of new Set([s.name, ...s.altNames].map(plain))) {
      names.set(name, [...(names.get(name) ?? []), s]);
    }
  }
  return { byUri, all: list, byName: (normalised) => names.get(normalised) ?? [] };
}

export interface FakeBuilding {
  uri: string;
  name: string;
  altNames?: string[];
  point: [number, number];
  wikidata?: string;
}

export function makeBuildings(list: FakeBuilding[]): BuildingIndex {
  const byUri = new Map(list.map((b) => [b.uri, b]));
  const names = new Map<string, FakeBuilding[]>();
  for (const b of list) {
    for (const name of new Set([b.name, ...(b.altNames ?? [])].map(plain))) {
      names.set(name, [...(names.get(name) ?? []), b]);
    }
  }
  return {
    yearAt: () => undefined,
    adamlinkBuilding: (uri) => {
      const b = byUri.get(uri);
      return b ? { name: b.name, point: b.point, wikidata: b.wikidata } : undefined;
    },
    byName: (normalised) => (names.get(normalised) ?? []).map((b) => ({ uri: b.uri, point: b.point })),
    byWikidata: (qid) => {
      const b = list.find((item) => item.wikidata === qid);
      return b ? { uri: b.uri, point: b.point } : undefined;
    },
  };
}

export interface FakeGeocoder extends Geocoder {
  /** Every question asked of `byStreetNumber`, in order. */
  asked: { streetUri: string; number: string; year?: number }[];
}

type Known = { lon: number; lat: number; method: 'housenumber-hist' | 'housenumber-bag' };

/** `numbers` is keyed `<street uri> <number>`. */
export function makeGeocoder(o: { points?: Record<string, [number, number]>; numbers?: Record<string, Known> } = {}): FakeGeocoder {
  const asked: FakeGeocoder['asked'] = [];
  return {
    asked,
    hisgisPoint: (uri) => o.points?.[uri],
    byStreetNumber: (streetUri, number, year) => {
      asked.push({ streetUri, number, year });
      return o.numbers?.[`${streetUri} ${number}`];
    },
  };
}

let serial = 0;

/** An archive record with only the fields a test cares about filled in. */
export function record(o: Partial<ImageRecord> & { title: string }, hints: PlaceHint[] = []): ImageRecord {
  serial++;
  const source = o.source ?? 'saa';
  const sourceId = o.sourceId ?? `T${serial}`;
  return {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    kind: 'photo',
    makers: [],
    rightsRaw: '',
    rightsOpen: false,
    credit: 'Test',
    placeHints: [...hints, { type: 'text', field: 'title', text: o.title }],
    ...o,
  };
}

const ST = 'https://adamlink.nl/geo/street/';
const BU = 'https://adamlink.nl/geo/building/';

export const URI = {
  keizersgracht: ST + 'keizersgracht/2194',
  prinsengracht: ST + 'prinsengracht/3619',
  herengracht: ST + 'herengracht/1768',
  nieuweHerengracht: ST + 'nieuwe-herengracht/3110',
  amstel: ST + 'amstel/106',
  kerkstraat: ST + 'kerkstraat/2225',
  dam: ST + 'dam/885',
  damrak: ST + 'damrak/887',
  singel: ST + 'singel/4141',
  emmastraatOld: ST + 'emmastraat/1210',
  emmastraatNew: ST + 'emmastraat/9001',
  bakkersgang: ST + 'bakkersgang/5501',
  begijnhof: ST + 'begijnhof/359',
  paleis: BU + 'paleis-op-de-dam/1',
  nieuweKerk: BU + 'nieuwe-kerk/2',
  westerkerk: BU + 'westerkerk/3',
  begijnhofBuilding: BU + 'begijnhof/4',
  waag: BU + 'waag/5',
  amstelhotel: BU + 'amstelhotel/6',
};

/** Streets at about their real place: lines are a few points, good to some tens of metres. */
export const STREETS: Street[] = [
  street({
    uri: URI.keizersgracht,
    name: 'Keizersgracht',
    since: 1612,
    wikidata: 'Q1345772',
    bagId: '0363300000004136',
    lines: [[[4.8858, 52.3797], [4.8846, 52.3700], [4.8870, 52.3660], [4.8990, 52.3640]]],
  }),
  street({
    uri: URI.prinsengracht,
    name: 'Prinsengracht',
    since: 1612,
    wikidata: 'Q1418885',
    lines: [[[4.8836, 52.3800], [4.8830, 52.3745], [4.8832, 52.3690], [4.8850, 52.3645]]],
  }),
  street({
    uri: URI.herengracht,
    name: 'Herengracht',
    altNames: ['Heerengracht', 'Heere Graft'],
    since: 1612,
    lines: [[[4.8880, 52.3795], [4.8872, 52.3700], [4.8900, 52.3665], [4.8990, 52.3655]]],
  }),
  street({
    uri: URI.nieuweHerengracht,
    name: 'Nieuwe Herengracht',
    since: 1663,
    lines: [[[4.9010, 52.3660], [4.9075, 52.3690]]],
  }),
  street({
    uri: URI.amstel,
    name: 'Amstel',
    lines: [[[4.9030, 52.3635], [4.9080, 52.3580], [4.9120, 52.3500]]],
  }),
  street({
    uri: URI.kerkstraat,
    name: 'Kerkstraat',
    since: 1658,
    lines: [[[4.8840, 52.3640], [4.8990, 52.3625]]],
  }),
  street({
    uri: URI.dam,
    name: 'Dam',
    lines: [[[4.8922, 52.3731], [4.8936, 52.3731]]],
  }),
  street({
    uri: URI.damrak,
    name: 'Damrak',
    lines: [[[4.8938, 52.3736], [4.8978, 52.3772]]],
  }),
  street({
    uri: URI.singel,
    name: 'Singel',
    lines: [[[4.8900, 52.3790], [4.8892, 52.3700], [4.8930, 52.3668]]],
  }),
  // Two streets with one name; the second did not exist before 1920.
  street({
    uri: URI.emmastraatOld,
    name: 'Emmastraat',
    since: 1895,
    lines: [[[4.8700, 52.3520], [4.8730, 52.3520]]],
  }),
  street({
    uri: URI.emmastraatNew,
    name: 'Emmastraat',
    since: 1920,
    lines: [[[5.0400, 52.3080], [5.0430, 52.3080]]],
  }),
  // A vanished alley that the street list knows by name only.
  street({ uri: URI.bakkersgang, name: 'Bakkersgang', until: 1909 }),
  street({ uri: URI.begijnhof, name: 'Begijnhof', point: [4.8900, 52.3694] }),
];

export const BUILDINGS: FakeBuilding[] = [
  { uri: URI.paleis, name: 'Paleis op de Dam', altNames: ['Koninklijk Paleis', 'Paleis', 'Stadhuis op de Dam'], point: [4.8914, 52.3731], wikidata: 'Q1056152' },
  { uri: URI.nieuweKerk, name: 'Nieuwe Kerk', point: [4.8918, 52.3739], wikidata: 'Q1419675' },
  { uri: URI.westerkerk, name: 'Westerkerk', point: [4.8838, 52.3745], wikidata: 'Q923643' },
  { uri: URI.begijnhofBuilding, name: 'Begijnhof', point: [4.8899, 52.3695] },
  { uri: URI.waag, name: 'Waag', point: [4.9004, 52.3729] },
  // At the far end of the Amstel line, some 800 m from the middle of it.
  { uri: URI.amstelhotel, name: 'Amstelhotel', point: [4.9118, 52.3502] },
];
