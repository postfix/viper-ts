export function f(m: "a" | "b" | null): "a" | "b" {
  return m === null ? "a" : m;
}
