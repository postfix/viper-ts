export function f(x: number): number {
  let y = x;
  y--;
  y += 1;
  return y;
}

export function g(n: bigint): bigint {
  let m = n;
  m -= 1n;
  return m;
}
