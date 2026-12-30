import { describe, expect, it } from 'vitest';
import { isSensitive, loadSensitiveWords, parseWordList } from '../../src/rules/sensitive.ts';

const FIRST_WORDS = [
  'razzia', 'deportatie', 'weggevoerd', 'executie', 'fusillade', 'arrestatie', 'slachtoffer', 'dodelijk', 'ongeluk',
  'ongeval', 'koloniale tentoonstelling',
];

describe('loadSensitiveWords', () => {
  const words = loadSensitiveWords();

  it('starts with the words of the design, in that order', () => {
    expect(words.slice(0, FIRST_WORDS.length)).toEqual(FIRST_WORDS);
  });

  it('holds no comment, no empty entry and no entry twice, all in lower case', () => {
    for (const word of words) {
      expect(word).not.toMatch(/#/);
      expect(word.trim()).toBe(word);
      expect(word.length).toBeGreaterThan(2);
      expect(word.toLowerCase()).toBe(word);
    }
    expect(new Set(words).size).toBe(words.length);
  });

  it('gives a fresh list on each call', () => {
    const again = loadSensitiveWords();
    expect(again).toEqual(words);
    expect(again).not.toBe(words);
  });
});

describe('parseWordList', () => {
  it('skips comments and empty lines, trims, lowers and removes doubles', () => {
    const text = '# kop\n\nRazzia\n  deportatie  \r\nkoloniale   tentoonstelling # uitleg\nrazzia\n#\n';
    expect(parseWordList(text)).toEqual(['razzia', 'deportatie', 'koloniale tentoonstelling']);
  });

  it('gives an empty list for an empty file', () => {
    expect(parseWordList('')).toEqual([]);
    expect(parseWordList('# alleen uitleg\n')).toEqual([]);
  });
});

describe('isSensitive', () => {
  const words = loadSensitiveWords();

  it('gives the values of the plan', () => {
    expect(isSensitive({ title: 'Razzia op het Waterlooplein' }, words)).toBe(true);
    expect(isSensitive({ title: 'Dam', yearFrom: 1938, yearTo: 1941 }, words)).toBe(true);
    expect(isSensitive({ title: 'Dam', yearFrom: 1946, yearTo: 1946 }, words)).toBe(false);
    expect(isSensitive({ title: 'Ongelukkige liefde' }, words)).toBe(false);
  });

  it('finds the plurals and compounds that the archive titles use, through the list file', () => {
    const found = [
      'Verkeersongeval op de Overtoom',
      'Verkeersongevallen. Aanrijding met een tram',
      'Tramongeluk op het Leidseplein',
      'De slachtoffers worden weggedragen',
      'Gearresteerde mannen op de Dam',
      'Gedeporteerd naar Westerbork',
      'Fusilladeplaats in de duinen',
      'Verongelukt vliegtuig',
      'Internationale Koloniale en Uitvoerhandel Tentoonstelling op het Museumplein',
    ];
    for (const title of found) expect(isSensitive({ title }, words), title).toBe(true);
    const notFound = ['Ongelukkige liefde', 'Winkel in koloniale waren', 'Arrest van de rechtbank', 'Tentoonstelling in het Stedelijk Museum'];
    for (const title of notFound) expect(isSensitive({ title }, words), title).toBe(false);
  });

  it('finds the colonial exhibition of 1883 under each name the sources give it', () => {
    const names = [
      'Internationale Koloniale Tentoonstelling op het Museumplein',
      'De Internationale, Koloniale en Uitvoerhandel Tentoonstelling Amsterdam 1883',
      'De Internationale Koloniale en Uitvoerhandel-Tentoonstelling in 1883',
      'Commissaris-generaal van de Internationale koloniale uitvoerhandel-tentoonstelling',
      'bij de in- en uitgang van de Internationale Koloniale en Uitvoertentoonstelling',
      'Internationale koloniale in - en uitvoerhandeltentoonstelling op het Museumplein',
      '1883, koloniale-en uitvoerhandel tentoonstelling, internationale',
    ];
    for (const title of names) expect(isSensitive({ title }, words), title).toBe(true);
    // The museum's own subject line, which is the description of its records about the exhibition.
    const rubric = 'Onderwerpsrubriek binnen de Atlas Amsterdam: 1883 Internationale Koloniale Uitvoerhandel Tentoonstelling.';
    expect(isSensitive({ title: 'Plattegrond van de Wereldtentoonstelling van 1883 te Amsterdam', description: rubric }, words)).toBe(true);
    // The other name of the exhibition is not in the list. The rules below find it: by the year
    // of the image, or, as here, because the title names the exhibition with its year.
    expect(isSensitive({ title: 'Plattegrond van de Wereldtentoonstelling van 1883 te Amsterdam' }, words)).toBe(true);
    expect(isSensitive({ title: 'Plattegrond van de Wereldtentoonstelling te Amsterdam' }, words)).toBe(false);
  });

  describe('years', () => {
    const dam = (yearFrom?: number, yearTo?: number) => isSensitive({ title: 'Dam', yearFrom, yearTo }, []);

    it('is true for every year from 1940 to 1945 and false next to them', () => {
      expect(dam(1939, 1939)).toBe(false);
      for (let year = 1940; year <= 1945; year++) expect(dam(year, year), String(year)).toBe(true);
      expect(dam(1946, 1946)).toBe(false);
    });

    it('is true for a range that touches the years', () => {
      expect(dam(1930, 1940)).toBe(true);
      expect(dam(1945, 1960)).toBe(true);
      expect(dam(1900, 2000)).toBe(true);
      expect(dam(1942, 1943)).toBe(true);
    });

    it('is false for a range that ends before or starts after', () => {
      expect(dam(1900, 1939)).toBe(false);
      expect(dam(1946, 1990)).toBe(false);
    });

    it('is not sensitive by year without a date', () => {
      expect(dam(undefined, undefined)).toBe(false);
    });

    it('reads a single given year as both ends', () => {
      expect(dam(1942, undefined)).toBe(true);
      expect(dam(undefined, 1942)).toBe(true);
      expect(dam(1930, undefined)).toBe(false);
      expect(dam(undefined, 1950)).toBe(false);
    });
  });

  describe('words', () => {
    // The first words only, so that a form added to the file later does not change what is tested here.
    const titled = (title: string, description?: string) => isSensitive({ title, description }, FIRST_WORDS);

    it('finds each first word of the list as a whole word', () => {
      for (const word of FIRST_WORDS) expect(titled(`Foto van een ${word} in de stad`), word).toBe(true);
    });

    it('ignores capitals', () => {
      expect(titled('RAZZIA OP HET WATERLOOPLEIN')).toBe(true);
      expect(titled('Dodelijk Ongeval op de Amstel')).toBe(true);
    });

    it('looks in the description too', () => {
      expect(titled('Jonas Daniël Meijerplein', 'Tijdens de razzia van februari')).toBe(true);
      expect(titled('Jonas Daniël Meijerplein', 'Gezien naar de Nieuwe Amstelstraat')).toBe(false);
    });

    it('matches whole words only', () => {
      expect(titled('Ongelukkige liefde')).toBe(false);
      expect(titled('Het arrestatieteam oefent')).toBe(false);
      expect(titled('De ongevalsverzekering')).toBe(false);
      expect(titled('Monument voor de weggevoerden', undefined)).toBe(false);
    });

    it('sees a word next to punctuation, a hyphen, an apostrophe or a line break', () => {
      expect(titled('Brand; dodelijk ongeval.')).toBe(true);
      expect(titled('Auto-ongeluk op de Overtoom')).toBe(true);
      expect(titled("De razzia's van 1941")).toBe(true);
      expect(titled('Na het ongeval\nop de kade')).toBe(true);
      expect(titled('(ongeluk)')).toBe(true);
    });

    it('finds a phrase of two words whatever the white space between them', () => {
      expect(titled('Koloniale Tentoonstelling 1883, paviljoen')).toBe(true);
      expect(titled('Internationale koloniale  \n tentoonstelling')).toBe(true);
      expect(titled('Koloniale waren, tentoonstelling')).toBe(false);
    });

    it('does not let a letter with an accent count as a word border', () => {
      expect(isSensitive({ title: 'préongeluk' }, ['ongeluk'])).toBe(false);
      expect(isSensitive({ title: 'ongelukë' }, ['ongeluk'])).toBe(false);
    });

    it('takes a word of the list literally', () => {
      expect(isSensitive({ title: 'a+b' }, ['a.b'])).toBe(false);
      expect(isSensitive({ title: 'het is a.b hier' }, ['a.b'])).toBe(true);
      expect(isSensitive({ title: 'wat (nu)?' }, ['(nu)'])).toBe(true);
    });

    it('finds nothing with an empty list or an empty word', () => {
      expect(isSensitive({ title: 'Razzia' }, [])).toBe(false);
      expect(isSensitive({ title: 'Razzia' }, ['', '  '])).toBe(false);
    });
  });
});

describe('the exhibition of 1883 under either name: the year 1883 and the word "tentoonstelling"', () => {
  const words = loadSensitiveWords();
  const in1883 = (title: string, description?: string): boolean => isSensitive({ title, description, yearFrom: 1883, yearTo: 1883 }, words);

  it('marks the titles that call it the world exhibition, which the word list does not hold', () => {
    expect(in1883('Affiche voor de Wereldtentoonstelling van 1883 te Amsterdam')).toBe(true);
    expect(in1883('Javaanse kampong op de Wereldtentoonstelling in Amsterdam, 1883')).toBe(true);
    expect(in1883('De Tentoonstelling')).toBe(true);
    expect(in1883('Internationale Tentoonstelling te Amsterdam in 1883')).toBe(true);
  });

  it('looks in the description too, and inside a longer word', () => {
    expect(in1883('Van Baerlestraat 33', 'Gezien naar het tentoonstellingsterrein, het latere Museumplein en omgeving.')).toBe(true);
    expect(in1883('Politie algemeen', 'Links het ingangsgebouw van de Internationale Tentoonstelling van 1883.')).toBe(true);
    expect(in1883('Tentoonstellingsspel, bordspel')).toBe(true);
    expect(in1883('Hoofdgebouw van de uitvoerhandeltentoonstelling')).toBe(true);
    expect(in1883('WERELDTENTOONSTELLING')).toBe(true);
  });

  it('counts a range of years that holds 1883, and a single year given at one end', () => {
    const titled = (yearFrom?: number, yearTo?: number): boolean => isSensitive({ title: 'Gebouw op de Wereldtentoonstelling', yearFrom, yearTo }, words);
    expect(titled(1882, 1884)).toBe(true);
    expect(titled(1858, 1883)).toBe(true);
    expect(titled(1883, 1900)).toBe(true);
    expect(titled(1883, undefined)).toBe(true);
    expect(titled(undefined, 1883)).toBe(true);
  });

  it('does not act on the word in another year, or without a date', () => {
    const titled = (yearFrom?: number, yearTo?: number): boolean => isSensitive({ title: 'Gebouw op de Wereldtentoonstelling', yearFrom, yearTo }, words);
    expect(titled(1884, 1884)).toBe(false);
    expect(titled(1870, 1882)).toBe(false);
    expect(titled(1895, 1895)).toBe(false);
    expect(titled(1884, undefined)).toBe(false);
    expect(titled(undefined, undefined)).toBe(false);
    expect(isSensitive({ title: 'Tentoonstelling in het Stedelijk Museum', yearFrom: 1913, yearTo: 1913 }, words)).toBe(false);
  });

  it('does not act on the year alone', () => {
    expect(in1883('Dam met het Paleis')).toBe(false);
    expect(in1883('Dam', 'Gezien naar de Nieuwe Kerk.')).toBe(false);
    expect(in1883('Tentoongestelde voorwerpen in een vitrine')).toBe(false);
  });

  it('does not need the word list: the rule is in the code', () => {
    expect(isSensitive({ title: 'Wereldtentoonstelling op het Museumplein', yearFrom: 1883, yearTo: 1883 }, [])).toBe(true);
    expect(isSensitive({ title: 'Wereldtentoonstelling op het Museumplein', yearFrom: 1884, yearTo: 1884 }, [])).toBe(false);
  });

  it('does not trip over a year that is no number or a description that is no text', () => {
    expect(isSensitive({ title: 'Wereldtentoonstelling', yearFrom: Number.NaN, yearTo: Number.NaN }, [])).toBe(false);
    expect(isSensitive({ title: 'Dam', description: undefined, yearFrom: 1883, yearTo: 1883 }, [])).toBe(false);
    expect(isSensitive({ title: 'Dam', description: 42 as unknown as string, yearFrom: 1883, yearTo: 1883 }, [])).toBe(false);
  });
});

describe('the exhibition of 1883 named with its year in the text, whatever the year of the image', () => {
  // The plates of the book "Les habitants de Suriname" (1884) are portraits of the people who were
  // put on show in 1883. The archive dates them by the book, so the year of the image is 1884.
  const BOOK = 'Plaat I uit de publicatie "Les habitants de Suriname: notes recueillies à l\'exposition coloniale d\'Amsterdam en 1883", door Roland Bonaparte.';
  const sensitive = (title: string, description?: string, yearFrom?: number, yearTo?: number): boolean =>
    isSensitive({ title, description, yearFrom, yearTo }, []);

  it('marks an image of another year whose description names the exhibition of 1883', () => {
    const portrait = `Portret en-face van een inwoner van het Surinaamse dorp, onderdeel van de Wereldtentoonstelling van 1883 op het Museumplein. ${BOOK}`;
    expect(sensitive('Les habitants de Suriname', portrait, 1884, 1884)).toBe(true);
    expect(sensitive('Kano en hut, onderdeel van de Wereldtentoonstelling van 1883', undefined, 1884, 1884)).toBe(true);
    expect(sensitive('Herinnering aan de Internationale Tentoonstelling te Amsterdam in 1883', undefined, 1890, 1890)).toBe(true);
    expect(sensitive('Tentoonstellingsterrein, Amsterdam 1883', undefined, 1900, 1900)).toBe(true);
  });

  it('reads the French name too: the book of 1884 is in French', () => {
    expect(sensitive('Les habitants de Suriname', `Verentooi. Kleurenplaat A. ${BOOK}`, 1884, 1884)).toBe(true);
    expect(sensitive('Colonie de Suriname', `Kaart van Suriname op schaal 1:250.000. ${BOOK}`, 1884, 1884)).toBe(true);
    // two museum photos of people on show carry nothing but the French title of their album
    expect(sensitive('Portret van een man uit Suriname', "Fascicule II pl. 17 uit L'exposition d'Amsterdam et la Belgique aux Pays-Bas, 1883.", 1883, 1883)).toBe(true);
    expect(sensitive('Portret van een man uit Suriname', "Fascicule II pl. 17 uit L'exposition d'Amsterdam et la Belgique aux Pays-Bas, 1883.")).toBe(true);
  });

  it('marks it without a date as well', () => {
    expect(sensitive('Affiche voor de Wereldtentoonstelling van 1883 te Amsterdam')).toBe(true);
    expect(sensitive('Les habitants de Suriname', BOOK)).toBe(true);
  });

  it('wants the year after the word, within 60 characters and in the same sentence', () => {
    // a society founded in 1883 that holds an exhibition fifty years later
    expect(sensitive('Genootschap voor geslacht- en wapenkunde 1883-1933. Genealogisch heraldische tentoonstelling', undefined, 1933, 1933)).toBe(false);
    expect(sensitive('Vereniging Rembrandt 1883-1983', 'Tentoonstellingsaffiche van het Rijksprentenkabinet.', 1983, 1983)).toBe(false);
    expect(sensitive('Tentoonstelling van schilderijen. Het gebouw is van 1883', undefined, 1900, 1900)).toBe(false);
    expect(sensitive('Tentoonstelling van bloemen en planten, gehouden in het Paleis voor Volksvlijt, geopend 1883', undefined, 1900, 1900)).toBe(false);
    // 60 characters between the word and the year count, 61 do not
    const between = (n: number): string => `Tentoonstelling ${'x'.repeat(n - 2)} 1883`;
    expect(sensitive(between(60), undefined, 1900, 1900)).toBe(true);
    expect(sensitive(between(61), undefined, 1900, 1900)).toBe(false);
  });

  it('does not take another year, or a longer number, for 1883', () => {
    expect(sensitive('Wereldtentoonstelling van 1895 te Amsterdam', undefined, 1895, 1895)).toBe(false);
    expect(sensitive('Tentoonstelling, inventarisnummer 18830', undefined, 1900, 1900)).toBe(false);
    expect(sensitive('Tentoonstelling, nummer 21883', undefined, 1900, 1900)).toBe(false);
    expect(sensitive('Gezicht op de Dam in 1883', undefined, 1900, 1900)).toBe(false);
  });

  it('does not trip over a title or a description that is no text', () => {
    expect(isSensitive({ title: 42 as unknown as string, description: null as unknown as string, yearFrom: 1884, yearTo: 1884 }, [])).toBe(false);
  });
});

describe('the word list after the audit of the real output', () => {
  const words = loadSensitiveWords();
  const titled = (title: string): boolean => isSensitive({ title, yearFrom: 1890, yearTo: 1890 }, words);

  it('holds the plain words for an execution, a murder and a body', () => {
    expect(titled('De terechtstelling van de wederdopers op de Dam, 1535')).toBe(true);
    expect(titled('Terechtgestelde misdadigers op het galgenveld')).toBe(true);
    expect(titled('Onthoofding van Johan van Oldenbarnevelt')).toBe(true);
    expect(titled('Het schavot voor het stadhuis')).toBe(true);
    expect(titled('Brandstapel op de Dam')).toBe(true);
    expect(titled('De moord op een achtjarig meisje: de politie zoekt in de sloot')).toBe(true);
    expect(titled('De vermoorde vrouw wordt weggedragen')).toBe(true);
    expect(titled('Een lijk wordt uit het water gehaald')).toBe(true);
  });

  it('holds the party of the occupation years, which the year rule misses before 1940', () => {
    expect(isSensitive({ title: 'Landdag van de NSB', yearFrom: 1936, yearTo: 1936 }, words)).toBe(true);
    expect(isSensitive({ title: 'Mussert spreekt in het RAI-gebouw', yearFrom: 1935, yearTo: 1935 }, words)).toBe(true);
  });

  it('still counts whole words only', () => {
    expect(titled('Gezicht op Moordrecht')).toBe(false);
    expect(titled('Het lijkt wel zomer op de Dam')).toBe(false);
    expect(titled('Gelijk oversteken bij de Munt')).toBe(false);
    expect(titled('Schavotje spelen')).toBe(false);
  });
});
