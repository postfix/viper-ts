export function f(a: bigint[], v: bigint): bigint {
  let i = 1;
  while (i < a.length) {
    a[i] = v;
    i++;
  }
  return 0n;
}
