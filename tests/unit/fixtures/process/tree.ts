// Usage: tree.ts <pidFile> <hang | leave | escape | flood>
import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";

const [pidFile, mode] = process.argv.slice(2) as [string, string];
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: ["ignore", "inherit", "inherit"],
  detached: mode === "escape",
});
grandchild.unref();
writeFileSync(`${pidFile}.part`, JSON.stringify([process.pid, grandchild.pid]));
renameSync(`${pidFile}.part`, pidFile);
process.stdout.write("started\n");
if (mode === "hang") setInterval(() => {}, 1000);
if (mode === "flood") {
  const block = Buffer.alloc(65536, "x");
  const more = () => process.stdout.write(block, () => setImmediate(more));
  more();
}
