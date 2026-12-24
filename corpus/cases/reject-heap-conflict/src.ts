interface Cell { value: bigint }

export function f(a: Cell, b: { value: number }): bigint {
  return a.value;
}
