interface Cell { value: bigint }

export function bump(a: Cell): bigint {
  a.value = a.value + 1n;
  return a.value;
}

export function f(a: Cell): bigint {
  while (bump(a) < 3n) { }
  return a.value;
}
