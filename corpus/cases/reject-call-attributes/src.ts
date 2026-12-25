import { g } from "./g.js" with { type: "json" };

export function f(n: bigint): bigint {
  return g(n);
}
