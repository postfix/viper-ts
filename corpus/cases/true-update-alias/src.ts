interface Cell { value: bigint }

export function f(a: Cell, b: Cell): bigint {
  a.value++;
  b.value += 2n;
  return a.value;
}
