export function returned(s: string): number {
  return s.length;
}
export function stored(s: string): number {
  const n: number = s.length;
  return n;
}
export function doubled(s: string): number {
  return s.length + s.length;
}
