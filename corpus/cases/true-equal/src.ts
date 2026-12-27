export function f(a: bigint[], b: bigint[]): boolean {
  let i = 0;
  let equal = true;
  while (equal && i < a.length) {
    equal = a[i] === b[i];
    i++;
  }
  return equal;
}
