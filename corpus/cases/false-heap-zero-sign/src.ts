interface Cell { value: number }

export function f(a: Cell): number {
  a.value = 0;
  return a.value;
}
