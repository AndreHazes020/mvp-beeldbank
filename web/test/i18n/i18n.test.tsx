import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOAD_KINDS } from '../../src/data/loaders.ts';
import { formatEuro, formatNumber, languageProblems, mergeMessages, messages, t, translate, useT } from '../../src/i18n/index.ts';
import { useApp } from '../../src/store/store.ts';

afterEach(() => {
  useApp.setState({ lang: 'nl' });
  vi.restoreAllMocks();
});

describe('the translation files', () => {
  it('have every key in both languages, with the same plural forms and the same blanks', () => {
    // This is the check that fails when a key exists in one language only.
    expect(languageProblems(messages.nl, messages.en)).toEqual([]);
  });
  it('are not empty', () => {
    expect(Object.keys(messages.nl).length).toBeGreaterThan(20);
    expect(messages.nl['banner.text']).toBe('Prototype, alleen testbestellingen, niet verbonden aan het Stadsarchief Amsterdam');
    expect(messages.en['banner.text']).toBe('Prototype, test orders only, not affiliated with the Stadsarchief Amsterdam');
  });
  it('have a calm line for every kind of file that can fail to load', () => {
    for (const what of LOAD_KINDS) {
      expect(messages.nl[`missing.${what}`], what).toBeTypeOf('string');
      expect(messages.en[`missing.${what}`], what).toBeTypeOf('string');
    }
  });
});

describe('the check itself', () => {
  it('reports a key that exists in one language only', () => {
    expect(languageProblems({ a: 'A', b: 'B' }, { a: 'A' })).toEqual(['b: only in nl']);
    expect(languageProblems({ a: 'A' }, { a: 'A', c: 'C' })).toEqual(['c: only in en']);
  });
  it('reports a plural in one language that is a plain text in the other', () => {
    expect(languageProblems({ n: { one: '1', other: 'n' } }, { n: 'n' })).toEqual(['n: a plural in one language only']);
  });
  it('reports blanks that differ', () => {
    expect(languageProblems({ a: 'Hallo {name}' }, { a: 'Hello {naam}' })).toEqual(['a: blanks differ (nl: name; en: naam)']);
    expect(languageProblems({ n: { one: '{count} x', other: '{count} x' } }, { n: { one: 'one', other: '{count} x' } })).toEqual([]);
  });
  it('reports an empty text', () => {
    expect(languageProblems({ a: '' }, { a: 'A' })).toEqual(['a: empty in nl']);
  });
});

describe('mergeMessages', () => {
  it('puts the name of a feature in front of its keys and leaves the common keys as they are', () => {
    const merged = mergeMessages({ 'banner.text': 'B', sheet: { raise: 'Omhoog' } }, { search: { placeholder: 'Typ', empty: { title: 'Niets' } }, results: { count: { one: '{count} beeld', other: '{count} beelden' } } });
    expect(merged).toEqual({
      'banner.text': 'B',
      'sheet.raise': 'Omhoog',
      'search.placeholder': 'Typ',
      'search.empty.title': 'Niets',
      'results.count': { one: '{count} beeld', other: '{count} beelden' },
    });
  });
  it('throws when two files give the same key', () => {
    expect(() => mergeMessages({ 'search.placeholder': 'A' }, { search: { placeholder: 'B' } })).toThrow(/search\.placeholder/);
  });
});

describe('translate', () => {
  const dict = {
    nl: mergeMessages({ hello: 'Dag {name}', images: { one: '{count} beeld', other: '{count} beelden' }, none: { zero: 'Geen beelden', one: '{count} beeld', other: '{count} beelden' }, year: 'In {year} lag hier nog geen stad' }, {}),
    en: mergeMessages({ hello: 'Hello {name}', images: { one: '{count} image', other: '{count} images' }, none: { zero: 'No images', one: '{count} image', other: '{count} images' }, year: 'In {year} the city had not reached this place' }, {}),
  };

  it('fills in the blanks', () => {
    expect(translate('nl', 'hello', { name: 'Guus' }, dict)).toBe('Dag Guus');
    expect(translate('en', 'hello', { name: 'Guus' }, dict)).toBe('Hello Guus');
  });
  it('picks the plural form by count', () => {
    expect(translate('nl', 'images', { count: 1 }, dict)).toBe('1 beeld');
    expect(translate('nl', 'images', { count: 0 }, dict)).toBe('0 beelden');
    expect(translate('nl', 'images', { count: 23 }, dict)).toBe('23 beelden');
    expect(translate('en', 'images', { count: 1 }, dict)).toBe('1 image');
    expect(translate('en', 'images', { count: 2 }, dict)).toBe('2 images');
  });
  it('uses the form for zero when there is one', () => {
    expect(translate('nl', 'none', { count: 0 }, dict)).toBe('Geen beelden');
    expect(translate('en', 'none', { count: 0 }, dict)).toBe('No images');
  });
  it('writes large numbers the way the language does, and leaves years alone', () => {
    expect(translate('nl', 'images', { count: 12345 }, dict)).toBe('12.345 beelden');
    expect(translate('en', 'images', { count: 12345 }, dict)).toBe('12,345 images');
    expect(translate('nl', 'year', { year: 1900 }, dict)).toBe('In 1900 lag hier nog geen stad');
    expect(translate('en', 'year', { year: 1900 }, dict)).toBe('In 1900 the city had not reached this place');
  });
  it('gives the key itself for a text that does not exist, and says so loudly', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(translate('nl', 'does.not.exist', undefined, dict)).toBe('does.not.exist');
    expect(error).toHaveBeenCalledTimes(1);
  });
  it('says so loudly when a blank is not filled in', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(translate('nl', 'hello', {}, dict)).toBe('Dag {name}');
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('numbers and prices', () => {
  it('groups from five digits on', () => {
    expect(formatNumber(1900, 'nl')).toBe('1900');
    expect(formatNumber(9999, 'en')).toBe('9999');
    expect(formatNumber(263199, 'nl')).toBe('263.199');
    expect(formatNumber(263199, 'en')).toBe('263,199');
    expect(formatNumber(1.5, 'nl')).toBe('1,5');
    expect(formatNumber(1.5, 'en')).toBe('1.5');
  });
  it('writes a price as in the design: the sign, a space that does not break, the amount', () => {
    expect(formatEuro(90, 'nl')).toBe('€\u00a090');
    expect(formatEuro(90, 'en')).toBe('€\u00a090');
    expect(formatEuro(120.5, 'nl')).toBe('€\u00a0120,50');
    expect(formatEuro(120.5, 'en')).toBe('€\u00a0120.50');
  });
});

describe('t and useT', () => {
  it('t follows the language of the store', () => {
    useApp.setState({ lang: 'nl' });
    expect(t('badge.sale')).toBe('Als print te bestellen');
    useApp.setState({ lang: 'en' });
    expect(t('badge.sale')).toBe('Available as a print');
  });
  it('useT draws again when the language changes', () => {
    function Line(): React.JSX.Element {
      const tr = useT();
      return <p>{tr('count.images', { count: 2 })}</p>;
    }
    useApp.setState({ lang: 'nl' });
    render(<Line />);
    expect(screen.getByText('2 beelden')).toBeInTheDocument();
    act(() => useApp.setState({ lang: 'en' }));
    expect(screen.getByText('2 images')).toBeInTheDocument();
  });
});
