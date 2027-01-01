#!/usr/bin/env node
import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { probeReplay } from "./evidence/container.ts";
import { interrupted, isInterrupted, leave, onInterrupt, saveAndCleanEnvironment } from "./process.ts";
import type { ReportOptions } from "./report.ts";
import type { ReproduceOptions } from "./reproduce.ts";
import { escaped, printStack, removeFolderOrName, TERMINAL, withoutHome } from "./terminal.ts";
import { checkEnv, LOCK_PATH } from "./toolchain.ts";
import type { VerifyOptions } from "./verify.ts";

let printed = false;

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
  if (folder !== undefined) removeFolderOrName(folder);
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
  const { folder, host } = prepare();
  const { report, exitCode } = await checkEnv({
    lockPath: LOCK_PATH, host, probeReplay: (engine, image, found) => probeReplay(engine, image, undefined, undefined, found),
    // Loaded here only, as for verify below.
    probeCompiler: async (use) => (await import("./compiler-probe.ts")).probeCompiler({ ...use, folder }),
    probeTools: async (paths) => (await import("./backend/runner.ts")).probeRunner({ ...paths, workDir: folder }),
  });
  removeFolder();
  await finish(report, exitCode);
}

type VerifyArguments = Pick<VerifyOptions, "projectFile" | "contracts" | "out" | "witnesses" | "timeoutMs">;

// The values of options that each take one, or what is wrong with them.
function valuesOf(args: string[], names: string[], required: string[]): Map<string, string> | string {
  const options = Object.fromEntries(names.map((name) => [name, { type: "string" } as const]));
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
  const missing = required.find((name) => !given.has(name));
  if (missing !== undefined) return `--${missing} is missing`;
  const time = given.get("timeout-ms");
  if (time !== undefined && !(/^[0-9]+$/.test(time) && Number(time) >= 1000 && Number(time) <= 3_600_000)) {
    return "--timeout-ms must be a whole number from 1000 to 3600000";
  }
  return given;
}

// The arguments of verify, or what is wrong with them.
function verifyArguments(args: string[]): VerifyArguments | string {
  const given = valuesOf(args, ["project", "contracts", "out", "witnesses", "timeout-ms"], ["project", "contracts", "out"]);
  if (typeof given === "string") return given;
  const projectFile = given.get("project")!;
  if (!projectFile.endsWith(".json")) return "--project must name a file that ends in .json";
  const timeoutMs = Number(given.get("timeout-ms") ?? "60000");
  const witnesses = given.get("witnesses");
  return { projectFile, contracts: given.get("contracts")!, out: given.get("out")!, timeoutMs, ...(witnesses && { witnesses }) };
}

type AnalyzeArguments = Pick<VerifyOptions, "projectFile" | "contracts">;

function analyzeArguments(args: string[]): AnalyzeArguments | string {
  const given = valuesOf(args, ["project", "contracts"], ["project", "contracts"]);
  if (typeof given === "string") return given;
  const projectFile = given.get("project")!;
  if (!projectFile.endsWith(".json")) return "--project must name a file that ends in .json";
  return { projectFile, contracts: given.get("contracts")! };
}

async function runAnalyze(args: AnalyzeArguments): Promise<void> {
  const { analyzeProject } = await import("./verify.ts");
  const { folder, host } = prepare();
  const { output, exitCode } = await analyzeProject({ ...args, lockPath: LOCK_PATH, host, workDir: folder });
  removeFolder();
  await finish(output, exitCode);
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

type ReproduceArguments = Pick<ReproduceOptions, "bundle" | "timeoutMs">;

function reproduceArguments(args: string[]): ReproduceArguments | string {
  const given = valuesOf(args, ["bundle", "timeout-ms"], ["bundle"]);
  if (typeof given === "string") return given;
  const time = given.get("timeout-ms");
  return { bundle: given.get("bundle")!, ...(time !== undefined && { timeoutMs: Number(time) }) };
}

async function runReproduce(args: ReproduceArguments): Promise<void> {
  const { reproduce } = await import("./reproduce.ts");
  const { folder, host } = prepare();
  const { output, exitCode } = await reproduce({ ...args, lockPath: LOCK_PATH, host, workDir: folder });
  removeFolder();
  await finish(output, exitCode);
}

type ReportArguments = Pick<ReportOptions, "bundle" | "out">;

function reportArguments(args: string[]): ReportArguments | string {
  const given = valuesOf(args, ["bundle", "out"], ["bundle", "out"]);
  return typeof given === "string" ? given : { bundle: given.get("bundle")!, out: given.get("out")! };
}

async function runReport(args: ReportArguments): Promise<void> {
  const { report } = await import("./report.ts");
  const { host } = prepare();
  const { output, exitCode } = await report({ ...args, lockPath: LOCK_PATH, host });
  removeFolder();
  await finish(output, exitCode);
}

// What is wrong with the command line, or undefined for check-env.
function usageError(args: string[]): string | undefined {
  const { positionals, tokens } = parseArgs({ args, options: { json: { type: "boolean" } }, strict: false, tokens: true });
  const [command, extra] = positionals;
  // Only a command line that starts with verify is read as one, so an option before it hides it.
  if (args[0]?.startsWith("-") && positionals.includes("verify")) return "The command verify must come first";
  if (args[0]?.startsWith("-") && positionals.includes("analyze")) return "The command analyze must come first";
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
  printStack(error);
  // removeFolder() does not throw.
  removeFolder();
  leave(3);
});

// The message can repeat an argument.
const invalid = (message: string) =>
  finish({ status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS", message: withoutHome(message, homedir()) }, 2);

const [command, ...rest] = process.argv.slice(2);
if (command === "verify") {
  const args = verifyArguments(rest);
  if (typeof args === "string") await invalid(args);
  else {
    internalError = () => ({ status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR", diagnostics: [], receipt: null, targets: [] });
    await runVerify(args);
  }
} else if (command === "analyze") {
  const args = analyzeArguments(rest);
  if (typeof args === "string") await invalid(args);
  else {
    internalError = () => ({ status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR", diagnostics: [], targets: [] });
    await runAnalyze(args);
  }
} else if (command === "reproduce") {
  const args = reproduceArguments(rest);
  if (typeof args === "string") await invalid(args);
  else {
    internalError = () => ({ status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR" });
    await runReproduce(args);
  }
} else if (command === "report") {
  const args = reportArguments(rest);
  if (typeof args === "string") await invalid(args);
  else {
    internalError = () => ({ status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR" });
    await runReport(args);
  }
} else {
  const message = usageError(process.argv.slice(2));
  if (message === undefined) await checkEnvironment();
  else await invalid(message);
}
