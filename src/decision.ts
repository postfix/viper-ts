// The status of a target (design "How a status is chosen"). The last guard against a false PROVED:
// PROVED needs every part to be there and to agree with the others; anything else is a tool failure.
import type { Outcome, RunnerError, RunnerRun } from "./backend/runner.ts";
import { exitCode, type Diagnostic, type NonVacuity, type Obligation, type ReasonCode, type Replay, type Status } from "./evidence/receipt.ts";

const STATUSES: Record<ReasonCode, Status> = {
  RUNTIME_ERROR: "VIOLATION", POSTCONDITION_VIOLATED: "VIOLATION",
  CONTRACT_NOT_WELL_DEFINED: "NOT_PROVED", OBLIGATION_REJECTED: "NOT_PROVED",
  TIMEOUT: "INCONCLUSIVE", OUT_OF_MEMORY: "INCONCLUSIVE", PRECONDITION_INHABITATION_UNKNOWN: "INCONCLUSIVE",
  UNSUPPORTED_COMPILER_VERSION: "UNSUPPORTED", UNSUPPORTED_COMPILER_OPTIONS: "UNSUPPORTED", UNSUPPORTED_SYNTAX: "UNSUPPORTED",
  UNSUPPORTED_TYPE: "UNSUPPORTED", MISSING_RETURN: "UNSUPPORTED",
  INVALID_ARGUMENTS: "INPUT_ERROR", INVALID_PROJECT: "INPUT_ERROR", INVALID_CONTRACT: "INPUT_ERROR",
  INVALID_WITNESS_FILE: "INPUT_ERROR", TARGET_NOT_FOUND: "INPUT_ERROR", TYPE_ERROR: "INPUT_ERROR",
  VACUOUS_CONTRACT: "INPUT_ERROR", PATH_NOT_ALLOWED: "INPUT_ERROR", SOURCE_CHANGED: "INPUT_ERROR",
  INPUT_TOO_LARGE: "INPUT_ERROR", OUTPUT_EXISTS: "INPUT_ERROR",
  INVALID_HOST_CONFIG: "TOOL_ERROR", UNSUPPORTED_PLATFORM: "TOOL_ERROR", INVALID_LOCK_FILE: "TOOL_ERROR",
  TOOL_MISSING: "TOOL_ERROR", TOOL_HASH_MISMATCH: "TOOL_ERROR", COMPILER_FAILED: "TOOL_ERROR", INTERNAL_ERROR: "TOOL_ERROR",
  RUNNER_FAILED: "TOOL_ERROR", RESULT_INCONSISTENT: "TOOL_ERROR", EVIDENCE_WRITE_FAILED: "TOOL_ERROR",
};

export interface Outcomes { status: Status; reasonCode: ReasonCode | null }

export function statusOf(reasonCode: ReasonCode | null): Status {
  return reasonCode === null ? "PROVED" : STATUSES[reasonCode];
}

const because = (reasonCode: ReasonCode | null): Outcomes => ({ status: statusOf(reasonCode), reasonCode });

// The run's status and reason, from the targets (design "Exit codes"). A run without a target has proved nothing.
export function runDecision(targets: readonly Outcomes[]): Outcomes {
  if (targets.length === 0) return because("INTERNAL_ERROR");
  const worst = targets.reduce((a, b) => (exitCode(b.status) > exitCode(a.status) ? b : a));
  return { status: worst.status, reasonCode: worst.reasonCode };
}

// One run of a Viper program, with every method and function that the program has.
export interface ProgramRun { run: RunnerRun; members: string[] }

export interface ToolFailure { reasonCode: "RUNNER_FAILED" | "RESULT_INCONSISTENT"; message: string }

const inconsistent = (message: string): ToolFailure => ({ reasonCode: "RESULT_INCONSISTENT", message });

// What must hold before a result says anything about the program.
function unusable({ run, members }: ProgramRun): ToolFailure | null {
  const { outcome, result, failure } = run;
  if (outcome === "internal_error") {
    return { reasonCode: "RUNNER_FAILED", message: failure ?? result?.errors[0]?.message ?? "Silicon failed" };
  }
  if (outcome === "input_error") return inconsistent("Silicon refused the generated Viper program as malformed");
  if (result !== null && result.outcome !== outcome) return inconsistent("The result file has another outcome");
  if (outcome === "timeout" || outcome === "out_of_memory") return null;
  if (outcome !== "success" && outcome !== "verification_failure") return inconsistent(`Unknown outcome ${String(outcome)}`);
  if (result === null) return inconsistent("There is no result file");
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
  const other = errors.find(({ kind }) => kind !== "assert.failed" && kind !== "application.precondition");
  if (other !== undefined) return { kind: "tool_error", ...inconsistent(`Unexpected error in the precondition program: ${other.kind}`) };
  return { kind: "not_shown", counterexamples: counterexamplesOf(errors) };
}

export type UnjudgedObligation = Omit<Obligation, "state">;

// The error reports the position of the obligation itself, and its kind must fit the obligation's.
function matches({ kind, start, end }: RunnerError, obligation: UnjudgedObligation): boolean {
  const fits = obligation.kind === "postcondition" ? kind === "postcondition.violated" : kind === "application.precondition";
  const { startLine, startColumn, endLine, endColumn } = obligation.viperSpan;
  return fits && start?.line === startLine && start.column === startColumn && end?.line === endLine && end.column === endColumn;
}

export interface MainProof {
  obligations: Obligation[];
  failure: ToolFailure | null;
  // Whether replay must run, and with which of Silicon's suggestions first.
  replayDue: boolean;
  counterexamples: Record<string, string>[];
}

export function readMainProof(program: ProgramRun, obligations: readonly UnjudgedObligation[]): MainProof {
  let failure = unusable(program);
  const { outcome, result } = program.run;
  const errors = outcome === "verification_failure" ? (result?.errors ?? []) : [];
  const rejected = new Set<UnjudgedObligation>();
  for (const error of errors) {
    const own = error.member === null || program.members.includes(error.member);
    const found = own ? obligations.filter((obligation) => matches(error, obligation)) : [];
    for (const obligation of found) rejected.add(obligation);
    if (found.length === 0) failure ??= inconsistent(`The error ${error.kind} belongs to no obligation`);
  }
  const state = (obligation: UnjudgedObligation) =>
    outcome === "success" ? "PROVED" : rejected.has(obligation) ? "REJECTED" : "UNKNOWN";
  return {
    obligations: obligations.map((obligation) => ({ ...obligation, state: state(obligation) })),
    failure,
    replayDue: failure === null && (rejected.size > 0 || outcome === "timeout" || outcome === "out_of_memory"),
    counterexamples: counterexamplesOf(errors),
  };
}

export interface Facts {
  // The Viper method of the target.
  method: string;
  obligations: UnjudgedObligation[];
  // The IDs of the ensures clauses.
  postconditions: string[];
  // The rules that the function and its clauses use, and the rules in semantics/rules.json.
  rules: string[];
  enabledRules: ReadonlySet<string>;
  nonVacuity: NonVacuity;
  precondition?: ProgramRun;
  main?: ProgramRun;
  replay?: Replay;
}

export interface Decision extends Outcomes {
  obligations: Obligation[];
  diagnostics: Diagnostic[];
}

export function decide(facts: Facts): Decision {
  const { nonVacuity, replay } = facts;
  const precondition = facts.precondition && readPrecondition(facts.precondition);
  const main = facts.main && readMainProof(facts.main, facts.obligations);
  const obligations = main?.obligations ?? facts.obligations.map((obligation) => ({ ...obligation, state: "NOT_RUN" as const }));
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
  const { run } = facts.main!;

  if (replay?.status === "violation_found") {
    const { witness, concreteOutcome, clauseId, executionIdentity } = replay;
    const complete = main.replayDue && witness && concreteOutcome && executionIdentity;
    if (complete && "threw" in concreteOutcome && clauseId === null) return end("RUNTIME_ERROR");
    if (complete && "returned" in concreteOutcome && facts.postconditions.includes(clauseId!)) return end("POSTCONDITION_VIOLATED");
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

  if (nonVacuity.status !== "witness_found" || !nonVacuity.witness || nonVacuity.method === "none") {
    return disagree("The known input is incomplete");
  }
  if (!facts.main!.members.includes(facts.method)) return disagree("The program does not have the target's method");
  const postconditions = obligations.filter(({ kind }) => kind === "postcondition").map(({ clauseId }) => clauseId);
  if (JSON.stringify(postconditions.sort()) !== JSON.stringify([...facts.postconditions].sort())) {
    return disagree("The obligations are not one for each ensures clause");
  }
  if (!facts.rules.every((rule) => facts.enabledRules.has(rule))) return disagree("The program uses a rule that is not enabled");
  if (run.outcome !== "success" || (replay && replay.status !== "not_needed")) return disagree("The parts do not add up to a proof");
  return end(null);
}
