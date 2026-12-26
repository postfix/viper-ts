export function f(): boolean {
  const a: string = "\uD800";
  const b: string = "\uDC00";
  return a === b;
}
