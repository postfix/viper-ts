import { MAX as top } from "./barrel.js";

export function clamp(x: bigint): bigint {
  return x > top ? top : x;
}
