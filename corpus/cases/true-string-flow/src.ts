export function f(s: string, b: boolean): string {
  let t: string = "x";
  if (b) t = s;
  return t !== "x" ? t : "y";
}
