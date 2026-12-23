export function abs(x: bigint): bigint {
  // @ts-ignore
  const wrong: boolean = x;
  return x < 0n ? -x : x;
}
