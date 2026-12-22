// Usage: late.ts <folder> <end | exit | exit-without-run>. The command signals itself and
// goes on while a cleanup is still running. Lines go to <folder>/log.
import { mock } from "node:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { isInterrupted, onInterrupt, run } from "../../../../src/process.ts";

// Neither a time limit nor a drain time of run() passes here, however slow the machine is.
const realSetTimeout = globalThis.setTimeout;
mock.timers.enable({ apis: ["setTimeout"] });

const [folder, mode] = process.argv.slice(2) as [string, string];
const log = (line: string) => appendFileSync(join(folder, "log"), `${line}\n`);
const options = { program: "/bin/echo", args: ["result"], cwd: folder, timeoutMs: 60000, maxOutputBytes: 100 };
const until = async (condition: () => boolean) => {
  while (!condition()) await new Promise((resolve) => realSetTimeout(resolve, 10));
};

let wentOn = false;
onInterrupt(async (cleanupRun) => {
  await until(() => wentOn);
  log(`cleaned: ${(await cleanupRun(options)).stdout}`.trim());
});

log(`interrupted before: ${isInterrupted()}`);
process.kill(process.pid, "SIGTERM");
await until(isInterrupted);
if (mode === "exit-without-run") process.exit(0);

const result = run(options);
log(`started a program: ${process.getActiveResourcesInfo().includes("ProcessWrap")}`);
wentOn = true;
process.stdout.write((await result).stdout);
if (mode === "exit") process.exit(0);
