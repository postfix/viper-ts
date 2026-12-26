export function f(x: bigint): bigint {
  return x >> 1n;
}
export function g(): boolean {
  return ((-7n >> 1n) === -4n) &&
    ((7n >> 1n) === 3n) &&
    ((-1n >> 100n) === -1n) &&
    ((5n >> -2n) === 20n) &&
    ((18446744073709551616n >> 64n) === 1n) &&
    ((-8n >> 0n) === -8n);
}
