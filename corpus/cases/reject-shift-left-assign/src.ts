export function f(x: bigint): bigint {
  let r = x;
  return (r <<= 1n);
}
