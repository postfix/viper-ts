export function capped(x: bigint): bigint {
  if (x > 0n) {
    if (x > 10n) {
      return 10n;
    }
    x = x + 1n;
  }
  return x;
}
