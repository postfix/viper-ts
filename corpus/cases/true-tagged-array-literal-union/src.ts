export function f(): boolean {
  const a: ("ready" | "waiting")[] = ["ready", "waiting"];
  return a[0] === "ready" && a[1] === "waiting";
}
