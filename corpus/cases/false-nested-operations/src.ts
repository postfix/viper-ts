export function product(x: bigint): bigint {
  const y = (x + 1n) * (x - 1n);
  return y;
}
