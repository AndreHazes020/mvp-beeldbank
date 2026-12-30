import { describe, expect, it } from 'vitest';
import { parseTripleLine } from '../../src/lib/ntriples.ts';

// The three hops from a record to coordinates, verbatim from the exports
// (contract adamlink-records.md, sections 2.4 sample C and 2.5).
const LINK =
  '<http://beeldbank.amsterdam.nl/afbeelding/000000091001> <http://purl.org/dc/terms/spatial> <https://hisgis.nl/resource/atm/lp-117732> .';
const HAS_GEOMETRY =
  '<https://hisgis.nl/resource/atm/lp-117732> <http://www.opengis.net/ont/geosparql#hasGeometry> <https://hisgis.nl/resource/atm/.well-known/genid/31417699> .';
const AS_WKT =
  '<https://hisgis.nl/resource/atm/.well-known/genid/31417699> <http://www.opengis.net/ont/geosparql#asWKT> "Point (4.887426576626597 52.36696016863356)"^^<http://www.opengis.net/ont/geosparql#wktLiteral> .';

describe('parseTripleLine', () => {
  it('parses the record to point link', () => {
    expect(parseTripleLine(LINK)).toEqual({
      s: 'http://beeldbank.amsterdam.nl/afbeelding/000000091001',
      p: 'http://purl.org/dc/terms/spatial',
      o: { kind: 'iri', value: 'https://hisgis.nl/resource/atm/lp-117732' },
    });
  });

  it('parses the point to geometry link', () => {
    expect(parseTripleLine(HAS_GEOMETRY)).toEqual({
      s: 'https://hisgis.nl/resource/atm/lp-117732',
      p: 'http://www.opengis.net/ont/geosparql#hasGeometry',
      o: { kind: 'iri', value: 'https://hisgis.nl/resource/atm/.well-known/genid/31417699' },
    });
  });

  it('parses the geometry literal with its datatype', () => {
    expect(parseTripleLine(AS_WKT)).toEqual({
      s: 'https://hisgis.nl/resource/atm/.well-known/genid/31417699',
      p: 'http://www.opengis.net/ont/geosparql#asWKT',
      o: {
        kind: 'literal',
        value: 'Point (4.887426576626597 52.36696016863356)',
        datatype: 'http://www.opengis.net/ont/geosparql#wktLiteral',
      },
    });
  });

  it('parses a plain literal without datatype or language', () => {
    const t = parseTripleLine(
      '<http://beeldbank.amsterdam.nl/afbeelding/010005000555> <http://purl.org/dc/elements/1.1/identifier> "010005000555" .',
    );
    expect(t?.o).toEqual({ kind: 'literal', value: '010005000555' });
  });

  it('keeps an empty literal as an empty string', () => {
    const t = parseTripleLine('<http://e/s> <http://purl.org/dc/elements/1.1/description> "" .');
    expect(t?.o).toEqual({ kind: 'literal', value: '' });
  });

  it('unescapes quotes and line breaks', () => {
    const t = parseTripleLine('<http://e/s> <http://e/p> "a \\"quoted\\" \\n line" .');
    expect(t?.o).toEqual({ kind: 'literal', value: 'a "quoted" \n line' });
  });

  it('unescapes tab, backslash and unicode escapes', () => {
    const t = parseTripleLine('<http://e/s> <http://e/p> "tab\\there \\\\ back \\u00EB \\U0001F600 end" .');
    expect(t?.o).toEqual({ kind: 'literal', value: 'tab\there \\ back ë \u{1F600} end' });
  });

  it('keeps raw non-ASCII characters', () => {
    const t = parseTripleLine('<http://e/s> <http://purl.org/dc/elements/1.1/creator> "Römmler und Jonas" .');
    expect(t?.o).toEqual({ kind: 'literal', value: 'Römmler und Jonas' });
  });

  it('reads a language tag', () => {
    const t = parseTripleLine('<http://e/s> <http://e/p> "x"@nl .');
    expect(t?.o).toEqual({ kind: 'literal', value: 'x', lang: 'nl' });
    const u = parseTripleLine('<http://e/s> <http://e/p> "Amsterdam"@nl-NL .');
    expect(u?.o).toEqual({ kind: 'literal', value: 'Amsterdam', lang: 'nl-NL' });
  });

  it('is not fooled by a literal that contains triple-like text', () => {
    const t = parseTripleLine('<http://e/s> <http://e/p> "see <http://x/y> . and \\"more\\" ^^<z>"@en .');
    expect(t).toEqual({
      s: 'http://e/s',
      p: 'http://e/p',
      o: { kind: 'literal', value: 'see <http://x/y> . and "more" ^^<z>', lang: 'en' },
    });
  });

  it('accepts a line without a space before the final dot and with a trailing carriage return', () => {
    expect(parseTripleLine('<http://e/s> <http://e/p> <http://e/o>.\r')?.o).toEqual({ kind: 'iri', value: 'http://e/o' });
    expect(parseTripleLine('  <http://e/s>\t<http://e/p>  "v"^^<http://www.w3.org/2001/XMLSchema#date>  .  ')?.o).toEqual({
      kind: 'literal',
      value: 'v',
      datatype: 'http://www.w3.org/2001/XMLSchema#date',
    });
  });

  it('keeps blank node labels as they are written', () => {
    const t = parseTripleLine('_:b0 <http://e/p> _:b1 .');
    expect(t).toEqual({ s: '_:b0', p: 'http://e/p', o: { kind: 'iri', value: '_:b1' } });
  });

  it('gives null for graph braces, blank lines and comments', () => {
    expect(parseTripleLine('<g> {')).toBeNull();
    expect(parseTripleLine('<https://druid.datalegend.net/saa/saa-beeldbank-hisgis/graphs/default> {')).toBeNull();
    expect(parseTripleLine('}')).toBeNull();
    expect(parseTripleLine('')).toBeNull();
    expect(parseTripleLine('   ')).toBeNull();
    expect(parseTripleLine('# a comment')).toBeNull();
    expect(parseTripleLine('@prefix dc: <http://purl.org/dc/elements/1.1/> .')).toBeNull();
  });

  it('gives null for a cut-off line', () => {
    expect(parseTripleLine('<http://e/s> <http://e/p> "never closed')).toBeNull();
    expect(parseTripleLine('<http://e/s> <http://e/p>')).toBeNull();
    expect(parseTripleLine('<http://e/s> <http://e/p> <http://e/o')).toBeNull();
  });
});
