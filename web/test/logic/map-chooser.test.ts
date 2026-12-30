import { describe, expect, it } from 'vitest';
import type { MapEntry } from '../../../shared/maps-config.ts';
import { chooseMap, layersFor, shownAt, tileZoomAt } from '../../src/logic/map-chooser.ts';
import { handMaps } from './hand-maps.ts';

const maps = handMaps();
const byId = (id: MapEntry['id'], list: MapEntry[] = maps): MapEntry => list.find((m) => m.id === id)!;
const endingIn = (to: number, list: MapEntry[] = maps): MapEntry['id'] => chooseMap(list, { from: to - 25, to }).id;

describe('chooseMap (rule 15)', () => {
  it('takes the newest map dated at or before the end of the period', () => {
    const expected: [number, MapEntry['id']][] = [
      [1600, 'berckenrode-1625'],
      [1625, 'berckenrode-1625'],
      [1700, 'berckenrode-1625'],
      [1730, 'debroen-1724'],
      [1849, 'kadaster-1815'],
      [1850, 'kadaster-1850'],
      [1900, 'loman-1876'],
      [1925, 'pw-1909'],
      [1950, 'pw-1943'],
      [1970, 'kadaster-1965'],
      [1990, 'pw-1985'],
      [1999, 'pw-1985'],
      [2000, 'today'],
      [2026, 'today'],
    ];
    for (const [to, id] of expected) expect(endingIn(to), `a period ending in ${to}`).toBe(id);
  });
  it('takes the oldest map for a period before every map', () => {
    expect(chooseMap(maps, { from: 1550, to: 1575 }).id).toBe('berckenrode-1625');
  });
  it('skips a map that is not ok', () => {
    const without1909 = maps.map((m) => (m.id === 'pw-1909' ? { ...m, ok: false, reason: 'no tiles' } : m));
    expect(endingIn(1925, without1909)).toBe('loman-1876');
    const without1625 = maps.map((m) => (m.id === 'berckenrode-1625' ? { ...m, ok: false } : m));
    expect(endingIn(1600, without1625)).toBe('debroen-1724');
    expect(endingIn(1700, without1625)).toBe('debroen-1724');
  });
  it('does not depend on the order of the list', () => {
    expect(endingIn(1925, [...maps].reverse())).toBe('pw-1909');
    expect(endingIn(1600, [...maps].reverse())).toBe('berckenrode-1625');
  });
  it("gives today's map when the list is empty or nothing in it is ok", () => {
    expect(chooseMap([], { from: 1900, to: 1925 }).id).toBe('today');
    expect(chooseMap(maps.map((m) => ({ ...m, ok: false })), { from: 1900, to: 1925 }).id).toBe('today');
    expect(chooseMap([], { from: 1900, to: 1925 }).name.nl).toBe('kaart van nu');
  });
});

describe('layersFor (rule 16)', () => {
  it("puts today's map at the bottom, then the map under the sheet, then the city map", () => {
    expect(layersFor(byId('pw-1909'), maps)).toEqual(['today', 'kadaster-1850', 'pw-1909']);
    expect(layersFor(byId('berckenrode-1625'), maps)).toEqual(['today', 'kadaster-1815', 'berckenrode-1625']);
    expect(layersFor(byId('pw-1985'), maps)).toEqual(['today', 'kadaster-1965', 'pw-1985']);
  });
  it('gives a Kadaster map only today under it', () => {
    expect(layersFor(byId('kadaster-1850'), maps)).toEqual(['today', 'kadaster-1850']);
  });
  it("gives today's map alone", () => {
    expect(layersFor(byId('today'), maps)).toEqual(['today']);
  });
  it('leaves out an under map that is missing or not ok', () => {
    const without1850 = maps.map((m) => (m.id === 'kadaster-1850' ? { ...m, ok: false } : m));
    expect(layersFor(byId('pw-1909'), without1850)).toEqual(['today', 'pw-1909']);
    expect(layersFor(byId('pw-1909'), maps.filter((m) => m.id !== 'kadaster-1850'))).toEqual(['today', 'pw-1909']);
  });
});

describe('shownAt: what is really on screen at a zoom', () => {
  it('asks old-map tiles one zoom deeper than the map zoom, rounded', () => {
    expect(tileZoomAt(10)).toBe(11);
    expect(tileZoomAt(10.49)).toBe(11);
    expect(tileZoomAt(10.5)).toBe(12);
    expect(tileZoomAt(16.5)).toBe(18);
  });
  it('gives the map itself from its lowest zoom on', () => {
    expect(shownAt(byId('pw-1943'), maps, 11).id).toBe('pw-1943');
    expect(shownAt(byId('pw-1943'), maps, 10.5).id).toBe('pw-1943');
    expect(shownAt(byId('pw-1943'), maps, 16).id).toBe('pw-1943');
  });
  it('gives the map under a live city map below its lowest zoom', () => {
    // the 1943 map has tiles from zoom 12: at map zoom 10 the browser asks for zoom 11, so the 1850 map shows
    expect(shownAt(byId('pw-1943'), maps, 10).id).toBe('kadaster-1850');
    expect(shownAt(byId('pw-1985'), maps, 10.2).id).toBe('kadaster-1965');
  });
  it("gives today's map when the map under it does not reach that far out either", () => {
    expect(shownAt(byId('pw-1943'), maps, 8).id).toBe('today');
    expect(shownAt(byId('kadaster-1815'), maps, 8).id).toBe('today');
  });
  it('keeps a map past its highest zoom (the browser enlarges the last tiles)', () => {
    expect(shownAt(byId('kadaster-1850'), maps, 18).id).toBe('kadaster-1850');
  });
  it("skips an under map that is not ok, and keeps today's map as it is", () => {
    const without1850 = maps.map((m) => (m.id === 'kadaster-1850' ? { ...m, ok: false } : m));
    expect(shownAt(byId('pw-1943'), without1850, 10).id).toBe('today');
    expect(shownAt(byId('today'), maps, 3).id).toBe('today');
  });
});
