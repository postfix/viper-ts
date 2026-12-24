export function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

export function swap(): void {
  [(abs as unknown)] = [(x: bigint): bigint => x];
}

swap();
