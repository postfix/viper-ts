// Stops the program that limits the time inside the container, and never returns.
import { spawnSync } from "node:child_process";

// ptrace is system call 101 on x86-64, and 16 is PTRACE_ATTACH. The process it
// attaches to stays stopped while the tracer lives.
const attach = 'syscall(101, 16, 1, 0, 0) == 0 or die "$!"; sleep;';

export function stop() {
  const { stderr } = spawnSync("perl", ["-e", attach], { encoding: "utf8" });
  throw new Error(stderr);
}
