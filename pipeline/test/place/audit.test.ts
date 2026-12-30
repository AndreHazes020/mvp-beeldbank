/**
 * Placement repairs after the audit of the real output. Each case is a record of the real data,
 * with its real names and positions (rounded); nothing here uses the network.
 */
import { describe, expect, it } from 'vitest';
import { makeAddressBook, placeRecord, type PlaceContext } from '../../src/place/placement.ts';
import type { PlaceHint } from '../../src/schema.ts';
import type { Street } from '../../src/geo/streets.ts';
import { makeBuildings, makeGeocoder, makeStreets, record, street, type FakeBuilding } from './helpers.ts';

const ST = 'https://adamlink.nl/geo/street/';
const BU = 'https://adamlink.nl/geo/building/';

const streetHint = (uri: string): PlaceHint => ({ type: 'adamlink-street', uri });
const buildingHint = (uri: string): PlaceHint => ({ type: 'adamlink-building', uri });
const wikidataHint = (qid: string, label: string): PlaceHint => ({ type: 'wikidata', qid, label });
const pointHint = (n: number): PlaceHint => ({ type: 'hisgis-point', uri: `https://hisgis.nl/resource/atm/lp-${n}` });
const text = (field: 'title' | 'description' | 'place-label' | 'category', t: string): PlaceHint => ({ type: 'text', field, text: t });

const S = {
  kalverstraat: ST + 'kalverstraat/2152',
  ijsbaanpad: ST + 'ijsbaanpad/1948',
  amstelveenseweg: ST + 'amstelveenseweg/145',
  dubbeleBuurt: ST + 'dubbele-buurt/1104',
  velserweg: ST + 'velserweg/4728',
  valkenburgerstraat: ST + 'valkenburgerstraat/4618',
  singel: ST + 'singel/4088',
  oosteinde: ST + 'oosteinde/3304',
  overhoeks: ST + 'overhoeks/5361',
  ruijterkade: ST + 'de-ruijterkade/938',
  apollolaan: ST + 'apollolaan/184',
  stadionweg: ST + 'stadionweg/4300',
  zanddwarsstraat: ST + 'zanddwarsstraat/5169',
  zandstraat: ST + 'zandstraat/5177',
  kerkstraat: ST + 'kerkstraat/2355',
  nes: ST + 'nes/3090',
  rijksstraatweg: ST + 'rijksstraatweg/3771',
  zuideinde: ST + 'zuideinde/5290',
  insulindeweg: ST + 'insulindeweg/2000',
  haarlemmerweg: ST + 'haarlemmerweg/1642',
  meerweg: ST + 'meerweg/2900',
  diemen: ST + 'diemen/5816',
  nieuwmarkt: ST + 'nieuwmarkt/3201',
  rozengracht: ST + 'rozengracht/3899',
  amstel: ST + 'amstel/135',
  weesperzijde: ST + 'weesperzijde/4921',
  oostzanerdijk: ST + 'oostzanerdijk/3337',
};

const STREETS: Street[] = [
  street({ uri: S.kalverstraat, name: 'Kalverstraat', wikidata: 'Q748443', bagId: '0363300000004041', lines: [[[4.8917, 52.3725], [4.8925, 52.3672]]] }),
  street({ uri: S.ijsbaanpad, name: 'IJsbaanpad', since: 1948, lines: [[[4.8540, 52.3415], [4.8590, 52.3400]]] }),
  street({ uri: S.amstelveenseweg, name: 'Amstelveenseweg', lines: [[[4.8573, 52.3570], [4.8560, 52.3380]]] }),
  street({ uri: S.dubbeleBuurt, name: 'Dubbele Buurt', since: 1963, lines: [[[4.7655, 52.3874], [4.7671, 52.3878]]] }),
  street({ uri: S.velserweg, name: 'Velserweg', altNames: ['Dorpsstraat'], lines: [[[4.8420, 52.3890], [4.8460, 52.3900]]] }),
  street({ uri: S.valkenburgerstraat, name: 'Valkenburgerstraat', altNames: ['Marken'], lines: [[[4.9040, 52.3700], [4.9070, 52.3720]]] }),
  street({ uri: S.singel, name: 'Singel', wikidata: 'Q893046', lines: [[[4.8900, 52.3790], [4.8892, 52.3700], [4.8930, 52.3668]]] }),
  street({ uri: S.oosteinde, name: 'Oosteinde', lines: [[[4.9000, 52.3600], [4.9010, 52.3590]]] }),
  street({ uri: S.overhoeks, name: 'Overhoeks', lines: [[[4.9020, 52.3880], [4.9050, 52.3890]]] }),
  street({ uri: S.ruijterkade, name: 'De Ruijterkade', bagId: '0363300000003186', lines: [[[4.8930, 52.3810], [4.9080, 52.3770]]] }),
  street({ uri: S.apollolaan, name: 'Apollolaan', lines: [[[4.8650, 52.3505], [4.8800, 52.3490]]] }),
  street({ uri: S.stadionweg, name: 'Stadionweg', lines: [[[4.8560, 52.3450], [4.8790, 52.3450]]] }),
  street({ uri: S.zanddwarsstraat, name: 'Zanddwarsstraat', altNames: ['Zandstraat'], bagId: '0363300000005560', lines: [[[4.9003, 52.3703], [4.9008, 52.3697]]] }),
  street({ uri: S.zandstraat, name: 'Zandstraat', bagId: '0363300000005562', lines: [[[4.8990, 52.3703], [4.9010, 52.3707]]] }),
  street({ uri: S.kerkstraat, name: 'Kerkstraat', since: 1658, bagId: '0363300000004215', lines: [[[4.88382, 52.36642], [4.90164, 52.36345]]] }),
  street({ uri: S.nes, name: 'Nes', lines: [[[4.8935, 52.3722], [4.8945, 52.3690]]] }),
  street({ uri: S.rijksstraatweg, name: 'Rijksstraatweg', lines: [[[4.9400, 52.3300], [4.9420, 52.3320]]] }),
  street({ uri: S.zuideinde, name: 'Zuideinde', lines: [[[4.9200, 52.4200], [4.9210, 52.4230]]] }),
  street({ uri: S.insulindeweg, name: 'Insulindeweg', since: 1923, lines: [[[4.9350, 52.3610], [4.9480, 52.3620]]] }),
  street({ uri: S.haarlemmerweg, name: 'Haarlemmerweg', lines: [[[4.8800, 52.3850], [4.8000, 52.3860]]] }),
  street({ uri: S.meerweg, name: 'Meerweg', lines: [[[4.8400, 52.3900], [4.8410, 52.3920]]] }),
  street({ uri: S.diemen, name: 'Diemen' }),
  street({ uri: S.nieuwmarkt, name: 'Nieuwmarkt', lines: [[[4.9000, 52.3722], [4.9008, 52.3732]]] }),
  street({ uri: S.rozengracht, name: 'Rozengracht', lines: [[[4.8760, 52.3730], [4.8830, 52.3740]]] }),
  street({ uri: S.amstel, name: 'Amstel', lines: [[[4.8950, 52.3672], [4.9030, 52.3610]]] }),
  street({ uri: S.weesperzijde, name: 'Weesperzijde', lines: [[[4.9060, 52.3590], [4.9130, 52.3490]]] }),
  street({ uri: S.oostzanerdijk, name: 'Oostzanerdijk', lines: [[[4.8800, 52.4140], [4.8950, 52.4160]]] }),
];

const B = {
  orphanageNew: BU + 'burgerweeshuis/543',
  orphanageOld: BU + 'burgerweeshuis-kalverstraat/1224',
  westerkerk: BU + 'westerkerk/3',
  oosterkerk: BU + 'oosterkerk/4',
  nieuweKerk: BU + 'nieuwe-kerk/2',
  oudeKerk: BU + 'oude-kerk/5',
  stadion: BU + 'olympisch-stadion/160',
  havengebouw: BU + 'havengebouw/169',
  rechthuis: BU + 'rechthuis/901',
  nhKerk: BU + 'nh-kerk/902',
  gemeenlandshuis: BU + 'gemeenlandshuis/903',
  weteringpoort: BU + 'weteringpoort/590',
};

const NEW_SITE: [number, number] = [4.856335, 52.3406352];
const OLD_SITE: [number, number] = [4.890594, 52.3702535];

const BUILDINGS: FakeBuilding[] = [
  { uri: B.orphanageNew, name: 'Burgerweeshuis', altNames: ['Burgerweeshuis (IJsbaanpad)'], point: NEW_SITE },
  { uri: B.orphanageOld, name: 'Burgerweeshuis (Kalverstraat)', altNames: ['Amsterdams Historisch Museum', 'Amsterdam Museum'], point: OLD_SITE },
  { uri: B.westerkerk, name: 'Westerkerk', point: [4.883535, 52.3745301], wikidata: 'Q1130722' },
  { uri: B.oosterkerk, name: 'Oosterkerk', point: [4.9193073, 52.3699893], wikidata: 'Q3408888' },
  { uri: B.nieuweKerk, name: 'Nieuwe Kerk', point: [4.8917777, 52.3739466], wikidata: 'Q1419675' },
  { uri: B.oudeKerk, name: 'Oude Kerk', point: [4.8981, 52.3742], wikidata: 'Q623558' },
  { uri: B.stadion, name: 'Olympisch Stadion', point: [4.8541, 52.3434] },
  { uri: B.havengebouw, name: 'Havengebouw', point: [4.8958214, 52.3818191] },
  { uri: B.rechthuis, name: 'Rechthuis', point: [4.9510, 52.3640] },
  { uri: B.nhKerk, name: 'N.H. kerk', point: [4.98823, 52.37836] },
  { uri: B.gemeenlandshuis, name: 'Gemeenlandshuis', point: [4.9900, 52.3540] },
  { uri: B.weteringpoort, name: 'Weteringpoort', point: [4.890847, 52.358514] },
];

const POINTS: Record<string, [number, number]> = {
  'https://hisgis.nl/resource/atm/lp-106653': [4.8958214, 52.3818191], // the harbour building at De Ruijterkade 7
  'https://hisgis.nl/resource/atm/lp-200001': [4.9050, 52.2950], // a spot in Ouderkerk
  'https://hisgis.nl/resource/atm/lp-139849': [4.9076635, 52.3554248], // Weesperzijde 47, at the river
};

const streets = makeStreets(STREETS);
const ctx: PlaceContext = {
  streets,
  buildings: makeBuildings(BUILDINGS),
  geocoder: makeGeocoder({ points: POINTS }),
  wikidataCoords: new Map<string, [number, number]>([
    ['Q1909968', [4.890589, 52.370422]], // Burgerweeshuis, the old one in the Kalverstraat
    ['Q2604242', [4.8780, 52.3745]], // Raampoort
    ['Q7000001', [4.8910, 52.3586]], // an item called Weteringpoort, 15 m from the listed gate
  ]),
  addresses: makeAddressBook(
    {
      hist: {
        [S.ruijterkade]: { '7': [[1909, 4.8958, 52.3818]] },
        [S.kerkstraat]: { '179': [[1909, 4.8930, 52.3649]] },
        [S.zanddwarsstraat]: { '2': [[1909, 4.9004, 52.3702]] },
      },
      register: {},
    },
    streets,
  ),
};

const place = (title: string, hints: PlaceHint[] = [], o: Partial<Parameters<typeof record>[0]> = {}) => placeRecord(record({ title, ...o }, hints), ctx);

// ---------------------------------------------------------------------------------------------

describe('the orphanage that moved: "Burgerweeshuis" is the Kalverstraat up to 1954 and the IJsbaanpad from 1960', () => {
  it('puts an old print that names the orphanage in the Kalverstraat', () => {
    const { placement, why } = place('Gezicht op het jongenshuis van het Burgerweeshuis', [], { source: 'rijksmuseum', kind: 'print', yearFrom: 1663, yearTo: 1663 });
    expect(why).toBe('text: title');
    expect(placement).toMatchObject({ precision: 'address', method: 'building', lon: OLD_SITE[0], lat: OLD_SITE[1] });
  });

  it('puts a photo of 1961 at the IJsbaanpad', () => {
    const { placement } = place('Burgerweeshuis, naar ontwerp van Aldo van Eyck', [], { yearFrom: 1961, yearTo: 1961 });
    expect(placement).toMatchObject({ precision: 'address', method: 'building', lon: NEW_SITE[0], lat: NEW_SITE[1] });
  });

  it('cannot tell in the years the new one was being built, without a year, or from the year a print was made', () => {
    expect(place('Het Burgerweeshuis', [], { yearFrom: 1957, yearTo: 1957 })).toEqual({ why: 'ambiguous name' });
    expect(place('Het Burgerweeshuis')).toEqual({ why: 'ambiguous name' });
    expect(place('Het Burgerweeshuis', [], { yearFrom: 1950, yearTo: 1965 })).toEqual({ why: 'ambiguous name' });
    // A print of 1970 can show the old orphanage as well as the new one.
    expect(place('Het Burgerweeshuis', [], { kind: 'print', yearFrom: 1970, yearTo: 1970 })).toEqual({ why: 'ambiguous name' });
  });

  it('still reads the full names of both entries', () => {
    expect(place('Burgerweeshuis (Kalverstraat), regentenzaal', [], { yearFrom: 1975, yearTo: 1975 }).placement).toMatchObject({ lon: OLD_SITE[0], lat: OLD_SITE[1] });
    expect(place('Burgerweeshuis (IJsbaanpad)', [], { yearFrom: 1975, yearTo: 1975 }).placement).toMatchObject({ lon: NEW_SITE[0], lat: NEW_SITE[1] });
  });

  it('does not place a map from a map book of the orphanage on the orphanage: the map shows land elsewhere', () => {
    expect(place('Kaart 2 van kaartboek B van het Burgerweeshuis', [], { kind: 'map', yearFrom: 1592, yearTo: 1592 })).toEqual({ why: 'no place' });
    expect(place('Onderste deel van kaart 12 van kaartboek D van het Burgerweeshuis met een stuk land', [], { kind: 'map', yearFrom: 1666, yearTo: 1666 })).toEqual({ why: 'no place' });
    // A street named after that is as often a namesake in another place ("aan de Achterweg" in Castricum): not placed by text.
    expect(place('Kaart 5 van kaartboek C van het Burgerweeshuis met twee erven aan de Kalverstraat', [], { kind: 'map', yearFrom: 1600, yearTo: 1600 })).toEqual({ why: 'no place' });
  });

  it('uses the own position of a Wikidata item when the building with the same name lies far from it', () => {
    const { placement, why } = place('Gezicht op het jongenshuis van het Burgerweeshuis te Amsterdam', [wikidataHint('Q748443', 'Kalverstraat'), wikidataHint('Q1909968', 'Burgerweeshuis')], {
      source: 'rijksmuseum',
      kind: 'print',
      yearFrom: 1663,
      yearTo: 1663,
    });
    expect(why).toBe('wikidata coordinates');
    expect(placement).toMatchObject({ precision: 'address', method: 'coords', lon: 4.890589, lat: 52.370422 });
  });

  it('keeps the listed building for an item whose own position lies at it', () => {
    const { placement, why } = place('Gezicht op de Weteringpoort', [wikidataHint('Q7000001', 'Weteringpoort')], { source: 'rijksmuseum', kind: 'print', yearFrom: 1700, yearTo: 1700 });
    expect(why).toBe('wikidata building');
    expect(placement).toMatchObject({ precision: 'address', method: 'building', lon: 4.890847, lat: 52.358514 });
  });

  it('sends a record from before 1955 that links the new building to the old one', () => {
    const { placement, why } = place('Het Burgerweeshuis', [streetHint(S.kalverstraat), buildingHint(B.orphanageNew)], { source: 'rijksmuseum', kind: 'print', yearFrom: 1700, yearTo: 1710 });
    expect(why).toBe('linked building');
    expect(placement).toMatchObject({ precision: 'address', method: 'building', lon: OLD_SITE[0], lat: OLD_SITE[1] });
  });

  it('leaves such a link alone when a linked street lies at the new building, and for later years', () => {
    const before = place('IJsbaanpad', [streetHint(S.amstelveenseweg), streetHint(S.ijsbaanpad), buildingHint(B.orphanageNew)], { yearFrom: 1940, yearTo: 1940 });
    expect(before.placement).toMatchObject({ precision: 'address', method: 'building', lon: NEW_SITE[0], lat: NEW_SITE[1] });
    const later = place('Luchtfoto van het (nieuwe) Burgerweeshuis', [buildingHint(B.orphanageNew)], { yearFrom: 1970, yearTo: 1970 });
    expect(later.placement).toMatchObject({ precision: 'address', method: 'building', lon: NEW_SITE[0], lat: NEW_SITE[1] });
  });
});

describe('a record that links several buildings or other structures', () => {
  const museum = { source: 'rijksmuseum' as const, kind: 'print' as const, yearFrom: 1800, yearTo: 1800 };

  it('takes the one the title names, not the first link', () => {
    const { placement, why } = place('Gezicht op de Raampoort te Amsterdam', [wikidataHint('Q1130722', 'Westerkerk'), wikidataHint('Q893046', 'Singel'), wikidataHint('Q2604242', 'Raampoort')], museum);
    expect(why).toBe('wikidata coordinates');
    expect(placement).toMatchObject({ precision: 'address', method: 'coords', lon: 4.878, lat: 52.3745 });
  });

  it('does not choose when the title names none and they lie far apart', () => {
    const hints = [wikidataHint('Q1419675', 'Nieuwe Kerk'), wikidataHint('Q1130722', 'Westerkerk'), wikidataHint('Q3408888', 'Oosterkerk')];
    expect(place('Twaalf verschillende kerken te Amsterdam', hints, museum)).toEqual({ why: 'several places' });
    // Place labels that repeat the links do not bring it back.
    expect(place('Twaalf verschillende kerken te Amsterdam', [...hints, text('place-label', 'Nieuwe Kerk')], museum)).toEqual({ why: 'several places' });
  });

  it('then shows the record on its linked street, when it has one', () => {
    const { placement, why } = place('Wereldkroniek, 20 september 1902', [wikidataHint('Q893046', 'Singel'), wikidataHint('Q1130722', 'Westerkerk'), wikidataHint('Q3408888', 'Oosterkerk')], museum);
    expect(why).toBe('linked street');
    expect(placement).toMatchObject({ precision: 'street', streetUris: [S.singel] });
  });

  it('takes the first as before when they lie together', () => {
    const { placement } = place('Gezicht op de stad', [wikidataHint('Q1419675', 'Nieuwe Kerk'), wikidataHint('Q623558', 'Oude Kerk')], museum);
    expect(placement).toMatchObject({ precision: 'address', method: 'building', lon: 4.8917777, lat: 52.3739466 });
  });

  it('does the same for linked buildings of the building list', () => {
    expect(place('Twee kerken', [buildingHint(B.westerkerk), buildingHint(B.oosterkerk)], museum)).toEqual({ why: 'several places' });
    expect(place('De Oosterkerk', [buildingHint(B.westerkerk), buildingHint(B.oosterkerk)], museum).placement).toMatchObject({ method: 'building', lon: 4.9193073, lat: 52.3699893 });
  });
});

describe('a linked building far from the linked street that the title names', () => {
  it('shows the record on that street when the title does not name the building', () => {
    const { placement, why } = place('Luchtfoto van de Apollolaan en omgeving', [streetHint(S.stadionweg), streetHint(S.apollolaan), buildingHint(B.stadion)], { yearFrom: 1935, yearTo: 1935 });
    expect(why).toBe('linked street, building far from the street in the title');
    expect(placement).toMatchObject({ precision: 'street', method: 'street' });
    expect(placement?.streetUris[0]).toBe(S.apollolaan);
  });

  it('keeps the building when the title names it', () => {
    const { placement, why } = place('Olympisch Stadion gezien vanaf de Apollolaan', [streetHint(S.apollolaan), buildingHint(B.stadion)]);
    expect(why).toBe('linked building');
    expect(placement).toMatchObject({ precision: 'address', method: 'building' });
  });

  it('keeps the building when it lies at the street the title names, or when the title names no linked street', () => {
    expect(place('Stadionweg met tram', [streetHint(S.stadionweg), buildingHint(B.stadion)]).placement).toMatchObject({ precision: 'address', method: 'building' });
    expect(place('Wielerwedstrijd', [streetHint(S.apollolaan), buildingHint(B.stadion)]).placement).toMatchObject({ precision: 'address', method: 'building' });
  });
});

describe('an address point far from the linked street that the title names', () => {
  it('shows the record on that street, although the point lies at another linked street', () => {
    const { placement, why } = place('Overhoeks', [streetHint(S.ruijterkade), streetHint(S.overhoeks), buildingHint(B.havengebouw), pointHint(106653)], { yearFrom: 2007, yearTo: 2007 });
    expect(why).toBe('linked street, address point far from the street');
    expect(placement).toMatchObject({ precision: 'street', method: 'street' });
    expect(placement?.streetUris[0]).toBe(S.overhoeks);
  });

  it('keeps the point when the title names the street the point lies at', () => {
    const first = place('De Ruijterkade 7, Havengebouw', [streetHint(S.ruijterkade), streetHint(S.overhoeks), pointHint(106653)]);
    expect(first.why).toBe('address points');
    const both = place('Overhoeks gezien vanaf de De Ruijterkade', [streetHint(S.ruijterkade), streetHint(S.overhoeks), pointHint(106653)]);
    expect(both.why).toBe('address points');
  });

  it('keeps the point as before when the title names no linked street', () => {
    const { placement, why } = place('Gezicht over het IJ', [streetHint(S.ruijterkade), streetHint(S.overhoeks), pointHint(106653)]);
    expect(why).toBe('address points');
    expect(placement).toMatchObject({ precision: 'address', method: 'hisgis' });
  });

  it('keeps the point for the river Amstel: the river runs on for kilometres beyond the street called Amstel', () => {
    const { placement, why } = place('Amstel', [streetHint(S.amstel), streetHint(S.weesperzijde), pointHint(139849)], { yearFrom: 1946, yearTo: 1946 });
    expect(why).toBe('address points');
    expect(placement).toMatchObject({ precision: 'address', method: 'hisgis', lon: 4.9076635 });
    // Also when the title names another linked street next to the river: the title then does not narrow it down.
    const two = place('De Amstel gezien naar de Kerkstraat', [streetHint(S.amstel), streetHint(S.kerkstraat), streetHint(S.weesperzijde), pointHint(139849)]);
    expect(two.why).toBe('address points');
  });
});

describe('a title that says the image shows another town', () => {
  it('keeps the record off the map on every route: linked street, address point, building, text', () => {
    expect(place('De Ossenmarkt, thans Botermarkt, te Haarlem', [streetHint(S.nieuwmarkt)])).toEqual({ why: 'other town' });
    expect(place('Portugees-Israëlitische begraafplaats Beth Haim in Ouderkerk aan de Amstel', [streetHint(S.kerkstraat), pointHint(200001)])).toEqual({ why: 'other town' });
    expect(place('De Hogerwoerdse Poort te Leiden', [wikidataHint('Q893046', 'Singel')], { source: 'rijksmuseum' })).toEqual({ why: 'other town' });
    expect(place('Kerk te Woerden', [buildingHint(B.westerkerk)])).toEqual({ why: 'other town' });
  });

  it('reads the town at the start, at the end and in brackets', () => {
    expect(place('Duivendrecht, Rijksstraatweg 226', [streetHint(S.rijksstraatweg)])).toEqual({ why: 'other town' });
    expect(place('Zuideinde 198 - 200 (ged.) v.r.n.l. Geheel rechts Zuideinde 196, Oostzaan', [streetHint(S.zuideinde)])).toEqual({ why: 'other town' });
    expect(place('Broekermeerdijk 18, Broek in Waterland')).toEqual({ why: 'other town' });
    expect(place('Nes (bij Uithoorn)', [streetHint(S.nes)])).toEqual({ why: 'other town' });
    expect(place('De haven en de Dam (Zaandam)', [streetHint(S.nieuwmarkt)])).toEqual({ why: 'other town' });
  });

  it('does not take the town of a publisher for the place of the image', () => {
    expect(place('Insulindeweg. Uitgave N.V. Rembrandt, Utrecht', [streetHint(S.insulindeweg)]).placement).toMatchObject({ precision: 'street' });
    expect(place('Rozengracht. Uitgave: Weenenk & Snel, Den Haag', [streetHint(S.rozengracht)]).placement).toMatchObject({ precision: 'street' });
    expect(place('Nieuwmarkt. Uitg. Brinio, Rotterdam', [streetHint(S.nieuwmarkt)]).placement).toMatchObject({ precision: 'street' });
  });

  it('does not take the town of a maker, a client or another event for the place of the image', () => {
    const titles = [
      'Verbouwing van het woonhuis, Kerkstraat 179 in opdracht van de heer J.W.D. Francken en i.s.m. tuinarchitect W.F. Tersteeg te Naarden',
      'De brug bij de Kerkstraat, vervaardigd door de firma Figee in Haarlem',
      'Racewagen-show in de Kerkstraat in verband met een festival in Zandvoort op 16 september 1984',
      'Kerkstraat. Interieur met gevelsteen afkomstig uit de begraafplaats te Ouderkerk aan de Amstel',
      'De brug gezien vanaf de Kerkstraat in oostelijke richting, op de achtergrond de Hemkade in Zaandam',
      'Het talud gezien vanaf de Kerkstraat. Op de achtergrond de Tobias Asserlaan, Diemen',
      "Kerkstraat 32-34, café, interieur met een tegeltableau van de Zuid Hollandsche Bierbrouwerij, Den Haag",
      'Kerkstraat met perrons en wagons. Weenenk & Snel, Den Haag',
    ];
    for (const title of titles) expect(place(title, [streetHint(S.kerkstraat)]).placement, title).toBeDefined();
    // The town of the image itself still counts, also when such a word comes after it.
    expect(place('De sleepboot Hercules op de Voorzaan in Zaandam, gebouwd in opdracht van de heer Goedkoop', [streetHint(S.kerkstraat)])).toEqual({ why: 'other town' });
    expect(place('Opname van de fabrieksbrandweer van verffabriek Pieter Schoen te Zaandam, 13 mei', [streetHint(S.kerkstraat)])).toEqual({ why: 'other town' });
  });

  it('reads "gemeente" and a town as the place of the image, with or without brackets', () => {
    expect(place('Luchtfoto van de gemeente Ouder-Amstel in wintertooi gezien in noordelijke richting', [streetHint(S.amstel)])).toEqual({ why: 'other town' });
    expect(place('Luchtfoto van de Weespertrekvaart (gemeente Diemen) en omgeving', [streetHint(S.kerkstraat)])).toEqual({ why: 'other town' });
  });

  it('leaves a title alone that also names Amsterdam, or that only names a place near by', () => {
    expect(place('Trekschuit van Amsterdam naar Haarlem, vertrek te Haarlem of te Amsterdam', [streetHint(S.haarlemmerweg)]).placement).toMatchObject({ precision: 'street' });
    expect(place('Haarlemmerweg bij Halfweg', [streetHint(S.haarlemmerweg)]).placement).toMatchObject({ precision: 'street' });
    expect(place('De Meerweg in Sloterdijk', [streetHint(S.meerweg)]).placement).toMatchObject({ precision: 'street' });
    expect(place('Haarlemmerweg, richting Haarlem', [streetHint(S.haarlemmerweg)]).placement).toMatchObject({ precision: 'street' });
  });

  it('knows that Tuindorp Oostzaan is a neighbourhood of Amsterdam, not the village of Oostzaan', () => {
    expect(place('Ingang Tuindorp Oostzaan gezien vanaf de Oostzanerdijk').placement?.streetUris).toEqual([S.oostzanerdijk]);
    expect(place('Oostzanerdijk, Tuindorp Oostzaan').placement?.streetUris).toEqual([S.oostzanerdijk]);
    // The village itself still switches a street name near it off.
    expect(place('Zuideinde 213 Oostzaan')).toEqual({ why: 'no place' });
  });

  it('calls a record that only links a "street" that is another town by that name', () => {
    expect(place('Raadhuis', [streetHint(S.diemen)])).toEqual({ why: 'other town' });
  });
});

describe('a sheet of a map book of the orphanage: the map shows its land in polders and villages far from the city', () => {
  it('is not placed by a name in its text', () => {
    expect(place('Kaart (rechtsboven genummerd) 73 van kaartboek C van het Burgerweeshuis met een weer gelegen aan de dijk van de Oude Rijn bij De Nes onder Vleuten', [], { yearFrom: 1684, yearTo: 1687 })).toEqual({ why: 'no place' });
    expect(place('Bovenste deel van kaart 42 van kaartboek D van het Burgerweeshuis met een stuk land gelegen in de Ban van Castricum aan de Kerkstraat', [text('description', 'Kerkstraat')])).toEqual({ why: 'no place' });
  });

  it('keeps the place that its own links give', () => {
    expect(place('Kaart 3 van kaartboek C van het Burgerweeshuis met een erf aan de Kerkstraat', [streetHint(S.kerkstraat)]).placement).toMatchObject({ precision: 'street' });
  });

  it('leaves other maps alone: the map books of the city and of the hospitals show plots in the city', () => {
    expect(place('Kaart van de Kerkstraat en omgeving').why).toBe('text: title');
    expect(place('Kaart 10 van het derde kaartboek van de gasthuizen met twee percelen gelegen aan de zuidzijde van de Kerkstraat').why).toBe('text: title');
    expect(place('Kaart 62 van Kaartboek C, afkomstig uit het archief van Thesaurieren Ordinaris, met een blok kavels aan de Kerkstraat').why).toBe('text: title');
  });
});

describe('names that are too general to place an image by text alone', () => {
  it('does not read a village street, an island or a town wall as the street that was once called so', () => {
    expect(place('Dorpsstraat, Sloten')).toEqual({ why: 'no place' });
    expect(place('Haven op Marken')).toEqual({ why: 'no place' });
    // The street's own name still counts, and so does a link.
    expect(place('Velserweg').placement).toMatchObject({ precision: 'street', streetUris: [S.velserweg] });
    expect(place('Dorpsstraat', [streetHint(S.velserweg)]).placement).toMatchObject({ precision: 'street', streetUris: [S.velserweg] });
  });

  it('does not read a common building word as the one building of the list that is called so', () => {
    expect(place('Rechthuis en Kerk te Westzaanen', [], { source: 'rijksmuseum' })).toEqual({ why: 'no place' });
    expect(place('IJsselstein, foto 3, N.H. kerk', [], { source: 'commons-saa' }).placement).toBeUndefined();
    expect(place('Gemeenlandshuis van Rijnland te Halfweg', [], { source: 'rijksmuseum' })).toEqual({ why: 'no place' });
    // A link to that building still counts.
    expect(place('Rechthuis', [buildingHint(B.rechthuis)]).placement).toMatchObject({ precision: 'address', method: 'building' });
  });

  it('does not read a street name that goes on with "van" and a name: it is part of a longer name', () => {
    expect(place('Elzenhagen Noord. Bouwkuip woningbouwproject Singel van Noord')).toEqual({ why: 'no place' });
    expect(place('Plattegrond van de bebouwing van het Oosteinde van Amsterdam')).toEqual({ why: 'no place' });
    expect(place('Singel van de Brouwersgracht af gezien').placement).toMatchObject({ precision: 'street', streetUris: [S.singel] });
    expect(place('Singel 12 van Amsterdam').placement).toMatchObject({ streetUris: [S.singel] });
  });
});

describe('Dubbele Buurt: before 1963 the name is a hamlet at the Overtoom, not the street of 1963', () => {
  it('does not follow a link to the street for an older image, and reads the title instead', () => {
    const { placement, why } = place('Amstelveenseweg', [streetHint(S.dubbeleBuurt)], { kind: 'building-drawing', yearFrom: 1879, yearTo: 1879 });
    expect(why).toBe('text: title');
    expect(placement).toMatchObject({ precision: 'street', streetUris: [S.amstelveenseweg] });
  });

  it('does not read the name in a text of an older image', () => {
    expect(place('De Dubbele Buurt te Amsterdam', [text('place-label', 'Dubbele Buurt')], { source: 'rijksmuseum', kind: 'drawing', yearFrom: 1870, yearTo: 1926 })).toEqual({ why: 'no place' });
  });

  it('keeps an image from 1963 on, and an image without a year, on the street', () => {
    expect(place('Dubbele Buurt', [streetHint(S.dubbeleBuurt)], { yearFrom: 1985, yearTo: 1985 }).placement).toMatchObject({ precision: 'street', streetUris: [S.dubbeleBuurt] });
    expect(place('Dubbele Buurt', [streetHint(S.dubbeleBuurt)]).placement).toMatchObject({ precision: 'street', streetUris: [S.dubbeleBuurt] });
  });
});

describe('a place label names the street and the title starts with that street and a house number', () => {
  it('looks up the number, as for a linked street', () => {
    const { placement, why } = place('Kerkstraat 179, voorgevel', [text('place-label', 'Kerkstraat')], { source: 'saa-monuments', yearFrom: 1960, yearTo: 1960 });
    expect(why).toBe('text: place-label');
    expect(placement).toMatchObject({ precision: 'address', method: 'housenumber-hist', lon: 4.893, lat: 52.3649, houseNumber: '179', streetUris: [S.kerkstraat] });
  });

  it('stays on the street when the title starts with another street or the number is not known', () => {
    expect(place('Nes 12, hoek Kerkstraat', [text('place-label', 'Kerkstraat')]).placement).toMatchObject({ precision: 'street', streetUris: [S.kerkstraat] });
    expect(place('Kerkstraat 999', [text('place-label', 'Kerkstraat')]).placement).toMatchObject({ precision: 'street', streetUris: [S.kerkstraat] });
  });
});

describe('a title that starts with an old name of the linked street, which another street carries today', () => {
  it('reads no house number from it when a place label of the record names that other street', () => {
    const { placement, why } = place('Zandstraat 2 - 28', [streetHint(S.zanddwarsstraat), text('place-label', 'Zandstraat')], { source: 'saa-monuments', yearFrom: 1960, yearTo: 1960 });
    expect(why).toBe('linked street');
    expect(placement).toMatchObject({ precision: 'street', streetUris: [S.zanddwarsstraat] });
  });

  it('reads the number as before without such a label', () => {
    const { placement, why } = place('Zandstraat 2 - 28', [streetHint(S.zanddwarsstraat)], { yearFrom: 1900, yearTo: 1900 });
    expect(why).toBe('linked street and house number');
    expect(placement).toMatchObject({ precision: 'address', houseNumber: '2' });
  });
});
