// Usage: tree.ts <pidFile> <hang | leave | flood> [<child>], or tree.ts <pidFile> late.
// Writes [own process ID, child's process ID] to <pidFile>. <child> is "same" (the default),
// "session" (its own session), "daemon" (forked twice: its parent is gone), "cleared" (its
// own session and an empty environment) or "lost" (cleared, and forked twice).
import { spawn, spawnSync } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";

const [pidFile, mode, kind = "same"] = process.argv.slice(2) as [string, string, string?];
// For "late" the grandchild writes once <pidFile>.go exists, and ends.
const late = `const wait = () => require("node:fs").existsSync(${JSON.stringify(`${pidFile}.go`)})
  ? process.stdout.write("late\\n") : setTimeout(wait, 10); wait();`;
const script = mode === "late" ? late : "setInterval(() => {}, 1000)";
const detached = kind !== "same" || mode === "late";
const env = kind === "cleared" || kind === "lost" ? {} : process.env;

function start(): number {
  if (kind === "daemon" || kind === "lost") {
    // The one between starts the child, tells its ID and ends.
    const between = `const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(script)}],
      { stdio: "ignore", detached: true, env: ${kind === "lost" ? "{}" : "process.env"} });
      child.unref(); process.stdout.write(String(child.pid));`;
    return Number(spawnSync(process.execPath, ["-e", between], { encoding: "utf8" }).stdout);
  }
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "inherit", "inherit"], detached, env });
  child.unref();
  return child.pid!;
}

const pid = start();
// Written first: whoever sees the pid file finds this line in the pipe.
process.stdout.write("started\n");
writeFileSync(`${pidFile}.part`, JSON.stringify([process.pid, pid]));
renameSync(`${pidFile}.part`, pidFile);
if (mode === "hang") setInterval(() => {}, 1000);
if (mode === "flood") {
  const block = Buffer.alloc(65536, "x");
  const more = () => process.stdout.write(block, () => setImmediate(more));
  more();
}
