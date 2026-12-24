export function f(a: { value?: bigint }): bigint {
  if (a.value === 0n) {
    return 0n;
  }
  return 1n;
}
