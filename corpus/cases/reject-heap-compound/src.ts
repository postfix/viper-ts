interface Cell { value: bigint }

export function f(a: Cell): bigint {
  a.value += 1n;
  return a.value;
}
