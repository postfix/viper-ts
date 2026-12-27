export function f(a: [bigint | null]): bigint {
  if (a[0] === null) return 0n;
  return a[0]!;
}
