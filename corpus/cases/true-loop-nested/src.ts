export function f(n: bigint, m: bigint): bigint {
  let c = 0n;
  for (let i = 0n; i < n; i = i + 1n) {
    for (let j = 0n; j < m; j = j + 1n) {
      c = c + 1n;
    }
  }
  return c;
}
