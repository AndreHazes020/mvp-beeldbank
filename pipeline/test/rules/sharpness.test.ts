import { describe, expect, it } from 'vitest';
import { MIN_PPI, SIZES_CM, passingSizes, ppiAt } from '../../src/rules/sharpness.ts';

describe('SIZES_CM', () => {
  it('lists the four sizes, smallest first', () => {
    expect(SIZES_CM).toEqual({ '20x30': [20, 30], '30x40': [30, 40], '50x70': [50, 70], '70x100': [70, 100] });
    expect(Object.keys(SIZES_CM)).toEqual(['20x30', '30x40', '50x70', '70x100']);
    expect(MIN_PPI).toBe(150);
  });
});

describe('ppiAt', () => {
  it('is 150 for 1181 x 1772 pixels at 20 x 30 cm', () => {
    expect(Math.abs(ppiAt(1181, 1772, '20x30') - 150)).toBeLessThan(0.2);
  });

  it('turns the frame with the picture', () => {
    expect(ppiAt(1772, 1181, '20x30')).toBe(ppiAt(1181, 1772, '20x30'));
    expect(ppiAt(4000, 3000, '30x40')).toBe(ppiAt(3000, 4000, '30x40'));
  });

  it('fits the picture inside the size without cropping, so the tighter side decides', () => {
    // 6000 x 1000 at 20 x 30 cm: the long side fills 30 cm, the short side stays far inside 20 cm.
    expect(ppiAt(6000, 1000, '20x30')).toBeCloseTo(6000 / (30 / 2.54), 6);
    // A square picture is limited by the short side of the frame.
    expect(ppiAt(3000, 3000, '20x30')).toBeCloseTo(3000 / (20 / 2.54), 6);
  });

  it('halves when the size doubles', () => {
    expect(ppiAt(3000, 2000, '20x30') / 2).toBeCloseTo(ppiAt(1500, 1000, '20x30'), 6);
  });

  it('is 0 for a size that is no size', () => {
    expect(ppiAt(0, 1000, '20x30')).toBe(0);
    expect(ppiAt(1000, -5, '20x30')).toBe(0);
    expect(ppiAt(Number.NaN, 1000, '20x30')).toBe(0);
    expect(ppiAt(Number.POSITIVE_INFINITY, 1000, '20x30')).toBe(0);
  });
});

describe('passingSizes', () => {
  it('gives the sizes of the plan', () => {
    expect(passingSizes(1772, 2362)).toEqual(['20x30', '30x40']);
    expect(passingSizes(6000, 1000)).toContain('20x30');
    expect(passingSizes(undefined, 500)).toEqual([]);
  });

  it('passes each size from the pixel sizes the data contracts count with', () => {
    expect(passingSizes(1181, 1772)).toEqual(['20x30']);
    expect(passingSizes(2953, 4134)).toEqual(['20x30', '30x40', '50x70']);
    expect(passingSizes(4134, 5906)).toEqual(['20x30', '30x40', '50x70', '70x100']);
    expect(passingSizes(5906, 4134)).toEqual(['20x30', '30x40', '50x70', '70x100']);
    expect(passingSizes(5000, 4000)).toEqual(['20x30', '30x40', '50x70']);
  });

  it('passes nothing just below the smallest size', () => {
    expect(passingSizes(1181, 1771)).toEqual([]);
    expect(passingSizes(640, 480)).toEqual([]);
  });

  it('passes nothing when width or height is missing or no number', () => {
    expect(passingSizes(undefined, undefined)).toEqual([]);
    expect(passingSizes(2000, undefined)).toEqual([]);
    expect(passingSizes(0, 3000)).toEqual([]);
    expect(passingSizes(-2000, 3000)).toEqual([]);
    expect(passingSizes(Number.NaN, 3000)).toEqual([]);
    expect(passingSizes(Number.POSITIVE_INFINITY, 3000)).toEqual([]);
  });

  it('agrees with ppiAt at the limit of 150', () => {
    for (const [w, h] of [[1181, 1772], [1180, 1772], [1772, 2362], [1771, 2362], [2953, 4134], [2952, 4133]] as const) {
      const sizes = passingSizes(w, h);
      for (const size of Object.keys(SIZES_CM) as (keyof typeof SIZES_CM)[]) {
        expect(sizes.includes(size)).toBe(ppiAt(w, h, size) >= MIN_PPI);
      }
    }
  });
});
