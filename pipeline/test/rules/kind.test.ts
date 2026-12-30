import { describe, expect, it } from 'vitest';
import type { FrameKind, Kind } from '../../src/schema.ts';
import { RIJKS_TEXT_TYPES, frameKindOf, kindFromAat, kindFromCommons, kindFromRijksTypes, titleNamesText } from '../../src/rules/kind.ts';

describe('kindFromAat', () => {
  it('maps the seven archive types', () => {
    expect(kindFromAat('http://vocab.getty.edu/aat/300046300')).toBe('photo');
    expect(kindFromAat('http://vocab.getty.edu/aat/300026819')).toBe('postcard');
    expect(kindFromAat('http://vocab.getty.edu/aat/300041273')).toBe('print');
    expect(kindFromAat('http://vocab.getty.edu/aat/300028094')).toBe('map');
    expect(kindFromAat('http://vocab.getty.edu/aat/300027221')).toBe('poster');
    expect(kindFromAat('http://vocab.getty.edu/aat/300033973')).toBe('drawing');
    expect(kindFromAat('http://vocab.getty.edu/aat/300034787')).toBe('building-drawing');
  });

  it('reads the https form, a final slash and angle brackets', () => {
    expect(kindFromAat('https://vocab.getty.edu/aat/300046300')).toBe('photo');
    expect(kindFromAat('http://vocab.getty.edu/aat/300046300/')).toBe('photo');
    expect(kindFromAat('<http://vocab.getty.edu/aat/300028094>')).toBe('map');
    expect(kindFromAat(' http://vocab.getty.edu/aat/300028094 ')).toBe('map');
  });

  it('gives "other" for anything else', () => {
    expect(kindFromAat('http://vocab.getty.edu/aat/300000000')).toBe('other');
    expect(kindFromAat('http://vocab.getty.edu/aat/3000463000')).toBe('other');
    expect(kindFromAat('http://example.org/300046300')).toBe('other');
    expect(kindFromAat('')).toBe('other');
  });
});

describe('kindFromRijksTypes', () => {
  it('gives the values of the plan', () => {
    expect(kindFromRijksTypes(['tekstblad'])).toBeNull();
    expect(kindFromRijksTypes(['prent', 'kaart'])).toBe('map');
    expect(kindFromRijksTypes(['reproductie', 'foto'])).toBe('photo');
    expect(kindFromRijksTypes(['penning'])).toBeNull();
  });

  it('maps every picture type of the plan', () => {
    const expected: [string, Kind][] = [
      ['foto', 'photo'], ['stereofoto', 'photo'], ['kabinetfoto', 'photo'], ['carte-de-visite', 'photo'],
      ['daguerreotypie', 'photo'], ['negatief', 'photo'],
      ['prentbriefkaart', 'postcard'],
      ['kaart', 'map'], ['plattegrond', 'map'],
      ['affiche', 'poster'],
      ['prent', 'print'], ['fotomechanische afdruk', 'print'], ['spotprent', 'print'], ['boekillustratie', 'print'],
      ['reproductie', 'print'],
      ['tekening', 'drawing'], ['schetsboekblad', 'drawing'], ['aquarel', 'drawing'],
      ['schilderij', 'painting'],
    ];
    for (const [label, kind] of expected) expect(kindFromRijksTypes([label]), label).toBe(kind);
  });

  it('maps the picture types added after the first build', () => {
    expect(kindFromRijksTypes(['direct-klaar foto'])).toBe('photo');
    expect(kindFromRijksTypes(['kostuumprent'])).toBe('print');
    expect(kindFromRijksTypes(['titelprent'])).toBe('print');
    expect(kindFromRijksTypes(['ontwerptekening'])).toBe('drawing');
    expect(kindFromRijksTypes(['Direct-klaar  foto'])).toBe('photo');
  });

  it('gives the added types their place in the order and next to a textual type', () => {
    expect(kindFromRijksTypes(['titelprent', 'titelpagina'])).toBe('print');
    expect(kindFromRijksTypes(['tekstblad', 'kostuumprent'])).toBe('print');
    expect(kindFromRijksTypes(['prent', 'direct-klaar foto'])).toBe('photo');
    // A design drawing of a map or a print is a drawing: drawing comes before map and print.
    expect(kindFromRijksTypes(['kaart', 'ontwerptekening'])).toBe('drawing');
    expect(kindFromRijksTypes(['prent', 'ontwerptekening'])).toBe('drawing');
    expect(kindFromRijksTypes(['titelprent', 'kaart'])).toBe('map');
  });

  it('still wants the whole label for the added types', () => {
    expect(kindFromRijksTypes(['direct-klaar'])).toBeNull();
    expect(kindFromRijksTypes(['ontwerp'])).toBeNull();
    expect(kindFromRijksTypes(['kostuum'])).toBeNull();
    expect(kindFromRijksTypes(['kermisprent'])).toBeNull();
  });

  it('takes the first kind of the order photo, postcard, painting, drawing, map, poster, print', () => {
    expect(kindFromRijksTypes(['prentbriefkaart', 'foto'])).toBe('photo');
    expect(kindFromRijksTypes(['prent', 'prentbriefkaart', 'schilderij'])).toBe('postcard');
    expect(kindFromRijksTypes(['tekening', 'schilderij'])).toBe('painting');
    expect(kindFromRijksTypes(['kaart', 'tekening'])).toBe('drawing');
    expect(kindFromRijksTypes(['affiche', 'plattegrond'])).toBe('map');
    expect(kindFromRijksTypes(['prent', 'affiche'])).toBe('poster');
    expect(kindFromRijksTypes(['kaart', 'plattegrond', 'prent'])).toBe('map');
    expect(kindFromRijksTypes(['boekillustratie', 'spotprent'])).toBe('print');
  });

  it('gives null for the textual types alone', () => {
    for (const label of RIJKS_TEXT_TYPES) expect(kindFromRijksTypes([label]), label).toBeNull();
    expect(RIJKS_TEXT_TYPES).toEqual([
      'tekstblad', 'artikel', 'krantenknipsel', 'gedicht', 'handschrift', 'document', 'brief', 'overlijdensbericht',
      'uitnodiging', 'programma', 'entreebewijs', 'nieuwjaarswens', 'titelpagina', 'bladzijde', 'tekst',
    ]);
    expect(kindFromRijksTypes(['artikel', 'krantenknipsel'])).toBeNull();
  });

  it('keeps a picture type that comes with a textual type', () => {
    expect(kindFromRijksTypes(['tekstblad', 'prent'])).toBe('print');
    expect(kindFromRijksTypes(['titelpagina', 'tekening'])).toBe('drawing');
  });

  it('gives null when nothing is recognised', () => {
    expect(kindFromRijksTypes([])).toBeNull();
    expect(kindFromRijksTypes([''])).toBeNull();
    expect(kindFromRijksTypes(['gildepenning', 'historiepenning'])).toBeNull();
    expect(kindFromRijksTypes(['iets nieuws'])).toBeNull();
    // A label that only contains a known word is not that type.
    expect(kindFromRijksTypes(['fotoalbum'])).toBeNull();
    expect(kindFromRijksTypes(['kaartspel'])).toBeNull();
  });

  it('does not trip over a label that is a built-in name', () => {
    expect(kindFromRijksTypes(['constructor', 'toString', '__proto__'])).toBeNull();
    expect(kindFromCommons({ documentType: 'constructor', categories: [], mime: 'image/jpeg' })).toBe('photo');
    expect(kindFromCommons({ documentType: 'toString', categories: ['Category:Maps in the Stadsarchief Amsterdam'], mime: 'image/jpeg' })).toBe('map');
  });

  it('ignores capitals and spaces around a label', () => {
    expect(kindFromRijksTypes([' Foto '])).toBe('photo');
    expect(kindFromRijksTypes(['Fotomechanische  afdruk'])).toBe('print');
  });
});

describe('titleNamesText: the title of a museum record says the object is a text', () => {
  it('is true for a title that opens with a word that names a text', () => {
    for (const title of [
      'Tekstblad met de namen van de Amsterdamse regering in 1750',
      'Tekstbladen uit Eigen Haard over de Volewijk',
      'Tekst over de toegangen tot de Dam',
      'Teksten over de Duvelshoek',
      'Artikel over de Portugese Synagoge te Amsterdam',
      'Artikelen over de omgeving van Amsterdam',
      'Krantenknipsel over enkele verdwenen gebieden en gebouwen in Amsterdam',
      'Aankondiging van de begrafenisstoet voor Johannes Rannink',
      'Bekendmaking van de openbare verkoop van het gebouw Felix Meritis te Amsterdam (blad boven)',
      'Oproep aan de hulptroepen om zich te verzamelen om het drilveld',
      'Bericht over brand aan de Joden Houttuinen',
      'Verklaring van het Amsterdamse bestuur over politieke concessies',
      'Beschrijving van de Oude Kerk te Amsterdam',
      'Verslag over de kruisboogwedstrijd in Amsterdam',
      'Lijst van de plaatsen waar de decoraties opgesteld zullen worden',
    ]) expect(titleNamesText(title), title).toBe(true);
  });

  it('reads past a count in front, capitals and spaces', () => {
    expect(titleNamesText('Twee artikels over het Concertgebouw te Amsterdam')).toBe(true);
    expect(titleNamesText('Drie artikelen over ontwerpen voor een nieuw beursgebouw te Amsterdam')).toBe(true);
    expect(titleNamesText('2 artikelen over de Dam')).toBe(true);
    expect(titleNamesText('  ARTIKEL  over de Dam')).toBe(true);
    expect(titleNamesText("Artikel 'De Oranjesluizen' uit Eigen-Haard")).toBe(true);
  });

  it('is false when the title adds that a picture comes with the text', () => {
    for (const title of [
      'Artikel over het 25-jarig toneeljubileum van Louis Bouwmeester met een portret',
      'Artikel met portret van Levi de Hartog naar aanleiding van zijn 25-jarig jubileum als hoogleraar',
      'Artikel over de lange man Feodor Machnow met zijn portret',
      'Artikel over een schermconcours te Amsterdam, met twee groepsportretten van deelnemers',
      'Artikel over de nationale worstelwedstrijd 1893 en portretten van de winnaars',
      'Artikel over het personenvervoer vanuit Amsterdam over het IJ, met drie gezichten op boten op het IJ',
      'Artikel over Gerrit van Arkel met afbeeldingen van diens bouwwerken in Amsterdam',
      'Artikel en kaart met een voorstel voor een zuidelijk Amsterdams treinstation in het museumkwartier',
    ]) expect(titleNamesText(title), title).toBe(false);
  });

  it('does not take a picture word for a picture when the text is only about it', () => {
    // a performance, a portrait that is the subject of the article, a maker of prints
    expect(titleNamesText('Aankondiging voor de voorstelling De Zwarte Kapitein in de Stadsschouwburg')).toBe(true);
    expect(titleNamesText('Artikel over een nieuw ontdekt getekend portret van Saskia van Uylenburgh door Rembrandt van Rijn')).toBe(true);
    expect(titleNamesText('Artikel over het werk van schilder en prentmaker Jacob Cornelisz. van Oostsanen')).toBe(true);
    expect(titleNamesText('Tekstblad bij prenten van gouden beker van de Haagse schutterij')).toBe(true);
  });

  it('is false for a title that says what a picture shows, or names another kind of sheet', () => {
    for (const title of [
      'Gezicht op het Amstelveld',
      'Portret van Pierre Henri Ritter',
      'Snapshots uit Artis',
      'Overlijdensbericht met een portret van Nathan Judels',
      'Biografisch artikel met een portret van Marie Kalff',
      'Nieuwjaarswens van de Amsterdamse straatvegers voor het jaar 1867',
      'Titelpagina voor: L.V. Bos, Batavias, of Batavische Aeneas, Amsterdam, 1648',
      'Uitnodiging voor de opening van het Stedelijk Museum',
      'Programma voor feest van het Sint-Lucasgilde in Amsterdam',
      'Het artikel over de Dam', // the word has to open the title
      'Gezicht op de Dam, met een artikel',
      '',
    ]) expect(titleNamesText(title), title).toBe(false);
  });

  it('wants the whole word', () => {
    expect(titleNamesText('Artikelenreeks over de Dam')).toBe(false);
    expect(titleNamesText('Lijstwerk van een schilderij')).toBe(false);
    expect(titleNamesText('Tekstueel overzicht')).toBe(false);
    expect(titleNamesText('Bericht-kaart van de stad')).toBe(false);
    expect(titleNamesText('Oproepen van de wacht')).toBe(false);
  });

  it('is false for something that is no text', () => {
    expect(titleNamesText(undefined as unknown as string)).toBe(false);
    expect(titleNamesText(null as unknown as string)).toBe(false);
    expect(titleNamesText(42 as unknown as string)).toBe(false);
  });
});

describe('kindFromRijksTypes with the title: a text sheet that also carries a picture type', () => {
  it('gives other when a text type is among the labels and the title says the object is a text', () => {
    expect(kindFromRijksTypes(['tekstblad', 'prent'], 'Tekstblad met de namen van de Amsterdamse regering in 1750')).toBe('other');
    expect(kindFromRijksTypes(['fotomechanische afdruk', 'artikel'], 'Artikel over de Portugese Synagoge te Amsterdam')).toBe('other');
    expect(kindFromRijksTypes(['tekstblad', 'affiche'], 'Aankondiging van een nummer van weekblad Asmodée')).toBe('other');
    expect(kindFromRijksTypes(['fotomechanische afdruk', 'plattegrond', 'krantenknipsel'], 'Tekst over de toegangen tot de Dam')).toBe('other');
    expect(kindFromRijksTypes([' Tekstblad ', 'Prent'], 'Oproep aan de hulptroepen')).toBe('other');
  });

  it('keeps the picture kind when the title says what the picture shows', () => {
    expect(kindFromRijksTypes(['fotomechanische afdruk', 'tekstblad'], 'Snapshots uit Artis')).toBe('print');
    expect(kindFromRijksTypes(['tekstblad', 'prent'], 'Bruiloftsprent voor Gerbrand Pancras en Anna Elisabeth Geelvinck, 1725')).toBe('print');
    expect(kindFromRijksTypes(['fotomechanische afdruk', 'bladzijde'], 'Gezicht op de Dam')).toBe('print');
    expect(kindFromRijksTypes(['fotomechanische afdruk', 'overlijdensbericht'], 'Overlijdensbericht met een portret van Nathan Judels')).toBe('print');
    expect(kindFromRijksTypes(['titelpagina', 'tekening'], 'Titelpagina voor een serie gevelstenen')).toBe('drawing');
    expect(kindFromRijksTypes(['fotomechanische afdruk', 'artikel'], 'Artikel over de lange man Feodor Machnow met zijn portret')).toBe('print');
  });

  it('does not ask the title when no text type is among the labels', () => {
    // a photo of words on a wall, a print that announces something: the type says picture and nothing else
    expect(kindFromRijksTypes(['foto'], 'Tekst op een muur in Amsterdam')).toBe('photo');
    expect(kindFromRijksTypes(['prent'], 'Aankondiging lezingen van A. Besant')).toBe('print');
    expect(kindFromRijksTypes(['prent', 'reclamebiljet'], 'Aankondiging van de aankomende veilingen')).toBe('print');
  });

  it('still gives null without a picture type, whatever the title says', () => {
    expect(kindFromRijksTypes(['tekstblad'], 'Tekstblad over de Dam')).toBeNull();
    expect(kindFromRijksTypes(['artikel', 'krantenknipsel'], 'Gezicht op de Dam')).toBeNull();
    expect(kindFromRijksTypes(['penning'], 'Artikel over een penning')).toBeNull();
    expect(kindFromRijksTypes([], 'Artikel over de Dam')).toBeNull();
  });

  it('answers as before when no title is given, or one that is no text', () => {
    expect(kindFromRijksTypes(['tekstblad', 'prent'])).toBe('print');
    expect(kindFromRijksTypes(['tekstblad', 'prent'], '')).toBe('print');
    expect(kindFromRijksTypes(['tekstblad', 'prent'], undefined)).toBe('print');
    expect(kindFromRijksTypes(['tekstblad', 'prent'], null as unknown as string)).toBe('print');
  });
});

describe('kindFromCommons', () => {
  const jpeg = 'image/jpeg';

  it('reads the document type line of an archive file', () => {
    expect(kindFromCommons({ documentType: 'foto', categories: [], mime: jpeg })).toBe('photo');
    expect(kindFromCommons({ documentType: 'prent', categories: [], mime: jpeg })).toBe('print');
    expect(kindFromCommons({ documentType: 'tekening', categories: [], mime: jpeg })).toBe('drawing');
    expect(kindFromCommons({ documentType: 'prentbriefkaart', categories: [], mime: jpeg })).toBe('postcard');
    expect(kindFromCommons({ documentType: 'kaart', categories: [], mime: jpeg })).toBe('map');
    expect(kindFromCommons({ documentType: 'bouwtekening', categories: [], mime: jpeg })).toBe('building-drawing');
    expect(kindFromCommons({ documentType: 'affiche', categories: [], mime: jpeg })).toBe('poster');
    expect(kindFromCommons({ documentType: ' Foto ', categories: [], mime: jpeg })).toBe('photo');
  });

  it('lets the document type win over the categories', () => {
    expect(
      kindFromCommons({ documentType: 'prent', categories: ['Category:Photographs in the Stadsarchief Amsterdam'], mime: jpeg }),
    ).toBe('print');
  });

  it('reads the categories that say what the file is', () => {
    const k = (category: string) => kindFromCommons({ categories: [category], mime: jpeg });
    expect(k('Category:Photographs in the Stadsarchief Amsterdam')).toBe('photo');
    expect(k('Category:Postcards in the Stadsarchief Amsterdam')).toBe('postcard');
    expect(k('Category:Prints in the Stadsarchief Amsterdam')).toBe('print');
    expect(k('Category:Drawings in the Stadsarchief Amsterdam')).toBe('drawing');
    expect(k('Category:19th-century drawings in the Stadsarchief Amsterdam')).toBe('drawing');
    expect(k('Category:Maps in the Stadsarchief Amsterdam')).toBe('map');
    expect(k('Category:Construction drawings in the Stadsarchief Amsterdam')).toBe('building-drawing');
    expect(k('Category:Postcards of Amsterdam')).toBe('postcard');
    expect(k('Category:Old maps of Amsterdam')).toBe('map');
    expect(k('Category:Paintings of Amsterdam')).toBe('painting');
    expect(k('Category:Drawings of Amsterdam')).toBe('drawing');
    expect(k('Category:Prints of Amsterdam')).toBe('print');
    expect(k('Category:Black and white photographs of Amsterdam')).toBe('photo');
    expect(k('Category:Photographs by Harry Pot in Amsterdam (1951)')).toBe('photo');
    expect(k('Category:Portrait photographs by Jacob Olie')).toBe('photo');
    expect(k('Category:Netherlands photographs taken on 1897-03-20')).toBe('photo');
    expect(k('Postcards of Amsterdam')).toBe('postcard');
  });

  it('reads a category "Engravings / Etchings / Prints / Drawings / Paintings of ..." as the kind of the file', () => {
    const k = (category: string) => kindFromCommons({ categories: [category], mime: jpeg });
    expect(k('Category:Engravings of Amsterdam')).toBe('print');
    expect(k('Category:Engravings of trees')).toBe('print');
    expect(k('Category:Etchings of buildings in the Netherlands')).toBe('print');
    expect(k('Category:Etchings of bridges')).toBe('print');
    expect(k('Category:Prints of Dam Square')).toBe('print');
    expect(k('Category:Prints of funfairs in Amsterdam')).toBe('print');
    expect(k('Category:Drawings of Dam Square, Amsterdam')).toBe('drawing');
    expect(k('Category:Drawings of windmills in North Holland')).toBe('drawing');
    expect(k('Category:Drawings of the Oude Kerk, Amsterdam')).toBe('drawing');
    expect(k('Category:Paintings of the Royal Palace of Amsterdam')).toBe('painting');
    expect(k('Category:Paintings of canals in the Netherlands')).toBe('painting');
    expect(k('Engravings_of_Amsterdam')).toBe('print');
    expect(k('category:engravings of amsterdam')).toBe('print');
  });

  it('reads such a category with a century, a decade or a year in front', () => {
    const k = (category: string) => kindFromCommons({ categories: [category], mime: jpeg });
    expect(k('Category:17th-century engravings of Amsterdam')).toBe('print');
    expect(k('Category:18th century etchings of the Netherlands')).toBe('print');
    expect(k('Category:1750s etchings of Amsterdam')).toBe('print');
    expect(k('Category:1663 engravings of Amsterdam')).toBe('print');
    expect(k('Category:19th-century paintings of Dam Square')).toBe('painting');
    expect(k('Category:1880s drawings of the Netherlands')).toBe('drawing');
  });

  it('lets the document type win over such a category', () => {
    expect(
      kindFromCommons({ documentType: 'foto', categories: ['Category:Drawings of Dam Square, Amsterdam'], mime: jpeg }),
    ).toBe('photo');
    expect(
      kindFromCommons({ documentType: 'tekening', categories: ['Category:Engravings of Amsterdam'], mime: jpeg }),
    ).toBe('drawing');
  });

  it('lets a photograph or postcard category win over such a category', () => {
    expect(
      kindFromCommons({
        categories: ['Category:Paintings of the Royal Palace of Amsterdam', 'Category:Photographs by Harry Pot in Amsterdam (1951)'],
        mime: jpeg,
      }),
    ).toBe('photo');
    expect(
      kindFromCommons({ categories: ['Category:Etchings of bridges', 'Category:Postcards of Amsterdam'], mime: jpeg }),
    ).toBe('postcard');
    expect(kindFromCommons({ categories: ['Category:Photographs of paintings of Amsterdam'], mime: jpeg })).toBe('photo');
  });

  it('lets a category that names the kind of file win over such a category', () => {
    // Category sets of real archive files: drawings that are also filed under "Prints of ..." or "Paintings of ...".
    expect(
      kindFromCommons({ categories: ['Category:Drawings in the Stadsarchief Amsterdam', 'Category:Prints of Dam Square'], mime: jpeg }),
    ).toBe('drawing');
    expect(
      kindFromCommons({
        categories: [
          'Category:19th-century watercolor paintings from the Netherlands',
          'Category:Drawings by Gerrit Lamberts',
          'Category:Drawings in the Stadsarchief Amsterdam',
          'Category:Paintings of art collections',
        ],
        mime: jpeg,
      }),
    ).toBe('drawing');
    expect(
      kindFromCommons({
        categories: ['Category:Drawings in the Stadsarchief Amsterdam', 'Category:Paintings of the Royal Palace of Amsterdam'],
        mime: jpeg,
      }),
    ).toBe('drawing');
    expect(
      kindFromCommons({ categories: ['Category:Prints in the Stadsarchief Amsterdam', 'Category:Drawings of Dam Square, Amsterdam'], mime: jpeg }),
    ).toBe('print');
    expect(
      kindFromCommons({ categories: ['Category:Etchings of bridges', 'Category:Old maps of Amsterdam'], mime: jpeg }),
    ).toBe('map');
    expect(
      kindFromCommons({ categories: ['Category:Paintings of canals in the Netherlands', 'Category:Construction drawings in the Stadsarchief Amsterdam'], mime: jpeg }),
    ).toBe('building-drawing');
  });

  it('takes drawing before painting before print when only such categories are there and they disagree', () => {
    // A watercolour is filed under drawings and under paintings; a drawing also lands in "Prints of ...".
    expect(
      kindFromCommons({ categories: ['Category:Paintings of canals in the Netherlands', 'Category:Drawings of carriages'], mime: jpeg }),
    ).toBe('drawing');
    expect(
      kindFromCommons({ categories: ['Category:Engravings of Amsterdam', 'Category:Drawings of Dam Square, Amsterdam'], mime: jpeg }),
    ).toBe('drawing');
    expect(
      kindFromCommons({ categories: ['Category:Engravings of trees', 'Category:Paintings of canals in the Netherlands'], mime: jpeg }),
    ).toBe('painting');
  });

  it('does not read a photographic print as a print', () => {
    // An albumen, carbon or collodion print is a photograph on paper. The kind word has to open the name.
    const k = (category: string) => kindFromCommons({ categories: [category], mime: jpeg });
    expect(k('Category:Albumen prints of Rotterdam in the Rijksmuseum Amsterdam')).toBe('photo');
    expect(k('Category:Hand-colored albumen prints in the Rijksmuseum Amsterdam')).toBe('photo');
    expect(k('Category:Carbon prints in the Rijksmuseum Amsterdam')).toBe('photo');
    expect(k('Category:Collodion prints of the Netherlands')).toBe('photo');
    expect(k('Category:Amsterdam on photochrome prints')).toBe('photo');
  });

  it('does not read the other forms of such a category', () => {
    const k = (category: string) => kindFromCommons({ categories: [category], mime: jpeg });
    // Who made it, where it is kept, or what it shows somewhere in the name: these say less.
    expect(k('Category:Engravings by Cornelis Bogerts')).toBe('photo');
    expect(k('Category:Prints by Abraham Rademaker')).toBe('photo');
    expect(k('Category:Paintings in the Rijksmuseum Amsterdam')).toBe('photo');
    expect(k('Category:18th-century engravings')).toBe('photo');
    expect(k('Category:Horses in veduta engravings')).toBe('photo');
    expect(k('Category:Wilhelmina of Prussia, Princess of Orange in engravings')).toBe('photo');
    expect(k('Category:Engravings after 18th-century portrait paintings of men')).toBe('photo');
    expect(k('Category:Architectural drawings of Sint-Nicolaaskerk (Amsterdam)')).toBe('photo');
    expect(k('Category:Exhibitions of paintings of the Netherlands')).toBe('photo');
    // Two kinds in one name: no answer.
    expect(k('Category:Drawings and prints of traditional clothing of North Holland')).toBe('photo');
    // A word that only contains the kind.
    expect(k('Category:Fingerprints of suspects')).toBe('photo');
    expect(k('Category:Blueprints of ships')).toBe('photo');
    // "of" has to be a word of its own, with something after it.
    expect(k('Category:Drawings office')).toBe('photo');
    expect(k('Category:Prints of')).toBe('photo');
  });

  it('uses an unknown document type no further than the categories', () => {
    expect(
      kindFromCommons({ documentType: 'onbekend soort', categories: ['Category:Maps in the Stadsarchief Amsterdam'], mime: jpeg }),
    ).toBe('map');
  });

  it('takes a picture file without any sign for a photo, so the rule for photos after 1945 applies', () => {
    expect(kindFromCommons({ categories: [], mime: jpeg })).toBe('photo');
    expect(kindFromCommons({ categories: ['Category:1952 in Amsterdam', 'Category:Leidsegracht, Amsterdam'], mime: 'image/tiff' })).toBe('photo');
    expect(kindFromCommons({ categories: [], mime: 'image/png' })).toBe('photo');
    expect(kindFromCommons({ categories: [], mime: 'IMAGE/JPEG' })).toBe('photo');
    // A missing type says nothing, so the careful answer stays.
    expect(kindFromCommons({ categories: [], mime: '' })).toBe('photo');
  });

  it('does not take a category about what a photo shows for the kind of the file', () => {
    // A press photo of an exhibition, a wall of posters or a map on a table stays a photo.
    expect(
      kindFromCommons({ categories: ['Category:Paintings by Rembrandt', 'Category:Exhibitions in Amsterdam'], mime: jpeg }),
    ).toBe('photo');
    expect(kindFromCommons({ categories: ['Category:Posters in the Netherlands'], mime: jpeg })).toBe('photo');
    expect(kindFromCommons({ categories: ['Category:Maps in art'], mime: jpeg })).toBe('photo');
    expect(kindFromCommons({ categories: ['Category:Drawings by Jacob Olie'], mime: jpeg })).toBe('photo');
  });

  it('lets a photo or postcard category win when the categories disagree', () => {
    expect(
      kindFromCommons({
        categories: ['Category:Prints of Amsterdam', 'Category:Photographs by Harry Pot in Amsterdam (1951)'],
        mime: jpeg,
      }),
    ).toBe('photo');
    expect(
      kindFromCommons({
        categories: ['Category:Photographs by Jacob Olie', 'Category:Postcards of Amsterdam'],
        mime: jpeg,
      }),
    ).toBe('postcard');
    expect(
      kindFromCommons({ categories: ['Category:Prints of Amsterdam', 'Category:Old maps of Amsterdam'], mime: jpeg }),
    ).toBe('map');
  });

  it('gives "other" for a file that is no picture', () => {
    expect(kindFromCommons({ categories: [], mime: 'application/pdf' })).toBe('other');
    expect(kindFromCommons({ categories: [], mime: 'video/webm' })).toBe('other');
    expect(kindFromCommons({ categories: [], mime: 'image/svg+xml' })).toBe('other');
    expect(kindFromCommons({ documentType: 'foto', categories: [], mime: 'application/pdf' })).toBe('other');
    expect(kindFromCommons({ categories: ['Category:Photographs in the Stadsarchief Amsterdam'], mime: 'application/pdf' })).toBe('other');
  });
});

describe('frameKindOf', () => {
  it('maps every kind', () => {
    const expected: Record<Kind, FrameKind> = {
      photo: 'photo',
      postcard: 'print',
      print: 'print',
      map: 'print',
      poster: 'print',
      other: 'print',
      drawing: 'drawing',
      'building-drawing': 'drawing',
      painting: 'painting',
    };
    for (const [kind, frame] of Object.entries(expected)) expect(frameKindOf(kind as Kind), kind).toBe(frame);
  });
});
