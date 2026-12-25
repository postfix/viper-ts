export function g(x: bigint): bigint {
  return x;
}

export function h(x: bigint): bigint {
  return x + 1n;
}

export function f(n: bigint): bigint {
  return (n > 0n ? g : h)(n);
}
