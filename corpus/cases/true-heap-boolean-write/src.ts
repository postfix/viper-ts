interface Flag { on: boolean }

export function f(a: Flag): boolean {
  a.on = !a.on;
  return a.on;
}
