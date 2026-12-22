// The part of `verify` that reads the input files and the project, and judges each target. It loads the
// `typescript` package, so verify.ts loads it only after the tools have passed their check.
import { constants, realpathSync } from "node:fs";
import { mkdir, open, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { runRunner } from "./backend/runner.ts";
import { decide, readMainProof, statusOf, type Decision, type ProgramRun } from "./decision.ts";
import type { Claim, Diagnostic, ReasonCode, Replay, SourcePosition, TargetResult, Value } from "./evidence/receipt.ts";
import { replayTarget } from "./evidence/replay.ts";
import { checkWitnesses, findInput, readWitnesses } from "./evidence/witness.ts";
import { checkClauses, parseClauses, readContracts, type ParsedClause, type TargetContract, type Clause } from "./frontend/contracts.ts";
import { openProject, ProjectError, type OpenProject, type ProjectTarget } from "./frontend/project.ts";
import { checkFunction } from "./frontend/subset.ts";
import { sha256 } from "./hash.ts";
import { lowerFunction, rules as enabledRules } from "./lower/lower.ts";
import { emitPrecondition, emitProgram, viperName } from "./silver/emit.ts";
import { installedPrograms, type LockFile } from "./toolchain.ts";
import { json, type Container, type Gathered, type Tools, type VerifyOptions } from "./verify.ts";

const ASSUMPTIONS: Claim["assumptions"] = ["typed-callers", "termination-not-proved", "resource-limits-not-modeled", "trusted-tools"];

// The design limit for contracts.json and the witness file.
const MAX_INPUT_BYTES = 1 << 20;

// A reason that this file finds itself.
class Refusal extends Error {
  readonly reasonCode: ReasonCode;
  constructor(reasonCode: ReasonCode, message: string) {
    super(message);
    this.reasonCode = reasonCode;
  }
}

// Whether opening the path looks something up in the folder while the file itself is elsewhere.
function leavesProject(path: string, root: string): boolean {
  const inside = (one: string) => one === root || one.startsWith(join(root, sep));
  const parts = path.split("/");
  // The system resolves each beginning of the path as it does when it opens it, also a ".." after a link.
  const passes = parts.slice(1).some((_, i) => inside(realpathSync.native(parts.slice(0, i + 2).join("/"))));
  return passes && !inside(realpathSync.native(path));
}

// An input file goes into the bundle as it is. A project must not be able to choose a private file of the
// user for it, so the file must not be a link, and a way through the project must end in the project.
async function readInput(path: string, projectRoot: string | undefined, reasonCode: ReasonCode): Promise<Buffer> {
  const tooLarge = () => new Refusal("INPUT_TOO_LARGE", `${path} is larger than ${MAX_INPUT_BYTES} bytes`);
  // Not resolve(), which would drop a ".." together with the link before it. Only the leading ones are taken
  // from the current folder, which is a real path: they look nothing up in the folder that they leave.
  let base = process.cwd();
  let rest = path;
  for (; rest.startsWith("../"); rest = rest.slice(3)) base = dirname(base);
  const absolute = isAbsolute(path) ? path : join(base, "/") + rest;
  let file;
  try {
    if (projectRoot !== undefined && leavesProject(absolute, projectRoot)) {
      throw new Error("it leads through the project to a file outside");
    }
    // Without O_NONBLOCK, opening a pipe waits for a writer.
    file = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const found = await file.stat();
    if (!found.isFile()) throw new Error("not a file");
    if (found.size > MAX_INPUT_BYTES) throw tooLarge();
    const bytes = await file.readFile();
    if (bytes.length > MAX_INPUT_BYTES) throw tooLarge();
    return bytes;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const { code, message } = error as NodeJS.ErrnoException;
    throw new Refusal(reasonCode, `${path} cannot be read: ${code === "ELOOP" ? "it is a link" : message}`);
  } finally {
    await file?.close();
  }
}

// The steps after the tool check, in the design's order.
export async function analyse(
  options: VerifyOptions, work: string, gathered: Gathered,
  { lock, tools, container }: { lock: LockFile; tools: Tools; container: Container }, root: string | undefined,
): Promise<void> {
  const { files, targets } = gathered;
  const contractBytes = await readInput(options.contracts, root, "INVALID_CONTRACT");
  files.set("contracts.json", contractBytes);
  gathered.contractDigest = sha256(contractBytes);
  const contracts = await readContracts(contractBytes);
  for (const { file, symbol } of contracts) {
    // conclude() replaces the status of a target that does not finish.
    targets.push({ target: { relativePath: file, symbol }, status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR", diagnostics: [], obligations: [] });
  }

  let witnesses: Value[][][] = contracts.map(() => []);
  if (options.witnesses !== undefined) {
    const bytes = await readInput(options.witnesses, root, "INVALID_WITNESS_FILE");
    files.set("witnesses.json", bytes);
    witnesses = await readWitnesses(bytes, contracts);
  }

  const project = await openProject({
    projectFile: options.projectFile,
    projectCompiler: options.skipProjectCompiler ? "skip" : lock.tools.typescript,
    compiler: options.compiler,
  });
  try {
    const compiler = options.compiler ?? join(installedPrograms().typescriptPlatform, "lib", "tsc");
    const clauses = contracts.flatMap((contract) => [...contract.requires, ...contract.ensures]);
    let parsed: Map<Clause, ParsedClause> | undefined;
    const parse = async () => (parsed ??= await project.analyze(() => parseClauses(clauses, compiler)));
    for (const [index, contract] of contracts.entries()) {
      const userInputs = witnesses[index]!;
      targets[index] = await verifyTarget({ options, project, tools, work, files, index, contract, entry: targets[index]!, userInputs, container, parse, compiler });
    }
    // After the last target, so that a change during any of them is seen.
    project.snapshot.verifyUnchanged();
  } finally {
    // Both hold every file read until here, also when the run has failed.
    gathered.refused = project.diagnostics();
    try {
      gathered.record = project.record();
    } finally {
      await project.close();
    }
  }
}

interface TargetRun {
  options: VerifyOptions;
  project: OpenProject;
  tools: Tools;
  work: string;
  files: Map<string, Uint8Array>;
  index: number;
  contract: TargetContract;
  // What the receipt holds of the target if it does not finish.
  entry: TargetResult;
  userInputs: Value[][];
  container: Container;
  parse: () => Promise<Map<Clause, ParsedClause>>;
  // The program that reads the clauses. The replay parses with the same one.
  compiler: string;
}

// The reasons of openProject().target() that end only their target.
const TARGET_REASONS: ReasonCode[] = [
  "PATH_NOT_ALLOWED", "TARGET_NOT_FOUND", "UNSUPPORTED_SYNTAX", "UNSUPPORTED_COMPILER_OPTIONS",
];

// A target that ends at a check before the Viper program is written.
const rejected = (target: TargetResult["target"], reasonCode: ReasonCode, diagnostics: Diagnostic[]): TargetResult =>
  ({ target, status: statusOf(reasonCode), reasonCode, diagnostics, obligations: [] });

const spanned = (relativePath: string, symbol: string, sourceSha256: string, span: SourcePosition) => ({
  relativePath,
  symbol,
  sourceSha256,
  utf16Span: { start: span.startUtf16, end: span.endUtf16 },
  byteSpan: { start: span.startByte, end: span.endByte },
});

async function verifyTarget({ options, project, tools, work, files, index, contract, entry, userInputs, container, parse, compiler }: TargetRun): Promise<TargetResult> {
  const { file, symbol } = contract;
  let found: ProjectTarget;
  try {
    found = await project.target(file, symbol);
  } catch (error) {
    if (!(error instanceof ProjectError && TARGET_REASONS.includes(error.reasonCode))) throw error;
    const target = error.found ? spanned(file, symbol, error.found.sourceSha256, error.found.span) : { relativePath: file, symbol };
    return rejected(target, error.reasonCode, error.diagnostics);
  }
  const { node, checker } = found;
  const target = spanned(file, symbol, found.sourceSha256, found.span);
  entry.target = target;
  const check = await project.analyze(() => checkFunction(node.getSourceFile(), node, checker, contract));
  if (check.reasonCode !== null) {
    const path = resolve(project.snapshot.root, file);
    return rejected(target, check.reasonCode, check.rejections.map(({ message, range }) =>
      ({ message, span: range && project.snapshot.position(path, range.start, range.end) })));
  }
  const parsed = await parse();
  const clauseCheck = checkClauses(contract, { parameters: check.parameters, returnType: check.returnType! }, parsed);
  if (clauseCheck.rejections.length > 0) {
    return rejected(target, "INVALID_CONTRACT", clauseCheck.rejections.map(({ clause, message }) =>
      ({ message, span: clause?.span ?? null })));
  }
  const problem = checkWitnesses(userInputs, check.parameters);
  if (problem !== null) return rejected(target, "INVALID_WITNESS_FILE", [{ message: problem, span: null }]);
  const signature = { parameters: check.parameters, returnType: check.returnType! };
  const ir = await project.analyze(() => lowerFunction(found, contract, signature, parsed));
  const program = emitProgram(ir);
  const method = program.members.at(-1)!;
  const obligations = program.obligations.map(({ state: _, ...obligation }) => obligation);
  const texts = (clauses: Clause[]) => clauses.map(({ id, text }) => ({ id, text }));
  const claim: Claim = {
    kind: contract.ensures.length > 0 ? "functional" : "safety-only",
    profile: "m1",
    features: [...new Set([...check.rules, ...clauseCheck.rules])].sort(),
    inputDomain: check.parameters,
    assumptions: ASSUMPTIONS,
    preconditions: texts(contract.requires),
    postconditions: texts(contract.ensures),
    effects: [],
  };

  const folder = join(work, String(index));
  await mkdir(folder);
  const save = (name: string, bytes: Uint8Array) => files.set(`targets/${index}/${name}`, bytes);
  const runner = options.runner ?? runRunner;
  // Writes a program and runs it. The files of the run are evidence also when it gives nothing.
  const prove = async (name: string, resultName: string, logName: string, text: string, members: string[]) => {
    const programPath = join(folder, name);
    await writeFile(programPath, text);
    save(name, Buffer.from(text));
    const run = await runner({ ...tools, programPath, workDir: work, timeoutMs: options.timeoutMs });
    save(logName, run.log);
    if (run.resultBytes !== null) save(resultName, run.resultBytes);
    return { run, members };
  };

  const viperNames = ir.parameters.map(viperName);
  const precondition = emitPrecondition(ir);
  const search = await findInput(ir, userInputs, viperNames, () =>
    prove("precondition.vpr", "precondition-result.json", "precondition-log.txt", precondition.text, precondition.members));
  const facts = {
    method,
    obligations,
    postconditions: contract.ensures.map(({ id }) => id),
    rules: claim.features,
    enabledRules: new Set(enabledRules.map(({ id }) => id)),
    nonVacuity: search.nonVacuity,
    precondition: search.precondition,
  };
  save("program.vpr", Buffer.from(program.text));
  const ended = (decision: Decision): TargetResult => {
    save("obligations.json", json({ schemaVersion: 1, obligations: decision.obligations }));
    const { status, reasonCode, diagnostics } = decision;
    return { target, status, reasonCode, diagnostics, claim, obligations: decision.obligations, nonVacuity: search.nonVacuity };
  };
  if (!search.proveMain) return ended(decide(facts));

  const main = await prove("program.vpr", "runner-result.json", "log.txt", program.text, program.members);
  const proof = readMainProof(main, obligations);
  let replay: Replay = { status: "not_needed" };
  const problems: Diagnostic[] = [];
  if (proof.replayDue) {
    const available = await container();
    const replayFolder = join(folder, "replay");
    await mkdir(replayFolder);
    const report = await (options.replay ?? replayTarget)({
      fn: ir,
      target: found,
      counterexamples: proof.counterexamples,
      viperNames,
      witness: search.nonVacuity.witness,
      userInputs,
      folder: replayFolder,
      analysisLimitMs: project.analysisLeftMs(),
      compiler,
      ...("run" in available && { run: available.run }),
    });
    replay = report.replay;
    if (report.record) save("replay.json", json(report.record));
    if (report.problem !== undefined) {
      const why = "reason" in available ? ` (${available.reason})` : "";
      problems.push({ message: report.problem + why, span: null });
    }
  }
  const decision = decide({ ...facts, main, replay });
  const { run } = main;
  return {
    ...ended(decision),
    diagnostics: [...decision.diagnostics, ...problems],
    backend: {
      selectedMembers: program.members,
      observedMembers: run.result?.checkedMembers ?? [],
      decision: run.outcome,
      exitCode: run.exitCode,
      elapsedMs: run.elapsedMs,
      budget: run.budget,
      logDigests: [sha256(run.log)],
      options: run.options,
    },
    replay,
  };
}
