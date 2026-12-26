export function f(x: number): number {
  let r = x; r ^= r; return r;
}
export function g(): boolean {
  let r0: number = 6; r0 ^= 3;
  let r1: number = 1 / 0; r1 ^= 1;
  let r2: number = 2147483648; r2 ^= 0;
  let r3: number = 4294967297; r3 ^= 2;
  let r4: number = -1.9; r4 ^= 0;
  let r5: number = -0; r5 ^= 0;
  let r6: number = -5; r6 ^= -5;
  return (r0 === 5) &&
    (r1 === 1) &&
    (r2 === -2147483648) &&
    (r3 === 3) &&
    (r4 === -1) &&
    (1 / r5 > 0) &&
    (1 / r6 > 0);
}
