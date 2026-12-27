export function f(a: bigint[], x: bigint): number {
  let i = 0;
  while (i < a.length && a[i] !== x) {
    i++;
  }
  return i < a.length ? i : -1;
}
