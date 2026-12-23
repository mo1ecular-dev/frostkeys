function hash(n: number, seed: number): number {
  let h = Math.imul(n ^ Math.imul(seed + 101, 0x9e3779b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/** Smooth, repeatable 0..1 noise along a line. */
export function noise(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = hash(i, seed);
  return a + (hash(i + 1, seed) - a) * f * f * (3 - 2 * f);
}
