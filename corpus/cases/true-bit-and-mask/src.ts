export function f(x: bigint): bigint {
  return x & 255n;
}
export function g(): boolean {
  return ((-1n & 255n) === 255n) &&
    ((256n & 255n) === 0n) &&
    ((255n & -256n) === 0n) &&
    ((-7n & 7n) === 1n) &&
    ((18446744073709551621n & 15n) === 5n) &&
    ((9n & 0n) === 0n);
}
