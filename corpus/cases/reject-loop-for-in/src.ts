interface Cell { value: bigint }

export function f(a: Cell): bigint {
  for (const k in a) { }
  return 0n;
}
