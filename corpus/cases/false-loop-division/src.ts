export function f(d: bigint): bigint {
  let i = 0n;
  while (i < 10n / d) {
    i = i + 1n;
  }
  return i;
}
