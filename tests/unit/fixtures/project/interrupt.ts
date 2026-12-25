// Opens a project with a compiler that never answers, so that the parent can interrupt the request.
import { openProject } from "../../../../src/frontend/project.ts";
import { DIRECT } from "../../../../src/confine.ts";

const [projectFile, compiler] = process.argv.slice(2);
try {
  await openProject({ projectFile: projectFile!, compiler: compiler!, projectCompiler: "skip", start: DIRECT });
  console.log("opened");
} catch (error) {
  console.log("failed", String(error));
}
