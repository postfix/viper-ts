export function clamp(x: bigint, lo: bigint, hi: bigint): bigint {
  if (x < lo) {
    return lo;
  } else {
    if (x > hi) {
      return hi;
    } else {
      return x;
    }
  }
}
