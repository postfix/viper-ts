export function f(x: bigint | undefined): bigint {
  return x === null ? 1n : 0n;
}
