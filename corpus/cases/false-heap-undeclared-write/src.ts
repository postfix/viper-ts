interface Pair { count: bigint; value: bigint }

export function f(a: Pair): bigint {
  a.count = 0n;
  return a.value;
}
