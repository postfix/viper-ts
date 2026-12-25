interface Cell { value: bigint }

export function bump(a: Cell): bigint {
  a.value++;
  return a.value;
}

export function f(a: Cell): bigint {
  a.value += bump(a);
  return a.value;
}
