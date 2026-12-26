export function set0(a: bigint[]): bigint {
  a[0] = 0n;
  return 0n;
}
export function f(a: bigint[], b: bigint[]): bigint {
  set0(a);
  return b[0]!;
}
