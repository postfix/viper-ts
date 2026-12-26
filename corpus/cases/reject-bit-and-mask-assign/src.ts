export function f(x: bigint): bigint {
  let r = x;
  r &= 254n;
  return r;
}
