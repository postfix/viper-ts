export function f(n: bigint): bigint {
  let c = 0n;
  while (n > 0n) {
    n--;
    ++c;
  }
  return c;
}
