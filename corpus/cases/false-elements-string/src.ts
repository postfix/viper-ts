export function f(a: string[]): string {
  const c = ["a", ""];
  c[0] = a[0]!;
  return c[1]!;
}
