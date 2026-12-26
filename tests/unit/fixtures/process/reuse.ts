// Usage: reuse.ts <folder> <ended | alive> <drain | search | parent>. Run as the first process
// of a process ID namespace of its own. For "drain" and "search" a program ends while a child that is not found holds its
// output open. A process that run() did not start then gets the program's ID and a session of
// that number, in which it leaves a daemon; it ends ("ended") or goes on ("alive"). It does so
// after the search at the program's end ("drain"), or while that search reads the list of
// processes ("search"). For "parent" (with "alive") the program and its child go on, and at
// the time limit the child ends right after the search has read its environment: the process
// that run() did not start gets the child's ID, and leaves a daemon in the same way. Prints
// whether it got the ID and whether what it started, and it itself where it goes on, still
// run after run() has returned.
import { spawn, spawnSync } from "node:child_process";
import fs, { existsSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { mock } from "node:test";
import { run } from "../../../../src/process.ts";

const realSetTimeout = globalThis.setTimeout;
mock.timers.enable({ apis: ["setTimeout"] });
const [folder, mode, when] = process.argv.slice(2) as [string, string, string];
const until = async (condition: () => boolean) => {
  while (!condition()) await new Promise((resolve) => realSetTimeout(resolve, 10));
};
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const pidFile = join(folder, "pids");
const file = join(folder, "daemon");
const script = `sleep 600 >/dev/null 2>&1 & echo $! >"$0.part"; mv "$0.part" "$0"${mode === "alive" ? "; exec sleep 600" : ""}`;
let leader = 0;
// The ID that the foreign process is to get.
let wanted = 0;
let got: number | undefined;
let ended: Promise<unknown> = Promise.resolve();

// Returns when the daemon is there, without a turn of the event loop.
function take(): void {
  writeFileSync("/proc/sys/kernel/ns_last_pid", String(wanted - 1));
  if (mode === "alive") {
    const foreign = spawn("/bin/sh", ["-c", script, file], { detached: true, stdio: "ignore" });
    foreign.unref();
    got = foreign.pid;
  } else if (when === "search") {
    // setsid makes the session, and spawnSync collects the leader before it returns.
    got = spawnSync("/usr/bin/setsid", ["/bin/sh", "-c", script, file], { stdio: "ignore" }).pid;
  } else {
    const foreign = spawn("/bin/sh", ["-c", script, file], { detached: true, stdio: "ignore" });
    ended = new Promise((resolve) => foreign.on("exit", resolve));
    foreign.unref();
    got = foreign.pid;
  }
  // Without this process there is no file to wait for.
  if (!got) throw new Error("the foreign process was not started");
  while (!existsSync(file)) pause(5);
}

if (when === "search") {
  const list = fs.readdirSync;
  mock.method(fs, "readdirSync", ((path: string, options?: never) => {
    if (path === "/proc" && got === undefined && existsSync(pidFile)) {
      leader = wanted = JSON.parse(readFileSync(pidFile, "utf8"))[0];
      if (!existsSync(`/proc/${leader}`)) {
        // Some ticks of the clock, so that the daemon starts after the program has ended.
        pause(50);
        take();
      }
    }
    return list(path, options);
  }) as typeof fs.readdirSync);
  syncBuiltinESMExports();
} else if (when === "parent") {
  const read = fs.readFileSync;
  mock.method(fs, "readFileSync", ((path: string, options: "utf8") => {
    const text = read(path, options);
    if (got !== undefined || path !== `/proc/${wanted}/environ`) return text;
    process.kill(wanted, "SIGKILL");
    // The program collects it.
    while (existsSync(`/proc/${wanted}`)) pause(5);
    // Some ticks of the clock, so that the two processes with this ID differ in their start.
    pause(50);
    take();
    return text;
  }) as typeof fs.readFileSync);
  syncBuiltinESMExports();
}

const done = run({
  program: process.execPath,
  args: [new URL("tree.ts", import.meta.url).pathname, pidFile, ...(when === "parent" ? ["hang", "single"] : ["leave", "single-cleared"])],
  cwd: folder, timeoutMs: 60000, maxOutputBytes: 1000, contain: "proc",
});
await until(() => existsSync(pidFile));
const pids: number[] = JSON.parse(readFileSync(pidFile, "utf8"));
leader = pids[0]!;
wanted = when === "parent" ? pids[1]! : leader;
// The time limit: the search runs here.
if (when === "parent") mock.timers.tick(60000);
if (when === "drain") {
  await until(() => !existsSync(`/proc/${leader}`));
  take();
  if (mode === "ended") await ended;
}
// In "search" mode the program's ID is taken before this can see it free.
await until(() => got !== undefined);

mock.timers.tick(1000);
await done;
const runs = (pid: string | number) =>
  existsSync(`/proc/${pid}/stat`) && /\) [RSD] /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
process.stdout.write(JSON.stringify({
  taken: got === wanted,
  alive: runs(readFileSync(file, "utf8").trim()) && (mode === "ended" || runs(wanted)),
}));
// The namespace ends with this process, and everything in it.
process.exit(0);
