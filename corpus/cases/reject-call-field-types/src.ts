interface Cell { value: bigint }

interface Sample { value: number }

export function g(a: Cell): bigint {
  a.value = 1n;
  return a.value;
}

export function h(a: Sample): number {
  return a.value;
}

export function f(a: Cell, b: Sample): bigint {
  h(b);
  return g(a);
}
