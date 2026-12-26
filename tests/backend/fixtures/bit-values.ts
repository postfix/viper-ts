// The numbers with which the bitwise operators and shifts are compared with Node: the edges of ToInt32 and of
// the shift count, and pairs from a fixed seed.

// The exponents at which the conversion changes its case: below 1023, 1023 to 1074, 1075 to 1106, 1107 and above.
export const EDGES: number[] = [
  0, -0, 1, -1, 0.5, -0.5, 1.9, -1.9, 5e-324, 31, 32, 33, -32,
  2 ** 31 - 1, 2 ** 31, -(2 ** 31), -(2 ** 31) - 1, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 5, -(2 ** 32) - 5,
  2 ** 52 + 1, 2 ** 53 + 2, 2 ** 63, (2 ** 52 + 1) * 2 ** 31, -((2 ** 52 + 1) * 2 ** 31), 2 ** 84, 1e21, -1e21, 1e308,
  NaN, Infinity, -Infinity,
];

// mulberry32: a seeded generator, so that every run has the same pairs.
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Numbers of every kind: from random bits, small integers, halves, and large integers around 2^32 and 2^84. */
export function randomNumbers(count: number, seed: number): number[] {
  const next = random(seed);
  const view = new DataView(new ArrayBuffer(8));
  const kinds = [
    () => {
      view.setUint32(0, next() * 2 ** 32);
      view.setUint32(4, next() * 2 ** 32);
      return view.getFloat64(0);
    },
    () => Math.floor(next() * 200) - 100,
    () => Math.floor(next() * 2 ** 34) - 2 ** 33 + 0.5,
    () => (Math.floor(next() * 2 ** 32) - 2 ** 31) * 2 ** Math.floor(next() * 60),
  ];
  return Array.from({ length: count }, (_, i) => kinds[i % kinds.length]!());
}
