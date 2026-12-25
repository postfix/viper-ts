export function f(n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    i = i + 1n;
    if (i === 3n) {
      return i;
    }
  }
  return i;
}
