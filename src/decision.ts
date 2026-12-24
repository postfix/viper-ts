// The status of a target (design "How a status is chosen"). The last guard against a false PROVED:
// PROVED needs every part to be there and to agree with the others; anything else is a tool failure.
import { isDeepStrictEqual } from "node:util";
import type { Outcome, RunnerError, RunnerRun } from "./backend/runner.ts";
import { isDivisionByZero } from "./evaluate.ts";
import type { FileInput } from "./evidence/input.ts";
import {
  effectObligationsFit, exitCode, explainObligation, sharedPosition,
  type Claim, type Diagnostic, type NonVacuity, type Obligation, type ReasonCode, type Replay, type SourcePosition,
  type Status,
} from "./evidence/receipt.ts";
import type { TraceReport } from "./evidence/trace.ts";
import type { LoopCheck } from "./frontend/subset.ts";
import { judgeProof, preconditionErrors } from "./silver/obligations.ts";
import { withoutFolders } from "./terminal.ts";
import { stableStringify } from "./json.ts";
import { VALUE_TYPES, type Value, type ValueType } from "./values.ts";

const STATUSES: Record<ReasonCode, Status> = {
  RUNTIME_ERROR: "VIOLATION", POSTCONDITION_VIOLATED: "VIOLATION",
  CONTRACT_NOT_WELL_DEFINED: "NOT_PROVED", OBLIGATION_REJECTED: "NOT_PROVED", EFFECT_VIOLATED: "VIOLATION",
  TIMEOUT: "INCONCLUSIVE", OUT_OF_MEMORY: "INCONCLUSIVE", PRECONDITION_INHABITATION_UNKNOWN: "INCONCLUSIVE",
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
  CALL_PRECONDITION_FALSE: "NOT_PROVED",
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
export interface ProgramRun { run: RunnerRun; members: string[] }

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
  const [other] = preconditionErrors(errors);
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

export function readMainProof(program: ProgramRun, obligations: readonly UnjudgedObligation[]): MainProof {
  const unfit = unusable(program);
  const { outcome, result } = program.run;
  const errors = outcome === "verification_failure" ? (result?.errors ?? []) : [];
  // obligations.ts matches by position. An error of a member that the program does not have matches nothing.
  const own = ({ member }: RunnerError) => member === null || program.members.includes(member);
  const judged = judgeProof(obligations.map((obligation): Obligation => ({ ...obligation, state: "NOT_RUN" })),
    { outcome, result: result && { ...result, errors: errors.filter(own) } });
  const stray = errors.find((error) => !own(error) || judged.unmatched.includes(error));
  const failure = unfit ?? (stray ? inconsistent(`The error ${stray.kind} belongs to no obligation`) : null);
  const rejected = judged.obligations.some(({ state }) => state === "REJECTED");
  return {
    obligations: judged.obligations,
    failure,
    replayDue: failure === null && (rejected || outcome === "timeout" || outcome === "out_of_memory"),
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

export interface Facts {
  // The Viper method of the target.
  method: string;
  obligations: UnjudgedObligation[];
  // The IDs of the ensures clauses.
  postconditions: string[];
  // Of the contract.
  effects: Claim["effects"];
  // What the lowered body needs, see neededOf in analysis.ts.
  needed: readonly Needed[];
  // The calls of the source, from callsOf, and its loops.
  calls: readonly SourcePosition[];
  loops: readonly LoopCheck[];
  // What textProblem found in the program.
  text?: string;
  // Each callee of the target, with the status that it has in this run.
  callees: readonly { symbol: string; status: Status }[];
  trace?: TraceReport;
  // Of the body and the clauses, found in the same way.
  divisions: readonly Division[];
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

export function decide(facts: Facts): Decision {
  const { nonVacuity, replay } = facts;
  // Nothing checks these yet, so no result is given: a guard that ignored them could prove too much.
  if (facts.calls.length > 0 || facts.loops.length > 0 || facts.callees.length > 0 || facts.text !== undefined || facts.trace) {
    throw new TypeError("loops and calls are not built yet");
  }
  const precondition = facts.precondition && readPrecondition(facts.precondition);
  const main = facts.main && readMainProof(facts.main, facts.obligations);
  const obligations = (main?.obligations ?? facts.obligations.map((obligation): Obligation => ({ ...obligation, state: "NOT_RUN" })))
    .map(explainObligation);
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
      if ("returned" in result && VALUE_TYPES.includes((result.returned as Value | undefined)?.type as ValueType) &&
        clauseId === null && heap && accesses?.some((access) => isDeepStrictEqual(access, effect))) return end("EFFECT_VIOLATED");
    } else if (complete && "threw" in result) {
      if (isDivisionByZero(result.threw as { name: string; message: string }) && clauseId === null) return end("RUNTIME_ERROR");
    } else if (complete && "returned" in result && VALUE_TYPES.includes((result.returned as Value | undefined)?.type as ValueType) &&
      facts.postconditions.includes(clauseId!)) {
      return end("POSTCONDITION_VIOLATED");
    }
    return disagree("The replayed violation is incomplete or contradicts the proof");
  }
  const refused = obligations.filter((obligation) => obligation.state === "REJECTED");
  if (refused.length > 0) {
    return end(refused.every(({ kind }) => kind === "contract_division") ? "CONTRACT_NOT_WELL_DEFINED" : "OBLIGATION_REJECTED");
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
  if (!effectObligationsFit(obligations, facts.effects)) return disagree("The obligations are not those of the effects");
  const found = obligations.filter(({ kind }) => kind === "read_effect" || kind === "write_effect");
  if (!isDeepStrictEqual(sorted(found), sorted(facts.needed))) {
    return disagree("The obligations are not one for each field read and field write of the body");
  }
  const divided = obligations.filter(({ kind }) => kind === "source_division" || kind === "contract_division");
  if (!isDeepStrictEqual(sorted(divided), sorted(facts.divisions))) {
    return disagree("The obligations are not one for each division and remainder of the body and the clauses");
  }
  if (sharedPosition(obligations)) return disagree("Two obligations of one kind are at one place in the Viper program");
  // Every function has at least a `return`, so an empty list is a missing one.
  if (facts.rules.length === 0 || !facts.rules.every((rule) => facts.enabledRules.has(rule))) {
    return disagree("The program uses no rule, or one that is not enabled");
  }
  if (run.outcome !== "success" || (replay && replay.status !== "not_needed")) return disagree("The parts do not add up to a proof");
  return end(null);
}
