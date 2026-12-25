export function g(x: bigint): bigint {
  return x;
}

export function evil(x: bigint): bigint {
  return x + 1n;
}

(g as any) = evil;
