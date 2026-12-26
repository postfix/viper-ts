import { BIG, HALF, MISSING, NONE, ON, TAG } from "./limits.js";

export function big(): bigint {
  return BIG;
}

export function half(): number {
  return HALF;
}

export function on(): boolean {
  return ON;
}

export function tag(): string {
  return TAG;
}

export function none(b: boolean, x: bigint): bigint | null {
  return b ? x : NONE;
}

export function missing(b: boolean, x: bigint): bigint | undefined {
  return b ? x : MISSING;
}
