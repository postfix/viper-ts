interface Flag { on: boolean }

export function f(a: Flag): boolean {
  let next = a.on;
  next = !next;
  a.on = next;
  return next;
}
