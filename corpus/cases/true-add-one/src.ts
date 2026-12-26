export function f(a: bigint[], b: bigint[]): bigint {
  let i = 0;
  while (i < a.length) {
    b[i] = a[i]! + 1n;
    i++;
  }
  return 0n;
}
