export function f(a: bigint[]): bigint {
  let s = 0n;
  for (let i = a.length - 1; i >= 0; i--) {
    s += a[i]!;
  }
  return s;
}
