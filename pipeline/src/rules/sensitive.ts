/**
 * Design rule 12: images that should not become wall decoration.
 *
 * An image is sensitive when its years touch 1940 to 1945, or when its title or description holds
 * a word of the list in `sensitive-words.nl.txt`. The list is a plain text file so that it can be
 * read and changed without reading code.
 *
 * One rule is not in the list, because it hangs on a year: the exhibition of 1883 (see
 * `EXHIBITION_YEAR` and `EXHIBITION_NAMED_WITH_YEAR`).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WORDS_FILE = fileURLToPath(new URL('./sensitive-words.nl.txt', import.meta.url));

/** First and last of the years that are sensitive whatever the image shows. */
export const SENSITIVE_YEARS: readonly [number, number] = [1940, 1945];

/**
 * The year of the international colonial exhibition on the grounds behind the Rijksmuseum, where
 * people from the colonies were put on show. The sources call it by two names: the colonial
 * exhibition (the word list holds those spellings) and the world exhibition of 1883
 * ("Wereldtentoonstelling"), often just "de Tentoonstelling". One rule for both: an image whose
 * years include 1883 and whose title or description has the word "tentoonstelling", also inside
 * a longer word, is sensitive.
 *
 * The rule is wider than the exhibition: an image of another exhibition whose range of years
 * happens to hold 1883 is marked too. That is the careful side.
 */
export const EXHIBITION_YEAR = 1883;
const EXHIBITION_WORD = /tentoonstelling/i;

/**
 * The same exhibition, named with its year in the text itself: "Wereldtentoonstelling van 1883",
 * "Internationale Tentoonstelling te Amsterdam in 1883", "l'exposition coloniale d'Amsterdam en
 * 1883". Such an image is sensitive whatever its own years are, and also without a date.
 *
 * This is needed for the portraits of the people who were put on show. Most are plates of a French
 * book of 1884 ("Les habitants de Suriname"), so the archive dates them 1884 and the rule on the
 * year of the image passes them by. Two more are museum photos of 1883 whose only text is the
 * French title of the album they come from. Counted on the real data: 77 images that the rule on
 * the year leaves unmarked (74 plates of the book, the 2 photos, and 1 painting of 1913 whose
 * description looks back on 1883).
 *
 * The year has to follow the word within 60 characters and before the next full stop. A society
 * "1883-1933" that holds an exhibition, or a building of 1883 named in the next sentence, is
 * left alone. On the real data 100 characters give the same 77 images and 40 give 75.
 */
const EXHIBITION_NAMED_WITH_YEAR = new RegExp(String.raw`(?:tentoonstelling|exposition)[^.]{0,60}(?<!\d)${EXHIBITION_YEAR}(?!\d)`, 'i');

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
 * True when the years of the image touch 1940 to 1945 (a range that overlaps them counts), when
 * a word of `words` occurs as a whole word in the title or the description, when the years
 * include 1883 and the title or the description has the word "tentoonstelling" (see
 * `EXHIBITION_YEAR`), or when the title or the description names the exhibition together with
 * the year 1883 (see `EXHIBITION_NAMED_WITH_YEAR`). An image without a date is not sensitive by year.
 */
export function isSensitive(
  r: { title: string; description?: string; yearFrom?: number; yearTo?: number },
  words: string[],
): boolean {
  const from = r.yearFrom ?? r.yearTo;
  const to = r.yearTo ?? r.yearFrom;
  if (from !== undefined && to !== undefined && from <= SENSITIVE_YEARS[1] && to >= SENSITIVE_YEARS[0]) return true;

  if (from !== undefined && to !== undefined && from <= EXHIBITION_YEAR && to >= EXHIBITION_YEAR) {
    if (typeof r.title === 'string' && EXHIBITION_WORD.test(r.title)) return true;
    if (typeof r.description === 'string' && EXHIBITION_WORD.test(r.description)) return true;
  }
  if (typeof r.title === 'string' && EXHIBITION_NAMED_WITH_YEAR.test(r.title)) return true;
  if (typeof r.description === 'string' && EXHIBITION_NAMED_WITH_YEAR.test(r.description)) return true;

  const matcher = matcherFor(words);
  if (!matcher) return false;
  if (typeof r.title === 'string' && matcher.test(r.title)) return true;
  return typeof r.description === 'string' && matcher.test(r.description);
}
