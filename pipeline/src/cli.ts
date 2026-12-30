/**
 * Stage runner.
 *
 *   npm run pipeline -- list
 *   npm run pipeline -- <stage> [args]
 *
 * A stage is a function `(args: string[]) => Promise<void>` that a module offers through
 * `export const stages`. The modules below are tried in this order; one that does not exist
 * yet is skipped without error.
 */
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const STAGE_MODULES = [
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
] as const;

export type Stage = (args: string[]) => Promise<void>;

export interface LoadedStages {
  /** Stage name to its function and the module that offers it, in loading order. */
  stages: Map<string, { run: Stage; module: string }>;
  /** Modules that exist but could not be used, and stage names offered twice. */
  problems: string[];
}

/** Replaceable parts, for tests. */
export interface CliDeps {
  exists?: (path: string) => boolean;
  importer?: (path: string) => Promise<unknown>;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

const SRC = dirname(fileURLToPath(import.meta.url));

const USAGE = [
  'Usage:',
  '  npm run pipeline -- list              show the stages there are',
  '  npm run pipeline -- <stage> [args]    run one stage',
];

export async function loadStages(deps: CliDeps = {}): Promise<LoadedStages> {
  const exists = deps.exists ?? existsSync;
  const importer = deps.importer ?? ((path: string) => import(/* @vite-ignore */ pathToFileURL(path).href));
  const stages: LoadedStages['stages'] = new Map();
  const problems: string[] = [];

  for (const name of STAGE_MODULES) {
    const path = join(SRC, `${name}.ts`);
    if (!exists(path)) continue;
    let loaded: unknown;
    try {
      loaded = await importer(path);
    } catch (e) {
      problems.push(`${name}: could not be loaded: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const offered = (loaded as { stages?: unknown } | null)?.stages;
    if (offered === undefined) continue;
    if (typeof offered !== 'object' || offered === null) {
      problems.push(`${name}: "stages" is not an object`);
      continue;
    }
    for (const [stage, run] of Object.entries(offered)) {
      if (typeof run !== 'function') {
        problems.push(`${name}: stage "${stage}" is not a function`);
        continue;
      }
      const earlier = stages.get(stage);
      if (earlier) {
        problems.push(`${name}: stage "${stage}" is already offered by ${earlier.module}; that one is used`);
        continue;
      }
      stages.set(stage, { run: run as Stage, module: name });
    }
  }
  return { stages, problems };
}

/** Runs one command and returns the exit code. */
export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  const [command, ...args] = argv;

  if (command === undefined) {
    for (const line of USAGE) err(line);
    return 1;
  }
  if (command === 'help' || command === '--help' || command === '-h') {
    for (const line of USAGE) out(line);
    return 0;
  }

  const { stages, problems } = await loadStages(deps);
  for (const problem of problems) err(`warning: ${problem}`);

  if (command === 'list') {
    out(`Stages (${stages.size}):`);
    const width = Math.max(0, ...[...stages.keys()].map((name) => name.length));
    for (const [name, stage] of stages) out(`  ${name.padEnd(width)}  ${stage.module}`);
    return 0;
  }

  const stage = stages.get(command);
  if (!stage) {
    err(`Unknown stage "${command}".`);
    err(stages.size > 0 ? `Stages: ${[...stages.keys()].join(', ')}` : 'There are no stages yet.');
    return 1;
  }

  const started = Date.now();
  try {
    await stage.run(args);
  } catch (e) {
    err(`Stage ${command} failed after ${((Date.now() - started) / 1000).toFixed(1)} s:`);
    err(e instanceof Error ? (e.stack ?? e.message) : String(e));
    return 1;
  }
  err(`[pipeline] ${command} finished in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return 0;
}

/**
 * Node's own fetch uses a proxy named in the environment only when the process was started
 * with NODE_USE_ENV_PROXY=1 (Node 22.21 and later, 24 and later). True when a proxy is set,
 * this Node can do that, and it was not asked to.
 */
export function needsProxyRestart(env: NodeJS.ProcessEnv, nodeVersion: string): boolean {
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
  if (!proxy) return false;
  if (env.NODE_USE_ENV_PROXY) return false;
  if (/--use-env-proxy/.test(env.NODE_OPTIONS ?? '')) return false;
  const [major, minor] = nodeVersion.replace(/^v/, '').split('.').map(Number);
  return major >= 24 || (major === 22 && minor >= 21);
}

/** Starts this same command again with NODE_USE_ENV_PROXY=1 and passes on its exit code. */
function restartWithEnvProxy(): Promise<number> {
  return new Promise((resolve) => {
    // The proxy support prints a notice that it is experimental on every run: leave that one out.
    const nodeOptions = [process.env.NODE_OPTIONS, '--disable-warning=UNDICI-EHPA'].filter(Boolean).join(' ');
    const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
      stdio: 'inherit',
      env: { ...process.env, NODE_USE_ENV_PROXY: '1', NODE_OPTIONS: nodeOptions },
    });
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      process.on(signal, () => {
        child.kill(signal);
      });
    }
    child.on('error', (e) => {
      console.error(e);
      resolve(1);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

const NO_STAGE_COMMANDS = new Set(['list', 'help', '--help', '-h']);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const runsStage = argv[0] !== undefined && !NO_STAGE_COMMANDS.has(argv[0]);
  if (runsStage && needsProxyRestart(process.env, process.versions.node) && !process.execArgv.includes('--use-env-proxy')) {
    process.exitCode = await restartWithEnvProxy();
    return;
  }
  process.exitCode = await runCli(argv);
}

function isMainModule(): boolean {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
