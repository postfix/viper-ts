export function f(x: bigint, y: bigint): bigint {
  let q = x;
  q /= y;
  q *= y;
  x %= y;
  q += x;
  return q;
}
