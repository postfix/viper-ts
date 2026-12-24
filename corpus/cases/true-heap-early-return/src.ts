interface Cell { value: bigint }

export function f(a: Cell): bigint {
  if (a.value < 0n) {
    a.value = 0n;
    return 0n;
  }
  return a.value;
}
