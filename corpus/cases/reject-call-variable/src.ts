export function g(x: bigint): bigint {
  return x;
}

const k = g;

export function f(n: bigint): bigint {
  return k(n);
}
