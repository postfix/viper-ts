export function f(x: bigint): bigint {
  return ~x;
}
export function g(): boolean {
  return (~0n === -1n) &&
    (~-1n === 0n) &&
    (~5n === -6n) &&
    (~-6n === 5n) &&
    (~18446744073709551616n === -18446744073709551617n);
}
