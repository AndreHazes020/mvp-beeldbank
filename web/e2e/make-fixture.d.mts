// The shapes of what make-fixture.mjs gives, for the tests that read the fixture.
import type { IndexImage } from '../../shared/index-format.ts';

export const HOME: [number, number];
export const STREETS: { id?: number; name: string; slug: string; uri: string; alt: string[]; bag?: string; since?: number; until?: number; town?: string; line: [number, number][] }[];
export const AREAS: { id: number; key: string; name: string; slug: string; lon: number; lat: number }[];
export const IMAGES: IndexImage[];
export function makeFixture(dir?: string): { dir: string; files: number; images: number; places: number };
/** The fixture in a new temporary folder, for a unit test: `read` gives the bytes of one file, `remove` deletes the folder. */
export function makeFixtureInTemp(): { dir: string; files: number; images: number; places: number; read(path: string): Uint8Array<ArrayBuffer> | undefined; remove(): void };
