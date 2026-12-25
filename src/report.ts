// `viper-ts report` (R-EVD-01): writes the redacted report of a bundle. It is the only export.
import { writeFile } from "node:fs/promises";
import { BundleError, readBundle } from "./evidence/bundle.ts";
import { redacted } from "./evidence/redacted.ts";
import type { HostEnvironment } from "./process.ts";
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
  ({ output: { status, reasonCode, message }, exitCode: status === "TOOL_ERROR" ? 3 : 2 });

export async function report(options: ReportOptions): Promise<Written> {
  try {
    checkPlatform();
    const lock = loadLockFile(options.lockPath);
    // Reading a bundle parses its JSON with the TypeScript package, which runs only once its hash is checked. No
    // other tool is used.
    const tools = await checkTools(lock, loadHostConfig(options.configPath ?? hostConfigPath(options.host)));
    requireTools(tools.filter(({ name }) => name === "typescript"));
    const value = redacted((await readBundle(options.bundle)).receipt);
    await writeFile(options.out, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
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
