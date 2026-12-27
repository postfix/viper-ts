export function f(a: string[], b: ("ready" | "waiting")[]): number {
  return a.length + b.length;
}
