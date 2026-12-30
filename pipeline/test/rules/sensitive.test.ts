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
    expect(isSensitive({ title: 'Plattegrond van de Wereldtentoonstelling van 1883 te Amsterdam' }, words)).toBe(false);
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
