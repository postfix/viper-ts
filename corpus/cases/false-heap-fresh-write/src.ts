interface Cell { value: bigint }

export function f(a: Cell, p: boolean): bigint {
  let c = a;
  if (p) {
    c = { value: 1n };
  }
  c.value = 5n;
  return c.value;
}
