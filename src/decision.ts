// The status of a target (design "How a status is chosen"). The last guard against a false PROVED:
// PROVED needs every part to be there and to agree with the others; anything else is a tool failure.
import { isDeepStrictEqual } from "node:util";
import type { SyntaxKind } from "typescript/ast";
import type { Outcome, RunnerError, RunnerRun } from "./backend/runner.ts";
import { isDivisionByZero } from "./evaluate.ts";
import type { FileInput } from "./evidence/input.ts";
import {
  effectObligationsFit, exitCode, explainObligation, ADDED_KINDS, sharedPosition,
  type Claim, type Diagnostic, type NonVacuity, type Obligation, type ReasonCode, type Replay, type SourcePosition,
  type Status, type ViperPosition,
} from "./evidence/receipt.ts";
import type { TraceReport } from "./evidence/trace.ts";
import type { InvariantEntry } from "./frontend/contracts.ts";
import type { LoopCheck } from "./frontend/subset.ts";
import { judgeProof, preconditionErrors, type QuantifiedPermissionSite } from "./silver/obligations.ts";
import { withoutFolders } from "./terminal.ts";
import { stableStringify } from "./json.ts";
import { isNullish, VALUE_TYPES, type Value, type ValueType } from "./values.ts";

// A value that a function of the subset can return.
const isReturned = (value: Value | undefined) =>
  value !== undefined && (VALUE_TYPES.includes(value.type as ValueType) || isNullish(value.type));

const STATUSES: Record<ReasonCode, Status> = {
  RUNTIME_ERROR: "VIOLATION", POSTCONDITION_VIOLATED: "VIOLATION",
  CONTRACT_NOT_WELL_DEFINED: "NOT_PROVED", OBLIGATION_REJECTED: "NOT_PROVED", EFFECT_VIOLATED: "VIOLATION",
  TIMEOUT: "INCONCLUSIVE", OUT_OF_MEMORY: "INCONCLUSIVE", PRECONDITION_INHABITATION_UNKNOWN: "INCONCLUSIVE",
  SOLVER_UNKNOWN: "INCONCLUSIVE",
  UNSUPPORTED_PLATFORM: "UNSUPPORTED", UNSUPPORTED_COMPILER_VERSION: "UNSUPPORTED", UNSUPPORTED_COMPILER_OPTIONS: "UNSUPPORTED", UNSUPPORTED_SYNTAX: "UNSUPPORTED",
  UNSUPPORTED_TYPE: "UNSUPPORTED", MISSING_RETURN: "UNSUPPORTED",
  INVALID_ARGUMENTS: "INPUT_ERROR", INVALID_PROJECT: "INPUT_ERROR", INVALID_CONTRACT: "INPUT_ERROR",
  INVALID_WITNESS_FILE: "INPUT_ERROR", TARGET_NOT_FOUND: "INPUT_ERROR", TYPE_ERROR: "INPUT_ERROR",
  VACUOUS_CONTRACT: "INPUT_ERROR", PATH_NOT_ALLOWED: "INPUT_ERROR", SOURCE_CHANGED: "INPUT_ERROR",
  INPUT_TOO_LARGE: "INPUT_ERROR", OUTPUT_EXISTS: "INPUT_ERROR",
  INVALID_HOST_CONFIG: "TOOL_ERROR", INVALID_LOCK_FILE: "TOOL_ERROR",
  TOOL_MISSING: "TOOL_ERROR", TOOL_HASH_MISMATCH: "TOOL_ERROR", COMPILER_FAILED: "TOOL_ERROR", INTERNAL_ERROR: "TOOL_ERROR",
  RUNNER_FAILED: "TOOL_ERROR", RESULT_INCONSISTENT: "TOOL_ERROR", EVIDENCE_WRITE_FAILED: "TOOL_ERROR",
  CONFINEMENT_FAILED: "TOOL_ERROR",
  MISSING_INVARIANT: "INPUT_ERROR", UNSUPPORTED_CALL: "UNSUPPORTED", INVALID_CALLEE: "INPUT_ERROR", CALLEE_FAILED: "TOOL_ERROR",
  CALLEE_NOT_PROVED: "NOT_PROVED", CALLEE_INCONCLUSIVE: "INCONCLUSIVE", INVARIANT_FALSE: "NOT_PROVED",
  CALL_PRECONDITION_FALSE: "NOT_PROVED", INDEX_NOT_IN_BOUNDS: "NOT_PROVED",
};

// One of the two forms that a file holds an input in. What is in it is checked by validateReceipt.
const isInput = (witness: FileInput | undefined) => {
  if (Array.isArray(witness)) return true;
  const { arguments: values, objects } = Object(witness) as Partial<Record<"arguments" | "objects", unknown>>;
  return Array.isArray(values) && Array.isArray(objects);
};

export interface Outcomes { status: Status; reasonCode: ReasonCode | null }

export function statusOf(reasonCode: ReasonCode | null): Status {
  return reasonCode === null ? "PROVED" : STATUSES[reasonCode];
}

// M4 design "Status of a caller": the first row that fits any callee.
const CALLEE_ROWS: [Status[], ReasonCode][] = [
  [["UNSUPPORTED"], "UNSUPPORTED_CALL"],
  [["INPUT_ERROR"], "INVALID_CALLEE"],
  [["TOOL_ERROR"], "CALLEE_FAILED"],
  [["VIOLATION", "NOT_PROVED"], "CALLEE_NOT_PROVED"],
  [["INCONCLUSIVE"], "CALLEE_INCONCLUSIVE"],
];

// A call of a target of the contract: the index of the callee, and the place of the call.
export interface CallAt { index: number; span: SourcePosition }

// The reason that the callees give a caller, and the call that its message names, or undefined when every
// callee is PROVED. The calls are in the order of the first call of each.
export function calleeRow<C extends CallAt>(calls: readonly C[], targets: readonly { status: string }[]) {
  for (const [statuses, reasonCode] of CALLEE_ROWS) {
    const call = calls.find(({ index }) => (statuses as string[]).includes(targets[index]!.status));
    if (call) return { reasonCode, call };
  }
  return undefined;
}

const because = (reasonCode: ReasonCode | null): Outcomes => ({ status: statusOf(reasonCode), reasonCode });

// The run's status and reason, from the targets (design "Exit codes"). A run without a target has proved nothing.
export function runDecision(targets: readonly Outcomes[]): Outcomes {
  if (targets.length === 0) return because("INTERNAL_ERROR");
  // Every status of the receipt has an exit code, and each reason code has one status.
  if (targets.some(({ status, reasonCode }) => exitCode(status) === undefined || status !== statusOf(reasonCode))) {
    return because("INTERNAL_ERROR");
  }
  const worst = targets.reduce((a, b) => (exitCode(b.status) > exitCode(a.status) ? b : a));
  return { status: worst.status, reasonCode: worst.reasonCode };
}

// One run of a Viper program, with every method and function that the program has.
export interface ProgramRun {
  run: RunnerRun;
  members: string[];
  preconditionClauses?: { member: string; silverSpan: ViperPosition }[];
  quantifiedPermissionSites?: QuantifiedPermissionSite[];
}

export interface ToolFailure { reasonCode: "RUNNER_FAILED" | "RESULT_INCONSISTENT" | "CONFINEMENT_FAILED"; message: string }

const inconsistent = (message: string): ToolFailure => ({ reasonCode: "RESULT_INCONSISTENT", message });

// What must hold before a result says anything about the program.
function unusable({ run, members }: ProgramRun): ToolFailure | null {
  const { outcome, result, failure } = run;
  if (outcome === "internal_error") {
    return { reasonCode: "RUNNER_FAILED", message: withoutFolders(failure ?? result?.errors[0]?.message ?? "Silicon failed") };
  }
  if (outcome === "input_error") return inconsistent("Silicon refused the generated Viper program as malformed");
  if (result !== null && result.outcome !== outcome) return inconsistent("The result file has another outcome");
  if (outcome === "timeout" || outcome === "out_of_memory") return null;
  if (outcome !== "success" && outcome !== "verification_failure") return inconsistent(`Unknown outcome ${String(outcome)}`);
  if (result === null) return inconsistent("There is no result file");
  // The result file can be whole although the runner then failed, as when Java runs out of memory.
  if (outcome === "success" && run.exitCode !== 0) return inconsistent("The runner reported success and did not end with exit code 0");
  const checked = new Set(result.checkedMembers);
  const expected = new Set(members);
  if (expected.size === 0 || checked.size !== expected.size || !members.every((member) => checked.has(member))) {
    return inconsistent("The checked methods and functions are not those of the program");
  }
  if ((outcome === "success") !== (result.errors.length === 0)) return inconsistent("The errors do not fit the outcome");
  return null;
}

const counterexamplesOf = (errors: RunnerError[]) => errors.flatMap((error) => (error.counterexample ? [error.counterexample] : []));

export type Precondition =
  | { kind: "impossible" }
  // Silicon did not show that no input exists. Its counterexamples are candidates.
  | { kind: "not_shown"; counterexamples: Record<string, string>[] }
  | { kind: "limit"; limit: "timeout" | "out_of_memory" }
  | ({ kind: "tool_error" } & ToolFailure);

// The precondition program ends in `assert false`, so success means that no input satisfies the preconditions.
export function readPrecondition(program: ProgramRun): Precondition {
  const failure = unusable(program);
  if (failure !== null) return { kind: "tool_error", ...failure };
  const { outcome, result } = program.run;
  if (outcome === "timeout" || outcome === "out_of_memory") return { kind: "limit", limit: outcome };
  if (outcome === "success") return { kind: "impossible" };
  const { errors } = result!;
  const [other] = preconditionErrors(errors, program.preconditionClauses);
  if (other !== undefined) return { kind: "tool_error", ...inconsistent(`Unexpected error in the precondition program: ${other.kind}`) };
  return { kind: "not_shown", counterexamples: counterexamplesOf(errors) };
}

export type UnjudgedObligation = Omit<Obligation, "state" | "diagnostic" | "absent">;

export interface MainProof {
  obligations: Obligation[];
  failure: ToolFailure | null;
  // Whether replay must run, and with which of Silicon's suggestions first.
  replayDue: boolean;
  counterexamples: Record<string, string>[];
}

// A bundle of version 2 repeats as the run that made it judged it, which did not look at why Z3 failed.
export function readMainProof(program: ProgramRun, obligations: readonly UnjudgedObligation[], receiptVersion?: 2): MainProof {
  const unfit = unusable(program);
  const { outcome, result } = program.run;
  const errors = outcome === "verification_failure" ? (result?.errors ?? []) : [];
  // obligations.ts matches by position. An error of a member that the program does not have matches nothing.
  const own = ({ member }: RunnerError) => member === null || program.members.includes(member);
  const read = receiptVersion === 2 ? errors.map(({ reasonUnknown: _, ...error }): RunnerError => error) : errors;
  const judged = judgeProof(obligations.map((obligation): Obligation => ({ ...obligation, state: "NOT_RUN" })),
    { outcome, result: result && { ...result, errors: read.filter(own) } }, program.quantifiedPermissionSites);
  const stray = read.find((error) => !own(error) || judged.unmatched.includes(error));
  const failure = unfit ?? (stray ? inconsistent(`The error ${stray.kind} belongs to no obligation`) : null);
  const failed = judged.obligations.some(({ state, gaveUp }) => state === "REJECTED" || gaveUp);
  return {
    obligations: judged.obligations,
    failure,
    replayDue: failure === null && (failed || outcome === "timeout" || outcome === "out_of_memory"),
    counterexamples: counterexamplesOf(errors),
  };
}

// An obligation that the lowered body needs, found apart from the program that makes the obligations: one for
// each field read and field write, for each clause of a loop, and for each check of a call.
export type Needed = Pick<Obligation, "kind" | "sourceSpan" | "clauseId" | "callee">;
// A division or remainder that JavaScript can throw on. In a clause it also has the clause's ID.
export type Division = Pick<Obligation, "kind" | "clauseId" | "sourceSpan">;
const sorted = (needed: readonly Needed[]) =>
  needed.map(({ kind, clauseId, sourceSpan, callee }) => stableStringify([kind, clauseId ?? null, sourceSpan, callee ?? null])).sort();

// A loop of the lowered body, before the temporaries: `update` is the span of its one update, or null.
export interface LoweredLoop { span: SourcePosition; kind: SyntaxKind; condition: SourcePosition; update: SourcePosition | null }

export interface Facts {
  // The Viper method of the target.
  method: string;
  obligations: UnjudgedObligation[];
  // The IDs of the ensures clauses.
  postconditions: string[];
  // Of the contract.
  effects: Claim["effects"];
  // Says which effects on elements share their permission_return. Without it none does.
  inputDomain?: Claim["inputDomain"];
  // What the lowered body needs, see neededOf in analysis.ts.
  needed: readonly Needed[];
  // The calls of the source, from callsOf, and its loops.
  calls: readonly SourcePosition[];
  loops: readonly LoopCheck[];
  // The loops of the lowered body, and the entries of `invariants` in the contract.
  lowered: readonly LoweredLoop[];
  invariants: readonly InvariantEntry[];
  // What version 3 adds, listed apart from the program that makes it, see addedOf in analysis.ts. Without it
  // there is none.
  added?: readonly Needed[];
  // What textProblem found in the program.
  text?: string;
  // Only for the repeat of a bundle of version 2.
  receiptVersion?: 2;
  // Each callee of the target, with the status that it has in this run.
  callees: readonly { symbol: string; status: Status }[];
  // Of a rejected proof, or how the trace and Node disagreed.
  trace?: TraceReport | { inconsistent: string };
  // Of the body and the clauses, found in the same way.
  divisions: readonly Division[];
  // The sides of concatenations that a proof has to show to be strings, see convertedOf in analysis.ts.
  converted?: readonly SourcePosition[];
  // The rules that the function and its clauses use, and the rules in semantics/rules.json.
  rules: string[];
  enabledRules: ReadonlySet<string>;
  nonVacuity: NonVacuity;
  precondition?: ProgramRun;
  main?: ProgramRun;
  replay?: Replay;
  // Why the configured container program could not run a replay that was due, confined (R-SEC-03).
  confinementFailure?: string;
}

export interface Decision extends Outcomes {
  obligations: Obligation[];
  diagnostics: Diagnostic[];
}

// The spans, or other values, of two lists in an order that does not depend on the lists.
const asMultiset = (values: readonly unknown[]) => values.map((value) => stableStringify(value)).sort();
const sameMultiset = (a: readonly unknown[], b: readonly unknown[]) => isDeepStrictEqual(asMultiset(a), asMultiset(b));

// Those of each access to a field or an element, one for each in the body.
const ACCESSES: readonly string[] = ["read_effect", "write_effect", "index_bounds"];
const OF_LOOPS_AND_CALLS: readonly string[] = ["invariant_entry", "invariant_kept", "call_effect", "call_requires", "call_transfer"];

// What the loops and calls of a target must agree on: the source, the lowered body, the finished text and the
// obligations. Each obligation that is missing without one of them noticing could make a false PROVED.
function closureProblem(facts: Facts, obligations: readonly Obligation[]): string | undefined {
  const { calls, needed, callees, loops, lowered, invariants, text } = facts;
  const transfers = needed.filter(({ kind }) => kind === "call_transfer");
  if (!sameMultiset(transfers.map(({ sourceSpan }) => sourceSpan), calls)) {
    return "The calls of the lowered body are not those of the source";
  }
  // Each callee has a call, and each call has its callee.
  const called = new Set(transfers.map(({ callee }) => callee!.index));
  if (called.size !== callees.length || callees.some((_, i) => !called.has(i))) {
    return "The list of the callees is not that of the calls";
  }
  const open = callees.find(({ status }) => status !== "PROVED");
  if (open) return `The called function ${open.symbol} is not PROVED in this run`;
  const shape = ({ span, kind, condition, update }: LoweredLoop) => [span, kind, condition, update];
  if (!sameMultiset(lowered.map(shape), loops.map(({ node, span, condition, update }) =>
    shape({ span, kind: node.kind, condition, update })))) {
    return "The loops of the lowered body, with their conditions and updates, are not those of the source";
  }
  if (!sameMultiset(lowered.map(({ span }) => [span.startByte, span.endByte]),
    invariants.map(({ loop }) => [loop.startByte, loop.endByte]))) {
    return "The loops of the lowered body are not those of the invariants of the contract";
  }
  // By the contract, so that a clause that the lowering dropped is seen.
  const clauses = invariants.flatMap((entry) => entry.clauses.map(({ id }) => id));
  for (const kind of ["invariant_entry", "invariant_kept"]) {
    const found = obligations.filter((o) => o.kind === kind).map(({ clauseId }) => clauseId);
    if (!sameMultiset(found, clauses)) return "Not one obligation for the start and one for the round of each invariant clause";
  }
  // A missing line takes a fact away and cannot make a proof, so only their form is checked.
  const places = new Set(lowered.map(({ span }) => stableStringify(span)));
  for (const [entry, kept] of [
    ["loop_permission_entry", "loop_permission_kept"], ["loop_frame_entry", "loop_frame_kept"], ["loop_index_entry", "loop_index_kept"],
  ]) {
    const lines = (kind: string | undefined) => obligations.filter((o) => o.kind === kind);
    const position = ({ sourceSpan, silverSpan }: Obligation) => [sourceSpan, silverSpan];
    if (!sameMultiset(lines(entry).map(position), lines(kept).map(position)) ||
      !lines(entry).every(({ sourceSpan }) => places.has(stableStringify(sourceSpan)))) {
      return "The lines of a loop do not come in pairs of start and round, at one position of a loop of the body";
    }
  }
  if (text !== undefined) return text;
  const found = obligations.filter(({ kind }) => OF_LOOPS_AND_CALLS.includes(kind));
  if (!isDeepStrictEqual(sorted(found), sorted(needed.filter(({ kind }) => OF_LOOPS_AND_CALLS.includes(kind))))) {
    return "The obligations are not those of each invariant clause and each call of the body";
  }
  return undefined;
}

// The obligations of the clause that a trace found false. A trace says nothing when the clause has none that
// is open, which the receipt asks for.
function obligationsOf(first: NonNullable<TraceReport["first"]>, obligations: readonly Obligation[]): Obligation[] {
  return obligations.filter(({ kind, clauseId, callee, sourceSpan }) => (first.kind === "invariant"
    ? (kind === "invariant_entry" || kind === "invariant_kept") && clauseId === first.clauseId
    : kind === "call_requires" && callee?.index === first.callee && callee?.id === first.clauseId &&
      isDeepStrictEqual(sourceSpan, first.span)));
}

// What the message of a rejected invariant adds when the trace found no false clause.
function weakInvariant({ status }: TraceReport, refused: readonly Obligation[]): Diagnostic[] {
  const rejected = refused.find(({ kind }) => kind === "invariant_entry" || kind === "invariant_kept");
  if (!rejected) return [];
  const cut = status === "not_finished" ? "Some inputs were not followed to their end. " : "";
  const message = `${cut}${rejected.clauseId}: no tried input makes the clause false, so it may be true and too weak to prove`;
  return [{ message, span: rejected.sourceSpan }];
}

const CONVERTED = '. The operand of + may be null or undefined, and Viper-TS does not model the conversion to "null" or ' +
  '"undefined": guard it or require it';

// What a rejected obligation of a side of a concatenation says beside the error of Silicon.
function byConversion(obligation: Obligation, { converted }: Facts): Obligation {
  const { kind, state, sourceSpan, diagnostic } = obligation;
  if (kind !== "narrowing" || state !== "REJECTED" || !converted?.some((span) => isDeepStrictEqual(span, sourceSpan))) return obligation;
  return { ...obligation, diagnostic: `${diagnostic}${CONVERTED}` };
}

// The obligations that no error of Silicon judges.
function byFacts(obligation: Obligation, { nonVacuity, callees, main }: Facts): Obligation {
  const { diagnostic: _, ...bare } = obligation;
  const open = (state: "UNKNOWN" | "REJECTED", diagnostic: string): Obligation => ({ ...bare, state, diagnostic });
  const proved: Obligation = { ...bare, state: "PROVED" };
  switch (obligation.kind) {
    case "precondition_admission":
      if (nonVacuity.status === "witness_found") return proved;
      return nonVacuity.status === "impossible" ? open("REJECTED", "no input satisfies the preconditions")
        : open("UNKNOWN", "no input is known that satisfies the preconditions");
    case "closure_member": {
      if (!main) return obligation;
      // In the order of the members of the program, as the IDs are.
      const member = main.members[Number(obligation.id.slice("closure_member:".length))];
      return member !== undefined && main.run.result?.checkedMembers.includes(member) ? proved
        : open("UNKNOWN", "Silicon did not report a check of it");
    }
    case "closure_callee":
      return callees[obligation.callee!.index]?.status === "PROVED" ? proved : open("UNKNOWN", "the called function is not PROVED");
    default: return obligation;
  }
}

export function decide(facts: Facts): Decision {
  const { nonVacuity, replay } = facts;
  const precondition = facts.precondition && readPrecondition(facts.precondition);
  const main = facts.main && readMainProof(facts.main, facts.obligations, facts.receiptVersion);
  const obligations = (main?.obligations ?? facts.obligations.map((obligation): Obligation => ({ ...obligation, state: "NOT_RUN" })))
    .map((obligation) => explainObligation(byConversion(byFacts(obligation, facts), facts)));
  const end = (reasonCode: ReasonCode | null): Decision => ({ ...because(reasonCode), obligations, diagnostics: [] });
  // The message says that the tool failed, so that it does not read as a statement about the code.
  const broken = ({ reasonCode, message }: ToolFailure): Decision => ({
    ...end(reasonCode),
    diagnostics: [{ message: `Viper-TS could not decide, which says nothing about the code. ${message}`, span: null }],
  });
  const disagree = (message: string) => broken(inconsistent(message));

  if (precondition?.kind === "tool_error") return broken(precondition);
  if (main?.failure) return broken(main.failure);

  if (nonVacuity.status === "impossible" || precondition?.kind === "impossible") {
    const agreed = nonVacuity.status === "impossible" && nonVacuity.method === "silicon" && precondition?.kind === "impossible";
    return agreed && !main && !replay ? end("VACUOUS_CONTRACT") : disagree("The parts disagree about the preconditions");
  }
  if (!main) return disagree("There is no main proof");
  if (facts.confinementFailure !== undefined) {
    return broken({ reasonCode: "CONFINEMENT_FAILED", message: facts.confinementFailure });
  }
  const { trace } = facts;
  if (trace && "inconsistent" in trace) return disagree(`Node and the trace disagree: ${trace.inconsistent}`);
  // Silicon's input needs a precondition run that ended without a proof of impossibility. The other
  // inputs are found before that program, so then it never ran. Without an input it ran and proved nothing.
  const { method, status, witness } = nonVacuity;
  const agrees = status === "unknown"
    ? method === "none" && (precondition?.kind === "not_shown" || precondition?.kind === "limit")
    : status === "witness_found" && isInput(witness) &&
      (method === "silicon" ? precondition?.kind === "not_shown" : (method === "user" || method === "candidate") && !precondition);
  if (!agrees) return disagree("The known input does not agree with the precondition run");
  const { run } = facts.main!;

  if (replay?.status === "violation_found") {
    const { witness, concreteOutcome, clauseId, effect, executionIdentity } = replay;
    // Exactly one of the two, as the harness writes it. A record target also has the final heap and the accesses.
    const { heap, accesses, ...result } = concreteOutcome ?? {};
    const complete = main.replayDue && witness && executionIdentity && Object.keys(result).length === 1;
    if (complete && effect !== undefined) {
      // Judged only after the result and every clause, so there is a returned value and no clause.
      if ("returned" in result && isReturned(result.returned as Value | undefined) &&
        clauseId === null && heap && accesses?.some((access) => isDeepStrictEqual(access, effect))) return end("EFFECT_VIOLATED");
    } else if (complete && "threw" in result) {
      if (isDivisionByZero(result.threw as { name: string; message: string }) && clauseId === null) return end("RUNTIME_ERROR");
    } else if (complete && "returned" in result && isReturned(result.returned as Value | undefined) &&
      facts.postconditions.includes(clauseId!)) {
      return end("POSTCONDITION_VIOLATED");
    }
    return disagree("The replayed violation is incomplete or contradicts the proof");
  }
  // A clause that is false on a real input is not proved, whether Silicon rejected it or ran out of time.
  if (trace?.status === "clause_false") {
    if (run.outcome === "success") return disagree("The trace found a false clause and the proof succeeded");
    const first = trace.first!;
    if (obligationsOf(first, obligations).some(({ state }) => state !== "PROVED")) {
      const invariant = first.kind === "invariant";
      const message = invariant
        ? `${first.clauseId} is false in round ${first.iteration} of the loop on the input of the trace`
        : `${first.clauseId} of the called function is false at this call on the input of the trace`;
      return { ...end(invariant ? "INVARIANT_FALSE" : "CALL_PRECONDITION_FALSE"), diagnostics: [{ message, span: first.span }] };
    }
  }
  const refused = obligations.filter(({ kind, state }) => state === "REJECTED" && kind !== "precondition_admission");
  if (refused.length > 0) {
    const ofClause = ({ kind, clauseId }: Obligation) =>
      kind === "contract_division" || kind === "contract_index" || kind === "contract_range" || kind === "well_formed" || (kind === "narrowing" && clauseId !== undefined);
    const pairedQuantifiedInvariant = (invariant: Obligation) => {
      if (invariant.kind !== "invariant_entry" && invariant.kind !== "invariant_kept") return false;
      const site = facts.main?.quantifiedPermissionSites?.find(({ id, kind, silverSpan }) =>
        id === invariant.id && kind === invariant.kind && isDeepStrictEqual(silverSpan, invariant.silverSpan));
      const errors = facts.main?.run.result?.errors ?? [];
      const permissionKind = invariant.kind === "invariant_entry" ? "invariant.not.established" : "invariant.not.preserved";
      if (!site || !errors.some((error) => error.kind === permissionKind && error.reason === "insufficient.permission" &&
        error.start?.line === site.silverSpan.startLine && error.start.column === site.silverSpan.startColumn &&
        error.end?.line === site.silverSpan.endLine && error.end.column === site.silverSpan.endColumn)) return false;
      return refused.some((wellFormed) => wellFormed.kind === "well_formed" && wellFormed.clauseId === invariant.clauseId &&
        errors.some((error) => error.kind === "not.wellformed" && error.reason === "insufficient.permission" &&
          !!error.start && !!error.end &&
          (error.start.line > wellFormed.silverSpan.startLine ||
            (error.start.line === wellFormed.silverSpan.startLine && error.start.column >= wellFormed.silverSpan.startColumn)) &&
          (error.end.line < wellFormed.silverSpan.endLine ||
            (error.end.line === wellFormed.silverSpan.endLine && error.end.column <= wellFormed.silverSpan.endColumn))));
    };
    if (refused.every((obligation) => ofClause(obligation) || pairedQuantifiedInvariant(obligation))) {
      return end("CONTRACT_NOT_WELL_DEFINED");
    }
    // An index that was not shown to be inside the array is a failure to admit the domain (M6 design).
    const outside = refused.filter(({ kind }) => kind === "index_bounds");
    if (outside.length > 0) {
      const message = "the index was not shown to be a whole number from 0 to below the length";
      return { ...end("INDEX_NOT_IN_BOUNDS"), diagnostics: outside.map(({ sourceSpan }) => ({ message, span: sourceSpan })) };
    }
    return { ...end("OBLIGATION_REJECTED"), diagnostics: trace ? weakInvariant(trace, refused) : [] };
  }
  const undecided = obligations.filter(({ gaveUp }) => gaveUp);
  if (undecided.length > 0) {
    const message = "Z3 gave up on the proof, so this says neither that the clause holds nor that it can be false";
    const weak = trace ? weakInvariant(trace, undecided) : [];
    return { ...end("SOLVER_UNKNOWN"), diagnostics: [{ message, span: undecided[0]!.sourceSpan }, ...weak] };
  }
  const limits: Partial<Record<Outcome, ReasonCode>> = { timeout: "TIMEOUT", out_of_memory: "OUT_OF_MEMORY" };
  const limit = limits[run.outcome];
  if (limit) return end(limit);
  if (nonVacuity.status === "unknown") return end("PRECONDITION_INHABITATION_UNKNOWN");

  if (!facts.main!.members.includes(facts.method)) return disagree("The program does not have the target's method");
  const postconditions = obligations.filter(({ kind }) => kind === "postcondition").map(({ clauseId }) => clauseId);
  if (JSON.stringify(postconditions.sort()) !== JSON.stringify([...facts.postconditions].sort())) {
    return disagree("The obligations are not one for each ensures clause");
  }
  if (!effectObligationsFit(obligations, facts.effects, facts.inputDomain ?? [])) return disagree("The obligations are not those of the effects");
  const found = obligations.filter(({ kind }) => ACCESSES.includes(kind));
  if (!isDeepStrictEqual(sorted(found), sorted(facts.needed.filter(({ kind }) => ACCESSES.includes(kind))))) {
    return disagree("The obligations are not one for each field read and field write of the body, and each element read");
  }
  // The entries of the contract and the callees are all named, so this runs also for a target without either.
  const closure = closureProblem(facts, obligations);
  if (closure !== undefined) return disagree(closure);
  const divided = obligations.filter(({ kind }) => kind === "source_division" || kind === "contract_division" || kind === "contract_index" || kind === "contract_range" || kind === "narrowing");
  if (!isDeepStrictEqual(sorted(divided), sorted(facts.divisions))) {
    return disagree("The obligations are not one for each division and remainder of the body and the clauses");
  }
  if (!isDeepStrictEqual(sorted(obligations.filter(({ kind }) => ADDED_KINDS.has(kind))), sorted(facts.added ?? []))) {
    return disagree("The obligations are not those of the clauses, the admission and the closure of the program");
  }
  // PROVED needs every one of them, also those that no error of Silicon judges.
  if (run.outcome === "success" && obligations.some(({ state }) => state !== "PROVED")) {
    return disagree("An obligation is open although the proof succeeded");
  }
  if (sharedPosition(obligations)) return disagree("Two obligations of one kind are at one place in the Viper program");
  // Every function has at least a `return`, so an empty list is a missing one.
  if (facts.rules.length === 0 || !facts.rules.every((rule) => facts.enabledRules.has(rule))) {
    return disagree("The program uses no rule, or one that is not enabled");
  }
  if (run.outcome !== "success" || (replay && replay.status !== "not_needed")) return disagree("The parts do not add up to a proof");
  return end(null);
}
