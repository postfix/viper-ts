export function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

export function other(x: bigint): bigint {
  return x;
}

(other as any) = (x: bigint): bigint => -x;

export function count(): bigint {
  let abs = 0n;
  abs++;
  return abs;
}
