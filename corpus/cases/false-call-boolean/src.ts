export function g(p: boolean): boolean {
  return p;
}

export function f(p: boolean): boolean {
  return g(!p);
}
