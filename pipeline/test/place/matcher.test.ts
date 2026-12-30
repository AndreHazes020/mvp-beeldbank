import { describe, expect, it } from 'vitest';
import { findPlaces, findPlacesWithDoubts, firstMention, houseNumberAfterStreet, isBuildingName, isOtherTown, OTHER_TOWNS } from '../../src/place/matcher.ts';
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

describe('findPlaces: short names (decision D3)', () => {
  const NES = 'https://adamlink.nl/geo/street/nes/3107';
  const short = {
    streets: makeStreets([
      ...STREETS,
      street({ uri: NES, name: 'Nes', lines: [[[4.8930, 52.3722], [4.8946, 52.3696]]] }),
      // The other street names of fewer than four letters: neither is safe to match in a caption.
      street({ uri: 'https://adamlink.nl/geo/street/t-hol/5730', name: "'t Hol", altNames: ['Hol'] }),
      street({ uri: 'https://adamlink.nl/geo/street/ringweg/8250', name: 'Ringweg', altNames: ['A10'] }),
    ]),
    buildings: makeBuildings(BUILDINGS),
  };
  const streetsIn = (text: string) => findPlaces(text, short).map((m) => m.streetUri);

  it('matches a short name at the start of the text', () => {
    expect(streetsIn('Dam met tramverkeer')).toEqual([URI.dam]);
    expect(streetsIn('Nes 57')).toEqual([NES]);
  });

  it('matches Dam and Nes in the middle of a text when they follow "de" or "den" and have a capital', () => {
    expect(findPlaces('Tramverkeer op de Dam', short)).toEqual([{ streetUri: URI.dam, matched: 'Dam' }]);
    expect(streetsIn('Kermis op den Dam')).toEqual([URI.dam]);
    expect(streetsIn('Het Koninklijk Paleis aan de Dam, gezien vanaf het Rokin').includes(URI.dam)).toBe(true);
    expect(streetsIn('Gezicht in de Nes naar het zuiden')).toEqual([NES]);
    expect(findPlaces('De Dam 4 mei 1960', short)).toEqual([{ streetUri: URI.dam, matched: 'Dam' }]);
    expect(findPlaces('Huis aan de Dam 12a', short)).toEqual([{ streetUri: URI.dam, houseNumber: '12a', matched: 'Dam' }]);
  });

  it('does not match them without a capital, without the article, or as part of a longer word', () => {
    expect(streetsIn('Gezicht op de dam in de rivier')).toEqual([]);
    expect(streetsIn('De heer Jan Dam bij zijn winkel')).toEqual([]);
    expect(streetsIn('Vergadering over het Dam-plan')).toEqual([]);
    expect(streetsIn('De Dam-ontruiming van 1970')).toEqual([]);
    // At the start of a text a short street name counts as it always did.
    expect(streetsIn('Dam-zuidzijde')).toEqual([URI.dam]);
    expect(streetsIn('Portret van A. van Nes')).toEqual([]);
    expect(streetsIn('Mevrouw Van der Nes')).toEqual([]);
  });

  it('does not take a surname with "van den" for the square', () => {
    expect(streetsIn('Portret van J. van den Dam, wethouder')).toEqual([]);
    expect(streetsIn('De schilder Piet van den Dam aan het werk')).toEqual([]);
    // Not a person: the side of the square.
    expect(streetsIn('De zuidzijde van de Dam')).toEqual([URI.dam]);
  });

  it('never matches Hol or A10 in the middle of a text', () => {
    expect(streetsIn('Portret van de componist Richard Hol')).toEqual([]);
    expect(streetsIn('Mist in het Hol van de leeuw')).toEqual([]);
    expect(streetsIn('File op de A10 bij de Coentunnel')).toEqual([]);
  });

  it('matches a name of 4 letters anywhere', () => {
    const local = { streets: makeStreets([street({ uri: 'u:kolk', name: 'Kolk' })]), buildings: makeBuildings([]) };
    expect(findPlaces('Schuiten in de Kolk', local).map((m) => m.streetUri)).toEqual(['u:kolk']);
  });
});

describe('findPlaces: areas (decisions D1, D3, D4)', () => {
  const RINGSLOOT = 'https://adamlink.nl/geo/street/ringsloot-bijlmermeer/6003';
  const lists = {
    streets: makeStreets([...STREETS, street({ uri: RINGSLOOT, name: 'Ringsloot (Bijlmermeer)', altNames: ['Bijlmermeer'], until: 1971, lines: [[[4.9480, 52.3270], [4.9560, 52.3300]]] })]),
    buildings: makeBuildings(BUILDINGS),
  };
  const areasIn = (text: string) => findPlacesWithDoubts(text, lists).areas.map((a) => `${a.areaKey} ${a.matched}`);
  const IJ = 'wd:Q338137';

  it('reads "het IJ" and "het Y" as the same water, an area', () => {
    const found = findPlacesWithDoubts('Schepen op het IJ', lists);
    expect(found.matches).toEqual([]);
    expect(found.areas).toEqual([{ areaKey: IJ, areaName: 'IJ', matched: 'IJ', point: [4.91642, 52.37976] }]);
    expect(areasIn('Gezicht op de stad aan het Y')).toEqual([`${IJ} Y`]);
    expect(areasIn("Schepen op 't IJ voor de stad")).toEqual([`${IJ} IJ`]);
    expect(areasIn('Schepen op ’t Y')).toEqual([`${IJ} Y`]);
  });

  it('reads the place labels "IJ" and "Afgesloten IJ" as that water', () => {
    expect(areasIn('IJ')).toEqual([`${IJ} IJ`]);
    expect(areasIn('Afgesloten IJ')).toEqual([`${IJ} Afgesloten IJ`]);
    expect(areasIn('Het Afgesloten IJ met de De Ruijterkade')).toEqual([`${IJ} Afgesloten IJ`]);
  });

  it('gives the water once, however often and however it is written', () => {
    expect(areasIn('Het IJ, vroeger het Y')).toEqual([`${IJ} IJ`]);
  });

  it('does not read IJ or Y as the water in a longer word, an initial or without "het"', () => {
    expect(areasIn('Bouw van de IJ-tunnel')).toEqual([]);
    expect(areasIn('De IJ-oever bij avond')).toEqual([]);
    expect(areasIn('Ontwerp door IJ. Jansen')).toEqual([]);
    expect(areasIn('IJ. Jansen, architect')).toEqual([]);
    expect(areasIn('Y. de Vries en echtgenote')).toEqual([]);
    expect(areasIn('Zeilwedstrijd op het Buiten-IJ')).toEqual([]);
    expect(areasIn('Plan Y voor de binnenstad')).toEqual([]);
    expect(areasIn('Schepen op het ij')).toEqual([]);
    expect(areasIn('schepen op het ij')).toEqual([]);
  });

  it('reads Bijlmermeer as an area, not as the ring ditch that the street list calls so', () => {
    const found = findPlacesWithDoubts('Nieuwbouw in de Bijlmermeer', lists, 1972);
    expect(found.matches).toEqual([]);
    expect(found.areas).toEqual([{ areaKey: 'wd:Q128498', areaName: 'Bijlmermeer', matched: 'Bijlmermeer', point: [4.96528, 52.31861] }]);
    expect(findPlaces('Ringsloot (Bijlmermeer)', lists, 1960).map((m) => m.streetUri)).toEqual([RINGSLOOT]);
  });

  it('gives streets and areas side by side', () => {
    const found = findPlacesWithDoubts('De Prinsengracht en het IJ', lists);
    expect(found.matches.map((m) => m.streetUri)).toEqual([URI.prinsengracht]);
    expect(found.areas.map((a) => a.areaKey)).toEqual([IJ]);
  });

  it('leaves an area next to another town alone', () => {
    expect(areasIn('Het IJ bij Zaandam')).toEqual([]);
  });
});

describe('findPlaces: a street name inside the name of a person (decision D4)', () => {
  const RUSLAND = 'https://adamlink.nl/geo/street/rusland/3914';
  const DEN_TEX = 'https://adamlink.nl/geo/street/den-texstraat/959';
  const PC_HOOFT = 'https://adamlink.nl/geo/street/pieter-cornelisz-hooftstraat/3567';
  const MARKEN = 'https://adamlink.nl/geo/street/valkenburgerstraat/4618';
  const lists = {
    streets: makeStreets([
      ...STREETS,
      street({ uri: RUSLAND, name: 'Rusland', lines: [[[4.8960, 52.3704], [4.8975, 52.3707]]] }),
      street({ uri: DEN_TEX, name: 'Den Texstraat', altNames: ['Den Tex', 'Den Texstr.'], since: 1880, lines: [[[4.8930, 52.3590], [4.8975, 52.3597]]] }),
      street({ uri: PC_HOOFT, name: 'Pieter Cornelisz. Hooftstraat', altNames: ['P.C. Hooftstraat', 'Pieter Corneliszoon Hooft'], since: 1872, lines: [[[4.8830, 52.3605], [4.8770, 52.3585]]] }),
      street({ uri: MARKEN, name: 'Valkenburgerstraat', altNames: ['Marken'], lines: [[[4.9040, 52.3690], [4.9075, 52.3712]]] }),
    ]),
    buildings: makeBuildings(BUILDINGS),
  };
  const streetsIn = (text: string, year?: number) => findPlaces(text, lists, year).map((m) => m.streetUri);

  it('does not take "Czaar Peter van Rusland" for the street Rusland', () => {
    expect(streetsIn('Bezoek van Czaar Peter van Rusland aan Zaandam')).toEqual([]);
    expect(streetsIn('Tsaar Alexander van Rusland op bezoek in de stad')).toEqual([]);
    expect(streetsIn('Portret van Catharina II van Rusland')).toEqual([]);
  });

  it('does not take the country for the street: Rusland counts only with a house number', () => {
    expect(streetsIn('Rusland.')).toEqual([]);
    expect(streetsIn('Reis naar Rusland, 1966')).toEqual([]);
    expect(findPlaces('Rusland 27, voorgevel', lists)).toEqual([{ streetUri: RUSLAND, houseNumber: '27', matched: 'Rusland' }]);
    expect(findPlaces('Het huis Rusland 5', lists)).toEqual([{ streetUri: RUSLAND, houseNumber: '5', matched: 'Rusland' }]);
  });

  it('does not take "den Tex" for the Den Texstraat', () => {
    expect(streetsIn('Portret van burgemeester C.J.A. den Tex')).toEqual([]);
    expect(streetsIn('Mr. Den Tex opent de tentoonstelling')).toEqual([]);
    expect(streetsIn('Den Texstraat 12')).toEqual([DEN_TEX]);
    expect(streetsIn('Hoek Den Texstr. en Weteringschans')).toEqual([DEN_TEX]);
  });

  it('does not take the poet for the street that is called after him', () => {
    expect(streetsIn('Borstbeeld van Pieter Corneliszoon Hooft')).toEqual([]);
    expect(streetsIn('Winkels in de P.C. Hooftstraat')).toEqual([PC_HOOFT]);
  });

  it('does not take "Gijsbrecht van Amstel" or "Ploos van Amstel" for the street Amstel', () => {
    expect(streetsIn('Scène uit de Gijsbrecht van Amstel')).toEqual([]);
    expect(streetsIn('Tekening door Cornelis Ploos van Amstel')).toEqual([]);
    expect(streetsIn('Portret van J. van Marken')).toEqual([]);
  });

  it('leaves a building after "van" alone', () => {
    expect(findPlaces('De Toren van de Westerkerk', lists).map((m) => m.buildingUri)).toEqual([URI.westerkerk]);
    expect(findPlaces('De Burgerzaal van het Paleis op de Dam', lists).map((m) => m.buildingUri)).toEqual([URI.paleis]);
  });

  it('does not take the owner of a map book for the place of the map', () => {
    // The maps of such a book show land that the institution owned, in the polders around the city.
    expect(findPlaces('Kaart 11 van kaartboek B van het Paleis op de Dam', lists)).toEqual([]);
    expect(findPlaces('Kaart 3 van het kaartboek van de Westerkerk met een stuk land', lists)).toEqual([]);
    expect(findPlaces('Kaartboek bewaard in het Paleis op de Dam', lists).map((m) => m.buildingUri)).toEqual([URI.paleis]);
  });

  it('still takes a street after "van" when no name of a person stands before it', () => {
    expect(streetsIn('Gezicht op de oever van de Amstel')).toEqual([URI.amstel]);
    expect(streetsIn('De hoek van Keizersgracht en Leidsestraat')).toEqual([URI.keizersgracht]);
    expect(streetsIn('Luchtfoto van Damrak en omgeving')).toEqual([URI.damrak]);
    // "Marken" was once the name of the Valkenburgerstraat, but in a caption it is the island.
    expect(streetsIn('Luchtfoto van Marken en omgeving')).toEqual([]);
    expect(streetsIn('Markt op Marken 12')).toEqual([]);
    expect(MARKEN).toContain('valkenburgerstraat');
    expect(streetsIn('Tentoonstelling Bronnen van de Amstel')).toEqual([URI.amstel]);
    // A house number says it is an address after all.
    expect(findPlaces('Het pand Hoek van Amstel 51', lists)).toEqual([{ streetUri: URI.amstel, houseNumber: '51', matched: 'Amstel' }]);
  });
});

describe('findPlaces: a street name inside the name of a neighbouring municipality', () => {
  const AMSTELDIJK = 'https://adamlink.nl/geo/street/amsteldijk/137';
  const lists = {
    streets: makeStreets([...STREETS, street({ uri: AMSTELDIJK, name: 'Amsteldijk', since: 1874, lines: [[[4.9040, 52.3587], [4.9139, 52.3224]]] })]),
    buildings: makeBuildings(BUILDINGS),
  };

  it('does not read Nieuwer-Amstel or Ouder-Amstel as the street Amstel', () => {
    expect(findPlaces('Plattegrond van de gemeente Nieuwer-Amstel', lists)).toEqual([]);
    expect(findPlaces('Laatste raadszitting van de gemeente Nieuwer Amstel', lists)).toEqual([]);
    expect(findPlaces('Beschadigde schoorsteen van een chemische fabriek te Ouder-Amstel', lists)).toEqual([]);
    expect(findPlaces('Gezicht op een brand bij een pakhuis bij de Ouder-Amstel', lists)).toEqual([]);
  });

  it('does not call the name doubtful either: it is no street at all', () => {
    expect(findPlacesWithDoubts('Spotprent op de gemeentegrenzen van Nieuwer-Amstel', lists)).toEqual({ matches: [], doubtful: [], areas: [] });
  });

  it('still finds the streets that are named next to Nieuwer-Amstel: most of it is Amsterdam today', () => {
    // The town hall of Nieuwer-Amstel stood at Amsteldijk 67, in today's Amsterdam.
    expect(findPlaces('Het raadhuis van Nieuwer-Amstel, Amsteldijk 67', lists)).toEqual([{ streetUri: AMSTELDIJK, houseNumber: '67', matched: 'Amsteldijk' }]);
    expect(findPlaces('De Amstel bij de grens met Nieuwer-Amstel', lists)).toEqual([{ streetUri: URI.amstel, matched: 'Amstel' }]);
    expect(findPlaces('Gezicht op de Amstel', lists)).toEqual([{ streetUri: URI.amstel, matched: 'Amstel' }]);
    expect(isOtherTown('Nieuwer-Amstel')).toBe(false);
  });

  it('takes Ouder-Amstel for another town: a name near it is a street or building of that town', () => {
    // Ouder-Amstel is the municipality of Ouderkerk and Duivendrecht, to this day.
    expect(findPlaces('Boerderij de Haeg, Amsteldijk 1, Gemeente Ouder-Amstel', lists)).toEqual([]);
    expect(findPlaces('De Amstel in de gemeente Ouder-Amstel. Rechts op de achtergrond de Westerkerk', lists)).toEqual([]);
    expect(findPlacesWithDoubts('Amsteldijk, gemeente Ouder Amstel', lists)).toEqual({ matches: [], doubtful: [], areas: [] });
    expect(isOtherTown('Ouder-Amstel')).toBe(true);
    expect(isOtherTown('Gemeente Ouder-Amstel')).toBe(false); // the name and nothing else
    // far enough away the town says nothing
    expect(findPlaces('Gemeente Ouder-Amstel. Een van de vele molens die in de loop van de negentiende eeuw zijn afgebroken, hier nog gezien vanaf de Amsteldijk', lists)).toEqual([
      { streetUri: AMSTELDIJK, matched: 'Amsteldijk' },
    ]);
  });
});

describe('findPlaces: "Stadhuis" by the years of the image (decision D4)', () => {
  const BU = 'https://adamlink.nl/geo/building/';
  const PALEIS = BU + 'paleis-op-de-dam/1221';
  const PRINSENHOF = BU + 'prinsenhof/218';
  const STOPERA = BU + 'stadhuismuziektheater/1242';
  const lists = {
    streets: makeStreets(STREETS),
    buildings: makeBuildings([
      { uri: PALEIS, name: 'Paleis op de Dam', altNames: ['Koninklijk Paleis', 'Stadhuis', 'Stadhuis op de Dam'], point: [4.8913419, 52.3731525] },
      { uri: PRINSENHOF, name: 'Prinsenhof', point: [4.8955863, 52.3707927] },
      { uri: STOPERA, name: 'Stadhuis-Muziektheater', altNames: ['Stopera'], point: [4.9008516, 52.3678143] },
    ]),
  };
  const buildingIn = (text: string, when?: { yearFrom?: number; yearTo?: number; showsOwnTime?: boolean }) => findPlaces(text, lists, when).map((m) => m.buildingUri);

  it('is the building on the Dam up to 1808', () => {
    expect(findPlaces('Het Stadhuis bij avond', lists, { yearFrom: 1700, yearTo: 1710 })).toEqual([{ buildingUri: PALEIS, matched: 'Stadhuis' }]);
    expect(buildingIn('Het Stadhuis', { yearFrom: 1808, yearTo: 1808 })).toEqual([PALEIS]);
    expect(buildingIn('Het oude Stadhuis in brand', { yearFrom: 1652, yearTo: 1652 })).toEqual([PALEIS]);
  });

  it('is the Prinsenhof from 1808 to 1988', () => {
    expect(buildingIn('Trouwerij op het Stadhuis', { yearFrom: 1935, yearTo: 1935 })).toEqual([PRINSENHOF]);
    expect(buildingIn('Het Stadhuis', { yearFrom: 1809, yearTo: 1988 })).toEqual([PRINSENHOF]);
  });

  it('is the building at the Amstel after 1988', () => {
    expect(buildingIn('Demonstratie voor het Stadhuis', { yearFrom: 1995, yearTo: 1995 })).toEqual([STOPERA]);
    expect(buildingIn('Het Stadhuis', { yearFrom: 1989, yearTo: 2001 })).toEqual([STOPERA]);
  });

  it('is no match without a year or with years on both sides of a move', () => {
    expect(buildingIn('Het Stadhuis')).toEqual([]);
    expect(buildingIn('Het Stadhuis', { yearFrom: 1790, yearTo: 1820 })).toEqual([]);
    expect(buildingIn('Het Stadhuis', { yearFrom: 1980, yearTo: 1995 })).toEqual([]);
    expect(findPlacesWithDoubts('Het Stadhuis', lists).doubtful).toEqual(['Stadhuis']);
  });

  it('reads the years written behind the name before the years of the image', () => {
    // A print of 1900 of the town hall of 1655-1808.
    expect(buildingIn('Stadhuis van Amsterdam (1655-1808)', { yearFrom: 1900, yearTo: 1900 })).toEqual([PALEIS]);
    expect(buildingIn('Stadhuis (14e eeuw-1652)')).toEqual([PALEIS]);
  });

  it('leaves the longer names as they are', () => {
    expect(buildingIn('Het Stadhuis op de Dam', { yearFrom: 1935, yearTo: 1935 })).toEqual([PALEIS]);
    expect(buildingIn('Het Stadhuis-Muziektheater', { yearFrom: 1986, yearTo: 1986 })).toEqual([STOPERA]);
  });

  it('does not go by the year of a print or drawing made after 1808: it may show the town hall of an earlier time', () => {
    // Real titles. The first is a print of 1816 of something that happened in 1806, on the Dam.
    const madeIn = (year: number) => ({ yearFrom: year, yearTo: year, showsOwnTime: false });
    expect(buildingIn('Overbrengen der Zegetekenen op het Stadhuis te Amsterdam den 1. Aug. 1806', madeIn(1816))).toEqual([]);
    expect(buildingIn('De Zeevischmarkt en afslag naar het Stadhuis te zien', { yearFrom: 1890, yearTo: 1910, showsOwnTime: false })).toEqual([]);
    expect(buildingIn('Uurwerk van het voormalig Stadhuis van Amsterdam', madeIn(1938))).toEqual([]);
    expect(findPlacesWithDoubts('Brand van het Stadhuis', lists, madeIn(1995)).doubtful).toEqual(['Stadhuis']);
  });

  it('still puts a print or drawing made up to 1808 on the Dam, and reads the years written behind the name', () => {
    expect(buildingIn('Het Stadhuis bij avond', { yearFrom: 1700, yearTo: 1710, showsOwnTime: false })).toEqual([PALEIS]);
    expect(buildingIn('Stadhuis van Amsterdam (1655-1808)', { yearFrom: 1900, yearTo: 1900, showsOwnTime: false })).toEqual([PALEIS]);
  });

  it('goes by the year of a photograph, which shows its own time', () => {
    expect(buildingIn('Ontvangst op Stadhuis', { yearFrom: 1953, yearTo: 1953, showsOwnTime: true })).toEqual([PRINSENHOF]);
    expect(buildingIn('Demonstratie voor het Stadhuis', { yearFrom: 1995, yearTo: 1995, showsOwnTime: true })).toEqual([STOPERA]);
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

  describe('when one of them lies in Weesp (decision D2)', () => {
    // Weesp joined the municipality in 2022 and its streets are in the street list: their register numbers start with 0457.
    const amsterdam = street({ uri: 'u:a', name: 'Herengracht', since: 1612, bagId: '0363300000003533' });
    const weesp = street({ uri: 'u:w', name: 'Herengracht', since: 1650, bagId: '0457300000000074' });
    const local = { streets: makeStreets([amsterdam, weesp]), buildings: makeBuildings([]) };

    it('takes the street of Amsterdam when the text does not name Weesp', () => {
      expect(findPlaces('Herengracht 502', local, 1900)).toEqual([{ streetUri: 'u:a', houseNumber: '502', matched: 'Herengracht' }]);
      expect(findPlaces('De Herengracht bij avond', local)).toEqual([{ streetUri: 'u:a', matched: 'Herengracht' }]);
      expect(findPlacesWithDoubts('Herengracht', local, 1900).doubtful).toEqual([]);
      expect(findPlaces('Herengracht', local, 1640).map((m) => m.streetUri)).toEqual(['u:a']);
    });

    it('takes the street of Weesp when the text names Weesp', () => {
      expect(findPlaces('Herengracht te Weesp', local, 1900)).toEqual([{ streetUri: 'u:w', matched: 'Herengracht' }]);
      expect(findPlaces('Weesp, Herengracht 12', local, 1900)).toEqual([{ streetUri: 'u:w', houseNumber: '12', matched: 'Herengracht' }]);
    });

    it('never takes a street of Weesp for a text that does not name Weesp', () => {
      // the street of Amsterdam is gone, the one in Weesp is the only one left in 1900: still no match
      const gone = street({ uri: 'u:gone', name: 'Nieuwstraat', until: 1870, bagId: '0363300000009999' });
      const there = street({ uri: 'u:there', name: 'Nieuwstraat', since: 1462, bagId: '0457300000000138' });
      const two = { streets: makeStreets([gone, there]), buildings: makeBuildings([]) };
      expect(findPlaces('Nieuwstraat', two, 1900)).toEqual([]);
      expect(findPlaces('Nieuwstraat te Weesp', two, 1900).map((m) => m.streetUri)).toEqual(['u:there']);
      // a name that only a street in Weesp carries
      const only = { streets: makeStreets([street({ uri: 'u:slijk', name: 'Slijkstraat', bagId: '0457300000000171' })]), buildings: makeBuildings([]) };
      expect(findPlaces('Slijkstraat 4', only, 1900)).toEqual([]);
      expect(findPlaces('Slijkstraat 4, Weesp', only, 1900)).toEqual([{ streetUri: 'u:slijk', houseNumber: '4', matched: 'Slijkstraat' }]);
    });

    it('keeps a street of Amsterdam away from a text about Weesp', () => {
      const amsterdamOnly = { streets: makeStreets([street({ uri: 'u:k', name: 'Keizersgracht', bagId: '0363300000004136' })]), buildings: makeBuildings([]) };
      expect(findPlaces('Keizersgracht te Weesp', amsterdamOnly, 1900)).toEqual([]);
    });

    it('is no match when both streets lie in Weesp and the text names Weesp', () => {
      const second = street({ uri: 'u:w2', name: 'Herengracht', bagId: '0457300000000999' });
      const two = { streets: makeStreets([weesp, second]), buildings: makeBuildings([]) };
      expect(findPlaces('Herengracht', two, 1900)).toEqual([]);
      expect(findPlacesWithDoubts('Herengracht te Weesp', two, 1900)).toEqual({ matches: [], doubtful: ['Herengracht'], areas: [] });
    });

    it('does not take a street without a register number for a street in Weesp', () => {
      const unknown = street({ uri: 'u:x', name: 'Herengracht' });
      expect(findPlaces('Herengracht', { streets: makeStreets([amsterdam, unknown]), buildings: makeBuildings([]) }, 1900)).toEqual([]);
    });
  });

  describe('when one street has the name now and others had it once (decision D2)', () => {
    // The real carriers of "Kerkstraat" in the street list.
    const kerkstraat = street({ uri: 'https://adamlink.nl/geo/street/kerkstraat/2355', name: 'Kerkstraat', altNames: ['Kerkstr.', 'Kerckstraet'], since: 1658, bagId: '0363300000003990' });
    const willibrordus = street({ uri: 'https://adamlink.nl/geo/street/sint-willibrordusstraat/4115', name: 'Sint Willibrordusstraat', altNames: ['Hoedemakerskade', 'Kerkstraat'], since: 1890, bagId: '0363300000005023' });
    const kadijken = street({ uri: 'https://adamlink.nl/geo/street/tussen-kadijken/4536', name: 'Tussen Kadijken', altNames: ['Korte Kerkstraat', 'Kerkstraat'], since: 1662, bagId: '0363300000005163' });
    const weesp = street({ uri: 'https://adamlink.nl/geo/street/kerkstraat/9036', name: 'Kerkstraat', since: 1650, bagId: '0457300000000097' });
    const streets = makeStreets([kerkstraat, willibrordus, kadijken, weesp]);
    // Tussen Kadijken was called Kerkstraat until 1870 at the latest; for the other street the list gives no year.
    const nameUntil = (uri: string, name: string): number | undefined => (uri === kadijken.uri && name === 'kerkstraat' ? 1870 : undefined);
    const local = { streets, buildings: makeBuildings([]), nameUntil };

    it('finds Kerkstraat', () => {
      expect(findPlaces('Kerkstraat 331', local, 1950)).toEqual([{ streetUri: kerkstraat.uri, houseNumber: '331', matched: 'Kerkstraat' }]);
      expect(findPlaces('Kerkstraat te Amsterdam', local, 1900).map((m) => m.streetUri)).toEqual([kerkstraat.uri]);
      expect(findPlacesWithDoubts('Gezicht in de Kerkstraat', local, 1925).doubtful).toEqual([]);
    });

    it('finds Kerkstraat for an image without a year', () => {
      expect(findPlaces('Kerkstraat', local).map((m) => m.streetUri)).toEqual([kerkstraat.uri]);
    });

    it('finds Kerkstraat without knowing when the other streets lost the name', () => {
      expect(findPlaces('Kerkstraat', { streets, buildings: makeBuildings([]) }, 1860).map((m) => m.streetUri)).toEqual([kerkstraat.uri]);
    });

    it('cannot tell when the years of the image end before the other street lost the name', () => {
      expect(findPlacesWithDoubts('Kerkstraat', local, { yearFrom: 1840, yearTo: 1860 })).toEqual({ matches: [], doubtful: ['Kerkstraat'], areas: [] });
      expect(findPlaces('Kerkstraat', local, { yearFrom: 1869, yearTo: 1869 })).toEqual([]);
    });

    it('takes the street with the name when the years of the image end in or after the year the other lost it', () => {
      expect(findPlaces('Kerkstraat', local, { yearFrom: 1870, yearTo: 1870 }).map((m) => m.streetUri)).toEqual([kerkstraat.uri]);
      expect(findPlaces('Kerkstraat', local, { yearFrom: 1860, yearTo: 1880 }).map((m) => m.streetUri)).toEqual([kerkstraat.uri]);
    });

    it('takes the street of Weesp when the text names Weesp', () => {
      expect(findPlaces('Kerkstraat te Weesp', local, 1950).map((m) => m.streetUri)).toEqual([weesp.uri]);
    });

    it('still cannot tell two streets that both have the name now', () => {
      // The real carriers of "Middenweg" that existed in 1900.
      const middenweg = makeStreets([
        street({ uri: 'https://adamlink.nl/geo/street/middenweg/2976', name: 'Middenweg', since: 1629, bagId: '0363300000004332' }),
        street({ uri: 'https://adamlink.nl/geo/street/middenweg/8164', name: 'Middenweg', since: 1874, until: 1919 }),
        street({ uri: 'https://adamlink.nl/geo/street/sloterdijkermeerweg/5830', name: 'Sloterdijkermeerweg', altNames: ['Middenweg'], since: 1644, until: 1956 }),
      ]);
      const idxM = { streets: middenweg, buildings: makeBuildings([]) };
      expect(findPlacesWithDoubts('Middenweg 72', idxM, 1900)).toEqual({ matches: [], doubtful: ['Middenweg'], areas: [] });
      // in 1990 only one of them is left, and the other name of the Sloterdijkermeerweg is gone with it
      expect(findPlaces('Middenweg 72', idxM, 1990)).toEqual([{ streetUri: 'https://adamlink.nl/geo/street/middenweg/2976', houseNumber: '72', matched: 'Middenweg' }]);
    });

    it('cannot tell streets that all carry the name only as another name', () => {
      const two = makeStreets([
        street({ uri: 'u:1', name: 'Velserweg', altNames: ['Dorpsstraat'] }),
        street({ uri: 'u:2', name: 'Sloterweg', altNames: ['Dorpsstraat'] }),
      ]);
      expect(findPlaces('Dorpsstraat 12', { streets: two, buildings: makeBuildings([]) }, 1900)).toEqual([]);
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
      { uri: 'b:weeshuis', name: 'Aalmoezeniersweeshuis', point: [4.8829, 52.3656] },
      { uri: 'b:poort', name: 'Haarlemmerpoort', altNames: ['Willemspoort'], point: [4.8832, 52.3844] },
      { uri: 'b:toren', name: 'De Schreierstoren', point: [4.9021, 52.3766] },
      { uri: 'b:felix', name: 'Felix Meritis', point: [4.8843, 52.3707] },
    ]),
  };

  it('takes a one-word name for a building only when the word says what kind of building it is', () => {
    expect(findPlaces('Schild met de wapens van Amsterdam en Holland', local)).toEqual([]);
    expect(findPlaces('Intocht van de keizer, October 1811', local)).toEqual([]);
    expect(findPlaces('Drie meisjes uit het Aalmoezeniersweeshuis', local)).toEqual([{ buildingUri: 'b:weeshuis', matched: 'Aalmoezeniersweeshuis' }]);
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
    expect(findPlacesWithDoubts('Het Rondeel', local)).toEqual({ matches: [], doubtful: ['Rondeel'], areas: [] });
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
