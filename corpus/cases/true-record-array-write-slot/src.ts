type Cell = { value: bigint };
export function f(a: [Cell], p: Cell): bigint {
  a[0] = p;
  return 0n;
}
