export function f(n: bigint): bigint {
  let i = 1n;
  for (; i < n; i **= 2n) { }
  return i;
}
