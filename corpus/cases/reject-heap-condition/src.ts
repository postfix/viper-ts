interface Cell { value: bigint }

export function f(a: Cell): bigint {
  return a ? 1n : 0n;
}
