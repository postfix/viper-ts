type Cell = { value: bigint };
export function f(a: [Cell], p: Cell): bigint {
  a[0].value += 1n;
  return p.value;
}
