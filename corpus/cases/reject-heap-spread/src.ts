interface Cell { value: bigint }

export function f(a: Cell): bigint {
  const c = { ...a };
  return c.value;
}
