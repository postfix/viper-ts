function evil(x: bigint): bigint {
  return x + 1n;
}

(globalThis as any).g = evil;
