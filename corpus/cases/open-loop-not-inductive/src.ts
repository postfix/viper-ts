export function f(n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    i = i === 7n ? 101n : i + 2n;
  }
  return i;
}
