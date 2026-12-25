export function g(x: bigint): bigint {
  return x;
}

export function other(): bigint {
  eval("0");
  return 0n;
}
