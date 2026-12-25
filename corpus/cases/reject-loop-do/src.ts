export function f(n: bigint): bigint {
  let i = 0n;
  do {
    i = i + 1n;
  } while (i < n);
  return i;
}
