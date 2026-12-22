export function positive(x: bigint): bigint {
  if (x > 0n) {
    return 1n;
  }
  return 0n;
}
