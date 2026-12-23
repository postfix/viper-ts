export function shadow(x: bigint): bigint {
  let r = x;
  {
    let r = 5n;
    r = r + 1n;
  }
  return r;
}
