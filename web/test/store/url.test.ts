import { afterEach, describe, expect, it, vi } from 'vitest';
import { firstLanguage, rememberedLanguage, rememberLanguage, stateToUrl, urlToState, type UrlState } from '../../src/store/url.ts';
import { PERIOD_MAX, type Filters, type Lang, type Place } from '../../src/store/store.ts';

const base: UrlState = {
  lang: 'nl',
  place: null,
  period: { from: 1900, to: 1925 },
  periodFromLink: false,
  filters: { saleOnly: false, photosOnly: false },
  imageId: null,
  touched: false,
};

const PLACES: Record<string, Place> = {
  'an address with street and number': { type: 'address', label: 'Lindengracht 93', lon: 4.88417, lat: 52.37912, streetSlug: 'lindengracht-2516', houseNumber: '93' },
  'an address without street and number': { type: 'address', label: 'Dam 1', lon: 4.8932, lat: 52.3731 },
  'an address with a street but no number': { type: 'address', label: 'Lindengracht', lon: 4.88417, lat: 52.37912, streetSlug: 'lindengracht-2516' },
  'an address with a number but no street': { type: 'address', label: 'Ergens 12-H', lon: 4.88417, lat: 52.37912, houseNumber: '12-H' },
  'a street': { type: 'street', slug: 'eerste-jan-steenstraat-1164' },
  'an area': { type: 'area', slug: 'het-ij' },
  'a neighbourhood': { type: 'hood', code: 'BU0363AD03' },
  'a spot': { type: 'spot', label: 'Westerkerk', lon: 4.88392, lat: 52.37451 },
  'a label with ~, & and é': { type: 'spot', label: "Café 't Mandje & Co ~ sinds 1927", lon: 4.9003, lat: 52.3744 },
  'a label with everything an address bar dislikes': { type: 'address', label: '100% + 1 = "A/B"? #2 <x> ~~ é ü €', lon: 4.9, lat: 52.37, streetSlug: 's-1', houseNumber: '1' },
};

describe('stateToUrl and urlToState', () => {
  for (const [name, place] of Object.entries(PLACES)) {
    for (const lang of ['nl', 'en'] as Lang[]) {
      it(`brings back ${name} (${lang})`, () => {
        const state: UrlState = { ...base, lang, place, period: { from: 1890, to: 1915 } };
        const url = stateToUrl(state);
        expect(url.startsWith(`/${lang}/?p=`)).toBe(true);
        const back = urlToState(url);
        expect(back.lang).toBe(lang);
        expect(back.place).toEqual(place);
        expect(back.period).toEqual({ from: 1890, to: 1915 });
        expect(back.periodFromLink).toBe(true);
        // and a second time through gives the same address
        expect(stateToUrl({ ...base, ...back } as UrlState)).toBe(url);
      });
    }
  }

  const FILTERS: [Filters, string | undefined][] = [
    [{ saleOnly: false, photosOnly: false }, undefined],
    [{ saleOnly: true, photosOnly: false }, 's'],
    [{ saleOnly: false, photosOnly: true }, 'p'],
    [{ saleOnly: true, photosOnly: true }, 'sp'],
  ];
  for (const [filters, code] of FILTERS) {
    it(`brings back the filters ${JSON.stringify(filters)}`, () => {
      const url = stateToUrl({ ...base, place: PLACES['a street'], filters });
      expect(new URL(url, 'https://x.invalid').searchParams.get('f') ?? undefined).toBe(code);
      expect(urlToState(url).filters ?? { saleOnly: false, photosOnly: false }).toEqual(filters);
    });
  }

  it('brings back the image that is open', () => {
    for (const imageId of ['saa:010097015134', 'rijksmuseum:200369714', 'commons-saa:47956930', 'adamnet-nha:5c303f5d-04c3-de97-ac8c-4ae0bb94135e', 'saa-monuments:BMAB00004000121_009', 'x:a b&c~d']) {
      const url = stateToUrl({ ...base, place: PLACES['a street'], imageId });
      expect(urlToState(url).imageId).toBe(imageId);
    }
    expect(urlToState(stateToUrl({ ...base, place: PLACES['a street'] })).imageId).toBeUndefined();
  });

  it('writes an address a person can read', () => {
    expect(stateToUrl({ ...base, place: PLACES['an address with street and number'], imageId: 'saa:010097015134', filters: { saleOnly: true, photosOnly: true } })).toBe(
      '/nl/?p=a~4.88417~52.37912~Lindengracht%2093~lindengracht-2516~93&t=1900-1925&i=saa:010097015134&f=sp',
    );
    expect(stateToUrl({ ...base, lang: 'en', place: PLACES['a street'] })).toBe('/en/?p=s~eerste-jan-steenstraat-1164&t=1900-1925');
    expect(stateToUrl({ ...base, place: PLACES['a spot'] })).toBe('/nl/?p=x~4.88392~52.37451~Westerkerk&t=1900-1925');
  });

  it('writes ~ inside a label as %7E', () => {
    const url = stateToUrl({ ...base, place: { type: 'spot', label: 'a~b', lon: 4.9, lat: 52.37 } });
    expect(url).toContain('p=x~4.9~52.37~a%7Eb&');
  });

  it('writes positions with 5 decimals', () => {
    const url = stateToUrl({ ...base, place: { type: 'spot', label: 'Hier', lon: 4.884171234, lat: 52.379119999 } });
    expect(url).toContain('p=x~4.88417~52.37912~Hier');
    expect(urlToState(url).place).toEqual({ type: 'spot', label: 'Hier', lon: 4.88417, lat: 52.37912 });
  });

  it('leaves the period out of the address until the visitor has a place or has touched something', () => {
    expect(stateToUrl(base)).toBe('/nl/');
    expect(stateToUrl({ ...base, lang: 'en' })).toBe('/en/');
    expect(stateToUrl({ ...base, touched: true })).toBe('/nl/?t=1900-1925');
    expect(stateToUrl({ ...base, periodFromLink: true, period: { from: 1600, to: 1700 } })).toBe('/nl/?t=1600-1700');
    expect(urlToState('/nl/').period).toBeUndefined();
    expect(urlToState('/nl/').periodFromLink).toBeFalsy();
  });
});

describe('urlToState on addresses that are broken or made by hand', () => {
  it('leaves the default period, and periodFromLink false, on a broken t', () => {
    for (const t of ['abc', '1900', '1900-', '-1925', '1925-1900', '1900-1900', '1900.5-1925', '19oo-1925', '1900-1925-1950', '']) {
      const state = urlToState(`/nl/?t=${t}`);
      expect(state.period, t).toBeUndefined();
      expect(state.periodFromLink, t).toBeFalsy();
    }
  });
  it('reads a good t and says the period came from the link', () => {
    expect(urlToState('/nl/?t=1900-1925')).toMatchObject({ period: { from: 1900, to: 1925 }, periodFromLink: true });
    expect(urlToState('/en/?t=1688-1702')).toMatchObject({ period: { from: 1688, to: 1702 }, periodFromLink: true });
  });
  it('moves a period outside the bar back inside', () => {
    expect(urlToState('/nl/?t=1200-1300').period).toEqual({ from: 1550, to: 1650 });
    expect(urlToState('/nl/?t=2990-3000').period).toEqual({ from: PERIOD_MAX - 10, to: PERIOD_MAX });
  });
  it('drops a place it cannot read, and never throws', () => {
    for (const p of ['', 'zz~1', 'a', 'a~x~y~label', 'a~4.9', 'a~4.9~', 'a~200~52.3~x', 'a~4.9~95~x', 's~', 's', 'r~', 'h~', 'x~4.9', 'x~~~', 'x~4.9~52.3~%E0%A4%A', 'q~4.9~52.3~x', 'a~NaN~52.3~x', 'a~Infinity~52.3~x']) {
      expect(() => urlToState(`/nl/?p=${p}&t=1900-1925`), p).not.toThrow();
      const state = urlToState(`/nl/?p=${p}&t=1900-1925`);
      expect(state.place, p).toBeUndefined();
      // the rest of the address is still read
      expect(state.period, p).toEqual({ from: 1900, to: 1925 });
    }
  });
  it('drops unknown filters and unknown parts', () => {
    expect(urlToState('/nl/?f=q').filters).toBeUndefined();
    expect(urlToState('/nl/?f=sps').filters).toBeUndefined();
    expect(urlToState('/nl/?f=ps').filters).toEqual({ saleOnly: true, photosOnly: true });
    expect(urlToState('/nl/?zzz=1&utm_source=x&t=1900-1925')).toEqual({ lang: 'nl', period: { from: 1900, to: 1925 }, periodFromLink: true });
    expect(urlToState('/nl/?i=').imageId).toBeUndefined();
    expect(urlToState('/nl/?i=%E0%A4%A').imageId).toBeUndefined();
  });
  it('reads the language from the path, and nothing from another path', () => {
    expect(urlToState('/en/').lang).toBe('en');
    expect(urlToState('/nl').lang).toBe('nl');
    expect(urlToState('/').lang).toBeUndefined();
    expect(urlToState('/de/').lang).toBeUndefined();
    expect(urlToState('/english/').lang).toBeUndefined();
    expect(urlToState('').lang).toBeUndefined();
  });
  it('reads a whole address as well as a path', () => {
    expect(urlToState('https://example.invalid/en/?p=h~BU0363AD03&t=1945-1970#top')).toEqual({ lang: 'en', place: { type: 'hood', code: 'BU0363AD03' }, period: { from: 1945, to: 1970 }, periodFromLink: true });
  });
  it('still reads a label whose %7E was turned back into ~ on the way', () => {
    expect(urlToState('/nl/?p=x~4.9~52.37~a~b').place).toEqual({ type: 'spot', label: 'a~b', lon: 4.9, lat: 52.37 });
    expect(urlToState('/nl/?p=a~4.9~52.37~a~b~slug-1~12').place).toEqual({ type: 'address', label: 'a~b', lon: 4.9, lat: 52.37, streetSlug: 'slug-1', houseNumber: '12' });
  });
  it('reads + as a space, as forms write it', () => {
    expect(urlToState('/nl/?p=x~4.9~52.37~Dam+1').place).toEqual({ type: 'spot', label: 'Dam 1', lon: 4.9, lat: 52.37 });
  });
  it('allows empty parts in an address', () => {
    expect(urlToState('/nl/?p=a~4.9~52.37~Dam%201~~').place).toEqual({ type: 'address', label: 'Dam 1', lon: 4.9, lat: 52.37 });
    expect(urlToState('/nl/?p=a~4.9~52.37~~dam-1~').place).toEqual({ type: 'address', label: '', lon: 4.9, lat: 52.37, streetSlug: 'dam-1' });
    expect(urlToState('/nl/?p=a~4.9~52.37').place).toEqual({ type: 'address', label: '', lon: 4.9, lat: 52.37 });
    expect(urlToState('/nl/?p=x~4.9~52.37').place).toEqual({ type: 'spot', label: '', lon: 4.9, lat: 52.37 });
  });
});

describe('the language of a first visit', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('follows the browser: Dutch for nl*, English otherwise', () => {
    for (const [browser, lang] of [['nl', 'nl'], ['nl-NL', 'nl'], ['nl-BE', 'nl'], ['NL-nl', 'nl'], ['en-US', 'en'], ['en', 'en'], ['de-DE', 'en'], ['fr', 'en'], ['', 'en'], ['nb-NO', 'en']] as [string, Lang][]) {
      expect(firstLanguage({ browser }), browser).toBe(lang);
    }
    expect(firstLanguage({})).toBe('en');
  });
  it('reads navigator.language when nothing is given', () => {
    vi.stubGlobal('navigator', { language: 'nl-NL' });
    expect(firstLanguage()).toBe('nl');
    vi.stubGlobal('navigator', { language: 'en-GB' });
    expect(firstLanguage()).toBe('en');
  });
  it('lets the language in the address win, then the remembered choice, then the browser', () => {
    expect(firstLanguage({ fromUrl: 'en', remembered: 'nl', browser: 'nl-NL' })).toBe('en');
    expect(firstLanguage({ remembered: 'en', browser: 'nl-NL' })).toBe('en');
    expect(firstLanguage({ remembered: 'nl', browser: 'en-US' })).toBe('nl');
  });
  it('remembers a choice', () => {
    expect(rememberedLanguage()).toBeUndefined();
    rememberLanguage('en');
    expect(rememberedLanguage()).toBe('en');
    vi.stubGlobal('navigator', { language: 'nl-NL' });
    expect(firstLanguage()).toBe('en');
    rememberLanguage('nl');
    expect(rememberedLanguage()).toBe('nl');
  });
  it('ignores a remembered value that is not a language, and a browser without storage', () => {
    window.localStorage.setItem('lang', 'de');
    expect(rememberedLanguage()).toBeUndefined();
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('no storage');
      },
      setItem: () => {
        throw new Error('no storage');
      },
    });
    expect(() => rememberLanguage('en')).not.toThrow();
    expect(rememberedLanguage()).toBeUndefined();
  });
});
