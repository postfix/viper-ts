function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

export function distance(a: bigint, b: bigint): bigint {
  return abs(a - b);
}
