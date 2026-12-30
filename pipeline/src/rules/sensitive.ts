/**
 * Design rule 12: images that should not become wall decoration.
 *
 * An image is sensitive when its years touch 1940 to 1945, or when its title or description holds
 * a word of the list in `sensitive-words.nl.txt`. The list is a plain text file so that it can be
 * read and changed without reading code.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WORDS_FILE = fileURLToPath(new URL('./sensitive-words.nl.txt', import.meta.url));

/** First and last of the years that are sensitive whatever the image shows. */
export const SENSITIVE_YEARS: readonly [number, number] = [1940, 1945];

/**
 * The words of a list file: one word or phrase per line, text after `#` is a note.
 * Trimmed, lower case, white space inside a phrase collapsed, each entry once, in file order.
 */
export function parseWordList(text: string): string[] {
  const words: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const hash = line.indexOf('#');
    const word = (hash < 0 ? line : line.slice(0, hash)).replace(/\s+/g, ' ').trim().toLowerCase();
    if (word === '' || seen.has(word)) continue;
    seen.add(word);
    words.push(word);
  }
  return words;
}

/** The sensitive words of the repository's list, in file order. */
export function loadSensitiveWords(): string[] {
  return parseWordList(readFileSync(WORDS_FILE, 'utf8'));
}

const matcherCache = new Map<string, RegExp | null>();

/**
 * One pattern for a whole list: any of the words as a whole word, capitals ignored. A word border
 * is anything that is not a letter or a digit, so "auto-ongeluk" and "razzia's" match and
 * "ongelukkig" does not. White space inside a phrase stands for any run of white space.
 */
function matcherFor(words: string[]): RegExp | null {
  const key = words.join('\n');
  const cached = matcherCache.get(key);
  if (cached !== undefined) return cached;
  const alternatives = words
    .map((w) => (typeof w === 'string' ? w.trim() : ''))
    .filter((w) => w !== '')
    .map((w) => w.split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'));
  const matcher =
    alternatives.length === 0 ? null : new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  if (matcherCache.size >= 32) matcherCache.clear();
  matcherCache.set(key, matcher);
  return matcher;
}

/**
 * True when the years of the image touch 1940 to 1945 (a range that overlaps them counts), or when
 * a word of `words` occurs as a whole word in the title or the description. An image without a
 * date is not sensitive by year.
 */
export function isSensitive(
  r: { title: string; description?: string; yearFrom?: number; yearTo?: number },
  words: string[],
): boolean {
  const from = r.yearFrom ?? r.yearTo;
  const to = r.yearTo ?? r.yearFrom;
  if (from !== undefined && to !== undefined && from <= SENSITIVE_YEARS[1] && to >= SENSITIVE_YEARS[0]) return true;

  const matcher = matcherFor(words);
  if (!matcher) return false;
  if (typeof r.title === 'string' && matcher.test(r.title)) return true;
  return typeof r.description === 'string' && matcher.test(r.description);
}
