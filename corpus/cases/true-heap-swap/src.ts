interface Cell { value: bigint }

export function f(a: Cell, b: Cell): bigint {
  const t = a.value;
  a.value = b.value;
  b.value = t;
  return 0n;
}
