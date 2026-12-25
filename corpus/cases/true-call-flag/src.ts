export function pick(p: boolean): bigint {
  return p ? 1n : 2n;
}

export function f(p: boolean): bigint {
  return pick(p);
}
