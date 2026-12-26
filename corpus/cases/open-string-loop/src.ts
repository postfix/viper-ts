export function f(n: bigint): string {
  let u: string = "";
  let i: bigint = 0n;
  while (i < n) {
    u += "a";
    i++;
  }
  return u;
}
