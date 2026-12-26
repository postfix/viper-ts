export interface Cell { v: bigint | null }
export function f(a: Cell, x: bigint | null): bigint | null {
  const d: Cell = { v: x };
  a.v = d.v;
  return a.v;
}
