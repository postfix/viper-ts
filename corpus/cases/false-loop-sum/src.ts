export function f(n: bigint): bigint {
  let s = 0n;
  for (let i = 0n; i < n; i = i + 1n) {
    s = s + i;
  }
  return s;
}
