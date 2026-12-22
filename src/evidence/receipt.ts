// The receipt (design "Receipt"). schemas/receipt.schema.json holds the rules for each part and the
// fields that link to each other; this file adds the rules that compare one list with another.
import { loadSchema } from "../json.ts";

export type Status = "PROVED" | "VIOLATION" | "NOT_PROVED" | "INCONCLUSIVE" | "UNSUPPORTED" | "INPUT_ERROR" | "TOOL_ERROR";

export type ReasonCode =
  | "UNSUPPORTED_COMPILER_VERSION" | "UNSUPPORTED_COMPILER_OPTIONS" | "UNSUPPORTED_SYNTAX" | "UNSUPPORTED_TYPE"
  | "MISSING_RETURN" | "INVALID_ARGUMENTS" | "INVALID_PROJECT" | "INVALID_CONTRACT" | "INVALID_WITNESS_FILE"
  | "TARGET_NOT_FOUND" | "TYPE_ERROR" | "VACUOUS_CONTRACT" | "PATH_NOT_ALLOWED" | "SOURCE_CHANGED"
  | "INPUT_TOO_LARGE" | "OUTPUT_EXISTS" | "RUNTIME_ERROR" | "POSTCONDITION_VIOLATED"
  | "CONTRACT_NOT_WELL_DEFINED" | "OBLIGATION_REJECTED" | "TIMEOUT" | "OUT_OF_MEMORY"
  | "PRECONDITION_INHABITATION_UNKNOWN" | "INVALID_HOST_CONFIG" | "UNSUPPORTED_PLATFORM" | "INVALID_LOCK_FILE"
  | "TOOL_MISSING" | "TOOL_HASH_MISMATCH" | "COMPILER_FAILED" | "INTERNAL_ERROR" | "RUNNER_FAILED"
  | "RESULT_INCONSISTENT" | "EVIDENCE_WRITE_FAILED";

export type Value = { type: "bigint"; value: string } | { type: "boolean"; value: boolean };

export interface SourcePosition { file: string; startByte: number; endByte: number; startUtf16: number; endUtf16: number }
export interface ViperPosition { startLine: number; startColumn: number; endLine: number; endColumn: number }
export interface Diagnostic { message: string; span: SourcePosition | null }
export interface Clause { id: string; text: string }
export interface Tool { version: string; sha256: string }

export interface Claim {
  kind: "functional" | "safety-only";
  profile: "m1";
  features: string[];
  inputDomain: { name: string; type: Value["type"] }[];
  assumptions: ["typed-callers", "termination-not-proved", "resource-limits-not-modeled", "trusted-tools"];
  preconditions: Clause[];
  postconditions: Clause[];
  effects: [];
}

export interface Obligation {
  id: string;
  kind: "postcondition" | "source_division" | "contract_division";
  clauseId?: string;
  sourceSpan: SourcePosition;
  viperSpan: ViperPosition;
  state: "PROVED" | "REJECTED" | "UNKNOWN" | "NOT_RUN";
}

export interface Backend {
  selectedMembers: string[];
  observedMembers: string[];
  decision: "success" | "verification_failure" | "input_error" | "timeout" | "out_of_memory" | "internal_error";
  exitCode: number | null;
  elapsedMs: number;
  budget: number;
  logDigests: string[];
  options: string[];
}

export interface NonVacuity {
  method: "user" | "candidate" | "silicon" | "none";
  status: "witness_found" | "impossible" | "unknown";
  witness?: Value[];
  limitReached: boolean;
}

export interface Replay {
  status: "not_needed" | "violation_found" | "no_violation_found" | "unavailable" | "failed";
  witness?: Value[];
  concreteOutcome?: { returned: Value } | { threw: { name: string; message: string } };
  clauseId?: string | null;
  executionIdentity?: { image: string; moduleSha256: string };
}

export interface TargetResult {
  target: {
    relativePath: string;
    symbol: string;
    sourceSha256?: string;
    utf16Span?: { start: number; end: number };
    byteSpan?: { start: number; end: number };
  };
  status: Status;
  reasonCode: ReasonCode | null;
  diagnostics: Diagnostic[];
  claim?: Claim;
  obligations: Obligation[];
  backend?: Backend;
  nonVacuity?: NonVacuity;
  replay?: Replay;
}

export interface Artifact {
  relativePath: string;
  sha256: string;
  sizeBytes: number;
  mediaType: "application/json" | "text/plain";
}

export interface Toolchain {
  viperTs: string;
  typescript?: Tool;
  node?: Tool;
  java?: Tool;
  runner?: Tool;
  z3?: Tool;
  silicon?: string;
  silver?: string;
  replayImage?: string;
  containerEngine?: { name: "podman" | "docker"; version: string };
  semanticsDigest?: string;
}

export interface Receipt {
  schemaVersion: 1;
  requestId: string;
  status: Status;
  reasonCode: ReasonCode | null;
  diagnostics: Diagnostic[];
  scope: "run" | "targets";
  inputs: {
    snapshotDigest?: string;
    contractDigest?: string;
    effectiveConfigDigest?: string;
    dependencyDigests?: { path: string; sha256: string }[];
    projectPath?: string;
    projectFile?: string;
  };
  options: { timeoutMs: number };
  toolchain: Toolchain;
  artifacts: Artifact[];
  targets: TargetResult[];
}

const EXIT_CODES: Record<Status, 0 | 1 | 2 | 3> = {
  PROVED: 0, VIOLATION: 1, NOT_PROVED: 1, UNSUPPORTED: 2, INCONCLUSIVE: 2, INPUT_ERROR: 2, TOOL_ERROR: 3,
};

export function exitCode(status: Status): 0 | 1 | 2 | 3 {
  return EXIT_CODES[status];
}

const schema = loadSchema("receipt");

// null when the receipt may be written or believed, otherwise the first problem.
export function validateReceipt(value: unknown): string | null {
  const problem = schema(value);
  if (problem !== null) return problem;
  const receipt = value as Receipt;
  return checkRun(receipt) ?? checkArtifacts(receipt) ?? first(receipt.targets, (target, i) => {
    const found = checkTarget(target);
    return found === null ? null : `targets/${i}: ${found}`;
  });
}

function first<T>(items: T[], check: (item: T, index: number) => string | null): string | null {
  for (const [index, item] of items.entries()) {
    const found = check(item, index);
    if (found !== null) return found;
  }
  return null;
}

// Design "Exit codes": the run's status comes from the first target with the highest exit code,
// where 2 ranks above 1.
function checkRun(receipt: Receipt): string | null {
  const same = (target: TargetResult) => target.status === receipt.status && target.reasonCode === receipt.reasonCode;
  if (receipt.scope === "run") {
    return receipt.targets.every(same) ? null : "a reason with scope run must be the status and reason of every target";
  }
  const worst = receipt.targets.reduce((a, b) => (exitCode(b.status) > exitCode(a.status) ? b : a));
  return same(worst) ? null : "the run's status and reason do not follow from the targets";
}

// A PROVED target needs the files that show it (R-EVD-01).
function checkArtifacts(receipt: Receipt): string | null {
  const hashes = new Map(receipt.artifacts.map((artifact) => [artifact.relativePath, artifact.sha256]));
  if (hashes.size !== receipt.artifacts.length) return "an artifact is listed twice";
  if (hashes.has("receipt.json")) return "receipt.json cannot list itself";
  const contract = hashes.get("contracts.json");
  if (contract !== undefined && receipt.inputs.contractDigest !== undefined && contract !== receipt.inputs.contractDigest) {
    return "contractDigest is not the hash of contracts.json";
  }
  return first(receipt.targets, (target, i) => {
    if (target.status !== "PROVED") return null;
    const needed = ["program.vpr", "obligations.json", "log.txt", "runner-result.json"].map((name) => `targets/${i}/${name}`);
    const missing = ["contracts.json", "toolchain.json", ...needed].find((path) => !hashes.has(path));
    return missing === undefined ? null : `PROVED without the artifact ${missing}`;
  });
}

const KINDS = ["postcondition", "source_division", "contract_division"] as const;

function checkTarget({ status, claim, obligations, backend, nonVacuity, replay }: TargetResult): string | null {
  if (claim === undefined) return null;
  const numbered = (clauses: Clause[], list: string) => clauses.every((clause, i) => clause.id === `${list}[${i}]`);
  if (!numbered(claim.preconditions, "requires") || !numbered(claim.postconditions, "ensures")) return "clause IDs are not in order";

  const count = [0, 0, 0];
  let last = 0;
  for (const { id, kind } of obligations) {
    const rank = KINDS.indexOf(kind);
    if (rank < last || id !== `${kind}:${count[rank]!++}`) return `obligation ${id} is not in order`;
    last = rank;
  }
  // One obligation for each ensures clause.
  const ensures = claim.postconditions.map((clause) => clause.id);
  const proved = obligations.filter((o) => o.kind === "postcondition").map((o) => o.clauseId!);
  if (JSON.stringify([...proved].sort()) !== JSON.stringify([...ensures].sort())) {
    return "the postcondition obligations are not one for each ensures clause";
  }
  const clauses = new Set([...ensures, ...claim.preconditions.map((clause) => clause.id)]);
  if (obligations.some((o) => o.clauseId !== undefined && !clauses.has(o.clauseId))) return "an obligation names an unknown clause";

  const fits = (witness: Value[]) =>
    witness.length === claim.inputDomain.length && witness.every((value, i) => value.type === claim.inputDomain[i]!.type);
  if (nonVacuity?.witness && !fits(nonVacuity.witness)) return "the nonVacuity witness does not fit the parameters";
  if (replay?.witness && !fits(replay.witness)) return "the replay witness does not fit the parameters";
  if (typeof replay?.clauseId === "string" && !ensures.includes(replay.clauseId)) return "replay names an unknown clause";

  if (status === "PROVED" && !backend!.selectedMembers.every((member) => backend!.observedMembers.includes(member))) {
    return "PROVED without a check of every member";
  }
  return null;
}
