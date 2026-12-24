interface Cell { value: bigint }

export function f(a: Cell | null, b: Cell): bigint {
  return b.value;
}
