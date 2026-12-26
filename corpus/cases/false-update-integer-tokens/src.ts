export function f(n: bigint): bigint {
  let m = n;
  m--;
  m -= 1n;
  m *= 3n;
  m %= 5n;
  return m;
}
