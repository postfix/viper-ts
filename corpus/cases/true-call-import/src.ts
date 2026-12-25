import { tally } from "./barrel.js";

export function f(n: bigint): bigint {
  return tally(n);
}
