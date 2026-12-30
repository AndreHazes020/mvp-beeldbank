import { describe, expect, it } from 'vitest';
import { STAGE_MODULES, loadStages, needsProxyRestart, runCli } from '../src/cli.ts';

type Module = Record<string, unknown>;

function deps(modules: Record<string, Module | Error>) {
  const out: string[] = [];
  const err: string[] = [];
  const imported: string[] = [];
  const nameOf = (path: string) => STAGE_MODULES.find((m) => path.endsWith(`/src/${m}.ts`));
  return {
    out,
    err,
    imported,
    deps: {
      exists: (path: string) => {
        const name = nameOf(path);
        return name !== undefined && name in modules;
      },
      importer: async (path: string) => {
        const name = nameOf(path);
        if (name === undefined) throw new Error(`unexpected import ${path}`);
        imported.push(name);
        const m = modules[name];
        if (m instanceof Error) throw m;
        return m;
      },
      out: (line: string) => { out.push(line); },
      err: (line: string) => { err.push(line); },
    },
  };
}

/** The modules of the map and the files of the web app. */
const APP_MODULES = ['app-data', 'maps/outlines', 'maps/mirror', 'maps/buildings-tiles', 'maps/config'] as const;

describe('STAGE_MODULES', () => {
  it('names the sixteen modules that may offer stages', () => {
    expect([...STAGE_MODULES]).toEqual([
      'sources/adamlink',
      'sources/rijksmuseum',
      'sources/commons',
      'geo/streets',
      'geo/addresses',
      'geo/buildings',
      'place/placement',
      'merge',
      'index-build',
      'app-data',
      'measure',
      'maps/check',
      'maps/outlines',
      'maps/mirror',
      'maps/buildings-tiles',
      'maps/config',
    ]);
  });

  it('names no module twice', () => {
    expect(new Set(STAGE_MODULES).size).toBe(STAGE_MODULES.length);
  });
});

describe('loadStages', () => {
  it('finds nothing and reports nothing when no module exists yet', async () => {
    const d = deps({});
    const loaded = await loadStages(d.deps);
    expect(loaded.stages.size).toBe(0);
    expect(loaded.problems).toEqual([]);
    expect(d.imported).toEqual([]);
  });

  it('collects the stages of the modules that exist', async () => {
    const d = deps({
      'sources/adamlink': { stages: { 'fetch:adamlink': async () => {}, 'normalize:adamlink': async () => {} } },
      merge: { stages: { merge: async () => {} } },
    });
    const loaded = await loadStages(d.deps);
    expect([...loaded.stages.keys()]).toEqual(['fetch:adamlink', 'normalize:adamlink', 'merge']);
    expect(loaded.stages.get('merge')?.module).toBe('merge');
    expect(loaded.problems).toEqual([]);
    expect(d.imported).toEqual(['sources/adamlink', 'merge']);
  });

  it('accepts a module without stages (a library used by others)', async () => {
    const d = deps({ 'geo/addresses': { loadGeocoder: () => {} }, 'geo/streets': { stages: { 'build:geo': async () => {} } } });
    const loaded = await loadStages(d.deps);
    expect([...loaded.stages.keys()]).toEqual(['build:geo']);
    expect(loaded.problems).toEqual([]);
  });

  it('skips the modules of the app and the maps while their files do not exist yet', async () => {
    const d = deps({
      'index-build': { stages: { index: async () => {} } },
      'maps/check': { stages: { 'maps:check': async () => {} } },
    });
    const asked: string[] = [];
    const exists = d.deps.exists;
    d.deps.exists = (path: string) => {
      asked.push(path);
      return exists(path);
    };
    const loaded = await loadStages(d.deps);
    expect([...loaded.stages.keys()]).toEqual(['index', 'maps:check']);
    expect(loaded.problems).toEqual([]);
    // Each of them was looked for at its own place under src/, and none was imported.
    for (const name of APP_MODULES) expect(asked.some((path) => path.endsWith(`/src/${name}.ts`))).toBe(true);
    expect(d.imported).toEqual(['index-build', 'maps/check']);
  });

  it('collects their stages once the files are there, in the order of the list', async () => {
    const d = deps({
      'maps/config': { stages: { 'maps:config': async () => {} } },
      'maps/buildings-tiles': { stages: { 'maps:buildings': async () => {} } },
      'maps/mirror': { stages: { 'maps:mirror': async () => {} } },
      'maps/outlines': { stages: { 'maps:outlines': async () => {} } },
      'maps/check': { stages: { 'maps:check': async () => {} } },
      'app-data': { stages: { 'app-data': async () => {} } },
      'index-build': { stages: { index: async () => {} } },
    });
    const loaded = await loadStages(d.deps);
    expect([...loaded.stages.keys()]).toEqual(['index', 'app-data', 'maps:check', 'maps:outlines', 'maps:mirror', 'maps:buildings', 'maps:config']);
    expect(loaded.stages.get('maps:config')?.module).toBe('maps/config');
    expect(loaded.stages.get('maps:buildings')?.module).toBe('maps/buildings-tiles');
    expect(loaded.problems).toEqual([]);
  });

  it('reports a module that exists but cannot be loaded, and keeps the others', async () => {
    const d = deps({
      'sources/commons': new SyntaxError('Unexpected token'),
      measure: { stages: { measure: async () => {} } },
    });
    const loaded = await loadStages(d.deps);
    expect([...loaded.stages.keys()]).toEqual(['measure']);
    expect(loaded.problems).toHaveLength(1);
    expect(loaded.problems[0]).toMatch(/sources\/commons/);
    expect(loaded.problems[0]).toMatch(/Unexpected token/);
  });

  it('reports a stage name offered twice and keeps the first', async () => {
    const first = async () => {};
    const d = deps({
      'geo/streets': { stages: { 'build:geo': first } },
      'geo/buildings': { stages: { 'build:geo': async () => {} } },
    });
    const loaded = await loadStages(d.deps);
    expect(loaded.stages.get('build:geo')?.run).toBe(first);
    expect(loaded.problems.join('\n')).toMatch(/build:geo/);
  });

  it('reports a stage that is not a function', async () => {
    const d = deps({ merge: { stages: { merge: 'not a function' } } });
    const loaded = await loadStages(d.deps);
    expect(loaded.stages.size).toBe(0);
    expect(loaded.problems.join('\n')).toMatch(/merge/);
  });
});

describe('runCli', () => {
  it('list prints an empty stage list without error', async () => {
    const d = deps({});
    expect(await runCli(['list'], d.deps)).toBe(0);
    expect(d.out).toEqual(['Stages (0):']);
    expect(d.err).toEqual([]);
  });

  it('list prints every stage with its module', async () => {
    const d = deps({
      'sources/adamlink': { stages: { 'fetch:adamlink': async () => {}, 'normalize:adamlink': async () => {} } },
      'maps/check': { stages: { 'maps:check': async () => {} } },
    });
    expect(await runCli(['list'], d.deps)).toBe(0);
    expect(d.out[0]).toBe('Stages (3):');
    expect(d.out.slice(1).map((l) => l.trim().split(/\s+/))).toEqual([
      ['fetch:adamlink', 'sources/adamlink'],
      ['normalize:adamlink', 'sources/adamlink'],
      ['maps:check', 'maps/check'],
    ]);
  });

  it('list works while the modules of the app and the maps do not exist yet', async () => {
    const present = Object.fromEntries(
      STAGE_MODULES.filter((name) => !(APP_MODULES as readonly string[]).includes(name)).map((name) => [name, { stages: { [`stage-of:${name}`]: async () => {} } }]),
    );
    const d = deps(present);
    expect(await runCli(['list'], d.deps)).toBe(0);
    expect(d.out[0]).toBe('Stages (11):');
    expect(d.err).toEqual([]);
    expect(d.out.join('\n')).not.toMatch(/app-data|outlines|mirror|buildings-tiles|maps\/config/);
  });

  it('list still works when one module is broken, and says so on the error stream', async () => {
    const d = deps({ merge: new Error('boom'), measure: { stages: { measure: async () => {} } } });
    expect(await runCli(['list'], d.deps)).toBe(0);
    expect(d.out[0]).toBe('Stages (1):');
    expect(d.err.join('\n')).toMatch(/merge.*boom/s);
  });

  it('runs a stage with the remaining arguments', async () => {
    const seen: string[][] = [];
    const d = deps({ 'sources/commons': { stages: { 'fetch:commons-saa': async (args: string[]) => { seen.push(args); } } } });
    expect(await runCli(['fetch:commons-saa', '--max', '30'], d.deps)).toBe(0);
    expect(seen).toEqual([['--max', '30']]);
  });

  it('an unknown stage is an error that names the stages there are', async () => {
    const d = deps({ merge: { stages: { merge: async () => {} } } });
    expect(await runCli(['mrege'], d.deps)).toBe(1);
    expect(d.err.join('\n')).toMatch(/mrege/);
    expect(d.err.join('\n')).toMatch(/merge/);
  });

  it('a stage that fails gives exit code 1 and shows the error', async () => {
    const d = deps({ merge: { stages: { merge: async () => { throw new Error('no records on disk'); } } } });
    expect(await runCli(['merge'], d.deps)).toBe(1);
    expect(d.err.join('\n')).toMatch(/no records on disk/);
  });

  it('no argument prints how to use it', async () => {
    const d = deps({});
    expect(await runCli([], d.deps)).toBe(1);
    expect(d.err.join('\n')).toMatch(/npm run pipeline -- <stage>/);
  });
});

describe('needsProxyRestart', () => {
  it('is true when a proxy is set and this Node can use it but was not told to', () => {
    expect(needsProxyRestart({ HTTPS_PROXY: 'http://127.0.0.1:3128' }, '22.24.0')).toBe(true);
    expect(needsProxyRestart({ https_proxy: 'http://127.0.0.1:3128' }, '24.3.0')).toBe(true);
    expect(needsProxyRestart({ HTTP_PROXY: 'http://127.0.0.1:3128' }, '22.21.0')).toBe(true);
  });

  it('is false without a proxy, when already told, or on a Node that cannot', () => {
    expect(needsProxyRestart({}, '22.24.0')).toBe(false);
    expect(needsProxyRestart({ HTTPS_PROXY: '' }, '22.24.0')).toBe(false);
    expect(needsProxyRestart({ HTTPS_PROXY: 'http://127.0.0.1:3128', NODE_USE_ENV_PROXY: '1' }, '22.24.0')).toBe(false);
    expect(needsProxyRestart({ HTTPS_PROXY: 'http://127.0.0.1:3128', NODE_OPTIONS: '--use-env-proxy' }, '22.24.0')).toBe(false);
    expect(needsProxyRestart({ HTTPS_PROXY: 'http://127.0.0.1:3128' }, '22.20.0')).toBe(false);
    expect(needsProxyRestart({ HTTPS_PROXY: 'http://127.0.0.1:3128' }, '20.19.0')).toBe(false);
    expect(needsProxyRestart({ HTTPS_PROXY: 'http://127.0.0.1:3128' }, '23.5.0')).toBe(false);
  });
});
