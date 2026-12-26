export function f(a: number[]): number {
  const c = [a[0]!];
  c[0] = 0 / 0;
  return c[0]!;
}
