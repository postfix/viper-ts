class F { }

export function f(n: bigint): bigint {
  new F();
  return n;
}
