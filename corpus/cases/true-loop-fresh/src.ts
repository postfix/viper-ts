interface Cell { value: bigint }

export function f(a: Cell, n: bigint): bigint {
  let c: Cell = { value: 0n };
  let i = 0n;
  while (i < n) {
    c = { value: i * i };
    i = i + 1n;
  }
  return c.value;
}
