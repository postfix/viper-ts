export function div(x: bigint, y: bigint): bigint {
  return x / y;
}

export function f(y: bigint): bigint {
  return div(1n, y);
}
