// Usage: tree.ts <pidFile> <hang | leave | flood | removed> [<child>], or tree.ts <pidFile> late.
// Writes [own process ID, child's process ID] to <pidFile>. <child> is "same" (the default),
// "session" (its own session), "daemon" (forked twice: its parent is gone), "cleared" (its
// own session and an empty environment), "lost" (cleared, and forked twice) or "unreadable"
// (forked twice, and a program file that its user cannot read: the kernel then refuses its
// environment). For "removed"
// the program and its child move to the group above and the program removes its own group;
// it then hangs. "moved", "moved-daemon" and "moved-cleared" are "session", "daemon" and "cleared"
// with the child moved to the group above the program's. With "single-" in front, the child is
// /bin/sleep, which has one thread: a child that starts a thread takes the next free process ID.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [pidFile, mode, kind = "same"] = process.argv.slice(2) as [string, string, string?];
// For "late" the grandchild writes once <pidFile>.go exists, and ends.
const late = `const wait = () => require("node:fs").existsSync(${JSON.stringify(`${pidFile}.go`)})
  ? process.stdout.write("late\\n") : setTimeout(wait, 10); wait();`;
const script = mode === "late" ? late : "setInterval(() => {}, 1000)";
const single = kind.startsWith("single");
const like = kind === "moved" ? "session" : single ? kind.slice("single-".length) || "same" : kind.replace("moved-", "");
const detached = like !== "same" || mode === "late";
const env = like === "cleared" || like === "lost" ? {} : process.env;

function start(): number {
  if (like === "daemon" || like === "lost" || like === "unreadable") {
    let command = [process.execPath, "-e", script];
    if (like === "unreadable") {
      mkdirSync(`${pidFile}.d`);
      command = [join(`${pidFile}.d`, "sleep"), "600"];
      copyFileSync("/bin/sleep", command[0]!);
      chmodSync(command[0]!, 0o111);
    }
    // The one between starts the child, tells its ID and ends.
    const [program, ...args] = command;
    const between = `const child = require("node:child_process").spawn(${JSON.stringify(program)}, ${JSON.stringify(args)},
      { stdio: "ignore", detached: true, env: ${like === "lost" ? "{}" : "process.env"} });
      child.unref(); process.stdout.write(String(child.pid));`;
    return Number(spawnSync(process.execPath, ["-e", between], { encoding: "utf8" }).stdout);
  }
  const [program, args] = single ? ["/bin/sleep", ["600"]] : [process.execPath, ["-e", script]];
  const child = spawn(program, args, { stdio: ["ignore", "inherit", "inherit"], detached, env });
  child.unref();
  return child.pid!;
}

const pid = start();
// Without the ID of a child, such as when the process between ends early, there is no tree. A test that
// signals what it reads must not read 0.
if (!(Number.isInteger(pid) && pid > 1)) throw new Error(`no child: ${pid}`);
// Any process may move processes of its user between the groups that the user owns.
const group = () => join("/sys/fs/cgroup", /^0::(.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))![1]!);
const above = (own: string, id: number) => writeFileSync(join(dirname(own), "cgroup.procs"), String(id));
if (kind.startsWith("moved")) above(group(), pid);
if (mode === "removed") {
  const own = group();
  above(own, process.pid);
  above(own, pid);
  rmdirSync(own);
}
// Written first: whoever sees the pid file finds this line in the pipe.
process.stdout.write("started\n");
writeFileSync(`${pidFile}.part`, JSON.stringify([process.pid, pid]));
renameSync(`${pidFile}.part`, pidFile);
if (mode === "hang" || mode === "removed") setInterval(() => {}, 1000);
if (mode === "flood") {
  const block = Buffer.alloc(65536, "x");
  const more = () => process.stdout.write(block, () => setImmediate(more));
  more();
}
