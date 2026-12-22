#!/usr/bin/env node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { probeReplay } from "./evidence/container.ts";
import { interrupted, isInterrupted, onInterrupt, saveAndCleanEnvironment } from "./process.ts";
import { checkEnv, LOCK_PATH } from "./toolchain.ts";
import type { VerifyOptions } from "./verify.ts";

let printed = false;

// Project text could control the terminal: C1 controls and DEL, and what changes the direction of text.
const TERMINAL = /[\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// Also the other controls, except line feed and tab. JSON.stringify has escaped these in the output.
const CONTROLS = /[\x00-\x08\x0b-\x1f]/g;
// In JSON this leaves the value the same.
const escaped = (text: string, pattern: RegExp) =>
  text.replace(pattern, (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, "0")}`);

// Every final output goes through here.
async function finish(value: unknown, exitCode: number): Promise<void> {
  if ((await interrupted()) || printed) return;
  // A value that cannot be written as JSON leaves the output to the error handler.
  const text = escaped(JSON.stringify(value), TERMINAL) + "\n";
  printed = true;
  process.stdout.write(text);
  process.exitCode = exitCode;
}

// The private folder of this run.
let folder: string | undefined;
const removeFolder = () => {
  if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
};

// The private folder, and the environment as it was before it was cleaned.
function prepare() {
  // Before the folder exists, so that no signal can leave it behind, and first of
  // the cleanups, so that it is removed after everything that uses it.
  onInterrupt(async () => removeFolder());
  // Read before the environment is cleaned.
  folder = mkdtempSync(join(resolve(tmpdir()), "viper-ts-"));
  const scratch = join(folder, "tmp");
  mkdirSync(scratch);
  return { folder, host: saveAndCleanEnvironment(scratch) };
}

async function checkEnvironment(): Promise<void> {
  const { host } = prepare();
  const { report, exitCode } = await checkEnv({ lockPath: LOCK_PATH, host, probeReplay });
  removeFolder();
  await finish(report, exitCode);
}

type VerifyArguments = Pick<VerifyOptions, "projectFile" | "contracts" | "out" | "witnesses" | "timeoutMs">;

// The arguments of verify, or what is wrong with them.
function verifyArguments(args: string[]): VerifyArguments | string {
  const string = { type: "string" } as const;
  const options = { project: string, contracts: string, out: string, witnesses: string, "timeout-ms": string };
  const { tokens } = parseArgs({ args, options, strict: false, tokens: true });
  const given = new Map<string, string>();
  for (const token of tokens) {
    if (token.kind === "positional") return `Unexpected argument: ${token.value}`;
    if (token.kind !== "option") continue;
    const { name, rawName, value, inlineValue } = token;
    if (!Object.hasOwn(options, name)) return `Unknown option: ${rawName}`;
    // Without "=", a word that starts with "-" is the next option and not a value.
    if (!value || (!inlineValue && value.startsWith("-"))) return `${rawName} needs a value`;
    if (given.has(name)) return `${rawName} is given twice`;
    given.set(name, value);
  }
  const missing = ["project", "contracts", "out"].find((name) => !given.has(name));
  if (missing !== undefined) return `--${missing} is missing`;
  const projectFile = given.get("project")!;
  if (!projectFile.endsWith(".json")) return "--project must name a file that ends in .json";
  const time = given.get("timeout-ms") ?? "60000";
  const timeoutMs = Number(time);
  if (!/^[0-9]+$/.test(time) || timeoutMs < 1000 || timeoutMs > 3_600_000) {
    return "--timeout-ms must be a whole number from 1000 to 3600000";
  }
  const witnesses = given.get("witnesses");
  return { projectFile, contracts: given.get("contracts")!, out: given.get("out")!, timeoutMs, ...(witnesses && { witnesses }) };
}

async function runVerify(args: VerifyArguments): Promise<void> {
  // Loaded here only: check-env must also run when a package of the analysis is missing.
  const { verify } = await import("./verify.ts");
  const { folder, host } = prepare();
  // Only what the command line gives, and the normal lock file.
  const { output, exitCode } = await verify({ ...args, lockPath: LOCK_PATH, host, workDir: folder });
  removeFolder();
  await finish(output, exitCode);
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

// What a command prints when it cannot go on.
let internalError = (): object => ({ ready: false, reasonCode: "INTERNAL_ERROR" });

// The last error handler. Unhandled rejections arrive here too.
process.on("uncaughtException", async (error) => {
  await finish(internalError(), 3);
  // A signal can make pending work fail. The cleanups of process.ts then still run.
  if (isInterrupted()) return;
  process.stderr.write(`${escaped(escaped(String(error.stack ?? error), CONTROLS), TERMINAL)}\n`);
  process.exitCode = 3;
  try {
    removeFolder();
  } finally {
    process.exit();
  }
});

const invalid = (message: string) => finish({ status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS", message }, 2);

const [command, ...rest] = process.argv.slice(2);
if (command === "verify") {
  const args = verifyArguments(rest);
  if (typeof args === "string") await invalid(args);
  else {
    internalError = () => ({ status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR", diagnostics: [], receipt: null, targets: [] });
    await runVerify(args);
  }
} else {
  const message = usageError(process.argv.slice(2));
  if (message === undefined) await checkEnvironment();
  else await invalid(message);
}
