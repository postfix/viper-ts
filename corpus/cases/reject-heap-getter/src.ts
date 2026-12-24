interface Cell { value: bigint }

export function f(a: Cell): bigint {
  const c = { get value() { return 1n; } };
  return c.value;
}
