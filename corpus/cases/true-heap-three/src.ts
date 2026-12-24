interface Cell { value: bigint }

export function f(a: Cell, b: Cell, c: Cell): bigint {
  a.value = 1n;
  return b.value + c.value;
}
