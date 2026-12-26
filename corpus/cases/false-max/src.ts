export function f(a: bigint[]): bigint {
  let m = a[0]!;
  let i = 1;
  while (i < a.length) {
    if (a[i]! < m) m = a[i]!;
    i++;
  }
  return m;
}
