import { LIMIT, ON, TAG } from "./limits.js";

export function f(x: number): number {
  return ON && TAG === "t" && x > LIMIT ? LIMIT : x;
}
