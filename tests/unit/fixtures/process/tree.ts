// Usage: tree.ts <pidFile> <hang | leave | escape | late | flood>
import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";

const [pidFile, mode] = process.argv.slice(2) as [string, string];
// For "late" the grandchild writes once <pidFile>.go exists, and ends.
const late = `const wait = () => require("node:fs").existsSync(${JSON.stringify(`${pidFile}.go`)})
  ? process.stdout.write("late\\n") : setTimeout(wait, 10); wait();`;
const grandchild = spawn(process.execPath, ["-e", mode === "late" ? late : "setInterval(() => {}, 1000)"], {
  stdio: ["ignore", "inherit", "inherit"],
  detached: mode === "escape" || mode === "late",
});
grandchild.unref();
// Written first: whoever sees the pid file finds this line in the pipe.
process.stdout.write("started\n");
writeFileSync(`${pidFile}.part`, JSON.stringify([process.pid, grandchild.pid]));
renameSync(`${pidFile}.part`, pidFile);
if (mode === "hang") setInterval(() => {}, 1000);
if (mode === "flood") {
  const block = Buffer.alloc(65536, "x");
  const more = () => process.stdout.write(block, () => setImmediate(more));
  more();
}
