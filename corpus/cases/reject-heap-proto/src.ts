interface Cell { value: bigint }

export function f(a: Cell): bigint {
  const c = { __proto__: a, value: 1n };
  return c.value;
}
