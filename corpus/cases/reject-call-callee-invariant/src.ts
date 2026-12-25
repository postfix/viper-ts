export function g(x: bigint): bigint {
  while (x > 0n) {
    x = x - 1n;
  }
  return x;
}

export function f(n: bigint): bigint {
  return g(n);
}
