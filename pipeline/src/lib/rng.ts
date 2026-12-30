/**
 * Seeded random numbers (mulberry32). The same seed always gives the same series,
 * so samples in reports can be drawn again.
 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `n` distinct items of `items`, picked with the seeded generator (partial Fisher-Yates shuffle).
 * The input is left as it is. Asking for more than there are returns every item once.
 * The result depends on the order of `items`: sort them first when that order is not fixed.
 */
export function sampleN<T>(items: T[], n: number, seed: number): T[] {
  const count = Math.max(0, Math.min(Math.floor(n), items.length));
  const pool = items.slice();
  const random = seededRandom(seed);
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    const picked = pool[j];
    pool[j] = pool[i];
    pool[i] = picked;
  }
  pool.length = count;
  return pool;
}
