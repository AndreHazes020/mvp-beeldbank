/**
 * One-line triple parser for the graph exports: every line between `<graph> {` and `}`
 * is one triple in N-Triples syntax. Written by hand (no regular expressions) because
 * the exports hold millions of lines.
 */

export type Term = { kind: 'iri'; value: string } | { kind: 'literal'; value: string; datatype?: string; lang?: string };

export interface Triple { s: string; p: string; o: Term }

const TAB = 9, LF = 10, CR = 13, SPACE = 32, QUOTE = 34, HASH = 35, DOT = 46, COLON = 58, LT = 60, AT = 64;
const BACKSLASH = 92, CARET = 94, UNDERSCORE = 95;

// Position after the term read last. The parser is synchronous, so one shared cursor is safe.
let pos = 0;

function isSpace(c: number): boolean {
  return c === SPACE || c === TAB || c === CR || c === LF;
}

function skipSpace(line: string, i: number): number {
  const n = line.length;
  while (i < n && isSpace(line.charCodeAt(i))) i++;
  return i;
}

const SIMPLE_ESCAPES: Record<string, string> = { t: '\t', b: '\b', n: '\n', r: '\r', f: '\f', '"': '"', "'": "'", '\\': '\\' };

/** Turns `\"`, `\n`, `\t`, `\\`, `\uXXXX` and `\UXXXXXXXX` into the characters they stand for. */
export function unescapeLiteral(raw: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const at = raw.indexOf('\\', from);
    if (at < 0 || at === raw.length - 1) return out + raw.slice(from);
    out += raw.slice(from, at);
    const c = raw[at + 1];
    const simple = SIMPLE_ESCAPES[c];
    if (simple !== undefined) {
      out += simple;
      from = at + 2;
      continue;
    }
    const digits = c === 'u' ? 4 : c === 'U' ? 8 : 0;
    const hex = raw.slice(at + 2, at + 2 + digits);
    if (digits > 0 && hex.length === digits && /^[0-9a-fA-F]+$/.test(hex) && parseInt(hex, 16) <= 0x10ffff) {
      out += String.fromCodePoint(parseInt(hex, 16));
      from = at + 2 + digits;
    } else {
      out += '\\' + c; // not an escape we know: keep it as written
      from = at + 2;
    }
  }
}

/** Reads `<iri>` or `_:label` at `i`. Sets `pos`; returns null when there is neither. */
function readNode(line: string, i: number): string | null {
  const c = line.charCodeAt(i);
  if (c === LT) {
    const end = line.indexOf('>', i + 1);
    if (end < 0) return null;
    pos = end + 1;
    const raw = line.slice(i + 1, end);
    return raw.includes('\\') ? unescapeLiteral(raw) : raw;
  }
  if (c === UNDERSCORE && line.charCodeAt(i + 1) === COLON) {
    const n = line.length;
    let end = i + 2;
    while (end < n && !isSpace(line.charCodeAt(end))) end++;
    // "_:b1." at the very end: the dot closes the statement, it is not part of the label
    if (end === n && end > i + 3 && line.charCodeAt(end - 1) === DOT) end--;
    if (end === i + 2) return null;
    pos = end;
    return line.slice(i, end);
  }
  return null;
}

/** Reads `"text"`, `"text"@lang` or `"text"^^<datatype>` at `i` (which must be a quote). Sets `pos`. */
function readLiteral(line: string, i: number): Term | null {
  const n = line.length;
  let j = i + 1;
  let escaped = false;
  for (;;) {
    if (j >= n) return null; // never closed
    const c = line.charCodeAt(j);
    if (c === BACKSLASH) {
      escaped = true;
      j += 2;
    } else if (c === QUOTE) {
      break;
    } else {
      j++;
    }
  }
  const raw = line.slice(i + 1, j);
  const value = escaped ? unescapeLiteral(raw) : raw;
  j++;
  const next = line.charCodeAt(j);
  if (next === CARET && line.charCodeAt(j + 1) === CARET && line.charCodeAt(j + 2) === LT) {
    const end = line.indexOf('>', j + 3);
    if (end < 0) return null;
    pos = end + 1;
    return { kind: 'literal', value, datatype: line.slice(j + 3, end) };
  }
  if (next === AT) {
    let end = j + 1;
    while (end < n) {
      const c = line.charCodeAt(end);
      const isTagChar = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45;
      if (!isTagChar) break;
      end++;
    }
    if (end === j + 1) return null;
    pos = end;
    return { kind: 'literal', value, lang: line.slice(j + 1, end) };
  }
  pos = j;
  return { kind: 'literal', value };
}

/**
 * Parses one line. Returns null for anything that is not a complete triple:
 * graph braces (`<g> {`, `}`), blank lines, comments, prefix lines, cut-off lines.
 * Blank node labels are returned as written (`_:b0`), as kind 'iri'.
 */
export function parseTripleLine(line: string): Triple | null {
  const n = line.length;
  let i = skipSpace(line, 0);
  if (i >= n) return null;

  const s = readNode(line, i);
  if (s === null) return null;

  i = skipSpace(line, pos);
  if (line.charCodeAt(i) !== LT) return null;
  const p = readNode(line, i);
  if (p === null) return null;

  i = skipSpace(line, pos);
  if (i >= n) return null;
  let o: Term | null;
  if (line.charCodeAt(i) === QUOTE) {
    o = readLiteral(line, i);
  } else {
    const value = readNode(line, i);
    o = value === null ? null : { kind: 'iri', value };
  }
  if (o === null) return null;

  i = skipSpace(line, pos);
  // a fourth term (graph name, as in N-Quads) is allowed and ignored
  if (line.charCodeAt(i) === LT) {
    if (readNode(line, i) === null) return null;
    i = skipSpace(line, pos);
  }
  if (line.charCodeAt(i) !== DOT) return null;
  i = skipSpace(line, i + 1);
  if (i < n && line.charCodeAt(i) !== HASH) return null;

  return { s, p, o };
}
