export function f(n: bigint): bigint {
  const value = n;
  const c = { value };
  c.value = c.value + 1n;
  return c.value;
}
