export function tag(s: TemplateStringsArray): bigint {
  return 1n;
}

export function f(n: bigint): bigint {
  return tag`x`;
}
