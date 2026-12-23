// Usage: neighbour.ts <spawn | before | during>. Run alone in a cgroup of its own. Does what
// another Viper-TS in the same group could do at that moment, and prints what came of it.
// "spawn": it turns the memory controller on while a program is being started, so that the
// way back is closed. "before" and "during": its group for a program is there before, or
// comes while, the memory controller is turned on for a limit.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { run } from "../../../../src/process.ts";

const [moment] = process.argv.slice(2) as ["spawn" | "before" | "during"];
const group = () => join("/sys/fs/cgroup", /^0::(.*)$/m.exec(fs.readFileSync("/proc/self/cgroup", "utf8"))![1]!);
const base = group();
const groups = () => fs.readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const controllers = () => fs.readFileSync(join(base, "cgroup.subtree_control"), "utf8").trim();
const options = { program: "/bin/true", args: [], cwd: "/", timeoutMs: 600_000, maxOutputBytes: 100 };
const other = () => fs.mkdirSync(join(base, "viper-ts-1-0"));

const spawn = childProcess.spawn;
const write = fs.writeFileSync;
let contend = false;
let started: number | undefined;
childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
  const child = spawn(...args);
  if (contend) {
    contend = false;
    started = child.pid;
    write(join(base, "cgroup.subtree_control"), "+memory");
  }
  return child;
}) as typeof spawn;
fs.writeFileSync = (file, data, more) => {
  write(file, data, more);
  if (moment === "during" && data === "+memory") other();
};
syncBuiltinESMExports();

await run(options);
let output: object;
if (moment === "spawn") {
  contend = true;
  const failed = await run({ ...options, program: "/bin/sleep", args: ["600"] }).then(
    () => "started", (error: NodeJS.ErrnoException) => error.code);
  const runs = fs.existsSync(`/proc/${started}`) && !/\) [ZX] /.test(fs.readFileSync(`/proc/${started}/stat`, "utf8"));
  const next = await run(options);
  const own = `viper-ts-${process.pid}-self`;
  output = {
    failed, runs, next: [next.containment, next.exitCode],
    alone: group() === join(base, own), others: groups().filter((name) => name !== own),
  };
  // Not left running when the test fails.
  if (runs) process.kill(started!, "SIGKILL");
} else {
  if (moment === "before") other();
  const result = await run({ ...options, memoryLimitBytes: 256 << 20 });
  output = { memory: result.memory, controllers: controllers(), moved: group() !== base };
}
process.stdout.write(JSON.stringify(output));
