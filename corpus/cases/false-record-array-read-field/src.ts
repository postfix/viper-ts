type Cell = { value: bigint };
export function f(a: [Cell]): bigint {
  return a[0].value;
}
