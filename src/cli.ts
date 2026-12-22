#!/usr/bin/env node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isInterrupted, onInterrupt, saveAndCleanEnvironment } from "./process.ts";
import { checkEnv, LOCK_PATH, type CheckEnvOptions } from "./toolchain.ts";

// ponytail: replay is reported as unavailable until evidence/container.ts exports probeReplay.
const probeReplay: CheckEnvOptions["probeReplay"] = async () => "test_run_failed";

function print(value: unknown, exitCode: number): void {
  process.stdout.write(JSON.stringify(value) + "\n");
  process.exitCode = exitCode;
}

// The private folder of this run.
let folder: string | undefined;
const removeFolder = () => {
  if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
};

async function checkEnvironment(): Promise<void> {
  // Before the folder exists, so that no signal can leave it behind, and first of
  // the cleanups, so that it is removed after everything that uses it.
  onInterrupt(async () => removeFolder());
  // Read before the environment is cleaned.
  folder = mkdtempSync(join(tmpdir(), "viper-ts-"));
  const scratch = join(folder, "tmp");
  mkdirSync(scratch);
  const host = saveAndCleanEnvironment(scratch);
  const { report, exitCode } = await checkEnv({ lockPath: LOCK_PATH, host, probeReplay });
  removeFolder();
  if (!isInterrupted()) print(report, exitCode);
}

function isCheckEnv(args: string[]): boolean {
  try {
    const { positionals } = parseArgs({ args, options: { json: { type: "boolean" } }, allowPositionals: true });
    return positionals.length === 1 && positionals[0] === "check-env";
  } catch {
    return false;
  }
}

// The last error handler. Unhandled rejections arrive here too.
process.on("uncaughtException", (error) => {
  // A signal can make pending work fail. The cleanups of process.ts then still run.
  if (isInterrupted()) return;
  process.stderr.write(`${error.stack ?? error}\n`);
  print({ ready: false, reasonCode: "INTERNAL_ERROR" }, 3);
  try {
    removeFolder();
  } finally {
    process.exit();
  }
});

if (isCheckEnv(process.argv.slice(2))) await checkEnvironment();
else print({ status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS", message: "Missing or unknown command" }, 2);
