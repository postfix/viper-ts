export function g(a: bigint | null): bigint {
  return a === null ? 0n : a;
}
export function f(x: bigint): bigint {
  return g(x);
}
