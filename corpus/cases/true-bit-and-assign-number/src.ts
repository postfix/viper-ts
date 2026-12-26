export function f(x: number): number {
  let r = x; r &= 15; return r;
}
export function g(): boolean {
  let r0: number = 6; r0 &= 3;
  let r1: number = -1; r1 &= -2147483648;
  let r2: number = 2147483648; r2 &= -1;
  let r3: number = 4294967297; r3 &= 3;
  let r4: number = 65537; r4 &= 65536;
  let r5: number = 0 / 0; r5 &= -1;
  let r6: number = 1 / 0; r6 &= -1;
  let r7: number = -0; r7 &= -1;
  let r8: number = -8; r8 &= 7;
  let r9: number = -1.9; r9 &= -1;
  return (r0 === 2) &&
    (r1 === -2147483648) &&
    (r2 === -2147483648) &&
    (r3 === 1) &&
    (r4 === 65536) &&
    (r5 === 0) &&
    (r6 === 0) &&
    (1 / r7 > 0) &&
    (1 / r8 > 0) &&
    (r9 === -1);
}
