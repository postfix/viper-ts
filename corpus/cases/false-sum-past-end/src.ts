export function f(a: bigint[]): bigint {
  let s = 0n;
  for (let i = 0; i <= a.length; i++) {
    s += a[i]!;
  }
  return s;
}
