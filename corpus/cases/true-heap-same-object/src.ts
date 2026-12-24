interface Cell { value: bigint }

export function f(a: Cell, b: Cell): bigint {
  a.value = 5n;
  return b.value;
}
