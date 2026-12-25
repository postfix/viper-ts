export function g(n: bigint): bigint {
  return n > 0n ? h(n - 1n) : 0n;
}

export function h(n: bigint): bigint {
  return n > 0n ? g(n - 1n) : 0n;
}

export function f(n: bigint): bigint {
  return g(n);
}
