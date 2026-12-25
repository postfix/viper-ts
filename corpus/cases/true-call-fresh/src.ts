interface Cell { value: bigint }

export function bump(a: Cell): bigint {
  a.value = a.value + 1n;
  return a.value;
}

export function f(): bigint {
  const c: Cell = { value: 1n };
  bump(c);
  return c.value;
}
