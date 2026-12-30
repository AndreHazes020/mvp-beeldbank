import { describe, expect, it } from 'vitest';
import { bboxAround, circlePolygon, distanceM, moveM, nearestOnLine, pointInPolygon, pointToLineM } from '../../src/logic/geo.ts';

const DAM: [number, number] = [4.8932, 52.3731];
/** Metres per degree of latitude on the sphere the functions use. */
const M_PER_DEGREE = (Math.PI / 180) * 6371008.8;

describe('distanceM', () => {
  it('is 0 for the same point', () => {
    expect(distanceM(DAM, DAM)).toBe(0);
  });
  it('measures a hundredth of a degree north as about 1112 m', () => {
    expect(distanceM([4.9, 52.37], [4.9, 52.38])).toBeCloseTo(0.01 * M_PER_DEGREE, 1);
    expect(distanceM([4.9, 52.37], [4.9, 52.38])).toBeGreaterThan(1111);
    expect(distanceM([4.9, 52.37], [4.9, 52.38])).toBeLessThan(1113);
  });
  it('measures a hundredth of a degree east as about 679 m in Amsterdam', () => {
    const expected = 0.01 * M_PER_DEGREE * Math.cos((52.37 * Math.PI) / 180);
    expect(distanceM([4.89, 52.37], [4.9, 52.37])).toBeCloseTo(expected, 0);
    expect(Math.round(expected)).toBe(679);
  });
  it('is the same both ways', () => {
    const other: [number, number] = [4.9003, 52.3789];
    expect(distanceM(DAM, other)).toBeCloseTo(distanceM(other, DAM), 9);
  });
});

describe('moveM', () => {
  it('moves a point by metres east and north', () => {
    const moved = moveM(DAM, 300, -400);
    expect(distanceM(DAM, moved)).toBeCloseTo(500, 0);
    expect(moved[0]).toBeGreaterThan(DAM[0]);
    expect(moved[1]).toBeLessThan(DAM[1]);
  });
});

describe('pointToLineM and nearestOnLine', () => {
  // A street of 400 m running east from the Dam.
  const street = [DAM, moveM(DAM, 200, 0), moveM(DAM, 400, 0)];

  it('measures to the line, not to its corner points', () => {
    expect(pointToLineM(moveM(DAM, 100, 40), street)).toBeCloseTo(40, 0);
    expect(pointToLineM(moveM(DAM, 310, -25), street)).toBeCloseTo(25, 0);
  });
  it('measures to the end of the line for a point past the end', () => {
    expect(pointToLineM(moveM(DAM, 430, 40), street)).toBeCloseTo(50, 0);
    expect(pointToLineM(moveM(DAM, -30, 0), street)).toBeCloseTo(30, 0);
  });
  it('gives the nearest point on the line', () => {
    const near = nearestOnLine(moveM(DAM, 100, 40), street);
    expect(distanceM(near.point, moveM(DAM, 100, 0))).toBeLessThan(0.5);
    expect(near.distanceM).toBeCloseTo(40, 0);
  });
  it('stays on the line when the point is past the end', () => {
    const near = nearestOnLine(moveM(DAM, 900, 10), street);
    expect(distanceM(near.point, street[2] as [number, number])).toBeLessThan(0.5);
  });
  it('takes a street made of several lines', () => {
    const second = [moveM(DAM, 0, 300), moveM(DAM, 400, 300)];
    expect(pointToLineM(moveM(DAM, 100, 280), [street, second])).toBeCloseTo(20, 0);
    expect(nearestOnLine(moveM(DAM, 100, 280), [street, second]).distanceM).toBeCloseTo(20, 0);
  });
  it('treats a line of one point as that point, and no line as infinitely far', () => {
    expect(pointToLineM(moveM(DAM, 30, 40), [DAM])).toBeCloseTo(50, 0);
    expect(pointToLineM(DAM, [])).toBe(Infinity);
    expect(nearestOnLine(DAM, []).distanceM).toBe(Infinity);
  });
});

describe('circlePolygon and bboxAround', () => {
  it('draws a closed ring at the radius', () => {
    const circle = circlePolygon(DAM, 150);
    expect(circle.type).toBe('Polygon');
    const ring = circle.coordinates[0];
    expect(ring.length).toBe(65);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    for (const p of ring) expect(Math.abs(distanceM(DAM, p as [number, number]) - 150)).toBeLessThan(0.5);
  });
  it('takes the number of steps', () => {
    expect(circlePolygon(DAM, 300, 12).coordinates[0].length).toBe(13);
  });
  it('gives the box around a circle', () => {
    const [w, s, e, n] = bboxAround(DAM, 150);
    expect(distanceM([w, DAM[1]], DAM)).toBeCloseTo(150, 0);
    expect(distanceM([e, DAM[1]], DAM)).toBeCloseTo(150, 0);
    expect(distanceM([DAM[0], s], DAM)).toBeCloseTo(150, 0);
    expect(distanceM([DAM[0], n], DAM)).toBeCloseTo(150, 0);
    for (const p of circlePolygon(DAM, 150).coordinates[0]) {
      expect(p[0]).toBeGreaterThanOrEqual(w - 1e-7);
      expect(p[0]).toBeLessThanOrEqual(e + 1e-7);
      expect(p[1]).toBeGreaterThanOrEqual(s - 1e-7);
      expect(p[1]).toBeLessThanOrEqual(n + 1e-7);
    }
  });
});

describe('pointInPolygon', () => {
  const square: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] };
  const withHole: GeoJSON.Polygon = { type: 'Polygon', coordinates: [square.coordinates[0], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] };
  const two: GeoJSON.MultiPolygon = { type: 'MultiPolygon', coordinates: [square.coordinates, [[[20, 0], [30, 0], [30, 10], [20, 10], [20, 0]]]] };

  it('knows inside from outside', () => {
    expect(pointInPolygon([5, 5], square)).toBe(true);
    expect(pointInPolygon([11, 5], square)).toBe(false);
    expect(pointInPolygon([-1, -1], square)).toBe(false);
  });
  it('treats a hole as outside', () => {
    expect(pointInPolygon([5, 5], withHole)).toBe(false);
    expect(pointInPolygon([2, 2], withHole)).toBe(true);
  });
  it('takes an outline of several parts', () => {
    expect(pointInPolygon([25, 5], two)).toBe(true);
    expect(pointInPolygon([15, 5], two)).toBe(false);
    expect(pointInPolygon([5, 5], two)).toBe(true);
  });
});
