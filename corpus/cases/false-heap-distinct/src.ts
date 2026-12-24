interface Cell { value: bigint }

export function f(a: Cell, b: Cell): boolean {
  return a !== b;
}
