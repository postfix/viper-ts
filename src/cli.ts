#!/usr/bin/env node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { parseArgs } from "node:util";
import { isInterrupted, onInterrupt, saveAndCleanEnvironment } from "./process.ts";
import { checkEnv, LOCK_PATH, type CheckEnvOptions } from "./toolchain.ts";

// ponytail: replay is reported as unavailable until evidence/container.ts exports probeReplay.
const probeReplay: CheckEnvOptions["probeReplay"] = async () => "test_run_failed";

let printed = false;

// Every final output goes through here. Node calls signal handlers only from the
// event loop, so it turns first. Twice, because the wait for signals of the first
// turn may be over already.
async function finish(value: unknown, exitCode: number): Promise<void> {
  await turn();
  await turn();
  if (isInterrupted() || printed) return;
  printed = true;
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
  folder = mkdtempSync(join(resolve(tmpdir()), "viper-ts-"));
  const scratch = join(folder, "tmp");
  mkdirSync(scratch);
  const host = saveAndCleanEnvironment(scratch);
  const { report, exitCode } = await checkEnv({ lockPath: LOCK_PATH, host, probeReplay });
  removeFolder();
  await finish(report, exitCode);
}

// What is wrong with the command line, or undefined for check-env.
function usageError(args: string[]): string | undefined {
  const { positionals, tokens } = parseArgs({ args, options: { json: { type: "boolean" } }, strict: false, tokens: true });
  const [command, extra] = positionals;
  if (command !== undefined && command !== "check-env") return `Unknown command: ${command}`;
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (token.name !== "json") return `Unknown option: ${token.rawName}`;
    if (token.value !== undefined) return "--json takes no value";
  }
  if (command === undefined) return "Missing command";
  return extra === undefined ? undefined : `Unexpected argument: ${extra}`;
}

// The last error handler. Unhandled rejections arrive here too.
process.on("uncaughtException", async (error) => {
  await finish({ ready: false, reasonCode: "INTERNAL_ERROR" }, 3);
  // A signal can make pending work fail. The cleanups of process.ts then still run.
  if (isInterrupted()) return;
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 3;
  try {
    removeFolder();
  } finally {
    process.exit();
  }
});

const message = usageError(process.argv.slice(2));
if (message === undefined) await checkEnvironment();
else await finish({ status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS", message }, 2);
