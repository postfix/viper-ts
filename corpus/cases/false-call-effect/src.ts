interface Cell { value: bigint }

export function g(a: Cell): bigint {
  const v = a.value;
  a.value = v + 1n;
  a.value = v;
  return v;
}

export function f(a: Cell): bigint {
  return g(a);
}
