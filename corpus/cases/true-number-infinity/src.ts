export function f(x: number): boolean {
  const most = 1.7976931348623157e308;
  return x >= -most && x <= most;
}
