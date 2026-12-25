export function g(v: bigint | null): bigint | null {
  return v;
}
export function f(x: bigint | undefined, b: boolean): bigint | null {
  let y: bigint | null = null;
  if (x !== undefined) y = x;
  const z = g(y);
  return b ? z : null;
}
