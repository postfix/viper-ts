interface Cell { value: bigint }

export function f(a: Cell, b: Cell): bigint {
  return a.value;
}
