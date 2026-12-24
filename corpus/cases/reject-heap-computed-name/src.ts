interface Cell { value: bigint }

export function f(a: Cell): bigint {
  const c = { ["value"]: 1n };
  return c.value;
}
