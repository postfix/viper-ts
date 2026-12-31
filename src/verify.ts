// Runs `verify`: the checks of the tools, then the analysis, then the receipt and the bundle. `analyze` is the
// same without the proofs and without a bundle.
// Nothing of the `typescript` package may be loaded before the tools have passed their check, so this
// file imports no module that reaches it. Those are loaded with analysis.ts, after requireTools.
import { environment, Invocations, withoutPaths } from "./evidence/invocations.ts";
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { mkdtemp } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import type { RunnerInput, RunnerRun } from "./backend/runner.ts";
import { runDecision, statusOf } from "./decision.ts";
import {
  BundleError, isAdded, MAX_CONTENT_MARKS, MAX_FILE_MARKS, MAX_KEY_NAMES, MAX_TOTAL_BYTES, writeBundle,
} from "./evidence/bundle.ts";
import { fitBundle, olderObligations } from "./evidence/fit.ts";
import { decideConfinement } from "./confine.ts";
import { probeReplay, replayInContainer, type ReplayRequest, type ReplayResult } from "./evidence/container.ts";
import type { Input } from "./evidence/input.ts";
import { explained, explainTarget, exitCode, packagesLine, RECEIPT_VERSION, type Caveat, type Diagnostic, type OlderVersion, type Receipt, type ReasonCode, type Status, type TargetResult } from "./evidence/receipt.ts";
import type { replayTarget } from "./evidence/replay.ts";
import type { CapabilityId } from "./frontend/capabilities.ts";
import type { parseClauses } from "./frontend/contracts.ts";
import type { emitPrecondition, emitProgram } from "./silver/emit.ts";
import type { ProjectRecord, Saved } from "./frontend/project.ts";
import { readChecked } from "./frontend/read.ts";
import { loadSchema, parsePlainJson } from "./json.ts";
import { onInterrupt, type HostEnvironment } from "./process.ts";
import { portableMessage, printStack, removeFolderOrName, shortened, withoutHome } from "./terminal.ts";
export { withoutHome };
import {
  checkContainerEngine, checkPlatform, checkTools, codeDigest, folderDigest, hostConfigPath, loadHostConfig, loadLockFile,
  requireTools, toolchainUsed, type Installed, type ReplayReason, type ToolchainUsed,
} from "./toolchain.ts";

// What reproduce knows about a target from the bundle that it repeats.
export interface Recorded {
  // Tried before every other input.
  witness?: Input;
  replayWitness?: Input;
  // The input of a recorded trace, which is tried first.
  traceInput?: Input;
  // The precondition program is saved also when the witness makes its run needless.
  precondition?: boolean;
  // The recorded run ended this target because the container program failed.
  toolFailed?: boolean;
}

export interface VerifyOptions {
  projectFile: string;
  contracts: string;
  out: string;
  witnesses?: string;
  timeoutMs: number;
  lockPath: string;
  host: HostEnvironment;
  // The private folder of the run.
  workDir: string;
  // Only tests pass these, and reproduce passes some of them on. No option or environment variable may reach them.
  configPath?: string;
  installed?: Installed;
  compiler?: string;
  openCapabilities?: ReadonlySet<CapabilityId>;
  /** The bytes of the Viper programs that one run may keep. Only for tests. */
  maxRunProgramBytes?: number;
  /** The bytes that the targets may have in receipt.json together. Only for tests. */
  maxRunReceiptBytes?: number;
  /** The bytes that one target may have in receipt.json. Only for tests. */
  maxTargetReceiptBytes?: number;
  /** The values that the targets may have in receipt.json together. Only for tests. */
  maxRunReceiptMarks?: number;
  /** The bytes that all files of the bundle may have together. Only for tests. */
  maxBundleBytes?: number;
  runner?: (input: RunnerInput) => Promise<RunnerRun>;
  replay?: typeof replayTarget;
  parse?: typeof parseClauses;
  /** A stand-in for the lowering to Viper. Only for tests. */
  emit?: { program: typeof emitProgram; precondition: typeof emitPrecondition };
  skipProjectCompiler?: boolean;
  saved?: Saved;
  // Told when a repeat found the container engine too slow to say its version.
  onSlowEngine?: () => void;
  // Only reproduce sets this, when it repeats a bundle of version 2: the run then writes that version. No
  // caller of the command line can set it.
  receiptVersion?: OlderVersion;
  // Only analyzeProject sets this: no proof is started, and it gets, for each caller that its callees ended,
  // the places of those in contracts.json.
  blocked?: Map<number, number[]>;
  // By the place of the target in contracts.json.
  recorded?: readonly (Recorded | undefined)[];
}

export interface VerifyOutput {
  status: Status;
  reasonCode: ReasonCode | null;
  diagnostics: Receipt["diagnostics"];
  receipt: string | null;
  // `diagnostics` is left out of a target that has none.
  targets: { file: string; symbol: string; status: Status; reasonCode: ReasonCode | null; diagnostics?: Diagnostic[]; caveats?: Caveat[]; assumed?: string }[];
}

export const json = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

interface Failure {
  reasonCode: ReasonCode;
  diagnostics: Diagnostic[];
}

// Design "What a run writes and keeps". The bytes of one list are about those that receipt.json has for it.
const MAX_DIAGNOSTICS = 101;
const MAX_DIAGNOSTICS_BYTES = 40 * 1024;
// The run has the compiler's errors and the paths that were not read, and may have both twice.
const RUN_DIAGNOSTICS = [303, 1024 * 1024] as const;
// Indentation in receipt.json, and the last entry.
const AROUND = 300;

// A line that counts what an earlier list left out, as the frontend and this file write it.
const COUNT = /^(\d+) more (?:errors|paths were not read|rejections are not listed|diagnostics are not listed)$/;

// The diagnostics as the receipt and the output have them: each message without the home folder and cut, and only
// so many, with a last one that says how many are left out. To apply it again changes nothing.
export function receiptDiagnostics(
  diagnostics: Diagnostic[], home: string, max = MAX_DIAGNOSTICS, maxBytes = MAX_DIAGNOSTICS_BYTES,
): Diagnostic[] {
  const kept: Diagnostic[] = [];
  let bytes = 0;
  for (const one of diagnostics) {
    const next = { ...one, message: shortened(withoutHome(one.message, home)) };
    const size = Buffer.byteLength(JSON.stringify(next, null, 2)) + 100;
    if (kept.length === max || bytes + size > maxBytes) break;
    bytes += size;
    kept.push(next);
  }
  if (kept.length === diagnostics.length) return kept;
  // Room for the last entry.
  while (kept.length >= max || bytes > maxBytes - AROUND) {
    bytes -= Buffer.byteLength(JSON.stringify(kept.at(-1), null, 2) ?? "") + 100;
    if (kept.pop() === undefined) break;
  }
  // Some of those that are left out may stand for many, which were counted before.
  const left = diagnostics.slice(kept.length).reduce((sum, { message }) => sum + Number(COUNT.exec(message)?.[1] ?? 1), 0);
  return [...kept, { message: `${left} more diagnostics are not listed`, span: null }];
}

/** A run of the runner with the home folder written as ~ in all that it wrote: the bundle keeps it. */
export function runWithoutHome(run: RunnerRun, home: string): RunnerRun {
  const text = (value: string) => withoutHome(value, home);
  // Each string by itself: in JSON text an escape such as \n would stand before a path.
  const strings = (_: string, value: unknown) => (typeof value === "string" ? text(value) : value);
  const json = (value: unknown) => JSON.parse(JSON.stringify(value), strings);
  const bytes = (given: Buffer) => {
    const before = given.toString();
    const after = text(before);
    return after === before ? given : Buffer.from(after);
  };
  const result = (given: Buffer) => {
    try {
      const value: unknown = JSON.parse(given.toString());
      const changed: unknown = json(value);
      return isDeepStrictEqual(value, changed) ? given : Buffer.from(JSON.stringify(changed));
    } catch {
      return bytes(given);
    }
  };
  return {
    ...run,
    log: bytes(run.log),
    failure: run.failure === null ? null : text(run.failure),
    result: run.result === null ? null : json(run.result),
    resultBytes: run.resultBytes === null ? null : result(run.resultBytes),
  };
}

// An error that carries a reason code is recognised by it, not by its class: the classes come with
// modules that this file must not import.
function failureOf(error: unknown, home: string): Failure {
  const { reasonCode, diagnostics } = describe(error);
  return { reasonCode, diagnostics: receiptDiagnostics(diagnostics, home, ...RUN_DIAGNOSTICS) };
}

function describe(error: unknown): Failure {
  const { reasonCode, message, diagnostics } = (error ?? {}) as { reasonCode?: ReasonCode; message: string; diagnostics?: Diagnostic[] };
  if (typeof reasonCode === "string" && typeof statusOf(reasonCode) === "string") {
    return { reasonCode, diagnostics: diagnostics ?? [{ message, span: null }] };
  }
  // The message says that the tool failed, so that it does not read as a statement about the code.
  const what = portableMessage(error);
  printStack(error);
  const text = `Viper-TS failed, which says nothing about the code. ${what}`;
  return { reasonCode: "INTERNAL_ERROR", diagnostics: [{ message: text, span: null }] };
}

export const homeOf = ({ host }: VerifyOptions) => host.HOME || homedir();

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    // What else is wrong with the path shows when the bundle is written.
    return false;
  }
}

// What the run has gathered for the receipt and the bundle, as far as it got.
export interface Gathered {
  files: Map<string, Uint8Array>;
  // One entry for each target of contracts.json. A target that has not finished is bare.
  targets: TargetResult[];
  toolchain: ToolchainUsed;
  contractDigest?: string;
  record?: ProjectRecord;
  // How the compiler ran. Undefined when the run ended before that was decided.
  confinement?: Receipt["confinement"];
  // The paths that the compiler was refused.
  refused: Diagnostic[];
  // What was started, for invocations.json.
  invocations: Invocations;
}

// A target of the receipt before anything is known of it. conclude() gives it the status of the run.
export const bareTarget = (relativePath: string, symbol: string): TargetResult =>
  ({ target: { relativePath, symbol }, status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR", diagnostics: [], obligations: [] });

// §8 "All targets have a result": a run that ended before analyse() took the targets still names those that
// contracts.json asks for. The file is read under the rules of analyse() and its design limits, and nothing
// is taken from one that would be refused there for its path, its format or a target listed twice.
function requestedTargets(contracts: string): TargetResult[] {
  try {
    const { targets } = parsePlainJson<{ targets: { file: string; symbol: string }[] }>(readChecked(resolve(contracts), 1 << 20), {
      maxBytes: 1 << 20,
      validate: loadSchema("contracts"),
    });
    const names = new Set(targets.map(({ file, symbol }) => JSON.stringify([file, symbol])));
    if (targets.length > 100 || names.size !== targets.length) return [];
    return targets.map(({ file, symbol }) => bareTarget(file, symbol));
  } catch {
    return [];
  }
}

export async function verify(options: VerifyOptions): Promise<{ output: VerifyOutput; exitCode: 0 | 1 | 2 | 3 }> {
  if (exists(resolve(options.out))) {
    return without({ reasonCode: "OUTPUT_EXISTS", diagnostics: [{ message: `${options.out} exists`, span: null }] }, [], homeOf(options));
  }
  const { gathered, failure } = await gather(options);
  return conclude(options, gathered, failure);
}

// Everything before the receipt: the checks of the tools and the targets.
async function gather(options: VerifyOptions): Promise<{ gathered: Gathered; failure: Failure | undefined }> {
  const gathered: Gathered = { files: new Map(), targets: [], toolchain: toolchainUsed({}), refused: [], invocations: new Invocations() };
  let failure: Failure | undefined;
  let work: string | undefined;
  const removeWork = async () => {
    if (work !== undefined) removeFolderOrName(work);
  };
  // Before anything else, so that it runs after the cleanups of all that uses the folder.
  const forget = onInterrupt(removeWork);
  try {
    work = await mkdtemp(join(resolve(options.workDir), "verify-"));
    const checked = await checkToolchain(options, gathered, work);
    const { analyse } = await import("./analysis.ts");
    await analyse(options, work, gathered, checked);
  } catch (error) {
    failure = failureOf(error, homeOf(options));
    // A project that could not be opened brings what it had read.
    gathered.record ??= (error as { record?: ProjectRecord }).record;
    if (gathered.targets.length === 0) gathered.targets = requestedTargets(options.contracts);
  } finally {
    await removeWork();
    forget();
  }
  return { gathered, failure };
}

// From the least to the most that stands between a target and a proof.
const SUPPORT = ["SUPPORTED", "MISSING_INVARIANT", "UNSUPPORTED", "INPUT_ERROR", "TOOL_ERROR"] as const;
export type Support = (typeof SUPPORT)[number];

export interface AnalyzeOutput {
  status: Support;
  reasonCode: ReasonCode | null;
  diagnostics: Diagnostic[];
  // `blockedBy` is of a caller that its callees keep from a proof: its `support` is the worst of theirs.
  targets: {
    file: string; symbol: string; support: Support; reasonCode: ReasonCode | null; diagnostics?: Diagnostic[];
    blockedBy?: { file: string; symbol: string }[];
  }[];
}

export type AnalyzeOptions = Pick<VerifyOptions,
  "projectFile" | "contracts" | "lockPath" | "host" | "workDir" | "configPath" | "installed" | "compiler" | "openCapabilities" | "runner">;

// What `verify` would refuse of each target before its proof. No proof runs, so a SUPPORTED target can still
// be rejected, run out of time or need a stronger invariant.
export async function analyzeProject(options: AnalyzeOptions): Promise<{ output: AnalyzeOutput; exitCode: 0 | 2 | 3 }> {
  const blocked = new Map<number, number[]>();
  // Nothing is written, so there is no folder for it. The time limit is that of proofs.
  const given: VerifyOptions = { ...options, out: "", timeoutMs: 60_000, blocked };
  const { gathered, failure } = await gather(given);
  const home = homeOf(given);
  const results = gathered.targets;
  const supports: Support[] = [];
  const supportOf = (index: number): Support => supports[index] ??= (() => {
    if (failure) return statusOf(failure.reasonCode) as Support;
    const callees = blocked.get(index);
    // A callee is on no cycle with its caller: a recursive call is refused at the caller's own check.
    if (callees) return worst(callees.map(supportOf));
    const { status, reasonCode } = results[index]!;
    if (status === "PROVED") return "SUPPORTED";
    return reasonCode === "MISSING_INVARIANT" ? "MISSING_INVARIANT" : status as Support;
  })();
  const targets = results.map((result, index) => {
    const { target: { relativePath, symbol } } = result;
    const reasonCode = failure ? failure.reasonCode : result.reasonCode;
    const diagnostics = failure ? [] : receiptDiagnostics(result.diagnostics, home);
    const by = failure ? undefined : blocked.get(index);
    return {
      file: relativePath, symbol, support: supportOf(index), reasonCode,
      ...(diagnostics.length > 0 && { diagnostics }),
      ...(by && { blockedBy: by.map((at) => ({ file: results[at]!.target.relativePath, symbol: results[at]!.target.symbol })) }),
    };
  });
  const status = failure ? statusOf(failure.reasonCode) as Support : worst(targets.map(({ support }) => support));
  const reasonCode = failure ? failure.reasonCode : targets.find(({ support }) => support === status)!.reasonCode;
  const diagnostics = receiptDiagnostics([...(failure?.diagnostics ?? []), ...gathered.refused], home, ...RUN_DIAGNOSTICS);
  const exit = status === "SUPPORTED" ? 0 : status === "TOOL_ERROR" ? 3 : 2;
  return { output: { status, reasonCode, diagnostics, targets }, exitCode: exit };
}

const worst = (all: readonly Support[]): Support => all.reduce((a, b) => (SUPPORT.indexOf(b) > SUPPORT.indexOf(a) ? b : a), "SUPPORTED");

// The real folder of the file, such as the project folder. Undefined when there is none: openProject reports that in its turn.
export function projectRootOf(projectFile: string): string | undefined {
  try {
    return realpathSync.native(dirname(resolve(projectFile)));
  } catch {
    return undefined;
  }
}

export interface Tools {
  javaPath: string;
  runnerJarPath: string;
  z3Path: string;
}

async function checkToolchain(options: VerifyOptions, gathered: Gathered, work: string) {
  checkPlatform();
  const semanticsDigest = await folderDigest(fileURLToPath(new URL("../semantics", import.meta.url)));
  const digests = { semanticsDigest, codeDigest: await codeDigest() };
  gathered.toolchain = toolchainUsed(digests);
  const lock = loadLockFile(options.lockPath);
  gathered.toolchain = toolchainUsed({ lock, ...digests });
  // A repeat has no project on disk: what this computer has at the sender's project path says nothing about where
  // a tool may be, and the approved roots are those of the receipt. So the checks against a project are of verify only.
  const projectRoot = options.saved ? undefined : projectRootOf(options.projectFile);
  const config = loadHostConfig(options.configPath ?? hostConfigPath(options.host), projectRoot);
  const found = await checkTools(lock, config, options.installed);
  gathered.toolchain = toolchainUsed({ lock, tools: found, ...digests });
  requireTools(found);
  // Recorded also when nothing is replayed. It does not affect a proof.
  const answer = await checkContainerEngine(config, options.host);
  if ("engine" in answer) gathered.toolchain = toolchainUsed({ lock, tools: found, engine: answer.engine, ...digests });
  const launcher = found.find((tool) => tool.name === "confine")!;
  // Before anything starts the compiler.
  const { start, ...confinement } =
    await decideConfinement({ tool: launcher, consent: config.allowUnconfinedCompiler === true, folder: work });
  gathered.confinement = confinement;
  const path = (name: string) => found.find((tool) => tool.name === name)!.path!;
  const tools: Tools = { javaPath: path("java"), runnerJarPath: path("runner"), z3Path: path("z3") };
  const started = (argv: readonly string[]) => gathered.invocations.add("compiler", {
    program: "<compiler>", arguments: argv.map(withoutPaths),
    environment: environment(start.program === undefined ? {} : { VIPER_TS_COMPILER: "<compiler>" }),
  });
  return {
    lock, tools, container: containerFor(answer, lock.replayImage, options), externalRoots: config.externalRoots ?? [],
    start: { ...start, started },
  };
}

export type Container = () => Promise<
  // `late`: there in a repeat, where an engine that runs out of time during a replay is a matter of this computer.
  | { run: (request: ReplayRequest) => Promise<ReplayResult>; late?: () => void }
  // `local`: the reason says only something about this computer, so it is not a failure of the container program.
  | { reason: ReplayReason; detail?: string; local?: boolean }
>;

// Looks at the image and tries it only when the first replay needs it.
function containerFor(
  answer: Awaited<ReturnType<typeof checkContainerEngine>>, image: string, { saved, onSlowEngine }: VerifyOptions,
): Container {
  let probed: Promise<ReplayReason | undefined> | undefined;
  let detail: string | undefined;
  // In a repeat, an engine that is too slow counts as none: a time limit here says nothing about the bundle.
  const local = (reason: ReplayReason) => saved !== undefined && reason === "engine_timeout";
  // Told also where the run replays nothing.
  if ("reason" in answer && local(answer.reason)) onSlowEngine?.();
  return async () => {
    if ("reason" in answer) return { ...answer, local: local(answer.reason) };
    const { engine } = answer;
    // Replay never decides whether proofs can run.
    probed ??= probeReplay(engine, image, undefined, undefined, (what) => (detail = what))
      .catch((): ReplayReason => "test_run_failed");
    const reason = await probed;
    if (reason === undefined) {
      return { run: (request) => replayInContainer(engine, image, request), ...(saved && { late: () => onSlowEngine?.() }) };
    }
    if (local(reason)) onSlowEngine?.();
    return { reason, detail, local: local(reason) };
  };
}

// What is printed for a target. Its diagnostics are already cut and limited, as in receipt.json.
const summary = ({ target, status, reasonCode, diagnostics, caveats, claim }: TargetResult) => ({
  file: target.relativePath, symbol: target.symbol, status, reasonCode, ...(diagnostics.length > 0 && { diagnostics }),
  // Not of a run that ended for a reason of its own, which replaces the status.
  ...(status === "PROVED" && caveats && { caveats }),
  ...(status === "PROVED" && (claim?.packages || claim?.packagesUnread)
    && { assumed: packagesLine(claim.packages ?? [], !!claim.packagesUnread) }),
});

// The result when there is no receipt.
function without({ reasonCode, diagnostics }: Failure, targets: TargetResult[], home: string) {
  const status = statusOf(reasonCode);
  const output: VerifyOutput = {
    status, reasonCode, diagnostics: receiptDiagnostics(diagnostics, home, ...RUN_DIAGNOSTICS), receipt: null,
    targets: targets.map((target) => summary({ ...target, status, reasonCode, diagnostics: receiptDiagnostics(target.diagnostics, home) })),
  };
  return { output, exitCode: exitCode(status) };
}

async function write(options: VerifyOptions, gathered: Gathered, failure: Failure | undefined) {
  const { files, record, contractDigest } = gathered;
  const { schemaVersion: _, ...used } = gathered.toolchain;
  // A reason with scope run gives every target the same status and reason.
  const reason = failure && { status: statusOf(failure.reasonCode), reasonCode: failure.reasonCode };
  // Here for every message of the receipt, also those that a target or the project brings.
  const home = homeOf(options);
  // Such a reason also takes what is said beside a proof.
  const targets = gathered.targets.map(({ caveats, candidateInputs, clauseAnswers, ...target }) => ({
    ...target, ...(!reason && { ...(caveats && { caveats }), ...(candidateInputs && { candidateInputs }),
      ...(clauseAnswers && { clauseAnswers }) }), ...reason,
    diagnostics: receiptDiagnostics(target.diagnostics, home),
  }));
  // Here for the run's diagnostics, so that their size counts below.
  const diagnostics = receiptDiagnostics([...(failure?.diagnostics ?? []), ...gathered.refused], home, ...RUN_DIAGNOSTICS);
  files.set("toolchain.json", json(gathered.toolchain));
  if (options.receiptVersion !== 2 && gathered.invocations.runs.length > 0) {
    const command = { name: "verify" as const, timeoutMs: options.timeoutMs, witnesses: options.witnesses !== undefined };
    files.set("invocations.json", json({ schemaVersion: 1, command, runs: gathered.invocations.runs }));
  }
  // receipt.json, links.json and the saved source are files of the bundle too.
  const { source } = record ?? {};
  const listed = [...files.keys(), ...(source?.files.map(({ path }) => path) ?? [])].filter((path) => !isAdded(path));
  const written = (judged: TargetResult[]) =>
    Buffer.byteLength(JSON.stringify({ diagnostics, inputs: record?.inputs, targets: judged.map((one) => explainTarget(one)) }, null, 2));
  // What version 3 adds to the receipt counts in the room of its own that fitBundle gives.
  const older = written(targets.map(({ claim, obligations, ...one }) => ({
    ...one, ...(claim && { claim: { ...claim, permissionPolicy: undefined, result: undefined } }), obligations: olderObligations(obligations),
  })));
  const added = written(targets) - older;
  const others = older +
    listed.reduce((sum, path) => sum + Buffer.byteLength(path) + 200, 0) +
    (source ? Buffer.byteLength(JSON.stringify({ ...source, files: undefined }, null, 2)) : 0) +
    (source?.files.reduce((sum, { bytes }) => sum + bytes.length, 0) ?? 0) + 16 * 1024;
  // The values of receipt.json have their own limit, which analyse() keeps: here they count in the total.
  fitBundle(files, targets, {
    bytes: (options.maxBundleBytes ?? MAX_TOTAL_BYTES) - others,
    added,
    marks: MAX_CONTENT_MARKS,
    fileMarks: MAX_FILE_MARKS,
    // Of which receipt.json, whose names are fewer than this, has its own.
    keys: MAX_KEY_NAMES - 1_000_000,
  });
  const run = reason ?? runDecision(targets);
  const receipt = explained<Omit<Receipt, "artifacts">>({
    schemaVersion: options.receiptVersion ?? RECEIPT_VERSION,
    requestId: randomUUID(),
    ...run,
    // A project that could not be opened has its refused paths in the failure already.
    diagnostics,
    scope: failure ? "run" : "targets",
    inputs: { ...record?.inputs, ...(contractDigest !== undefined && { contractDigest }) },
    options: { timeoutMs: options.timeoutMs },
    toolchain: used,
    // A receipt of version 2 is one that is repeated, and that version had no report.
    ...(gathered.confinement && options.receiptVersion !== 2 && { confinement: gathered.confinement }),
    targets,
  });
  await writeBundle(options.out, {
    receipt,
    files: [...files].map(([path, bytes]) => ({ path, bytes })),
    source: record?.source,
  });
  const output: VerifyOutput = {
    ...run,
    diagnostics: receipt.diagnostics,
    receipt: join(resolve(options.out), "receipt.json"),
    targets: targets.map(summary),
  };
  return { output, exitCode: exitCode(run.status) };
}

async function conclude(options: VerifyOptions, gathered: Gathered, failure: Failure | undefined) {
  try {
    return await write(options, gathered, failure);
  } catch (error) {
    if (error instanceof BundleError) {
      return without({ reasonCode: error.reasonCode as ReasonCode, diagnostics: [{ message: error.message, span: null }] }, gathered.targets, homeOf(options));
    }
    // A receipt that cannot be made is a fault of Viper-TS. Another one, without the results, can still say so.
    const bare: Gathered = {
      ...gathered,
      files: new Map(),
      record: undefined,
      contractDigest: undefined,
      targets: gathered.targets.map(({ target: { relativePath, symbol } }) => bareTarget(relativePath, symbol)),
    };
    const internal = failureOf(error, homeOf(options));
    try {
      return await write(options, bare, internal);
    } catch {
      return without(internal, bare.targets, homeOf(options));
    }
  }
}
