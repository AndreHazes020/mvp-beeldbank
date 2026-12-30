/**
 * The two hand-made tables of the placement step (decisions F1 and F3): how they are read, and
 * that the files in the repository hold what the decisions ask for. Nothing here uses the network.
 */
import { describe, expect, it } from 'vitest';
import { normaliseName } from '../../src/geo/streets.ts';
import { AMSTERDAMSE_BOS, loadAreas, parseAreas } from '../../src/place/areas.ts';
import { loadOverrides, parseOverrides, unknownOverrideIds } from '../../src/place/overrides.ts';
import { AMSTERDAM_BOX } from '../../src/place/placement.ts';

const JORDAAN = 'https://adamlink.nl/geo/district/jordaan/626';

describe('the area table (decision F3)', () => {
  it('reads key, name, other spellings, position and source; skips comments and empty lines', () => {
    const table = parseAreas(
      [
        '# a comment',
        '',
        `${JORDAAN}\tJordaan\t\t4.88078\t52.37481\tdistrict list on disk`,
        'wd:Q119314\tNoordzeekanaal\t\t4.85932\t52.41467\tby hand, at the Amsterdam end',
        'name:Banne Buiksloot\tBanne Buiksloot\tBuiksloterbanne | Banne\t4.91756\t52.40729\tby hand',
      ].join('\n'),
    );
    expect(table.all).toHaveLength(3);
    expect(table.byName(normaliseName('Jordaan'))).toMatchObject({ areaKey: JORDAAN, areaName: 'Jordaan', point: [4.88078, 52.37481], source: 'district list on disk' });
    expect(table.byName(normaliseName('buiksloterbanne'))?.areaName).toBe('Banne Buiksloot');
    expect(table.byName(normaliseName('Banne'))?.areaName).toBe('Banne Buiksloot');
    expect(table.byKey('wd:Q119314')?.areaName).toBe('Noordzeekanaal');
    expect(table.byName(normaliseName('Pijp'))).toBeUndefined();
  });

  it('refuses a line that is not complete, a position that is no number, and a name or key that comes twice', () => {
    expect(() => parseAreas('wd:Q1\tJordaan\t\t4.88\t52.37')).toThrow(/line 1/);
    expect(() => parseAreas('wd:Q1\tJordaan\t\tx\t52.37\tsource')).toThrow(/line 1/);
    expect(() => parseAreas('wd:Q1\tJordaan\t\t4.88\t52.37\ta\nwd:Q2\tJordaan\t\t4.88\t52.37\tb')).toThrow(/Jordaan/);
    expect(() => parseAreas('wd:Q1\tJordaan\t\t4.88\t52.37\ta\nwd:Q1\tPijp\t\t4.88\t52.37\tb')).toThrow(/wd:Q1/);
  });

  it('the table in the repository: every area has a name, a position in Amsterdam and the source of that position', async () => {
    const table = await loadAreas();
    expect(table.all.length).toBeGreaterThanOrEqual(80);
    for (const area of table.all) {
      expect(area.areaKey).toMatch(/^(wd:Q\d+|https:\/\/adamlink\.nl\/geo\/district\/[^ ]+|name:.+)$/);
      expect(area.areaName).not.toBe('');
      expect(area.source.length).toBeGreaterThan(10);
      expect(area.point[0]).toBeGreaterThan(AMSTERDAM_BOX.west);
      expect(area.point[0]).toBeLessThan(AMSTERDAM_BOX.east);
      expect(area.point[1]).toBeGreaterThan(AMSTERDAM_BOX.south);
      expect(area.point[1]).toBeLessThan(AMSTERDAM_BOX.north);
    }
  });

  it('the table in the repository: the Amsterdamse Bos, also as "Bosbaan (Amstelveen)"; no other town', async () => {
    const table = await loadAreas();
    expect(table.byKey(AMSTERDAMSE_BOS)?.areaName).toBe('Amsterdamse Bos');
    expect(table.byName(normaliseName('Bosbaan (Amstelveen)'))?.areaKey).toBe(AMSTERDAMSE_BOS);
    for (const town of ['Amstelveen', 'Duivendrecht', 'Ouderkerk aan de Amstel', 'Diemen', 'Amsterdam']) expect(table.byName(normaliseName(town))).toBeUndefined();
  });

  it('the table in the repository: the Noordzeekanaal at its Amsterdam end, the Kostverlorenvaart on the canal', async () => {
    const table = await loadAreas();
    // Where the Wikidata positions put them: 11 km to the west, and 0.9 km from the canal.
    const canal = table.byKey('wd:Q119314')!;
    expect(canal.point[0]).toBeGreaterThan(4.84);
    expect(canal.point[0]).toBeLessThan(4.88);
    expect(canal.point[1]).toBeGreaterThan(52.41);
    const vaart = table.byKey('wd:Q2083061')!;
    expect(vaart.point[0]).toBeGreaterThan(4.855);
    expect(vaart.point[0]).toBeLessThan(4.875);
    expect(vaart.point[1]).toBeGreaterThan(52.358);
    expect(vaart.point[1]).toBeLessThan(52.381);
  });

  it('the table in the repository: Zeeburg at the east end of the Zeeburgerdijk, where its images were made', async () => {
    const table = await loadAreas();
    // The Wikidata position is the middle of the later city district, 1.3 km to the north-west.
    const zeeburg = table.byName(normaliseName('Zeeburg'))!;
    expect(zeeburg.areaKey).toBe('wd:Q184374');
    expect(zeeburg.point[0]).toBeGreaterThan(4.953);
    expect(zeeburg.point[0]).toBeLessThan(4.960);
    expect(zeeburg.point[1]).toBeGreaterThan(52.364);
    expect(zeeburg.point[1]).toBeLessThan(52.368);
    expect(zeeburg.source).toMatch(/^by hand/);
  });
});

describe('the hand corrections (decision F1)', () => {
  const TSV = [
    '# image id, action, value, note',
    '',
    'rijksmuseum:1\toff\t\tshows no place',
    'rijksmuseum:2\tstreet\thttps://adamlink.nl/geo/street/dam/880\tthe Dam',
    'saa:3\tpoint\t4.9001,52.3702\tthe house itself',
    `saa:4\tarea\t${JORDAAN}\tsomewhere in the Jordaan`,
  ].join('\n');

  it('reads the four actions', () => {
    const overrides = parseOverrides(TSV);
    expect(overrides.byId.size).toBe(4);
    expect(overrides.byId.get('rijksmuseum:1')).toEqual({ id: 'rijksmuseum:1', action: 'off', note: 'shows no place' });
    expect(overrides.byId.get('rijksmuseum:2')).toEqual({ id: 'rijksmuseum:2', action: 'street', streetUri: 'https://adamlink.nl/geo/street/dam/880', note: 'the Dam' });
    expect(overrides.byId.get('saa:3')).toEqual({ id: 'saa:3', action: 'point', lon: 4.9001, lat: 52.3702, note: 'the house itself' });
    expect(overrides.byId.get('saa:4')).toEqual({ id: 'saa:4', action: 'area', areaKey: JORDAAN, note: 'somewhere in the Jordaan' });
  });

  it('refuses an action it does not know, a value that does not fit the action, and an id that comes twice', () => {
    expect(() => parseOverrides('saa:1\tmove\t\tnote')).toThrow(/line 1/);
    expect(() => parseOverrides('saa:1\tpoint\t4.9\tnote')).toThrow(/line 1/);
    expect(() => parseOverrides('saa:1\tpoint\t52.37,4.90\tnote')).toThrow(/line 1/); // lat and lon the wrong way round
    expect(() => parseOverrides('saa:1\tstreet\t\tnote')).toThrow(/line 1/);
    expect(() => parseOverrides('saa:1\toff\t\ta\nsaa:1\toff\t\tb')).toThrow(/saa:1/);
  });

  it('lists the ids of the file that no record had', () => {
    const overrides = parseOverrides(TSV);
    overrides.seen.add('rijksmuseum:1');
    overrides.seen.add('saa:4');
    expect(unknownOverrideIds(overrides)).toEqual(['rijksmuseum:2', 'saa:3']);
  });

  it('the file in the repository holds the three records of the decision, each with a note', async () => {
    const overrides = await loadOverrides();
    // The medieval hospital at the Nieuwendijk, which stood on today's hospital at the Oosterpark.
    expect(overrides.byId.get('rijksmuseum:200898494')).toMatchObject({ action: 'street', streetUri: 'https://adamlink.nl/geo/street/nieuwendijk/3198' });
    // The society at the Dam, which stood on the Concertgebouw.
    expect(overrides.byId.get('rijksmuseum:200917813')).toMatchObject({ action: 'street', streetUri: 'https://adamlink.nl/geo/street/dam/880' });
    // An article that names two places 3.8 km apart and shows neither for certain.
    expect(overrides.byId.get('rijksmuseum:200900423')).toMatchObject({ action: 'off' });
    for (const o of overrides.byId.values()) expect(o.note.length).toBeGreaterThan(10);
  });

  it('the file in the repository: the records that the two-entries rule (decision F6) cannot settle', async () => {
    const overrides = await loadOverrides();
    // The street list dates the Klooster by the Kalverstraat 1958-1997 and the one in the Jordaan 1625-1943.
    expect(overrides.byId.get('saa:010001000527')).toMatchObject({ action: 'street', streetUri: 'https://adamlink.nl/geo/street/klooster/2408' });
    expect(overrides.byId.get('saa:005220900463')).toMatchObject({ action: 'off' });
    expect(overrides.byId.get('saa:005220900464')).toMatchObject({ action: 'off' });
    // A drawing of 1959 of the square at the Apollolaan, between the years of the two entries of its name.
    expect(overrides.byId.get('saa:010062001165')).toMatchObject({ action: 'street', streetUri: 'https://adamlink.nl/geo/street/august-allebeplein-apollolaan/8198' });
    // A photo of 1959 of the Breitnerstraat with that square behind it: only the street it was made in.
    expect(overrides.byId.get('saa:010122041660')).toMatchObject({ action: 'street', streetUri: 'https://adamlink.nl/geo/street/breitnerstraat/606' });
  });

  it('the file in the repository: two records that name Zeeburg next to the place they show', async () => {
    const overrides = await loadOverrides();
    // "Gezicht op de Oeterwalerweg gezien naar Zeeburg": made on the road that is the Linnaeusstraat today.
    expect(overrides.byId.get('rijksmuseum:200874744')).toMatchObject({ action: 'street', streetUri: 'https://adamlink.nl/geo/street/linnaeusstraat/2715' });
    // "Oranjesluizen", with the labels Oranjesluizen and Zeeburg.
    expect(overrides.byId.get('saa:010122044545')).toMatchObject({ action: 'area', areaKey: 'name:Oranjesluizen' });
    const areas = await loadAreas();
    expect(areas.byKey('name:Oranjesluizen')?.areaName).toBe('Oranjesluizen');
  });

  it('the file in the repository: records whose link is a street that only shares a word with their title', async () => {
    const overrides = await loadOverrides();
    // Seven prints of 1836 of the French Pyrenees, linked to the street Pyreneeen of 1993.
    for (const n of [105983, 105984, 105986, 105987, 105988, 105989, 105991]) expect(overrides.byId.get(`adamnet-am:${n}`), String(n)).toMatchObject({ action: 'off' });
    // Six posters titled "Utopia.", linked to the street Utopia.
    for (const n of [1111704, 1111708, 1111714, 1111719, 1111723, 1304350]) expect(overrides.byId.get(`adamnet-iisg:${n}`), String(n)).toMatchObject({ action: 'off' });
    // Two portraits of a man named Kloosterman, linked to both streets Klooster.
    for (const n of [1028521, 1028525]) expect(overrides.byId.get(`adamnet-iisg:${n}`), String(n)).toMatchObject({ action: 'off' });
  });

  it('the file in the repository: a view of the Museumplein that only its link to the museum kept off the map', async () => {
    const overrides = await loadOverrides();
    expect(overrides.byId.get('rijksmuseum:200103581')).toMatchObject({ action: 'street', streetUri: 'https://adamlink.nl/geo/street/museumplein/3070' });
  });
});
