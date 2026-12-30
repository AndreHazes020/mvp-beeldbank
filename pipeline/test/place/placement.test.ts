import { describe, expect, it } from 'vitest';
import { distanceM, lineMidpoint } from '../../src/lib/geo.ts';
import { AMSTERDAM_BOX, MAX_HISGIS_POINTS, MAX_HISGIS_SPREAD_M, MAX_PLACES_SPREAD_M, placeRecord } from '../../src/place/placement.ts';
import type { PlaceHint } from '../../src/schema.ts';
import { BUILDINGS, STREETS, URI, makeBuildings, makeGeocoder, makeStreets, record, street, type FakeGeocoder } from './helpers.ts';

const streets = makeStreets(STREETS);
const buildings = makeBuildings(BUILDINGS);
const streetOf = (uri: string) => streets.byUri.get(uri)!;

function ctx(geocoder: FakeGeocoder = makeGeocoder(), wikidataCoords?: Map<string, [number, number]>) {
  return { streets, geocoder, buildings, wikidataCoords };
}

const streetHint = (uri: string): PlaceHint => ({ type: 'adamlink-street', uri });
const buildingHint = (uri: string): PlaceHint => ({ type: 'adamlink-building', uri });
const pointHint = (uri: string): PlaceHint => ({ type: 'hisgis-point', uri });
const text = (field: 'title' | 'description' | 'place-label' | 'category', t: string): PlaceHint => ({ type: 'text', field, text: t });

const LP = 'https://hisgis.nl/resource/atm/lp-';
const K467: [number, number] = [4.887054, 52.365928];
const M_PER_DEG_LAT = 111_195;

/** `n` points in a row going north from `from`, `stepM` metres apart. */
function pointsNorth(n: number, from: [number, number], stepM: number): Record<string, [number, number]> {
  const points: Record<string, [number, number]> = {};
  for (let i = 0; i < n; i++) points[LP + (1000 + i)] = [from[0], from[1] + (i * stepM) / M_PER_DEG_LAT];
  return points;
}

describe('the limits', () => {
  it('are the ones of the plan', () => {
    expect(MAX_HISGIS_POINTS).toBe(20);
    expect(MAX_HISGIS_SPREAD_M).toBe(50);
    expect(MAX_PLACES_SPREAD_M).toBe(250);
    expect(AMSTERDAM_BOX).toEqual({ west: 4.72, east: 5.11, south: 52.27, north: 52.44 });
  });
});

describe('placeRecord: address points (step 1)', () => {
  it('puts a record with a few points close together at their centre', () => {
    const points = pointsNorth(3, K467, 10);
    const r = record({ title: 'Keizersgracht 467-471' }, [streetHint(URI.keizersgracht), ...Object.keys(points).map(pointHint)]);
    const { placement, why } = placeRecord(r, ctx(makeGeocoder({ points })));
    expect(placement).toMatchObject({ precision: 'address', method: 'hisgis', pointCount: 3, streetUris: [URI.keizersgracht] });
    expect(distanceM(placement!.lon, placement!.lat, K467[0], K467[1] + 10 / M_PER_DEG_LAT)).toBeLessThan(0.5);
    expect(placement!.spreadM).toBeGreaterThan(9.5);
    expect(placement!.spreadM).toBeLessThan(10.5);
    expect(placement!.houseNumber).toBeUndefined();
    expect(why).toBe('address points');
  });

  it('puts a record with 241 points at street level, not at an address', () => {
    const points = pointsNorth(241, [4.8832, 52.3650], 0.1); // 24 m from end to end: only the number is wrong
    const r = record({ title: 'Prinsengracht' }, [streetHint(URI.prinsengracht), ...Object.keys(points).map(pointHint)]);
    const { placement } = placeRecord(r, ctx(makeGeocoder({ points })));
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.prinsengracht] });
    expect(placement!.pointCount).toBeUndefined();
  });

  it('puts a record with 3 points 400 m apart at street level', () => {
    const points = pointsNorth(3, [4.8832, 52.3650], 400);
    const r = record({ title: 'Prinsengracht' }, [streetHint(URI.prinsengracht), ...Object.keys(points).map(pointHint)]);
    const { placement } = placeRecord(r, ctx(makeGeocoder({ points })));
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.prinsengracht] });
  });

  it('accepts 20 points and a spread just inside the limit, refuses 21', () => {
    const twenty = pointsNorth(20, K467, 5); // 95 m long, 47.5 m from the centre
    const ok = placeRecord(record({ title: 'Keizersgracht' }, [streetHint(URI.keizersgracht), ...Object.keys(twenty).map(pointHint)]), ctx(makeGeocoder({ points: twenty })));
    expect(ok.placement).toMatchObject({ precision: 'address', method: 'hisgis', pointCount: 20 });

    const twentyOne = pointsNorth(21, K467, 1);
    const no = placeRecord(record({ title: 'Keizersgracht' }, [streetHint(URI.keizersgracht), ...Object.keys(twentyOne).map(pointHint)]), ctx(makeGeocoder({ points: twentyOne })));
    expect(no.placement).toMatchObject({ precision: 'street' });
  });

  it('refuses a spread just over the limit', () => {
    const points = pointsNorth(2, K467, 104); // 52 m from the centre
    const r = record({ title: 'Keizersgracht' }, [streetHint(URI.keizersgracht), ...Object.keys(points).map(pointHint)]);
    expect(placeRecord(r, ctx(makeGeocoder({ points }))).placement).toMatchObject({ precision: 'street' });
  });

  it('never gives an address to a record whose points are refused, also when the title has a house number or a building is linked', () => {
    const points = pointsNorth(3, [4.8832, 52.3650], 400);
    const geocoder = makeGeocoder({ points, numbers: { [`${URI.prinsengracht} 300`]: { lon: 4.8831, lat: 52.3700, method: 'housenumber-hist' } } });
    const r = record({ title: 'Prinsengracht 300' }, [streetHint(URI.prinsengracht), buildingHint(URI.westerkerk), ...Object.keys(points).map(pointHint)]);
    const { placement, why } = placeRecord(r, ctx(geocoder));
    expect(placement).toMatchObject({ precision: 'street', method: 'street' });
    expect(why).toBe('linked street, address points too many or too far apart');
  });

  it('reads only a street from the text of a record whose points are refused', () => {
    const points = pointsNorth(3, [4.8832, 52.3650], 400);
    const geocoder = makeGeocoder({ points, numbers: { [`${URI.prinsengracht} 300`]: { lon: 4.8831, lat: 52.3700, method: 'housenumber-hist' } } });
    const r = record({ title: 'Prinsengracht 300' }, Object.keys(points).map(pointHint));
    expect(placeRecord(r, ctx(geocoder)).placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.prinsengracht] });
    expect(geocoder.asked).toEqual([]);
  });

  it('counts a point once when it is linked twice', () => {
    const points = pointsNorth(1, K467, 0);
    const uri = Object.keys(points)[0];
    const r = record({ title: 'Keizersgracht 467' }, [pointHint(uri), pointHint(uri)]);
    expect(placeRecord(r, ctx(makeGeocoder({ points }))).placement).toMatchObject({ method: 'hisgis', pointCount: 1, spreadM: 0 });
  });

  it('goes on to the other rules when no linked point has a position', () => {
    const geocoder = makeGeocoder({ numbers: { [`${URI.keizersgracht} 467`]: { lon: K467[0], lat: K467[1], method: 'housenumber-hist' } } });
    const r = record({ title: 'Keizersgracht 467' }, [streetHint(URI.keizersgracht), pointHint(LP + '125252')]);
    expect(placeRecord(r, ctx(geocoder)).placement).toMatchObject({ precision: 'address', method: 'housenumber-hist' });
  });
});

describe('placeRecord: house number in the title (step 2)', () => {
  it('gives an address for "Keizersgracht 467" with the street linked and a geocoder that knows 467', () => {
    const geocoder = makeGeocoder({ numbers: { [`${URI.keizersgracht} 467`]: { lon: K467[0], lat: K467[1], method: 'housenumber-hist' } } });
    const r = record({ title: 'Keizersgracht 467', yearFrom: 1890, yearTo: 1900 }, [streetHint(URI.keizersgracht)]);
    const { placement, why } = placeRecord(r, ctx(geocoder));
    expect(placement).toEqual({
      precision: 'address',
      method: 'housenumber-hist',
      lon: K467[0],
      lat: K467[1],
      streetUris: [URI.keizersgracht],
      houseNumber: '467',
    });
    expect(why).toBe('linked street and house number');
    expect(geocoder.asked).toEqual([{ streetUri: URI.keizersgracht, number: '467', year: 1895 }]);
  });

  it('passes on the method of the geocoder for a present-day address', () => {
    const geocoder = makeGeocoder({ numbers: { [`${URI.keizersgracht} 467`]: { lon: K467[0], lat: K467[1], method: 'housenumber-bag' } } });
    const r = record({ title: 'Keizersgracht 467' }, [streetHint(URI.keizersgracht)]);
    expect(placeRecord(r, ctx(geocoder)).placement).toMatchObject({ precision: 'address', method: 'housenumber-bag', houseNumber: '467' });
    expect(geocoder.asked[0].year).toBeUndefined();
  });

  it('asks without the letter when the number with its letter is unknown', () => {
    const geocoder = makeGeocoder({ numbers: { [`${URI.keizersgracht} 12`]: { lon: 4.8857, lat: 52.3790, method: 'housenumber-hist' } } });
    const r = record({ title: 'Keizersgracht 12a' }, [streetHint(URI.keizersgracht)]);
    expect(placeRecord(r, ctx(geocoder)).placement).toMatchObject({ precision: 'address', houseNumber: '12' });
  });

  it('falls back to the street when the geocoder does not know the number', () => {
    const r = record({ title: 'Keizersgracht 1890' }, [streetHint(URI.keizersgracht)]);
    const { placement } = placeRecord(r, ctx());
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.keizersgracht] });
    expect(placement!.houseNumber).toBeUndefined();
  });

  it('reads the number only for a linked street that the title starts with', () => {
    const geocoder = makeGeocoder({ numbers: { [`${URI.keizersgracht} 467`]: { lon: K467[0], lat: K467[1], method: 'housenumber-hist' } } });
    const r = record({ title: 'Gezicht vanaf de Keizersgracht 467' }, [streetHint(URI.keizersgracht)]);
    expect(placeRecord(r, ctx(geocoder)).placement).toMatchObject({ precision: 'street' });
  });

  it('makes the street with the house number the primary street', () => {
    const geocoder = makeGeocoder({ numbers: { [`${URI.keizersgracht} 467`]: { lon: K467[0], lat: K467[1], method: 'housenumber-hist' } } });
    const r = record({ title: 'Keizersgracht 467' }, [streetHint(URI.prinsengracht), streetHint(URI.keizersgracht)]);
    expect(placeRecord(r, ctx(geocoder)).placement).toMatchObject({ precision: 'address', streetUris: [URI.keizersgracht, URI.prinsengracht] });
  });
});

describe('placeRecord: coordinates (step 3)', () => {
  it('uses the coordinates of the object', () => {
    const r = record({ title: 'Huis met de Hoofden', source: 'commons-rce' }, [{ type: 'coords', lon: 4.88665, lat: 52.37643, of: 'object' }]);
    const { placement, why } = placeRecord(r, ctx());
    expect(placement).toEqual({ precision: 'address', method: 'coords', lon: 4.88665, lat: 52.37643, streetUris: [] });
    expect(why).toBe('coordinates');
  });

  it('uses coordinates of unknown kind', () => {
    const r = record({ title: 'Zonder titel', source: 'commons-other' }, [{ type: 'coords', lon: 4.9, lat: 52.37, of: 'unknown' }]);
    expect(placeRecord(r, ctx()).placement).toMatchObject({ precision: 'address', method: 'coords' });
  });

  it('ignores coordinates of the camera', () => {
    const camera: PlaceHint = { type: 'coords', lon: 4.9, lat: 52.37, of: 'camera' };
    expect(placeRecord(record({ title: 'Zonder titel', source: 'commons-other' }, [camera]), ctx())).toEqual({ why: 'no place' });

    const withStreet = placeRecord(record({ title: 'Keizersgracht in de sneeuw', source: 'commons-other' }, [camera]), ctx());
    expect(withStreet.placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.keizersgracht] });
  });

  it('keeps an object outside the Amsterdam box off the map, whatever the title says', () => {
    const r = record({ title: 'Kerkstraat', source: 'commons-other' }, [{ type: 'coords', lon: 4.6368, lat: 52.3812, of: 'object' }]);
    expect(placeRecord(r, ctx())).toEqual({ why: 'coordinates outside the area' });
  });

  it('accepts the corners of the box and nothing beyond', () => {
    const at = (lon: number, lat: number) =>
      placeRecord(record({ title: 'Zonder titel', source: 'commons-other' }, [{ type: 'coords', lon, lat, of: 'object' }]), ctx()).placement;
    expect(at(4.72, 52.27)).toBeDefined();
    expect(at(5.11, 52.44)).toBeDefined();
    expect(at(4.7199, 52.3)).toBeUndefined();
    expect(at(4.9, 52.4401)).toBeUndefined();
  });

  it('ignores coordinates that are no numbers', () => {
    const r = record({ title: 'Zonder titel', source: 'commons-other' }, [{ type: 'coords', lon: Number.NaN, lat: 52.37, of: 'object' }]);
    expect(placeRecord(r, ctx())).toEqual({ why: 'no place' });
  });
});

describe('placeRecord: buildings and Wikidata (step 4)', () => {
  it('puts a record with a linked building at the building, with its streets', () => {
    const r = record({ title: 'De Westerkerk' }, [streetHint(URI.prinsengracht), buildingHint(URI.westerkerk)]);
    const { placement, why } = placeRecord(r, ctx());
    expect(placement).toEqual({ precision: 'address', method: 'building', lon: 4.8838, lat: 52.3745, streetUris: [URI.prinsengracht] });
    expect(why).toBe('linked building');
  });

  it('takes the linked building that the title names first', () => {
    const r = record({ title: 'De Nieuwe Kerk naast het Paleis op de Dam' }, [buildingHint(URI.paleis), buildingHint(URI.nieuweKerk)]);
    expect(placeRecord(r, ctx()).placement).toMatchObject({ method: 'building', lon: 4.8918, lat: 52.3739 });
  });

  it('takes the first linked building when the title names none', () => {
    const r = record({ title: 'Feestverlichting' }, [buildingHint(URI.paleis), buildingHint(URI.nieuweKerk)]);
    expect(placeRecord(r, ctx()).placement).toMatchObject({ method: 'building', lon: 4.8914, lat: 52.3731 });
  });

  it('resolves a Wikidata hint to the building with that item', () => {
    const r = record({ title: 'Gezicht op een kerk', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q923643', label: 'Westerkerk' }]);
    const { placement, why } = placeRecord(r, ctx());
    expect(placement).toMatchObject({ precision: 'address', method: 'building', lon: 4.8838, lat: 52.3745 });
    expect(why).toBe('wikidata building');
  });

  it('resolves a Wikidata hint to the building with that item when the hint has no name', () => {
    const r = record({ title: 'Gezicht op een kerk', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q923643' }]);
    const { placement, why } = placeRecord(r, ctx());
    expect(placement).toMatchObject({ precision: 'address', method: 'building', lon: 4.8838, lat: 52.3745 });
    expect(why).toBe('wikidata building');
  });

  it('finds the building of an item by name in an index that cannot be asked by item', () => {
    const byNameOnly = { ...buildings, byWikidata: undefined };
    const r = record({ title: 'Gezicht op een kerk', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q923643', label: 'Westerkerk' }]);
    const { placement, why } = placeRecord(r, { ...ctx(), buildings: byNameOnly });
    expect(placement).toMatchObject({ precision: 'address', method: 'building', lon: 4.8838, lat: 52.3745 });
    expect(why).toBe('wikidata building');
    expect(placeRecord(record({ title: 'Gezicht op een kerk' }, [{ type: 'wikidata', qid: 'Q923643' }]), { ...ctx(), buildings: byNameOnly }).placement).toBeUndefined();
  });

  it('takes a building without an item by the name of the hint only when the name says it is a building', () => {
    const local = makeBuildings([
      { uri: 'b:holland', name: 'Holland', point: [4.9, 52.37] },
      { uri: 'b:poort', name: 'Haarlemmerpoort', point: [4.8832, 52.3844] },
    ]);
    const region = record({ title: 'Kaart', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q102911', label: 'Holland' }]);
    expect(placeRecord(region, { ...ctx(), buildings: local })).toEqual({ why: 'no place' });
    const gate = record({ title: 'Kaart', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q2468147', label: 'Haarlemmerpoort' }]);
    expect(placeRecord(gate, { ...ctx(), buildings: local }).placement).toMatchObject({ method: 'building', lon: 4.8832, lat: 52.3844 });
  });

  it('does not take a building with the same name but another item', () => {
    const r = record({ title: 'Gezicht op een kerk', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q999', label: 'Westerkerk' }]);
    expect(placeRecord(r, ctx()).placement).toBeUndefined();
  });

  it('resolves a Wikidata hint to coordinates when no building carries it', () => {
    const coords = new Map<string, [number, number]>([['Q2059157', [4.8997, 52.3791]]]);
    const r = record({ title: 'Gezicht op een station', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q2059157', label: 'Station Amsterdam Centraal' }]);
    const { placement, why } = placeRecord(r, ctx(makeGeocoder(), coords));
    expect(placement).toEqual({ precision: 'address', method: 'coords', lon: 4.8997, lat: 52.3791, streetUris: [] });
    expect(why).toBe('wikidata coordinates');
  });

  it('accepts the item written as an address', () => {
    const coords = new Map<string, [number, number]>([['Q2059157', [4.8997, 52.3791]]]);
    const r = record({ title: 'Gezicht op een station', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'http://www.wikidata.org/entity/Q2059157', label: 'Station Amsterdam Centraal' }]);
    expect(placeRecord(r, ctx(makeGeocoder(), coords)).placement).toMatchObject({ method: 'coords' });
  });

  it('gives an item without a name area precision: nothing says it is a building (decision D8)', () => {
    const coords = new Map<string, [number, number]>([['Q2059157', [4.8997, 52.3791]]]);
    const r = record({ title: 'Gezicht op een station', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'http://www.wikidata.org/entity/Q2059157' }]);
    expect(placeRecord(r, ctx(makeGeocoder(), coords))).toEqual({
      placement: { precision: 'area', method: 'area', lon: 4.8997, lat: 52.3791, streetUris: [], areaKey: 'wd:Q2059157', areaName: 'Q2059157' },
      why: 'wikidata area',
    });
  });

  it('treats a Wikidata item that is a street as a street, also when coordinates are known for it', () => {
    const coords = new Map<string, [number, number]>([['Q1345772', [4.8870, 52.3690]]]);
    const r = record({ title: 'Grachtenhuizen', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q1345772', label: 'Keizersgracht' }]);
    const { placement, why } = placeRecord(r, ctx(makeGeocoder(), coords));
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.keizersgracht] });
    expect(why).toBe('linked street');
  });

  it('works without a table of Wikidata coordinates', () => {
    const r = record({ title: 'Gezicht op een station', source: 'rijksmuseum' }, [{ type: 'wikidata', qid: 'Q2059157' }]);
    expect(placeRecord(r, { streets, geocoder: makeGeocoder(), buildings })).toEqual({ why: 'no place' });
  });
});

describe('placeRecord: linked streets (step 5)', () => {
  it('puts "Gezicht op de Keizersgracht" on the street, half way along its line', () => {
    const r = record({ title: 'Gezicht op de Keizersgracht' }, [streetHint(URI.keizersgracht)]);
    const { placement, why } = placeRecord(r, ctx());
    const [lon, lat] = lineMidpoint(streetOf(URI.keizersgracht).lines);
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.keizersgracht] });
    expect(distanceM(placement!.lon, placement!.lat, lon, lat)).toBeLessThan(0.1);
    expect(why).toBe('linked street');
  });

  it('makes the street that the title names first the primary street', () => {
    const r = record({ title: 'Hoek Prinsengracht en Keizersgracht' }, [streetHint(URI.keizersgracht), streetHint(URI.herengracht), streetHint(URI.prinsengracht)]);
    const { placement } = placeRecord(r, ctx());
    expect(placement!.streetUris).toEqual([URI.prinsengracht, URI.keizersgracht, URI.herengracht]);
    const [lon, lat] = lineMidpoint(streetOf(URI.prinsengracht).lines);
    expect(distanceM(placement!.lon, placement!.lat, lon, lat)).toBeLessThan(0.1);
  });

  it('takes the first link when the title names none of the streets', () => {
    const r = record({ title: 'Winter in de stad' }, [streetHint(URI.herengracht), streetHint(URI.keizersgracht)]);
    expect(placeRecord(r, ctx()).placement!.streetUris).toEqual([URI.herengracht, URI.keizersgracht]);
  });

  it('lists a street once', () => {
    const r = record({ title: 'Winter in de stad' }, [streetHint(URI.herengracht), streetHint(URI.herengracht)]);
    expect(placeRecord(r, ctx()).placement!.streetUris).toEqual([URI.herengracht]);
  });

  it('uses the point of a street that has no line', () => {
    const r = record({ title: 'Op het hof' }, [streetHint(URI.begijnhof)]);
    expect(placeRecord(r, ctx()).placement).toEqual({ precision: 'street', method: 'street', lon: 4.89, lat: 52.3694, streetUris: [URI.begijnhof] });
  });

  it('takes the next street for the position when the first has no geometry', () => {
    const r = record({ title: 'Bakkersgang' }, [streetHint(URI.bakkersgang), streetHint(URI.kerkstraat)]);
    expect(placeRecord(r, ctx()).placement).toMatchObject({ precision: 'street', streetUris: [URI.kerkstraat, URI.bakkersgang] });
  });

  it('cannot place a record whose only linked street has no geometry', () => {
    const r = record({ title: 'Bakkersgang' }, [streetHint(URI.bakkersgang)]);
    expect(placeRecord(r, ctx())).toEqual({ why: 'no geometry' });
  });

  it('skips a link to a street that the street list does not have', () => {
    const r = record({ title: 'Winter in de stad' }, [streetHint('https://adamlink.nl/geo/street/onbekend/99999'), streetHint(URI.herengracht)]);
    expect(placeRecord(r, ctx()).placement!.streetUris).toEqual([URI.herengracht]);
  });
});

describe('placeRecord: text (step 6)', () => {
  it('keeps "Kerkstraat te Haarlem" without links off the map', () => {
    for (const source of ['rijksmuseum', 'commons-na', 'commons-other', 'saa'] as const) {
      expect(placeRecord(record({ title: 'Kerkstraat te Haarlem', source }), ctx())).toEqual({ why: 'other town' });
    }
  });

  it('places "Kerkstraat te Amsterdam" on the street', () => {
    const { placement, why } = placeRecord(record({ title: 'Kerkstraat te Amsterdam', source: 'rijksmuseum' }), ctx());
    expect(placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.kerkstraat] });
    expect(why).toBe('text: title');
  });

  it('puts "Dam met het Paleis en de Nieuwe Kerk" at the first building', () => {
    // "Paleis" alone is any palace; the church is the first building that the title names.
    const { placement, why } = placeRecord(record({ title: 'Dam met het Paleis en de Nieuwe Kerk', source: 'rijksmuseum' }), ctx());
    expect(placement).toEqual({ precision: 'address', method: 'building', lon: 4.8918, lat: 52.3739, streetUris: [URI.dam] });
    expect(why).toBe('text: title');
  });

  it('puts a square with two named buildings at the first of them', () => {
    const { placement, why } = placeRecord(record({ title: 'Dam met het Koninklijk Paleis en de Nieuwe Kerk', source: 'rijksmuseum' }), ctx());
    expect(placement).toEqual({ precision: 'address', method: 'building', lon: 4.8914, lat: 52.3731, streetUris: [URI.dam] });
    expect(why).toBe('text: title');
  });

  it('cannot place a text that names Prinsengracht and Amstel, 2 km apart', () => {
    const a = lineMidpoint(streetOf(URI.prinsengracht).lines);
    const b = lineMidpoint(streetOf(URI.amstel).lines);
    expect(distanceM(a[0], a[1], b[0], b[1])).toBeGreaterThan(1900);
    expect(placeRecord(record({ title: 'Prinsengracht en Amstel', source: 'rijksmuseum' }), ctx())).toEqual({ why: 'several places' });
  });

  it('takes the first street when several streets lie close together', () => {
    const close = makeStreets([
      street({ uri: 'u:a', name: 'Oudebrugsteeg', lines: [[[4.8950, 52.3750], [4.8962, 52.3748]]] }),
      street({ uri: 'u:b', name: 'Beursstraat', lines: [[[4.8958, 52.3742], [4.8968, 52.3756]]] }),
    ]);
    const placed = placeRecord(record({ title: 'Hoek Beursstraat en Oudebrugsteeg', source: 'rijksmuseum' }), { streets: close, geocoder: makeGeocoder(), buildings });
    expect(placed.placement).toMatchObject({ precision: 'street', method: 'street', streetUris: ['u:b', 'u:a'] });
  });

  it('puts a street with a building on it at the building, however far the building is from the middle of the street', () => {
    const middle = lineMidpoint(streetOf(URI.amstel).lines);
    expect(distanceM(middle[0], middle[1], 4.9118, 52.3502)).toBeGreaterThan(2 * MAX_PLACES_SPREAD_M);
    const { placement } = placeRecord(record({ title: 'De Amstel met het Amstelhotel', source: 'rijksmuseum' }), ctx());
    expect(placement).toEqual({ precision: 'address', method: 'building', lon: 4.9118, lat: 52.3502, streetUris: [URI.amstel] });

    const church = placeRecord(record({ title: 'Prinsengracht met de Westerkerk', source: 'rijksmuseum' }), ctx());
    expect(church.placement).toEqual({ precision: 'address', method: 'building', lon: 4.8838, lat: 52.3745, streetUris: [URI.prinsengracht] });
  });

  it('cannot place a street with a building far from it', () => {
    expect(placeRecord(record({ title: 'Amstel met de Westerkerk in de verte', source: 'rijksmuseum' }), ctx())).toEqual({ why: 'several places' });
  });

  it('takes the street that existed in the year of the image when two carry the name', () => {
    const { placement } = placeRecord(record({ title: 'Emmastraat', source: 'commons-other', yearFrom: 1900, yearTo: 1900 }), ctx());
    expect(placement).toMatchObject({ precision: 'street', streetUris: [URI.emmastraatOld] });
  });

  it('says so when the only name in the text is carried by several streets', () => {
    expect(placeRecord(record({ title: 'Emmastraat', source: 'commons-other', yearFrom: 1950, yearTo: 1950 }), ctx())).toEqual({ why: 'ambiguous name' });
    expect(placeRecord(record({ title: 'Emmastraat', source: 'commons-other' }), ctx())).toEqual({ why: 'ambiguous name' });
  });

  it('gives an address for a house number directly after the street name', () => {
    const geocoder = makeGeocoder({ numbers: { [`${URI.keizersgracht} 467`]: { lon: K467[0], lat: K467[1], method: 'housenumber-bag' } } });
    const r = record({ title: 'Het huis Keizersgracht 467 te Amsterdam', source: 'rijksmuseum', yearFrom: 1700 });
    expect(placeRecord(r, ctx(geocoder)).placement).toEqual({
      precision: 'address',
      method: 'housenumber-bag',
      lon: K467[0],
      lat: K467[1],
      streetUris: [URI.keizersgracht],
      houseNumber: '467',
    });
    expect(geocoder.asked).toEqual([{ streetUri: URI.keizersgracht, number: '467', year: 1700 }]);
  });

  it('gives street precision when the number after the name is unknown', () => {
    const r = record({ title: 'Keizersgracht 1890', source: 'rijksmuseum' });
    expect(placeRecord(r, ctx()).placement).toMatchObject({ precision: 'street', method: 'street', streetUris: [URI.keizersgracht] });
  });

  it('reads the fields in the order category, place-label, title, description and uses the first that names a place', () => {
    const hints = [text('description', 'Gezien vanaf de Amstel'), text('place-label', 'Singel'), text('category', 'Keizersgracht, Amsterdam')];
    const all = placeRecord(record({ title: 'De Prinsengracht', source: 'commons-other' }, hints), ctx());
    expect(all.placement!.streetUris).toEqual([URI.keizersgracht]);
    expect(all.why).toBe('text: category');

    const noCategory = placeRecord(record({ title: 'De Prinsengracht', source: 'commons-other' }, hints.slice(0, 2)), ctx());
    expect(noCategory.placement!.streetUris).toEqual([URI.singel]);
    expect(noCategory.why).toBe('text: place-label');

    const titleOnly = placeRecord(record({ title: 'De Prinsengracht', source: 'commons-other' }, hints.slice(0, 1)), ctx());
    expect(titleOnly.placement!.streetUris).toEqual([URI.prinsengracht]);
    expect(titleOnly.why).toBe('text: title');

    const description = placeRecord(record({ title: 'Stadsgezicht', source: 'commons-other' }, hints.slice(0, 1)), ctx());
    expect(description.placement!.streetUris).toEqual([URI.amstel]);
    expect(description.why).toBe('text: description');
  });

  it('does not look further when the first field with places names several far apart', () => {
    const hints = [text('category', 'Prinsengracht, Amsterdam'), text('category', 'Amstel, Amsterdam')];
    expect(placeRecord(record({ title: 'De Keizersgracht', source: 'commons-other' }, hints), ctx())).toEqual({ why: 'several places' });
  });

  it('counts a place once when two hints of one field name it', () => {
    const hints = [text('category', 'Keizersgracht, Amsterdam'), text('category', 'Keizersgracht 467')];
    const geocoder = makeGeocoder({ numbers: { [`${URI.keizersgracht} 467`]: { lon: K467[0], lat: K467[1], method: 'housenumber-hist' } } });
    expect(placeRecord(record({ title: 'Zonder titel', source: 'commons-other' }, hints), ctx(geocoder)).placement).toMatchObject({
      precision: 'address',
      houseNumber: '467',
      streetUris: [URI.keizersgracht],
    });
  });

  it('keeps a record off the map when its place label is another town', () => {
    const r = record({ title: 'Kerkstraat 12' }, [text('place-label', 'Amstelveen')]);
    expect(placeRecord(r, ctx())).toEqual({ why: 'other town' });
  });

  it('places an archive record without links by its place label', () => {
    const r = record({ title: 'IJsvermaak' }, [text('place-label', 'Singel')]);
    expect(placeRecord(r, ctx()).placement).toMatchObject({ precision: 'street', streetUris: [URI.singel] });
  });

  it('cannot place a text whose only place has no geometry', () => {
    expect(placeRecord(record({ title: 'De Bakkersgang' }), ctx())).toEqual({ why: 'no geometry' });
  });

  it('gives street precision for a name that is both a street and a building', () => {
    const { placement } = placeRecord(record({ title: 'Het Begijnhof', source: 'rijksmuseum' }), ctx());
    expect(placement).toEqual({ precision: 'street', method: 'street', lon: 4.89, lat: 52.3694, streetUris: [URI.begijnhof] });
  });
});

describe('placeRecord: nothing to go on (step 7)', () => {
  it('says "no place" for a record without hints', () => {
    const r = record({ title: 'Portret van een man' });
    r.placeHints = [];
    expect(placeRecord(r, ctx())).toEqual({ why: 'no place' });
  });

  it('says "no place" for a title that names no place', () => {
    expect(placeRecord(record({ title: 'Portret van een man' }), ctx())).toEqual({ why: 'no place' });
  });
});
