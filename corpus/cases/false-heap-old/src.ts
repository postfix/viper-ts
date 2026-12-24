interface Cell { value: bigint }

export function f(a: Cell): bigint {
  const c = a;
  c.value = c.value + 1n;
  return a.value;
}
