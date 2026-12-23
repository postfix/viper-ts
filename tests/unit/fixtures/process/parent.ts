// Usage: parent.ts <folder> <wait | exit> [<"proc" or ""> <child>]. Runs two trees (see tree.ts) and logs its cleanups to <folder>/log.
import { mock } from "node:test";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { onInterrupt, run } from "../../../../src/process.ts";

// Neither a time limit nor a drain time of run() passes here, however slow the machine is.
const realSetTimeout = globalThis.setTimeout;
mock.timers.enable({ apis: ["setTimeout"] });

const [folder, mode, way, kind = "same"] = process.argv.slice(2) as [string, string, string?, string?];
const log = (line: string) => appendFileSync(join(folder, "log"), `${line}\n`);
const options = { program: process.execPath, cwd: folder, timeoutMs: 60000, maxOutputBytes: 1000 };

onInterrupt(async () => log("first registered"));
onInterrupt(async () => {
  throw new Error("a cleanup that fails");
});
onInterrupt(async () => log("unregistered"))();
onInterrupt(async (cleanupRun) => {
  // Looked at before the first await: has Node collected both stopped programs?
  const left = ["a", "b"].filter((name) => existsSync(`/proc/${JSON.parse(readFileSync(join(folder, name), "utf8"))[0]}`));
  log(`programs left: ${left.length}`);
  // Cleanup work starts programs of its own, and they must not be stopped.
  const result = await cleanupRun({ ...options, args: ["-e", "process.stdout.write('ran')"] });
  log(`last registered: ${result.stdout}`);
  // Stays here until the test has sent its second signal.
  while (!existsSync(join(folder, "go"))) await new Promise((resolve) => realSetTimeout(resolve, 10));
});

for (const name of ["a", "b"]) {
  const tree = new URL("tree.ts", import.meta.url).pathname;
  const contain = way === "proc" ? "proc" : undefined;
  void run({ ...options, contain, args: [tree, join(folder, name), "hang", kind] }).then(() => log("run returned"));
}
if (mode === "exit") {
  while (!existsSync(join(folder, "a")) || !existsSync(join(folder, "b"))) {
    await new Promise((resolve) => realSetTimeout(resolve, 10));
  }
  process.exit(7);
}
