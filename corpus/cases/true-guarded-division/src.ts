export function divide(a: bigint, b: bigint): bigint {
  if (b === 0n) {
    return 0n;
  }
  return a / b;
}
