interface Cell { value: bigint }

export function f(a: Cell): boolean {
  const c = { value: a.value };
  return c === a;
}
