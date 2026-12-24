export function f(a: { value: bigint; [name: string]: bigint }): bigint {
  return a.value;
}
