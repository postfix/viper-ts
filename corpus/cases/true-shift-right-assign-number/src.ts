export function f(x: number): number {
  let r = x; r >>= 31; return r;
}
export function g(): boolean {
  let r0: number = -8; r0 >>= 1;
  let r1: number = 1 / 0; r1 >>= 1;
  let r2: number = 0 / 0; r2 >>= 1;
  let r3: number = -7; r3 >>= 1;
  let r4: number = 8; r4 >>= 33;
  let r5: number = 2147483648; r5 >>= 31;
  let r6: number = 4294967304; r6 >>= 1;
  let r7: number = -1.9; r7 >>= 0;
  let r8: number = -0; r8 >>= 0;
  let r9: number = 1; r9 >>= 1;
  return (r0 === -4) &&
    (r1 === 0) &&
    (r2 === 0) &&
    (r3 === -4) &&
    (r4 === 4) &&
    (r5 === -1) &&
    (r6 === 4) &&
    (r7 === -1) &&
    (1 / r8 > 0) &&
    (1 / r9 > 0);
}
