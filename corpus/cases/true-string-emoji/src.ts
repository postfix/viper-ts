export function f(): boolean {
  const a: string = "\uD83D\uDE00";
  const b: string = "😀";
  return a === b;
}
