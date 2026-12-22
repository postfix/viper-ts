// Starts a program when no file descriptor is free. Run with a low "ulimit -n".
import { mock } from "node:test";
import { openSync, closeSync } from "node:fs";
import { onInterrupt, run } from "../../../../src/process.ts";

// Neither a time limit nor a drain time of run() passes here, however slow the machine is.
mock.timers.enable({ apis: ["setTimeout"] });

onInterrupt(async () => {});
const open: number[] = [];
try {
  for (;;) open.push(openSync("/dev/null", "r"));
} catch {
  // Every descriptor is in use now.
}
const options = { program: "/bin/true", args: [], cwd: "/", timeoutMs: 60000, maxOutputBytes: 100 };
const code = await run(options).then(
  () => "started",
  (error: NodeJS.ErrnoException) => error.code,
);
open.forEach((descriptor) => closeSync(descriptor));
process.stdout.write(`${code} ${(await run(options)).exitCode}`);
