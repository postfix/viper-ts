export function sign(x: bigint): bigint {
  if (x > 0n) {
    return 1n;
  }
  if (x < 0n) {
    return -1n;
  }
  return 0n;
}
