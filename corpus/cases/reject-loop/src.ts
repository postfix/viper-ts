export function abs(x: bigint): bigint {
  while (x < 0n) {
    x = -x;
  }
  return x < 0n ? -x : x;
}
