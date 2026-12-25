export function endless(): bigint {
  while (true) { }
  return 0n;
}

export function f(): bigint {
  return endless();
}
