export function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

const other = (x: bigint): bigint => x;
(abs as any) = other;
