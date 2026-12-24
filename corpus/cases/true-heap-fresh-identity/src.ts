interface Cell { value: bigint }

export function f(a: Cell): boolean {
  const c: Cell = { value: 1n };
  const d: Cell = { value: 1n };
  return c !== d && c !== a;
}
