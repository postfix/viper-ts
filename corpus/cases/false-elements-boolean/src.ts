export function f(a: boolean[]): boolean {
  const c = [true, false];
  c[0] = a[0]!;
  return c[1]!;
}
