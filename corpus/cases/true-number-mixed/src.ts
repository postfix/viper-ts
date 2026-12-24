export function f(n: bigint, vip: boolean, rate: number): number {
  if (n <= 0n) {
    return 0;
  }
  if (vip && n / 2n > 5n) {
    return rate * 0.5;
  }
  return rate + 1;
}
