export function f(): boolean {
  const a: string = "\u00E9";
  const b: string = "e\u0301";
  return a === b;
}
