export function f(n: bigint): bigint {
  const value = n + 1n;
  const c = { value };
  return c.value;
}
