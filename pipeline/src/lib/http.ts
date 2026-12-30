/**
 * politeFetch: the only way this pipeline talks to the network.
 *
 * - Refused hosts (config.REFUSED_HOSTS, and every host below them) are rejected before anything
 *   else happens, also when a redirect points at them.
 * - One request in flight per host. Requests to a host are spaced by pauseMsFor(host); the wait
 *   after a failure grows and is never shorter than that pause; Retry-After is honoured on every
 *   answer that carries it, whatever the status.
 * - Timeout 60 s without data (for the first byte, then between two blocks of the body) and
 *   20 times that for one whole answer; at most 6 tries.
 * - With `cachePath` the body of a good answer is stored on disk (written to `.tmp`, then renamed)
 *   and served from there next time without any request.
 * - Real requests also go through a small folder of files (data/work/http-gate) that makes
 *   separate processes take turns per host and share the "not before" time. A turn left open by
 *   a process that was stopped is taken over after one more full pause. A file
 *   `<host>.hold` in that folder blocks every request to that host until it is removed.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { REFUSED_HOSTS, USER_AGENT, WORK, hostIsUnder, normaliseHost, pauseMsFor } from '../config.ts';
import { writeFileAtomic } from './files.ts';

export class RefusedHostError extends Error {
  constructor(public readonly url: string, public readonly host: string) {
    super(`refused host ${host}: this address is stored as text and never requested (${url})`);
    this.name = 'RefusedHostError';
  }
}

/** A `<host>.hold` file exists in the gate folder. */
export class HostOnHoldError extends Error {
  constructor(public readonly host: string, public readonly holdFile: string, note: string) {
    super(`${host} is on hold${note ? ` (${note})` : ''}: no request is sent while ${holdFile} exists`);
    this.name = 'HostOnHoldError';
  }
}

/** The host answered, but not with something usable (after the retries, where retrying makes sense). */
export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly url: string,
    public readonly headers: Record<string, string>,
    public readonly body: Buffer,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface FetchOpts {
  /** Store the body here and serve it from here next time. */
  cachePath?: string;
  /** Ask the host even when `cachePath` exists, and replace the file. */
  refresh?: boolean;
  headers?: Record<string, string>;
  method?: 'GET' | 'POST';
  body?: string;
  /** Return a 404 as a result (status 404) instead of throwing. With `cachePath` it is remembered in `<cachePath>.404`. */
  accept404?: boolean;
  /** For tests: stands in for the network. */
  fetchImpl?: typeof fetch;
  /** For tests: stands in for waiting. */
  sleepImpl?: (ms: number) => Promise<void>;
  /** Tries per call, default 6. */
  maxTries?: number;
  /** Longest silence of the host, default 60 000. One whole answer may take 20 times as long. */
  timeoutMs?: number;
  /**
   * Folder for the files shared between processes. Default: data/work/http-gate for real requests,
   * none when `fetchImpl` is given. `null` switches it off.
   */
  gateDir?: string | null;
}

export interface FetchResult { status: number; body: Buffer; fromCache: boolean; headers: Record<string, string> }

export const GATE_DIR: string = join(WORK, 'http-gate');

const DEFAULT_TIMEOUT_MS = 60_000;
/** One answer, however steadily it arrives, may take this many times the timeout. */
const WHOLE_ANSWER_FACTOR = 20;
const DEFAULT_MAX_TRIES = 6;
const MAX_REDIRECTS = 5;
const BACKOFF_FIRST_MS = 2_000;
const BACKOFF_MAX_MS = 60_000;
/** A wait longer than this is not slept through: the call fails and the host stays closed until then. */
const MAX_WAIT_MS = 15 * 60_000;
const LOCK_POLL_MS = 250;
const LOCK_MAX_AGE_MS = 6 * 3_600_000;
const RETRY_STATUS = new Set([408, 425, 429]);
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const noop = (): void => {};

function note(text: string): void {
  process.stderr.write(`[http] ${text}\n`);
}

// ---------------------------------------------------------------------------------------------
// Addresses

function parseAllowedUrl(url: string | URL): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`politeFetch: not an address: ${String(url)}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`politeFetch: only http and https addresses are requested: ${String(url)}`);
  }
  const host = normaliseHost(parsed.hostname);
  for (const refused of REFUSED_HOSTS) {
    if (hostIsUnder(host, refused)) throw new RefusedHostError(String(url), host);
  }
  return parsed;
}

function buildHeaders(extra: Record<string, string> | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (name.toLowerCase() !== 'user-agent') headers[name] = value;
  }
  headers['User-Agent'] = USER_AGENT;
  return headers;
}

function retryAfterMs(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Math.ceil(Number(text) * 1000);
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

function backoffMs(failures: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** (failures - 1));
}

/** The status a proxy gave when it would not open a connection, when the error says so. */
function proxyRefusalStatus(error: unknown): number | undefined {
  let e: unknown = error;
  for (let depth = 0; depth < 6 && e instanceof Error; depth++) {
    const m = /proxy response \((\d{3})\)/i.exec(e.message);
    if (m) return Number(m[1]);
    e = e.cause;
  }
  return undefined;
}

function snippet(body: Buffer): string {
  const text = body.subarray(0, 200).toString('utf8').replace(/\s+/g, ' ').trim();
  return text ? `: ${text}` : '';
}

// ---------------------------------------------------------------------------------------------
// One request, with the timeout

interface RawAnswer { status: number; headers: Record<string, string>; body: Buffer }

async function fetchOnce(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<RawAnswer> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fail: (e: Error) => void = noop;
  const timedOut = new Promise<never>((_, reject) => {
    fail = reject;
  });
  timedOut.catch(noop);
  const arm = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const e = new Error(`no data for ${timeoutMs} ms`);
      controller.abort(e);
      fail(e);
    }, timeoutMs);
  };

  const wholeTimer = setTimeout(() => {
    const e = new Error(`answer not complete after ${timeoutMs * WHOLE_ANSWER_FACTOR} ms`);
    controller.abort(e);
    fail(e);
  }, timeoutMs * WHOLE_ANSWER_FACTOR);

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  arm();
  try {
    const response = await Promise.race([fetchImpl(url, { ...init, signal: controller.signal }), timedOut]);
    arm();
    const chunks: Uint8Array[] = [];
    if (response.body) {
      reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), timedOut]);
        if (done) break;
        if (value) chunks.push(value);
        arm();
      }
    }
    return { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: Buffer.concat(chunks) };
  } catch (e) {
    reader?.cancel().catch(noop);
    throw e;
  } finally {
    clearTimeout(timer);
    clearTimeout(wholeTimer);
  }
}

// ---------------------------------------------------------------------------------------------
// Taking turns per host: inside this process, and between processes through the gate folder

interface HostState {
  chain: Promise<void>;
  /** Wait before the next request to this host, set when the last one ended. */
  delayMs: number;
  /** When `delayMs` was set. */
  since: number;
}

const hostStates = new Map<string, HostState>();
const heldLocks = new Set<string>();

function stateOf(host: string): HostState {
  let state = hostStates.get(host);
  if (!state) {
    state = { chain: Promise.resolve(), delayMs: 0, since: 0 };
    hostStates.set(host, state);
  }
  return state;
}

/** For tests: forgets the turns and waits this process remembers per host. */
export function resetHostState(): void {
  hostStates.clear();
}

function gateFile(dir: string, host: string, ext: string): string {
  return join(dir, host.replace(/[^a-z0-9.-]/g, '_') + ext);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Who holds the lock file, or null when the file is gone, or 'stale' when its owner is. */
function lockHolder(path: string): { pid: number } | 'stale' | null {
  let text: string;
  let ageMs: number;
  try {
    text = readFileSync(path, 'utf8');
    ageMs = Date.now() - statSync(path).mtimeMs;
  } catch {
    return null;
  }
  let pid: unknown;
  let at: unknown;
  try {
    ({ pid, at } = JSON.parse(text) as { pid?: unknown; at?: unknown });
  } catch {
    pid = undefined;
  }
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    // being written this instant, or damaged: give the writer a moment, then take it
    return ageMs > 10_000 ? 'stale' : { pid: 0 };
  }
  if (pid === process.pid && !heldLocks.has(path)) return 'stale'; // left by an earlier process with our number
  if (!pidAlive(pid)) return 'stale';
  if (typeof at === 'number' && Date.now() - at > LOCK_MAX_AGE_MS) return 'stale';
  return { pid };
}

interface Lock {
  path: string;
  /** The lock was left behind by a process that is gone: nobody wrote down when it last called the host. */
  tookOver: boolean;
}

async function acquireLock(dir: string, host: string, sleep: (ms: number) => Promise<void>, quiet: boolean): Promise<Lock> {
  mkdirSync(dir, { recursive: true });
  const path = gateFile(dir, host, '.lock');
  let told = false;
  let tookOver = false;
  for (;;) {
    try {
      const fd = openSync(path, 'wx');
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      } finally {
        closeSync(fd);
      }
      heldLocks.add(path);
      return { path, tookOver };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const holder = lockHolder(path);
    if (holder === null) continue; // released just now
    if (holder === 'stale') {
      tookOver = true;
      try {
        unlinkSync(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      continue;
    }
    if (!told && !quiet) {
      note(`${host}: another process (pid ${holder.pid}) is using this host, waiting for my turn (${path})`);
      told = true;
    }
    await sleep(LOCK_POLL_MS);
  }
}

function releaseLock(path: string): void {
  heldLocks.delete(path);
  try {
    const { pid } = JSON.parse(readFileSync(path, 'utf8')) as { pid?: number };
    if (pid === process.pid) unlinkSync(path);
  } catch {
    // already gone
  }
}

function readNotBefore(dir: string, host: string): number {
  try {
    const { notBefore } = JSON.parse(readFileSync(gateFile(dir, host, '.json'), 'utf8')) as { notBefore?: unknown };
    return typeof notBefore === 'number' && Number.isFinite(notBefore) ? notBefore : 0;
  } catch {
    return 0;
  }
}

function writeNotBefore(dir: string, host: string, notBefore: number): void {
  const path = gateFile(dir, host, '.json');
  try {
    writeFileSync(path + '.tmp', JSON.stringify({ notBefore }));
    renameSync(path + '.tmp', path);
  } catch (e) {
    note(`${host}: could not write ${path} (${(e as Error).message})`);
  }
}

function checkHold(dir: string, host: string): void {
  const path = gateFile(dir, host, '.hold');
  if (!existsSync(path)) return;
  let reason = '';
  try {
    reason = readFileSync(path, 'utf8').split('\n')[0].trim().slice(0, 200);
  } catch {
    // the file is there, which is all that counts
  }
  throw new HostOnHoldError(host, path, reason);
}

interface Turn<T> { value: T; delayMs: number }

/**
 * Runs `request` when it is this caller's turn for `host` and the wait asked for by the previous
 * request is over. `request` reports how long the host must be left alone afterwards.
 */
function takeTurn<T>(
  host: string,
  gateDir: string | null,
  sleep: (ms: number) => Promise<void>,
  quiet: boolean,
  request: () => Promise<Turn<T>>,
): Promise<T> {
  const state = stateOf(host);
  const run = state.chain.then(async () => {
    let lock: Lock | null = null;
    if (gateDir !== null) {
      checkHold(gateDir, host);
      lock = await acquireLock(gateDir, host, sleep, quiet);
    }
    try {
      // The own wait is used as it was set (time spent on other work is not taken off), except
      // for the very long ones, which simply run out on the clock.
      let waitMs = state.delayMs > MAX_WAIT_MS ? state.delayMs - (Date.now() - state.since) : state.delayMs;
      if (gateDir !== null) waitMs = Math.max(waitMs, readNotBefore(gateDir, host) - Date.now());
      // A process that was stopped in the middle of its turn may have sent a request just before:
      // give the host one full pause, counted from now.
      if (lock?.tookOver) waitMs = Math.max(waitMs, pauseMsFor(host));
      if (waitMs > MAX_WAIT_MS) {
        const until = new Date(Date.now() + waitMs).toISOString();
        throw new Error(`${host} asked for a long wait: no request is sent to it before ${until}`);
      }
      if (waitMs > 0) {
        if (!quiet && waitMs >= 10_000) note(`${host}: waiting ${Math.round(waitMs / 1000)} s`);
        await sleep(waitMs);
      }
      let delayMs = pauseMsFor(host);
      try {
        const turn = await request();
        delayMs = Math.max(delayMs, turn.delayMs);
        return turn.value;
      } finally {
        state.delayMs = delayMs;
        state.since = Date.now();
        if (gateDir !== null) writeNotBefore(gateDir, host, state.since + delayMs);
      }
    } finally {
      if (lock !== null) releaseLock(lock.path);
    }
  });
  state.chain = run.then(noop, noop);
  return run;
}

// ---------------------------------------------------------------------------------------------
// Cache on disk

async function readCache(cachePath: string, accept404: boolean): Promise<FetchResult | null> {
  if (existsSync(cachePath)) {
    return { status: 200, body: await fsp.readFile(cachePath), fromCache: true, headers: {} };
  }
  if (accept404 && existsSync(cachePath + '.404')) {
    return { status: 404, body: Buffer.alloc(0), fromCache: true, headers: {} };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------

let proxyNoteGiven = false;

/** Node's own fetch uses a proxy from the environment only when it was started that way. */
function noteUnusedProxy(): void {
  if (proxyNoteGiven) return;
  proxyNoteGiven = true;
  const env = process.env;
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
  const used = Boolean(env.NODE_USE_ENV_PROXY) || process.execArgv.includes('--use-env-proxy') || /--use-env-proxy/.test(env.NODE_OPTIONS ?? '');
  if (proxy && !used) {
    note('a proxy variable is set but this process does not use it for requests; start stages with "npm run pipeline" or set NODE_USE_ENV_PROXY=1');
  }
}

type Outcome =
  | { kind: 'done'; result: FetchResult }
  | { kind: 'redirect'; to: URL; status: number }
  | { kind: 'retry' }
  | { kind: 'fail'; error: Error };

export async function politeFetch(url: string, opts: FetchOpts = {}): Promise<FetchResult> {
  let target = parseAllowedUrl(url); // refused hosts stop here, before the cache and before any request
  if (opts.body !== undefined && (opts.method ?? 'GET') !== 'POST') {
    throw new Error(`politeFetch: a body needs method POST (${url})`);
  }

  const { cachePath } = opts;
  if (cachePath !== undefined && !opts.refresh) {
    const cached = await readCache(cachePath, opts.accept404 === true);
    if (cached) return cached;
  }

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (!opts.fetchImpl) noteUnusedProxy();
  const sleep = opts.sleepImpl ?? realSleep;
  const quiet = opts.sleepImpl !== undefined;
  const maxTries = Math.max(1, Math.floor(opts.maxTries ?? DEFAULT_MAX_TRIES));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gateDir = opts.gateDir !== undefined ? opts.gateDir : opts.fetchImpl ? null : GATE_DIR;
  const headers = buildHeaders(opts.headers);
  let method: string = opts.method ?? 'GET';
  let body: string | undefined = opts.body;

  let failures = 0;
  let redirects = 0;

  for (;;) {
    const host = normaliseHost(target.hostname);
    const href = target.href;
    const pauseMs = pauseMsFor(host);

    const outcome = await takeTurn<Outcome>(host, gateDir, sleep, quiet, async () => {
      let answer: RawAnswer;
      try {
        answer = await fetchOnce(fetchImpl, href, { method, headers, body, redirect: 'manual' }, timeoutMs);
      } catch (e) {
        const error = e instanceof Error ? e : new Error(String(e));
        const proxyStatus = proxyRefusalStatus(error);
        if (proxyStatus === 403 || proxyStatus === 407) {
          return {
            value: { kind: 'fail', error: new Error(`${method} ${href}: the proxy refused this host (HTTP ${proxyStatus}); not retried`, { cause: error }) },
            delayMs: pauseMs,
          };
        }
        failures++;
        if (failures >= maxTries) {
          return {
            value: { kind: 'fail', error: new Error(`${method} ${href} failed after ${failures} tries: ${error.message}`, { cause: error }) },
            delayMs: backoffMs(failures),
          };
        }
        return { value: { kind: 'retry' }, delayMs: backoffMs(failures) };
      }

      const { status } = answer;
      // Retry-After counts on every answer, also on one that is not an error (a wiki that lags
      // answers 200 with an error document) and on one that is not tried again.
      const asked = retryAfterMs(answer.headers['retry-after']);
      const restMs = Math.max(pauseMs, asked ?? 0);
      if (status >= 200 && status < 300) {
        return { value: { kind: 'done', result: { ...answer, fromCache: false } }, delayMs: restMs };
      }
      if (REDIRECT_STATUS.has(status) && answer.headers.location) {
        let to: URL;
        try {
          to = parseAllowedUrl(new URL(answer.headers.location, href));
        } catch (e) {
          return { value: { kind: 'fail', error: e as Error }, delayMs: restMs };
        }
        return { value: { kind: 'redirect', to, status }, delayMs: restMs };
      }
      if (status === 404 && opts.accept404) {
        return { value: { kind: 'done', result: { ...answer, fromCache: false } }, delayMs: restMs };
      }
      const httpError = (why: string): HttpError =>
        new HttpError(`${method} ${href} → HTTP ${status}${why}${snippet(answer.body)}`, status, href, answer.headers, answer.body);
      if (RETRY_STATUS.has(status) || status >= 500) {
        failures++;
        const delayMs = Math.max(backoffMs(failures), asked ?? 0);
        if (delayMs > MAX_WAIT_MS) {
          return { value: { kind: 'fail', error: httpError(` (asked to wait ${Math.round(delayMs / 1000)} s; given up)`) }, delayMs };
        }
        if (failures >= maxTries) {
          return { value: { kind: 'fail', error: httpError(` after ${failures} tries`) }, delayMs };
        }
        return { value: { kind: 'retry' }, delayMs };
      }
      return { value: { kind: 'fail', error: httpError('') }, delayMs: restMs };
    });

    if (outcome.kind === 'fail') throw outcome.error;
    if (outcome.kind === 'retry') continue;
    if (outcome.kind === 'redirect') {
      redirects++;
      if (redirects > MAX_REDIRECTS) throw new Error(`${opts.method ?? 'GET'} ${url}: more than ${MAX_REDIRECTS} redirects`);
      if (outcome.status === 303 || ((outcome.status === 301 || outcome.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      target = outcome.to;
      continue;
    }

    const { result } = outcome;
    if (cachePath !== undefined) {
      if (result.status === 404) {
        await writeFileAtomic(cachePath + '.404', '');
        await fsp.rm(cachePath, { force: true });
      } else {
        await writeFileAtomic(cachePath, result.body);
        await fsp.rm(cachePath + '.404', { force: true });
      }
    }
    return result;
  }
}
