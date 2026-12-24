interface Cell { value: bigint }

export function f(a: Cell, b: Cell): bigint {
  if (a === b && a.value > 0n) {
    return 1n;
  }
  return 0n;
}
