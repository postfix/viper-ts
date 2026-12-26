export function f(x: bigint, y: bigint): bigint {
  let r = x; r &= y; return r;
}
