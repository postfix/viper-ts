export function f(n: bigint): bigint {
  let state: "on" | "off" = "off";
  let last: bigint | null = null;
  let i: bigint = 0n;
  while (i < n) {
    state = state === "off" ? "on" : "off";
    last = i;
    i += 1n;
  }
  if (state !== "on" && state !== "off") {
    return 0n - 1n;
  }
  return last === null ? 0n : last + 1n;
}
