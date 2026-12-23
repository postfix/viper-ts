// Usage: stuck.ts <folder> <program | run>. One cleanup never ends: it waits for a program
// that runs on, or by mistake for the exported run(). Lines go to <folder>/log.
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { mock } from "node:test";
import { isInterrupted, onInterrupt, run } from "../../../../src/process.ts";

// The test says how much time passes.
const realSetTimeout = globalThis.setTimeout;
mock.timers.enable({ apis: ["setTimeout"] });

const [folder, mode] = process.argv.slice(2) as [string, string];
const log = (line: string) => appendFileSync(join(folder, "log"), `${line}\n`);
const pause = () => new Promise((resolve) => realSetTimeout(resolve, 10));
const tree = new URL("tree.ts", import.meta.url).pathname;
const options = {
  program: process.execPath, args: [tree, join(folder, "pids"), "hang"],
  cwd: folder, timeoutMs: 60000, maxOutputBytes: 100,
};

async function passTime(): Promise<void> {
  while (mode === "program" && !existsSync(join(folder, "pids"))) await pause();
  mock.timers.tick(29999);
  await pause();
  log("29999 ms passed");
  mock.timers.tick(1);
}

onInterrupt(async () => log("next cleanup"));
onInterrupt(async (cleanupRun) => {
  log("stuck cleanup");
  void passTime();
  await (mode === "program" ? cleanupRun(options) : run(options));
  log("stuck cleanup ended");
});

process.kill(process.pid, "SIGTERM");
while (!isInterrupted()) await pause();
