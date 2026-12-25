function p(x: bigint): bigint;
function p(x: boolean): boolean;
function p(x: bigint | boolean): bigint | boolean {
  return x;
}

export function f(n: bigint): bigint {
  return p(n);
}
