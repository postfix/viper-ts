interface Cell { value: bigint }

export function f(a: Cell, b: Cell, p: boolean): bigint {
  if (p) {
    a.value = 1n;
  } else {
    b.value = 2n;
  }
  return a.value;
}
