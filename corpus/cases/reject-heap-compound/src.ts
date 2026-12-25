interface Cell { value: bigint }

export function f(a: Cell): bigint {
  return a.value += 1n;
}
