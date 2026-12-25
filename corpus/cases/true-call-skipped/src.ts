interface Cell { value: bigint }

export function bump(a: Cell): bigint {
  a.value = a.value + 1n;
  return a.value;
}

export function f(a: Cell, p: boolean): bigint {
  if (p && bump(a) > 0n) {
    return 1n;
  }
  return 0n;
}
