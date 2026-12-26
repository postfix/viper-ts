export function f(a: bigint[]): bigint {
  let s = 0n;
  for (let i = a.length; i >= 0; i--) {
    s += a[i]!;
  }
  return s;
}
