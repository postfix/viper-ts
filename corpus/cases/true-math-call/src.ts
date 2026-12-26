export function unit(x: number): number {
  return x;
}
export function f(x: number): number {
  return unit(Math.abs(x));
}
