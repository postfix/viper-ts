export function f(x: number): number {
  let r = x; r >>>= 31; return r;
}
export function g(): boolean {
  let r0: number = -8; r0 >>>= 28;
  let r1: number = 1 / 0; r1 >>>= 0;
  let r2: number = -1; r2 >>>= 0;
  let r3: number = 8; r3 >>>= 33;
  let r4: number = 4294967304; r4 >>>= 1;
  let r5: number = -1.9; r5 >>>= 0;
  let r6: number = -0; r6 >>>= 0;
  let r7: number = 1; r7 >>>= 1;
  return (r0 === 15) &&
    (r1 === 0) &&
    (r2 === 4294967295) &&
    (r3 === 4) &&
    (r4 === 4) &&
    (r5 === 4294967295) &&
    (1 / r6 > 0) &&
    (1 / r7 > 0);
}
