export function f(a: bigint[]): bigint {
  let i = 1;
  while (i < a.length) {
    const key = a[i]!;
    let j = i;
    while (j > 0 && a[j - 1]! > key + 1n) {
      a[j] = a[j - 1]!;
      j--;
    }
    a[j] = key;
    i++;
  }
  return 0n;
}
