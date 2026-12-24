interface Cell { value: bigint }

export function f(a: Cell, b: Cell): bigint {
  a = b;
  a.value = 7n;
  return b.value;
}
