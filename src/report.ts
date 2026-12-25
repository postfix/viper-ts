// `viper-ts report` (R-EVD-01): writes the redacted report of a bundle. It is the only export.
import { randomUUID } from "node:crypto";
import { linkSync, rmSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { BundleError, readBundle } from "./evidence/bundle.ts";
import { redacted } from "./evidence/redacted.ts";
import { onInterrupt, type HostEnvironment } from "./process.ts";
import { escaped, shortened, TERMINAL } from "./terminal.ts";
import { checkPlatform, checkTools, hostConfigPath, loadHostConfig, loadLockFile, requireTools, ToolError } from "./toolchain.ts";

export interface ReportOptions {
  bundle: string;
  out: string;
  lockPath: string;
  host: HostEnvironment;
  // Only tests pass it.
  configPath?: string;
}

export interface Written {
  output: { status: "WRITTEN"; report: string } | { status: "INPUT_ERROR" | "UNSUPPORTED" | "TOOL_ERROR"; reasonCode: string; message: string };
  exitCode: 0 | 2 | 3;
}

const refused = (status: "INPUT_ERROR" | "UNSUPPORTED" | "TOOL_ERROR", reasonCode: string, message: string): Written =>
  ({ output: { status, reasonCode, message: shortened(message) }, exitCode: status === "TOOL_ERROR" ? 3 : 2 });

// Writes `path` whole or not at all, and never over a file. Everything here is synchronous, so a signal is
// handled after it, when the temporary file is gone. The handler keeps the signal from ending the process first.
function writeNew(path: string, text: string): void {
  const temporary = join(dirname(path), `.viper-ts-report-${randomUUID()}.tmp`);
  const forget = onInterrupt(async () => rmSync(temporary, { force: true }));
  try {
    writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
    linkSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
    forget();
  }
}

export async function report(options: ReportOptions): Promise<Written> {
  try {
    checkPlatform();
    const lock = loadLockFile(options.lockPath);
    // Reading a bundle parses its JSON with the TypeScript package, which runs only once its hash is checked. No
    // other tool is used.
    const tools = await checkTools(lock, loadHostConfig(options.configPath ?? hostConfigPath(options.host)));
    requireTools(tools.filter(({ name }) => name === "typescript"));
    const value = redacted((await readBundle(options.bundle)).receipt);
    // A file in the bundle would make it one that cannot be read. By real paths, as a link can lead there.
    // The path is not resolved as text first: a ".." behind a link leads up from the folder that the link names.
    const [folder, bundle] = [await realpath(dirname(options.out)), await realpath(options.bundle)];
    if (folder === bundle || folder.startsWith(`${bundle}${sep}`)) {
      return refused("INPUT_ERROR", "PATH_NOT_ALLOWED", `${options.out} is inside the bundle`);
    }
    // Written in the folder that was checked. Names of the project can control a terminal that shows the file, and
    // in JSON the escape is the same value.
    writeNew(join(folder, basename(options.out)), `${escaped(JSON.stringify(value, null, 2), TERMINAL)}\n`);
    return { output: { status: "WRITTEN", report: options.out }, exitCode: 0 };
  } catch (error) {
    if (error instanceof ToolError) return refused("TOOL_ERROR", error.reasonCode, error.message);
    if (error instanceof BundleError) {
      return error.reasonCode === "version"
        ? refused("UNSUPPORTED", "UNSUPPORTED_RECEIPT_VERSION", error.message)
        : refused("TOOL_ERROR", "CORRUPT_EVIDENCE", error.message);
    }
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === "EEXIST") return refused("INPUT_ERROR", "OUTPUT_EXISTS", `${options.out} exists`);
    if (code !== undefined) return refused("TOOL_ERROR", "EVIDENCE_WRITE_FAILED", message);
    throw error;
  }
}
