/**
 * File helpers: streamed line reading (gzip by extension), JSON Lines, zip archives,
 * and writes that never leave a half-written file under the final name.
 */
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { once } from 'node:events';
import { dirname } from 'node:path';
import { type Readable, type Writable, pipeline as pipelineCallback } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { createGunzip, createGzip } from 'node:zlib';
import { unzipSync } from 'fflate';

const READ_BLOCK = 1 << 20;
const WRITE_BLOCK = 1 << 18;

function stripCr(line: string): string {
  return line.length > 0 && line.charCodeAt(line.length - 1) === 13 ? line.slice(0, -1) : line;
}

/**
 * The lines of a text file, one at a time, without the line break. A path that ends in `.gz` is
 * unpacked on the way. Empty lines are kept, except the empty end after a final line break.
 * A cut-off gzip file ends with an error, not quietly.
 */
export async function* readLines(path: string): AsyncGenerator<string> {
  const file = createReadStream(path, { highWaterMark: READ_BLOCK });
  let source: Readable = file;
  if (path.endsWith('.gz')) {
    const gunzip = createGunzip({ chunkSize: READ_BLOCK });
    pipelineCallback(file, gunzip, () => {}); // passes a read error on to the consumer below
    source = gunzip;
  }
  const decoder = new StringDecoder('utf8');
  let rest = '';
  try {
    for await (const chunk of source) {
      const text = rest + decoder.write(chunk as Buffer);
      let start = 0;
      for (;;) {
        const lineEnd = text.indexOf('\n', start);
        if (lineEnd < 0) break;
        yield stripCr(text.slice(start, lineEnd));
        start = lineEnd + 1;
      }
      rest = text.slice(start);
    }
    rest += decoder.end();
    if (rest.length > 0) yield stripCr(rest);
  } finally {
    source.destroy();
    file.destroy();
  }
}

/** The documents of a JSON Lines file (`.gz` by extension). Blank lines are skipped. */
export async function* readJsonl<T>(path: string): AsyncGenerator<T> {
  let lineNumber = 0;
  for await (const line of readLines(path)) {
    lineNumber++;
    if (line.length === 0 || (line.charCodeAt(0) <= 32 && line.trim() === '')) continue;
    let value: T;
    try {
      value = JSON.parse(line) as T;
    } catch (e) {
      throw new Error(`${path}: line ${lineNumber} is not valid JSON (${(e as Error).message})`);
    }
    yield value;
  }
}

/**
 * Writes JSON Lines, gzip when the path ends in `.gz`. Everything goes to `<path>.tmp`;
 * the final name appears only when `close()` has finished, so a run that stops half way
 * leaves the previous file (or no file) in place.
 */
export function openJsonlWriter(path: string): { write(o: unknown): Promise<void>; close(): Promise<void> } {
  const tmp = path + '.tmp';
  mkdirSync(dirname(path), { recursive: true });
  const file = createWriteStream(tmp);
  const gzip = path.endsWith('.gz') ? createGzip() : null;
  const sink: Writable = gzip ?? file;
  const done: Promise<void> = gzip ? pipeline(gzip, file) : finished(file);
  let failure: Error | null = null;
  done.catch((e: Error) => {
    failure = failure ?? e;
  });

  let pending: string[] = [];
  let pendingLength = 0;
  let closed = false;

  const flush = async (): Promise<void> => {
    if (pending.length === 0) return;
    const block = pending.join('');
    pending = [];
    pendingLength = 0;
    if (!sink.write(block)) await once(sink, 'drain');
  };

  return {
    async write(o: unknown): Promise<void> {
      if (closed) throw new Error(`${path}: write after close`);
      if (failure) throw failure;
      const line = JSON.stringify(o) + '\n';
      pending.push(line);
      pendingLength += line.length;
      if (pendingLength >= WRITE_BLOCK) await flush();
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      if (!failure) await flush();
      sink.end();
      await done;
      await fsp.rename(tmp, path);
    },
  };
}

/** Writes `<path>.tmp` and renames it, so `path` is either the old content or the whole new content. */
export async function writeFileAtomic(path: string, data: Buffer | string): Promise<void> {
  const tmp = path + '.tmp';
  await fsp.mkdir(dirname(path), { recursive: true });
  try {
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, path);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** Every file in a zip archive, by its name inside the archive. Folders and `__MACOSX/` entries are skipped. */
export async function readZipEntries(path: string): Promise<Map<string, Buffer>> {
  const data = await fsp.readFile(path);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, {
      filter: (f) => !f.name.endsWith('/') && !f.name.split('/').includes('__MACOSX'),
    });
  } catch (e) {
    throw new Error(`${path}: cannot read as zip (${(e as Error).message})`);
  }
  const entries = new Map<string, Buffer>();
  for (const [name, bytes] of Object.entries(files)) {
    entries.set(name, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  }
  return entries;
}
