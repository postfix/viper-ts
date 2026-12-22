export function abs(x: bigint): bigint {
  return x < -1n ? -x : x;
}
