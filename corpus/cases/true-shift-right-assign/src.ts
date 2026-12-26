export function f(x: bigint): bigint {
  let r = x;
  r >>= 2n;
  return r;
}
export function g(): boolean {
  let r0: bigint = -7n;
  r0 >>= 1n;
  let r1: bigint = -1n;
  r1 >>= 100n;
  let r2: bigint = 5n;
  r2 >>= -2n;
  return ((r0) === -4n) &&
    ((r1) === -1n) &&
    ((r2) === 20n);
}
