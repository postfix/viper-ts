export function g(x: bigint): bigint {
  return x + 1n;
}

export function f(x: bigint): bigint {
  return g(x);
}
