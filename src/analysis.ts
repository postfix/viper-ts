// The part of `verify` that reads the input files and the project, and judges each target. It loads the
// `typescript` package, so verify.ts loads it only after the tools have passed their check.
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { runRunner } from "./backend/runner.ts";
import { decide, readMainProof, statusOf, type BodyAccess, type Decision, type ProgramRun } from "./decision.ts";
import {
  assumptionsOf, obligationsFile,
  type Claim, type Diagnostic, type ReasonCode, type Replay, type SourcePosition, type TargetResult,
} from "./evidence/receipt.ts";
import { replayTarget } from "./evidence/replay.ts";
import type { Input } from "./evidence/input.ts";
import { checkWitnesses, findInput, readWitnesses } from "./evidence/witness.ts";
import { capabilitiesOf, capabilityOf, openCapabilities, type CapabilityId } from "./frontend/capabilities.ts";
import { checkClauses, parseClauses, readContracts, type ParsedClause, type TargetContract, type Clause } from "./frontend/contracts.ts";
import { openProject, ProjectError, type OpenProject, type ProjectTarget } from "./frontend/project.ts";
import { readChecked } from "./frontend/snapshot.ts";
import { checkEffects } from "./frontend/effects.ts";
import { checkFunction } from "./frontend/subset.ts";
import { sha256 } from "./hash.ts";
import type { Expression, Statement } from "./lower/ir.ts";
import { lowerFunction, rules as enabledRules } from "./lower/lower.ts";
import { emitPrecondition, emitProgram, modelParameters, ProgramLimitError, type Program } from "./silver/emit.ts";
import { installedPrograms, type LockFile, type ReplayReason } from "./toolchain.ts";
import { bareTarget, json, projectRootOf, type Container, type Gathered, type Tools, type VerifyOptions } from "./verify.ts";

// The design limit for contracts.json and the witness file.
const MAX_INPUT_BYTES = 1 << 20;
// The programs of all targets are kept in memory until the bundle is written (M3 design "Limits of one target").
const MAX_RUN_PROGRAM_BYTES = 256 * 1024 * 1024;

// A reason that this file finds itself.
class Refusal extends Error {
  readonly reasonCode: ReasonCode;
  constructor(reasonCode: ReasonCode, message: string) {
    super(message);
    this.reasonCode = reasonCode;
  }
}

// An input file goes into the bundle as it is. A project must not be able to choose a private file of the
// user for it, so no link may be anywhere on the way. resolve() starts a relative path at the current folder,
// which is a real path, and readChecked reads only the file that has exactly the resulting path.
function readInput(path: string, root: string | undefined, reasonCode: ReasonCode): Buffer {
  const file = resolve(path);
  // The message goes into the receipt, which is made to be passed on: no absolute folder, and so not the
  // message of Node, which has one.
  const name = root === undefined ? basename(file) : relative(root, file);
  try {
    return readChecked(file, MAX_INPUT_BYTES);
  } catch (error) {
    const { reasonCode: found, code } = error as { reasonCode?: ReasonCode; code?: string };
    if (found === "INPUT_TOO_LARGE") throw new Refusal(found, `${name} is larger than ${MAX_INPUT_BYTES} bytes`);
    const why = found === "SOURCE_CHANGED" ? "it is missing, is not a regular file, changed while it was read, or its path leads through a link" : code;
    throw new Refusal(reasonCode, `${name} cannot be read: ${why}`);
  }
}

// The steps after the tool check, in the design's order.
export async function analyse(
  options: VerifyOptions, work: string, gathered: Gathered,
  { lock, tools, container, externalRoots }: { lock: LockFile; tools: Tools; container: Container; externalRoots: readonly string[] },
): Promise<void> {
  const { files, targets } = gathered;
  const root = projectRootOf(options.projectFile);
  const contractBytes = readInput(options.contracts, root, "INVALID_CONTRACT");
  files.set("contracts.json", contractBytes);
  gathered.contractDigest = sha256(contractBytes);
  const contracts = await readContracts(contractBytes);
  for (const { file, symbol } of contracts) {
    targets.push(bareTarget(file, symbol));
  }

  let witnesses: Input[][] = contracts.map(() => []);
  if (options.witnesses !== undefined) {
    const bytes = readInput(options.witnesses, root, "INVALID_WITNESS_FILE");
    files.set("witnesses.json", bytes);
    witnesses = await readWitnesses(bytes, contracts);
  }

  const project = await openProject({
    projectFile: options.projectFile,
    projectCompiler: options.skipProjectCompiler ? "skip" : lock.tools.typescript,
    compiler: options.compiler,
    source: options.saved,
    externalRoots,
  });
  try {
    const compiler = options.compiler ?? join(installedPrograms().typescriptPlatform, "lib", "tsc");
    const clauses = contracts.flatMap((contract) => [...contract.requires, ...contract.ensures]);
    let parsed: Map<Clause, ParsedClause> | undefined;
    const parse = async () => {
      // Asked before analyze(), during which the time that is left does not change.
      const left = project.analysisLeftMs();
      return (parsed ??= await project.analyze(() => (options.parse ?? parseClauses)(clauses, compiler, left)));
    };
    for (const [index, contract] of contracts.entries()) {
      const userInputs = witnesses[index]!;
      targets[index] = await verifyTarget({ options, project, tools, work, files, index, contract, entry: targets[index]!, userInputs, container, parse, compiler, contractDigest: gathered.contractDigest });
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
  userInputs: Input[];
  container: Container;
  parse: () => Promise<Map<Clause, ParsedClause>>;
  // The program that reads the clauses. The replay parses with the same one.
  compiler: string;
  // Of contracts.json, where the clauses of the obligations are.
  contractDigest: string;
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

// The container program is configured and there, and cannot start a container or cannot confine one. The
// other reasons say that there is no program or no image, which leaves replay unavailable.
const BROKEN: ReadonlySet<ReplayReason> = new Set(["wrong_engine", "engine_not_supported", "test_run_failed", "not_confined"]);

// The reads of an expression and the reads and writes of a body, each with the span that its obligation has.
// Clauses, the copies of the entry state and the writes that fill a new object have none. Both switches name
// every node and return a value, so a new node of the IR does not compile until it is named here.
function readsOf(e: Expression): BodyAccess[] {
  switch (e.kind) {
    case "literal":
    case "variable": return [];
    case "unary": return readsOf(e.operand);
    case "binary": return [e.left, e.right].flatMap(readsOf);
    case "conditional": return [e.condition, e.whenTrue, e.whenFalse].flatMap(readsOf);
    case "field": return [{ kind: "read_effect", sourceSpan: e.span }];
    case "allocate": return e.fields.flatMap(({ value }) => readsOf(value));
  }
}

function accessesOfStatement(s: Statement): BodyAccess[] {
  switch (s.kind) {
    case "assign":
    case "return": return readsOf(s.value);
    case "if": return [...readsOf(s.condition), ...accessesOf(s.thenBody), ...accessesOf(s.elseBody)];
    case "write": return [...readsOf(s.value), { kind: "write_effect", sourceSpan: s.targetSpan }];
  }
}

export function accessesOf(body: readonly Statement[]): BodyAccess[] {
  return body.flatMap(accessesOfStatement);
}

async function verifyTarget({ options, project, tools, work, files, index, contract, entry, userInputs, container, parse, compiler, contractDigest }: TargetRun): Promise<TargetResult> {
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
  const check = await project.analyze(() => checkFunction(node.getSourceFile(), node, checker, contract, found));
  if (check.reasonCode !== null) {
    const path = resolve(project.snapshot.root, file);
    return rejected(target, check.reasonCode, check.rejections.map(({ message, range }) =>
      ({ message, span: range && project.snapshot.position(path, range.start, range.end) })));
  }
  const effects = checkEffects(contract, check.parameters, check.records);
  if (effects.length > 0) {
    return rejected(target, "INVALID_CONTRACT", effects.map(({ span, message }) => ({ message, span })));
  }
  const parsed = await parse();
  const clauseCheck = checkClauses(contract, { parameters: check.parameters, returnType: check.returnType! }, parsed);
  if (clauseCheck.rejections.length > 0) {
    return rejected(target, "INVALID_CONTRACT", clauseCheck.rejections.map(({ clause, message }) =>
      ({ message, span: clause?.span ?? null })));
  }
  const used = [...new Set([...check.rules, ...clauseCheck.rules])];
  const needs = capabilitiesOf(used, [...check.parameters.map(({ type }) => type), check.returnType!]);
  const open: ReadonlySet<CapabilityId> = options.openCapabilities ?? openCapabilities();
  const closed = needs.capabilities.filter((id) => !open.has(id));
  if (closed.length > 0) {
    const reason = closed.some((id) => needs.byType.has(id)) ? "UNSUPPORTED_TYPE" : "UNSUPPORTED_SYNTAX";
    // §8 asks for the span: the first type, statement or expression of the function that needs the capability,
    // or else the clause that does.
    const path = resolve(project.snapshot.root, file);
    const spanOf = (id: CapabilityId) => {
      const own = [...check.places].find(([of]) => capabilityOf(of) === id)?.[1];
      return own
        ? project.snapshot.position(path, own.start, own.end)
        : [...clauseCheck.places].find(([rule]) => capabilityOf(rule) === id)![1];
    };
    return rejected(target, reason, closed.map((id) =>
      ({ message: `the capability ${id} is closed: its rules are not qualified, see semantics/qualification.json`, span: spanOf(id) })));
  }
  const problem = checkWitnesses(userInputs, check.parameters);
  if (problem !== null) return rejected(target, "INVALID_WITNESS_FILE", [{ message: problem, span: null }]);
  const signature = { parameters: check.parameters, returnType: check.returnType!, fields: check.fields };
  const ir = await project.analyze(() => lowerFunction(found, contract, signature, parsed));
  let program: ReturnType<typeof emitProgram>;
  try {
    program = emitProgram(ir);
  } catch (error) {
    if (!(error instanceof ProgramLimitError)) throw error;
    return rejected(target, "UNSUPPORTED_SYNTAX", [{ message: error.message, span: null }]);
  }
  const held = [...files].reduce((sum, [name, bytes]) => sum + (name.endsWith(".vpr") ? bytes.length : 0), 0);
  const budget = options.maxRunProgramBytes ?? MAX_RUN_PROGRAM_BYTES;
  if (held + program.text.length > budget) {
    return rejected(target, "UNSUPPORTED_SYNTAX", [{ message: `the Viper programs of one run would be longer than ${budget} bytes together`, span: null }]);
  }
  const method = program.members.at(-1)!;
  const obligations = program.obligations.map(({ state: _, ...obligation }) => (obligation.clauseId === undefined
    ? { ...obligation, origin: "source" as const, sourceSha256: found.sourceSha256 }
    : { ...obligation, origin: "contract" as const, sourceSha256: contractDigest }));
  const texts = (clauses: Clause[]) => clauses.map(({ id, text }) => ({ id, text }));
  // The contract has them in this order, and each has passed checkEffects.
  const claimEffects = contract.effects.map(({ root, field, mode }, i) => ({ id: `effects[${i}]`, root, field, mode }));
  const claim: Claim = {
    kind: contract.ensures.length > 0 ? "functional" : "safety-only",
    profile: "m3",
    // The rules and their capabilities.
    features: [...used, ...needs.capabilities].sort(),
    inputDomain: check.parameters,
    assumptions: assumptionsOf(file, check.parameters, texts(contract.requires), claimEffects),
    conditionalOn: "external-callers",
    preconditions: texts(contract.requires),
    postconditions: texts(contract.ensures),
    effects: claimEffects,
  };

  const folder = join(work, String(index));
  await mkdir(folder);
  const save = (name: string, bytes: Uint8Array) => files.set(`targets/${index}/${name}`, bytes);
  const runner = options.runner ?? runRunner;
  // Writes a program and runs it. The files of the run are evidence also when it gives nothing.
  const prove = async (name: string, resultName: string, logName: string, { text, members }: Program) => {
    const programPath = join(folder, name);
    await writeFile(programPath, text);
    save(name, Buffer.from(text));
    const run = await runner({ ...tools, programPath, workDir: work, timeoutMs: options.timeoutMs });
    save(logName, run.log);
    if (run.resultBytes !== null) save(resultName, run.resultBytes);
    return { run, members };
  };

  const model = modelParameters(ir);
  const precondition = emitPrecondition(ir);
  const recorded = options.recorded?.[index];
  // A recorded value that no longer fits the parameters is left out.
  const usable = (input?: Input) => (input && checkWitnesses([input], check.parameters) === null ? input : undefined);
  const known = usable(recorded?.witness);
  if (recorded?.precondition) save("precondition.vpr", Buffer.from(precondition.text));
  const search = await findInput(ir, known ? [known, ...userInputs] : userInputs, model, () =>
    prove("precondition.vpr", "precondition-result.json", "precondition-log.txt", precondition));
  // The receipt needs a witness file for "user", and this input need not come from one.
  if (known && search.input === known) search.nonVacuity.method = "candidate";
  const replayWitness = usable(recorded?.replayWitness);
  const facts = {
    method,
    obligations,
    // From the lowered body itself, before the temporaries and the program that makes the obligations.
    accesses: accessesOf(ir.body),
    postconditions: contract.ensures.map(({ id }) => id),
    effects: claimEffects,
    rules: used,
    enabledRules: new Set(enabledRules.map(({ id }) => id)),
    nonVacuity: search.nonVacuity,
    precondition: search.precondition,
  };
  save("program.vpr", Buffer.from(program.text));
  const ended = (decision: Decision): TargetResult => {
    save("obligations.json", obligationsFile(decision.obligations));
    const { status, reasonCode, diagnostics } = decision;
    return { target, status, reasonCode, diagnostics, claim, obligations: decision.obligations, nonVacuity: search.nonVacuity };
  };
  if (!search.proveMain) return ended(decide(facts));

  const main = await prove("program.vpr", "runner-result.json", "log.txt", program);
  const proof = readMainProof(main, obligations);
  let replay: Replay = { status: "not_needed" };
  const problems: Diagnostic[] = [];
  let confinementFailure: string | undefined;
  if (proof.replayDue) {
    const available = await container();
    const replayFolder = join(folder, "replay");
    await mkdir(replayFolder);
    const report = await (options.replay ?? replayTarget)({
      fn: ir,
      target: found,
      counterexamples: proof.counterexamples,
      model,
      witness: search.input,
      userInputs,
      ...(replayWitness && { recorded: replayWitness }),
      folder: replayFolder,
      analysisLimitMs: project.analysisLeftMs(),
      compiler,
      ...("run" in available ? { run: available.run } : BROKEN.has(available.reason) && { broken: true }),
    });
    replay = report.replay;
    if (report.record) save("replay.json", json(report.record));
    if (report.problem !== undefined) {
      const why = "reason" in available ? ` (${[available.reason, available.detail].filter(Boolean).join(": ")})` : "";
      // A failed container program is the reason of the target, so its text is that of the decision.
      if (report.confinementFailure !== undefined) confinementFailure = report.problem + why;
      else problems.push({ message: report.problem + why, span: null });
    }
  }
  const decision = decide({ ...facts, main, replay, ...(confinementFailure !== undefined && { confinementFailure }) });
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
      // Only here: the runner was started with the paths as they are.
      options: run.options.map((option) => option
        .replace(/^--z3Exe=[\s\S]*/, "--z3Exe=<z3Path>")
        .replace(/^--tempDirectory=[\s\S]*/, "--tempDirectory=<temporary folder>")),
    },
    replay,
  };
}
