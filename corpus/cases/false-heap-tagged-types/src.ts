interface Metres { unit: "m"; value: bigint }
interface Feet { unit: "ft"; value: bigint }

export function f(a: Metres, b: Feet): bigint {
  a.value = 1n;
  return b.value;
}
