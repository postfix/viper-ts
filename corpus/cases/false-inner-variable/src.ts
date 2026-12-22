export function shadow(x: bigint): bigint {
  let r = x;
  {
    let r = 5n;
  }
  return r;
}
