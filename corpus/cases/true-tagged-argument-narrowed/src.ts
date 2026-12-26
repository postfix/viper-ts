export function g(a: bigint): bigint {
  return a;
}
export function f(x: bigint | null): bigint {
  return x === null ? 0n : g(x);
}
