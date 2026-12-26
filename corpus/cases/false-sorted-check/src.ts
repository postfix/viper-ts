export function f(a: bigint[]): boolean {
  let i = 1;
  let sorted = true;
  let last = a[0]!;
  while (sorted && i < a.length) {
    const current = a[i]!;
    sorted = !(last > current + 1n);
    last = current;
    i++;
  }
  return sorted;
}
