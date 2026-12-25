export function f(a: { value: bigint; m(): bigint }): bigint {
  return a.m();
}
