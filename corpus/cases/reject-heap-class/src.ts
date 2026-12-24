class Cell { value: bigint = 0n }

export function f(a: Cell): bigint {
  return a.value;
}
