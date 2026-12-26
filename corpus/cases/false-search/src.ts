export function f(a: bigint[], x: bigint): number {
  let i = 1;
  while (i < a.length && a[i] !== x) {
    i++;
  }
  return i < a.length ? i : -1;
}
