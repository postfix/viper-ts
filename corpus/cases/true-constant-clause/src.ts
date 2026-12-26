import { LOW } from "./limits.js";

const HIGH = 100n;
const HALF = 0.5;
const ON = true;
const TAG = "t";
const NONE = null;
const MISSING = undefined;
const START = 0n;

export function inside(x: bigint): bigint {
  return x;
}

export function outside(x: bigint): bigint {
  return inside(x);
}

export function low(x: bigint): bigint {
  return x;
}

export function num(x: number): number {
  return x;
}

export function flag(b: boolean): boolean {
  return b;
}

export function text(s: string): string {
  return s;
}

export function nil(x: bigint | null): bigint | null {
  return x;
}

export function undef(x: bigint | undefined): bigint | undefined {
  return x;
}

export function count(n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    i = i + 1n;
  }
  return i;
}
