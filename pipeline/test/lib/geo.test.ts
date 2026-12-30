import { describe, expect, it } from 'vitest';
import {
  centroid,
  distanceM,
  lineMidpoint,
  lonLatToTile,
  nearestPointOnLine,
  parseWkt,
  pointInPolygon,
  rdToWgs84,
  spreadM,
} from '../../src/lib/geo.ts';

describe('distanceM', () => {
  it('measures the two positions of Keizersgracht 467 about two metres apart', () => {
    const d = distanceM(4.887068, 52.365945, 4.887054, 52.365928);
    expect(d).toBeGreaterThan(1.5);
    expect(d).toBeLessThan(2.5);
  });

  it('is zero for the same point and the same in both directions', () => {
    expect(distanceM(4.9, 52.37, 4.9, 52.37)).toBe(0);
    expect(distanceM(4.88, 52.36, 4.9, 52.38)).toBeCloseTo(distanceM(4.9, 52.38, 4.88, 52.36), 6);
  });

  it('gives about 111.2 km for one degree of latitude', () => {
    expect(distanceM(4.9, 52, 4.9, 53)).toBeGreaterThan(111_000);
    expect(distanceM(4.9, 52, 4.9, 53)).toBeLessThan(111_400);
  });
});

describe('rdToWgs84', () => {
  it('converts the first address point of the 2023 list to within 2 m', () => {
    const [lon, lat] = rdToWgs84(121964.34, 487746.73);
    expect(distanceM(lon, lat, 4.9020591, 52.3765939)).toBeLessThan(2);
  });

  it('puts the origin of the grid at the Amersfoort tower', () => {
    const [lon, lat] = rdToWgs84(155000, 463000);
    expect(distanceM(lon, lat, 5.38720621, 52.15517440)).toBeLessThan(2);
  });
});

describe('centroid and spreadM', () => {
  it('spread of one point is 0', () => {
    expect(spreadM([[4.887, 52.366]])).toBe(0);
  });

  it('spread of no point is 0', () => {
    expect(spreadM([])).toBe(0);
  });

  it('centroid is the mean position', () => {
    const [lon, lat] = centroid([[4.88, 52.36], [4.9, 52.38]]);
    expect(lon).toBeCloseTo(4.89, 9);
    expect(lat).toBeCloseTo(52.37, 9);
  });

  it('centroid of nothing is an error', () => {
    expect(() => centroid([])).toThrow();
  });

  it('spread is the largest distance from the centroid', () => {
    const points: [number, number][] = [[4.88, 52.36], [4.88, 52.36], [4.88, 52.369]];
    const c = centroid(points);
    const expected = distanceM(c[0], c[1], 4.88, 52.369);
    expect(spreadM(points)).toBeCloseTo(expected, 6);
    expect(spreadM(points)).toBeGreaterThan(600);
    expect(spreadM(points)).toBeLessThan(700);
  });
});

describe('nearestPointOnLine', () => {
  const line: [number, number][] = [[4.88, 52.36], [4.89, 52.36]];

  it('projects a point beside the line onto it', () => {
    const r = nearestPointOnLine(line, [4.885, 52.361]);
    expect(r.point[0]).toBeCloseTo(4.885, 5);
    expect(r.point[1]).toBeCloseTo(52.36, 5);
    expect(r.distanceM).toBeGreaterThan(110);
    expect(r.distanceM).toBeLessThan(112.5);
  });

  it('stops at the end of the line', () => {
    const r = nearestPointOnLine(line, [4.895, 52.36]);
    expect(r.point).toEqual([4.89, 52.36]);
    expect(r.distanceM).toBeGreaterThan(335);
    expect(r.distanceM).toBeLessThan(345);
  });

  it('picks the nearest of several segments', () => {
    const bent: [number, number][] = [[4.88, 52.36], [4.89, 52.36], [4.89, 52.37]];
    const r = nearestPointOnLine(bent, [4.891, 52.368]);
    expect(r.point[0]).toBeCloseTo(4.89, 5);
    expect(r.point[1]).toBeCloseTo(52.368, 5);
  });

  it('handles a line of one point', () => {
    const r = nearestPointOnLine([[4.88, 52.36]], [4.88, 52.361]);
    expect(r.point).toEqual([4.88, 52.36]);
    expect(r.distanceM).toBeGreaterThan(110);
  });

  it('refuses an empty line', () => {
    expect(() => nearestPointOnLine([], [4.88, 52.36])).toThrow();
  });
});

describe('lineMidpoint', () => {
  it('is half way along the line, measured in length, not in points', () => {
    const [lon, lat] = lineMidpoint([[[4.88, 52.36], [4.881, 52.36], [4.89, 52.36]]]);
    expect(lon).toBeCloseTo(4.885, 5);
    expect(lat).toBeCloseTo(52.36, 6);
  });

  it('uses the longest part', () => {
    const short: [number, number][] = [[4.95, 52.4], [4.9501, 52.4]];
    const long: [number, number][] = [[4.88, 52.36], [4.89, 52.36]];
    const [lon, lat] = lineMidpoint([short, long]);
    expect(lon).toBeCloseTo(4.885, 5);
    expect(lat).toBeCloseTo(52.36, 6);
  });

  it('lies on the line', () => {
    const bent: [number, number][] = [[4.88, 52.36], [4.89, 52.36], [4.89, 52.37]];
    const mid = lineMidpoint([bent]);
    expect(nearestPointOnLine(bent, mid).distanceM).toBeLessThan(0.5);
  });

  it('gives the point itself for a part of one point', () => {
    expect(lineMidpoint([[[4.88, 52.36]]])).toEqual([4.88, 52.36]);
  });

  it('refuses when there is no point at all', () => {
    expect(() => lineMidpoint([])).toThrow();
    expect(() => lineMidpoint([[]])).toThrow();
  });
});

describe('pointInPolygon', () => {
  const outer: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const hole: [number, number][] = [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]];

  it('is true inside', () => {
    expect(pointInPolygon([2, 2], [outer, hole])).toBe(true);
    expect(pointInPolygon([5, 5], [outer])).toBe(true);
  });

  it('is false in a hole', () => {
    expect(pointInPolygon([5, 5], [outer, hole])).toBe(false);
  });

  it('is false outside', () => {
    expect(pointInPolygon([11, 5], [outer, hole])).toBe(false);
    expect(pointInPolygon([-1, -1], [outer])).toBe(false);
  });

  it('works for a ring that does not repeat its first point', () => {
    expect(pointInPolygon([2, 2], [[[0, 0], [10, 0], [10, 10], [0, 10]]])).toBe(true);
  });

  it('is false for no rings', () => {
    expect(pointInPolygon([2, 2], [])).toBe(false);
  });
});

describe('parseWkt', () => {
  it('parses the address point form', () => {
    expect(parseWkt('Point (4.887426576626597 52.36696016863356)')).toEqual({
      type: 'Point',
      coordinates: [4.887426576626597, 52.36696016863356],
    });
  });

  it('parses the street form', () => {
    expect(parseWkt('MULTILINESTRING((4.88 52.36,4.89 52.37))')).toEqual({
      type: 'MultiLineString',
      coordinates: [[[4.88, 52.36], [4.89, 52.37]]],
    });
  });

  it('parses the other shapes in use', () => {
    expect(parseWkt('POINT(4.9020591 52.3765939)')).toEqual({ type: 'Point', coordinates: [4.9020591, 52.3765939] });
    expect(parseWkt('LINESTRING(4.88 52.36, 4.89 52.37, 4.9 52.38)')).toEqual({
      type: 'LineString',
      coordinates: [[4.88, 52.36], [4.89, 52.37], [4.9, 52.38]],
    });
    expect(parseWkt('MULTILINESTRING((1 2,3 4),(5 6,7 8))')).toEqual({
      type: 'MultiLineString',
      coordinates: [[[1, 2], [3, 4]], [[5, 6], [7, 8]]],
    });
    expect(parseWkt('POLYGON((0 0,10 0,10 10,0 0),(4 4,6 4,6 6,4 4))')).toEqual({
      type: 'Polygon',
      coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 4]]],
    });
    expect(parseWkt('MULTIPOLYGON(((0 0,1 0,1 1,0 0)),((5 5,6 5,6 6,5 5),(5.2 5.2,5.4 5.2,5.4 5.4,5.2 5.2)))')).toEqual({
      type: 'MultiPolygon',
      coordinates: [
        [[[0, 0], [1, 0], [1, 1], [0, 0]]],
        [[[5, 5], [6, 5], [6, 6], [5, 5]], [[5.2, 5.2], [5.4, 5.2], [5.4, 5.4], [5.2, 5.2]]],
      ],
    });
  });

  it('reads grid coordinates, negative numbers and exponents, and drops a third number', () => {
    expect(parseWkt('Point (121964.34028695408778731 487746.73316350969253108)').coordinates).toEqual([
      121964.34028695408778731, 487746.73316350969253108,
    ]);
    expect(parseWkt('POINT (-1.5e-3 2E2)').coordinates).toEqual([-0.0015, 200]);
    expect(parseWkt('POINT Z (4.9 52.3 12)').coordinates).toEqual([4.9, 52.3]);
  });

  it('skips a reference-system prefix', () => {
    expect(parseWkt('<http://www.opengis.net/def/crs/OGC/1.3/CRS84> POINT(4.9 52.3)').coordinates).toEqual([4.9, 52.3]);
    expect(parseWkt('SRID=4326;POINT(4.9 52.3)').coordinates).toEqual([4.9, 52.3]);
  });

  it('refuses text that is not a shape', () => {
    expect(() => parseWkt('')).toThrow();
    expect(() => parseWkt('CIRCLE(1 2 3)')).toThrow();
    expect(() => parseWkt('POINT(4.9)')).toThrow();
    expect(() => parseWkt('POINT(a b)')).toThrow();
    expect(() => parseWkt('LINESTRING(1 2, 3 4')).toThrow();
    expect(() => parseWkt('POINT EMPTY')).toThrow();
  });
});

describe('lonLatToTile', () => {
  it('finds the tiles of Dam square', () => {
    expect(lonLatToTile(4.8932, 52.3731, 12)).toEqual({ x: 2103, y: 1346 });
    expect(lonLatToTile(4.8932, 52.3731, 14)).toEqual({ x: 8414, y: 5384 });
    expect(lonLatToTile(4.8932, 52.3731, 16)).toEqual({ x: 33658, y: 21536 });
  });

  it('has one tile at zoom 0 and stays inside the grid at the edges', () => {
    expect(lonLatToTile(4.9, 52.37, 0)).toEqual({ x: 0, y: 0 });
    expect(lonLatToTile(180, -89.9, 2)).toEqual({ x: 3, y: 3 });
    expect(lonLatToTile(-180, 89.9, 2)).toEqual({ x: 0, y: 0 });
  });

  it('a child tile is inside its parent', () => {
    const parent = lonLatToTile(4.8932, 52.3731, 14);
    const child = lonLatToTile(4.8932, 52.3731, 15);
    expect(Math.floor(child.x / 2)).toBe(parent.x);
    expect(Math.floor(child.y / 2)).toBe(parent.y);
  });
});
