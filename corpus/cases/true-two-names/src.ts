export function f(a: bigint[]): bigint {
  const c = a;
  a[0] = 1n;
  c[0] = 2n;
  return a[0]!;
}
