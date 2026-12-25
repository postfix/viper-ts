export function f(n: bigint): bigint {
  return n > 0n ? f(n - 1n) : 0n;
}
