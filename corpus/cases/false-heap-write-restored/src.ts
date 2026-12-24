interface Cell { value: bigint }

export function f(a: Cell): bigint {
  const t = a.value;
  a.value = t + 1n;
  a.value = t;
  return 0n;
}
