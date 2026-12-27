export function f(x: bigint): bigint {
  let r = x;
  r >>= 2n;
  return r;
}
