export function f(x: bigint): bigint {
  return x << 3n;
}
export function g(): boolean {
  return ((1n << 64n) === 18446744073709551616n) &&
    ((-3n << 2n) === -12n) &&
    ((5n << -1n) === 2n) &&
    ((-5n << -1n) === -3n) &&
    ((1n << 0n) === 1n) &&
    ((0n << 9n) === 0n);
}
