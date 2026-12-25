export function count(n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    i = i + 1n;
  }
  return i;
}

export function f(n: bigint): bigint {
  return count(n);
}
