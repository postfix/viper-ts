export function f(a: bigint[], b: bigint[], p: boolean): bigint {
  let c = a;
  c = p ? a : b;
  return c[0]!;
}
