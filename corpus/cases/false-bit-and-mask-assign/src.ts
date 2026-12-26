export function f(x: bigint): bigint {
  let r = x;
  r &= 15n;
  return r;
}
