// Opens a project with the compiler under the memory limit of the argument, in bytes, and prints how it ended.
// Alone in its cgroup, where the memory controller can be turned on. With "cgroup-only" as second argument,
// /proc reads as that of another PID namespace.
import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProject } from "../../../src/frontend/project.ts";
import { DIRECT } from "../../../src/confine.ts";

if (process.argv[3] === "cgroup-only") {
  const read = fs.readFileSync;
  fs.readFileSync = ((path: string, encoding: "utf8") =>
    path === "/proc/self/status" ? "" : read(path, encoding)) as typeof fs.readFileSync;
  syncBuiltinESMExports();
}
const folder = mkdtempSync(join(tmpdir(), "viper-ts-memory-"));
writeFileSync(join(folder, "tsconfig.json"), "{}");
writeFileSync(join(folder, "abs.ts"), "export const one = 1n;\n");
try {
  const project = await openProject({
    projectFile: join(folder, "tsconfig.json"), projectCompiler: "skip", start: DIRECT, memoryLimitBytes: Number(process.argv[2]),
  });
  await project.close();
  console.log(JSON.stringify({ opened: true }));
} catch (error) {
  const { reasonCode, message } = error as { reasonCode?: string; message: string };
  console.log(JSON.stringify({ reasonCode, message }));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
