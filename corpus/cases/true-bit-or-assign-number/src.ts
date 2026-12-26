export function f(x: number): number {
  let r = x; r |= 1; return r;
}
export function g(): boolean {
  let r0: number = 6; r0 |= 3;
  let r1: number = 1 / 0; r1 |= 1;
  let r2: number = 0 / 0; r2 |= 1;
  let r3: number = 2147483648; r3 |= 0;
  let r4: number = 4294967297; r4 |= 0;
  let r5: number = -1.9; r5 |= 0;
  let r6: number = -0; r6 |= 0;
  let r7: number = -0; r7 |= -0;
  return (r0 === 7) &&
    (r1 === 1) &&
    (r2 === 1) &&
    (r3 === -2147483648) &&
    (r4 === 1) &&
    (r5 === -1) &&
    (1 / r6 > 0) &&
    (1 / r7 > 0);
}
