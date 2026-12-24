export function f(x: number): number {
  let r = x;
  {
    let r = 5;
    r = r + 1;
  }
  x = 7;
  return r;
}
