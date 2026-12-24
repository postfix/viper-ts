interface Cell { value: bigint }

export function f(a: Cell, b: Cell): bigint {
  a.value = b.value;
  b.value = a.value;
  return 0n;
}
