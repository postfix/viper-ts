export function f(n: bigint): bigint {
  let i = 5n;
  while (i < n) {
    i = i + 1n;
  }
  return i;
}
