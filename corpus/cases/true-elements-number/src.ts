export function f(a: number[]): number {
  const c = [0 / 0, -0];
  c[0] = a[0]!;
  return c[1]!;
}
