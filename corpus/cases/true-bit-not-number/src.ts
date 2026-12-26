export function f(x: number): number {
  return ~x;
}
export function g(): boolean {
  return (~2147483648 === 2147483647) &&
    (~4294967297 === -2) &&
    (~5 === -6) &&
    (~(1 / 0) === -1) &&
    (~(0 / 0) === -1) &&
    (~-1.9 === 0) &&
    (1 / ~-1 > 0) &&
    (1 / ~4294967295 > 0);
}
