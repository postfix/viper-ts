export function f(n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    i = i + 1n;
  }
  const k = i;
  return k;
}
