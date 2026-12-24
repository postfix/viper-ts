interface Cell { value: bigint }

export function f(a: Cell): bigint {
  const c = { value: a.value };
  c.value = c.value + 1n;
  return c.value;
}
