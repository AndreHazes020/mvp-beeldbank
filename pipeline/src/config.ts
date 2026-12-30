import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Settings } from './schema.ts';

/** Repository root (the folder that holds settings.json). */
export const ROOT: string = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Downloads, one folder per source. Never committed. */
export const RAW: string = join(ROOT, 'data', 'raw');
/** Intermediate files. Never committed. */
export const WORK: string = join(ROOT, 'data', 'work');
/** Results. Never committed. */
export const OUT: string = join(ROOT, 'data', 'out');

/** Sent with every request. No name, e-mail address or repository address belongs in here. */
export const USER_AGENT: string = process.env.PIPELINE_USER_AGENT?.trim() || 'photo-map-prototype/0.1 (data check script)';

/**
 * Hosts that are never called. Addresses on these hosts are kept as text only.
 * lib/http.ts refuses them, and every host below them, before any network call.
 */
export const REFUSED_HOSTS: string[] = [
  'archief.amsterdam',
  'beta.archief.amsterdam',
  'images.memorix.nl',
  'beeldbank.amsterdam.nl',
  'stadsarchief.amsterdam.nl',
  'www.amsterdam.nl',
];

const DEFAULT_PAUSE_MS = 1000;

/** Pause between two requests, per family of hosts (the name itself or any host below it). */
const PAUSE_MS: [domain: string, ms: number][] = [
  ['datalegend.net', 500], // Druid: graph exports and SPARQL
  ['adamlink.nl', 1000],
  ['pdok.nl', 1000],
  ['rijksmuseum.nl', 500],
  ['micr.io', 500],
  ['wikimedia.org', 1000],
  ['wikidata.org', 2000],
];

/** Lower case, without a final dot. */
export function normaliseHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, '');
}

/** True when `host` is `domain` or a host below it. */
export function hostIsUnder(host: string, domain: string): boolean {
  const h = normaliseHost(host);
  const d = normaliseHost(domain);
  return h === d || h.endsWith('.' + d);
}

/** Milliseconds to wait between two requests to `host`. */
export function pauseMsFor(host: string): number {
  for (const [domain, ms] of PAUSE_MS) {
    if (hostIsUnder(host, domain)) return ms;
  }
  return DEFAULT_PAUSE_MS;
}

/** Checks the shape of a parsed settings file and returns only the known fields. */
export function parseSettings(value: unknown): Settings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('settings: expected an object');
  }
  const o = value as Record<string, unknown>;
  if (typeof o.name !== 'string' || o.name.trim() === '') throw new Error('settings: "name" must be a non-empty string');
  if (typeof o.archivePhotosForSale !== 'boolean') throw new Error('settings: "archivePhotosForSale" must be true or false');
  if (typeof o.archivePictures !== 'boolean') throw new Error('settings: "archivePictures" must be true or false');
  if (typeof o.contactEmail !== 'string') throw new Error('settings: "contactEmail" must be a string (it may be empty)');
  return {
    name: o.name,
    archivePhotosForSale: o.archivePhotosForSale,
    archivePictures: o.archivePictures,
    contactEmail: o.contactEmail,
  };
}

/** Reads /settings.json at the repository root. */
export function loadSettings(): Settings {
  const path = join(ROOT, 'settings.json');
  return parseSettings(JSON.parse(readFileSync(path, 'utf8')));
}
