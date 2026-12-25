export function f(x: bigint | null, y: bigint | undefined): boolean {
  return x === null && y === undefined ? x === y : true;
}
