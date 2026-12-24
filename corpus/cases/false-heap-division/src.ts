interface Cell { value: bigint }

export function f(a: Cell, n: bigint): bigint {
  return n / a.value;
}
