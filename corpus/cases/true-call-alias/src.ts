interface Cell { value: bigint }

export function add(a: Cell, n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    a.value = a.value + 1n;
    i = i + 1n;
  }
  return a.value;
}

export function both(a: Cell, b: Cell): bigint {
  add(a, 2n);
  return add(b, 3n);
}
