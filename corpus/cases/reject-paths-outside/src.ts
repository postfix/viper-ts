import type { Integer } from "@lib/types";

export function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

export type Result = Integer;
