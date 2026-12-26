import { MAX } from "./limits.js";

export function f(x: bigint): bigint {
  return x > MAX ? MAX : x;
}
