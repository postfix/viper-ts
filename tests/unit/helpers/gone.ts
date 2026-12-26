import { readFileSync } from "node:fs";
import { HANG_MS } from "./hang.ts";

// Waits until a killed process has ended. It can stay a zombie for some milliseconds, until its new parent
// collects it, and a signal can still be sent to a zombie. Linux only: the state is read from /proc.
// False when it still runs after the limit, which only a process that was not killed reaches.
export async function gone(pid: number, limitMs = HANG_MS): Promise<boolean> {
  const end = Date.now() + limitMs;
  for (;;) {
    let stat;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    } catch {
      return true;
    }
    // The state follows the name, which is in parentheses and can hold any character.
    if (stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z")) return true;
    if (Date.now() > end) return false;
    await new Promise((done) => setTimeout(done, 20));
  }
}
