// The part of `verify` that reads the input files and the project, and judges each target. It loads the
// `typescript` package, so verify.ts loads it only after the tools have passed their check.
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { runRunner } from "./backend/runner.ts";
import {
  decide, readMainProof, statusOf, type Decision, type Division, type Needed, type ProgramRun, type UnjudgedObligation,
} from "./decision.ts";
import {
  assumptionsOf, explainObligation, explainTarget, obligationsFile, searchNote,
  type Claim, type Diagnostic, type ReasonCode, type Replay, type SourcePosition, type TargetResult,
} from "./evidence/receipt.ts";
import { MAX_BUNDLE_MARKS, MAX_FILE_MARKS, MAX_RECEIPT_MARKS, MAX_TOTAL_BYTES } from "./evidence/bundle.ts";
import { fitBundle } from "./evidence/fit.ts";
import { replayTarget } from "./evidence/replay.ts";
import type { Input } from "./evidence/input.ts";
import { checkWitnesses, findInput, readWitnesses } from "./evidence/witness.ts";
import { capabilitiesOf, capabilityOf, openCapabilities, type CapabilityId } from "./frontend/capabilities.ts";
import { checkClauses, parseClauses, readContracts, type ParsedClause, type TargetContract, type Clause } from "./frontend/contracts.ts";
import { openProject, ProjectError, type OpenProject, type ProjectTarget } from "./frontend/project.ts";
import { readChecked } from "./frontend/snapshot.ts";
import { checkEffects } from "./frontend/effects.ts";
import { checkFunction, type FunctionCheck } from "./frontend/subset.ts";
import { sha256 } from "./hash.ts";
import { structureOf } from "./json.ts";
import type { Expression, FunctionIr, Statement } from "./lower/ir.ts";
import { lowerFunction, rules as enabledRules } from "./lower/lower.ts";
import { emitPrecondition, emitProgram, modelParameters, ProgramLimitError, type Program } from "./silver/emit.ts";
import { installedPrograms, type LockFile, type ReplayReason } from "./toolchain.ts";
import { bareTarget, homeOf, projectRootOf, receiptDiagnostics, type Container, type Gathered, type Tools, type VerifyOptions } from "./verify.ts";

// The design limit for contracts.json and the witness file.
const MAX_INPUT_BYTES = 1 << 20;
// M3 design "Limits of one target". The programs of all targets are kept in memory until the bundle is written.
const MAX_RUN_PROGRAM_BYTES = 256 * 1024 * 1024;
// What the targets have in receipt.json together, without the long values of their results. Design "What a run
// writes and keeps" has the sum: receipt.json may have 160 MiB.
const MAX_RUN_RECEIPT_BYTES = 80 * 1024 * 1024;
const MAX_TARGET_RECEIPT_BYTES = 16 * 1024 * 1024;
// The values that the targets have in receipt.json together. The rest of MAX_RECEIPT_MARKS is for what the run has
// beside them.
const MAX_RUN_RECEIPT_MARKS = 6_000_000;
// More than what a result adds beside the shape of resultBytes: diagnostics, options, digests and absent fields.
const OTHER_MARKS = 2000;
// Kept for each target that is still to come, which can end with its diagnostics alone.
const MAX_ENDED_BYTES = 64 * 1024;
// Of what one run may hold, the last part is kept for small targets: large ones that stand before a small
// one must not take its place.
const SMALL_BYTES = 1024 * 1024;
const KEPT_BYTES = 8 * 1024 * 1024;
const fits = (held: number, size: number, limit: number) => held + size <= (size <= SMALL_BYTES ? limit : limit - KEPT_BYTES);
// Each clause is parsed as a file of its own, which takes memory and time.
const MAX_TARGET_CLAUSES = 1000;
const MAX_RUN_CLAUSES = 10_000;

// Without spaces: what a container prints can grow by a factor of three with them.
const recordBytes = (record: unknown) => Buffer.from(`${JSON.stringify(record)}\n`);

// As many bytes as receipt.json has for this in its list of targets.
const receiptText = (target: object) => JSON.stringify({ targets: [target] }, null, 2);
const receiptBytes = (target: object) => Buffer.byteLength(receiptText(target));
const receiptMarks = (target: object) => structureOf(Buffer.from(receiptText(target))).marks;

// Design "Inputs": an input has at most 128 KiB of values, and so have a returned value and a final heap.
const MAX_VALUE_TEXT = 128 * 1024;
// More than any number or boolean, and than a bigint of an input that is not counted apart.
const SHORT_VALUE = 32;
// The status, the reason, the diagnostics, the digests and the options of the runner.
const OTHER_BYTES = 64 * 1024;

// An upper bound of what the proofs of a target can add to the receipt: the members that ran, two witnesses,
// and the final heap, accesses and returned value of a replay. The claim gives the shape of all of them.
// `long` is what bigint values can add: at most 512 KiB for a target.
function resultBytes(domain: Claim["inputDomain"], returned: string, members: readonly string[]): { short: number; long: number; marks: number } {
  let values = 0;
  let bigint = returned === "bigint";
  const value = (type: string) => {
    values++;
    bigint ||= type === "bigint";
    return { type, value: "" };
  };
  const given = domain.map((parameter, i) => (parameter.type === "record" ? { type: "record", ref: `o${i}` } : value(parameter.type)));
  const objects = domain.flatMap((parameter, i) => (parameter.type === "record"
    ? [{ id: `o${i}`, fields: Object.fromEntries(parameter.fields.map(({ name, type }) => [name, value(type)])) }] : []));
  const accesses = objects.flatMap(({ id, fields }) => Object.keys(fields)
    .flatMap((field) => ["read", "write"].map((operation) => ({ operation, object: id, field }))));
  const witness = { arguments: given, objects };
  const text = receiptText({
    backend: { selectedMembers: members, observedMembers: members },
    nonVacuity: { witness },
    replay: { witness, concreteOutcome: { heap: objects, accesses } },
  });
  const shape = Buffer.byteLength(text);
  const long = bigint ? MAX_VALUE_TEXT : 0;
  // Two witnesses, a heap and a returned value.
  const marks = structureOf(Buffer.from(text)).marks + OTHER_MARKS;
  return { short: shape + 3 * values * SHORT_VALUE + OTHER_BYTES, long: 3 * long + long, marks };
}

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
  // Of the targets that have finished, counted from the input alone: what a proof or replay gives decides about no
  // other target.
  const held = { receipt: 0, marks: 0, programs: 0 };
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
    const unparsed = overClauseLimits(contracts);
    const clauses = contracts.flatMap((contract, i) => (unparsed.has(i) ? [] : clausesOf(contract)));
    let parsed: Map<Clause, ParsedClause> | undefined;
    const parse = async () => {
      // Asked before analyze(), during which the time that is left does not change.
      const left = project.analysisLeftMs();
      return (parsed ??= await project.analyze(() => (options.parse ?? parseClauses)(clauses, compiler, left)));
    };
    for (const [index, contract] of contracts.entries()) {
      const userInputs = witnesses[index]!;
      const result = await verifyTarget({ options, project, tools, work, files, index, contract, entry: targets[index]!, userInputs, container, parse, compiler, contractDigest: gathered.contractDigest, held, later: contracts.length - index - 1, unparsed: unparsed.get(index) });
      targets[index] = { ...result, diagnostics: receiptDiagnostics(result.diagnostics, homeOf(options)) };
      // A target with a claim was counted before its proof.
      if (result.claim === undefined) {
        const ended = explainTarget(targets[index]!);
        held.receipt += receiptBytes(ended);
        held.marks += receiptMarks(ended);
      }
      // The files are kept until the bundle is written.
      fitBundle(files, targets, { bytes: options.maxBundleBytes ?? MAX_TOTAL_BYTES, marks: MAX_BUNDLE_MARKS - MAX_RECEIPT_MARKS, fileMarks: MAX_FILE_MARKS });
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

// Every clause of a contract, which is what gets parsed and counted.
const clausesOf = ({ requires, ensures, invariants }: TargetContract) =>
  [...requires, ...ensures, ...invariants.flatMap(({ clauses }) => clauses)];

// The targets whose clauses are not parsed, each with why. Those with the fewest clauses are taken first, so
// that no target loses its place to a larger one.
function overClauseLimits(contracts: readonly TargetContract[]): Map<number, string> {
  const counts = contracts.map((contract, i) => ({ i, count: clausesOf(contract).length }));
  const over = new Map<number, string>();
  let total = 0;
  for (const { i, count } of counts.sort((a, b) => a.count - b.count || a.i - b.i)) {
    if (count > MAX_TARGET_CLAUSES) over.set(i, `the target has more than ${MAX_TARGET_CLAUSES} clauses`);
    else if (total + count > MAX_RUN_CLAUSES) over.set(i, `the targets of one run have more than ${MAX_RUN_CLAUSES} clauses together`);
    else total += count;
  }
  return over;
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
  // What the targets before this one have in receipt.json and in their programs. A target that is judged adds to it.
  held: { receipt: number; marks: number; programs: number };
  // The targets after this one.
  later: number;
  // Why the clauses of this target are not parsed, when they are over a limit.
  unparsed: string | undefined;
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
function readsOf(e: Expression): Needed[] {
  switch (e.kind) {
    case "literal":
    case "variable": return [];
    case "unary": return readsOf(e.operand);
    case "binary": return [e.left, e.right].flatMap(readsOf);
    case "conditional": return [e.condition, e.whenTrue, e.whenFalse].flatMap(readsOf);
    case "field": return [{ kind: "read_effect", sourceSpan: e.span }];
    case "allocate": return e.fields.flatMap(({ value }) => readsOf(value));
    case "call": throw new TypeError("loops and calls are not built yet");
  }
}

function neededByStatement(s: Statement): Needed[] {
  switch (s.kind) {
    case "assign":
    case "return": return readsOf(s.value);
    case "if": return [...readsOf(s.condition), ...s.thenBody.flatMap(neededByStatement), ...s.elseBody.flatMap(neededByStatement)];
    case "write": return [...readsOf(s.value), { kind: "write_effect", sourceSpan: s.targetSpan }];
    case "loop":
    case "evaluate": throw new TypeError("loops and calls are not built yet");
  }
}

/** The obligations that the lowered body needs, see Needed in decision.ts. */
export function neededOf({ body }: FunctionIr): Needed[] {
  return body.flatMap(neededByStatement);
}

// The bigint divisions and remainders, which throw on a zero divisor; dividing numbers never does. Not by the
// emitter's own test, so that a fault there does not hide a missing obligation.
function dividing(e: Expression, clauseId?: string): Division[] {
  const all = (...operands: Expression[]) => operands.flatMap((operand) => dividing(operand, clauseId));
  switch (e.kind) {
    case "literal":
    case "variable":
    case "field": return [];
    case "unary": return all(e.operand);
    case "binary": {
      const inside = all(e.left, e.right);
      if (e.type !== "bigint" || (e.operator !== "/" && e.operator !== "%")) return inside;
      const found = clauseId === undefined ? { kind: "source_division" as const } : { kind: "contract_division" as const, clauseId };
      return [...inside, { ...found, sourceSpan: e.span }];
    }
    case "conditional": return all(e.condition, e.whenTrue, e.whenFalse);
    case "allocate": return all(...e.fields.map(({ value }) => value));
    case "call": return all(...e.arguments);
  }
}

function divisionsOfStatement(s: Statement): Division[] {
  switch (s.kind) {
    case "assign":
    case "return":
    case "write": return dividing(s.value);
    case "if": return [...dividing(s.condition), ...[...s.thenBody, ...s.elseBody].flatMap(divisionsOfStatement)];
    case "loop":
    case "evaluate": throw new TypeError("loops and calls are not built yet");
  }
}

export function divisionsOf({ requires, ensures, body }: Pick<FunctionIr, "requires" | "ensures" | "body">): Division[] {
  return [...[...requires, ...ensures].flatMap(({ id, expression }) => dividing(expression, id)), ...body.flatMap(divisionsOfStatement)];
}

// A target that has passed every check of its source and its contract.
interface Checked {
  found: ProjectTarget;
  target: TargetResult["target"];
  check: FunctionCheck;
  parsed: Map<Clause, ParsedClause>;
  // The rules that the body and the clauses use, and their capabilities.
  used: string[];
  needs: ReturnType<typeof capabilitiesOf>;
}

// A step of verifyTarget goes on with what it found, or has ended the target.
type Ended = { ended: TargetResult };

// Finds the target and checks it and its contract (design "Order of checks").
async function checkTargetSource({ options, project, contract, entry, userInputs, parse, unparsed }: TargetRun): Promise<Ended | Checked> {
  const { file, symbol } = contract;
  let found: ProjectTarget;
  try {
    found = await project.target(file, symbol);
  } catch (error) {
    if (!(error instanceof ProjectError && TARGET_REASONS.includes(error.reasonCode))) throw error;
    const target = error.found ? spanned(file, symbol, error.found.sourceSha256, error.found.span) : { relativePath: file, symbol };
    return { ended: rejected(target, error.reasonCode, error.diagnostics) };
  }
  const { node, checker } = found;
  const target = spanned(file, symbol, found.sourceSha256, found.span);
  entry.target = target;
  if (unparsed !== undefined) return { ended: rejected(target, "UNSUPPORTED_SYNTAX", [{ message: unparsed, span: null }]) };
  const check = await project.analyze(() => checkFunction(node.getSourceFile(), node, checker, contract, found));
  if (check.reasonCode !== null) {
    const path = resolve(project.snapshot.root, file);
    return { ended: rejected(target, check.reasonCode, check.rejections.map(({ message, range }) =>
      ({ message, span: range && project.snapshot.position(path, range.start, range.end) }))) };
  }
  const effects = checkEffects(contract, check.parameters, check.records);
  if (effects.length > 0) {
    return { ended: rejected(target, "INVALID_CONTRACT", effects.map(({ span, message }) => ({ message, span }))) };
  }
  const parsed = await parse();
  const clauseCheck = checkClauses(contract, { parameters: check.parameters, returnType: check.returnType! }, parsed);
  if (clauseCheck.rejections.length > 0) {
    return { ended: rejected(target, "INVALID_CONTRACT", clauseCheck.rejections.map(({ clause, message }) =>
      ({ message, span: clause?.span ?? null }))) };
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
    return { ended: rejected(target, reason, closed.map((id) =>
      ({ message: `the capability ${id} is closed: its rules are not qualified, see semantics/qualification.json`, span: spanOf(id) }))) };
  }
  const problem = checkWitnesses(userInputs, check.parameters);
  if (problem !== null) return { ended: rejected(target, "INVALID_WITNESS_FILE", [{ message: problem, span: null }]) };
  return { found, target, check, parsed, used, needs };
}

// What the proofs of a target work on.
interface Lowered {
  ir: FunctionIr;
  program: ReturnType<typeof emitProgram>;
  precondition: ReturnType<typeof emitPrecondition>;
  obligations: UnjudgedObligation[];
  claim: Claim;
}

// The typed form, the two programs and the claim of a checked target, if the limits of the run have room for it.
async function lowerTarget(
  { options, project, contract, contractDigest, held, later }: TargetRun, { found, target, check, parsed, used, needs }: Checked,
): Promise<Ended | Lowered> {
  const { file } = contract;
  const signature = { parameters: check.parameters, returnType: check.returnType!, fields: check.fields };
  const ir = await project.analyze(() => lowerFunction(found, contract, signature, parsed));
  let program: ReturnType<typeof emitProgram>;
  try {
    program = emitProgram(ir);
  } catch (error) {
    if (!(error instanceof ProgramLimitError)) throw error;
    return { ended: rejected(target, "UNSUPPORTED_SYNTAX", [{ message: error.message, span: null }]) };
  }
  const precondition = emitPrecondition(ir);
  // The precondition program is counted also when it does not run, which depends on the search.
  const programs = program.text.length + precondition.text.length;
  const budget = options.maxRunProgramBytes ?? MAX_RUN_PROGRAM_BYTES;
  if (!fits(held.programs, programs, budget)) {
    return { ended: rejected(target, "UNSUPPORTED_SYNTAX", [{ message: `the Viper programs of one run would be longer than ${budget} bytes together`, span: null }]) };
  }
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

  // What the receipt will hold of the target, with each obligation at its longest. Before the first proof, so
  // that a target that does not fit costs none and the targets before it keep their results.
  const receiptShare = options.maxTargetReceiptBytes ?? MAX_TARGET_RECEIPT_BYTES;
  const receiptLimit = options.maxRunReceiptBytes ?? MAX_RUN_RECEIPT_BYTES;
  const unjudged = obligations.map((obligation) => explainObligation({ ...obligation, state: "UNSUPPORTED", diagnostic: "x".repeat(256) }));
  const results = resultBytes(claim.inputDomain, check.returnType!, program.members);
  const stated = receiptText({ target, claim, obligations: unjudged });
  const size = Buffer.byteLength(stated) + results.short;
  // A proved obligation has one absent field more than the unproved one of the estimate.
  const marks = structureOf(Buffer.from(stated)).marks + 2 * obligations.length + results.marks;
  const marksLimit = options.maxRunReceiptMarks ?? MAX_RUN_RECEIPT_MARKS;
  const reserved = later * Math.min(MAX_ENDED_BYTES, receiptLimit >>> 10);
  const over = size + results.long > receiptShare ? `the target would have more than ${receiptShare} bytes in the receipt`
    : !fits(held.receipt + reserved, size, receiptLimit) ? `the targets of one run would have more than ${receiptLimit} bytes in the receipt together, of which ${
      KEPT_BYTES} are kept for targets of at most ${SMALL_BYTES}`
    : held.marks + marks > marksLimit ? `the targets of one run would have more than ${marksLimit} values in the receipt together` : undefined;
  if (over !== undefined) return { ended: rejected(target, "UNSUPPORTED_SYNTAX", [{ message: over, span: null }]) };
  held.receipt += size;
  held.marks += marks;
  held.programs += programs;

  return { ir, program, precondition, obligations, claim };
}

async function proveTarget(
  { options, project, tools, work, files, index, contract, userInputs, container, compiler }: TargetRun,
  { found, target, check, used }: Checked, { ir, program, precondition, obligations, claim }: Lowered,
): Promise<TargetResult> {
  const method = program.members.at(-1)!;
  const claimEffects = claim.effects;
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
    needed: neededOf(ir),
    // No call is accepted yet, so a target has none.
    calls: [],
    loops: check.loops,
    callees: [],
    divisions: divisionsOf(ir),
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
  // What the search left untried is said, also when no main proof runs.
  const problems: Diagnostic[] = search.problem ? [searchNote(search.problem)] : [];
  if (!search.proveMain) {
    const rejected = decide(facts);
    return { ...ended(rejected), diagnostics: [...rejected.diagnostics, ...problems] };
  }

  const main = await prove("program.vpr", "runner-result.json", "log.txt", program);
  const proof = readMainProof(main, obligations);
  let replay: Replay = { status: "not_needed" };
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
      modules: () => project.modulesOf(found),
      ...(replayWitness && { recorded: replayWitness }),
      folder: replayFolder,
      analysisLimitMs: project.analysisLeftMs(),
      compiler,
      ...("run" in available ? { run: available.run } : BROKEN.has(available.reason) && { broken: true }),
    });
    replay = report.replay;
    if (report.record) save("replay.json", recordBytes(report.record));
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

async function verifyTarget(run: TargetRun): Promise<TargetResult> {
  const checked = await checkTargetSource(run);
  if ("ended" in checked) return checked.ended;
  const lowered = await lowerTarget(run, checked);
  return "ended" in lowered ? lowered.ended : proveTarget(run, checked, lowered);
}
