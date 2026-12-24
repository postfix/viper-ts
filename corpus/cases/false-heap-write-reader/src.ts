interface Cell { value: bigint }

export function f(a: Cell): bigint {
  a.value = a.value;
  return 0n;
}
