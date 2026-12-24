interface Cell { value: number }

export function f(a: Cell, b: Cell): bigint {
  a.value = b.value;
  return 0n;
}
