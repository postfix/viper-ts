export function f(): boolean {
  const a: (bigint | null)[] = [null];
  return a[0] !== null;
}
