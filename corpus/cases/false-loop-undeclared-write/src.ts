interface Cell { value: bigint }

export function f(a: Cell, b: Cell, n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    a.value = i;
    i = i + 1n;
  }
  return b.value;
}
