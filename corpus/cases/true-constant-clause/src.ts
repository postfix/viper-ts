import { LOW } from "./limits.js";

const HIGH = 100n;

export function inside(x: bigint): bigint {
  return x;
}

export function outside(x: bigint): bigint {
  return inside(x);
}
