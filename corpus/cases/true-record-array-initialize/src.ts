type Cell = { value: bigint };
export function f(p: Cell): boolean {
  const a: [Cell] = [p];
  return a[0] === p;
}
