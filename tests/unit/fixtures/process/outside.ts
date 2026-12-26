// Usage: outside.ts <folder> <way>. Run as the first process of a process ID namespace of its own.
// Calls run() for a program that leaves a daemon, which ends by itself. <way> is "proc" or "default".
// Nothing is signalled: process.kill only records, because an ID that is read from a /proc of another
// namespace can be any process's. Prints the containment or the error, whether the program started, and
// the recorded signals other than those to the program's own group.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mock } from "node:test";
import { run } from "../../../../src/process.ts";
import { HANG_MS } from "../../helpers/hang.ts";

const [folder, way] = process.argv.slice(2) as [string, string];
const signalled: number[] = [];
mock.method(process, "kill", (pid: number) => {
  signalled.push(pid);
  return true;
});
const file = join(folder, "started");
const outcome = await run({
  program: "/bin/sh", args: ["-c", 'echo $$ >"$0"; setsid --fork sleep 1 </dev/null >/dev/null 2>&1', file],
  cwd: folder, timeoutMs: HANG_MS, maxOutputBytes: 1000, ...(way === "proc" ? { contain: "proc" as const } : {}),
}).then((result) => result.containment, (error: Error) => error.message);
const started = existsSync(file);
const group = started ? -Number(readFileSync(file, "utf8")) : 0;
process.stdout.write(JSON.stringify({ outcome, started, others: signalled.filter((pid) => pid !== group) }));
// The namespace ends with this process, and everything in it.
process.exit(0);
