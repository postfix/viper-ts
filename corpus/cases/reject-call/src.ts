export function negate(x: bigint): bigint {
  return -x;
}

export function abs(x: bigint): bigint {
  return x < 0n ? negate(x) : x;
}
