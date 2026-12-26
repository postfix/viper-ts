export function f(a: bigint[]): bigint {
  const c = [1n, 2n];
  c[0] = a[0]!;
  return c[1]!;
}
