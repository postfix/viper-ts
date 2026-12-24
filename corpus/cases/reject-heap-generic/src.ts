interface Cell { value: bigint }

export function f(a: Readonly<Cell>): bigint {
  return a.value;
}
