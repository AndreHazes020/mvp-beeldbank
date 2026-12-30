import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OUT, RAW, REFUSED_HOSTS, ROOT, WORK, loadSettings, parseSettings, pauseMsFor } from '../src/config.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('paths', () => {
  it('ROOT is the repository root', () => {
    expect(isAbsolute(ROOT)).toBe(true);
    expect(existsSync(join(ROOT, 'settings.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).workspaces).toEqual(['pipeline', 'web']);
  });

  it('the data folders are absolute and inside data/', () => {
    expect(RAW).toBe(join(ROOT, 'data', 'raw'));
    expect(WORK).toBe(join(ROOT, 'data', 'work'));
    expect(OUT).toBe(join(ROOT, 'data', 'out'));
  });
});

describe('USER_AGENT', () => {
  const DEFAULT = 'photo-map-prototype/0.1 (data check script)';

  it('is the fixed text when the variable is not set', async () => {
    vi.stubEnv('PIPELINE_USER_AGENT', undefined as unknown as string);
    vi.resetModules();
    expect((await import('../src/config.ts')).USER_AGENT).toBe(DEFAULT);
  });

  it('can be replaced by PIPELINE_USER_AGENT', async () => {
    vi.stubEnv('PIPELINE_USER_AGENT', 'other-agent/2.0');
    vi.resetModules();
    expect((await import('../src/config.ts')).USER_AGENT).toBe('other-agent/2.0');
  });

  it('falls back to the fixed text when the variable is empty', async () => {
    vi.stubEnv('PIPELINE_USER_AGENT', '  ');
    vi.resetModules();
    expect((await import('../src/config.ts')).USER_AGENT).toBe(DEFAULT);
  });
});

describe('REFUSED_HOSTS', () => {
  it('holds the six hosts', () => {
    expect(REFUSED_HOSTS).toHaveLength(6);
    for (const h of [
      'archief.amsterdam',
      'beta.archief.amsterdam',
      'images.memorix.nl',
      'beeldbank.amsterdam.nl',
      'stadsarchief.amsterdam.nl',
      'www.amsterdam.nl',
    ]) {
      expect(REFUSED_HOSTS).toContain(h);
    }
  });
});

describe('pauseMsFor', () => {
  it.each([
    ['api.druid.datalegend.net', 500],
    ['druid.datalegend.net', 500],
    ['adamlink.nl', 1000],
    ['www.adamlink.nl', 1000],
    ['api.pdok.nl', 1000],
    ['service.pdok.nl', 1000],
    ['data.rijksmuseum.nl', 500],
    ['www.rijksmuseum.nl', 500],
    ['iiif.micr.io', 500],
    ['commons.wikimedia.org', 1000],
    ['upload.wikimedia.org', 1000],
    ['query.wikidata.org', 2000],
    ['www.wikidata.org', 2000],
    ['images.huygens.knaw.nl', 1000],
    ['tiles.openfreemap.org', 1000],
    ['example.org', 1000],
  ])('%s pauses %i ms', (host, ms) => {
    expect(pauseMsFor(host)).toBe(ms);
  });

  it('ignores upper case and a final dot', () => {
    expect(pauseMsFor('Query.Wikidata.ORG')).toBe(2000);
    expect(pauseMsFor('iiif.micr.io.')).toBe(500);
  });

  it('does not take a look-alike for the real host', () => {
    expect(pauseMsFor('notmicr.io')).toBe(1000);
    expect(pauseMsFor('micr.io.example.org')).toBe(1000);
    expect(pauseMsFor('fakewikidata.org')).toBe(1000);
  });
});

describe('settings', () => {
  it('loadSettings reads settings.json', () => {
    const s = loadSettings();
    expect(s).toEqual({ name: 'Working title', archivePhotosForSale: true, archivePictures: false, contactEmail: '' });
  });

  it('parseSettings keeps only the four known fields', () => {
    expect(
      parseSettings({ name: 'X', archivePhotosForSale: false, archivePictures: true, contactEmail: 'a@example.org', extra: 1 }),
    ).toEqual({ name: 'X', archivePhotosForSale: false, archivePictures: true, contactEmail: 'a@example.org' });
  });

  it('parseSettings refuses a missing or wrongly typed field', () => {
    const good = { name: 'X', archivePhotosForSale: true, archivePictures: false, contactEmail: '' };
    expect(() => parseSettings({ ...good, name: undefined })).toThrow(/name/);
    expect(() => parseSettings({ ...good, name: '' })).toThrow(/name/);
    expect(() => parseSettings({ ...good, archivePhotosForSale: 'yes' })).toThrow(/archivePhotosForSale/);
    expect(() => parseSettings({ ...good, archivePictures: 1 })).toThrow(/archivePictures/);
    expect(() => parseSettings({ ...good, contactEmail: null })).toThrow(/contactEmail/);
    expect(() => parseSettings(null)).toThrow();
    expect(() => parseSettings([])).toThrow();
  });
});
