export function f(n: bigint): bigint {
  let i = 0n;
  let j = 0n;
  for (; i < n; j = i++) { }
  return j;
}
