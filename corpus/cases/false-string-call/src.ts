export interface Cell { name: string }
export function g(x: string): string {
  return x;
}
export function f(a: Cell, s: string): string {
  const d: Cell = { name: s };
  a.name = g(d.name);
  return a.name;
}
