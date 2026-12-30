// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dataFilesHandler, typeOf } from './data-files.ts';

// A real server on this machine only (127.0.0.1), with a folder of hand-made files behind it.
let root: string;
let server: Server;
let base: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'data-files-'));
  mkdirSync(join(root, 'app'), { recursive: true });
  mkdirSync(join(root, 'tiles/buildings/12/1/2'), { recursive: true });
  writeFileSync(join(root, 'maps.json'), JSON.stringify({ maps: [], filler: 'x'.repeat(4000) }));
  writeFileSync(join(root, 'small.json'), '{}');
  writeFileSync(join(root, 'app/timeline.bin'), Buffer.alloc(3000, 7));
  writeFileSync(join(root, 'app/hoods.geojson'), JSON.stringify({ type: 'FeatureCollection', features: [] }));
  writeFileSync(join(root, 'tiles/buildings/12/1/2/3.pbf'), Buffer.alloc(2000, 1));
  writeFileSync(join(root, 'tiles/buildings/12/1/2/4.pbf'), gzipSync(Buffer.alloc(2000, 2)));
  writeFileSync(join(root, 'tiles/a.webp'), Buffer.alloc(2000, 3));
  writeFileSync(join(root, '..', 'outside-secret.json'), '{"secret":true}');
  const handler = dataFilesHandler(root);
  server = createServer((req, res) => {
    handler(req, res, () => {
      res.statusCode = 599;
      res.end('passed on');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((done) => server.close(done));
  rmSync(root, { recursive: true, force: true });
  rmSync(join(root, '..', 'outside-secret.json'), { force: true });
});

describe('the type of a data file', () => {
  it('knows the kinds of file the app reads', () => {
    expect(typeOf('a/b/c.pbf')).toBe('application/x-protobuf');
    expect(typeOf('x.webp')).toBe('image/webp');
    expect(typeOf('timeline.bin')).toBe('application/octet-stream');
    expect(typeOf('hoods.geojson')).toBe('application/geo+json; charset=utf-8');
    expect(typeOf('maps.json')).toBe('application/json; charset=utf-8');
    expect(typeOf('no-ending')).toBe('application/octet-stream');
  });
});

describe('serving data/out at /data/', () => {
  it('gives a file with its type', async () => {
    const res = await fetch(`${base}/app/hoods.geojson`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/geo+json; charset=utf-8');
    expect(await res.json()).toEqual({ type: 'FeatureCollection', features: [] });
  });

  it('answers 404 for a file that is not there, and never the page of the app', async () => {
    const res = await fetch(`${base}/app/nothing.json`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).not.toContain('<html');
  });

  it('answers 404 for a folder', async () => {
    expect((await fetch(`${base}/app`)).status).toBe(404);
    expect((await fetch(`${base}/app/`)).status).toBe(404);
  });

  it('never reads outside its folder', async () => {
    for (const path of ['/../outside-secret.json', '/%2e%2e/outside-secret.json', '/app/..%2f..%2foutside-secret.json', '/app/%00.json']) {
      // fetch tidies "/../" itself, so ask with the raw path
      const res = await rawGet(path);
      expect(res.status, path).toBe(404);
      expect(res.body).not.toContain('secret');
    }
  });

  it('zips text and binary data on the way when the browser accepts that', async () => {
    const zipped = await rawGet('/maps.json', { 'accept-encoding': 'gzip, br' });
    expect(zipped.status).toBe(200);
    expect(zipped.headers['content-encoding']).toBe('gzip');
    expect(zipped.headers['vary']).toBe('Accept-Encoding');
    expect(JSON.parse(gunzipSync(zipped.raw).toString('utf8')).maps).toEqual([]);

    const bin = await rawGet('/app/timeline.bin', { 'accept-encoding': 'gzip' });
    expect(bin.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(bin.raw).length).toBe(3000);

    const plain = await rawGet('/maps.json', { 'accept-encoding': 'identity' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers['content-length']).toBe(String(plain.raw.length));
  });

  it('leaves pictures and very small files as they are', async () => {
    const picture = await rawGet('/tiles/a.webp', { 'accept-encoding': 'gzip' });
    expect(picture.headers['content-type']).toBe('image/webp');
    expect(picture.headers['content-encoding']).toBeUndefined();
    expect(picture.raw.length).toBe(2000);
    const small = await rawGet('/small.json', { 'accept-encoding': 'gzip' });
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(small.body).toBe('{}');
  });

  it('says so when a building tile is already zipped on disk', async () => {
    const plain = await rawGet('/tiles/buildings/12/1/2/3.pbf', { 'accept-encoding': 'identity' });
    expect(plain.headers['content-type']).toBe('application/x-protobuf');
    expect(plain.headers['content-encoding']).toBeUndefined();
    const zippedOnDisk = await rawGet('/tiles/buildings/12/1/2/4.pbf', { 'accept-encoding': 'gzip' });
    expect(zippedOnDisk.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(zippedOnDisk.raw).length).toBe(2000);
  });

  it('answers a question about a file (HEAD) without the file', async () => {
    const res = await fetch(`${base}/app/timeline.bin`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  it('says "not changed" when the browser already has this version', async () => {
    const first = await rawGet('/maps.json');
    const etag = first.headers['etag'] as string;
    expect(etag).toBeTruthy();
    const again = await rawGet('/maps.json', { 'if-none-match': etag });
    expect(again.status).toBe(304);
    expect(again.raw.length).toBe(0);
  });

  it('refuses anything but reading', async () => {
    const res = await fetch(`${base}/maps.json`, { method: 'POST', body: 'x' });
    expect(res.status).toBe(405);
  });

  it('ignores what follows a question mark', async () => {
    expect((await fetch(`${base}/small.json?v=2`)).status).toBe(200);
  });
});

/** One GET with the path exactly as written, and the bytes exactly as sent. */
async function rawGet(path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; raw: Buffer; body: string }> {
  const { request } = await import('node:http');
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, path, method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, raw, body: raw.toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}
