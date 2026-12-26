export function f(x: bigint, y: bigint): bigint {
  let r = x; r ^= 255n; return r;
}
