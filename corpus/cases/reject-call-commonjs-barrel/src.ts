import { count } from "./sub/barrel.js";

export function f(n: bigint): bigint {
  return count(n);
}
