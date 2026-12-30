/**
 * Placement after the second audit of the real output (decisions F1 to F6). Each case is a record
 * of the real data, with its real names and positions (rounded); nothing here uses the network.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { distanceM } from '../../src/lib/geo.ts';
import { AMSTERDAMSE_BOS, loadAreas, type AreaTable } from '../../src/place/areas.ts';
import { parseOverrides, unknownOverrideIds } from '../../src/place/overrides.ts';
import { WHY, overrideReport, placeRecord, type PlaceContext } from '../../src/place/placement.ts';
import type { PlaceHint } from '../../src/schema.ts';
import type { Street } from '../../src/geo/streets.ts';
import { makeBuildings, makeGeocoder, makeStreets, record, street, type FakeBuilding } from './helpers.ts';

const ST = 'https://adamlink.nl/geo/street/';
const BU = 'https://adamlink.nl/geo/building/';
const DISTRICT = 'https://adamlink.nl/geo/district/';

const streetHint = (uri: string): PlaceHint => ({ type: 'adamlink-street', uri });
const buildingHint = (uri: string): PlaceHint => ({ type: 'adamlink-building', uri });
const wikidataHint = (qid: string, label: string): PlaceHint => ({ type: 'wikidata', qid, label });
const label = (t: string): PlaceHint => ({ type: 'text', field: 'place-label', text: t });

const S = {
  weteringschans: ST + 'weteringschans/4978',
  reguliersgracht: ST + 'reguliersgracht/3763',
  vanOstadestraat: ST + 'van-ostadestraat/4689',
  kuipersstraat: ST + 'kuipersstraat/2568',
  middenstraatNew: ST + 'oostenburgermiddenstraat/3315',
  middenstraatOld: ST + 'oostenburgermiddenstraat/8184',
  kuipersgangA: ST + 'kuipersgang/6752',
  kuipersgangB: ST + 'kuipersgang/6928',
  nieuwendijk: ST + 'nieuwendijk/3198',
  dam: ST + 'dam/880',
  zeeburgerdijk: ST + 'zeeburgerdijk/5150',
  lindengracht: ST + 'lindengracht/2703',
  museumplein: ST + 'museumplein/3073',
  nieuweMeerlaan: ST + 'nieuwe-meerlaan/3127',
};

const STREETS: Street[] = [
  // The long west part makes the middle of the street lie far from the Reguliersgracht.
  street({
    uri: S.weteringschans,
    name: 'Weteringschans',
    since: 1872,
    lines: [
      [[4.88353, 52.36284], [4.88474, 52.36207], [4.88671, 52.36119], [4.88809, 52.36056], [4.89107, 52.35966]],
      [[4.89107, 52.35966], [4.89283, 52.35956], [4.89569, 52.3594], [4.89637, 52.35936]],
      [[4.89637, 52.35936], [4.89658, 52.35935], [4.89759, 52.35943]],
    ],
  }),
  street({
    uri: S.reguliersgracht,
    name: 'Reguliersgracht',
    since: 1658,
    lines: [
      [[4.89637, 52.35929], [4.89637, 52.35936]],
      [[4.89637, 52.35936], [4.89637, 52.35983]],
      [[4.89634, 52.36015], [4.89626, 52.36149], [4.89624, 52.36179], [4.8962, 52.3655]],
    ],
  }),
  // Two streets of the Pijp that run side by side, 40 m apart, and never meet.
  street({ uri: S.vanOstadestraat, name: 'Van Ostadestraat', since: 1898, lines: [[[4.88683, 52.35152], [4.89141, 52.35213], [4.89488, 52.35259], [4.89969, 52.35344]], [[4.89964, 52.35341], [4.9017, 52.35377], [4.90202, 52.35386]]] }),
  street({ uri: S.kuipersstraat, name: 'Kuipersstraat', since: 1896, lines: [[[4.89899, 52.35289], [4.8999, 52.35303], [4.90239, 52.35345]], [[4.90239, 52.35345], [4.90432, 52.35403], [4.90615, 52.3546]]] }),
  // One street name, two entries: the street as it was until 1984, and the street built in 2005.
  street({ uri: S.middenstraatNew, name: 'Oostenburgermiddenstraat', since: 2005, bagId: '0363300000004394', lines: [[[4.92696, 52.37146], [4.92768, 52.37192], [4.92881, 52.37259], [4.92993, 52.37319]]] }),
  street({ uri: S.middenstraatOld, name: 'Oostenburgermiddenstraat', since: 1820, until: 1984, lines: [[[4.92256, 52.36861], [4.92495, 52.37009]]] }),
  // One name, two alleys that were there at the same time, 2 km apart.
  street({ uri: S.kuipersgangA, name: 'Kuipersgang', since: 1625, until: 1943, lines: [[[4.8830, 52.3770], [4.8833, 52.3772]]] }),
  street({ uri: S.kuipersgangB, name: 'Kuipersgang', since: 1625, until: 1909, lines: [[[4.9100, 52.3700], [4.9103, 52.3702]]] }),
  street({ uri: S.nieuwendijk, name: 'Nieuwendijk', since: 1342, lines: [[[4.89331, 52.37424], [4.89413, 52.37488], [4.89514, 52.37574], [4.8967, 52.37709]]] }),
  street({ uri: S.dam, name: 'Dam', since: 1250, wikidata: 'Q839050', lines: [[[4.89204, 52.37274], [4.89289, 52.37272]], [[4.8934, 52.37319], [4.89395, 52.37301]]] }),
  street({ uri: S.zeeburgerdijk, name: 'Zeeburgerdijk', since: 1200, lines: [[[4.92682, 52.36594], [4.93199, 52.3661], [4.94645, 52.36618], [4.9564, 52.36623]]] }),
  street({ uri: S.lindengracht, name: 'Lindengracht', since: 1612, lines: [[[4.8812, 52.3796], [4.8862, 52.3812]]] }),
  street({ uri: S.museumplein, name: 'Museumplein', since: 1903, wikidata: 'Q639321', lines: [[[4.8800, 52.3572], [4.8835, 52.3585]]] }),
  // A street of Amstelveen that the street list knows by name only.
  street({ uri: S.nieuweMeerlaan, name: 'Nieuwe Meerlaan' }),
];

const B = {
  zeemagazijn: BU + 'scheepvaartmuseum/343',
  schreierstoren: BU + 'schreierstoren/190',
  rijksmuseum: BU + 'rijksmuseum/1223',
  concertgebouw: BU + 'koninklijk-concertgebouw/30',
};
const RIJKSMUSEUM: [number, number] = [4.8851634, 52.3600125];
const BUILDINGS: FakeBuilding[] = [
  { uri: B.zeemagazijn, name: "'s Lands Zeemagazijn", point: [4.9148072, 52.371706], wikidata: 'Q1616123' },
  { uri: B.schreierstoren, name: 'Schreierstoren', point: [4.9022417, 52.3763584] },
  { uri: B.rijksmuseum, name: 'Rijksmuseum', point: RIJKSMUSEUM, wikidata: 'Q190804' },
  { uri: B.concertgebouw, name: 'Koninklijk Concertgebouw', altNames: ['Concertgebouw'], point: [4.8790444, 52.3562438], wikidata: 'Q849957' },
];

/** Where the table of Wikidata positions puts the items used here. */
const WIKIDATA = new Map<string, [number, number]>([
  ['Q2428755', [4.9189, 52.37294]], // Kattenburg
  ['Q338137', [4.91642, 52.37976]], // IJ
  ['Q119314', [4.7556639, 52.4289167]], // Noordzeekanaal: near Velsen, 11 km from the city
  ['Q2083061', [4.85, 52.35]], // Kostverlorenvaart: 0.9 km from the canal
  ['Q185405', [4.8936, 52.2884]], // Amstel: far south of the city
]);

const JORDAAN = DISTRICT + 'jordaan/626';
const TUINDORP_OOSTZAAN = DISTRICT + 'tuindorp-oostzaan/585';

let areas: AreaTable;
beforeAll(async () => {
  areas = await loadAreas();
});

function context(extra: Partial<PlaceContext> = {}): PlaceContext {
  return { streets: makeStreets(STREETS), geocoder: makeGeocoder(), buildings: makeBuildings(BUILDINGS), wikidataCoords: WIKIDATA, areas, ...extra };
}

/** Metres between a placement and a point. */
function metresFrom(placement: { lon: number; lat: number } | undefined, p: [number, number]): number {
  return placement === undefined ? Number.POSITIVE_INFINITY : distanceM(placement.lon, placement.lat, p[0], p[1]);
}

describe('F3: a place label that names an area of the table', () => {
  it('"Jordaan" and nothing else: the image is placed in the Jordaan', () => {
    const got = placeRecord(record({ title: 'Spelende kinderen', yearFrom: 1955, yearTo: 1955 }, [label('Jordaan')]), context());
    expect(got.why).toBe('text: place-label');
    expect(got.placement).toMatchObject({ precision: 'area', method: 'area', areaKey: JORDAAN, areaName: 'Jordaan', streetUris: [] });
    expect(metresFrom(got.placement, [4.88078, 52.37481])).toBeLessThan(5);
  });

  it('the name of the area inside a title is not enough: only a place label counts', () => {
    expect(placeRecord(record({ title: 'Wandeling door de Jordaan' }), context())).toEqual({ why: WHY.none });
  });

  it('a street in the labels goes before the area', () => {
    const got = placeRecord(record({ title: 'Markt' }, [label('Jordaan'), label('Lindengracht')]), context());
    expect(got.placement).toMatchObject({ precision: 'street', streetUris: [S.lindengracht] });
  });

  it('a term of a thesaurus is not an area of the table', () => {
    expect(placeRecord(record({ title: 'Affiche' }, [label('Amsterdam Indische buurt (Netherlands)')]), context()).placement).toBeUndefined();
  });

  it('"Amsterdamse Bos" with the label "Amstelveen": an area of Amsterdam, not another town', () => {
    const got = placeRecord(record({ title: 'Roeiwedstrijden op de Bosbaan', yearFrom: 1937, yearTo: 1937 }, [label('Amstelveen'), label('Amsterdamse Bos')]), context());
    expect(got.why).toBe('text: place-label');
    expect(got.placement).toMatchObject({ precision: 'area', areaKey: AMSTERDAMSE_BOS, areaName: 'Amsterdamse Bos' });
  });

  it('"Bosbaan (Amstelveen)" is the Amsterdamse Bos; with the label "Amsterdamse Bos" next to it that is one area', () => {
    const one = placeRecord(record({ title: 'Tribune' }, [label('Bosbaan (Amstelveen)')]), context());
    expect(one.placement).toMatchObject({ precision: 'area', areaKey: AMSTERDAMSE_BOS });
    const both = placeRecord(record({ title: 'Tribune' }, [label('Amsterdamse Bos'), label('Bosbaan (Amstelveen)')]), context());
    expect(both.placement).toMatchObject({ precision: 'area', areaKey: AMSTERDAMSE_BOS });
  });

  it('a title that names Amstelveen does not take an image of the Amsterdamse Bos off the map', () => {
    const got = placeRecord(record({ title: 'Bosbaan (Amstelveen)' }, [label('Amsterdamse Bos'), label('Amstelveen')]), context());
    expect(got.placement).toMatchObject({ precision: 'area', areaKey: AMSTERDAMSE_BOS });
  });

  it('a street of Amstelveen next to the Amsterdamse Bos does not make it "no geometry": the image is in the Bos', () => {
    const got = placeRecord(record({ title: 'Nieuwe Meerlaan 5' }, [label('Amstelveen'), label('Amsterdamse Bos'), label('Nieuwe Meerlaan (Amstelveen)')]), context());
    expect(got.placement).toMatchObject({ precision: 'area', areaKey: AMSTERDAMSE_BOS });
  });

  it('the label "Amstelveen" alone is still another town', () => {
    expect(placeRecord(record({ title: 'Dorpsgezicht' }, [label('Amstelveen')]), context())).toEqual({ why: WHY.otherTown });
  });

  it('an area with another town in the title stays off the map: "Noordzeekanaal bij IJmuiden"', () => {
    expect(placeRecord(record({ title: 'Het Noordzeekanaal bij IJmuiden' }, [label('Noordzeekanaal')]), context())).toEqual({ why: WHY.otherTown });
    expect(placeRecord(record({ title: 'Het Amsterdamse Bos, gezien naar Schiphol' }, [label('Amsterdamse Bos')]), context())).toEqual({ why: WHY.otherTown });
  });

  it('"Tuindorp Oostzaan" is a neighbourhood of Amsterdam, whatever its name says', () => {
    const got = placeRecord(record({ title: 'Tuindorp Oostzaan na de overstroming', yearFrom: 1960 }, [label('Tuindorp Oostzaan')]), context());
    expect(got.placement).toMatchObject({ precision: 'area', areaKey: TUINDORP_OOSTZAAN });
  });

  it('two areas that lie together: the first one named', () => {
    const got = placeRecord(record({ title: 'Nieuwbouw' }, [label('Haveneiland'), label('IJburg')]), context());
    expect(got.placement).toMatchObject({ precision: 'area', areaName: 'Haveneiland' });
  });

  it('the IJ next to a smaller area far from its marker: the smaller area ("Afgesloten IJ" and "NDSM-terrein")', () => {
    const got = placeRecord(record({ title: 'NDSM-terrein', yearFrom: 2007, yearTo: 2007 }, [label('Afgesloten IJ'), label('NDSM-terrein')]), context());
    expect(got.placement).toMatchObject({ precision: 'area', areaName: 'NDSM-terrein' });
    const locks = placeRecord(record({ title: 'Schutten' }, [label('IJ'), label('Oranjesluizen')]), context());
    expect(locks.placement).toMatchObject({ precision: 'area', areaName: 'Oranjesluizen' });
  });

  it('the IJ alone is still the IJ', () => {
    expect(placeRecord(record({ title: 'Zeilschepen' }, [label('IJ')]), context()).placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q338137' });
  });

  it('two areas far apart: not placed', () => {
    expect(placeRecord(record({ title: 'Nieuwbouw' }, [label('Jordaan'), label('Tuindorp Oostzaan')]), context())).toEqual({ why: WHY.several });
  });

  it('a linked Wikidata item of the table gets the position of the table: the Noordzeekanaal at its Amsterdam end', () => {
    const got = placeRecord(record({ title: 'Schepen op het kanaal', source: 'rijksmuseum' }, [wikidataHint('Q119314', 'Noordzeekanaal'), label('Noordzeekanaal')]), context());
    expect(got.why).toBe(WHY.wikidataArea);
    expect(got.placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q119314', areaName: 'Noordzeekanaal' });
    expect(metresFrom(got.placement, WIKIDATA.get('Q119314')!)).toBeGreaterThan(6000);
    expect(metresFrom(got.placement, areas.byKey('wd:Q119314')!.point)).toBeLessThan(5);
  });

  it('the Kostverlorenvaart stands on the canal, for a link and for a label', () => {
    const onCanal = areas.byKey('wd:Q2083061')!.point;
    const linked = placeRecord(record({ title: 'Gezicht op de vaart', source: 'rijksmuseum' }, [wikidataHint('Q2083061', 'Kostverlorenvaart'), label('Kostverlorenvaart')]), context());
    expect(metresFrom(linked.placement, onCanal)).toBeLessThan(5);
    const named = placeRecord(record({ title: 'Gezicht op de vaart' }, [label('Kostverlorenvaart')]), context());
    expect(named.placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q2083061' });
    expect(metresFrom(named.placement, onCanal)).toBeLessThan(5);
  });

  it('without the table nothing changes: the label names no place', () => {
    expect(placeRecord(record({ title: 'Spelende kinderen' }, [label('Jordaan')]), context({ areas: undefined }))).toEqual({ why: WHY.none });
  });
});

describe('F1: hand corrections, applied last', () => {
  const overrides = (lines: string[]): PlaceContext['overrides'] => parseOverrides(lines.join('\n'));

  it('"off" takes a placed image off the map', () => {
    const ctx = context({ overrides: overrides(['rijksmuseum:200900423\toff\t\tnames two places far apart']) });
    const r = record({ title: 'Artikel over het Rode Kruis te Amsterdam', source: 'rijksmuseum', sourceId: '200900423' }, [streetHint(S.middenstraatNew), label('Oosterburgermiddenstraat')]);
    expect(placeRecord({ ...r, id: 'rijksmuseum:other' }, ctx).placement).toBeDefined();
    expect(placeRecord(r, ctx)).toEqual({ why: 'hand correction' });
  });

  it('"street" puts the image on that street: the medieval hospital at the Nieuwendijk', () => {
    const ctx = context({ overrides: overrides([`rijksmuseum:200898494\tstreet\t${S.nieuwendijk}\tthe hospital stood at the Nieuwendijk`]) });
    const r = record(
      { title: 'Gezicht in vogelvlucht op de Onze-Lieve-Vrouwekapel en het Onze-Lieve-Vrouwegasthuis te Amsterdam', source: 'rijksmuseum', sourceId: '200898494', kind: 'print', yearFrom: 1729, yearTo: 1729 },
      [wikidataHint('Q2491047', 'Onze Lieve Vrouwe Gasthuis (Nieuwendijk)'), label('Onze Lieve Vrouwe Gasthuis (Nieuwendijk)')],
    );
    const got = placeRecord(r, ctx);
    expect(got.why).toBe('hand correction');
    expect(got.placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [S.nieuwendijk] });
    expect(metresFrom(got.placement, [4.8945, 52.3752])).toBeLessThan(150);
  });

  it('"street" wins from the link that was wrong: the society at the Dam, not the Concertgebouw', () => {
    const r = record(
      { title: 'Fotoreportage naar aanleiding van de opening van sociëteit Industria te Amsterdam', source: 'rijksmuseum', sourceId: '200917813', kind: 'print', yearFrom: 1916, yearTo: 1916 },
      [wikidataHint('Q839050', 'Dam'), label('Dam'), wikidataHint('Q849957', 'Concertgebouw'), label('Concertgebouw')],
    );
    expect(placeRecord(r, context()).placement).toMatchObject({ precision: 'address', method: 'building' });
    const got = placeRecord(r, context({ overrides: overrides([`rijksmuseum:200917813\tstreet\t${S.dam}\tthe society was at the Dam`]) }));
    expect(got.placement).toMatchObject({ precision: 'street', streetUris: [S.dam] });
  });

  it('"point" puts the image at that spot, at address level', () => {
    const ctx = context({ overrides: overrides(['saa:P1\tpoint\t4.9001,52.3702\tthe house itself']) });
    const got = placeRecord(record({ title: 'Een huis', sourceId: 'P1' }), ctx);
    expect(got).toEqual({ placement: { precision: 'address', method: 'coords', lon: 4.9001, lat: 52.3702, streetUris: [] }, why: 'hand correction' });
  });

  it('"point" outside the map (a slip of the hand) keeps the image off the map, and the report says so', () => {
    // 52.37 typed as 53.37: 110 km to the north, in the sea.
    const ctx = context({ overrides: overrides(['saa:P2\tpoint\t4.9001,53.3702\tthe house itself', 'saa:P3\tpoint\t4.9001,52.3702\tanother house']) });
    expect(placeRecord(record({ title: 'Nieuwendijk', sourceId: 'P2' }, [streetHint(S.nieuwendijk)]), ctx)).toEqual({ why: 'hand correction' });
    expect(placeRecord(record({ title: 'Nieuwendijk', sourceId: 'P3' }, [streetHint(S.nieuwendijk)]), ctx).placement).toMatchObject({ lon: 4.9001, lat: 52.3702 });
    const report = overrideReport(ctx);
    expect(report.unknownIds).toEqual([]);
    expect(report.notCarriedOut).toHaveLength(1);
    expect(report.notCarriedOut[0]).toMatch(/^saa:P2: .*outside the map/);
  });

  it('the report lists the corrections that cannot be carried out and the ids no record had', () => {
    const ctx = context({ overrides: overrides([`saa:U1\tstreet\t${ST}nergens/1\tno such street`, 'saa:U2\tarea\twd:Q1\tno such area', `saa:OK\tstreet\t${S.dam}\tthe Dam`]) });
    placeRecord(record({ title: 'Nieuwendijk', sourceId: 'U1' }), ctx);
    const report = overrideReport(ctx);
    expect(report.unknownIds).toEqual(['saa:U2', 'saa:OK']);
    expect(report.notCarriedOut.map((line) => line.split(':').slice(0, 2).join(':'))).toEqual(['saa:U1', 'saa:U2']);
  });

  it('"area" puts the image in an area of the table', () => {
    const ctx = context({ overrides: overrides([`saa:A1\tarea\t${JORDAAN}\tsomewhere in the Jordaan`]) });
    const got = placeRecord(record({ title: 'Een straat', sourceId: 'A1' }, [streetHint(S.nieuwendijk)]), ctx);
    expect(got.why).toBe('hand correction');
    expect(got.placement).toMatchObject({ precision: 'area', method: 'area', areaKey: JORDAAN, areaName: 'Jordaan', streetUris: [] });
  });

  it('a correction also wins from a title that names another town', () => {
    const ctx = context({ overrides: overrides([`saa:T1\tstreet\t${S.dam}\tthe Dam of Amsterdam after all`]) });
    const got = placeRecord(record({ title: 'De Dam (Zaandam)', sourceId: 'T1' }), ctx);
    expect(got.placement).toMatchObject({ precision: 'street', streetUris: [S.dam] });
  });

  it('a street or an area that is not known keeps the image off the map', () => {
    const ctx = context({ overrides: overrides([`saa:U1\tstreet\t${ST}nergens/1\tno such street`, 'saa:U2\tarea\twd:Q1\tno such area']) });
    expect(placeRecord(record({ title: 'Nieuwendijk', sourceId: 'U1' }, [streetHint(S.nieuwendijk)]), ctx)).toEqual({ why: 'hand correction' });
    expect(placeRecord(record({ title: 'Nieuwendijk', sourceId: 'U2' }, [streetHint(S.nieuwendijk)]), ctx)).toEqual({ why: 'hand correction' });
  });

  it('an id of the file that no record has is reported, and is no error', () => {
    const table = overrides(['saa:KNOWN\toff\t\tseen', 'saa:GONE\toff\t\tthis record is no longer there'])!;
    const ctx = context({ overrides: table });
    placeRecord(record({ title: 'Nieuwendijk', sourceId: 'KNOWN' }), ctx);
    placeRecord(record({ title: 'Nieuwendijk', sourceId: 'OTHER' }), ctx);
    expect(unknownOverrideIds(table)).toEqual(['saa:GONE']);
  });
});

describe('F2: the museum is where the object is kept, not what it shows', () => {
  const KEPT = 'place is where the object is kept';
  const museum = (o: { title: string; kind?: 'poster' | 'photo' | 'print' | 'drawing' }, hints: PlaceHint[] = []) => record({ source: 'rijksmuseum', kind: 'print', yearFrom: 1985, yearTo: 1985, ...o }, hints);
  const linkedToMuseum = [wikidataHint('Q190804', 'Rijksmuseum Amsterdam'), label('Rijksmuseum Amsterdam')];

  it('a poster of an exhibition, placed by the name of the museum printed on it', () => {
    const r = museum({ title: 'Tekeningen van Rembrandt. Rijksprentenkabinet tentoonstelling 19 juni t/m 29 sept. 1985 Rijksmuseum Amsterdam, rechter hoofdingang', kind: 'poster' });
    expect(placeRecord(r, context())).toEqual({ why: KEPT });
  });

  it('a poster that links the museum', () => {
    const r = museum({ title: 'Kanttentoonstelling Rijksmuseum 1 Maart 22 Maart 1926. Ingericht door de vereeng. Het Kantsalet (...)', kind: 'poster' }, linkedToMuseum);
    expect(placeRecord(r, context())).toEqual({ why: KEPT });
  });

  it('a photograph of a painting that hangs in the museum', () => {
    const r = museum({ title: 'Schilderij Het kantoor van de advocaat door Pieter de Bloot', kind: 'photo' }, [...linkedToMuseum, buildingHint(B.rijksmuseum)]);
    expect(placeRecord(r, context())).toEqual({ why: KEPT });
  });

  it('a title that names the museum only as the collection', () => {
    const r = museum({ title: 'Fotoreproductie van schilderij De anatomische les van Dr Joan Deyman door Rembrandt, coll. Rijksmuseum', kind: 'photo' });
    expect(placeRecord(r, context())).toEqual({ why: KEPT });
  });

  it('a record that names the museum building in its title stays', () => {
    for (const title of ['Gezicht op het Rijksmuseum te Amsterdam', 'Zaal 225 van het Rijksmuseum, Amsterdam', 'Rijksmuseum gezien vanaf de Stadhouderskade, Amsterdam', 'Amsterdam. Rijks Museum']) {
      const got = placeRecord(museum({ title, kind: 'photo' }, linkedToMuseum), context());
      expect(got.placement, title).toMatchObject({ precision: 'address', method: 'building' });
      expect(metresFrom(got.placement, RIJKSMUSEUM)).toBeLessThan(5);
    }
    const byTitleOnly = placeRecord(museum({ title: 'Gezicht op het Rijksmuseum, Amsterdam', kind: 'photo' }), context());
    expect(metresFrom(byTitleOnly.placement, RIJKSMUSEUM)).toBeLessThan(5);
  });

  it('a record that also links another place stays: the museum is not its only place', () => {
    const r = museum({ title: 'Defilé van de Duitse Reichsarbeitsdienst', kind: 'photo' }, [...linkedToMuseum, wikidataHint('Q639321', 'Museumplein'), label('Museumplein')]);
    expect(placeRecord(r, context()).placement).toMatchObject({ precision: 'address' });
  });

  it('a record of another collection that shows the museum stays', () => {
    const r = record({ title: 'Stadhouderskade 42', source: 'saa' }, [buildingHint(B.rijksmuseum)]);
    expect(metresFrom(placeRecord(r, context()).placement, RIJKSMUSEUM)).toBeLessThan(5);
  });
});

describe('F4: two streets that cross', () => {
  const CROSSING: [number, number] = [4.89637, 52.35936];

  it('"Weteringschans bij de Reguliersgracht": at the crossing, street level, both streets, the first named first', () => {
    const r = record({ title: 'Weteringschans bij de Reguliersgracht (naast AA 124)', yearFrom: 1866, yearTo: 1866 });
    const got = placeRecord(r, context());
    expect(got.why).toBe('text: title');
    expect(got.placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [S.weteringschans, S.reguliersgracht] });
    expect(metresFrom(got.placement, CROSSING)).toBeLessThan(10);
  });

  it('the order of the title decides which street comes first', () => {
    const got = placeRecord(record({ title: 'Reguliersgracht hoek Weteringschans' }), context());
    expect(got.placement?.streetUris).toEqual([S.reguliersgracht, S.weteringschans]);
    expect(metresFrom(got.placement, CROSSING)).toBeLessThan(10);
  });

  it('two place labels that cross are placed at the crossing as well', () => {
    const got = placeRecord(record({ title: 'Verkeersdrukte' }, [label('Reguliersgracht'), label('Weteringschans')]), context());
    expect(got.why).toBe('text: place-label');
    expect(metresFrom(got.placement, CROSSING)).toBeLessThan(10);
  });

  it('two streets that never come within 15 m are still several places: "Van Ostadestraat en Kuipersstraat"', () => {
    expect(placeRecord(record({ title: 'Van Ostadestraat en Kuipersstraat', yearFrom: 1899 }), context())).toEqual({ why: WHY.several });
  });

  it('a house number still gives the address, not the crossing', () => {
    const numbers = { [`${S.weteringschans} 12`]: { lon: 4.8853, lat: 52.3619, method: 'housenumber-bag' as const } };
    const got = placeRecord(record({ title: 'Weteringschans 12 en Reguliersgracht' }), context({ geocoder: makeGeocoder({ numbers }) }));
    expect(got.placement?.precision).not.toBe('street');
  });
});

describe('F5: a street or building in the labels beats a linked area', () => {
  it("Kattenburg with 's Lands Zeemagazijn: the building", () => {
    const r = record({ title: 'Gezicht op het Zeemagazijn', source: 'rijksmuseum', kind: 'print' }, [wikidataHint('Q2428755', 'Kattenburg'), label('Kattenburg'), label("'s Lands Zeemagazijn")]);
    const got = placeRecord(r, context());
    expect(got.why).toBe('text: place-label');
    expect(got.placement).toMatchObject({ precision: 'address', method: 'building' });
    expect(metresFrom(got.placement, [4.9148072, 52.371706])).toBeLessThan(5);
  });

  it('the IJ with the Schreierstoren: the tower', () => {
    const r = record({ title: 'Schepen voor de stad', source: 'rijksmuseum', kind: 'print' }, [wikidataHint('Q338137', 'IJ'), label('IJ'), label('Schreierstoren')]);
    expect(metresFrom(placeRecord(r, context()).placement, [4.9022417, 52.3763584])).toBeLessThan(5);
  });

  it('"Gezicht op het voormalige Fort Zeeburg": the Zeeburgerdijk of its labels, not the marker of the IJ', () => {
    const r = record(
      { title: 'Gezicht op het voormalige Fort Zeeburg bij Amsterdam', source: 'rijksmuseum', sourceId: '200921451', kind: 'print', yearFrom: 1665, yearTo: 1665 },
      [label('Zeeburgerdijk'), label('Fort Zeeburg'), wikidataHint('Q338137', 'IJ'), label('IJ')],
    );
    const got = placeRecord(r, context());
    expect(got.placement).toMatchObject({ precision: 'street', streetUris: [S.zeeburgerdijk] });
  });

  it('the label that is the name of the area itself is no street: the river Amstel stays an area', () => {
    const streets = makeStreets([...STREETS, street({ uri: ST + 'amstel/135', name: 'Amstel', lines: [[[4.8950, 52.3672], [4.9030, 52.3610]]] })]);
    const r = record({ title: 'IJsvermaak', source: 'rijksmuseum', kind: 'print' }, [wikidataHint('Q185405', 'Amstel (rivier)'), label('Amstel (rivier)')]);
    expect(placeRecord(r, context({ streets })).placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q185405' });
  });

  it('a street of that name far from the area is a namesake: "Sluispad" next to "Nieuwendam" stays in Nieuwendam', () => {
    // The street list knows one Sluispad, at Driemond, 12 km from Nieuwendam.
    const streets = makeStreets([...STREETS, street({ uri: ST + 'sluispad/4154', name: 'Sluispad', lines: [[[5.0190, 52.3040], [5.0205, 52.3050]]] })]);
    const wikidataCoords = new Map([...WIKIDATA, ['Q2234321', [4.9341, 52.3915] as [number, number]]]);
    const r = record({ title: 'Gezicht op het Sluispad te Nieuwendam', source: 'rijksmuseum', kind: 'drawing', yearFrom: 1928, yearTo: 1928 }, [label('Sluispad'), wikidataHint('Q2234321', 'Nieuwendam'), label('Nieuwendam')]);
    const got = placeRecord(r, context({ streets, wikidataCoords }));
    expect(got.why).toBe(WHY.wikidataArea);
    expect(got.placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q2234321', areaName: 'Nieuwendam' });
  });

  it('labels that name streets far apart leave the image in its area', () => {
    const r = record({ title: 'Stadsgezichten', source: 'rijksmuseum', kind: 'print' }, [wikidataHint('Q338137', 'IJ'), label('IJ'), label('Zeeburgerdijk'), label('Lindengracht')]);
    expect(placeRecord(r, context()).placement).toMatchObject({ precision: 'area', areaKey: 'wd:Q338137' });
  });
});

describe('F6: two entries for one street name, with different years', () => {
  // About the middle of the line of each entry; the two lie 400 m apart.
  const oldLine: [number, number] = [4.923755, 52.36935];
  const newLine: [number, number] = [4.92825, 52.37226];

  it('a name in the title goes to the entry whose years hold the years of the image', () => {
    const early = placeRecord(record({ title: 'Oostenburgermiddenstraat', yearFrom: 1900, yearTo: 1900 }), context());
    expect(early.placement?.streetUris).toEqual([S.middenstraatOld]);
    const late = placeRecord(record({ title: 'Oostenburgermiddenstraat', yearFrom: 2010, yearTo: 2010 }), context());
    expect(late.placement?.streetUris).toEqual([S.middenstraatNew]);
  });

  it('when no entry holds the years: the nearest in time', () => {
    // 1990 is 6 years after the old street and 15 before the new one; 1996 is 12 after and 9 before.
    expect(placeRecord(record({ title: 'Oostenburgermiddenstraat', yearFrom: 1990, yearTo: 1990 }), context()).placement?.streetUris).toEqual([S.middenstraatOld]);
    expect(placeRecord(record({ title: 'Oostenburgermiddenstraat', yearFrom: 1996, yearTo: 1996 }), context()).placement?.streetUris).toEqual([S.middenstraatNew]);
  });

  it('a link to the entry of 2005 on an image of 1900 goes to the entry of 1820-1984', () => {
    const got = placeRecord(record({ title: 'Woningen', yearFrom: 1900, yearTo: 1900 }, [streetHint(S.middenstraatNew)]), context());
    expect(got.why).toBe(WHY.street);
    expect(got.placement?.streetUris).toEqual([S.middenstraatOld]);
    expect(metresFrom(got.placement, oldLine)).toBeLessThan(25);
  });

  it('a link to the old entry on an image of 2010 goes to the entry of 2005', () => {
    const got = placeRecord(record({ title: 'Nieuwbouw', yearFrom: 2010, yearTo: 2010 }, [streetHint(S.middenstraatOld)]), context());
    expect(got.placement?.streetUris).toEqual([S.middenstraatNew]);
    expect(metresFrom(got.placement, newLine)).toBeLessThan(25);
  });

  it('a house number that the address tables file under the other entry is still found, from a historical table only', () => {
    // "Oostenburgermiddenstraat 21", a drawing of 1901: the table of 1909 has number 21 under the entry of 2005.
    const numbers = {
      [`${S.middenstraatNew} 21`]: { lon: 4.9230958, lat: 52.3690591, method: 'housenumber-hist' as const },
      [`${S.middenstraatNew} 30`]: { lon: 4.925888, lat: 52.3705644, method: 'housenumber-bag' as const },
    };
    const ctx = context({ geocoder: makeGeocoder({ numbers }) });
    const old = placeRecord(record({ title: 'Oostenburgermiddenstraat 21', kind: 'building-drawing', yearFrom: 1901, yearTo: 1901 }, [streetHint(S.middenstraatNew)]), ctx);
    expect(old.why).toBe(WHY.houseNumber);
    expect(old.placement).toMatchObject({ precision: 'address', method: 'housenumber-hist', houseNumber: '21', streetUris: [S.middenstraatOld] });
    // Number 30 is known only in today's register, as a house of the new street: a photo of 1969 goes to the old street, not to that house.
    const later = placeRecord(record({ title: 'Oostenburgermiddenstraat 30 t/m 48', yearFrom: 1969, yearTo: 1969 }, [streetHint(S.middenstraatNew)]), ctx);
    expect(later.placement).toMatchObject({ precision: 'street', streetUris: [S.middenstraatOld] });
  });

  // The street list has two entries "Veemarkt", 1.7 km apart: the cattle market at the Cruquiusweg,
  // which it lists from 1984 (the market itself was there from the 1880s), and the market of 1862-1889.
  const VEEMARKT_LATER = ST + 'veemarkt/4715';
  const VEEMARKT_FIRST = ST + 'veemarkt/9466';
  const withVeemarkt = (): PlaceContext =>
    context({
      streets: makeStreets([
        ...STREETS,
        street({ uri: VEEMARKT_LATER, name: 'Veemarkt', since: 1984, lines: [[[4.93756, 52.36831], [4.93917, 52.36831], [4.93921, 52.3677], [4.93758, 52.3677]]] }),
        street({ uri: VEEMARKT_FIRST, name: 'Veemarkt', since: 1862, until: 1889, lines: [[[4.90814, 52.3632], [4.90839, 52.36295], [4.91036, 52.36333], [4.91009, 52.36388], [4.9091, 52.3637]]] }),
      ]),
    });

  it('entries far apart: when no entry holds the years, a link stays where it is', () => {
    // A photo of 1900 of the slaughterhouse at the Cruquiusweg: 11 years after the first market closed, not a picture of it.
    const got = placeRecord(record({ title: 'Het abattoir, Veemarkt bij de Cruquiusweg', yearFrom: 1900, yearTo: 1900 }, [streetHint(VEEMARKT_LATER)]), withVeemarkt());
    expect(got.placement?.streetUris).toEqual([VEEMARKT_LATER]);
    const other = placeRecord(record({ title: 'Markt', yearFrom: 1930, yearTo: 1930 }, [streetHint(VEEMARKT_FIRST)]), withVeemarkt());
    expect(other.placement?.streetUris).toEqual([VEEMARKT_FIRST]);
  });

  it('entries far apart: when no entry holds the years, the name in a text is not placed by the years', () => {
    expect(placeRecord(record({ title: 'Veemarkt', yearFrom: 1900, yearTo: 1900 }), withVeemarkt()).placement).toBeUndefined();
  });

  it('entries far apart: the entry whose years hold the years of the image is still the one meant', () => {
    const linked = placeRecord(record({ title: 'Markt', yearFrom: 1886, yearTo: 1886 }, [streetHint(VEEMARKT_LATER)]), withVeemarkt());
    expect(linked.placement?.streetUris).toEqual([VEEMARKT_FIRST]);
    expect(placeRecord(record({ title: 'Veemarkt', yearFrom: 1886, yearTo: 1886 }), withVeemarkt()).placement?.streetUris).toEqual([VEEMARKT_FIRST]);
    expect(placeRecord(record({ title: 'Veemarkt', yearFrom: 1990, yearTo: 1990 }), withVeemarkt()).placement?.streetUris).toEqual([VEEMARKT_LATER]);
  });

  it('a house number is asked from the other entry only when the two entries lie together', () => {
    // A number that a historical table files under the market of 1862-1889 says nothing about the market 1.7 km away.
    const numbers = { [`${VEEMARKT_FIRST} 3`]: { lon: 4.9092, lat: 52.3634, method: 'housenumber-hist' as const } };
    const ctx = { ...withVeemarkt(), geocoder: makeGeocoder({ numbers }) };
    const got = placeRecord(record({ title: 'Veemarkt 3', kind: 'building-drawing', yearFrom: 1990, yearTo: 1990 }, [streetHint(VEEMARKT_LATER)]), ctx);
    expect(got.placement).toMatchObject({ precision: 'street', streetUris: [VEEMARKT_LATER] });
  });

  it('a link on an image without a year stays where it is', () => {
    expect(placeRecord(record({ title: 'Woningen' }, [streetHint(S.middenstraatNew)]), context()).placement?.streetUris).toEqual([S.middenstraatNew]);
  });

  it('two alleys with one name that were there at the same time are not chosen between by the years', () => {
    // Neither Kuipersgang was there in 1950; they are different alleys, so the nearest in time says nothing.
    expect(placeRecord(record({ title: 'Kuipersgang', yearFrom: 1950, yearTo: 1950 }), context()).placement).toBeUndefined();
    const linked = placeRecord(record({ title: 'Gang', yearFrom: 1930, yearTo: 1930 }, [streetHint(S.kuipersgangB)]), context());
    expect(linked.placement?.streetUris).toEqual([S.kuipersgangB]);
  });
});
