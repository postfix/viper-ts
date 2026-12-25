export function f(p: boolean, q: boolean): boolean {
  let ok = p;
  ok &&= q;
  ok ||= p;
  return ok;
}
