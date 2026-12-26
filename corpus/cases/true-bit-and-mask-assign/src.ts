export function f(x: bigint): bigint {
  let r = x;
  r &= 15n;
  return r;
}
export function g(): boolean {
  let r0: bigint = -1n;
  r0 &= 15n;
  let r1: bigint = 16n;
  r1 &= 15n;
  let r2: bigint = -7n;
  r2 &= 7n;
  let r3: bigint = 35n;
  r3 &= 31n;
  return ((r0) === 15n) &&
    ((r1) === 0n) &&
    ((r2) === 1n) &&
    ((r3) === 3n);
}
