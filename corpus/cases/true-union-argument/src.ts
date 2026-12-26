export function pick(mode: "a" | "b"): bigint {
  return mode === "a" ? 1n : 2n;
}
export function f(m: "a" | "b"): bigint {
  return pick(m);
}
