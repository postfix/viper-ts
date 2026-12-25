export function g(x: bigint): bigint {
  return x;
}

export function f(n: bigint): bigint {
  return g?.(n);
}
