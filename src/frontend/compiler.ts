// The project must use the approved compiler (design "Compiler versions"). Its packages are
// only read and hashed, never run, so they may be outside the project.
import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { PROJECT_LIMIT, typescriptDigest, type Pin } from "../toolchain.ts";
import { kernelPath } from "./snapshot.ts";

export class CompilerError extends Error {
  readonly reasonCode = "UNSUPPORTED_COMPILER_VERSION";
  constructor(message: string) {
    super(message);
    this.name = "CompilerError";
  }
}

const MAX_BYTES = 1 << 20;

interface Manifest {
  name?: unknown;
  version?: unknown;
  exports?: unknown;
}

// The project decides what its package.json files are. A device or a pipe would never end, so the
// file is opened without waiting and checked on the open file, and the read has a limit.
function manifest(path: string, root: string): Manifest {
  // Messages name the file from the project root, also when it is outside.
  const name = relative(root, path);
  let text;
  try {
    const file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
    try {
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      let length = 0;
      if (fstatSync(file).isFile()) {
        for (let read; (read = readSync(file, bytes, length, bytes.length - length, null)) > 0; ) length += read;
        if (length <= MAX_BYTES) text = bytes.toString("utf8", 0, length);
      }
    } finally {
      closeSync(file);
    }
  } catch (error) {
    throw new CompilerError(`${name} cannot be read: ${(error as NodeJS.ErrnoException).code}`);
  }
  if (text === undefined) throw new CompilerError(`${name} is not a file of at most 1 MiB`);
  try {
    return Object(JSON.parse(text.replace(/^\uFEFF/, ""))) as Manifest;
  } catch {
    return {};
  }
}

// What the path leads to, or nothing when there is nothing to open.
function stats(path: string) {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

function* parents(folder: string): Generator<string> {
  for (let next = folder; ; next = dirname(next)) {
    yield next;
    if (next === dirname(next)) return;
  }
}

// The real path as Node's loader finds it: a ".." in the target of a link is read as text. Not
// Node's own function, which never ends for a link that leads to itself when read that way. This
// one gives up after the 40 links of the kernel.
export function loaderPath(path: string): string | undefined {
  let rest = resolve(path);
  next: for (let links = 0; links <= 40; links++) {
    const parts = rest.split("/").slice(1);
    let current = "/";
    for (const [i, part] of parts.entries()) {
      const found = join(current, part);
      if (lstatSync(found).isSymbolicLink()) {
        // As Node does: throws for a link that the kernel cannot follow.
        statSync(found);
        rest = resolve(current, readlinkSync(found), ...parts.slice(i + 1));
        continue next;
      }
      current = found;
    }
    return current;
  }
}

// The folder of a package, as import finds it from a folder. Not with Node's own functions: they
// read package.json files to their end, whatever these are. "exports" and NODE_PATH have no
// influence. The real path, as TypeScript searches for its platform package from there.
function find(root: string, from: string, name: string): { folder: string; version: unknown } {
  // A package can import itself by its name, when its package.json has "exports".
  let folder;
  for (const parent of parents(from)) {
    const own = join(parent, "package.json");
    if (stats(own) === undefined) continue;
    const { name: named, exports } = manifest(own, root);
    if (named === name && exports !== undefined) folder = parent;
    break;
  }
  if (folder === undefined) {
    for (const parent of parents(from)) {
      // A node_modules folder has no node_modules of its own to search.
      if (basename(parent) === "node_modules") continue;
      const candidate = join(parent, "node_modules", name);
      if (!stats(candidate)?.isDirectory()) continue;
      folder = candidate;
      break;
    }
  }
  if (folder === undefined) throw new CompilerError(`The project has no ${name} package`);
  let real, loaded;
  try {
    real = kernelPath(folder);
    // Node's loader, and so npx tsc, takes this answer: it reads a ".." in a link as text.
    loaded = loaderPath(folder);
  } catch {
    throw new CompilerError(`The project has no ${name} package`);
  }
  if (real !== loaded) throw new CompilerError(`The project's ${name} package is behind a link that Node and TypeScript read differently`);
  // Also refuses a folder without package.json.
  return { folder: real, version: manifest(join(real, "package.json"), root).version };
}

// The project decides what its version is, so only a short string is printed.
const shown = (version: unknown) =>
  typeof version === "string" && version.length <= 64 ? `is version ${JSON.stringify(version)}` : "version is not readable";

export async function checkProjectCompiler(projectRoot: string, pin: Pin): Promise<void> {
  const typescript = find(projectRoot, projectRoot, "typescript");
  const platform = find(projectRoot, typescript.folder, "@typescript/typescript-linux-x64");
  let found;
  try {
    found = await typescriptDigest(typescript.folder, platform.folder, PROJECT_LIMIT);
  } catch (error) {
    // A file system error has a code. Anything else is a fault of Viper-TS.
    if (!(error instanceof Error && "code" in error)) throw error;
    // The text of the limit says what it is. Another error names the path, so only its code is given.
    const { code, message } = error as NodeJS.ErrnoException;
    throw new CompilerError(`The project's TypeScript packages cannot be read: ${code === "EFBIG" ? message : code}`);
  }
  if (found === pin.sha256) return;
  const { version } = typescript;
  throw new CompilerError(
    version === pin.version
      ? `The project's TypeScript ${pin.version} has not the approved files`
      : `The project's TypeScript ${shown(version)}, not the approved ${pin.version}`,
  );
}
