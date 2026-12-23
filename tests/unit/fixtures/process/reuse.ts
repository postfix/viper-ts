// Usage: reuse.ts <folder> <ended | alive>. Run as the first process of a process ID namespace
// of its own. A program ends while a child that is not found holds its output open. A process
// that run() did not start then gets the program's ID and a session of that number, in which
// it leaves a daemon; it ends ("ended") or goes on ("alive"). Prints whether it got that ID
// and whether the daemon is alive after run() has returned.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mock } from "node:test";
import { run } from "../../../../src/process.ts";

const realSetTimeout = globalThis.setTimeout;
mock.timers.enable({ apis: ["setTimeout"] });
const [folder, mode] = process.argv.slice(2) as [string, string];
const until = async (condition: () => boolean) => {
  while (!condition()) await new Promise((resolve) => realSetTimeout(resolve, 10));
};

const pidFile = join(folder, "pids");
const done = run({
  program: process.execPath, args: [new URL("tree.ts", import.meta.url).pathname, pidFile, "leave", "cleared"],
  cwd: folder, timeoutMs: 60000, maxOutputBytes: 1000, contain: "proc",
});
await until(() => existsSync(pidFile));
const leader: number = JSON.parse(readFileSync(pidFile, "utf8"))[0];
await until(() => !existsSync(`/proc/${leader}`));

const file = join(folder, "daemon");
const script = `sleep 600 >/dev/null 2>&1 & echo $! >"$0.part"; mv "$0.part" "$0"${mode === "alive" ? "; exec sleep 600" : ""}`;
writeFileSync("/proc/sys/kernel/ns_last_pid", String(leader - 1));
const foreign = spawn("/bin/sh", ["-c", script, file], { detached: true, stdio: "ignore" });
const ended = new Promise((resolve) => foreign.on("exit", resolve));
foreign.unref();
await until(() => existsSync(file));
if (mode === "ended") await ended;

mock.timers.tick(1000);
await done;
const daemon = `/proc/${readFileSync(file, "utf8").trim()}/stat`;
process.stdout.write(JSON.stringify({
  taken: foreign.pid === leader,
  alive: existsSync(daemon) && !/\) [ZX] /.test(readFileSync(daemon, "utf8")),
}));
// The namespace ends with this process, and everything in it.
process.exit(0);
