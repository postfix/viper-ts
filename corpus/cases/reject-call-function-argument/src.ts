export function h(x: bigint): bigint {
  return x;
}

export function g(k: (x: bigint) => bigint): bigint {
  return 0n;
}

export function f(n: bigint): bigint {
  return g(h);
}
