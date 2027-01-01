// The part of `verify` that reads the input files and the project, and judges each target. It loads the
// `typescript` package, so verify.ts loads it only after the tools have passed their check.
import type { Constant } from "./frontend/constants.ts";
import type { Invocations } from "./evidence/invocations.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { SyntaxKind, type CallExpression } from "typescript/ast";
import { runRunner } from "./backend/runner.ts";
import {
  decide, readMainProof, statusOf, type Decision, type Division, type Facts, type LoweredLoop, type Needed, type ProgramRun,
  type UnjudgedObligation,
  calleeRow, type CallAt,
} from "./decision.ts";
import {
  assumptionsOf, computedReadsOf, printedMark, takenText, handedText, MAX_CANDIDATES, PERMISSION_POLICY, closureOf, contractDigestOf, explainObligation, explainTarget, MAX_TRACE_STATE, obligationsFile, searchNote,
  type Caveat, type Claim, type ClauseWitness, type ClosureMember, type Diagnostic, type ReasonCode, type ReceiptTrace, type Replay, type SourcePosition,
  type Status, type TargetResult, type ClaimConstant, type Value, type CandidateInputs,
} from "./evidence/receipt.ts";
import { elementTypeOf, isArray, MAX_RECORD_PARAMETERS, numberText, stringText, type ArrayKind } from "./values.ts";
import { elementTypesOf, madeInMethod } from "./lower/loops.ts";
import { MAX_CONTENT_MARKS, MAX_FILE_MARKS, MAX_TOTAL_BYTES } from "./evidence/bundle.ts";
import { fitBundle } from "./evidence/fit.ts";
import type { ReplayRequest } from "./evidence/container.ts";
import { replayTarget, type ReplayReport, type Unsuggested } from "./evidence/replay.ts";
import { canonicalInput, fromFile, inputText, toFile, type Input, MAX_ELEMENTS } from "./evidence/input.ts";
import { traceTarget, type TraceReport } from "./evidence/trace.ts";
import { checkWitnesses, findInput, readWitnesses, satisfiesInTurns } from "./evidence/witness.ts";
import { emptyPreconditions, OutOfWork } from "./evaluate.ts";
import { callsOf, runOrder, type CalleeName } from "./frontend/calls.ts";
import { capabilitiesOf, capabilityOf, closedMessage, inputTypes, isType, openCapabilities, type CapabilityId } from "./frontend/capabilities.ts";
import { profileOf } from "./frontend/capabilities.ts";
import { checkClauses, namedConstants, parseClauses, readContracts, type ParsedClause, type TargetContract, type Clause } from "./frontend/contracts.ts";
import { openProject, ProjectError, type OpenProject, type ProjectTarget } from "./frontend/project.ts";
import { readChecked } from "./frontend/snapshot.ts";
import { checkEffects } from "./frontend/effects.ts";
import { checkFunction, UNWRITTEN, type CalleeEntry, type CalleeSignature, type FunctionCheck, type LoopCheck } from "./frontend/subset.ts";
import { sha256 } from "./hash.ts";
import { structureOf } from "./json.ts";
import type { Expression, FunctionIr, Statement } from "./lower/ir.ts";
import { lowerFunction, rules as enabledRules, type Callee } from "./lower/lower.ts";
import { indexTermsOf } from "./lower/quantifiers.ts";
import { clauseAnswers, loopCaveats, probeCaveats, type Probes } from "./probes.ts";
import { clauseWitnesses } from "./meaning.ts";
import { emitPrecondition, emitProbes, emitProgram, modelParameters, usesRecordSets, ProgramLimitError, type Program } from "./silver/emit.ts";
import { MapBuilder } from "./silver/map.ts";
import { resolvedClause, type ResolvedContract } from "./evidence/contract.ts";
import { textProblem } from "./silver/text.ts";
import { unendingLoops } from "./termination.ts";
import { printStack } from "./terminal.ts";
import { installedPrograms, type LockFile, type ReplayReason } from "./toolchain.ts";
import type { CompilerStart } from "./confine.ts";
import { bareTarget, homeOf, projectRootOf, receiptDiagnostics, runWithoutHome, type Container, type Gathered, type Tools, type VerifyOptions } from "./verify.ts";

// The design limit for contracts.json and the witness file.
const MAX_INPUT_BYTES = 1 << 20;
// M3 design "Limits of one target". The programs of all targets are kept in memory until the bundle is written.
const MAX_RUN_PROGRAM_BYTES = 256 * 1024 * 1024;
// The probe program of one target has its requires once for each clause. A longer one is not made, and each of
// its probes is without an answer. The probe programs of a run have room of their own, so that they take none
// from the proofs: a target that was proved before them is still proved.
const MAX_PROBE_PROGRAM_BYTES = 4 * 1024 * 1024;
const MAX_RUN_PROBE_BYTES = 32 * 1024 * 1024;
// The values of the candidate inputs of one target together. They and the caveats take no room of the limits of
// the receipt, so that no target is refused for them (evidence design "Limits"): the receipt file has that room.
const MAX_CANDIDATE_TEXT = 16 * 1024;
// What the targets have in receipt.json together, without the long values of their results. Design "What a run
// writes and keeps" has the sum: receipt.json may have 185 MiB.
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
// `long` is what bigint and string values can add: at most 512 KiB for a target, and 768 KiB for one with a loop or a call.
// `traced` has, for such a target, the types and names of everything that the state of a trace can list.
export function resultBytes(
  domain: Claim["inputDomain"], returned: string, members: readonly string[], traced?: readonly { name: string; type: string }[],
): { short: number; long: number; marks: number } {
  let values = 0;
  // Also a type that can be `null` or `undefined`, written with `?`.
  const isLong = (type: string) => ["bigint", "string"].includes(type.replace("?", ""));
  let long = isLong(returned);
  const value = (type: string) => {
    values++;
    long ||= isLong(type);
    return { type, value: "" };
  };
  const given = domain.map((parameter, i) => (parameter.type === "record" || parameter.type === "array"
    ? { type: "record", ref: `o${i}` } : value(parameter.type)));
  const objects = domain.flatMap((parameter, i) => (parameter.type === "record"
    ? [{ id: `o${i}`, fields: Object.fromEntries(parameter.fields.map(({ name, type }) => [name, value(type)])) }] : []));
  // Record arrays: element record objects are distinct objects bounded by MAX_RECORD_PARAMETERS and heapText <= MAX_VALUE_TEXT.
  const recordArrays = domain.filter((parameter): parameter is Extract<Claim["inputDomain"][number], { type: "array"; element: "record" }> =>
    parameter.type === "array" && parameter.element === "record");
  const elementRecords: { id: string; fields: Record<string, { type: string; value: string }> }[] = [];
  if (recordArrays.length > 0) {
    const fieldSets = recordArrays.map(({ fields }) => fields);
    if (recordArrays.length > 1) {
      const union = new Map<string, { name: string; type: string }>();
      for (const fields of fieldSets) {
        for (const field of fields) {
          const prev = union.get(field.name);
          if (!prev || (!isLong(prev.type) && isLong(field.type))) union.set(field.name, field);
        }
      }
      fieldSets.push([...union.values()] as typeof fieldSets[number]);
    }
    const maxRecords = Math.max(0, MAX_RECORD_PARAMETERS - objects.length - 1);
    let best: { fields: readonly { name: string; type: string }[]; count: number; bytes: number } = { fields: [], count: 0, bytes: -1 };
    for (const fields of fieldSets) {
      const weight = 100 + fields.reduce((sum, { name }) => sum + name.length + 100, 0);
      const count = Math.min(maxRecords, Math.floor(MAX_VALUE_TEXT / weight));
      const sample = {
        object: { id: "o255", fields: Object.fromEntries(fields.map(({ name, type }) => [name, { type, value: "" }])) },
        accesses: fields.flatMap(({ name }) => ["read", "write"].map((operation) => ({ operation, object: "o255", field: name }))),
      };
      const bytes = count * Buffer.byteLength(JSON.stringify(sample));
      if (bytes > best.bytes) best = { fields, count, bytes };
    }
    for (let j = 0; j < best.count; j++) {
      const id = `o${objects.length + 1 + j}`;
      elementRecords.push({ id, fields: Object.fromEntries(best.fields.map(({ name, type }) => [name, value(type)])) });
    }
  }
  const allObjects = [...objects, ...elementRecords];
  const accesses = allObjects.flatMap(({ id, fields }) => Object.keys(fields)
    .flatMap((field) => ["read", "write"].map((operation) => ({ operation, object: id, field }))));
  // Arrays: an input has at most this many elements in all, so one array with each of them bounds them together.
  const elements = domain.some(({ type }) => type === "array")
    ? Array.from({ length: MAX_ELEMENTS }, () => ({ type: "", value: "" })) : [];
  long ||= elements.length > 0;
  const arrays = elements.length > 0 ? [{ id: "o0", length: MAX_ELEMENTS, elements }] : [];
  const used = elements.flatMap((_, i) => ["read", "write"].map((operation) => ({ operation, object: "o0", field: String(i) })));
  const witness = { arguments: given, objects: [...allObjects, ...arrays] };
  const state = traced?.filter(({ type }) => type !== "record").map(({ name, type }) => ({ name, value: value(type) }));
  // The longest names that the fields of a trace can have.
  const first = state && {
    kind: "call_requires", clauseId: "invariants[999].clauses[999]", callee: 99, iteration: 100_000_000, state,
    span: { file: "x".repeat(4096), startByte: 1 << 20, endByte: 1 << 20, startUtf16: 1 << 20, endUtf16: 1 << 20 },
  };
  const text = receiptText({
    ...(first && { trace: { status: "clause_false", input: witness, first } }),
    backend: { selectedMembers: members, observedMembers: members },
    nonVacuity: { witness },
    replay: { witness, concreteOutcome: { heap: witness.objects, accesses: [...accesses, ...used] } },
  });
  const shape = Buffer.byteLength(text);
  const longest = long ? MAX_VALUE_TEXT : 0;
  // Two witnesses, a heap and a returned value, and the input and state of a trace.
  const marks = structureOf(Buffer.from(text)).marks + OTHER_MARKS;
  return { short: shape + 3 * values * SHORT_VALUE + OTHER_BYTES, long: (first ? 6 : 4) * longest, marks };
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

// reproduce passes this with the options of verify: the calls of each target, which a receipt does not have for a
// caller that its callees ended.
export interface CallsSink { onCalls?: (target: number, calls: readonly CallAt[]) => void }

// The steps after the tool check, in the design's order.
export async function analyse(
  options: VerifyOptions, work: string, gathered: Gathered,
  { lock, tools, container, externalRoots, start }: {
    lock: LockFile; tools: Tools; container: Container; externalRoots: readonly string[]; start: CompilerStart;
  },
): Promise<void> {
  const { files, targets, invocations } = gathered;
  // Of the targets that have finished, counted from the input alone: what a proof or replay gives decides about no
  // other target.
  const held = { receipt: 0, marks: 0, programs: 0, probes: 0 };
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
    start,
  });
  try {
    const compiler = options.compiler ?? join(installedPrograms().typescriptPlatform, "lib", "tsc");
    const unparsed = overClauseLimits(contracts);
    const clauses = contracts.flatMap((contract, i) => (unparsed.has(i) ? [] : clausesOf(contract)));
    let parsed: Map<Clause, ParsedClause> | undefined;
    const parse = async () => {
      // Asked before analyze(), during which the time that is left does not change.
      const left = project.analysisLeftMs();
      // The clauses of all targets are parsed at once, whichever target asks first.
      const { target } = invocations;
      invocations.target = null;
      parsed ??= await project.analyze(() => (options.parse ?? parseClauses)(clauses, start, compiler, left));
      invocations.target = target;
      return parsed;
    };
    // Each target is found and its calls are read before any is judged: they give the order of the run.
    const resolved: Resolved[] = [];
    const gates = options.openCapabilities ?? openCapabilities();
    for (const contract of contracts) resolved.push(await resolveTarget(project, contract, contracts, gates));
    const { onCalls } = options as VerifyOptions & CallsSink;
    resolved.forEach(({ calls }, i) => onCalls?.(i, calls.filter(({ index }) => index >= 0).map(({ index, span }) => ({ index, span }))));
    const { order, cycles } = runOrder(resolved.map(({ calls }) => calls.flatMap(({ index }) => (index < 0 ? [] : [index]))));
    const cycleOf = new Map(cycles.flatMap((members, n) => members.map((member) => [member, n] as const)));
    const judged: Judged[] = contracts.map(() => ({}));
    const lines = new Map<string, (at: number) => number>();
    for (const [position, index] of order.entries()) {
      const contract = contracts[index]!;
      const userInputs = witnesses[index]!;
      invocations.target = index;
      const { found, refused, calls } = resolved[index]!;
      const entries = new Map(calls.map((call): [CallExpression, CalleeEntry] =>
        [call.node, calleeEntry(call, index, contracts, cycleOf, judged)]));
      const { result, counted } = await verifyTarget({ options, project, tools, work, files, index, contract, contracts, entry: targets[index]!, userInputs, container, parse, compiler, start, contractDigest: gathered.contractDigest, held, later: order.length - position - 1, unparsed: unparsed.get(index), found, refused, calls, entries, judged, targets, lines, invocations });
      targets[index] = { ...result, diagnostics: receiptDiagnostics(result.diagnostics, homeOf(options)) };
      // A target with a claim was counted before its proof, and so was a caller that then ended without one.
      if (result.claim === undefined && !counted) {
        const ended = explainTarget(targets[index]!);
        held.receipt += receiptBytes(ended);
        held.marks += receiptMarks(ended);
      }
      // The files are kept until the bundle is written.
      fitBundle(files, targets, { bytes: options.maxBundleBytes ?? MAX_TOTAL_BYTES, marks: MAX_CONTENT_MARKS, fileMarks: MAX_FILE_MARKS });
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

// A call of a target. `index` is that of the callee among the targets, -1 when it is none of them.
interface Call {
  node: CallExpression;
  // Of the call, and of the function as the source names it.
  span: SourcePosition;
  callee: CalleeName | { problem: string };
  index: number;
}

// A target as the project has it, and its calls.
interface Resolved { found?: ProjectTarget; refused?: ProjectError; calls: Call[] }

// What the callers of a target need of it. `ir` is there when it was lowered, which depends on the input alone.
// `math`: the target, or a function that it calls, uses `Math`. `reads`: it, or a function that it calls, reads
// a module constant. `files`: those of the target and of what it calls.
interface Judged { signature?: Omit<CalleeSignature, "target">; ir?: FunctionIr; claim?: Claim; digest?: string; math?: boolean; number?: boolean; object?: boolean; reads?: boolean; held?: boolean; files?: ReadonlySet<string>; imported?: ReadonlySet<string>; readPlaces?: ReadonlySet<string> }

// The capabilities whose gate is judged before everything that a loop or a call can bring.
const LOOPS_AND_CALLS: readonly CapabilityId[] = ["control.loop", "call.closed"];

// M4 design "Capability": while a gate is closed, a target that needs it ends with UNSUPPORTED_SYNTAX at the
// first loop or call, as before there were any. Without it the check would give a reason that only a loop or a
// call brings, such as a missing invariant. An invariant in the contract needs the gate of loops.
function gated(
  check: FunctionCheck, contract: TargetContract, open: ReadonlySet<CapabilityId>, position: (at: { start: number; end: number }) => SourcePosition,
): Diagnostic[] {
  const math = open.has("scalar.math") ? undefined
    : check.places.get(check.rules.find((rule) => capabilityOf(rule) === "scalar.math") ?? "") ?? check.mathAt;
  const ofMath = math ? [{ message: closedMessage("scalar.math"), span: position(math) }] : [];
  return [...ofMath, ...[...LOOPS_AND_CALLS, "module.constant" as const, "function.value" as const, "scalar.builtins" as const].flatMap((id) => {
    if (open.has(id)) return [];
    const used = check.rules.some((rule) => capabilityOf(rule) === id);
    if (!used && !(id === "control.loop" && contract.invariants.length > 0)) return [];
    const first = [...check.places].find(([of]) => capabilityOf(of) === id)?.[1];
    return [{ message: closedMessage(id), span: first ? position(first) : null }];
  })];
}

// Design limit "Length of a target function": nothing in a longer one is read. checkFunction refuses it.
const MAX_FUNCTION_LENGTH = 262_144;

async function resolveTarget(
  project: OpenProject, { file, symbol }: TargetContract, contracts: readonly TargetContract[], open: ReadonlySet<CapabilityId>,
): Promise<Resolved> {
  let found: ProjectTarget;
  try {
    found = await project.target(file, symbol);
  } catch (error) {
    if (!(error instanceof ProjectError && TARGET_REASONS.includes(error.reasonCode))) throw error;
    return { refused: error, calls: [] };
  }
  if (found.span.endUtf16 - found.span.startUtf16 > MAX_FUNCTION_LENGTH) return { found, calls: [] };
  // While calls are closed, no name is looked up: the caller ends at its gate, no file is read for it, and the
  // order of the run is that of the contract.
  const names = open.has("call.closed") ? project : { ...project, callee: async () => ({ problem: closedMessage("call.closed") }) };
  const calls = (await callsOf(found, names)).map(({ node: call, callee }): Call => ({
    node: call,
    span: found.position(call),
    callee,
    // The same file, as contracts.json writes it, and the same symbol.
    index: "problem" in callee ? -1 : contracts.findIndex((one) => one.file === callee.file && one.symbol === callee.symbol),
  }));
  return { found, calls };
}

// What the check of a caller is told about one of its calls (M4 design "Which function a name means").
function calleeEntry(
  { callee, index }: Call, caller: number, contracts: readonly TargetContract[], cycleOf: ReadonlyMap<number, number>,
  judged: readonly Judged[],
): CalleeEntry {
  if ("problem" in callee) return { problem: callee.problem };
  const own = contracts[caller]!.symbol;
  if (index < 0) {
    return { problem: `${callee.symbol} of ${callee.file} is not a target in contracts.json: list it with its contract, with "file": "${
      callee.file}" also when contracts.json names that file by another path` };
  }
  if (cycleOf.has(caller) && cycleOf.get(caller) === cycleOf.get(index)) {
    const back = index === caller ? "" : `, because ${callee.symbol} calls ${own}, directly or through others`;
    return { problem: `the call of ${callee.symbol} in ${own} is recursive${back}: recursion is not supported` };
  }
  // A callee that is on no cycle with its caller is judged before it.
  const { signature } = judged[index]!;
  return signature ? { signature: { target: index, ...signature } } : { refused: index };
}

// The result of a caller with a callee that is not PROVED in this run, or undefined when every callee is.
function byCallees(target: TargetResult["target"], calls: readonly Call[], targets: readonly TargetResult[]): TargetResult | undefined {
  const row = calleeRow(calls, targets);
  if (!row) return undefined;
  const callee = targets[row.call.index]!;
  const message = `the called function ${callee.target.symbol} of ${callee.target.relativePath} is ${callee.status} (${
    callee.reasonCode}), so no proof of this function was started`;
  return rejected(target, row.reasonCode, [{ message, span: row.call.span }]);
}

// The loops of the lowered body, for the comparison with those of the source.
function loweredLoops(body: readonly Statement[]): LoweredLoop[] {
  return body.flatMap((s): LoweredLoop[] => {
    if (s.kind === "if") return [...loweredLoops(s.thenBody), ...loweredLoops(s.elseBody)];
    if (s.kind !== "loop") return [];
    // A for has one update. More would be none that the source has, so they are given a kind of their own.
    const kind = s.update.length > 1 ? SyntaxKind.Unknown : s.form === "for" ? SyntaxKind.ForStatement : SyntaxKind.WhileStatement;
    return [{ span: s.span, kind, condition: s.condition.span, update: s.update[0]?.span ?? null }, ...loweredLoops(s.body)];
  });
}

const LINES_MARK = 4096;

// The line of a position of the text. The text is read once, and only the count of the ends before every
// LINES_MARK units is kept, so that a file of any number of lines takes little memory and each loop little time.
export function lineCounter(text: string): (at: number) => number {
  // CR LF is one end.
  const ends = (at: number) => {
    const unit = text.charCodeAt(at);
    return unit === 13 || (unit === 10 && text.charCodeAt(at - 1) !== 13) || unit === 0x2028 || unit === 0x2029;
  };
  const marks = new Uint32Array(Math.floor(text.length / LINES_MARK) + 1);
  for (let at = 0, count = 0; at <= text.length; at++) {
    if (at % LINES_MARK === 0) marks[at / LINES_MARK] = count;
    if (ends(at)) count++;
  }
  return (at) => {
    let line = marks[Math.floor(at / LINES_MARK)]! + 1;
    for (let before = at - (at % LINES_MARK); before < at; before++) if (ends(before)) line++;
    return line;
  };
}

// claim.invariants: the entries of the contract, each with the line of its loop. `lines` has the counter of
// each file of the run, by its hash.
function claimInvariants(
  contract: TargetContract, loops: readonly LoopCheck[], { node, sourceSha256 }: ProjectTarget,
  lines: Map<string, (at: number) => number>,
) {
  let lineOf = lines.get(sourceSha256);
  if (!lineOf) lines.set(sourceSha256, lineOf = lineCounter(node.getSourceFile().text));
  return contract.invariants.map(({ id, loop, clauses }) => {
    const found = loops.find(({ span }) => span.startByte === loop.startByte && span.endByte === loop.endByte);
    if (!found) throw new TypeError(`${id} is no loop of the function`);
    const startLine = lineOf(found.span.startUtf16);
    return { id, loop: { ...loop, startLine }, sourceSha256, clauses: clauses.map(({ id, text }) => ({ id, text })) };
  });
}

// The constants of a claim: each declaration once, by file and place.
function claimConstants(used: readonly Constant[]): ClaimConstant[] {
  const found = new Map(used.map(({ declaration: { name, file, span }, type, value, negated }) => {
    // The value of the constant, which a `-` of its declaration is part of.
    const of = negated ? -(value as bigint | number) : value;
    const written: Value = type === "bigint" ? { type, value: String(of) }
      : type === "number" ? { type, value: numberText(of as number) }
      : type === "string" ? { type, value: stringText(of as string) }
      : type === "boolean" ? { type, value: of as boolean }
      : { type };
    return [`${file}:${span.startByte}`, { name, file, value: written, span }] as const;
  }));
  return [...found.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.span.startByte - b.span.startByte));
}

// The traces of the inputs of replay (M4 design "What a rejected invariant means"). A recorded one is tried
// first, when it satisfies the preconditions.
async function traceOf(ir: FunctionIr, { inputs, outcomes }: ReplayReport, recorded: Input | undefined) {
  const [all, ran] = [[...inputs], [...outcomes]];
  const holds = async (input: Input) => {
    try {
      return await satisfiesInTurns(ir.requires, input);
    } catch (error) {
      if (!(error instanceof OutOfWork)) throw error;
      return false;
    }
  };
  if (recorded && (await holds(recorded))) {
    const text = canonicalInput(recorded);
    const at = all.findIndex((input) => canonicalInput(input) === text);
    const [outcome = null] = at < 0 ? [] : ran.splice(at, 1);
    if (at >= 0) all.splice(at, 1);
    all.unshift(recorded);
    ran.unshift(outcome);
  }
  return traceTarget(ir, all, ran);
}

// As the receipt holds it: without a state whose text is too long.
function receiptTrace({ first, ...trace }: TraceReport): ReceiptTrace {
  if (!first) return trace;
  const { state, ...rest } = first;
  return { ...trace, first: Buffer.byteLength(JSON.stringify(state)) > MAX_TRACE_STATE ? rest : first };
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
  start: CompilerStart;
  // Of contracts.json, where the clauses of the obligations are.
  contractDigest: string;
  // What the targets before this one have in receipt.json and in their programs. A target that is judged adds to it.
  held: { receipt: number; marks: number; programs: number; probes: number };
  invocations: Invocations;
  // The targets after this one.
  later: number;
  // Why the clauses of this target are not parsed, when they are over a limit.
  unparsed: string | undefined;
  // All targets of the contract, what the callers of each need, and their results, in the order of the contract.
  contracts: readonly TargetContract[];
  judged: Judged[];
  lines: Map<string, (at: number) => number>;
  targets: readonly TargetResult[];
  // The target as the project has it, or why it has none, its calls, and what its check is told about them.
  found: ProjectTarget | undefined;
  refused: ProjectError | undefined;
  calls: readonly Call[];
  entries: ReadonlyMap<CallExpression, CalleeEntry>;
}

// The reasons of openProject().target() that end only their target.
const TARGET_REASONS: ReasonCode[] = [
  "PATH_NOT_ALLOWED", "TARGET_NOT_FOUND", "UNSUPPORTED_SYNTAX", "UNSUPPORTED_COMPILER_OPTIONS",
];

// byCallees, and for `analyze` the callees that are not ready: theirs is what stands in the way.
function endedByCallees({ options, index, calls, targets }: TargetRun, target: TargetResult["target"]): TargetResult | undefined {
  const ended = byCallees(target, calls, targets);
  if (ended) options.blocked?.set(index, [...new Set(calls.flatMap((call) => (targets[call.index]!.status === "PROVED" ? [] : [call.index])))]);
  return ended;
}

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
const BROKEN: ReadonlySet<ReplayReason> = new Set(["wrong_engine", "engine_timeout", "engine_not_supported", "test_run_failed", "not_confined"]);

// Not by the emitter's own walk, so that a fault there does not hide a missing obligation.
function domainIds({ parameters, fields, effects }: FunctionIr): string[] {
  return [
    ...parameters.flatMap(({ literals, nullable }, i) => (literals || nullable ? [`domain[${i}]`] : [])),
    ...effects.flatMap(({ parameter, field }) =>
      (fields.some(({ name, literals, nullable }) => name === field && (literals || nullable)) ? [`domain[${parameter}].${field}`] : [])),
  ];
}

// The reads of an expression and the reads and writes of a body, each with the span that its obligation has.
// Clauses, the copies of the entry state and the writes that fill a new object have none. Both switches name
// every node and return a value, so a new node of the IR does not compile until it is named here.
function neededByExpression(e: Expression, callees: FunctionIr["callees"], held?: Expression): Needed[] {
  if (e === held) return [];
  const all = (...operands: Expression[]) => operands.flatMap((operand) => neededByExpression(operand, callees, held));
  switch (e.kind) {
    case "literal":
    case "variable": return [];
    case "unary":
    case "wrap":
    case "length":
    case "array-length":
    case "narrow": return all(e.operand);
    case "binary": return all(e.left, e.right);
    case "conditional": return all(e.condition, e.whenTrue, e.whenFalse);
    case "field": return [{ kind: "read_effect", sourceSpan: e.span }];
    case "element-field": return [...all(e.object), { kind: "read_effect", sourceSpan: e.span }];
    case "element": return [...all(e.array, e.index), { kind: "read_effect", sourceSpan: e.span }, { kind: "index_bounds", sourceSpan: e.span }];
    case "quantifier": throw new TypeError("a quantifier in a body");
    case "allocate": return e.fields.flatMap(({ value }) => neededByExpression(value, callees, held));
    case "array-literal": return e.elements.flatMap((value) => neededByExpression(value, callees, held));
    case "call": {
      const { fn } = callees[e.callee]!;
      const index = e.callee;
      return [
        ...e.arguments.flatMap((argument) => neededByExpression(argument, callees, held)),
        ...[...fn.effects, ...fn.elementEffects ?? [], ...fn.elementFieldEffects ?? []].map(({ id, parameter }): Needed =>
          ({ kind: "call_effect", sourceSpan: e.arguments[parameter]!.span, callee: { index, id } })),
        ...domainIds(fn).map((id): Needed => ({ kind: "call_requires", sourceSpan: e.span, callee: { index, id } })),
        ...fn.requires.map(({ id }): Needed => ({ kind: "call_requires", sourceSpan: e.span, callee: { index, id } })),
        { kind: "call_transfer", sourceSpan: e.span, callee: { index } },
      ];
    }
  }
}

function neededByStatement(s: Statement, callees: FunctionIr["callees"]): Needed[] {
  const read = (e: Expression) => neededByExpression(e, callees);
  const all = (statements: Statement[]) => statements.flatMap((one) => neededByStatement(one, callees));
  switch (s.kind) {
    case "assign":
    case "return":
    case "evaluate": return read(s.value);
    case "if": return [...read(s.condition), ...all(s.thenBody), ...all(s.elseBody)];
    case "write": return [...read(s.value), { kind: "write_effect", sourceSpan: s.targetSpan }];
    case "write-element-field": return [
      ...read(s.object), ...neededByExpression(s.value, callees, s.object),
      { kind: "write_effect", sourceSpan: s.targetSpan },
    ];
    case "write-element": return [
      // Of an update, the array and the index stand in the read of the value.
      ...(s.update ? [] : [...read(s.array), ...read(s.index)]), ...read(s.value),
      { kind: "write_effect", sourceSpan: s.targetSpan }, { kind: "index_bounds", sourceSpan: s.targetSpan },
    ];
    case "loop": return [
      ...all(s.test), ...read(s.condition), ...all(s.body), ...all(s.update),
      ...s.invariants.flatMap(({ id, span }) =>
        (["invariant_entry", "invariant_kept"] as const).map((kind): Needed => ({ kind, clauseId: id, sourceSpan: span }))),
    ];
  }
}

/** The obligations that the lowered body needs, see Needed in decision.ts. */
export function neededOf(fn: FunctionIr): Needed[] {
  const { body, callees, parameters } = fn;
  const needed = body.flatMap((statement) => neededByStatement(statement, callees));
  if (!usesRecordSets(fn)) return needed;
  const createdArrays = madeInMethod(fn);
  const escape = (sourceSpan: Needed["sourceSpan"]) => needed.push({ kind: "record_escape", sourceSpan });
  const seen = new WeakSet<object>();
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null || seen.has(node)) return;
    seen.add(node);
    const value = node as Extract<Expression, { kind: "call" }> | Extract<Statement, { kind: "write-element" }>;
    if (value.kind === "write-element" && value.array.type === "record[]" &&
      parameters.some(({ type }) => type === "record[]")) escape(value.targetSpan);
    if (value.kind === "call") {
      const callee = callees[value.callee]!.fn;
      const writesEntry = (callee.elementEffects ?? []).some(({ parameter, mode }) => {
        if (mode !== "write" || callee.parameters[parameter]?.type !== "record[]") return false;
        const arg = value.arguments[parameter]!;
        return arg.kind !== "variable" || !createdArrays.has(arg.variable);
      });
      if (writesEntry) {
        for (const [i, { type }] of callee.parameters.entries()) {
          if (type === "record" || type === "record[]") escape(value.arguments[i]!.span);
        }
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(body);
  return needed;
}

// The invariant clauses of all loops.
function invariantsOf(statements: Statement[]): Extract<Statement, { kind: "loop" }>["invariants"] {
  return statements.flatMap((s) => {
    if (s.kind === "if") return invariantsOf([...s.thenBody, ...s.elseBody]);
    return s.kind === "loop" ? [...invariantsOf(s.body), ...s.invariants] : [];
  });
}

// The contract of a target as it was read, from its typed form and its claim.
function resolvedContract(ir: FunctionIr, claim: Claim, file: string, symbol: string): ResolvedContract {
  const read = new Map([...ir.requires, ...ir.ensures, ...invariantsOf(ir.body)].map((clause) => [clause.id, clause]));
  const assigned = new Set(ir.locals.flatMap(({ kind, index }) => (kind === "copy" ? [index] : [])));
  const resolved = ({ id, text }: { id: string; text: string }) => resolvedClause(read.get(id)!, text, assigned);
  const effectSpans = new Map([...ir.effects, ...ir.elementEffects ?? [], ...ir.elementFieldEffects ?? []].map(({ id, span }) => [id, span]));
  return {
    schemaVersion: 1,
    target: { file, symbol },
    contractSha256: contractDigestOf(claim),
    clauses: [...claim.preconditions, ...claim.postconditions].map(resolved),
    loops: (claim.invariants ?? []).map(({ id, loop, clauses }) => ({ id, loop, clauses: clauses.map(resolved) })),
    inputDomain: claim.inputDomain,
    effects: claim.effects.map((effect) => ({ ...effect, span: effectSpans.get(effect.id)! })),
    features: claim.features,
    assumptions: claim.assumptions,
    callees: claim.callees ?? [],
  };
}

/** The lines of elements that a method needs and that no effect and no clause has (M6 design "Loops"). */
export function elementLinesOf(ir: FunctionIr): ("element_frame" | "element_return")[] {
  const typeOf = (parameter: number) => elementTypeOf(ir.parameters[parameter]!.type as ArrayKind);
  const given = new Set(ir.parameters.flatMap((parameter) => isArray(parameter.type) ? [elementTypeOf(parameter.type)] : []));
  const named = new Set([...(ir.elementEffects ?? []), ...(ir.elementFieldEffects ?? [])].map(({ parameter }) => typeOf(parameter)));
  return elementTypesOf(ir).flatMap((type) => [
    ...(given.has(type) ? ["element_frame" as const] : []), ...(named.has(type) ? [] : ["element_return" as const]),
  ]);
}

/** The obligations that version 3 adds, from the lowered body and the number of members of the program. */
export function addedOf(ir: FunctionIr, members: number): Needed[] {
  const calls = neededOf(ir).filter(({ kind }) => kind === "call_transfer");
  return [
    ...[...ir.requires, ...ir.ensures, ...invariantsOf(ir.body)]
      .map(({ id, span }): Needed => ({ kind: "well_formed", clauseId: id, sourceSpan: span })),
    { kind: "precondition_admission", sourceSpan: ir.requires[0]?.span ?? ir.span },
    ...Array.from({ length: members }, (): Needed => ({ kind: "closure_member", sourceSpan: ir.span })),
    ...ir.callees.map((_, index): Needed => ({
      kind: "closure_callee", callee: { index }, sourceSpan: calls.find(({ callee }) => callee!.index === index)!.sourceSpan,
    })),
  ];
}

// The number variable of an index term, which has to be shown to be a key. An index term is a literal, a.length, a
// variable, or one of these plus or minus a literal; only a clause has a quantifier.
function numberVariable(term: Expression, clauseId?: string): Division[] {
  const variable = term.kind === "binary" ? term.left : term;
  return clauseId === undefined || variable.kind !== "variable" || variable.variable.kind === "bound"
    ? [] : [{ kind: "contract_range", clauseId, sourceSpan: variable.span }];
}

// The bigint divisions and remainders, which throw on a zero divisor; dividing numbers never does. Not by the
// emitter's own test, so that a fault there does not hide a missing obligation.
function dividing(e: Expression, clauseId?: string, held?: Expression): Division[] {
  if (e === held) return [];
  const all = (...operands: Expression[]) => operands.flatMap((operand) => dividing(operand, clauseId, held));
  switch (e.kind) {
    case "literal":
    case "variable":
    case "field": return [];
    case "element-field": return [...all(e.object), ...(clauseId === undefined ? [] :
      [{ kind: "contract_read_effect" as const, clauseId, sourceSpan: e.span }])];
    case "unary":
    case "wrap":
    case "array-length":
    case "length": return all(e.operand);
    // In the body the bound of an access is needed by the statement, see neededByExpression.
    // A read at a bound name is a plain read under its guard, with no obligation of its own.
    case "element": return [...all(e.array, e.index),
      ...(clauseId === undefined || (e.index.kind === "variable" && e.index.variable.kind === "bound")
        ? [] : [{ kind: "contract_index" as const, clauseId, sourceSpan: e.span }])];
    case "quantifier": return [...indexTermsOf(e).flatMap((term) => numberVariable(term, clauseId)),
      ...all(...e.ranges.flatMap(({ start, end }) => [start, end]), e.body)];
    case "narrow": {
      const found = { kind: "narrowing" as const, ...(clauseId !== undefined && { clauseId }), sourceSpan: e.span };
      return [...all(e.operand), found];
    }
    case "binary": {
        const inside = [...indexTermsOf(e).flatMap((term) => numberVariable(term, clauseId)), ...all(e.left, e.right)];
        if (e.type !== "bigint" || (e.operator !== "/" && e.operator !== "%" && e.operator !== "**")) return inside;
        const [source, contract] = e.operator === "**"
          ? ["source_exponent", "contract_exponent"] as const : ["source_division", "contract_division"] as const;
        const found = clauseId === undefined ? { kind: source } : { kind: contract, clauseId };
      return [...inside, { ...found, sourceSpan: e.span }];
    }
    case "conditional": return all(e.condition, e.whenTrue, e.whenFalse);
    case "allocate": return e.fields.flatMap(({ value }) => dividing(value, clauseId, held));
    case "array-literal": return e.elements.flatMap((value) => dividing(value, clauseId, held));
    case "call": return e.arguments.flatMap((argument) => dividing(argument, clauseId, held));
  }
}

function divisionsOfStatement(s: Statement): Division[] {
  switch (s.kind) {
    case "assign":
    case "return":
    case "write": return dividing(s.value);
    case "write-element-field": return [...dividing(s.object), ...dividing(s.value, undefined, s.object)];
    case "write-element": return [...(s.update ? [] : [...dividing(s.array), ...dividing(s.index)]), ...dividing(s.value)];
    case "if": return [...dividing(s.condition), ...[...s.thenBody, ...s.elseBody].flatMap(divisionsOfStatement)];
    // A division of an invariant clause has one obligation, although Silicon can report it for the start and the round.
    case "loop": return [
      ...s.test.flatMap(divisionsOfStatement), ...dividing(s.condition), ...[...s.body, ...s.update].flatMap(divisionsOfStatement),
      ...s.invariants.flatMap(({ id, expression }) => dividing(expression, id)),
    ];
    case "evaluate": return dividing(s.value);
  }
}

export function divisionsOf({ requires, ensures, body }: Pick<FunctionIr, "requires" | "ensures" | "body">): Division[] {
  return [...[...requires, ...ensures].flatMap(({ id, expression }) => dividing(expression, id)), ...body.flatMap(divisionsOfStatement)];
}

// Where a side of a concatenation is used as a string although its type allows `null` or `undefined`, also as a
// side of `? :` there. JavaScript would convert those to text, which the model does not do.
export function convertedOf({ requires, ensures, body }: Pick<FunctionIr, "requires" | "ensures" | "body">): SourcePosition[] {
  const found: SourcePosition[] = [];
  const side = (e: Expression): void => {
    if (e.kind === "narrow") found.push(e.span);
    else if (e.kind === "conditional") [e.whenTrue, e.whenFalse].forEach(side);
  };
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const e = node as Expression;
    if (e.kind === "binary" && e.operator === "+" && e.type === "string") [e.left, e.right].forEach(side);
    Object.values(node).forEach(visit);
  };
  visit([requires, ensures, body]);
  return found;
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
  // By clause, the constants that it names.
  constants: ReadonlyMap<Clause, ReadonlyMap<string, Constant>>;
}

// A step of verifyTarget goes on with what it found, or has ended the target.
type Ended = { ended: TargetResult };

// Finds the target and checks it and its contract (design "Order of checks").
async function checkTargetSource(run: TargetRun): Promise<Ended | Checked> {
  const { options, project, contract, entry, userInputs, parse, unparsed, found, refused, entries, judged, index, calls } = run;
  const { file, symbol } = contract;
  if (!found) {
    const at = refused!.found;
    const target = at ? spanned(file, symbol, at.sourceSha256, at.span) : { relativePath: file, symbol };
    return { ended: rejected(target, refused!.reasonCode, refused!.diagnostics) };
  }
  const { node, checker } = found;
  const target = spanned(file, symbol, found.sourceSha256, found.span);
  entry.target = target;
  if (unparsed !== undefined) return { ended: rejected(target, "UNSUPPORTED_SYNTAX", [{ message: unparsed, span: null }]) };
  const open = options.openCapabilities ?? openCapabilities();
  const check = await project.analyze(() => checkFunction(node.getSourceFile(), node, checker, contract, found, entries,
    { inferResult: open.has("function.inferred-result"),
      functionValues: open.has("function.value"),
      // Constants are looked up also while their gate is closed, so that the refusal can name the gate.
      constants: true,
      arrays: open.has("heap.array"), taggedArrays: open.has("heap.array.tagged"), recordArrays: open.has("heap.array.record") }));
  // A callee has a signature when its parameters, result type and effects are accepted. A wrong clause or a
  // missing invariant, which are checked after its types, leave it.
  const reason = check.reasonCode as ReasonCode | null;
  if (check.returnType !== null && (reason === null || reason === "MISSING_INVARIANT" || reason === "INVALID_CONTRACT") &&
    checkEffects(contract, check.parameters, check.records).length === 0) {
    judged[index]!.signature = { check, effects: contract.effects };
  }
  const path = resolve(project.snapshot.root, file);
  const position = ({ start, end }: { start: number; end: number }) => project.snapshot.position(path, start, end);
  const rejections = check.rejections.map(({ reasonCode, message, range }) => ({ reasonCode, message, span: range && position(range) }));
  const atGate = gated(check, contract, open, position);
  // Without a written result type, the advice to write it stays beside the gate that would make it needless.
  const unwritten = open.has("function.inferred-result") ? undefined : rejections.find(({ message }) => message === UNWRITTEN);
  const ofUnwritten = unwritten ? [{ message: closedMessage("function.inferred-result"), span: unwritten.span }] : [];
  if (atGate.length > 0) {
    // What else is refused, but nothing that only a loop or a call brings.
    const syntax = rejections.filter(({ reasonCode, message }) => reasonCode === "UNSUPPORTED_SYNTAX" || message === UNWRITTEN);
    return { ended: rejected(target, "UNSUPPORTED_SYNTAX", [...atGate, ...ofUnwritten, ...syntax.map(({ message, span }) => ({ message, span }))]) };
  }
  if (check.reasonCode !== null) {
    return { ended: rejected(target, check.reasonCode, [...ofUnwritten, ...rejections.map(({ message, span }) => ({ message, span }))]) };
  }
  // A result type that is not written and that only a refused callee would give: nothing else can be judged.
  if (check.returnType === null) {
    const ended = endedByCallees(run, target);
    if (!ended) throw new TypeError("a function without a result type calls only PROVED functions");
    return { ended };
  }
  const effects = checkEffects(contract, check.parameters, check.records);
  if (effects.length > 0) {
    return { ended: rejected(target, "INVALID_CONTRACT", effects.map(({ span, message }) => ({ message, span }))) };
  }
  const parsed = await parse();
  const named = await project.analyze(() => namedConstants(found, contract, parsed, check.loops, open.has("function.value")));
  const clauseCheck = checkClauses(contract, { moduleNames: named, parameters: check.parameters, returnType: check.returnType!,
    ...(check.returnNullable && { returnNullable: check.returnNullable }), ...(check.undefinedHidden && { undefinedHidden: true }), ...(check.math && { math: true }),
    ...(check.globals && { globals: check.globals }), ...(check.elementAccesses && { elementAccesses: check.elementAccesses }) }, parsed, check.loops);
  // The type check of a clause also refuses a comparison with `null` or `undefined` of a value that can be neither.
  // While tagged values are closed, such a target ends at their gate, below, as every target that uses them.
  const nullishClosed = !open.has("scalar.tagged") && clauseCheck.rules.some((rule) => rule === "literal-null" || rule === "literal-undefined");
  if (clauseCheck.rejections.length > 0 && !nullishClosed) {
    return { ended: rejected(target, "INVALID_CONTRACT", clauseCheck.rejections.map(({ clause, message }) =>
      ({ message, span: clause?.span ?? null }))) };
  }
  // The way to a callee can need rules of its own: a function value, a default import.
  const ofCalls = calls.flatMap(({ node: at, callee }) => ("rules" in callee ? callee.rules! : []).map((rule) => ({ rule, at })));
  const used = [...new Set([...check.rules, ...clauseCheck.rules, ...ofCalls.map(({ rule }) => rule)])];
  let needs = capabilitiesOf(used, [...check.places.keys()].filter(isType).concat(inputTypes(check.parameters)));
  const closed = needs.capabilities.filter((id) => !open.has(id));
  if (closed.length > 0) {
    const reason = closed.some((id) => needs.byType.has(id)) ? "UNSUPPORTED_TYPE" : "UNSUPPORTED_SYNTAX";
    // §8 asks for the span: the first type, statement or expression of the function that needs the capability,
    // or else the clause that does.
    const spanOf = (id: CapabilityId) => {
      const call = ofCalls.find(({ rule }) => capabilityOf(rule) === id)?.at;
      const own = [...check.places].find(([of]) => capabilityOf(of) === id)?.[1]
        ?? (call && { start: call.getStart(node.getSourceFile()), end: call.end });
      return own
        ? position(own)
        : [...clauseCheck.places].find(([rule]) => capabilityOf(rule) === id)?.[1] ?? found.span;
    };
    return { ended: rejected(target, reason, closed.map((id) => ({ message: closedMessage(id), span: spanOf(id) }))) };
  }
  // Design "Value at the time of the call": a target whose calls read a constant or a function value, in no file
  // that a file of an import cycle can call before the file of what is read has run. Also for each caller of a
  // function that reads one.
  const named_ = [...check.constants?.values() ?? [], ...[...clauseCheck.constants.values()].flatMap((one) => [...one.values()])];
  const reads = named_.some((one) => !("problem" in one)) || calls.some((call) => judged[call.index]!.reads) ||
    ofCalls.some(({ rule }) => rule === "function-value");
  // Whether the claim rests on a function value beside its own rules: then it names the rule.
  let held = named_.some((one) => !("problem" in one) && one.held === true) || calls.some((call) => judged[call.index]!.held);
  judged[index]!.files = new Set([node.getSourceFile().fileName, ...calls.flatMap((call) => [...judged[call.index]!.files ?? []])]);
  if (reads) {
    judged[index]!.reads = true;
    const early = (functionValues: boolean) => project.analyze(() => found.calledEarly([...judged[index]!.files!], functionValues));
    let problem = await early(false);
    if (problem !== undefined && open.has("function.value")) {
      held = true;
      problem = await early(true);
    }
    if (problem !== undefined) return { ended: rejected(target, "CALL_MAY_BE_EARLY", [{ message: problem, span: null }]) };
  }
  // What the target takes from another file, or reads as a value of an export, is what require() of that file
  // gives: another file of the project could replace it there.
  const ownFile = node.getSourceFile().fileName;
  const imported = new Set([
    ...[...judged[index]!.files].filter((name) => name !== ownFile),
    ...named_.flatMap((one) => ("problem" in one || one.declaration.file === file ? [] : [one.declaration.file])),
    ...(ofCalls.some(({ rule }) => rule === "function-value") ? [ownFile] : []),
    ...calls.flatMap((call) => [...judged[call.index]!.imported ?? []]),
  ]);
  // Where a searched file reads a property by a name that only the run knows.
  const readPlaces = new Set<string>();
  judged[index]!.readPlaces = readPlaces;
  if (imported.size > 0) {
    judged[index]!.imported = imported;
    const change = await project.analyze(() => found.importWrite([...imported], readPlaces));
    if (change) {
      const message = change.blocked !== undefined ? `what is imported may be replaced, as ${change.blocked}`
        : `${change.file}:${change.line} can replace what is imported`;
      return { ended: rejected(target, "UNSUPPORTED_CALL", [{ message, span: null }]) };
    }
  }
  if (held || used.includes("function-value")) judged[index]!.held = true;
  if (held && !used.includes("function-value")) {
    used.push("function-value");
    needs = capabilitiesOf(used, [...check.places.keys()].filter(isType).concat(inputTypes(check.parameters)));
  }
  // Design "A changed Math": the project is searched for each target that uses `Math`, itself or in a callee;
  // and in the same way for `Number` (built-ins design "Shadowed and replaced globals").
  if (needs.capabilities.includes("scalar.math") || calls.some((call) => judged[call.index]!.math)) judged[index]!.math = true;
  if (used.some((rule) => rule.startsWith("number-")) || calls.some((call) => judged[call.index]!.number)) judged[index]!.number = true;
  if (used.some((rule) => rule.startsWith("object-is-")) || calls.some((call) => judged[call.index]!.object)) judged[index]!.object = true;
  for (const [name, needed] of [["Math", judged[index]!.math], ["Number", judged[index]!.number], ["Object", judged[index]!.object]] as const) {
    const change = needed ? await project.analyze(() => found.changeOf(name, readPlaces)) : undefined;
    if (change) {
      const where = change.blocked !== undefined ? `, as ${change.blocked}` : ` at ${change.file}:${change.line}`;
      return { ended: rejected(target, "BUILTIN_MAY_CHANGE", [{ message: `${name} may be changed${where}`, span: null }]) };
    }
  }
  const problem = checkWitnesses(userInputs, check.parameters);
  if (problem !== null) return { ended: rejected(target, "INVALID_WITNESS_FILE", [{ message: problem, span: null }]) };
  return { found, target, check, parsed, used, needs, constants: clauseCheck.constants };
}

// What the proofs of a target work on.
interface Lowered {
  ir: FunctionIr;
  program: ReturnType<typeof emitProgram>;
  precondition: ReturnType<typeof emitPrecondition>;
  obligations: UnjudgedObligation[];
  claim: Claim;
  // The programs as they are written and run, with node IDs in version 3, and their map.
  written: { program: string; precondition: string };
  map?: MapBuilder;
  // Which probes follow a proof, and their program unless it is over a limit. None for an older receipt.
  probes?: Probes & { program?: { text: string; members: string[] } };
  // For each clause of ensures, what shows that it says something.
  witnesses?: (ClauseWitness | undefined)[];
}

// The typed form, the two programs and the claim of a checked target, if the limits of the run have room for it.
async function lowerTarget(run: TargetRun, { found, target, check, parsed, used, needs, constants: named }: Checked): Promise<Ended | Lowered> {
  const { options, project, contract, contractDigest, held, later, contracts, judged, calls, index, lines, targets } = run;
  const { file, symbol } = contract;
  const signature = {
      parameters: check.parameters, returnType: check.returnType!, fields: check.fields,
      ...(check.returnNullable && { returnNullable: check.returnNullable }), ...(check.undefinedHidden && { undefinedHidden: true }),
      ...(check.returnLiterals && { returnLiterals: check.returnLiterals }),
      ...(check.localDomains && { localDomains: check.localDomains }),
      ...(check.constants && { constants: check.constants }),
      clauseConstants: named,
    };
  // The very typed form that each callee's own program is written from.
  const callees = new Map(calls.map(({ node, index }): [CallExpression, Callee] =>
    [node, { file: contracts[index]!.file, symbol: contracts[index]!.symbol, target: index, fn: judged[index]!.ir! }]));
  const ir = await project.analyze(() => lowerFunction(found, contract, signature, parsed, check.loops, callees));
  const called = new Set(calls.map(({ index }) => index));
  if (ir.callees.length !== called.size || !ir.callees.every((one) => called.has(one.target) && one.fn === judged[one.target]!.ir)) {
    throw new TypeError("the callees of the typed form are not those of the calls");
  }

  const texts = (clauses: Clause[]) => clauses.map(({ id, text }) => ({ id, text }));
  // The contract has them in this order, and each has passed checkEffects.
  const claimEffects = contract.effects.map(({ root, field, elements, mode }, i) =>
    ({ id: `effects[${i}]`, root, ...(elements && { elements }), ...(field !== undefined && { field }), mode }));
  const constants = claimConstants([...check.constants?.values() ?? [], ...[...named.values()].flatMap((byName) => [...byName.values()])]);
  const linked = {
    ...(constants.length > 0 && { constants }),
    ...(check.loops.length > 0 && { invariants: claimInvariants(contract, check.loops, found, lines) }),
    ...(ir.callees.length > 0 && {
      callees: ir.callees.map((one) => ({
        file: one.file, symbol: one.symbol, target: one.target,
        // Once for each callee, however many callers it has.
        contractSha256: (judged[one.target]!.digest ??= contractDigestOf(judged[one.target]!.claim!)),
      })),
    }),
  };
  const features = [...used, ...needs.capabilities].sort();
  const searches = {
    builtins: !!(judged[index]!.math || judged[index]!.number || judged[index]!.object || judged[index]!.imported),
    calls: !!judged[index]!.reads,
  };
  // A function value that nothing reads rests on no search: it lists its own file, which is all that it needs.
  const searchedFiles = options.receiptVersion !== undefined ? []
    : searches.builtins || searches.calls ? await project.analyze(() => found.searchedFiles(searches))
    : judged[index]!.held ? [{ path: file, sha256: found.sourceSha256 }] : [];
  const member = (at: number): ClosureMember | undefined => (at === index
    ? { file, symbol, claim: { ...linked, features, ...(searchedFiles.length > 0 && { searchedFiles }) } }
    : { file: contracts[at]!.file, symbol: contracts[at]!.symbol, claim: judged[at]!.claim });
  const reads = options.receiptVersion === undefined ? computedReadsOf(judged[index]!.readPlaces ?? new Set()) : {};
  const assumptions = assumptionsOf(file, check.parameters, texts(contract.requires), claimEffects, closureOf(index, member), needs.capabilities.includes("scalar.string"),
    needs.capabilities.includes("heap.array"), needs.capabilities.includes("heap.array.tagged"), reads);
  const packages = options.receiptVersion === undefined && assumptions.some(({ id }) => id === "search.not-searched")
    ? await project.analyze(() => found.packagesUsed()) : undefined;
  const claim: Claim = {
    kind: contract.ensures.length > 0 ? "functional" : "safety-only",
    // A target without a loop or a call keeps the profile of M3, and so its receipt is that of M3. One with a
    // string has m5 (doc/viper-ts-strings-design.md, "Values in files").
    profile: profileOf(needs.capabilities, check.loops.length > 0 || ir.callees.length > 0),
    // The rules and their capabilities.
    features,
    inputDomain: check.parameters,
    ...(options.receiptVersion === undefined && {
      result: { type: check.returnType!, ...(check.returnNullable && { nullable: [...check.returnNullable] }) },
    }),
    assumptions,
    conditionalOn: "external-callers",
    preconditions: texts(contract.requires),
    postconditions: texts(contract.ensures),
    effects: claimEffects,
    ...linked,
    ...(searchedFiles.length > 0 && { searchedFiles }),
    ...reads,
    ...(packages && packages.names.length > 0 && { packages: packages.names }),
    ...(packages?.unread && { packagesUnread: true }),
    ...(options.receiptVersion !== 2 && { permissionPolicy: PERMISSION_POLICY }),
  };
  // Also when the target is over a limit below: its callers are judged by the input alone.
  if (judged[index]!.math) ir.math = true;
  Object.assign(judged[index]!, { ir, claim });

  const emit = options.emit ?? { program: emitProgram, precondition: emitPrecondition };
  let program: ReturnType<typeof emitProgram>;
  try {
    program = emit.program(ir);
  } catch (error) {
    if (!(error instanceof ProgramLimitError)) throw error;
    return { ended: rejected(target, "UNSUPPORTED_SYNTAX", [{ message: error.message, span: null }]) };
  }
  const precondition = emit.precondition(ir);
  // The precondition program is counted also when it does not run, which depends on the search.
  const programs = program.text.length + precondition.text.length;
  const budget = options.maxRunProgramBytes ?? MAX_RUN_PROGRAM_BYTES;
  if (!fits(held.programs, programs, budget)) {
    return { ended: rejected(target, "UNSUPPORTED_SYNTAX", [{ message: `the Viper programs of one run would be longer than ${budget} bytes together`, span: null }]) };
  }
  const sourced = ({ state: _, ...obligation }: (typeof program.obligations)[number]): UnjudgedObligation =>
    (obligation.clauseId !== undefined || (obligation.kind === "precondition_admission" && contract.requires.length > 0)
      ? { ...obligation, origin: "contract" as const, sourceSha256: contractDigest }
      : { ...obligation, origin: "source" as const, sourceSha256: found.sourceSha256 });
  const obligations = program.obligations.map(sourced);
  // What the receipt will hold of the target, with each obligation at its longest. Before the first proof, so
  // that a target that does not fit costs none and the targets before it keep their results.
  const receiptShare = options.maxTargetReceiptBytes ?? MAX_TARGET_RECEIPT_BYTES;
  const receiptLimit = options.maxRunReceiptBytes ?? MAX_RUN_RECEIPT_BYTES;
  const unjudged = obligations.map((obligation) => explainObligation({ ...obligation, state: "UNSUPPORTED", diagnostic: "x".repeat(256) }));
  const traced = check.loops.length > 0 || ir.callees.length > 0
    ? [...ir.parameters, ...ir.locals, ...ir.callees.flatMap(({ fn }) => fn.parameters)] : undefined;
  const results = resultBytes(claim.inputDomain, check.returnType!, program.members, traced);
  // Probed where the answer is not known without it: a function without a loop, also in its callees, returns.
  const loops = closureOf(index, (at) => (at === index ? { file, symbol, claim: { ...linked, features } }
    : { file: contracts[at]!.file, symbol: contracts[at]!.symbol, claim: judged[at]!.claim })).loops.length > 0;
  // Counted without what version 3 adds, so that no target is refused for it (evidence design "Limits").
  const { permissionPolicy: _, result: __, ...counted } = claim;
  const stated = receiptText({ target, claim: counted, obligations: unjudged });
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
  // Older receipts have no marks. The search is of the input alone, so it decides about no other target.
  const witnesses = options.receiptVersion === undefined ? await clauseWitnesses(ir) : [];
  const unanswered = options.receiptVersion === undefined ? ir.ensures.filter((_, i) => !witnesses[i]).map(({ id }) => id) : [];
  const probes = loops || unanswered.length > 0 ? { clauses: unanswered, never: loops } : undefined;
  const probeProgram = probes && probesWithin(ir, probes, Math.min(MAX_PROBE_PROGRAM_BYTES, MAX_RUN_PROBE_BYTES - held.probes));
  held.probes += probeProgram?.text.length ?? 0;
  const probed = probes && { ...probes, ...(probeProgram && { program: probeProgram }) };

  // The node IDs come last: every limit above counts the programs without them.
  const written = { program: program.text, precondition: precondition.text };
  if (options.receiptVersion === 2) return { ir, program, precondition, obligations, claim, written };
  const hashes = new Map([[file, found.sourceSha256], ["contracts.json", contractDigest],
    ...ir.callees.map((one) => [one.file, targets[one.target]!.target.sourceSha256!] as const)]);
  const map = new MapBuilder((source) => {
    const hash = hashes.get(source);
    if (hash === undefined) throw new TypeError(`no hash of the source ${source}`);
    return hash;
  });
  // The obligations of version 3 take no room of a limit that version 2 had.
  const all = [...obligations, ...program.added.map(sourced)];
  // The map names the obligations of the receipt.
  written.program = map.add("program.vpr", program, all);
  written.precondition = map.add("precondition.vpr", precondition, []);
  const mapped = all.map((obligation) => {
    const node = map.nodeOf("program.vpr", obligation.silverSpan.startLine);
    if (node === undefined) throw new TypeError(`the obligation ${obligation.id} is on a line without a node`);
    return { ...obligation, nodeId: node };
  });
  return { ir, program, precondition, obligations: mapped, claim, written, map, witnesses, ...(probed && { probes: probed }) };
}

// The probe program, or none when it is over a limit or cannot be written: a probe is then without an answer.
function probesWithin(ir: FunctionIr, probes: Probes, maxBytes: number) {
  try {
    return emitProbes(ir, probes, maxBytes);
  } catch (error) {
    if (!(error instanceof ProgramLimitError)) printStack(error);
    return undefined;
  }
}

async function proveTarget(
  { options, project, tools, work, files, index, contract, userInputs, container, compiler, start, calls, targets, invocations }: TargetRun,
  { found, target, check, used }: Checked, { ir, program, precondition, obligations, claim, written, map, probes, witnesses = [] }: Lowered,
): Promise<TargetResult> {
  const looped = check.loops.length > 0 || ir.callees.length > 0;
  const method = program.members.at(-1)!;
  const claimEffects = claim.effects;
  const folder = join(work, String(index));
  await mkdir(folder);
  const save = (name: string, bytes: Uint8Array) => files.set(`targets/${index}/${name}`, bytes);
  const runner = options.runner ?? runRunner;
  // Writes a program and runs it. The files of the run are evidence also when it gives nothing.
  const prove = async (name: string, resultName: string, logName: string,
    { text, members, preconditionClauses, quantifiedPermissionSites }: Pick<Program, "text" | "members" | "preconditionClauses" | "quantifiedPermissionSites">) => {
    const programPath = join(folder, name);
    await writeFile(programPath, text);
    save(name, Buffer.from(text));
    const run = runWithoutHome(await runner({ ...tools, programPath, workDir: work, timeoutMs: options.timeoutMs }), homeOf(options));
    const tool = name === "program.vpr" ? "runner" : name === "probe.vpr" ? "probe" : "precondition";
    if (run.start) invocations.add(tool, { ...run.start, inputSha256: sha256(Buffer.from(text)) });
    save(logName, run.log);
    if (run.resultBytes !== null) save(resultName, run.resultBytes);
    return { run, members, ...(preconditionClauses && { preconditionClauses }),
      ...(quantifiedPermissionSites && { quantifiedPermissionSites }) };
  };

  const model = modelParameters(ir);
  const recorded = options.recorded?.[index];
  // A recorded value that no longer fits the parameters is left out.
  const usable = (input?: Input) => (input && checkWitnesses([input], check.parameters) === null ? input : undefined);
  const known = usable(recorded?.witness);
  if (recorded?.precondition) save("precondition.vpr", Buffer.from(written.precondition));
  const search = await findInput(ir, known ? [known, ...userInputs] : userInputs, model, () =>
    prove("precondition.vpr", "precondition-result.json", "precondition-log.txt", { ...precondition, text: written.precondition }),
    undefined, check.parameters);
  // The receipt needs a witness file for "user", and this input need not come from one.
  if (known && search.input === known) search.nonVacuity.method = "candidate";
  const replayWitness = usable(recorded?.replayWitness);
  const facts: Facts = {
    method,
    obligations,
    // From the lowered body itself, before the temporaries and the program that makes the obligations.
    needed: neededOf(ir),
    ...(map && { added: addedOf(ir, program.members.length) }),
    ...(options.receiptVersion && { receiptVersion: options.receiptVersion }),
    calls: calls.map(({ span }) => span),
    loops: check.loops,
    lowered: loweredLoops(ir.body),
    invariants: contract.invariants,
    callees: ir.callees.map(({ symbol, target: of }) => ({ symbol, status: targets[of]!.status })),
    // For every target: an assignment that is left out shows in no error and no obligation.
    text: textProblem(program.text, ir),
    divisions: divisionsOf(ir),
    elementLines: elementLinesOf(ir),
    ...(usesRecordSets(ir) && { recordLines: ir.fields.reduce((sum, field) => sum + (field.nullable ? 2 : 1), 0) }),
    converted: convertedOf(ir),
    postconditions: contract.ensures.map(({ id }) => id),
    effects: claimEffects,
    inputDomain: claim.inputDomain,
    rules: used,
    enabledRules: new Set(enabledRules.map(({ id }) => id)),
    nonVacuity: search.nonVacuity,
    precondition: search.precondition,
  };
  save("program.vpr", Buffer.from(written.program));
  if (map) {
    save("map.json", recordBytes(map.file()));
    save("resolved-contract.json", recordBytes(resolvedContract(ir, claim, contract.file, contract.symbol)));
  }
  let trace: Facts["trace"];
  // A rejected or undecided target says what failing inputs there are, or why there is none. None after a run
  // on a container engine, which has run the inputs.
  let candidateInputs: TargetResult["candidateInputs"] = options.receiptVersion === undefined
    ? { execution: "not_run", inputs: [], unavailable: "NOT_SEARCHED" } : undefined;
  const candidatesFor = (status: TargetResult["status"]) =>
    ((status === "NOT_PROVED" || status === "INCONCLUSIVE") && candidateInputs ? { candidateInputs } : {});
  const ended = (decision: Decision): TargetResult => {
    save("obligations.json", obligationsFile(decision.obligations, options.receiptVersion));
    const { status, reasonCode, diagnostics } = decision;
    return {
      target, status, reasonCode, diagnostics, claim, obligations: decision.obligations, nonVacuity: search.nonVacuity,
      ...candidatesFor(status),
      ...(trace && !("inconsistent" in trace) && { trace: receiptTrace(trace) }),
    };
  };
  // What the search left untried is said, also when no main proof runs.
  const problems: Diagnostic[] = search.problem ? [searchNote(search.problem)] : [];
  const { witness } = search.nonVacuity;
  // A proof about a quantified precondition that is met only by empty ranges says little, so that is shown.
  if (witness && emptyPreconditions(ir.requires, fromFile(witness))) {
    problems.push({ message: "the entry witness makes each quantified precondition empty", span: null });
  }
  if (!search.proveMain) {
    const rejected = decide(facts);
    return { ...ended(rejected), diagnostics: [...rejected.diagnostics, ...problems] };
  }

  const main = await prove("program.vpr", "runner-result.json", "log.txt", { ...program, text: written.program });
  const proof = readMainProof(main, obligations, options.receiptVersion);
  let replay: Replay = { status: "not_needed" };
  let confinementFailure: string | undefined;
  let falseAt: string | undefined;
  if (proof.replayDue) {
    const available = await container();
    const replayFolder = join(folder, "replay");
    await mkdir(replayFolder);
    const functionValues = (options.openCapabilities ?? openCapabilities()).has("function.value");
    const report = await (options.replay ?? replayTarget)({
      fn: ir,
      target: found,
      counterexamples: proof.counterexamples,
      model,
      inputDomain: check.parameters,
      witness: search.input,
      userInputs,
      modules: () => project.modulesOf(found, functionValues),
      functionValues,
      ...(replayWitness && { recorded: replayWitness }),
      folder: replayFolder,
      analysisLimitMs: project.analysisLeftMs(),
      compiler,
      start,
      // Where the tool failed in the recorded run too, a time limit here counts as that failure.
      ...("run" in available ? { run: available.run, ...(!recorded?.toolFailed && { late: available.late }) }
        : BROKEN.has(available.reason) && (!available.local || recorded?.toolFailed) && { broken: true }),
    });
    replay = report.replay;
    falseAt = report.falseAt;
    // Without a record no result of any run is known, so what Silicon suggested has shown nothing.
    if (candidateInputs) candidateInputs = report.record ? undefined : candidatesOf(report.suggested ?? [], report.unsuggested);
    if (report.start) invocations.add("container", report.start);
    if (report.record) save("replay.json", recordBytes(report.record));
    if (report.problem !== undefined) {
      const why = "reason" in available ? ` (${[available.reason, available.detail].filter(Boolean).join(": ")})` : "";
      // A failed container program is the reason of the target, so its text is that of the decision.
      if (report.confinementFailure !== undefined) confinementFailure = report.problem + why;
      else problems.push({ message: report.problem + why, span: null });
    }
    if (looped) trace = await traceOf(ir, report, usable(recorded?.traceInput));
  }
  const decision = decide({ ...facts, main, replay, ...(trace && { trace }), ...(confinementFailure !== undefined && { confinementFailure }) });
  if (decision.reasonCode === "POSTCONDITION_VIOLATED" && falseAt && replay.status === "violation_found") {
    problems.push({ message: falseAt, span: ir.ensures.find(({ id }) => id === replay.clauseId)!.span });
  }
  const caveats = decision.status === "PROVED" ? await caveatsOf() : [];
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
    ...(caveats.length > 0 && { caveats }),
    ...(decision.status === "PROVED" && options.receiptVersion === undefined && ir.ensures.length > 0 &&
      { clauseAnswers: clauseAnswers(ir, witnesses, caveats) }),
  };

  // The marks of a proof: its loops and those of its callees, then what the probes showed.
  async function caveatsOf(): Promise<Caveat[]> {
    if (options.receiptVersion !== undefined) return [];
    const assumed: Caveat[] = claim.computedReads
      ? [{ code: "COMPUTED_READS_ASSUMED", places: claim.computedReads.places.length, span: found.span }] : [];
    if (claim.takenBuiltins) assumed.push({ code: "BUILTIN_TAKEN_ASSUMED", ...printedMark(claim.takenBuiltins, takenText), span: found.span });
    if (claim.handedBuiltins) assumed.push({ code: "BUILTIN_HANDED_ASSUMED", ...printedMark(claim.handedBuiltins, handedText), span: found.span });
    const marked = loopCaveats(
      unendingLoops(ir),
      ir.callees.map(({ target: of }) => targets[of]!.caveats ?? []),
      // The first call of each callee.
      ir.callees.map(({ target: of }) => calls.find((call) => call.index === of)!.span),
    );
    if (!probes) return [...marked, ...assumed];
    const ran = probes.program && await prove("probe.vpr", "probe-result.json", "probe-log.txt", probes.program);
    const own = probeCaveats(ir, probes, ran?.run, probes.program?.members ?? []);
    return [...marked, ...own, ...assumed];
  }
}

// The first inputs, as far as their values fit together.
function candidatesOf(suggested: readonly Input[], why: Unsuggested = "NO_COUNTEREXAMPLE"): CandidateInputs {
  const inputs: Input[] = [];
  let room = MAX_CANDIDATE_TEXT;
  for (const input of suggested) {
    const size = inputText(input);
    if (inputs.length === MAX_CANDIDATES || size > room) break;
    inputs.push(input);
    room -= size;
  }
  if (inputs.length > 0) return { execution: "not_run", inputs: inputs.map(toFile) };
  return { execution: "not_run", inputs: [], unavailable: suggested.length > 0 ? "TOO_LARGE" : why };
}

// The steps of one target (M4 design "Order of a run"). `counted` says that what the run holds has its share of
// a target that ends without a claim: a caller that was sized and then not proved.
async function verifyTarget(run: TargetRun): Promise<{ result: TargetResult; counted: boolean }> {
  const { calls, judged, targets } = run;
  const uncounted = (result: TargetResult) => ({ result, counted: false });
  const checked = await checkTargetSource(run);
  if ("ended" in checked) return uncounted(checked.ended);
  // A callee without a typed form, for which there is nothing to lower a call of.
  if (calls.some(({ index }) => judged[index]!.ir === undefined)) {
    const ended = endedByCallees(run, checked.target);
    if (!ended) throw new TypeError("a callee without a typed form is PROVED");
    return uncounted(ended);
  }
  const lowered = await lowerTarget(run, checked);
  if ("ended" in lowered) return uncounted(lowered.ended);
  // No proof rests on a function that is not proved in this run.
  const ended = endedByCallees(run, checked.target);
  if (ended) return { result: ended, counted: true };
  // `analyze` starts no proof. The status stands for "ready" and is never written into a receipt.
  if (run.options.blocked) {
    return { result: { target: checked.target, status: "PROVED", reasonCode: null, diagnostics: [], obligations: [] }, counted: true };
  }
  return { result: await proveTarget(run, checked, lowered), counted: true };
}
