export function f(a: { readonly value: bigint }): bigint {
  a.value = 1n;
  return 0n;
}
