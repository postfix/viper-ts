export function f(x: number): number {
  let r = x; r <<= 32; return r;
}
export function g(): boolean {
  let r0: number = 1; r0 <<= 32;
  let r1: number = 1 / 0; r1 <<= 1;
  let r2: number = 0 / 0; r2 <<= 1;
  let r3: number = 1; r3 <<= 31;
  let r4: number = 3; r4 <<= 30;
  let r5: number = 4294967297; r5 <<= 1;
  let r6: number = -1.9; r6 <<= 0;
  let r7: number = -0; r7 <<= 0;
  let r8: number = -2147483648; r8 <<= 1;
  return (r0 === 1) &&
    (r1 === 0) &&
    (r2 === 0) &&
    (r3 === -2147483648) &&
    (r4 === -1073741824) &&
    (r5 === 2) &&
    (r6 === -1) &&
    (1 / r7 > 0) &&
    (1 / r8 > 0);
}
