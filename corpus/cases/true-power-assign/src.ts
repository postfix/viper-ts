export function f(x: bigint): bigint {
  let r = x;
  r **= 3n;
  return r;
}
