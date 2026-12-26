export function f(x: number): number {
  let r = x; r >>>= 31; return r;
}
