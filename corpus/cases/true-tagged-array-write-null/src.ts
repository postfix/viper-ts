export function f(a: [bigint | null]): bigint {
  a[0] = null;
  return a[0] === null ? 1n : 0n;
}
