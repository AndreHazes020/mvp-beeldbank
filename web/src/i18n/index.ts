/**
 * Every text a visitor reads comes from the translation files (design rule 27):
 *
 *   src/i18n/common.nl.json, common.en.json            words several features share; keys as written
 *   src/features/<name>/messages.nl.json, .en.json     the texts of one feature; its keys get
 *                                                      `<name>.` in front, so `placeholder` in the
 *                                                      search feature is `search.placeholder`
 *
 * A file is a flat or nested object of texts; nested keys are joined with dots. A text can hold
 * blanks (`{name}`). A plural is an object with the forms `one` and `other` (and `zero`, when
 * nothing needs its own wording); the form is picked by the blank `count`.
 *
 *   t('search.placeholder')                      in the language of the store
 *   t('count.images', { count: 23 })             "23 beelden" / "23 images"
 *   const t = useT()                             inside a component: draws again when the language changes
 *
 * A number in a blank is written the way the language does ("12.345" / "12,345"); numbers of
 * four digits are left alone, so a year is never "1.900". A key that does not exist comes back
 * as the key itself, with an error on the console. `test/i18n/` fails when a key exists in one
 * language only.
 */
import { useCallback } from 'react';
import { useApp } from '../store/store.ts';
import type { Lang } from '../store/types.ts';
import commonEn from './common.en.json';
import commonNl from './common.nl.json';

export type Vars = Record<string, string | number>;
/** The forms of a plural. `zero` is optional: without it, zero takes the form the language gives it. */
export type Plural = { zero?: string; one: string; other: string };
export type Message = string | Plural;
export type Messages = Record<string, Message>;
/** A translation file as written: texts, plurals, and groups of them. */
export type MessageFile = { [key: string]: string | MessageFile };

const PLURAL_FORMS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

function isPlural(value: MessageFile): boolean {
  const keys = Object.keys(value);
  return keys.length > 0 && 'other' in value && keys.every((k) => PLURAL_FORMS.has(k) && typeof value[k] === 'string');
}

function flatten(file: MessageFile, prefix: string, into: Messages, where: string): void {
  for (const [key, value] of Object.entries(file)) {
    const full = prefix === '' ? key : `${prefix}.${key}`;
    if (typeof value === 'string' || isPlural(value)) {
      if (full in into) throw new Error(`translation key "${full}" is given twice (the second time in ${where})`);
      into[full] = value as Message;
    } else {
      flatten(value, full, into, where);
    }
  }
}

/** One list of texts from the common file and the files of the features (`{ <feature name>: its file }`). */
export function mergeMessages(common: MessageFile, features: Record<string, MessageFile>): Messages {
  const merged: Messages = {};
  flatten(common, '', merged, 'the common file');
  for (const [name, file] of Object.entries(features)) flatten(file, name, merged, `the feature ${name}`);
  return merged;
}

/** `{ search: <file>, ... }` from the files Vite found under `src/features/`. */
function byFeature(found: Record<string, unknown>): Record<string, MessageFile> {
  const features: Record<string, MessageFile> = {};
  for (const [path, file] of Object.entries(found)) {
    const name = /\/features\/([^/]+)\/messages\.[a-z]+\.json$/.exec(path)?.[1];
    if (name !== undefined) features[name] = file as MessageFile;
  }
  return features;
}

/** Every text of the app, per language, by its full key. */
export const messages: Record<Lang, Messages> = {
  nl: mergeMessages(commonNl, byFeature(import.meta.glob('../features/*/messages.nl.json', { eager: true, import: 'default' }))),
  en: mergeMessages(commonEn, byFeature(import.meta.glob('../features/*/messages.en.json', { eager: true, import: 'default' }))),
};

function blanksOf(message: Message): string {
  const texts = typeof message === 'string' ? [message] : Object.values(message);
  const names = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(/\{(\w+)\}/g)) names.add(match[1]);
  return [...names].sort().join(', ');
}

/**
 * What is wrong between the two languages: a key in one only, a plural in one only, different
 * blanks, an empty text. An empty list means the files agree.
 */
export function languageProblems(nl: Messages, en: Messages): string[] {
  const problems: string[] = [];
  for (const key of [...new Set([...Object.keys(nl), ...Object.keys(en)])].sort()) {
    const a = nl[key];
    const b = en[key];
    if (a === undefined || b === undefined) {
      problems.push(`${key}: only in ${a === undefined ? 'en' : 'nl'}`);
      continue;
    }
    if ((typeof a === 'string') !== (typeof b === 'string')) {
      problems.push(`${key}: a plural in one language only`);
      continue;
    }
    for (const [lang, message] of [['nl', a], ['en', b]] as [Lang, Message][]) {
      const texts = typeof message === 'string' ? [message] : Object.values(message);
      if (texts.some((text) => text.trim() === '')) problems.push(`${key}: empty in ${lang}`);
    }
    if (blanksOf(a) !== blanksOf(b)) problems.push(`${key}: blanks differ (nl: ${blanksOf(a)}; en: ${blanksOf(b)})`);
  }
  return problems;
}

const LOCALE: Record<Lang, string> = { nl: 'nl-NL', en: 'en-GB' };
const numberFormats = new Map<Lang, Intl.NumberFormat>();
const pluralRules = new Map<Lang, Intl.PluralRules>();

/** A number as the language writes it. Four digits stay together (a year is never "1.900"); from five digits on they are grouped. */
export function formatNumber(n: number, lang: Lang): string {
  let format = numberFormats.get(lang);
  if (format === undefined) {
    format = new Intl.NumberFormat(LOCALE[lang], { useGrouping: 'min2', maximumFractionDigits: 2 });
    numberFormats.set(lang, format);
  }
  return format.format(n);
}

/** A price in euros as the design writes it: "€ 90" in both languages; cents only when there are any. */
export function formatEuro(amount: number, lang: Lang): string {
  const whole = Number.isInteger(amount);
  const text = new Intl.NumberFormat(LOCALE[lang], { useGrouping: 'min2', minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(amount);
  return `€\u00a0${text}`;
}

/**
 * The text for `key` in `lang`, with the blanks filled in from `vars`. A plural takes the form
 * that fits `vars.count`. `dict` is only given by tests.
 */
export function translate(lang: Lang, key: string, vars?: Vars, dict: Record<Lang, Messages> = messages): string {
  const message = dict[lang][key];
  if (message === undefined) {
    console.error(`translation missing: "${key}" (${lang})`);
    return key;
  }
  let text: string;
  if (typeof message === 'string') {
    text = message;
  } else {
    const count = typeof vars?.count === 'number' ? vars.count : Number(vars?.count ?? Number.NaN);
    if (count === 0 && message.zero !== undefined) {
      text = message.zero;
    } else {
      let rules = pluralRules.get(lang);
      if (rules === undefined) {
        rules = new Intl.PluralRules(LOCALE[lang]);
        pluralRules.set(lang, rules);
      }
      text = Number.isFinite(count) && rules.select(count) === 'one' ? message.one : message.other;
    }
  }
  return text.replace(/\{(\w+)\}/g, (blank, name: string) => {
    const value = vars?.[name];
    if (value === undefined) {
      console.error(`translation "${key}" (${lang}): nothing given for {${name}}`);
      return blank;
    }
    return typeof value === 'number' ? formatNumber(value, lang) : value;
  });
}

/** The text for `key` in the language the visitor reads now. Outside a component; inside one use `useT`. */
export function t(key: string, vars?: Vars): string {
  return translate(useApp.getState().lang, key, vars);
}

/** `t` for a component: the component draws again when the language changes. */
export function useT(): (key: string, vars?: Vars) => string {
  const lang = useApp((s) => s.lang);
  return useCallback((key: string, vars?: Vars) => translate(lang, key, vars), [lang]);
}
