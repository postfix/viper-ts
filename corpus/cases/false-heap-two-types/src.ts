interface Left { id: bigint; value: bigint }
interface Right { tag: bigint; value: bigint }

export function f(a: Left, b: Right): bigint {
  a.value = 2n;
  b.value = 3n;
  return a.value;
}
