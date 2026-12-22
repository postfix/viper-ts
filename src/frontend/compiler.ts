// The project must use the approved compiler (design "Compiler versions"). Its packages are
// only read and hashed, never run, so they may be outside the project.
import { readFileSync, realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { typescriptDigest, type Pin } from "../toolchain.ts";

export class CompilerError extends Error {
  readonly reasonCode = "UNSUPPORTED_COMPILER_VERSION";
  constructor(message: string) {
    super(message);
    this.name = "CompilerError";
  }
}

// The package.json of a package, found from the file "from" by the rules of import: a package's
// "exports" and NODE_PATH have no influence. The real path, as TypeScript searches for its
// platform package from the real folder of its own.
function find(from: string, name: string): string {
  try {
    return realpathSync(findPackageJSON(name, pathToFileURL(from))!);
  } catch {
    throw new CompilerError(`The project has no ${name} package`);
  }
}

export async function checkProjectCompiler(projectRoot: string, pin: Pin): Promise<void> {
  const typescript = find(join(projectRoot, "package.json"), "typescript");
  const platform = find(typescript, "@typescript/typescript-linux-x64");
  let found;
  try {
    found = await typescriptDigest(dirname(typescript), dirname(platform));
  } catch (error) {
    // A file system error has a code. Anything else is a fault of Viper-TS.
    if (!(error instanceof Error && "code" in error)) throw error;
    throw new CompilerError(`The project's TypeScript packages cannot be read: ${error.message}`);
  }
  if (found === pin.sha256) return;
  let version: unknown;
  try {
    version = JSON.parse(readFileSync(typescript, "utf8")).version;
  } catch {
    // The message then names no version.
  }
  throw new CompilerError(
    version === pin.version
      ? `The project's TypeScript ${pin.version} has not the approved files`
      : `The project's TypeScript is version ${JSON.stringify(version)}, not the approved ${pin.version}`,
  );
}
