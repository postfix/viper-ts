export function f(x: number): number {
  let r = x;
  r %= 8;
  return r;
}
export function g(): boolean {
  let r0: number = -7;
  r0 %= 3;
  let r1: number = 5.5;
  r1 %= 3;
  let r2: number = -6;
  r2 %= 3;
  let r3: number = 5;
  r3 %= (1 / 0);
  let r4: number = 7;
  r4 %= 7;
  let r5: number = 100;
  r5 %= 7;
  return (r0 === -1) &&
    (r1 === 2.5) &&
    (1 / (r2) < 0) &&
    (r3 === 5) &&
    (r4 === 0) &&
    (r5 === 2);
}
