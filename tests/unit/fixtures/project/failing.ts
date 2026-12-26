// A request that fails because of the signal, as one does when its compiler is being killed.
import { setImmediate } from "node:timers/promises";
import { openProject } from "../../../../src/frontend/project.ts";
import { onInterrupt } from "../../../../src/process.ts";
import { DIRECT } from "../../../../src/confine.ts";

const project = await openProject({ projectFile: process.argv[2]!, projectCompiler: "skip", start: DIRECT });
// Runs before the project's own cleanup, and holds the end back until the caller could have run.
onInterrupt(async () => {
  for (let turn = 0; turn < 5; turn++) await setImmediate();
});
const alive = setInterval(() => {}, 1000);
try {
  await project.analyze(() => new Promise((_, reject) => {
    process.once("SIGTERM", () => reject(new Error("the connection is closed")));
    console.log("ready");
  }));
} catch (error) {
  console.log("failed", String(error));
}
clearInterval(alive);
