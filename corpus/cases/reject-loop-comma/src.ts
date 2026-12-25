export function f(n: bigint): bigint {
  let i = 0n;
  let j = 0n;
  for (; i < n; i = i + 1n, j = j + 1n) { }
  return j;
}
