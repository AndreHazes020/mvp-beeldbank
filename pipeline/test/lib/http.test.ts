import { spawnSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REFUSED_HOSTS, USER_AGENT, pauseMsFor } from '../../src/config.ts';
import { HostOnHoldError, HttpError, RefusedHostError, politeFetch, resetHostState } from '../../src/lib/http.ts';

// Every test uses its own host name: the pause per host is remembered for the life of the process.

interface Call { url: string; init: RequestInit }

function fakeFetch(handler: (url: string, init: RequestInit, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {}, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

function fakeSleep() {
  const sleeps: number[] = [];
  return { sleeps, impl: async (ms: number) => { sleeps.push(ms); } };
}

const ok = (body = 'ok', headers: Record<string, string> = {}) => new Response(body, { status: 200, headers });

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'http-test-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('refused hosts', () => {
  it('lists the six hosts that are never called', () => {
    expect([...REFUSED_HOSTS].sort()).toEqual([
      'archief.amsterdam',
      'beeldbank.amsterdam.nl',
      'beta.archief.amsterdam',
      'images.memorix.nl',
      'stadsarchief.amsterdam.nl',
      'www.amsterdam.nl',
    ]);
  });

  it('rejects https://images.memorix.nl/x with RefusedHostError and never calls fetch', async () => {
    const f = fakeFetch(() => ok());
    const s = fakeSleep();
    await expect(politeFetch('https://images.memorix.nl/x', { fetchImpl: f.impl, sleepImpl: s.impl })).rejects.toBeInstanceOf(
      RefusedHostError,
    );
    expect(f.calls).toHaveLength(0);
  });

  it.each(REFUSED_HOSTS.flatMap((h) => [`https://${h}/x`, `http://${h}/x`]))('rejects %s', async (url) => {
    const f = fakeFetch(() => ok());
    await expect(politeFetch(url, { fetchImpl: f.impl, sleepImpl: fakeSleep().impl })).rejects.toBeInstanceOf(RefusedHostError);
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    'http://images.memorix.nl/ams/thumb/640x480/b8bdee1f-baa6-6bba-b28d-9a10c2423222.jpg',
    'http://beeldbank.amsterdam.nl/afbeelding/010005000555',
    'http://archief.amsterdam/archief/10005/555',
    'HTTPS://IMAGES.MEMORIX.NL/x',
    'https://images.memorix.nl:443/x',
    'https://images.memorix.nl:8443/x',
    'https://images.memorix.nl./x',
    'https://someone@images.memorix.nl/x',
    'https://example.org@images.memorix.nl/x',
    'https://www.archief.amsterdam/x',
    'https://cdn.images.memorix.nl/x',
  ])('rejects the variant %s', async (url) => {
    const f = fakeFetch(() => ok());
    await expect(politeFetch(url, { fetchImpl: f.impl, sleepImpl: fakeSleep().impl })).rejects.toBeInstanceOf(RefusedHostError);
    expect(f.calls).toHaveLength(0);
  });

  it('rejects a refused host even when a cache file exists', async () => {
    const cachePath = join(dir, 'x.jpg');
    writeFileSync(cachePath, 'old bytes');
    const f = fakeFetch(() => ok());
    await expect(
      politeFetch('https://images.memorix.nl/x.jpg', { cachePath, fetchImpl: f.impl, sleepImpl: fakeSleep().impl }),
    ).rejects.toBeInstanceOf(RefusedHostError);
    expect(f.calls).toHaveLength(0);
  });

  it('does not follow a redirect to a refused host', async () => {
    const f = fakeFetch(() => new Response(null, { status: 302, headers: { location: 'https://archief.amsterdam/detail/1' } }));
    await expect(
      politeFetch('https://redirect-refused.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl }),
    ).rejects.toBeInstanceOf(RefusedHostError);
    expect(f.calls.map((c) => c.url)).toEqual(['https://redirect-refused.example.org/a']);
  });

  it('does not refuse a host that only contains a refused name', async () => {
    const f = fakeFetch(() => ok());
    const r = await politeFetch('https://images.memorix.nl.example.org/x', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl });
    expect(r.status).toBe(200);
  });

  it('rejects addresses that are not http or https, without calling fetch', async () => {
    const f = fakeFetch(() => ok());
    await expect(politeFetch('ftp://example.org/x', { fetchImpl: f.impl })).rejects.toThrow();
    await expect(politeFetch('file:///etc/hosts', { fetchImpl: f.impl })).rejects.toThrow();
    await expect(politeFetch('not an address', { fetchImpl: f.impl })).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });
});

describe('pacing', () => {
  it('spaces two calls to one host by pauseMsFor(host)', async () => {
    const f = fakeFetch(() => ok());
    const s = fakeSleep();
    await politeFetch('https://pace-one.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([]);
    await politeFetch('https://pace-one.example.org/b', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([pauseMsFor('pace-one.example.org')]);
    await politeFetch('https://pace-one.example.org/c', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([1000, 1000]);
  });

  it('uses the pause of the host that is called', async () => {
    const f = fakeFetch(() => ok());
    const s = fakeSleep();
    await politeFetch('https://pace.query.wikidata.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    await politeFetch('https://pace.query.wikidata.org/b', { fetchImpl: f.impl, sleepImpl: s.impl });
    await politeFetch('https://pace.iiif.micr.io/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    await politeFetch('https://pace.iiif.micr.io/b', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([2000, 500]);
  });

  it('keeps one request in flight per host, in the order asked', async () => {
    let active = 0;
    let maxActive = 0;
    const done: string[] = [];
    const f = fakeFetch(async (url) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      done.push(url.slice(-1));
      return ok();
    });
    const s = fakeSleep();
    await Promise.all(
      ['1', '2', '3', '4'].map((n) => politeFetch(`https://serial.example.org/${n}`, { fetchImpl: f.impl, sleepImpl: s.impl })),
    );
    expect(maxActive).toBe(1);
    expect(done).toEqual(['1', '2', '3', '4']);
    expect(s.sleeps).toEqual([1000, 1000, 1000]);
  });

  it('lets two hosts work at the same time', async () => {
    let releaseA!: () => void;
    const aCanFinish = new Promise<void>((r) => { releaseA = r; });
    const f = fakeFetch(async (url) => {
      if (url.includes('host-a')) await aCanFinish; // only ends once host b has been called
      else releaseA();
      return ok();
    });
    const s = fakeSleep();
    const [a, b] = await Promise.all([
      politeFetch('https://host-a.example.org/x', { fetchImpl: f.impl, sleepImpl: s.impl }),
      politeFetch('https://host-b.example.org/x', { fetchImpl: f.impl, sleepImpl: s.impl }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(s.sleeps).toEqual([]);
  });

  it('resetHostState forgets the waits (for tests of other modules)', async () => {
    const f = fakeFetch(() => ok());
    const s = fakeSleep();
    await politeFetch('https://reset.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    resetHostState();
    await politeFetch('https://reset.example.org/b', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([]);
    await politeFetch('https://reset.example.org/c', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([1000]);
  });

  it('still waits the pause after a request that failed', async () => {
    const f = fakeFetch((_u, _i, n) => (n === 1 ? new Response('gone', { status: 410 }) : ok()));
    const s = fakeSleep();
    await expect(politeFetch('https://pace-fail.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl })).rejects.toThrow();
    await politeFetch('https://pace-fail.example.org/b', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([1000]);
  });
});

describe('retries', () => {
  it('a 429 with Retry-After: 7 sleeps 7000 ms then retries', async () => {
    const f = fakeFetch((_u, _i, n) =>
      n === 1 ? new Response('slow down', { status: 429, headers: { 'Retry-After': '7' } }) : ok('fine'),
    );
    const s = fakeSleep();
    const r = await politeFetch('https://retry-after.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([7000]);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1].url).toBe(f.calls[0].url);
    expect(r.status).toBe(200);
    expect(r.body.toString()).toBe('fine');
  });

  it('makes the next caller of that host wait as well', async () => {
    const f = fakeFetch((_u, _i, n) => (n === 1 ? new Response('', { status: 429, headers: { 'retry-after': '30' } }) : ok()));
    const s = fakeSleep();
    await expect(
      politeFetch('https://retry-shared.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl, maxTries: 1 }),
    ).rejects.toBeInstanceOf(HttpError);
    await politeFetch('https://retry-shared.example.org/b', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([30000]);
  });

  it('reads Retry-After given as a date', async () => {
    const when = new Date(Date.now() + 30_000).toUTCString();
    const f = fakeFetch((_u, _i, n) => (n === 1 ? new Response('', { status: 503, headers: { 'Retry-After': when } }) : ok()));
    const s = fakeSleep();
    await politeFetch('https://retry-date.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toHaveLength(1);
    expect(s.sleeps[0]).toBeGreaterThan(27_000);
    expect(s.sleeps[0]).toBeLessThanOrEqual(30_000);
  });

  it('never waits less than the pause of the host, whatever Retry-After says', async () => {
    const f = fakeFetch((_u, _i, n) => (n === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '0' } }) : ok()));
    const s = fakeSleep();
    await politeFetch('https://retry-short.www.wikidata.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toHaveLength(1);
    expect(s.sleeps[0]).toBeGreaterThanOrEqual(2000);
  });

  it('honours Retry-After on an answer that is not an error: the next request to that host waits', async () => {
    // a wiki that lags answers HTTP 200 with an error document and a Retry-After header
    const f = fakeFetch((_u, _i, n) => (n === 1 ? ok('{"error":{"code":"maxlag"}}', { 'Retry-After': '5' }) : ok()));
    const s = fakeSleep();
    const first = await politeFetch('https://retry-ok.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(first.status).toBe(200);
    expect(s.sleeps).toEqual([]);
    await politeFetch('https://retry-ok.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([5000]);
    await politeFetch('https://retry-ok.example.org/b', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([5000, 1000]);
  });

  it('honours Retry-After on a refusal that is not retried', async () => {
    const f = fakeFetch((_u, _i, n) => (n === 1 ? new Response('no', { status: 403, headers: { 'Retry-After': '20' } }) : ok()));
    const s = fakeSleep();
    await expect(politeFetch('https://retry-403.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl })).rejects.toMatchObject({
      status: 403,
    });
    expect(f.calls).toHaveLength(1);
    await politeFetch('https://retry-403.example.org/b', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toEqual([20000]);
  });

  it('honours Retry-After on an accepted 404 and on a redirect', async () => {
    const f = fakeFetch((url) => {
      if (url.endsWith('/missing')) return new Response('', { status: 404, headers: { 'Retry-After': '3' } });
      if (url.endsWith('/moved')) return new Response(null, { status: 302, headers: { location: '/there', 'Retry-After': '4' } });
      return ok();
    });
    const s = fakeSleep();
    await politeFetch('https://retry-other.example.org/missing', { fetchImpl: f.impl, sleepImpl: s.impl, accept404: true });
    await politeFetch('https://retry-other.example.org/moved', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(f.calls.map((c) => c.url.slice(-6))).toEqual(['issing', '/moved', '/there']);
    expect(s.sleeps).toEqual([3000, 4000]);
  });

  it('waits longer after each failure and never speeds up', async () => {
    const f = fakeFetch((_u, _i, n) => (n <= 5 ? new Response('', { status: 429, headers: { 'Retry-After': '1' } }) : ok()));
    const s = fakeSleep();
    await politeFetch('https://retry-grow.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(s.sleeps).toHaveLength(5);
    for (let i = 1; i < s.sleeps.length; i++) expect(s.sleeps[i]).toBeGreaterThan(s.sleeps[i - 1]);
    expect(s.sleeps[0]).toBeGreaterThanOrEqual(1000);
    expect(Math.max(...s.sleeps)).toBeLessThanOrEqual(60_000);
  });

  it('after 6 failures it throws', async () => {
    const f = fakeFetch(() => new Response('busy', { status: 503 }));
    const s = fakeSleep();
    const p = politeFetch('https://six-tries.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    await expect(p).rejects.toBeInstanceOf(HttpError);
    await expect(p).rejects.toMatchObject({ status: 503 });
    expect(f.calls).toHaveLength(6);
    expect(s.sleeps).toHaveLength(5);
  });

  it('after 6 network errors it throws, and keeps the cause', async () => {
    const f = fakeFetch(() => { throw new TypeError('fetch failed'); });
    const s = fakeSleep();
    const p = politeFetch('https://six-errors.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    await expect(p).rejects.toThrow(/6 tries/);
    await expect(p).rejects.not.toBeInstanceOf(HttpError);
    const error = await p.catch((e: Error) => e);
    expect((error as Error).cause).toBeInstanceOf(TypeError);
    expect(f.calls).toHaveLength(6);
    expect(s.sleeps).toHaveLength(5);
  });

  it('retries the status codes that mean "later": 408, 429, 500, 502, 503, 504', async () => {
    for (const status of [408, 429, 500, 502, 503, 504]) {
      const f = fakeFetch((_u, _i, n) => (n === 1 ? new Response('', { status }) : ok()));
      const r = await politeFetch(`https://later-${status}.example.org/a`, { fetchImpl: f.impl, sleepImpl: fakeSleep().impl });
      expect(r.status).toBe(200);
      expect(f.calls).toHaveLength(2);
    }
  });

  it('does not retry a refusal: 400, 401, 403, 404, 410 throw at once', async () => {
    for (const status of [400, 401, 403, 404, 410]) {
      const f = fakeFetch(() => new Response('no', { status }));
      const p = politeFetch(`https://refusal-${status}.example.org/a`, { fetchImpl: f.impl, sleepImpl: fakeSleep().impl });
      await expect(p).rejects.toBeInstanceOf(HttpError);
      await expect(p).rejects.toMatchObject({ status, url: `https://refusal-${status}.example.org/a` });
      expect(f.calls).toHaveLength(1);
    }
  });

  it('does not retry when a proxy refuses the host', async () => {
    const f = fakeFetch(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: new Error('Proxy response (403) !== 200 when HTTP Tunneling') });
    });
    await expect(
      politeFetch('https://proxy-refused.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl }),
    ).rejects.toThrow(/proxy/i);
    expect(f.calls).toHaveLength(1);
  });

  it('gives up without waiting when the host asks for a very long wait', async () => {
    const f = fakeFetch(() => new Response('', { status: 429, headers: { 'Retry-After': '86400' } }));
    const s = fakeSleep();
    const p = politeFetch('https://long-wait.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl });
    await expect(p).rejects.toBeInstanceOf(HttpError);
    expect(f.calls).toHaveLength(1);
    expect(s.sleeps).toEqual([]);
    // and the next call to that host is refused as well instead of being sent early
    await expect(politeFetch('https://long-wait.example.org/b', { fetchImpl: f.impl, sleepImpl: s.impl })).rejects.toThrow(/wait/i);
    expect(f.calls).toHaveLength(1);
  });

  it('honours maxTries', async () => {
    const f = fakeFetch(() => new Response('', { status: 504 }));
    await expect(
      politeFetch('https://two-tries.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl, maxTries: 2 }),
    ).rejects.toMatchObject({ status: 504 });
    expect(f.calls).toHaveLength(2);
  });

  it('gives up on a host that does not answer in time, and tries again', async () => {
    const f = fakeFetch(() => new Promise<Response>(() => {}));
    const p = politeFetch('https://silent.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl, timeoutMs: 20, maxTries: 2 });
    await expect(p).rejects.toThrow(/2 tries/);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0].init.signal?.aborted).toBe(true);
  });

  it('gives up on a body that keeps dripping without ever ending', async () => {
    let drip: ReturnType<typeof setInterval> | undefined;
    const f = fakeFetch(
      () =>
        new Response(
          new ReadableStream({
            start(c) { drip = setInterval(() => c.enqueue(new Uint8Array([1])), 5); },
            cancel() { clearInterval(drip); },
          }),
        ),
    );
    const started = Date.now();
    const p = politeFetch('https://dripping.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl, timeoutMs: 20, maxTries: 1 });
    await expect(p).rejects.toThrow(/not complete/);
    clearInterval(drip);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('gives up on a body that stops half way', async () => {
    const f = fakeFetch(
      () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); } })),
    );
    const cachePath = join(dir, 'stalled.bin');
    const p = politeFetch('https://stalled.example.org/a', {
      cachePath, fetchImpl: f.impl, sleepImpl: fakeSleep().impl, timeoutMs: 20, maxTries: 2,
    });
    await expect(p).rejects.toThrow(/2 tries/);
    expect(existsSync(cachePath)).toBe(false);
  });
});

describe('answers', () => {
  it('returns status, body and lower-case header names', async () => {
    const f = fakeFetch(() => ok('{"a":1}', { 'Content-Type': 'application/json', 'X-Thing': 'Yes' }));
    const r = await politeFetch('https://answer.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl });
    expect(r.status).toBe(200);
    expect(r.fromCache).toBe(false);
    expect(Buffer.isBuffer(r.body)).toBe(true);
    expect(r.body.toString('utf8')).toBe('{"a":1}');
    expect(r.headers['content-type']).toBe('application/json');
    expect(r.headers['x-thing']).toBe('Yes');
  });

  it('keeps binary bodies byte for byte', async () => {
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 7) % 256);
    const f = fakeFetch(() => new Response(bytes));
    const r = await politeFetch('https://binary.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl });
    expect(r.body.equals(Buffer.from(bytes))).toBe(true);
  });

  it('sends the fixed User-Agent, which a caller cannot replace', async () => {
    const f = fakeFetch(() => ok());
    await politeFetch('https://agent.example.org/a', {
      fetchImpl: f.impl,
      sleepImpl: fakeSleep().impl,
      headers: { Accept: 'application/sparql-results+json', 'user-agent': 'someone else', From: 'x' },
    });
    const sent = new Headers(f.calls[0].init.headers);
    expect(sent.get('user-agent')).toBe(USER_AGENT);
    expect(sent.get('accept')).toBe('application/sparql-results+json');
    expect(f.calls[0].init.method).toBe('GET');
    expect(f.calls[0].init.redirect).toBe('manual');
  });

  it('sends a POST body', async () => {
    const f = fakeFetch(() => ok());
    await politeFetch('https://post.example.org/sparql', {
      fetchImpl: f.impl,
      sleepImpl: fakeSleep().impl,
      method: 'POST',
      body: 'query=SELECT',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    expect(f.calls[0].init.method).toBe('POST');
    expect(f.calls[0].init.body).toBe('query=SELECT');
  });

  it('refuses a body without method POST, without calling fetch', async () => {
    const f = fakeFetch(() => ok());
    await expect(
      politeFetch('https://get-body.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl, body: 'query=SELECT' }),
    ).rejects.toThrow(/POST/);
    expect(f.calls).toHaveLength(0);
  });

  it('turns a POST into a GET after a 303, and keeps it a POST after a 307', async () => {
    const f = fakeFetch((url) => {
      if (url.endsWith('/see-other')) return new Response(null, { status: 303, headers: { location: '/result' } });
      if (url.endsWith('/moved')) return new Response(null, { status: 307, headers: { location: '/result' } });
      return ok('done');
    });
    const s = fakeSleep();
    await politeFetch('https://post-redirect.example.org/see-other', { fetchImpl: f.impl, sleepImpl: s.impl, method: 'POST', body: 'q=1' });
    expect(f.calls[1].init.method).toBe('GET');
    expect(f.calls[1].init.body).toBeUndefined();
    await politeFetch('https://post-redirect.example.org/moved', { fetchImpl: f.impl, sleepImpl: s.impl, method: 'POST', body: 'q=1' });
    expect(f.calls[3].init.method).toBe('POST');
    expect(f.calls[3].init.body).toBe('q=1');
  });

  it('a 404 throws, unless accept404 is set', async () => {
    const f = fakeFetch(() => new Response('Not found', { status: 404 }));
    const s = fakeSleep();
    await expect(politeFetch('https://missing.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl })).rejects.toMatchObject({
      status: 404,
    });
    const r = await politeFetch('https://missing.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl, accept404: true });
    expect(r.status).toBe(404);
    expect(r.body.toString()).toBe('Not found');
    expect(r.fromCache).toBe(false);
  });

  it('follows a redirect to an allowed host, pacing each host', async () => {
    const f = fakeFetch((url) => {
      if (url === 'https://hop-a.example.org/start') return new Response(null, { status: 302, headers: { location: '/second' } });
      if (url === 'https://hop-a.example.org/second')
        return new Response(null, { status: 301, headers: { location: 'https://hop-b.example.org/final?x=1' } });
      return ok('arrived');
    });
    const s = fakeSleep();
    const r = await politeFetch('https://hop-a.example.org/start', { fetchImpl: f.impl, sleepImpl: s.impl });
    expect(r.body.toString()).toBe('arrived');
    expect(f.calls.map((c) => c.url)).toEqual([
      'https://hop-a.example.org/start',
      'https://hop-a.example.org/second',
      'https://hop-b.example.org/final?x=1',
    ]);
    expect(s.sleeps).toEqual([1000]); // second request to hop-a; hop-b is called for the first time
  });

  it('stops a redirect loop', async () => {
    const f = fakeFetch(() => new Response(null, { status: 302, headers: { location: '/again' } }));
    await expect(politeFetch('https://loop.example.org/again', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl })).rejects.toThrow(
      /redirect/i,
    );
    expect(f.calls.length).toBeLessThanOrEqual(6);
  });
});

describe('cache on disk', () => {
  it('a second call with the same cachePath returns fromCache without calling fetch or sleeping', async () => {
    const cachePath = join(dir, 'pages', 'p00001.json');
    const f = fakeFetch(() => ok('page one', { 'content-type': 'application/json' }));
    const s = fakeSleep();
    const first = await politeFetch('https://cache.example.org/p1', { cachePath, fetchImpl: f.impl, sleepImpl: s.impl });
    expect(first.fromCache).toBe(false);
    expect(readFileSync(cachePath, 'utf8')).toBe('page one');
    const second = await politeFetch('https://cache.example.org/p1', { cachePath, fetchImpl: f.impl, sleepImpl: s.impl });
    expect(second.fromCache).toBe(true);
    expect(second.status).toBe(200);
    expect(second.body.toString()).toBe('page one');
    expect(f.calls).toHaveLength(1);
    expect(s.sleeps).toEqual([]);
    expect(readdirSync(join(dir, 'pages'))).toEqual(['p00001.json']);
  });

  it('refresh asks again and replaces the file', async () => {
    const cachePath = join(dir, 'r.txt');
    const f = fakeFetch((_u, _i, n) => ok(`version ${n}`));
    const s = fakeSleep();
    await politeFetch('https://refresh.example.org/r', { cachePath, fetchImpl: f.impl, sleepImpl: s.impl });
    const again = await politeFetch('https://refresh.example.org/r', { cachePath, refresh: true, fetchImpl: f.impl, sleepImpl: s.impl });
    expect(again.fromCache).toBe(false);
    expect(again.body.toString()).toBe('version 2');
    expect(readFileSync(cachePath, 'utf8')).toBe('version 2');
    expect(f.calls).toHaveLength(2);
  });

  it('does not store an answer that is an error', async () => {
    const cachePath = join(dir, 'err.txt');
    const f = fakeFetch(() => new Response('Query has timed out.', { status: 504 }));
    await expect(
      politeFetch('https://cache-error.example.org/e', { cachePath, fetchImpl: f.impl, sleepImpl: fakeSleep().impl }),
    ).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('remembers an accepted 404 without storing it as the file', async () => {
    const cachePath = join(dir, 'info', 'abc.json');
    const f = fakeFetch(() => new Response('Not found', { status: 404 }));
    const s = fakeSleep();
    const first = await politeFetch('https://cache-404.example.org/abc', { cachePath, accept404: true, fetchImpl: f.impl, sleepImpl: s.impl });
    expect(first.status).toBe(404);
    expect(existsSync(cachePath)).toBe(false);
    const second = await politeFetch('https://cache-404.example.org/abc', { cachePath, accept404: true, fetchImpl: f.impl, sleepImpl: s.impl });
    expect(second.status).toBe(404);
    expect(second.fromCache).toBe(true);
    expect(f.calls).toHaveLength(1);
  });

  it('a crash while the body arrives leaves no file at cachePath', async () => {
    const cachePath = join(dir, 'crash.bin');
    const f = fakeFetch(
      () =>
        new Response(
          new ReadableStream({
            start(c) { c.enqueue(new Uint8Array(1000)); },
            pull(c) { c.error(new Error('connection lost')); },
          }),
        ),
    );
    await expect(
      politeFetch('https://crash-body.example.org/a', { cachePath, fetchImpl: f.impl, sleepImpl: fakeSleep().impl }),
    ).rejects.toThrow(/6 tries/);
    expect(f.calls).toHaveLength(6);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a crash while writing leaves no file at cachePath', async () => {
    const cachePath = join(dir, 'crash-write.bin');
    const realRename = fsp.rename;
    const rename = vi.spyOn(fsp, 'rename').mockImplementation(async () => { throw new Error('power cut'); });
    const f = fakeFetch(() => ok('complete body'));
    const s = fakeSleep();
    await expect(politeFetch('https://crash-write.example.org/a', { cachePath, fetchImpl: f.impl, sleepImpl: s.impl })).rejects.toThrow(
      /power cut/,
    );
    expect(rename).toHaveBeenCalled();
    expect(String(rename.mock.calls[0][0])).toBe(cachePath + '.tmp'); // written beside the final name first
    expect(String(rename.mock.calls[0][1])).toBe(cachePath);
    expect(existsSync(cachePath)).toBe(false);

    // the next run does not see a cached answer: it asks again and now stores the whole body
    rename.mockImplementation(realRename);
    const r = await politeFetch('https://crash-write.example.org/a', { cachePath, fetchImpl: f.impl, sleepImpl: s.impl });
    expect(r.fromCache).toBe(false);
    expect(f.calls).toHaveLength(2);
    expect(readFileSync(cachePath, 'utf8')).toBe('complete body');
  });

  it('ignores a half-written .tmp file left by an earlier crash', async () => {
    const cachePath = join(dir, 'half.json');
    writeFileSync(cachePath + '.tmp', '{"half":');
    const f = fakeFetch(() => ok('{"whole":true}'));
    const r = await politeFetch('https://half-written.example.org/a', { cachePath, fetchImpl: f.impl, sleepImpl: fakeSleep().impl });
    expect(r.fromCache).toBe(false);
    expect(f.calls).toHaveLength(1);
    expect(readFileSync(cachePath, 'utf8')).toBe('{"whole":true}');
    expect(readdirSync(dir)).toEqual(['half.json']);
  });
});

describe('sharing a host with another process (gateDir)', () => {
  const lockOf = (host: string) => join(dir, 'gate', `${host}.lock`);
  const stateOf = (host: string) => join(dir, 'gate', `${host}.json`);

  it('writes when the host may be called again, and releases its lock', async () => {
    const gateDir = join(dir, 'gate');
    const f = fakeFetch(() => ok());
    const before = Date.now();
    await politeFetch('https://gate-state.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl, gateDir });
    expect(existsSync(lockOf('gate-state.example.org'))).toBe(false);
    const state = JSON.parse(readFileSync(stateOf('gate-state.example.org'), 'utf8'));
    expect(state.notBefore).toBeGreaterThanOrEqual(before + 1000);
    expect(state.notBefore).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('waits for the time another process wrote down', async () => {
    const gateDir = join(dir, 'gate');
    mkdirSync(gateDir, { recursive: true });
    writeFileSync(stateOf('gate-wait.example.org'), JSON.stringify({ notBefore: Date.now() + 40_000 }));
    const f = fakeFetch(() => ok());
    const s = fakeSleep();
    await politeFetch('https://gate-wait.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl, gateDir });
    expect(s.sleeps).toHaveLength(1);
    expect(s.sleeps[0]).toBeGreaterThan(38_000);
    expect(s.sleeps[0]).toBeLessThanOrEqual(40_000);
  });

  it('does not send while another live process holds the host', async () => {
    const gateDir = join(dir, 'gate');
    mkdirSync(gateDir, { recursive: true });
    const lock = lockOf('gate-busy.example.org');
    writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }));
    const f = fakeFetch(() => ok());
    let polls = 0;
    const sleepImpl = async () => {
      polls++;
      expect(f.calls).toHaveLength(0); // nothing is sent while the lock is there
      if (polls === 3) rmSync(lock);
    };
    const r = await politeFetch('https://gate-busy.example.org/a', { fetchImpl: f.impl, sleepImpl, gateDir });
    expect(r.status).toBe(200);
    expect(polls).toBe(3);
    expect(f.calls).toHaveLength(1);
    expect(existsSync(lock)).toBe(false);
  });

  it('takes over the lock of a process that no longer runs', async () => {
    const gateDir = join(dir, 'gate');
    mkdirSync(gateDir, { recursive: true });
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    writeFileSync(lockOf('gate-stale.example.org'), JSON.stringify({ pid: dead, at: Date.now() - 5000 }));
    const f = fakeFetch(() => ok());
    const s = fakeSleep();
    const r = await politeFetch('https://gate-stale.example.org/a', { fetchImpl: f.impl, sleepImpl: s.impl, gateDir });
    expect(r.status).toBe(200);
    expect(f.calls).toHaveLength(1);
    expect(existsSync(lockOf('gate-stale.example.org'))).toBe(false);
  });

  it('leaves the host alone for one pause after a process that was stopped in the middle of its turn', async () => {
    // That process may have sent a request just before it was stopped, and it could not write down when.
    const gateDir = join(dir, 'gate');
    mkdirSync(gateDir, { recursive: true });
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    writeFileSync(lockOf('gate-killed.query.wikidata.org'), JSON.stringify({ pid: dead, at: Date.now() - 50 }));
    writeFileSync(stateOf('gate-killed.query.wikidata.org'), JSON.stringify({ notBefore: Date.now() - 60_000 }));
    const f = fakeFetch(() => ok());
    const sleeps: number[] = [];
    const sleepImpl = async (ms: number) => {
      sleeps.push(ms);
      expect(f.calls).toHaveLength(0); // the wait comes before the request
    };
    const r = await politeFetch('https://gate-killed.query.wikidata.org/a', { fetchImpl: f.impl, sleepImpl, gateDir });
    expect(r.status).toBe(200);
    expect(sleeps).toEqual([pauseMsFor('gate-killed.query.wikidata.org')]);
    expect(sleeps).toEqual([2000]);
    // a lock that was released in the normal way costs nothing extra
    resetHostState();
    writeFileSync(stateOf('gate-killed.query.wikidata.org'), JSON.stringify({ notBefore: Date.now() - 60_000 }));
    await politeFetch('https://gate-killed.query.wikidata.org/b', { fetchImpl: f.impl, sleepImpl, gateDir });
    expect(sleeps).toEqual([2000]);
  });

  it('releases the lock when the request fails', async () => {
    const gateDir = join(dir, 'gate');
    const f = fakeFetch(() => new Response('no', { status: 403 }));
    await expect(
      politeFetch('https://gate-fail.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl, gateDir }),
    ).rejects.toBeInstanceOf(HttpError);
    expect(existsSync(lockOf('gate-fail.example.org'))).toBe(false);
  });

  it('refuses a host that is on hold, without calling fetch', async () => {
    const gateDir = join(dir, 'gate');
    mkdirSync(gateDir, { recursive: true });
    writeFileSync(join(gateDir, 'gate-hold.example.org.hold'), 'a harvest by another tool is running\n');
    const f = fakeFetch(() => ok());
    const p = politeFetch('https://gate-hold.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl, gateDir });
    await expect(p).rejects.toBeInstanceOf(HostOnHoldError);
    await expect(p).rejects.toThrow(/gate-hold\.example\.org\.hold/);
    expect(f.calls).toHaveLength(0);
    // a cached answer is still served: reading from disk calls nobody
    const cachePath = join(dir, 'held.txt');
    writeFileSync(cachePath, 'on disk');
    const r = await politeFetch('https://gate-hold.example.org/a', { cachePath, fetchImpl: f.impl, sleepImpl: fakeSleep().impl, gateDir });
    expect(r.fromCache).toBe(true);
  });

  it('touches no gate folder when a test passes its own fetch and no gateDir', async () => {
    const f = fakeFetch(() => ok());
    await politeFetch('https://gate-none.example.org/a', { fetchImpl: f.impl, sleepImpl: fakeSleep().impl });
    expect(readdirSync(dir)).toEqual([]);
  });
});
