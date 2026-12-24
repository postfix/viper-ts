interface Base { value: bigint }
interface Cell extends Base {}

export function f(a: Cell): bigint {
  return a.value;
}
