export function f(a: bigint[], b: bigint[]): bigint {
  a[0] = 1n;
  return b[0]!;
}
