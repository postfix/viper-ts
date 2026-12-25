export function g(x: bigint): bigint {
  while (x > 0n) {
    x = x - 1n;
    if (x === 3n) {
      break;
    }
  }
  return x;
}
