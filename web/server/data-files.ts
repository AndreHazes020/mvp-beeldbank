/**
 * Serves the files the pipeline wrote (`data/out/`) at `/data/`, for `npm run dev` and
 * `npm run preview`. The real site will serve the same files from its storage.
 *
 *  - every file gets its right type (`.pbf`, `.webp`, `.bin`, `.geojson`, ...);
 *  - text and binary data are zipped on the way when the browser accepts that;
 *  - a file that is not there is answered with 404, never with the page of the app, so the app
 *    can tell "missing" from "there";
 *  - nothing outside the folder is ever read.
 *
 * Which folder: the environment variable `PHOTO_MAP_DATA` when it is set (the e2e harness points
 * it at its small made-up data), otherwise `data/out/` of this repository.
 *
 * This file runs in Node (the Vite servers), not in the browser.
 */
import { createReadStream, openSync, readSync, closeSync, statSync, type Stats } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';
import type { Plugin } from 'vite';

const TYPES: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.pbf': 'application/x-protobuf',
  '.bin': 'application/octet-stream',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

/** Endings worth zipping: text, and binary data that is not a picture. */
const ZIPPED_ON_THE_WAY = new Set(['.json', '.geojson', '.pbf', '.bin', '.svg', '.html', '.txt', '.csv']);
/** Below this size zipping saves nothing. */
const ZIP_FROM_BYTES = 1024;

/** The content type of a file, by its ending. */
export function typeOf(path: string): string {
  return TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

type Next = (err?: unknown) => void;

/**
 * The request handler. It expects to be mounted at `/data`, so `req.url` is the path below it
 * (`/app/timeline.bin`). It answers every request itself: `next` is never called, so that a
 * missing data file can never fall through to the page of the app.
 */
export function dataFilesHandler(root: string): (req: IncomingMessage, res: ServerResponse, next: Next) => void {
  const base = resolve(root);
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Allow', 'GET, HEAD');
      res.end();
      return;
    }
    const file = fileFor(base, req.url ?? '/');
    const stats = file === undefined ? undefined : statOf(file);
    if (file === undefined || stats === undefined || !stats.isFile()) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end('Not found');
      return;
    }

    // The data changes whenever the pipeline runs: the browser asks every time, and gets
    // "not changed" when its copy is still the file on disk.
    const etag = `"${stats.size.toString(16)}-${Math.round(stats.mtimeMs).toString(16)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === etag) {
      res.statusCode = 304;
      res.end();
      return;
    }

    const ending = extname(file).toLowerCase();
    res.statusCode = 200;
    res.setHeader('Content-Type', typeOf(file));

    // A building tile may already be zipped on disk: say so, and send it as it is.
    if (ending === '.pbf' && startsZipped(file)) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(stats.size));
      send(req, res, file);
      return;
    }

    const accepts = String(req.headers['accept-encoding'] ?? '');
    const zip = ZIPPED_ON_THE_WAY.has(ending) && stats.size >= ZIP_FROM_BYTES && /(^|[,\s])gzip\s*(;(?!\s*q=0(\.0*)?\s*(,|$))|,|$)/i.test(accepts);
    if (zip) {
      res.setHeader('Content-Encoding', 'gzip');
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(file);
      stream.on('error', () => res.destroy());
      stream.pipe(createGzip({ level: 6 })).pipe(res);
      return;
    }
    res.setHeader('Content-Length', String(stats.size));
    send(req, res, file);
  };
}

function send(req: IncomingMessage, res: ServerResponse, file: string): void {
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

/** The file on disk for a request path, or undefined when the path is broken or leads outside the folder. */
function fileFor(base: string, url: string): string | undefined {
  const raw = url.split('?')[0].split('#')[0];
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (path.includes('\0') || path.includes('\\')) return undefined;
  const file = resolve(base, `.${path.startsWith('/') ? '' : '/'}${path}`);
  if (file !== base && !file.startsWith(base + sep)) return undefined;
  return file;
}

function statOf(file: string): Stats | undefined {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
}

/** Whether the file starts with the two bytes every gzip file starts with. */
function startsZipped(file: string): boolean {
  let handle: number | undefined;
  try {
    handle = openSync(file, 'r');
    const first = Buffer.alloc(2);
    return readSync(handle, first, 0, 2, 0) === 2 && first[0] === 0x1f && first[1] === 0x8b;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

/** The folder that is served: `PHOTO_MAP_DATA` when set, else `data/out/` of this repository. */
export function dataRoot(): string {
  const fromEnv = process.env.PHOTO_MAP_DATA;
  if (fromEnv !== undefined && fromEnv !== '') return resolve(fromEnv);
  return resolve(fileURLToPath(new URL('.', import.meta.url)), '../../data/out');
}

/** The Vite plugin: the handler above in the dev server and in the preview server. */
export function dataFiles(): Plugin {
  return {
    name: 'photo-map-data-files',
    configureServer(server) {
      server.middlewares.use('/data', dataFilesHandler(dataRoot()));
    },
    configurePreviewServer(server) {
      server.middlewares.use('/data', dataFilesHandler(dataRoot()));
    },
  };
}
