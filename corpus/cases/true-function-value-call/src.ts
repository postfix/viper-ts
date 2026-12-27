const g = function (x: bigint): bigint {
  return x + 1n;
};

export function f(n: bigint): bigint {
  return g(n);
}
