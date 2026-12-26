import { MAX } from "./barrel.js";

export function f(x: bigint): bigint {
  return x > MAX ? MAX : x;
}
