// Usage: wrap.ts <folder> <high | low>. Run in a process ID namespace of its own, below a process that
// collects orphans. Older processes run with high IDs. The chain of link.sh then starts with IDs above
// theirs ("high"), or with low ones, as after the kernel's counter has begun again ("low"). The chain
// moves one link for each older process that a search passes between the link and its own look at it:
// one that is listed after the link, or read before it. Prints whether a link is left after run().
import { execFileSync, spawn } from "node:child_process";
import fs, { closeSync, existsSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { mock } from "node:test";
import { run } from "../../../../src/process.ts";
import { HANG_MS } from "../../helpers/hang.ts";

const [folder, order] = process.argv.slice(2) as [string, string];
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const next = (id: number) => writeFileSync("/proc/sys/kernel/ns_last_pid", String(id - 1));
const at = () => (existsSync(join(folder, "at")) ? /^(\d+)\n$/.exec(readFileSync(join(folder, "at"), "utf8"))?.[1] : undefined);
const state = (pid: string | undefined) => {
  try {
    return /\) (\S)/.exec(readFileSync(`/proc/${pid}/stat`, "utf8"))![1]!;
  } catch {
    return undefined;
  }
};

execFileSync("mkfifo", [join(folder, "go")]);
const go = openSync(join(folder, "go"), "r+");
// Both are below the lowest limit on IDs that a kernel has by default, 32768.
next(20000);
const older = Array.from({ length: 5 }, () => spawn("/bin/sleep", ["600"], { stdio: "ignore", env: {} }).pid!);
if (order === "low") next(10000);

// The search has signalled a link: that one does not go on, also before its state shows it.
const caught = new Set<string>();
const kill = process.kill.bind(process);
mock.method(process, "kill", (pid: number, signal?: string | number) => {
  caught.add(String(pid));
  return kill(pid, signal);
});
let stuck = false;
// The link that waits starts the next one and ends. One that the search has stopped does not.
function move(): void {
  const link = at();
  if (link === undefined || stuck || caught.has(link) || !/[SRD]/.test(state(link) ?? "T")) return;
  writeSync(go, "on\n");
  for (const deadline = Date.now() + HANG_MS; at() === undefined || at() === link || state(link) !== undefined; pause(1)) {
    if (Date.now() > deadline) {
      stuck = true;
      return;
    }
  }
}
const list = fs.readdirSync;
mock.method(fs, "readdirSync", ((path: string, options?: never) => {
  const names = list(path, options) as string[];
  if (path === "/proc" && names.some((name) => older.includes(Number(name)) && Number(name) > Number(at()))) move();
  return names;
}) as typeof fs.readdirSync);
const stat = fs.statSync;
mock.method(fs, "statSync", ((path: string, options?: never) => {
  const found = stat(path, options);
  if (older.some((pid) => path === `/proc/${pid}`)) move();
  return found;
}) as typeof fs.statSync);
syncBuiltinESMExports();

await run({
  program: "/bin/sh",
  args: ["-c", 'setsid --fork sh "$0" "$1" </dev/null >/dev/null 2>&1; until [ -s "$1/at" ]; do sleep 0.01; done',
    new URL("link.sh", import.meta.url).pathname, folder],
  cwd: folder, timeoutMs: HANG_MS, maxOutputBytes: 1000, contain: "proc",
});
mock.restoreAll();
syncBuiltinESMExports();
const link = at();
const alive = /[SRD]/.test(state(link) ?? "Z");
const marked = alive && readFileSync(`/proc/${link}/environ`, "utf8").includes("VIPER_TS_RUN=");
process.stdout.write(JSON.stringify({ ...(stuck ? { stuck } : {}), alive, marked, below: Number(link) < older[0]! }));
if (alive) process.kill(Number(link), "SIGKILL");
for (const pid of older) process.kill(pid, "SIGKILL");
closeSync(go);
