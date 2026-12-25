// What check-env asks about the compiler: a run starts it on a project of one empty file, by the function of verify, so
// that every reason verify has not to start or keep it is found, and there is no second copy of those rules.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decideConfinement, type Probed } from "./confine.ts";
import { openProject } from "./frontend/project.ts";
import type { ToolState } from "./toolchain.ts";

// One line to compile: the time that check-env gives its other tools, not that of an analysis.
const LIMIT_MS = 30_000;

// Why the compiler of a run would not work here, in the words of verify, or nothing where it does.
export async function probeCompiler(
  // `probed` is what the launcher answered, where it was asked. Only tests pass `compiler`.
  use: { tool: ToolState; consent: boolean; folder: string; probed?: Probed; compiler?: string },
): Promise<string | undefined> {
  const { start } = await decideConfinement(use);
  const projectFile = join(use.folder, "tsconfig.json");
  await writeFile(join(use.folder, "probe.ts"), "export {};\n");
  await writeFile(projectFile,
    JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module: "es2022", types: [] }, files: ["probe.ts"] }));
  try {
    const project = await openProject({
      projectFile, projectCompiler: "skip", start, analysisLimitMs: LIMIT_MS,
      ...(use.compiler !== undefined && { compiler: use.compiler }),
    });
    await project.close();
  } catch (error) {
    if (error instanceof Error && "reasonCode" in error) return error.message;
    throw error;
  }
}
