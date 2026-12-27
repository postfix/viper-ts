export function f(): boolean {
  const a: (bigint | null)[] = [null, 7n];
  return a[0] === null && a[1] === 7n;
}
