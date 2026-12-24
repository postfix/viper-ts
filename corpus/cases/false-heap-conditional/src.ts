interface Cell { value: bigint }

export function f(a: Cell, b: Cell, p: boolean): bigint {
  const c = p ? a : b;
  c.value = 9n;
  return p ? a.value : b.value;
}
