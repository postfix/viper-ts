type Cell = { value: bigint };
export function f(a: [Cell], p: Cell): boolean {
  const b: [Cell] = [p];
  return b[0] === a[0];
}
