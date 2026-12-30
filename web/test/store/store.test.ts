import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startUrlSync } from '../../src/store/sync.ts';
import { PERIOD_MAX, PERIOD_MIN, useApp, type AppState } from '../../src/store/store.ts';

const START: Partial<AppState> = {
  lang: 'nl',
  place: null,
  period: { from: 1900, to: 1925 },
  periodFromLink: false,
  radiusM: 150,
  filters: { saleOnly: false, photosOnly: false },
  imageId: null,
  groupIds: [],
  hover: null,
  mapShown: null,
  intro: 'idle',
  touched: false,
};

beforeEach(() => {
  useApp.setState(START);
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('the store', () => {
  it('starts as the plan says', () => {
    const s = useApp.getState();
    expect(s.place).toBeNull();
    expect(s.period).toEqual({ from: 1900, to: 1925 });
    expect(s.periodFromLink).toBe(false);
    expect(s.radiusM).toBe(150);
    expect(s.filters).toEqual({ saleOnly: false, photosOnly: false });
    expect(s.imageId).toBeNull();
    expect(s.groupIds).toEqual([]);
    expect(s.hover).toBeNull();
    expect(s.mapShown).toBeNull();
    expect(s.intro).toBe('idle');
    expect(s.touched).toBe(false);
    expect(PERIOD_MIN).toBe(1550);
    expect(PERIOD_MAX).toBe(new Date().getFullYear());
  });
  it('setPlace puts the circle back to 150 m and forgets what was pointed at', () => {
    useApp.getState().setRadius(450);
    useApp.getState().setHover({ place: 3 });
    useApp.getState().setPlace({ type: 'street', slug: 'dam-900' });
    expect(useApp.getState().place).toEqual({ type: 'street', slug: 'dam-900' });
    expect(useApp.getState().radiusM).toBe(150);
    expect(useApp.getState().hover).toBeNull();
  });
  it('setPeriod keeps the period inside the bar', () => {
    useApp.getState().setPeriod({ from: 1400, to: 1425 });
    expect(useApp.getState().period).toEqual({ from: 1550, to: 1575 });
    useApp.getState().setPeriod({ from: 2500, to: 2600 });
    expect(useApp.getState().period).toEqual({ from: PERIOD_MAX - 100, to: PERIOD_MAX });
    useApp.getState().setPeriod({ from: 1688, to: 1702 });
    expect(useApp.getState().period).toEqual({ from: 1688, to: 1702 });
  });
  it('setFilters changes only what it is given', () => {
    useApp.getState().setFilters({ saleOnly: true });
    expect(useApp.getState().filters).toEqual({ saleOnly: true, photosOnly: false });
    useApp.getState().setFilters({ photosOnly: true });
    expect(useApp.getState().filters).toEqual({ saleOnly: true, photosOnly: true });
  });
  it('holds what the features tell each other', () => {
    const s = useApp.getState();
    s.openImage('saa:1');
    s.setGroupIds(['saa:1', 'saa:2']);
    s.setHover({ imageId: 'saa:2' });
    s.setMapShown('pw-1909');
    s.setIntro('playing');
    expect(useApp.getState()).toMatchObject({ imageId: 'saa:1', groupIds: ['saa:1', 'saa:2'], hover: { imageId: 'saa:2' }, mapShown: 'pw-1909', intro: 'playing' });
    s.openImage(null);
    expect(useApp.getState().imageId).toBeNull();
  });
  it('touch is for good', () => {
    useApp.getState().touch();
    expect(useApp.getState().touched).toBe(true);
    const seen = vi.fn();
    const stop = useApp.subscribe(seen);
    useApp.getState().touch();
    expect(seen).not.toHaveBeenCalled(); // a second touch changes nothing
    stop();
  });
  it('setLang remembers the choice for the next visit', () => {
    useApp.getState().setLang('en');
    expect(useApp.getState().lang).toBe('en');
    expect(window.localStorage.getItem('lang')).toBe('en');
  });
});

describe('the store and the address bar', () => {
  let stop: (() => void) | undefined;
  const address = (): string => window.location.pathname + window.location.search;

  beforeEach(() => {
    vi.useFakeTimers();
    // a visit that names its language; the tests of a first visit go back to "/" themselves
    window.history.replaceState(null, '', '/nl/');
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens a link as the sender saw it', () => {
    window.history.replaceState(null, '', '/en/?p=a~4.88417~52.37912~Lindengracht%2093~lindengracht-2516~93&t=1890-1915&i=saa:010097015134&f=s');
    stop = startUrlSync();
    expect(useApp.getState()).toMatchObject({
      lang: 'en',
      place: { type: 'address', label: 'Lindengracht 93', lon: 4.88417, lat: 52.37912, streetSlug: 'lindengracht-2516', houseNumber: '93' },
      period: { from: 1890, to: 1915 },
      periodFromLink: true,
      imageId: 'saa:010097015134',
      filters: { saleOnly: true, photosOnly: false },
    });
    expect(document.documentElement.lang).toBe('en');
  });

  it('starts a first visit in the language of the browser and writes it in the address', () => {
    window.history.replaceState(null, '', '/');
    vi.stubGlobal('navigator', { language: 'nl-NL' });
    stop = startUrlSync();
    expect(useApp.getState().lang).toBe('nl');
    expect(address()).toBe('/nl/');
    stop();
    window.history.replaceState(null, '', '/');
    vi.stubGlobal('navigator', { language: 'de-DE' });
    stop = startUrlSync();
    expect(useApp.getState().lang).toBe('en');
    expect(address()).toBe('/en/');
    expect(useApp.getState().periodFromLink).toBe(false);
  });

  it('starts in the remembered language when the address names none', () => {
    window.history.replaceState(null, '', '/');
    window.localStorage.setItem('lang', 'en');
    vi.stubGlobal('navigator', { language: 'nl-NL' });
    stop = startUrlSync();
    expect(useApp.getState().lang).toBe('en');
  });

  it('adds an entry to the history when a place or an image is chosen', () => {
    stop = startUrlSync();
    const before = window.history.length;
    useApp.getState().setPlace({ type: 'street', slug: 'dam-900' });
    expect(address()).toBe('/nl/?p=s~dam-900&t=1900-1925');
    expect(window.history.length).toBe(before + 1);
    useApp.getState().openImage('saa:1');
    expect(address()).toBe('/nl/?p=s~dam-900&t=1900-1925&i=saa:1');
    expect(window.history.length).toBe(before + 2);
  });

  it('rewrites the address in place while the period moves, once it has been still for a moment', () => {
    stop = startUrlSync();
    useApp.getState().setPlace({ type: 'street', slug: 'dam-900' });
    const before = window.history.length;
    for (let from = 1900; from >= 1800; from -= 5) useApp.getState().setPeriod({ from, to: from + 25 });
    expect(address()).toBe('/nl/?p=s~dam-900&t=1900-1925'); // not yet
    vi.advanceTimersByTime(300);
    expect(address()).toBe('/nl/?p=s~dam-900&t=1800-1825');
    expect(window.history.length).toBe(before);
    useApp.getState().setFilters({ photosOnly: true });
    vi.advanceTimersByTime(300);
    expect(address()).toBe('/nl/?p=s~dam-900&t=1800-1825&f=p');
    expect(window.history.length).toBe(before);
  });

  it('writes what was waiting before it adds the entry of a new place', () => {
    stop = startUrlSync();
    useApp.getState().setPlace({ type: 'street', slug: 'dam-900' });
    useApp.getState().setPeriod({ from: 1850, to: 1875 });
    const replace = vi.spyOn(window.history, 'replaceState');
    useApp.getState().setPlace({ type: 'area', slug: 'het-ij' });
    expect(replace).toHaveBeenCalledWith(null, '', '/nl/?p=s~dam-900&t=1850-1875');
    expect(address()).toBe('/nl/?p=r~het-ij&t=1850-1875');
    replace.mockRestore();
  });

  it('leaves the address alone for what is not in it', () => {
    stop = startUrlSync();
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    useApp.getState().setHover({ place: 1 });
    useApp.getState().setMapShown('today');
    useApp.getState().setGroupIds(['a']);
    useApp.getState().setIntro('drift');
    useApp.getState().setPeriod({ from: 1600, to: 1700 }); // the drift: not in the address before the first touch
    vi.advanceTimersByTime(1000);
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(address()).toBe('/nl/');
    push.mockRestore();
    replace.mockRestore();
  });

  it('follows Back and Forward', () => {
    stop = startUrlSync();
    useApp.getState().setPlace({ type: 'street', slug: 'dam-900' });
    // what the browser does on Back: the address changes, then the event
    window.history.replaceState(null, '', '/en/?p=h~BU0363AD03&t=1945-1970');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(useApp.getState()).toMatchObject({ lang: 'en', place: { type: 'hood', code: 'BU0363AD03' }, period: { from: 1945, to: 1970 }, imageId: null, touched: true });
    expect(address()).toBe('/en/?p=h~BU0363AD03&t=1945-1970');
  });

  it('survives a browser that refuses to rewrite the address', () => {
    stop = startUrlSync();
    const push = vi.spyOn(window.history, 'pushState').mockImplementation(() => {
      throw new DOMException('too many calls', 'SecurityError');
    });
    expect(() => useApp.getState().setPlace({ type: 'street', slug: 'dam-900' })).not.toThrow();
    expect(useApp.getState().place).toEqual({ type: 'street', slug: 'dam-900' });
    push.mockRestore();
  });
});
