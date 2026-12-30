import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openJsonlWriter, readJsonl, readLines, readZipEntries, writeFileAtomic } from '../../src/lib/files.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'files-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function collect<T>(gen: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of gen) out.push(item);
  return out;
}

describe('readLines', () => {
  it('reads a plain file, with or without a final line break', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    writeFileSync(join(dir, 'b.txt'), 'one\ntwo\nthree');
    expect(await collect(readLines(join(dir, 'a.txt')))).toEqual(['one', 'two', 'three']);
    expect(await collect(readLines(join(dir, 'b.txt')))).toEqual(['one', 'two', 'three']);
  });

  it('keeps empty lines in the middle and drops carriage returns', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\r\n\r\nthree\r\n');
    expect(await collect(readLines(join(dir, 'a.txt')))).toEqual(['one', '', 'three']);
  });

  it('gives nothing for an empty file', async () => {
    writeFileSync(join(dir, 'empty.txt'), '');
    expect(await collect(readLines(join(dir, 'empty.txt')))).toEqual([]);
  });

  it('reads a .gz file transparently', async () => {
    writeFileSync(join(dir, 'a.txt.gz'), gzipSync('één\ntwee\n'));
    expect(await collect(readLines(join(dir, 'a.txt.gz')))).toEqual(['één', 'twee']);
  });

  it('reads a .gz file made of several gzip parts', async () => {
    writeFileSync(join(dir, 'parts.gz'), Buffer.concat([gzipSync('one\ntw'), gzipSync('o\nthree\n')]));
    expect(await collect(readLines(join(dir, 'parts.gz')))).toEqual(['one', 'two', 'three']);
  });

  it('keeps long lines and characters of several bytes whole across read blocks', async () => {
    const line = 'Römmler ünd Jonas – ' + 'é'.repeat(50_000);
    const lines = Array.from({ length: 40 }, (_, i) => `${i} ${line}`);
    writeFileSync(join(dir, 'big.txt'), lines.join('\n') + '\n');
    writeFileSync(join(dir, 'big.txt.gz'), gzipSync(lines.join('\n') + '\n'));
    expect(await collect(readLines(join(dir, 'big.txt')))).toEqual(lines);
    expect(await collect(readLines(join(dir, 'big.txt.gz')))).toEqual(lines);
  });

  it('fails on a cut-off .gz file instead of ending quietly', async () => {
    const whole = gzipSync(Array.from({ length: 5000 }, (_, i) => `line ${i} ${Math.sin(i)}`).join('\n'));
    writeFileSync(join(dir, 'cut.gz'), whole.subarray(0, Math.floor(whole.length / 2)));
    await expect(collect(readLines(join(dir, 'cut.gz')))).rejects.toThrow();
  });

  it('fails on a missing file', async () => {
    await expect(collect(readLines(join(dir, 'nope.txt')))).rejects.toThrow();
  });

  it('can be stopped early', async () => {
    writeFileSync(join(dir, 'a.txt.gz'), gzipSync(Array.from({ length: 100_000 }, (_, i) => `line ${i}`).join('\n')));
    const seen: string[] = [];
    for await (const l of readLines(join(dir, 'a.txt.gz'))) {
      seen.push(l);
      if (seen.length === 3) break;
    }
    expect(seen).toEqual(['line 0', 'line 1', 'line 2']);
  });
});

describe('JSONL', () => {
  const records = [
    { id: 'saa:010005000555', title: 'Centraal Station', makers: ['E. Catz', 'Römmler und Jonas'], yearFrom: 1890 },
    { id: 'saa:000000091001', title: 'Keizersgracht 467\nwith a line break', makers: [], nested: { a: [1, 2, 3] } },
  ];

  it('round trip through a .gz file', async () => {
    const path = join(dir, 'records', 'saa.jsonl.gz');
    const w = openJsonlWriter(path);
    for (const r of records) await w.write(r);
    await w.close();
    expect(await collect(readJsonl(path))).toEqual(records);
    // really gzip, one JSON document per line
    const text = gunzipSync(readFileSync(path)).toString('utf8');
    expect(text.split('\n')).toHaveLength(3);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('round trip through a plain file', async () => {
    const path = join(dir, 'plain.jsonl');
    const w = openJsonlWriter(path);
    for (const r of records) await w.write(r);
    await w.close();
    expect(await collect(readJsonl(path))).toEqual(records);
    expect(readFileSync(path, 'utf8').split('\n')).toHaveLength(3);
  });

  it('round trip of many records', async () => {
    const path = join(dir, 'many.jsonl.gz');
    const w = openJsonlWriter(path);
    for (let i = 0; i < 50_000; i++) await w.write({ i, text: `record ${i} ${'x'.repeat(i % 50)}` });
    await w.close();
    let n = 0;
    for await (const r of readJsonl<{ i: number }>(path)) {
      expect(r.i).toBe(n);
      n++;
    }
    expect(n).toBe(50_000);
  });

  it('a writer that is not closed leaves no final file', async () => {
    const path = join(dir, 'open.jsonl.gz');
    const w = openJsonlWriter(path);
    await w.write(records[0]);
    await w.write(records[1]);
    expect(existsSync(path)).toBe(false);
    await w.close();
    expect(existsSync(path)).toBe(true);
    expect(existsSync(path + '.tmp')).toBe(false);
  });

  it('keeps the old file until the new one is closed', async () => {
    const path = join(dir, 'replace.jsonl');
    writeFileSync(path, '{"old":true}\n');
    const w = openJsonlWriter(path);
    await w.write({ old: false });
    expect(await collect(readJsonl(path))).toEqual([{ old: true }]);
    await w.close();
    expect(await collect(readJsonl(path))).toEqual([{ old: false }]);
  });

  it('writes an empty file when nothing was written', async () => {
    const path = join(dir, 'none.jsonl.gz');
    await openJsonlWriter(path).close();
    expect(await collect(readJsonl(path))).toEqual([]);
  });

  it('refuses a write after close', async () => {
    const w = openJsonlWriter(join(dir, 'closed.jsonl'));
    await w.close();
    await expect(w.write({ a: 1 })).rejects.toThrow();
  });

  it('skips blank lines and names the line of a broken document', async () => {
    writeFileSync(join(dir, 'gaps.jsonl'), '{"a":1}\n\n   \n{"a":2}\n');
    expect(await collect(readJsonl(join(dir, 'gaps.jsonl')))).toEqual([{ a: 1 }, { a: 2 }]);
    writeFileSync(join(dir, 'broken.jsonl'), '{"a":1}\n{"a":\n');
    await expect(collect(readJsonl(join(dir, 'broken.jsonl')))).rejects.toThrow(/broken\.jsonl.*line 2/);
  });
});

describe('writeFileAtomic', () => {
  it('writes text and bytes, makes the folder, leaves no .tmp file', async () => {
    const a = join(dir, 'deep', 'er', 'a.json');
    await writeFileAtomic(a, '{"ok":true}');
    expect(readFileSync(a, 'utf8')).toBe('{"ok":true}');
    expect(existsSync(a + '.tmp')).toBe(false);
    const b = join(dir, 'b.bin');
    await writeFileAtomic(b, Buffer.from([0, 1, 2, 255]));
    expect([...readFileSync(b)]).toEqual([0, 1, 2, 255]);
  });

  it('replaces an existing file', async () => {
    const a = join(dir, 'a.txt');
    await writeFileAtomic(a, 'first');
    await writeFileAtomic(a, 'second');
    expect(readFileSync(a, 'utf8')).toBe('second');
  });
});

describe('readZipEntries', () => {
  it('reads every file and skips __MACOSX/ and folders', async () => {
    const zip = zipSync({
      '20230920-lps.csv': strToU8('lp,wkt\n1000001,"Point (121964.34 487746.73)"\n'),
      'sub/': new Uint8Array(0),
      'sub/b.txt': strToU8('bée'),
      '__MACOSX/._20230920-lps.csv': strToU8('junk'),
      '__MACOSX/sub/._b.txt': strToU8('junk'),
    });
    const path = join(dir, 'a.zip');
    writeFileSync(path, zip);
    const entries = await readZipEntries(path);
    expect([...entries.keys()].sort()).toEqual(['20230920-lps.csv', 'sub/b.txt']);
    expect(entries.get('sub/b.txt')?.toString('utf8')).toBe('bée');
    expect(Buffer.isBuffer(entries.get('20230920-lps.csv'))).toBe(true);
    expect(entries.get('20230920-lps.csv')?.toString('utf8')).toContain('1000001');
  });

  it('fails on a file that is not a zip', async () => {
    writeFileSync(join(dir, 'not.zip'), 'plain text');
    await expect(readZipEntries(join(dir, 'not.zip'))).rejects.toThrow();
  });
});
