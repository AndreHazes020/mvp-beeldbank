import { describe, expect, it } from 'vitest';
import { sampleN, seededRandom } from '../../src/lib/rng.ts';

describe('seededRandom', () => {
  it('gives the same series for the same seed', () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    const seriesA = Array.from({ length: 20 }, () => a());
    const seriesB = Array.from({ length: 20 }, () => b());
    expect(seriesA).toEqual(seriesB);
  });

  it('gives another series for another seed', () => {
    const a = seededRandom(7);
    const b = seededRandom(8);
    expect(Array.from({ length: 5 }, () => a())).not.toEqual(Array.from({ length: 5 }, () => b()));
  });

  it('stays inside [0, 1) and is not constant', () => {
    const r = seededRandom(2026);
    const values = Array.from({ length: 1000 }, () => r());
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThan(1);
    expect(new Set(values).size).toBeGreaterThan(990);
    const mean = values.reduce((s, v) => s + v, 0) / values.length;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });
});

describe('sampleN', () => {
  const items = Array.from({ length: 100 }, (_, i) => `item-${i}`);

  it('is the same on two calls and has 10 distinct items', () => {
    const first = sampleN(items, 10, 42);
    const second = sampleN(items, 10, 42);
    expect(first).toEqual(second);
    expect(first).toHaveLength(10);
    expect(new Set(first).size).toBe(10);
    for (const item of first) expect(items).toContain(item);
  });

  it('differs for another seed', () => {
    expect(sampleN(items, 10, 42)).not.toEqual(sampleN(items, 10, 43));
  });

  it('does not change the input', () => {
    const copy = [...items];
    sampleN(items, 10, 42);
    expect(items).toEqual(copy);
  });

  it('returns every item once when asked for more than there are', () => {
    const all = sampleN(items, 500, 1);
    expect(all).toHaveLength(100);
    expect(new Set(all).size).toBe(100);
  });

  it('returns nothing for n of 0 or an empty list', () => {
    expect(sampleN(items, 0, 1)).toEqual([]);
    expect(sampleN([], 5, 1)).toEqual([]);
  });
});
