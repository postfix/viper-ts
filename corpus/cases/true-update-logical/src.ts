export function f(x: bigint, y: bigint): boolean {
  let ok = x > 0n;
  ok &&= y > 0n;
  ok ||= x === y;
  return ok;
}
