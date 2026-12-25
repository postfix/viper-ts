export function h(x: bigint): bigint {
  return x + 1n;
}

export function g(x: bigint): bigint {
  return h(x) + 1n;
}

export function f(x: bigint): bigint {
  return g(x) + 1n;
}
