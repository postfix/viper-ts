export function f(n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    const k = 1n;
    i = i + k;
  }
  return i;
}
