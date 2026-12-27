export function f(a: bigint[], i: number, j: number): bigint {
  const x = a[i]!;
  const y = a[j]!;
  a[i] = y;
  a[j] = x;
  return 0n;
}
