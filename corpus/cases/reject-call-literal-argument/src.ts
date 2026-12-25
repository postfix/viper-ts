interface Cell { value: bigint }

export function bump(a: Cell): bigint {
  a.value = a.value + 1n;
  return a.value;
}

export function f(n: bigint): bigint {
  return bump({ value: 1n });
}
