import { describe, expect, it } from 'vitest';
import { findPlaces, findPlacesWithDoubts, firstMention, houseNumberAfterStreet, isBuildingName, OTHER_TOWNS } from '../../src/place/matcher.ts';
import { BUILDINGS, STREETS, URI, makeBuildings, makeStreets, street } from './helpers.ts';

const idx = { streets: makeStreets(STREETS), buildings: makeBuildings(BUILDINGS) };
const streetOf = (uri: string) => idx.streets.byUri.get(uri)!;

describe('findPlaces: street names', () => {
  it('finds a street by its name and keeps the words as they were written', () => {
    expect(findPlaces('Gezicht op de KEIZERSGRACHT bij avond', idx)).toEqual([{ streetUri: URI.keizersgracht, matched: 'KEIZERSGRACHT' }]);
  });

  it('matches whole words only', () => {
    expect(findPlaces('De Keizersgrachtkerk en de Prinsengrachtzijde', idx)).toEqual([]);
    expect(findPlaces('Damrakzijde van de Beurs', idx)).toEqual([]);
  });

  it('reads through punctuation around the name', () => {
    expect(findPlaces('Brug over de "Keizersgracht".', idx).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
    expect(findPlaces('Keizersgracht, Amsterdam', idx).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
  });

  it('finds a street by an old spelling from the list of other names', () => {
    expect(findPlaces('De Heerengracht in de winter', idx)).toEqual([{ streetUri: URI.herengracht, matched: 'Heerengracht' }]);
    expect(findPlaces('Gezigt op de Heere Graft', idx)).toEqual([{ streetUri: URI.herengracht, matched: 'Heere Graft' }]);
  });

  it('writes "str." out before comparing', () => {
    expect(findPlaces('Hoek Kerkstr. te Amsterdam', idx).map((m) => m.streetUri)).toEqual([URI.kerkstraat]);
  });

  it('takes the longest name first and uses a span of text once', () => {
    expect(findPlaces('De Nieuwe Herengracht gezien naar de Amstel', idx)).toEqual([
      { streetUri: URI.nieuweHerengracht, matched: 'Nieuwe Herengracht' },
      { streetUri: URI.amstel, matched: 'Amstel' },
    ]);
  });

  it('takes the longer of two names that start at the same word', () => {
    const local = {
      streets: makeStreets([street({ uri: 'u:p', name: 'Plantage' }), street({ uri: 'u:pm', name: 'Plantage Middenlaan' })]),
      buildings: makeBuildings([]),
    };
    expect(findPlaces('Plantage Middenlaan 53', local)).toEqual([{ streetUri: 'u:pm', houseNumber: '53', matched: 'Plantage Middenlaan' }]);
    expect(findPlaces('De Plantage in de winter', local)).toEqual([{ streetUri: 'u:p', matched: 'Plantage' }]);
  });

  it('takes the longer name when a shorter one starts earlier and shares a word with it', () => {
    const local = {
      streets: makeStreets([street({ uri: 'u:sj', name: 'Sint Jacob' }), street({ uri: 'u:jl', name: 'Jacob van Lennepstraat' })]),
      buildings: makeBuildings([]),
    };
    expect(findPlaces('Sint Jacob van Lennepstraat', local)).toEqual([{ streetUri: 'u:jl', matched: 'Jacob van Lennepstraat' }]);
  });

  it('gives a place once, in the order of the text', () => {
    const found = findPlaces('Prinsengracht hoek Keizersgracht; de Prinsengracht ligt links', idx);
    expect(found.map((m) => m.streetUri)).toEqual([URI.prinsengracht, URI.keizersgracht]);
  });

  it('finds nothing in a text without a known name, or in no text at all', () => {
    expect(findPlaces('Portret van een onbekende man', idx)).toEqual([]);
    expect(findPlaces('', idx)).toEqual([]);
    expect(findPlaces('   ', idx)).toEqual([]);
  });
});

describe('findPlaces: short names', () => {
  it('matches a name shorter than 4 letters only at the start of the text', () => {
    expect(findPlaces('Dam met tramverkeer', idx).map((m) => m.streetUri)).toEqual([URI.dam]);
    expect(findPlaces('Tramverkeer op de Dam', idx)).toEqual([]);
    expect(findPlaces('Gezicht op de dam in de rivier', idx)).toEqual([]);
  });

  it('matches a name of 4 letters anywhere', () => {
    const local = { streets: makeStreets([street({ uri: 'u:kolk', name: 'Kolk' })]), buildings: makeBuildings([]) };
    expect(findPlaces('Schuiten in de Kolk', local).map((m) => m.streetUri)).toEqual(['u:kolk']);
  });
});

describe('findPlaces: a name or a common word', () => {
  const local = {
    streets: makeStreets([
      street({ uri: 'u:galerij', name: 'Galerij' }),
      street({ uri: 'u:overslag', name: 'Overslag' }),
      street({ uri: 'u:singel', name: 'Singel', altNames: ['Het Singel'] }),
      street({ uri: 'u:schans', name: 'De Schans' }),
    ]),
    buildings: makeBuildings([]),
  };

  it('takes a name written without a capital for a common word when the text does use capitals', () => {
    expect(findPlaces('Deel van de galerij rond de Burgerzaal in het Stadhuis', local)).toEqual([]);
    expect(findPlaces('Havenarbeiders aan het werk bij de overslag van goederen', local)).toEqual([]);
    expect(findPlaces('Gezicht op de Jodenhoutmarkt op de schans bij de Muiderpoort', local)).toEqual([]);
    expect(findPlaces('Gezicht op de keizersgracht', idx)).toEqual([]);
  });

  it('matches the same word written as a name', () => {
    expect(findPlaces('De Galerij bij het Paleis voor Volksvlijt', local).map((m) => m.streetUri)).toEqual(['u:galerij']);
    expect(findPlaces('Galerij', local).map((m) => m.streetUri)).toEqual(['u:galerij']);
  });

  it('needs only one of the words of a name to have a capital', () => {
    expect(findPlaces('Beulingsloot gezien naar het Singel', local)).toEqual([{ streetUri: 'u:singel', matched: 'het Singel' }]);
    expect(findPlaces('Molen op de Schans', local)).toEqual([{ streetUri: 'u:schans', matched: 'de Schans' }]);
  });

  it('cannot tell in a text without any capital, and matches', () => {
    expect(findPlaces('gezicht op de keizersgracht', idx).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
    expect(findPlaces('galerij', local).map((m) => m.streetUri)).toEqual(['u:galerij']);
  });

  it('matches in a text in capitals', () => {
    expect(findPlaces('GEZICHT OP DE KEIZERSGRACHT', idx).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
  });
});

describe('findPlaces: house numbers', () => {
  it('reads a number directly after the street name', () => {
    expect(findPlaces('Keizersgracht 467', idx)).toEqual([{ streetUri: URI.keizersgracht, houseNumber: '467', matched: 'Keizersgracht' }]);
    expect(findPlaces('Het huis Keizersgracht 12a, voorgevel', idx)[0].houseNumber).toBe('12a');
    expect(findPlaces('Het huis Keizersgracht 12A, voorgevel', idx)[0].houseNumber).toBe('12a');
  });

  it('takes the first number of a range', () => {
    expect(findPlaces('Singel 186-188', idx)).toEqual([{ streetUri: URI.singel, houseNumber: '186', matched: 'Singel' }]);
    expect(findPlaces('Singel 186 t/m 190', idx)[0].houseNumber).toBe('186');
  });

  it('reads the number after an abbreviated street name', () => {
    expect(findPlaces('Kerkstr. 12', idx)).toEqual([{ streetUri: URI.kerkstraat, houseNumber: '12', matched: 'Kerkstr' }]);
  });

  it('reads no number that does not follow the name directly', () => {
    expect(findPlaces('Keizersgracht, 12 mannen bij een sleperswagen', idx)[0].houseNumber).toBeUndefined();
    expect(findPlaces('Keizersgracht in 1890', idx)[0].houseNumber).toBeUndefined();
    expect(findPlaces('Keizersgracht (467)', idx)[0].houseNumber).toBeUndefined();
  });

  it('reads no number of five digits, no ordinal and no number glued to a word', () => {
    expect(findPlaces('Keizersgracht 12345', idx)[0].houseNumber).toBeUndefined();
    expect(findPlaces('Keizersgracht 2e gedeelte', idx)[0].houseNumber).toBeUndefined();
    expect(findPlaces('Keizersgracht 12hoog', idx)[0].houseNumber).toBeUndefined();
  });

  it('does not read the day of a date as a house number', () => {
    expect(findPlaces('Keizersgracht 4 mei 1960', idx)).toEqual([{ streetUri: URI.keizersgracht, matched: 'Keizersgracht' }]);
    expect(findPlaces('Optocht op de Keizersgracht 31 augustus 1898', idx)[0].houseNumber).toBeUndefined();
    expect(findPlaces('Keizersgracht 1 jan. 1900', idx)[0].houseNumber).toBeUndefined();
    expect(findPlaces('Keizersgracht 1 jan 1900', idx)[0].houseNumber).toBeUndefined();
    expect(findPlaces('Keizersgracht 5 May 1945', idx)[0].houseNumber).toBeUndefined();
    // a short form without full stop or year is a name
    expect(findPlaces('Keizersgracht 12 Jan Steen woonde hier', idx)[0].houseNumber).toBe('12');
    // no day of a month: a house number
    expect(findPlaces('Keizersgracht 467 mei 1960', idx)[0].houseNumber).toBe('467');
    expect(findPlaces('Keizersgracht 32 mei 1960', idx)[0].houseNumber).toBe('32');
    // a word that only begins like a month
    expect(findPlaces('Keizersgracht 4 meisjes op de stoep', idx)[0].houseNumber).toBe('4');
    // a comma closes the address
    expect(findPlaces('Keizersgracht 4, mei 1960', idx)[0].houseNumber).toBe('4');
  });

  it('reads no house number after a building name', () => {
    expect(findPlaces('Westerkerk 1890', idx)).toEqual([{ buildingUri: URI.westerkerk, matched: 'Westerkerk' }]);
  });

  it('keeps the house number of a later mention when the first has none', () => {
    expect(findPlaces('De Keizersgracht. Rechts Keizersgracht 104', idx)).toEqual([
      { streetUri: URI.keizersgracht, houseNumber: '104', matched: 'Keizersgracht' },
    ]);
  });
});

describe('findPlaces: a name carried by several streets', () => {
  it('takes the one street that existed in the year of the image', () => {
    expect(findPlaces('Emmastraat', idx, 1900)).toEqual([{ streetUri: URI.emmastraatOld, matched: 'Emmastraat' }]);
  });

  it('is no match when both existed', () => {
    expect(findPlaces('Emmastraat', idx, 1930)).toEqual([]);
  });

  it('is no match when the year is unknown', () => {
    expect(findPlaces('Emmastraat', idx)).toEqual([]);
  });

  it('is no match when none existed yet', () => {
    expect(findPlaces('Emmastraat', idx, 1850)).toEqual([]);
  });

  it('counts a street without first and last year as existing', () => {
    const streets = makeStreets([
      street({ uri: 'u:1', name: 'Zandstraat' }),
      street({ uri: 'u:2', name: 'Zandstraat', since: 1700 }),
    ]);
    const local = { streets, buildings: makeBuildings([]) };
    expect(findPlaces('Zandstraat', local, 1650).map((m) => m.streetUri)).toEqual(['u:1']);
    expect(findPlaces('Zandstraat', local, 1750)).toEqual([]);
  });

  it('respects the last year of a street', () => {
    const streets = makeStreets([
      street({ uri: 'u:1', name: 'Bakkersgang', since: 1625, until: 1909 }),
      street({ uri: 'u:2', name: 'Bakkersgang', since: 1625, until: 1985 }),
    ]);
    const local = { streets, buildings: makeBuildings([]) };
    expect(findPlaces('Bakkersgang', local, 1950).map((m) => m.streetUri)).toEqual(['u:2']);
    expect(findPlaces('Bakkersgang', local, 1900)).toEqual([]);
  });

  it('matches a name carried by one street whatever the year', () => {
    expect(findPlaces('Keizersgracht', idx, 1500).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
  });

  it('does not fall back on a shorter name inside the doubtful one', () => {
    const streets = makeStreets([
      street({ uri: 'u:1', name: 'Lange Kerkstraat' }),
      street({ uri: 'u:2', name: 'Lange Kerkstraat' }),
      street({ uri: 'u:3', name: 'Kerkstraat' }),
    ]);
    expect(findPlaces('Lange Kerkstraat', { streets, buildings: makeBuildings([]) })).toEqual([]);
  });

  describe('when one of them lies in Weesp', () => {
    // Weesp is one of the other towns, but its streets are in the street list: their register numbers start with 0457.
    const amsterdam = street({ uri: 'u:a', name: 'Herengracht', since: 1612, bagId: '0363300000003533' });
    const weesp = street({ uri: 'u:w', name: 'Herengracht', since: 1650, bagId: '0457300000000074' });
    const local = { streets: makeStreets([amsterdam, weesp]), buildings: makeBuildings([]) };

    it('takes the street of Amsterdam', () => {
      expect(findPlaces('Herengracht 502', local, 1900)).toEqual([{ streetUri: 'u:a', houseNumber: '502', matched: 'Herengracht' }]);
      expect(findPlaces('De Herengracht bij avond', local)).toEqual([{ streetUri: 'u:a', matched: 'Herengracht' }]);
      expect(findPlacesWithDoubts('Herengracht', local, 1900).doubtful).toEqual([]);
    });

    it('still takes the one street that existed in the year, also when that is the street in Weesp', () => {
      const gone = street({ uri: 'u:gone', name: 'Nieuwstraat', until: 1870, bagId: '0363300000009999' });
      const there = street({ uri: 'u:there', name: 'Nieuwstraat', since: 1462, bagId: '0457300000000138' });
      const streets = makeStreets([gone, there]);
      expect(findPlaces('Nieuwstraat', { streets, buildings: makeBuildings([]) }, 1900).map((m) => m.streetUri)).toEqual(['u:there']);
      expect(findPlaces('Herengracht', local, 1640).map((m) => m.streetUri)).toEqual(['u:a']);
    });

    it('is no match when two streets of Amsterdam carry the name as well', () => {
      const other = street({ uri: 'u:b', name: 'Tussen Kadijken', altNames: ['Herengracht'], since: 1662, bagId: '0363300000005163' });
      const streets = makeStreets([amsterdam, other, weesp]);
      expect(findPlacesWithDoubts('Herengracht', { streets, buildings: makeBuildings([]) }, 1900)).toEqual({ matches: [], doubtful: ['Herengracht'] });
    });

    it('is no match when both streets lie in Weesp, or when the caption names Weesp', () => {
      const second = street({ uri: 'u:w2', name: 'Herengracht', bagId: '0457300000000999' });
      expect(findPlaces('Herengracht', { streets: makeStreets([weesp, second]), buildings: makeBuildings([]) }, 1900)).toEqual([]);
      expect(findPlaces('Herengracht te Weesp', local, 1900)).toEqual([]);
    });

    it('does not take a street without a register number for a street in Weesp', () => {
      const unknown = street({ uri: 'u:x', name: 'Herengracht' });
      expect(findPlaces('Herengracht', { streets: makeStreets([amsterdam, unknown]), buildings: makeBuildings([]) }, 1900)).toEqual([]);
    });
  });

  it('reports the doubtful name, so that the loss can be counted', () => {
    const result = findPlacesWithDoubts('Emmastraat hoek Keizersgracht', idx, 1930);
    expect(result.matches.map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
    expect(result.doubtful).toEqual(['Emmastraat']);
  });
});

describe('findPlaces: another town', () => {
  it('holds the towns in one list', () => {
    for (const town of ['Haarlem', 'Utrecht', 'Rotterdam', 'Den Haag', "'s-Gravenhage", 'Leiden', 'Delft', 'Zaandam', 'Weesp', 'Amstelveen', 'Hoorn', 'Alkmaar', 'Dordrecht', 'Groningen', 'Leeuwarden', 'Middelburg']) {
      expect(OTHER_TOWNS).toContain(town);
    }
    expect(new Set(OTHER_TOWNS).size).toBe(OTHER_TOWNS.length);
  });

  it('leaves out names that are also a common word, a surname in the archive or a place inside Amsterdam', () => {
    for (const word of ['Huizen', 'Monnickendam', 'Marken', 'Sloten', 'Buiksloot', 'Durgerdam', 'Amsterdam']) {
      expect(OTHER_TOWNS).not.toContain(word);
    }
  });

  it('is no match when "te <town>" follows the name', () => {
    expect(findPlaces('Kerkstraat te Haarlem', idx)).toEqual([]);
    expect(findPlaces('De Kerkstraat te Haarlem, gezien naar het westen', idx)).toEqual([]);
    expect(findPlaces("Kerkstraat te 's-Gravenhage", idx)).toEqual([]);
    expect(findPlaces('Kerkstraat te Den Haag', idx)).toEqual([]);
  });

  it('is no match when "(<town>)" follows the name', () => {
    expect(findPlaces('Kerkstraat (Haarlem)', idx)).toEqual([]);
    expect(findPlaces('Nieuwe Kerk (Delft)', idx)).toEqual([]);
  });

  it('is no match when the town follows in another common form', () => {
    expect(findPlaces('Kerkstraat, Haarlem', idx)).toEqual([]);
    expect(findPlaces('Kerkstraat in Utrecht', idx)).toEqual([]);
    expect(findPlaces('Kerkstraat 12 te Haarlem', idx)).toEqual([]);
    expect(findPlaces('Kerkstraat 12-14 te Haarlem', idx)).toEqual([]);
    expect(findPlaces('Interieur van de Nieuwe Kerk te Delft', idx)).toEqual([]);
  });

  it('is no match when the town stands directly before the name', () => {
    expect(findPlaces('Haarlem, Kerkstraat', idx)).toEqual([]);
    expect(findPlaces('Delft: Nieuwe Kerk', idx)).toEqual([]);
  });

  it('still matches a name with Amsterdam after it', () => {
    expect(findPlaces('Kerkstraat te Amsterdam', idx).map((m) => m.streetUri)).toEqual([URI.kerkstraat]);
    expect(findPlaces('Kerkstraat (Amsterdam)', idx).map((m) => m.streetUri)).toEqual([URI.kerkstraat]);
  });

  it('does not take a word that only begins like a town for the town', () => {
    expect(findPlaces('Kerkstraat, Haarlemmer veerschuit', idx).map((m) => m.streetUri)).toEqual([URI.kerkstraat]);
  });

  it('is no match when the town stands within ten words of the name', () => {
    expect(findPlaces('Gezicht op Haarlem vanaf de Kerkstraat', idx)).toEqual([]);
    expect(findPlaces('Bouw van de bank Kerkstraat 4 hoek Keizersgracht, Utrecht', idx)).toEqual([]);
    expect(findPlaces('Kantoor van de Maatschappij Arnhem aan het Velperplein en de Kerkstraat', idx)).toEqual([]);
    expect(findPlaces('Gezicht op de Amstel bij Ouderkerk aan de Amstel', idx)).toEqual([]);
    expect(findPlaces('Keizersgracht in Amsterdam en de Kerkstraat te Haarlem', idx)).toEqual([]);
    // ten words between the name and the town: still too near
    expect(findPlaces('Keizersgracht een twee drie vier vijf zes zeven acht negen tien Haarlem', idx)).toEqual([]);
    expect(findPlaces('Haarlem een twee drie vier vijf zes zeven acht negen tien Keizersgracht', idx)).toEqual([]);
  });

  it('matches when the town stands farther away', () => {
    expect(findPlaces('Keizersgracht een twee drie vier vijf zes zeven acht negen tien elf Haarlem', idx).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
    expect(findPlaces('Haarlem een twee drie vier vijf zes zeven acht negen tien elf Keizersgracht', idx).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
    const card = 'De Keizersgracht in de winter met schaatsers op het ijs, gezien naar de brug. Uitgave Jos Nuss., Haarlem';
    expect(findPlaces(card, idx).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
  });

  it('is no match anywhere in the text for a name that stands next to a town once', () => {
    const text = 'De Kerkstraat te Haarlem. Het is een lange straat met aan beide zijden hoge bomen en oude huizen, hier de Kerkstraat bij nacht';
    expect(findPlaces(text, idx)).toEqual([]);
  });

  it('does not take a common word written without a capital for a town when the text does use capitals', () => {
    // "leiden" is also a verb and "hoorn" an instrument
    expect(findPlaces('De trappen die leiden naar de Kerkstraat', idx).map((m) => m.streetUri)).toEqual([URI.kerkstraat]);
    expect(findPlaces('Muzikant met een hoorn op de Keizersgracht', idx).map((m) => m.streetUri)).toEqual([URI.keizersgracht]);
    // the same words written as a town
    expect(findPlaces('De Kerkstraat te Leiden', idx)).toEqual([]);
    expect(findPlaces('Haven van Hoorn met de Keizersgracht', idx)).toEqual([]);
    // one capital in the name of the town is enough
    expect(findPlaces("Kerkstraat te 's-Gravenhage", idx)).toEqual([]);
    expect(findPlaces('Kerkstraat te den Haag', idx)).toEqual([]);
  });

  it('cannot tell a town from a word in a text without any capital or all in capitals, and takes it for the town', () => {
    expect(findPlaces('kerkstraat te leiden', idx)).toEqual([]);
    expect(findPlaces('KERKSTRAAT TE LEIDEN', idx)).toEqual([]);
  });

  it('does not take a town inside a matched name for a town', () => {
    const local = { streets: idx.streets, buildings: makeBuildings([{ uri: 'b:1', name: 'Pakhuis Rotterdam', point: [4.8858, 52.3797] }]) };
    expect(findPlaces('Pakhuis Rotterdam aan de Keizersgracht', local)).toEqual([
      { buildingUri: 'b:1', matched: 'Pakhuis Rotterdam' },
      { streetUri: URI.keizersgracht, matched: 'Keizersgracht' },
    ]);
  });

  it('never takes the name of a listed town itself for a place in Amsterdam', () => {
    const local = { streets: makeStreets([]), buildings: makeBuildings([{ uri: 'b:1', name: 'Leeuwarden', point: [4.9, 52.38] }]) };
    expect(findPlaces('Stadhuis van Leeuwarden', local)).toEqual([]);
  });
});

describe('findPlaces: a building or just a word', () => {
  // The building list has warehouses, mills and cinemas called after countries, months and people.
  const local = {
    streets: makeStreets([]),
    buildings: makeBuildings([
      { uri: 'b:holland', name: 'Holland', point: [4.9, 52.37] },
      { uri: 'b:kalender', name: 'Kalenderpanden', altNames: ['October', 'November'], point: [4.91, 52.37] },
      { uri: 'b:ruyter', name: 'De Ruyter', point: [4.92, 52.37] },
      { uri: 'b:pijp', name: 'Metrostation De Pijp', altNames: ['De Pijp'], point: [4.8925, 52.3540] },
      { uri: 'b:p', name: 'P', point: [4.93, 52.37] },
      { uri: 'b:weeshuis', name: 'Burgerweeshuis', point: [4.8905, 52.3700] },
      { uri: 'b:poort', name: 'Haarlemmerpoort', altNames: ['Willemspoort'], point: [4.8832, 52.3844] },
      { uri: 'b:toren', name: 'De Schreierstoren', point: [4.9021, 52.3766] },
      { uri: 'b:felix', name: 'Felix Meritis', point: [4.8843, 52.3707] },
    ]),
  };

  it('takes a one-word name for a building only when the word says what kind of building it is', () => {
    expect(findPlaces('Schild met de wapens van Amsterdam en Holland', local)).toEqual([]);
    expect(findPlaces('Intocht van de keizer, October 1811', local)).toEqual([]);
    expect(findPlaces('Drie meisjes uit het Burgerweeshuis', local)).toEqual([{ buildingUri: 'b:weeshuis', matched: 'Burgerweeshuis' }]);
    expect(findPlaces('Gezicht op de Willemspoort', local)).toEqual([{ buildingUri: 'b:poort', matched: 'Willemspoort' }]);
    expect(findPlaces('Brand in de Kalenderpanden', local)).toEqual([]);
  });

  it('does not take the kind of building alone for one building', () => {
    expect(findPlaces('Markt bij de Waag', idx)).toEqual([]);
    expect(findPlaces('Het Paleis bij avond', idx)).toEqual([]);
  });

  it('does not take a word for a part or a sort of building for one building', () => {
    const general = {
      streets: makeStreets([]),
      buildings: makeBuildings([
        { uri: 'b:trap', name: 'trappenhuis', point: [4.8864, 52.3706] },
        { uri: 'b:toren', name: 'Watertoren', point: [4.87, 52.38] },
      ]),
    };
    expect(findPlaces('Trappenhuis met glas-in-loodramen en buste', general)).toEqual([]);
    expect(findPlaces('De Watertoren', general)).toEqual([]);
  });

  it('says whether a written name can be the name of a building', () => {
    expect(isBuildingName('Haarlemmerpoort')).toBe(true);
    expect(isBuildingName('De Schreierstoren')).toBe(true);
    expect(isBuildingName('Beurs van Berlage')).toBe(true);
    expect(isBuildingName('Holland')).toBe(false);
    expect(isBuildingName('De Ruyter')).toBe(false);
    expect(isBuildingName('Kerk')).toBe(false);
    expect(isBuildingName('Trappenhuis')).toBe(false);
    expect(isBuildingName('')).toBe(false);
  });

  it('does not take a foreign city for the cinema called after it', () => {
    const cinema = { streets: makeStreets([]), buildings: makeBuildings([{ uri: 'b:bio', name: 'Damstraat Bioscope', altNames: ['New York'], point: [4.8946, 52.3721] }]) };
    expect(findPlaces('Etalage over 300 jaar New York', cinema)).toEqual([]);
  });

  it('does not count a leading article as a word of the name', () => {
    expect(findPlaces('Oploop voor het huis van admiraal de Ruyter', local)).toEqual([]);
    expect(findPlaces('Markt in De Pijp', local)).toEqual([]);
    expect(findPlaces('Gezicht op de Schreierstoren', local)).toEqual([{ buildingUri: 'b:toren', matched: 'de Schreierstoren' }]);
  });

  it('takes a name of several words as it is', () => {
    expect(findPlaces('Concert in Felix Meritis', local)).toEqual([{ buildingUri: 'b:felix', matched: 'Felix Meritis' }]);
    expect(findPlaces('Nieuw metrostation De Pijp', local)).toEqual([{ buildingUri: 'b:pijp', matched: 'metrostation De Pijp' }]);
  });

  it('never matches a name of one letter', () => {
    expect(findPlaces('P.J. Jansen, fotograaf', local)).toEqual([]);
    expect(findPlaces('P', local)).toEqual([]);
  });
});

describe('findPlaces: buildings', () => {
  it('finds a building by its name or another name', () => {
    expect(findPlaces('Interieur van de Nieuwe Kerk', idx)).toEqual([{ buildingUri: URI.nieuweKerk, matched: 'Nieuwe Kerk' }]);
    expect(findPlaces('Het Koninklijk Paleis bij avond', idx)).toEqual([{ buildingUri: URI.paleis, matched: 'Koninklijk Paleis' }]);
  });

  it('finds the square and both buildings in one caption', () => {
    expect(findPlaces('Dam met het Koninklijk Paleis en de Nieuwe Kerk', idx)).toEqual([
      { streetUri: URI.dam, matched: 'Dam' },
      { buildingUri: URI.paleis, matched: 'Koninklijk Paleis' },
      { buildingUri: URI.nieuweKerk, matched: 'Nieuwe Kerk' },
    ]);
  });

  it('finds the square and the church in "Dam met het Paleis en de Nieuwe Kerk"', () => {
    expect(findPlaces('Dam met het Paleis en de Nieuwe Kerk', idx)).toEqual([
      { streetUri: URI.dam, matched: 'Dam' },
      { buildingUri: URI.nieuweKerk, matched: 'Nieuwe Kerk' },
    ]);
  });

  it('prefers the longer building name', () => {
    expect(findPlaces('Het Paleis op de Dam', idx)).toEqual([{ buildingUri: URI.paleis, matched: 'Paleis op de Dam' }]);
  });

  it('takes a name that is in the street list for the street, also when a building carries it', () => {
    expect(findPlaces('Het Begijnhof', idx)).toEqual([{ streetUri: URI.begijnhof, matched: 'Begijnhof' }]);
  });

  it('does not fall back on the building when the streets with that name cannot be told apart', () => {
    const local = {
      streets: makeStreets([street({ uri: 'u:1', name: 'Rondeel' }), street({ uri: 'u:2', name: 'Rondeel' })]),
      buildings: makeBuildings([{ uri: 'b:1', name: 'Rondeel', point: [4.8930, 52.3670] }]),
    };
    expect(findPlacesWithDoubts('Het Rondeel', local)).toEqual({ matches: [], doubtful: ['Rondeel'] });
  });

  it('is no match for a name carried by buildings far apart', () => {
    const local = {
      streets: makeStreets([]),
      buildings: makeBuildings([
        { uri: 'b:1', name: 'Stadsschouwburg', point: [4.8830, 52.3640] },
        { uri: 'b:2', name: 'Stadsschouwburg', point: [4.9100, 52.3660] },
      ]),
    };
    expect(findPlaces('De Stadsschouwburg', local)).toEqual([]);
    expect(findPlacesWithDoubts('De Stadsschouwburg', local).doubtful).toEqual(['Stadsschouwburg']);
  });

  it('takes the first of two entries for one building', () => {
    const local = {
      streets: makeStreets([]),
      buildings: makeBuildings([
        { uri: 'b:1', name: 'Stadsschouwburg', point: [4.8830, 52.3640] },
        { uri: 'b:2', name: 'Stadsschouwburg', point: [4.8832, 52.3641] },
      ]),
    };
    expect(findPlaces('De Stadsschouwburg', local)).toEqual([{ buildingUri: 'b:1', matched: 'Stadsschouwburg' }]);
  });
});

describe('houseNumberAfterStreet', () => {
  it('reads the number when the title starts with the street name', () => {
    expect(houseNumberAfterStreet('Keizersgracht 467', streetOf(URI.keizersgracht))).toBe('467');
    expect(houseNumberAfterStreet('  Keizersgracht 467. Voorgevel', streetOf(URI.keizersgracht))).toBe('467');
    expect(houseNumberAfterStreet('keizersgracht 467', streetOf(URI.keizersgracht))).toBe('467');
  });

  it('takes the first number of a range', () => {
    expect(houseNumberAfterStreet('Singel 186-188', streetOf(URI.singel))).toBe('186');
    expect(houseNumberAfterStreet('Singel 186/188 (v.r.n.l.)', streetOf(URI.singel))).toBe('186');
  });

  it('keeps a letter after the number, in lower case', () => {
    expect(houseNumberAfterStreet('Keizersgracht 12a', streetOf(URI.keizersgracht))).toBe('12a');
    expect(houseNumberAfterStreet('Keizersgracht 12B-C', streetOf(URI.keizersgracht))).toBe('12b');
  });

  it('accepts another name of the street', () => {
    expect(houseNumberAfterStreet('Heerengracht 502', streetOf(URI.herengracht))).toBe('502');
    expect(houseNumberAfterStreet('Kerkstr. 12', streetOf(URI.kerkstraat))).toBe('12');
  });

  it('reads nothing when the title does not start with the street name', () => {
    expect(houseNumberAfterStreet('Gezicht op Keizersgracht 467', streetOf(URI.keizersgracht))).toBeUndefined();
    expect(houseNumberAfterStreet('Nieuwe Herengracht 103', streetOf(URI.herengracht))).toBeUndefined();
    expect(houseNumberAfterStreet('Prinsengracht 10', streetOf(URI.keizersgracht))).toBeUndefined();
  });

  it('reads nothing when no number follows directly', () => {
    expect(houseNumberAfterStreet('Keizersgracht', streetOf(URI.keizersgracht))).toBeUndefined();
    expect(houseNumberAfterStreet('Keizersgracht bij nummer 467', streetOf(URI.keizersgracht))).toBeUndefined();
    expect(houseNumberAfterStreet('Keizersgracht, 12 mannen', streetOf(URI.keizersgracht))).toBeUndefined();
    expect(houseNumberAfterStreet('Keizersgrachtkerk 5', streetOf(URI.keizersgracht))).toBeUndefined();
  });

  it('reads at most four digits and no ordinal', () => {
    expect(houseNumberAfterStreet('Keizersgracht 1012', streetOf(URI.keizersgracht))).toBe('1012');
    expect(houseNumberAfterStreet('Keizersgracht 10123', streetOf(URI.keizersgracht))).toBeUndefined();
    expect(houseNumberAfterStreet('Keizersgracht 2e brug', streetOf(URI.keizersgracht))).toBeUndefined();
  });

  it('does not read the day of a date as a house number', () => {
    expect(houseNumberAfterStreet('Keizersgracht 4 mei 1960', streetOf(URI.keizersgracht))).toBeUndefined();
    expect(houseNumberAfterStreet('Keizersgracht 4 mei', streetOf(URI.keizersgracht))).toBeUndefined();
    expect(houseNumberAfterStreet('Keizersgracht 467 mei 1960', streetOf(URI.keizersgracht))).toBe('467');
  });

  it('reads the number after the longest name that the title starts with', () => {
    const s = street({ uri: 'u:1', name: 'Plantage', altNames: ['Plantage Middenlaan'] });
    expect(houseNumberAfterStreet('Plantage Middenlaan 53', s)).toBe('53');
  });
});

describe('firstMention', () => {
  it('gives the position of the first whole-word mention, counted in words', () => {
    expect(firstMention('Gezicht op de Keizersgracht', ['Keizersgracht'])).toEqual({ at: 3, letters: 13 });
    expect(firstMention('Hoek Prinsengracht en Keizersgracht', ['Keizersgracht', 'Prinsengracht'])).toEqual({ at: 1, letters: 13 });
  });

  it('gives the longest of the names that start at that word', () => {
    expect(firstMention('Nieuwe Herengracht', ['Nieuwe', 'Nieuwe Herengracht'])).toEqual({ at: 0, letters: 17 });
    expect(firstMention('Nieuwe Herengracht', ['Nieuwe Herengracht', 'Nieuwe'])).toEqual({ at: 0, letters: 17 });
  });

  it('gives nothing when no name is in the text', () => {
    expect(firstMention('Gezicht op de Keizersgrachtkerk', ['Keizersgracht'])).toBeUndefined();
    expect(firstMention('', ['Keizersgracht'])).toBeUndefined();
    expect(firstMention('Keizersgracht', [])).toBeUndefined();
  });
});
