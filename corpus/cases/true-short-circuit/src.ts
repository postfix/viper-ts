export function positiveQuotient(a: bigint, b: bigint): boolean {
  return b !== 0n && a / b > 0n;
}
