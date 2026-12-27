export function fill(a: bigint[], v: bigint): bigint {
  let i = 0;
  while (i < a.length) {
    a[i] = v;
    i++;
  }
  return 0n;
}
export function f(a: bigint[], b: bigint[]): bigint {
  fill(a, 1n);
  return 0n;
}
