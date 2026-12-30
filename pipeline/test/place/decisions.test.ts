/**
 * The placement decisions of the addendum (D1 to D10), each with the real names it was made for.
 * The streets, buildings and positions are the real ones, rounded; nothing here uses the network.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { distanceM } from '../../src/lib/geo.ts';
import {
  isAreaOfBuildingList,
  isStructureName,
  loadAddressBook,
  loadNameYears,
  makeAddressBook,
  nameYearsFromTurtle,
  placeRecord,
  type PlaceContext,
} from '../../src/place/placement.ts';
import type { PlaceHint } from '../../src/schema.ts';
import { makeBuildings, makeGeocoder, makeStreets, record, street, type FakeBuilding } from './helpers.ts';
import type { Street } from '../../src/geo/streets.ts';

const ST = 'https://adamlink.nl/geo/street/';

const streetHint = (uri: string): PlaceHint => ({ type: 'adamlink-street', uri });
const text = (field: 'title' | 'description' | 'place-label' | 'category', t: string): PlaceHint => ({ type: 'text', field, text: t });

function context(o: { streets?: Street[]; buildings?: FakeBuilding[] } & Partial<Omit<PlaceContext, 'streets' | 'buildings'>> = {}): PlaceContext {
  const { streets, buildings, ...rest } = o;
  return { streets: makeStreets(streets ?? []), buildings: makeBuildings(buildings ?? []), geocoder: makeGeocoder(), ...rest };
}

// ---------------------------------------------------------------------------------------------
// D2: one name on several streets

const KERK = {
  now: ST + 'kerkstraat/2355',
  willibrordus: ST + 'sint-willibrordusstraat/4115',
  kadijken: ST + 'tussen-kadijken/4536',
  weesp: ST + 'kerkstraat/9036',
};

const KERKSTRATEN: Street[] = [
  street({ uri: KERK.now, name: 'Kerkstraat', since: 1658, bagId: '0363300000004215', lines: [[[4.88382, 52.36642], [4.90164, 52.36345]]] }),
  street({ uri: KERK.willibrordus, name: 'Sint Willibrordusstraat', altNames: ['Kerkstraat'], since: 1881, bagId: '0363300000004964', lines: [[[4.9001, 52.3545], [4.9026, 52.3549]]] }),
  street({ uri: KERK.kadijken, name: 'Tussen Kadijken', altNames: ['Korte Kerkstraat', 'Kerkstraat'], since: 1662, bagId: '0363300000005163', lines: [[[4.91426, 52.36919], [4.91468, 52.36958]]] }),
  street({ uri: KERK.weesp, name: 'Kerkstraat', since: 1650, bagId: '0457300000000097', lines: [[[5.04224, 52.30699], [5.04368, 52.30762]]] }),
];

/** The street list says that Tussen Kadijken was called Kerkstraat until some year between 1850 and 1870. */
const KADIJKEN_TTL = `
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix schema: <https://schema.org/> .
@prefix sem: <http://semanticweb.cs.vu.nl/2009/11/sem/> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix hg: <http://rdf.histograph.io/> .

<https://adamlink.nl/geo/street/tussen-kadijken/4536>
  a hg:Street, skos:Concept ;
  rdfs:label "Tussen Kadijken" ;
  skos:prefLabel "Tussen Kadijken" ;
  skos:altLabel "Tussen Kadijken", "Korte Kerkstraat", "Kerkstraat" ;
  schema:name [
    rdfs:label "Tussen Kadijken" ;
    sem:hasEarliestBeginTimeStamp "1943"^^xsd:gYear ;
    sem:hasLatestBeginTimeStamp "1943"^^xsd:gYear
  ], [
    rdfs:label "Korte Kerkstraat" ;
    sem:hasLatestBeginTimeStamp "1943"^^xsd:gYear
  ], [
    rdfs:label "Kerkstraat" ;
    sem:hasEarliestEndTimeStamp "1850"^^xsd:gYear ;
    sem:hasLatestEndTimeStamp "1870"^^xsd:gYear
  ] .

<https://adamlink.nl/geo/street/kerkstraat/2355>
  a hg:Street, skos:Concept ;
  rdfs:label "Kerkstraat" ;
  skos:prefLabel "Kerkstraat" ;
  schema:name [ rdfs:label "Kerkstraat" ], [ rdfs:label "Kerkstr." ] .
`;

describe('D2: one name on several streets', () => {
  const years = nameYearsFromTurtle(KADIJKEN_TTL);
  const ctx = context({ streets: KERKSTRATEN, nameUntil: (uri, name) => years.get(uri)?.get(name) });

  it('reads from the street list until which year a street had a former name', () => {
    expect(years.get(KERK.kadijken)?.get('kerkstraat')).toBe(1870);
    expect(years.get(KERK.kadijken)?.get('korte kerkstraat')).toBeUndefined();
    expect(years.get(KERK.now)).toBeUndefined();
  });

  it('finds Kerkstraat: the street of Amsterdam that has the name today', () => {
    const { placement, why } = placeRecord(record({ title: 'Kerkstraat 12', source: 'commons-other', yearFrom: 1950, yearTo: 1955 }), ctx);
    expect(why).toBe('text: title');
    expect(placement).toMatchObject({ precision: 'street', streetUris: [KERK.now] });
  });

  it('looks at the last year of the image, not the middle one, for a street that lost the name', () => {
    // 1840-1880: the middle lies before 1870, the end does not. Tussen Kadijken is out of the race.
    const late = placeRecord(record({ title: 'Kerkstraat', source: 'commons-other', yearFrom: 1840, yearTo: 1880 }), ctx);
    expect(late.placement).toMatchObject({ precision: 'street', streetUris: [KERK.now] });
    // 1840-1868: Tussen Kadijken may still have been "Kerkstraat" in every one of those years.
    expect(placeRecord(record({ title: 'Kerkstraat', source: 'commons-other', yearFrom: 1840, yearTo: 1868 }), ctx)).toEqual({ why: 'ambiguous name' });
  });

  it('never takes the Kerkstraat of Weesp for a caption that does not name Weesp', () => {
    const { placement } = placeRecord(record({ title: 'Gezicht in de Kerkstraat', source: 'commons-other' }), ctx);
    expect(placement?.streetUris).toEqual([KERK.now]);
  });

  it('leaves the Kerkstraat of another town alone', () => {
    // "in Eemnes" says outright that the image shows another town; in the other two the town only stands near the name.
    const titles: [string, string][] = [
      ['De Kerkstraat in Eemnes', 'other town'],
      ['Rijnsburg (ZH), Kerkstraat 19, Grote Kerk of Laurentius Kerk, detail van de gevel', 'no place'],
      ['Kerkstraat, Bolsward, kantoor van de gemeente ontvanger', 'no place'],
    ];
    for (const [title, why] of titles) {
      expect(placeRecord(record({ title, source: 'commons-other', yearFrom: 1950, yearTo: 1950 }), ctx), title).toEqual({ why });
    }
  });

  it('takes the Kerkstraat of Weesp when the caption names Weesp', () => {
    const { placement } = placeRecord(record({ title: 'Kerkstraat te Weesp', source: 'commons-other', yearFrom: 1950, yearTo: 1950 }), ctx);
    expect(placement).toMatchObject({ precision: 'street', streetUris: [KERK.weesp] });
  });
});

// ---------------------------------------------------------------------------------------------
// D10: thesaurus terms in place labels

const RINGSLOOT = ST + 'ringsloot-bijlmermeer/6003';
const PRINSENGRACHT = ST + 'prinsengracht/3684';

describe('D10: thesaurus terms in place labels', () => {
  const ctx = context({
    streets: [
      // The street list knows the ring ditch of the polder by the name of the polder as well.
      street({ uri: RINGSLOOT, name: 'Ringsloot (Bijlmermeer)', altNames: ['Bijlmermeer'], until: 1971, lines: [[[4.9480, 52.3270], [4.9560, 52.3300]]] }),
      street({ uri: PRINSENGRACHT, name: 'Prinsengracht', since: 1612, lines: [[[4.8836, 52.3800], [4.8850, 52.3645]]] }),
    ],
  });

  it('never reads a street out of "Amsterdam Bijlmermeer (Netherlands)"', () => {
    const { placement } = placeRecord(record({ title: '[Poster.]', source: 'adamnet-iisg', yearFrom: 1960, yearTo: 1960 }, [text('place-label', 'Amsterdam Bijlmermeer (Netherlands)')]), ctx);
    expect(placement?.precision).not.toBe('street');
    expect(placement?.streetUris ?? []).toEqual([]);
  });

  it('never reads a street out of a term marked [TOPTERM], in capitals or not', () => {
    for (const label of ['Amsterdam - Prinsengracht [TOPTERM]', 'Amsterdam Prinsengracht [topterm]', 'Prinsengracht (Netherlands)']) {
      expect(placeRecord(record({ title: 'Poppenkast' }, [text('place-label', label)]), ctx), label).toEqual({ why: 'no place' });
    }
  });

  it('still reads the other place labels of the record', () => {
    const hints = [text('place-label', 'Amsterdam topografie [topterm]'), text('place-label', 'Prinsengracht'), text('place-label', 'grachtengordel')];
    const { placement, why } = placeRecord(record({ title: 'Aalmoezeniersweeshuis' }, hints), ctx);
    expect(why).toBe('text: place-label');
    expect(placement).toMatchObject({ precision: 'street', streetUris: [PRINSENGRACHT] });
  });
});

// ---------------------------------------------------------------------------------------------
// D1, D3, D4: areas and short names read from the text

const BU = 'https://adamlink.nl/geo/building/';
const DAM = ST + 'dam/880';
const IJ_KEY = 'wd:Q338137';
const BIJLMER_KEY = 'wd:Q128498';
const SCHREIERSTOREN = BU + 'schreierstoren/1238';
const TOWN_HALLS: FakeBuilding[] = [
  { uri: BU + 'paleis-op-de-dam/1221', name: 'Paleis op de Dam', altNames: ['Koninklijk Paleis', 'Stadhuis', 'Stadhuis op de Dam'], point: [4.8913419, 52.3731525] },
  { uri: BU + 'prinsenhof/218', name: 'Prinsenhof', point: [4.8955863, 52.3707927] },
  { uri: BU + 'stadhuismuziektheater/1242', name: 'Stadhuis-Muziektheater', point: [4.9008516, 52.3678143] },
];

describe('D1, D3, D4: areas and short names in the text', () => {
  const ctx = context({
    streets: [
      street({ uri: DAM, name: 'Dam', lines: [[[4.8922, 52.3731], [4.8936, 52.3731]]] }),
      street({ uri: PRINSENGRACHT, name: 'Prinsengracht', since: 1612, lines: [[[4.8836, 52.3800], [4.8850, 52.3645]]] }),
      street({ uri: RINGSLOOT, name: 'Ringsloot (Bijlmermeer)', altNames: ['Bijlmermeer'], until: 1971, lines: [[[4.9480, 52.3270], [4.9560, 52.3300]]] }),
    ],
    buildings: [{ uri: SCHREIERSTOREN, name: 'Schreierstoren', point: [4.9022, 52.3766] }, ...TOWN_HALLS],
  });

  it('puts "Tramverkeer op de Dam" on the Dam', () => {
    const { placement, why } = placeRecord(record({ title: 'Tramverkeer op de Dam', source: 'commons-other' }), ctx);
    expect(why).toBe('text: title');
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [DAM] });
  });

  it('gives an image of the IJ area precision, with the key and the name of the water', () => {
    const { placement, why } = placeRecord(record({ title: 'Schepen voor anker' }, [text('place-label', 'IJ')]), ctx);
    expect(why).toBe('text: place-label');
    expect(placement).toEqual({ precision: 'area', method: 'area', lon: 4.91642, lat: 52.37976, streetUris: [], areaKey: IJ_KEY, areaName: 'IJ' });
  });

  it('reads "het Y" in a title as the same water', () => {
    const { placement } = placeRecord(record({ title: 'Gezicht op Amsterdam vanaf het Y', source: 'rijksmuseum', yearFrom: 1690, yearTo: 1700 }), ctx);
    expect(placement).toMatchObject({ precision: 'area', areaKey: IJ_KEY, areaName: 'IJ' });
  });

  it('shows the area where the table of Wikidata positions puts it, when that table knows it', () => {
    const withTable = { ...ctx, wikidataCoords: new Map<string, [number, number]>([['Q338137', [4.9, 52.38]]]) };
    expect(placeRecord(record({ title: 'Het IJ' }), withTable).placement).toMatchObject({ precision: 'area', lon: 4.9, lat: 52.38 });
  });

  it('gives Bijlmermeer area precision, not the ring ditch of the polder', () => {
    const { placement } = placeRecord(record({ title: 'Nieuwbouw', yearFrom: 1972, yearTo: 1972 }, [text('place-label', 'Bijlmermeer')]), ctx);
    expect(placement).toEqual({ precision: 'area', method: 'area', lon: 4.96528, lat: 52.31861, streetUris: [], areaKey: BIJLMER_KEY, areaName: 'Bijlmermeer' });
  });

  it('reads the area out of the thesaurus term "Amsterdam Bijlmermeer (Netherlands)", but no street', () => {
    const { placement } = placeRecord(record({ title: '[Poster.]', source: 'adamnet-iisg' }, [text('place-label', 'Amsterdam Bijlmermeer (Netherlands)')]), ctx);
    expect(placement).toMatchObject({ precision: 'area', areaKey: BIJLMER_KEY, streetUris: [] });
  });

  it('prefers a street or building that any field names to the area', () => {
    const tower = placeRecord(record({ title: 'Het IJ met de Schreierstoren' }, [text('place-label', 'IJ')]), ctx);
    expect(tower.placement).toMatchObject({ precision: 'address', method: 'building', lon: 4.9022, lat: 52.3766 });
    expect(tower.why).toBe('text: title');
    const canal = placeRecord(record({ title: 'Nieuwbouw' }, [text('place-label', 'Bijlmermeer'), text('description', 'Gezien vanaf de Prinsengracht')]), ctx);
    expect(canal.placement).toMatchObject({ precision: 'street', streetUris: [PRINSENGRACHT] });
  });

  it('cannot place a text that names two areas', () => {
    expect(placeRecord(record({ title: 'Kaart van het IJ en de Bijlmermeer' }), ctx)).toEqual({ why: 'several places' });
  });

  it('puts "Stadhuis" where the town hall stood in the years of the image', () => {
    const at = (yearFrom: number, yearTo: number) => placeRecord(record({ title: 'Het Stadhuis', source: 'commons-other', yearFrom, yearTo }), ctx).placement;
    expect(at(1700, 1710)).toMatchObject({ precision: 'address', method: 'building', lon: 4.8913419, lat: 52.3731525 });
    expect(at(1935, 1935)).toMatchObject({ precision: 'address', method: 'building', lon: 4.8955863, lat: 52.3707927 });
    expect(at(1995, 1995)).toMatchObject({ precision: 'address', method: 'building', lon: 4.9008516, lat: 52.3678143 });
  });

  it('cannot place "Stadhuis" without a year', () => {
    expect(placeRecord(record({ title: 'Het Stadhuis', source: 'commons-other' }), ctx)).toEqual({ why: 'ambiguous name' });
  });

  it('does not move a print or drawing of the old town hall to the Prinsenhof because it was made after 1808', () => {
    // A print of 1816 of what happened on the Dam in 1806.
    const print = placeRecord(record({ title: 'Overbrengen der Zegetekenen op het Stadhuis te Amsterdam den 1. Aug. 1806', kind: 'print', yearFrom: 1816, yearTo: 1816 }), ctx);
    expect(print).toEqual({ why: 'ambiguous name' });
    // A drawing of 1929-1930 whose caption names the palace itself.
    const drawing = placeRecord(record({ title: 'Torso van de Atlas in de Burgerzaal en op de achtergevel van het Stadhuis / Paleis op de Dam', kind: 'drawing', yearFrom: 1929, yearTo: 1930 }), ctx);
    expect(drawing.why).toBe('text: title');
    expect(drawing.placement).toMatchObject({ precision: 'address', method: 'building', lon: 4.8913419, lat: 52.3731525 });
    // Made up to 1808: the building on the Dam, whatever kind of image.
    const old = placeRecord(record({ title: 'Het Stadhuis', kind: 'print', yearFrom: 1700, yearTo: 1710 }), ctx);
    expect(old.placement).toMatchObject({ precision: 'address', method: 'building', lon: 4.8913419, lat: 52.3731525 });
  });

  it('goes by the year of a photograph or postcard, which shows its own time', () => {
    for (const kind of ['photo', 'postcard'] as const) {
      const { placement } = placeRecord(record({ title: 'Ontvangst op Stadhuis', kind, yearFrom: 1953, yearTo: 1953 }), ctx);
      expect(placement, kind).toMatchObject({ precision: 'address', method: 'building', lon: 4.8955863, lat: 52.3707927 });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// D8: positions from Wikidata or the building list: a structure is an address, the rest an area

const wikidataHint = (qid: string, label?: string): PlaceHint => (label === undefined ? { type: 'wikidata', qid } : { type: 'wikidata', qid, label });
const buildingHint = (uri: string): PlaceHint => ({ type: 'adamlink-building', uri });

/** Items of the museum records with the positions that the table of Wikidata positions gives them. */
const ITEMS: Record<string, { label: string; at: [number, number] }> = {
  Q338137: { label: 'IJ', at: [4.91642, 52.37976] },
  Q2083061: { label: 'Kostverlorenvaart', at: [4.8611, 52.3622] },
  Q1936132: { label: 'Watergraafsmeer', at: [4.9353, 52.3511] },
  Q988087: { label: 'Plantagebuurt', at: [4.9117, 52.3667] },
  Q2428755: { label: 'Kattenburg', at: [4.9211, 52.3722] },
  Q3018576: { label: 'Sloterdijk', at: [4.8444, 52.3878] },
  Q2234321: { label: 'Nieuwendam', at: [4.9453, 52.3906] },
  Q2564603: { label: 'Bickerseiland', at: [4.8892, 52.3856] },
  Q128498: { label: 'Bijlmer', at: [4.96528, 52.31861] },
  Q713124: { label: 'Artis', at: [4.9158, 52.3661] },
  Q2688145: { label: 'De Liefde', at: [4.8711, 52.3683] },
  Q883126: { label: 'Blauwbrug', at: [4.9011, 52.3675] },
  Q1976404: { label: 'Muiderpoort', at: [4.9214, 52.3608] },
  Q1817103: { label: 'Stadsschouwburg', at: [4.8822, 52.3642] },
  Q1350750: { label: 'Basiliek van de Heilige Nicolaas', at: [4.9003, 52.3767] },
  Q15624921: { label: 'Vondelmonument', at: [4.8736, 52.3586] },
  Q2798006: { label: 'Oudekerkstoren', at: [4.8981, 52.3742] },
  Q2200025: { label: 'Weesperpoortstation', at: [4.9069, 52.3597] },
  Q19838487: { label: 'Stadhuis van Amsterdam (14e eeuw-1652)', at: [4.8914, 52.3731] },
  Q473851: { label: 'Nationaal Monument op de Dam', at: [4.8931, 52.3728] },
};
const AEMSTELPARK = BU + 'gijsbrecht-van-aemstelpark/9050';
const OOSTERBEGRAAFPLAATS = BU + 'nieuwe-oosterbegraafplaats/9051';
const METRO = BU + 'metrostation-weesperplein/9052';

describe('D8: a structure is an address, a water or neighbourhood an area', () => {
  const ctx = context({
    streets: [street({ uri: PRINSENGRACHT, name: 'Prinsengracht', since: 1612, wikidata: 'Q1418885', lines: [[[4.8836, 52.3800], [4.8850, 52.3645]]] })],
    buildings: [
      { uri: AEMSTELPARK, name: 'Gijsbrecht van Aemstelpark', point: [4.8611, 52.3303] },
      { uri: OOSTERBEGRAAFPLAATS, name: 'Nieuwe Oosterbegraafplaats', point: [4.9406, 52.3464] },
      { uri: METRO, name: 'Metrostation Weesperplein', point: [4.9078, 52.3611] },
    ],
    wikidataCoords: new Map(Object.entries(ITEMS).map(([qid, item]) => [qid, item.at])),
  });
  const placeItem = (...qids: string[]) => placeRecord(record({ title: 'Gezicht', source: 'rijksmuseum' }, qids.map((qid) => wikidataHint(qid, ITEMS[qid].label))), ctx);

  it('gives area precision to a water, a neighbourhood, an island, a polder and a former village', () => {
    for (const qid of ['Q338137', 'Q2083061', 'Q1936132', 'Q988087', 'Q2428755', 'Q3018576', 'Q2234321', 'Q2564603']) {
      const { placement, why } = placeItem(qid);
      expect(why, ITEMS[qid].label).toBe('wikidata area');
      expect(placement, ITEMS[qid].label).toEqual({ precision: 'area', method: 'area', lon: ITEMS[qid].at[0], lat: ITEMS[qid].at[1], streetUris: [], areaKey: `wd:${qid}`, areaName: ITEMS[qid].label });
    }
  });

  it('gives the Bijlmermeer one key and one name, from the text or from the item', () => {
    expect(placeItem('Q128498').placement).toMatchObject({ precision: 'area', areaKey: BIJLMER_KEY, areaName: 'Bijlmermeer' });
  });

  it('gives address precision to a bridge, a gate, a theatre, a church, a statue, a tower and a station', () => {
    for (const qid of ['Q883126', 'Q1976404', 'Q1817103', 'Q1350750', 'Q15624921', 'Q2798006', 'Q2200025', 'Q19838487', 'Q473851']) {
      const { placement, why } = placeItem(qid);
      expect(why, ITEMS[qid].label).toBe('wikidata coordinates');
      expect(placement, ITEMS[qid].label).toEqual({ precision: 'address', method: 'coords', lon: ITEMS[qid].at[0], lat: ITEMS[qid].at[1], streetUris: [] });
    }
  });

  it('gives area precision when the name does not say what the item is', () => {
    expect(placeItem('Q713124').placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q713124', areaName: 'Artis' });
    expect(placeItem('Q2688145').placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q2688145', areaName: 'De Liefde' });
    const unnamed = placeRecord(record({ title: 'Gezicht', source: 'rijksmuseum' }, [wikidataHint('Q883126')]), ctx);
    expect(unnamed.placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q883126', areaName: 'Q883126' });
  });

  it('takes the structure when a record links a structure and an area', () => {
    expect(placeItem('Q338137', 'Q883126').placement).toMatchObject({ precision: 'address', method: 'coords', lon: 4.9011 });
  });

  it('takes the first area when a record links several', () => {
    expect(placeItem('Q2428755', 'Q338137').placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q2428755' });
  });

  it('puts a record with a linked street and a linked area on the street', () => {
    const { placement, why } = placeRecord(record({ title: 'Gezicht', source: 'rijksmuseum' }, [wikidataHint('Q338137', 'IJ'), wikidataHint('Q1418885', 'Prinsengracht')]), ctx);
    expect(why).toBe('linked street');
    expect(placement).toMatchObject({ precision: 'street', streetUris: [PRINSENGRACHT] });
  });

  it('prefers the linked area to what the title says', () => {
    const { placement } = placeRecord(record({ title: 'Schepen op het IJ bij de Prinsengracht', source: 'rijksmuseum' }, [wikidataHint('Q338137', 'IJ')]), ctx);
    expect(placement).toMatchObject({ precision: 'area', areaKey: IJ_KEY });
  });

  it('gives area precision to a park or a cemetery of the building list, linked or named in the text', () => {
    const linked = placeRecord(record({ title: 'Wandelaars' }, [buildingHint(AEMSTELPARK)]), ctx);
    expect(linked.why).toBe('linked area');
    expect(linked.placement).toEqual({ precision: 'area', method: 'area', lon: 4.8611, lat: 52.3303, streetUris: [], areaKey: AEMSTELPARK, areaName: 'Gijsbrecht van Aemstelpark' });
    const named = placeRecord(record({ title: 'Graven op de Nieuwe Oosterbegraafplaats', source: 'commons-other' }), ctx);
    expect(named.why).toBe('text: title');
    expect(named.placement).toMatchObject({ precision: 'area', areaKey: OOSTERBEGRAAFPLAATS, areaName: 'Nieuwe Oosterbegraafplaats' });
  });

  it('keeps a building of the list whose name ends on a square an address', () => {
    expect(placeRecord(record({ title: 'Perron' }, [buildingHint(METRO)]), ctx).placement).toMatchObject({ precision: 'address', method: 'building' });
  });
});

describe('an area whose marker is set by hand', () => {
  // The table of positions gives the river one point for its whole length. For the Amstel that
  // point lies near Nes aan de Amstel, about 9.5 km south of the Dam and outside the city.
  const RIVER_IN_TABLE: [number, number] = [4.8875, 52.2875];
  const DAM_SQUARE: [number, number] = [4.8932, 52.3731];
  const ctx = context({ wikidataCoords: new Map<string, [number, number]>([['Q185405', RIVER_IN_TABLE], ['Q338137', [4.91642, 52.37976]]]) });
  const river = (c: PlaceContext) => placeRecord(record({ title: 'Gezicht op de Amstel', source: 'rijksmuseum' }, [wikidataHint('Q185405', 'Amstel (rivier)')]), c);

  it('shows the Amstel in town, at the Magere Brug, not where the table of positions puts the river', () => {
    const { placement, why } = river(ctx);
    expect(why).toBe('wikidata area');
    expect(placement).toEqual({ precision: 'area', method: 'area', lon: 4.90234, lat: 52.36358, streetUris: [], areaKey: 'wd:Q185405', areaName: 'Amstel (rivier)' });
    expect(distanceM(placement!.lon, placement!.lat, DAM_SQUARE[0], DAM_SQUARE[1])).toBeLessThan(1500);
    expect(distanceM(RIVER_IN_TABLE[0], RIVER_IN_TABLE[1], DAM_SQUARE[0], DAM_SQUARE[1])).toBeGreaterThan(9000);
  });

  it('shows it there too when the table of positions does not have the river', () => {
    expect(river(context({ wikidataCoords: new Map() })).placement).toMatchObject({ precision: 'area', lon: 4.90234, lat: 52.36358, areaKey: 'wd:Q185405' });
    expect(river(context()).placement).toMatchObject({ precision: 'area', lon: 4.90234, lat: 52.36358, areaKey: 'wd:Q185405' });
  });

  it('leaves every other area where the table of positions puts it', () => {
    const { placement } = placeRecord(record({ title: 'Gezicht', source: 'rijksmuseum' }, [wikidataHint('Q338137', 'IJ')]), ctx);
    expect(placement).toMatchObject({ precision: 'area', lon: 4.91642, lat: 52.37976, areaKey: 'wd:Q338137' });
  });

  it('still puts a record that also links a street on that street', () => {
    const withStreet = context({
      streets: [street({ uri: PRINSENGRACHT, name: 'Prinsengracht', since: 1612, wikidata: 'Q1418885', lines: [[[4.8836, 52.3800], [4.8850, 52.3645]]] })],
      wikidataCoords: new Map<string, [number, number]>([['Q185405', RIVER_IN_TABLE]]),
    });
    const { placement } = placeRecord(record({ title: 'Gezicht', source: 'rijksmuseum' }, [wikidataHint('Q185405', 'Amstel (rivier)'), wikidataHint('Q1418885', 'Prinsengracht')]), withStreet);
    expect(placement).toMatchObject({ precision: 'street', streetUris: [PRINSENGRACHT] });
  });
});

// ---------------------------------------------------------------------------------------------
// The address tables behind D5, D6, D7 and D9: the real rows of the cases, rounded

const pointUri = (n: number): string => `https://hisgis.nl/resource/atm/lp-${n}`;
const pointHint = (n: number): PlaceHint => ({ type: 'hisgis-point', uri: pointUri(n) });

const MIDDENWEG = ST + 'middenweg/2976';
const HEMWEG = ST + 'hemweg/1728';
const SCHAPENSTEEG = ST + 'schapensteeg/3975';
const KORTE_WAGENSTRAAT = ST + 'korte-wagenstraat/2493';
const HANDELSKADE = ST + 'oostelijke-handelskade/3310';
const RONTGENSTRAAT = ST + 'rontgenstraat/3874';
const WILHELMINASTRAAT = ST + 'wilhelminastraat/5031';
const BOERENWETERING = ST + 'boerenwetering/6661';
const GANZENHOEF = ST + 'ganzenhoef/1431';
const DIEMEN = ST + 'diemen/5816';
const KEIZERSGRACHT = ST + 'keizersgracht/2337';
const PRETORIUSSTRAAT = ST + 'pretoriusstraat/3634';
const MIDDENWEG_WEST = ST + 'middenweg/8164';
const WANDELWEG = ST + 'zuidelijke-wandelweg/5195';
const HASSELAARSTRAAT = ST + 'kenau-simons-hasselaarstraat/2347';
const ELDORADO = ST + 'eldorado/6433';
const UTOPIA = ST + 'utopia/6620';

const BOOK_STREETS: Street[] = [
  street({ uri: MIDDENWEG, name: 'Middenweg', altNames: ['Middenlaan'], since: 1629, bagId: '0363300000004332', lines: [[[4.93055, 52.35375], [4.94897, 52.3423]]] }),
  street({ uri: HEMWEG, name: 'Hemweg', since: 1960, bagId: '0363300000003375', lines: [[[4.81627, 52.41922], [4.82624, 52.41722]]] }),
  street({ uri: SCHAPENSTEEG, name: 'Schapensteeg', since: 1593, bagId: '0363300000004472', lines: [[[4.89486, 52.36585], [4.89518, 52.36647]]] }),
  street({ uri: KORTE_WAGENSTRAAT, name: 'Korte Wagenstraat', altNames: ['Schapensteeg'], since: 1909, bagId: '0363300000004096', lines: [[[4.88293, 52.38415], [4.88345, 52.38385]]] }),
  street({ uri: HANDELSKADE, name: 'Oostelijke Handelskade', since: 1883, bagId: '0363300000004726', lines: [[[4.92902, 52.37509], [4.9354, 52.37437]]] }),
  street({ uri: RONTGENSTRAAT, name: 'Röntgenstraat', altNames: ['Wilhelminastraat'], since: 1904, bagId: '0363300000004413', lines: [[[4.93785, 52.34808], [4.9390, 52.3490]]] }),
  street({ uri: WILHELMINASTRAAT, name: 'Wilhelminastraat', since: 1894, bagId: '0363300000004888', lines: [[[4.85791, 52.36005], [4.86747, 52.36263]]] }),
  street({ uri: PRETORIUSSTRAAT, name: 'Pretoriusstraat', since: 1900, bagId: '0363300000004400', lines: [[[4.9210, 52.3540], [4.9290, 52.3560]]] }),
  street({ uri: KEIZERSGRACHT, name: 'Keizersgracht', since: 1615, bagId: '0363300000004136', lines: [[[4.8858, 52.3797], [4.8846, 52.3700], [4.8870, 52.3660], [4.8990, 52.3640]]] }),
  // The other Middenweg, in the west of the town: the tables of 1876 and 1909 file its houses under the first.
  street({ uri: MIDDENWEG_WEST, name: 'Middenweg', altNames: ['Midden weg'], since: 1874, until: 1919, lines: [[[4.8750865, 52.3792538], [4.8736864, 52.3774953], [4.8722112, 52.3757858], [4.8707092, 52.3754518], [4.8695612, 52.3743056]]] }),
  // A path that was longer once: today's line is its east end.
  street({ uri: WANDELWEG, name: 'Zuidelijke Wandelweg', since: 1920, bagId: '0363300000005579', lines: [[[4.8941282, 52.3383872], [4.9013574, 52.3380833], [4.9061996, 52.3367189]]] }),
  // A street of 1955 to which the tables of 1876 and 1909 give houses in the old town, 6 km away.
  street({ uri: HASSELAARSTRAAT, name: 'Kenau Simons Hasselaarstraat', since: 1955, bagId: '0363300000003986', lines: [[[4.8027263, 52.38095], [4.8064739, 52.3810146]]] }),
  // Streets that the street list knows without a line.
  street({ uri: BOERENWETERING, name: 'Boerenwetering' }),
  street({ uri: GANZENHOEF, name: 'Ganzenhoef', since: 1972, wikidata: 'Q19118700' }),
  street({ uri: ELDORADO, name: 'Eldorado', since: 2013, bagId: '0363300011951181' }),
  street({ uri: UTOPIA, name: 'Utopia', bagId: '0363300003682803', wikidata: 'Q116558839' }),
  street({ uri: DIEMEN, name: 'Diemen' }),
];

/** Historical rows: street -> house number -> `[year of the table, lon, lat]`, oldest first. */
const HIST: Record<string, Record<string, [number, number, number][]>> = {
  [MIDDENWEG]: {
    // The rows of 1876 and 1909 belong to another Middenweg, 4.5 and 6.8 km away.
    '2': [[1876, 4.87533, 52.37967], [1909, 4.87833, 52.40835]],
    '4': [[1876, 4.87540, 52.37960]],
    '72': [[1876, 4.87159, 52.37572], [1943, 4.93353, 52.35115]],
    '74': [[1943, 4.93370, 52.35105]],
  },
  // Every row of the Hemweg lies on the old Hemweg, 3.8 km from the street that has the name now.
  [HEMWEG]: { '40': [[1943, 4.87186, 52.39719]], '42': [[1943, 4.87200, 52.39710]] },
  [SCHAPENSTEEG]: {
    '1': [[1943, 4.8951, 52.36627]],
    // This row lies in the Korte Wagenstraat, which was called Schapensteeg too.
    '2': [[1909, 4.88334, 52.38399]],
  },
  [KORTE_WAGENSTRAAT]: { '2': [[1943, 4.88334, 52.38399]] },
  // The quay was longer once: these rows lie 1.2 km from today's line, each within reach of the next.
  [HANDELSKADE]: {
    '1': [[1909, 4.91194, 52.37592], [1943, 4.91293, 52.37816]],
    '2': [[1909, 4.91191, 52.37602]],
    '10': [[1909, 4.9155, 52.3758]],
    '20': [[1909, 4.9195, 52.3756]],
    '30': [[1909, 4.9235, 52.3754]],
    '40': [[1909, 4.9272, 52.3752]],
  },
  [RONTGENSTRAAT]: { '2': [[1943, 4.93843, 52.34857]], '4': [[1943, 4.93850, 52.34865]] },
  [WILHELMINASTRAAT]: { '1': [[1909, 4.86709, 52.36242], [1943, 4.86709, 52.36242]], '2': [[1943, 4.86704, 52.36259]] },
  [PRETORIUSSTRAAT]: { '10': [[1909, 4.9220, 52.3543]] },
  [KEIZERSGRACHT]: {
    // One number, three tables, three spots: the canal was renumbered.
    '100': [[1876, 4.8850, 52.3770], [1909, 4.8848, 52.3740], [1943, 4.8847, 52.3720]],
    '102': [[1876, 4.8850, 52.3768]],
    '104a': [[1943, 4.8847, 52.3716]],
  },
  [BOERENWETERING]: { '1': [[1909, 4.8870, 52.3540]], '3': [[1909, 4.8872, 52.3536]], '5': [[1909, 4.8876, 52.3530]] },
  // Numbers 30 and 43 stood on the part of the path that is gone, 1.1 and 1.5 km to the west.
  [WANDELWEG]: { '3': [[1943, 4.9053846, 52.3364502]], '29': [[1943, 4.9027236, 52.3372916]], '30': [[1943, 4.8833488, 52.3408462]], '43': [[1943, 4.8778574, 52.3405073]] },
  [HASSELAARSTRAAT]: { '9': [[1876, 4.8972102, 52.3772197], [1909, 4.8972102, 52.3772197]], '15': [[1876, 4.8970391, 52.3771502], [1909, 4.8970391, 52.3771502], [1943, 4.8970391, 52.3771502]] },
};

/** Today's register: register number of the street -> house number -> `[lon, lat]`. */
const REGISTER: Record<string, Record<string, [number, number]>> = {
  '0363300000004332': { '72': [4.93352, 52.35115], '74': [4.93370, 52.35104] },
  '0363300000003375': { '5': [4.8200, 52.4185] },
  '0363300000004472': { '1': [4.89512, 52.36625], '2': [4.89502, 52.36634] },
  '0363300000004726': { '1': [4.92862, 52.37564] },
  '0363300000004413': { '2': [4.93843, 52.34856] },
  '0363300000004888': { '1': [4.86712, 52.36242], '2': [4.86704, 52.36259] },
  '0363300000004136': { '100': [4.8846, 52.3700], '102': [4.8846, 52.3698], '104': [4.8846, 52.3696], '300': [4.8870, 52.3660] },
  '0363300000005579': { '3': [4.9053365, 52.3364728], '30': [4.899799, 52.3383555] },
  '0363300000003986': { '9': [4.805612, 52.3809277], '15': [4.8049514, 52.3809064] },
  '0363300011951181': { '1': [4.9342419, 52.358086], '2': [4.9340129, 52.3578468], '3': [4.9343041, 52.3580117] },
};

const bookStreets = makeStreets(BOOK_STREETS);
const book = makeAddressBook({ hist: HIST, register: REGISTER }, bookStreets);
/** The address points of the records below: number -> corrected position. */
const POINTS: Record<string, [number, number]> = {
  [pointUri(1)]: [4.87159, 52.37572], // where the table of 1876 puts "Middenweg 72"
  [pointUri(2)]: [4.91194, 52.37592], // Oostelijke Handelskade 1 in 1909
  [pointUri(3)]: [4.86704, 52.36259], // Wilhelminastraat 2 in 1943
  [pointUri(4)]: [4.9220, 52.3543], // Pretoriusstraat 10
  [pointUri(5)]: [4.93353, 52.35115], // Middenweg 72 in 1943
};
const bookCtx: PlaceContext = {
  streets: bookStreets,
  buildings: makeBuildings([]),
  geocoder: makeGeocoder({ points: POINTS }),
  wikidataCoords: new Map<string, [number, number]>([
    ['Q19118700', [4.9692, 52.3223]],
    ['Q116558839', [4.9299859, 52.3575728]],
  ]),
  addresses: book,
};

describe('D9: a linked street without a line', () => {
  it('shows the street at the centre of its known addresses', () => {
    const { placement, why } = placeRecord(record({ title: 'Boerenwetering' }, [streetHint(BOERENWETERING)]), bookCtx);
    expect(why).toBe('linked street');
    expect(placement).toEqual({ precision: 'street', method: 'street', lon: 4.8872, lat: 52.3536, streetUris: [BOERENWETERING] });
  });

  it('else shows it where Wikidata puts the street', () => {
    const { placement } = placeRecord(record({ title: 'Ganzenhoef' }, [streetHint(GANZENHOEF)]), bookCtx);
    expect(placement).toEqual({ precision: 'street', method: 'street', lon: 4.9692, lat: 52.3223, streetUris: [GANZENHOEF] });
  });

  it('else keeps the record off the map, as before', () => {
    // The street list has a "street" called Diemen without a line: that record is of another town.
    expect(placeRecord(record({ title: 'Diemen' }, [streetHint(DIEMEN)]), bookCtx)).toEqual({ why: 'other town' });
    const without = { ...bookCtx, addresses: undefined, wikidataCoords: undefined };
    expect(placeRecord(record({ title: 'Ganzenhoef' }, [streetHint(GANZENHOEF)]), without)).toEqual({ why: 'no geometry' });
  });

  it('never makes an address of such a position', () => {
    const { placement } = placeRecord(record({ title: 'Boerenwetering 99' }, [streetHint(BOERENWETERING)]), bookCtx);
    expect(placement?.precision).toBe('street');
  });

  it('does the same for a street that a place label names: the source says there what the image is about, like a link', () => {
    // A museum drawing "Gezicht op de Boerenwetering" with the place label "Boerenwetering".
    const { placement, why } = placeRecord(record({ title: 'Gezicht op de overhaal', source: 'rijksmuseum', kind: 'drawing', yearFrom: 1723, yearTo: 1760 }, [text('place-label', 'Boerenwetering')]), bookCtx);
    expect(why).toBe('text: place-label');
    expect(placement).toEqual({ precision: 'street', method: 'street', lon: 4.8872, lat: 52.3536, streetUris: [BOERENWETERING] });
  });

  it('does not do it for a street that only a title or description names: such a street stays off the map, as before', () => {
    // The names of such entries are also words and names of other things; real captions:
    for (const [title, year] of [
      ['Persconferentie door de oprichters van omroep Eldorado Radio en TV-station', 1968],
      ["Het bronzen kunstwerk met de titel 'Searching for Utopia' wordt op een dieplader geplaatst", 2012],
      ['Flats aan de Ganzenhoef', 1980],
    ] as const) {
      expect(placeRecord(record({ title, source: 'commons-other', yearFrom: year, yearTo: year }), bookCtx), title).toEqual({ why: 'no geometry' });
    }
  });

  it('shows a linked street of that kind at the middle of its addresses in the register', () => {
    const { placement } = placeRecord(record({ title: 'Nieuwbouw', yearFrom: 2015, yearTo: 2015 }, [streetHint(ELDORADO)]), bookCtx);
    expect(placement).toEqual({ precision: 'street', method: 'street', lon: 4.9342419, lat: 52.3580117, streetUris: [ELDORADO] });
  });

  it('still uses the position when the street that the text names is also linked', () => {
    const { placement } = placeRecord(record({ title: 'Gezicht' }, [streetHint(GANZENHOEF), streetHint(BOERENWETERING), text('description', 'Flats aan de Ganzenhoef')]), bookCtx);
    expect(placement).toMatchObject({ precision: 'street', streetUris: [GANZENHOEF, BOERENWETERING] });
  });

  it('uses the position of such a street to see whether the places of a caption lie together, and shows the image at one that has a line', () => {
    // Keizersgracht 100 (table of 1943) lies 2 km from the Boerenwetering: apart.
    const apart = placeRecord(record({ title: 'Keizersgracht 100 en de Boerenwetering', source: 'commons-other', yearFrom: 1950, yearTo: 1950 }), bookCtx);
    expect(apart).toEqual({ why: 'several places' });
    // The Utopia of the street list lies 150 m from the Pretoriusstraat of these lists: together, shown at the street with a line.
    const together = placeRecord(record({ title: 'Utopia en de Pretoriusstraat', source: 'commons-other', yearFrom: 1950, yearTo: 1950 }), { ...bookCtx, wikidataCoords: new Map<string, [number, number]>([['Q116558839', [4.9265, 52.3565]]]) });
    expect(together.why).toBe('text: title');
    expect(together.placement).toMatchObject({ precision: 'street', method: 'street', lon: 4.925, lat: 52.355 });
    expect(together.placement?.streetUris[0]).toBe(PRETORIUSSTRAAT);
  });

  it('falls back on the area that the text names when the street it names cannot be shown', () => {
    const hints = [text('place-label', 'Bijlmermeer')];
    const { placement, why } = placeRecord(record({ title: 'De nieuwe K-buurt nabij Ganzenhoef', yearFrom: 2007, yearTo: 2007 }, hints), bookCtx);
    expect(why).toBe('text: place-label');
    expect(placement).toMatchObject({ precision: 'area', areaKey: BIJLMER_KEY, areaName: 'Bijlmermeer', streetUris: [] });
    // The same when one field names both.
    const one = placeRecord(record({ title: 'Ganzenhoef in de Bijlmermeer', yearFrom: 2007, yearTo: 2007 }), bookCtx);
    expect(one.why).toBe('text: title');
    expect(one.placement).toMatchObject({ precision: 'area', areaKey: BIJLMER_KEY });
  });

  it('prefers a linked street with a line to one without when it chooses where to show the record', () => {
    const { placement } = placeRecord(record({ title: 'Gezicht' }, [streetHint(DIEMEN), streetHint(KEIZERSGRACHT)]), bookCtx);
    expect(placement?.streetUris[0]).toBe(KEIZERSGRACHT);
  });
});

describe('D7: the address table nearest in time', () => {
  const at = (title: string, yearFrom?: number, yearTo?: number) => placeRecord(record({ title, yearFrom, yearTo }, [streetHint(KEIZERSGRACHT)]), bookCtx).placement;

  it('takes the row of the table nearest to the middle of the years of the image', () => {
    expect(at('Keizersgracht 100', 1870, 1880)).toMatchObject({ method: 'housenumber-hist', lon: 4.885, lat: 52.377, houseNumber: '100' });
    expect(at('Keizersgracht 100', 1900, 1910)).toMatchObject({ method: 'housenumber-hist', lon: 4.8848, lat: 52.374 });
    expect(at('Keizersgracht 100', 1950, 1950)).toMatchObject({ method: 'housenumber-hist', lon: 4.8847, lat: 52.372 });
  });

  it('counts the register of today as the table of 2020', () => {
    // 1990 lies 47 years from the table of 1943 and 30 from the register.
    expect(at('Keizersgracht 100', 1990, 1990)).toMatchObject({ method: 'housenumber-bag', lon: 4.8846, lat: 52.37, houseNumber: '100' });
    // 1981 lies 38 years from 1943 and 39 from the register.
    expect(at('Keizersgracht 100', 1981, 1981)).toMatchObject({ method: 'housenumber-hist', lat: 52.372 });
  });

  it('takes the earlier table when two are as near', () => {
    // 1926 lies 17 years from 1909 and 17 from 1943.
    expect(at('Keizersgracht 100', 1926, 1926)).toMatchObject({ method: 'housenumber-hist', lat: 52.374 });
  });

  it('goes on to the next nearest table when the nearest does not have the number', () => {
    // 102 is in the table of 1876 and in the register only.
    expect(at('Keizersgracht 102', 1940, 1940)).toMatchObject({ method: 'housenumber-hist', lat: 52.3768 });
    expect(at('Keizersgracht 102', 1960, 1960)).toMatchObject({ method: 'housenumber-bag', lat: 52.3698 });
    expect(at('Keizersgracht 300', 1880, 1880)).toMatchObject({ method: 'housenumber-bag', lat: 52.366, houseNumber: '300' });
  });

  it('looks for the number without its letter in the nearest table before it tries the next table', () => {
    expect(at('Keizersgracht 100a', 1876, 1876)).toMatchObject({ method: 'housenumber-hist', lat: 52.377, houseNumber: '100' });
    expect(at('Keizersgracht 104A', 1950, 1950)).toMatchObject({ method: 'housenumber-hist', lat: 52.3716, houseNumber: '104a' });
    expect(at('Keizersgracht 104a', 2000, 2000)).toMatchObject({ method: 'housenumber-bag', lat: 52.3696, houseNumber: '104' });
  });

  it('does for an image without a year what it did before: the latest historical table, then the register', () => {
    expect(at('Keizersgracht 100')).toMatchObject({ method: 'housenumber-hist', lat: 52.372 });
    expect(at('Keizersgracht 300')).toMatchObject({ method: 'housenumber-bag', lat: 52.366 });
  });

  it('falls back to the street when no table has the number', () => {
    expect(at('Keizersgracht 999', 1900, 1900)).toMatchObject({ precision: 'street', streetUris: [KEIZERSGRACHT] });
  });
});

describe('D6: a house number that the historical table puts far from its street', () => {
  it('knows which rows are cut off from their street', () => {
    expect(book.isWrongRow(MIDDENWEG, '2', 1876)).toBe(true);
    expect(book.isWrongRow(MIDDENWEG, '2', 1909)).toBe(true);
    expect(book.isWrongRow(MIDDENWEG, '72', 1876)).toBe(true);
    expect(book.isWrongRow(MIDDENWEG, '72', 1943)).toBe(false);
    expect(book.isWrongRow(HEMWEG, '40', 1943)).toBe(true);
    expect(book.isWrongRow(SCHAPENSTEEG, '2', 1909)).toBe(true);
    expect(book.isWrongRow(SCHAPENSTEEG, '1', 1943)).toBe(false);
    expect(book.isWrongRow(KORTE_WAGENSTRAAT, '2', 1943)).toBe(false);
  });

  it('does not call rows wrong that lie far from the line but hang together with the street', () => {
    // Oostelijke Handelskade: 1.2 km from today's line, but one row of houses up to it.
    for (const number of ['1', '2', '10', '20', '30', '40']) expect(book.isWrongRow(HANDELSKADE, number, 1909), number).toBe(false);
  });

  it('Schapensteeg 2: takes the register of today, which lies on the street', () => {
    const { placement, why } = placeRecord(record({ title: 'Schapensteeg 2', yearFrom: 1905, yearTo: 1905 }, [streetHint(SCHAPENSTEEG)]), bookCtx);
    expect(why).toBe('linked street and house number');
    expect(placement).toEqual({ precision: 'address', method: 'housenumber-bag', lon: 4.89502, lat: 52.36634, streetUris: [SCHAPENSTEEG], houseNumber: '2' });
  });

  it('Middenweg 2: the register does not have the number, so the street', () => {
    const { placement, why } = placeRecord(record({ title: 'Middenweg 2', yearFrom: 1880, yearTo: 1880 }, [streetHint(MIDDENWEG)]), bookCtx);
    expect(why).toBe('linked street');
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [MIDDENWEG] });
    expect(distanceM(placement!.lon, placement!.lat, 4.93976, 52.348025)).toBeLessThan(5);
  });

  it('Middenweg 72 in 1880: the row of 1876 is wrong, the next table has the house on the street', () => {
    const { placement } = placeRecord(record({ title: 'Middenweg 72', yearFrom: 1880, yearTo: 1880 }, [streetHint(MIDDENWEG)]), bookCtx);
    expect(placement).toMatchObject({ precision: 'address', method: 'housenumber-hist', lon: 4.93353, lat: 52.35115, houseNumber: '72' });
  });

  it('Hemweg 40: no other table has the number, so the street', () => {
    const { placement } = placeRecord(record({ title: 'Hemweg 40', yearFrom: 1940, yearTo: 1940 }, [streetHint(HEMWEG)]), bookCtx);
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [HEMWEG] });
  });

  it('does the same for a street and number that only the text names', () => {
    const { placement } = placeRecord(record({ title: 'Schapensteeg 2', source: 'commons-other', yearFrom: 1905, yearTo: 1905 }), { ...bookCtx, streets: makeStreets(BOOK_STREETS.filter((s) => s.uri !== KORTE_WAGENSTRAAT)) });
    expect(placement).toMatchObject({ precision: 'address', method: 'housenumber-bag', lon: 4.89502, lat: 52.36634 });
  });

  it('keeps Oostelijke Handelskade 2 where the table of 1909 puts it', () => {
    const { placement } = placeRecord(record({ title: 'Oostelijke Handelskade 2', yearFrom: 1910, yearTo: 1910 }, [streetHint(HANDELSKADE)]), bookCtx);
    expect(placement).toMatchObject({ precision: 'address', method: 'housenumber-hist', lon: 4.91191, lat: 52.37602 });
  });
});

describe('D6: after a wrong row, today\'s register only when the row plainly belongs to another street', () => {
  const at = (title: string, streetUri: string, year?: number) => placeRecord(record({ title, yearFrom: year, yearTo: year }, [streetHint(streetUri)]), bookCtx);

  it('knows the rows that are cut off from the street', () => {
    expect(book.isWrongRow(WANDELWEG, '30', 1943)).toBe(true);
    expect(book.isWrongRow(WANDELWEG, '43', 1943)).toBe(true);
    expect(book.isWrongRow(WANDELWEG, '29', 1943)).toBe(false);
    expect(book.isWrongRow(HASSELAARSTRAAT, '9', 1876)).toBe(true);
  });

  it('Zuidelijke Wandelweg 30 in 1954: the row may be the old course of the path, where today\'s number 30 is another house; so the street', () => {
    const { placement, why } = at('Zuidelijke Wandelweg 30', WANDELWEG, 1954);
    expect(why).toBe('linked street');
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [WANDELWEG] });
    expect(placement?.houseNumber).toBeUndefined();
  });

  it('does the same for an image without a year, which asks the historical tables first', () => {
    expect(at('Zuidelijke Wandelweg 30', WANDELWEG).placement).toMatchObject({ precision: 'street', method: 'street' });
  });

  it('still takes the register for an image of today: then the register is the nearest table', () => {
    expect(at('Zuidelijke Wandelweg 30', WANDELWEG, 2005).placement).toEqual({ precision: 'address', method: 'housenumber-bag', lon: 4.899799, lat: 52.3383555, streetUris: [WANDELWEG], houseNumber: '30' });
  });

  it('leaves the numbers that are on the street alone', () => {
    expect(at('Zuidelijke Wandelweg 3', WANDELWEG, 1954).placement).toMatchObject({ precision: 'address', method: 'housenumber-hist', lon: 4.9053846, lat: 52.3364502 });
  });

  it('goes on to the register after a row of a table that is older than the street', () => {
    // Kenau Simons Hasselaarstraat dates from 1955: the tables of 1876, 1909 and 1943 cannot know its houses.
    const expected = { precision: 'address', method: 'housenumber-bag', lon: 4.805612, lat: 52.3809277, streetUris: [HASSELAARSTRAAT], houseNumber: '9' };
    expect(at('Kenau Simons Hasselaarstraat 9', HASSELAARSTRAAT).placement).toEqual(expected);
    expect(at('Kenau Simons Hasselaarstraat 9', HASSELAARSTRAAT, 1960).placement).toEqual(expected);
    expect(at('Kenau Simons Hasselaarstraat 15', HASSELAARSTRAAT, 1958).placement).toMatchObject({ method: 'housenumber-bag', lon: 4.8049514 });
  });

  it('goes on to the next table after a row that lies in another street with the same name', () => {
    // Middenweg 72: the row of 1876 lies in the other Middenweg; the table of 1943 has the house on the street.
    expect(at('Middenweg 72', MIDDENWEG, 1880).placement).toMatchObject({ precision: 'address', method: 'housenumber-hist', lon: 4.93353, lat: 52.35115 });
    // Schapensteeg 2: the row of 1909 lies in the Korte Wagenstraat, once called Schapensteeg.
    expect(at('Schapensteeg 2', SCHAPENSTEEG, 1905).placement).toMatchObject({ precision: 'address', method: 'housenumber-bag', lon: 4.89502, lat: 52.36634 });
  });
});

describe('D5: an address point far from the linked street', () => {
  const place = (title: string, point: number, streetUri: string, extra: PlaceHint[] = []) => placeRecord(record({ title, yearFrom: 1900, yearTo: 1900 }, [streetHint(streetUri), pointHint(point), ...extra]), bookCtx);

  it('Middenweg: does not land 4.5 km away, but on the linked street', () => {
    const { placement, why } = place('Middenweg 72', 1, MIDDENWEG);
    expect(why).toBe('linked street, address point far from the street');
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [MIDDENWEG] });
    expect(distanceM(placement!.lon, placement!.lat, 4.93976, 52.348025)).toBeLessThan(5);
  });

  it('never makes an address of a record whose point was dropped', () => {
    // The title has a house number that the table of 1943 knows: still the street.
    expect(place('Middenweg 72', 1, MIDDENWEG).placement?.precision).toBe('street');
  });

  it('keeps a point on the linked street', () => {
    const { placement, why } = place('Middenweg 72', 5, MIDDENWEG);
    expect(why).toBe('address points');
    expect(placement).toMatchObject({ precision: 'address', method: 'hisgis', lon: 4.93353, lat: 52.35115, streetUris: [MIDDENWEG] });
  });

  it('Oostelijke Handelskade: keeps a point far from the line but next to a known address of the street', () => {
    const { placement, why } = place('Oostelijke Handelskade 1', 2, HANDELSKADE);
    expect(why).toBe('address points');
    expect(placement).toMatchObject({ precision: 'address', method: 'hisgis', lon: 4.91194, lat: 52.37592 });
  });

  it('Röntgenstraat: keeps a point far from the linked street when the title names the street the point lies in', () => {
    // Linked to the Röntgenstraat, which was called Wilhelminastraat once; the point and the
    // title say Wilhelminastraat, the street in the west of the town that still has the name.
    const { placement, why } = place('Wilhelminastraat 2', 3, RONTGENSTRAAT);
    expect(why).toBe('address points');
    expect(placement).toMatchObject({ precision: 'address', method: 'hisgis', lon: 4.86704, lat: 52.36259 });
    expect(placement?.streetUris).toEqual([WILHELMINASTRAAT]);
    const byDescription = place('Woonhuis', 3, RONTGENSTRAAT, [text('description', 'Hoek Wilhelminastraat')]);
    expect(byDescription.placement).toMatchObject({ precision: 'address', method: 'hisgis', streetUris: [WILHELMINASTRAAT] });
    // Without the name in the text nothing says the point is right: the linked street.
    expect(place('Woonhuis', 3, RONTGENSTRAAT).placement).toMatchObject({ precision: 'street', streetUris: [RONTGENSTRAAT] });
  });

  it('puts every other far point on the linked street', () => {
    // The point lies in the Pretoriusstraat; neither the link nor the title says so.
    const { placement, why } = place('Middenweg, winkelpui', 4, MIDDENWEG);
    expect(why).toBe('linked street, address point far from the street');
    expect(placement).toMatchObject({ precision: 'street', streetUris: [MIDDENWEG] });
  });

  it('does not judge a point when a linked street has no line and no known address', () => {
    const { placement, why } = place('Diemen', 4, DIEMEN);
    expect(why).toBe('address points');
    expect(placement?.precision).toBe('address');
  });

  it('keeps every point when the address tables are not loaded', () => {
    const { why } = placeRecord(record({ title: 'Middenweg 72' }, [streetHint(MIDDENWEG), pointHint(1)]), { ...bookCtx, addresses: undefined });
    expect(why).toBe('address points');
  });
});

// ---------------------------------------------------------------------------------------------
// The helpers behind the decisions

describe('isStructureName and isAreaOfBuildingList (decision D8)', () => {
  it('calls a name a structure when one of its words ends on a word for something built', () => {
    for (const name of ['Blauwbrug', 'Muiderpoort', 'Oudekerkstoren', 'Onze-Lieve-Vrouwekerk', 'Doopsgezinde Kerk Bij ’t Lam', 'Overtoomse Sluis', 'West-Indisch Pakhuis', 'Watertoren (Amsterdam Amsteldijk)', 'De Nederlandse Bank', 'Theater Bellevue', 'Deutzenhofje', 'Zuidergasfabriek']) {
      expect(isStructureName(name), name).toBe(true);
    }
  });

  it('calls every other name no structure', () => {
    for (const name of ['IJ', 'Kostverlorenvaart', 'Watergraafsmeer', 'Plantagebuurt', 'Kattenburg', 'Bickerseiland', 'Sarphatipark', 'Artis', 'Museumplein', 'Stationsplein', 'Kerkstraat', 'Platanenhof', 'Zorgvlied', '']) {
      expect(isStructureName(name), name).toBe(false);
    }
  });

  it('takes an entry of the building list for an area only when its last word says park, polder, garden or cemetery', () => {
    for (const name of ['Gijsbrecht van Aemstelpark', 'Nieuwe Oosterbegraafplaats', 'Stads- en Godshuispolder', 'Pauwentuin', 'Het Nederlandsch Sportpark']) expect(isAreaOfBuildingList(name), name).toBe(true);
    for (const name of ['Metrostation Weesperplein', 'Stadion De Meer', 'Watertoren Watergraafsmeer', 'Bunkers Museumplein', 'Paleis op de Dam', 'Metrostation Noorderpark', 'Kerk op de Brouwersgracht']) {
      expect(isAreaOfBuildingList(name), name).toBe(false);
    }
  });
});

describe('the address book', () => {
  it('lists the streets that have a historical row at a point', () => {
    // The tables put Schapensteeg 2 (1909) and Korte Wagenstraat 2 (1943) on one spot.
    expect(book.streetsAt([4.88334, 52.38399], 15).sort()).toEqual([KORTE_WAGENSTRAAT, SCHAPENSTEEG].sort());
    expect(book.streetsAt([4.88334, 52.38419], 15)).toEqual([]); // 22 m to the north
    expect(book.streetsAt([4.86704, 52.36259], 15)).toEqual([WILHELMINASTRAAT]);
    expect(book.streetsAt([4.95, 52.40], 15)).toEqual([]);
  });

  it('trusts the register and the rows that are not wrong, and gives their middle', () => {
    expect(book.trusted(MIDDENWEG)).toHaveLength(4); // two rows of 1943 and two of the register
    expect(book.trusted(HEMWEG)).toEqual([[4.82, 52.4185]]);
    expect(book.centre(BOERENWETERING)).toEqual([4.8872, 52.3536]);
    expect(book.centre(DIEMEN)).toBeUndefined();
    expect(book.trusted('https://adamlink.nl/geo/street/unknown/1')).toEqual([]);
  });

  it('answers nothing for a number that is no number or that no table has', () => {
    expect(book.find(KEIZERSGRACHT, 'hoek', 1900)).toBeUndefined();
    expect(book.find(KEIZERSGRACHT, '999', 1900)).toBeUndefined();
    expect(book.find('https://adamlink.nl/geo/street/unknown/1', '1', 1900)).toBeUndefined();
  });

  it('is read from the two files of build:geo, and says which stage to run when one is missing', async () => {
    const work = mkdtempSync(join(tmpdir(), 'place-book-'));
    const dirs = { raw: join(work, 'raw'), scout: join(work, 'scout'), work };
    await expect(loadAddressBook(bookStreets, dirs)).rejects.toThrow(/build:geo/);
    writeFileSync(join(work, 'hist-addresses.json'), JSON.stringify(HIST));
    writeFileSync(join(work, 'bag-numbers.json'), JSON.stringify(REGISTER));
    const loaded = await loadAddressBook(bookStreets, dirs);
    expect(loaded.find(SCHAPENSTEEG, '2', 1905)).toEqual({ lon: 4.89502, lat: 52.36634, method: 'housenumber-bag', number: '2' });
    rmSync(work, { recursive: true, force: true });
  });
});

describe('the years of former street names', () => {
  it('are empty when the street list was not downloaded', async () => {
    const work = mkdtempSync(join(tmpdir(), 'place-names-'));
    const dirs = { raw: join(work, 'raw'), scout: join(work, 'scout'), work };
    expect((await loadNameYears(dirs)).size).toBe(0);
    mkdirSync(dirs.raw, { recursive: true });
    writeFileSync(join(dirs.raw, 'streets.ttl'), KADIJKEN_TTL);
    expect((await loadNameYears(dirs)).get(KERK.kadijken)?.get('kerkstraat')).toBe(1870);
    rmSync(work, { recursive: true, force: true });
  });
});

describe('a place label that is the municipality of Ouder-Amstel', () => {
  const AMSTEL = ST + 'amstel/135';
  const ctx = context({ streets: [street({ uri: AMSTEL, name: 'Amstel', since: 1600, lines: [[[4.8990, 52.3690], [4.9010, 52.3650]]] })] });

  it('makes the record one of that town: the castle of the lords of Amstel stood in Ouderkerk', () => {
    const castle = placeRecord(record({ title: 'Kasteel van Amstel' }, [text('place-label', 'Ouder-Amstel'), text('place-label', 'Ouderkerk aan de Amstel'), text('title', 'Kasteel van Amstel')]), ctx);
    expect(castle.placement).toBeUndefined();
    expect(castle.why).toBe('other town');
  });

  it('leaves the same title without that label on the Amstel', () => {
    const { placement } = placeRecord(record({ title: 'Gezicht op de Amstel' }, [text('title', 'Gezicht op de Amstel')]), ctx);
    expect(placement).toMatchObject({ precision: 'street', streetUris: [AMSTEL] });
  });

  it('does not do so for Nieuwer-Amstel, which is mostly Amsterdam today', () => {
    const { placement } = placeRecord(record({ title: 'Gezicht op de Amstel' }, [text('place-label', 'Nieuwer-Amstel'), text('title', 'Gezicht op de Amstel')]), ctx);
    expect(placement).toMatchObject({ precision: 'street', streetUris: [AMSTEL] });
  });
});
