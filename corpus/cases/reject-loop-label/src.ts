export function f(n: bigint): bigint {
  let i = 0n;
  outer: while (i < n) {
    i = i + 1n;
  }
  return i;
}
