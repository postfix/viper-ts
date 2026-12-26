export function f(x: bigint, n: bigint): bigint {
  let r = 1n;
  let i = 0n;
  while (i < n) {
    r = r * x;
    i = i + 1n;
  }
  return r;
}
