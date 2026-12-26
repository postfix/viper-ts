export function f(x: bigint | undefined): bigint {
  return x === undefined ? 0n : x;
}
