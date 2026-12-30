import { describe, expect, it } from 'vitest';
import type { FrameKind, Kind } from '../../src/schema.ts';
import { RIJKS_TEXT_TYPES, frameKindOf, kindFromAat, kindFromCommons, kindFromRijksTypes } from '../../src/rules/kind.ts';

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
