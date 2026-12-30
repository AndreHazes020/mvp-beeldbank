/**
 * Stand-in map tiles for the tests of the outline and mirror stages: a made-up map sheet (a
 * rotated rectangle of cream paper with some black ink on it) inside a rectangle of tiles that is
 * filled with black around it, as the real city maps are. Nothing here is downloaded.
 */
import sharp from 'sharp';
import type { CitySheet } from '../../src/maps/outlines.ts';

export interface World {
  /** Centre of the sheet, in pixels of tile zoom 15. */
  cx: number;
  cy: number;
  /** Half the long and the short side, in pixels of tile zoom 15. */
  halfA: number;
  halfB: number;
  /** Turn of the sheet, in degrees. */
  angle: number;
  /** The tiles the host has, as tile numbers of zoom 15 (both ends included). Outside it answers 404. */
  rect15: { x0: number; x1: number; y0: number; y1: number };
  /** Tiles ("z/x/y") the host refuses with 403. */
  forbidden?: Set<string>;
  /** What lies around the sheet. Default black. */
  fill?: 'black' | 'white' | 'transparent';
  /** Extra places with map on them (pixels of zoom 15), for specks and second sheets. */
  extra?: (px: number, py: number) => boolean;
  /** Places inside the sheet that are fill after all (pixels of zoom 15), for holes. */
  hole?: (px: number, py: number) => boolean;
}

export const PAPER: [number, number, number] = [232, 224, 200];

/** Is this spot (pixels of zoom 15) on the sheet? */
export function onSheet(world: World, px: number, py: number): boolean {
  if (world.hole?.(px, py)) return false;
  if (world.extra?.(px, py)) return true;
  const turn = (world.angle * Math.PI) / 180;
  const dx = px - world.cx;
  const dy = py - world.cy;
  const u = dx * Math.cos(turn) + dy * Math.sin(turn);
  const v = -dx * Math.sin(turn) + dy * Math.cos(turn);
  return Math.abs(u) <= world.halfA && Math.abs(v) <= world.halfB;
}

/** The four corners of the sheet, in pixels of zoom 15. */
export function sheetCorners(world: World): [number, number][] {
  const turn = (world.angle * Math.PI) / 180;
  const corner = (a: number, b: number): [number, number] => [
    world.cx + a * Math.cos(turn) - b * Math.sin(turn),
    world.cy + a * Math.sin(turn) + b * Math.cos(turn),
  ];
  return [corner(-world.halfA, -world.halfB), corner(world.halfA, -world.halfB), corner(world.halfA, world.halfB), corner(-world.halfA, world.halfB)];
}

export function tileExists(world: World, z: number, x: number, y: number): boolean {
  if (z > 15) {
    const shift = z - 15;
    const tx = x >> shift;
    const ty = y >> shift;
    return tx >= world.rect15.x0 && tx <= world.rect15.x1 && ty >= world.rect15.y0 && ty <= world.rect15.y1;
  }
  const span = 2 ** (15 - z);
  return x * span <= world.rect15.x1 && (x + 1) * span - 1 >= world.rect15.x0 && y * span <= world.rect15.y1 && (y + 1) * span - 1 >= world.rect15.y0;
}

/** The pixels of one tile, RGBA. */
export function renderTile(world: World, z: number, x: number, y: number): Uint8Array {
  const scale = 2 ** (15 - z);
  const out = new Uint8Array(256 * 256 * 4);
  const fill = world.fill ?? 'black';
  for (let j = 0; j < 256; j++) {
    for (let i = 0; i < 256; i++) {
      const px = (x * 256 + i + 0.5) * scale;
      const py = (y * 256 + j + 0.5) * scale;
      const at = (j * 256 + i) * 4;
      if (onSheet(world, px, py)) {
        // a little pure black ink on the paper, which must not be taken for fill
        const ink = (Math.floor(px) * 7 + Math.floor(py) * 13) % 23 === 0;
        out[at] = ink ? 0 : PAPER[0];
        out[at + 1] = ink ? 0 : PAPER[1];
        out[at + 2] = ink ? 0 : PAPER[2];
        out[at + 3] = 255;
      } else if (fill === 'white') {
        out[at] = out[at + 1] = out[at + 2] = out[at + 3] = 255;
      } else if (fill === 'black') {
        out[at + 3] = 255;
      }
    }
  }
  return out;
}

export interface StandIn {
  fetchImpl: typeof fetch;
  /** Every address asked for, in order. */
  calls: string[];
}

/** A host that serves the tiles of `world` for the address template of `sheet`. */
export function standInHost(world: World, sheet: CitySheet): StandIn {
  const calls: string[] = [];
  const prefix = sheet.template.slice(0, sheet.template.indexOf('{z}'));
  const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const m = /^(\d+)\/(\d+)\/(\d+)\.(png|jpeg)$/.exec(url.startsWith(prefix) ? url.slice(prefix.length) : '');
    if (!m || m[4] !== sheet.ext) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
    const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (world.forbidden?.has(`${z}/${x}/${y}`)) return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/html' } });
    if (!tileExists(world, z, x, y)) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
    const raw = sharp(Buffer.from(renderTile(world, z, x, y)), { raw: { width: 256, height: 256, channels: 4 } });
    const body = sheet.ext === 'png' ? await raw.png().toBuffer() : await raw.removeAlpha().jpeg({ quality: 90 }).toBuffer();
    return new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': sheet.ext === 'png' ? 'image/png' : 'image/jpeg' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/**
 * A sheet for tests: 600 by 360 pixels of zoom 15, turned 25 degrees, in the middle of the 4 by 4
 * tiles of zoom 15 that make up tile 13/4207/2692 (around Dam square).
 */
export function testWorld(over: Partial<World> = {}): World {
  return {
    cx: 16830 * 256,
    cy: 10770 * 256,
    halfA: 300,
    halfB: 180,
    angle: 25,
    rect15: { x0: 16828, x1: 16831, y0: 10768, y1: 10771 },
    ...over,
  };
}

export function testSheet(over: Partial<CitySheet> = {}): CitySheet {
  return {
    id: 'pw-1909',
    layer: 'standin',
    year: 1909,
    maker: 'Stand-in',
    template: 'https://images.huygens.knaw.nl/webmapper/maps/standin/{z}/{x}/{y}.png',
    ext: 'png',
    minzoom: 13,
    maxzoom: 20,
    contractBounds: [4.87, 52.36, 4.92, 52.39],
    start: { z: 13, x: [4207, 4207], y: [2692, 2692] },
    own: true,
    under: 'kadaster-1850',
    fill: { dark: 8, light: 250 },
    ...over,
  };
}

/** Distance from a point to the nearest point of a closed ring. */
export function distanceToRing(p: [number, number], ring: [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / length2));
    best = Math.min(best, Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy)));
  }
  return best;
}
