export function f(x: bigint): bigint {
  let r = x;
  r <<= 4n;
  return r;
}
