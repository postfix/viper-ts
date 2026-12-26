export function f(x: bigint | null | undefined): bigint {
  if (x === null) {
    return 1n;
  }
  if (x === undefined) {
    return 2n;
  }
  return x;
}
