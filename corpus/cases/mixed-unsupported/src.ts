export function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

export function countDown(x: bigint): bigint {
  while (x > 0n) {
    x = x - 1n;
    if (x < 0n) {
      break;
    }
  }
  return x;
}
