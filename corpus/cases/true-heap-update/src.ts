interface Cell { value: bigint }

export function f(a: Cell, b: Cell): bigint {
  a.value = a.value + 1n;
  return b.value;
}
