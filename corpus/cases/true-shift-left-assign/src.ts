export function f(x: bigint): bigint {
  let r = x;
  r <<= 4n;
  return r;
}
export function g(): boolean {
  let r0: bigint = 1n;
  r0 <<= 64n;
  let r1: bigint = -3n;
  r1 <<= 2n;
  let r2: bigint = -5n;
  r2 <<= -1n;
  return ((r0) === 18446744073709551616n) &&
    ((r1) === -12n) &&
    ((r2) === -3n);
}
