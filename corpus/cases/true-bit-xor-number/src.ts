export function f(x: number): number {
  return x ^ x;
}
export function g(): boolean {
  return ((6 ^ 3) === 5) &&
    (((1 / 0) ^ 1) === 1) &&
    ((2147483648 ^ 0) === -2147483648) &&
    ((4294967297 ^ 2) === 3) &&
    ((-1.9 ^ 0) === -1) &&
    (1 / (-0 ^ 0) > 0) &&
    (1 / (-5 ^ -5) > 0);
}
