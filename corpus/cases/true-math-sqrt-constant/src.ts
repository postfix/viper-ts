export function root(x: number): number {
  return Math.sqrt(x);
}
export function circle(x: number): number {
  return Math.PI * x;
}
export function constants(x: number): number {
  return x === 0 ? Math.E : x === 1 ? Math.LN2 : x === 2 ? Math.LN10 : x === 3 ? Math.LOG2E : x === 4 ? Math.LOG10E : x === 5 ? Math.SQRT1_2 : Math.SQRT2;
}
