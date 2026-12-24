interface Cell { value: bigint }

export function f(n: bigint, p: boolean): bigint {
  const value = n;
  let c: Cell = { value };
  if (p) {
    const value = n + 1n;
    c = { value };
  }
  return c.value;
}
