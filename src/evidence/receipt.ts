// The receipt (design "Receipt"). schemas/receipt.schema.json holds the rules for each part and the
// fields that link to each other; this file adds the rules that compare one list with another.
import { fileListDigest } from "../hash.ts";
import { loadSchema } from "../json.ts";
import type { ToolchainUsed } from "../toolchain.ts";
import type { ValueType } from "../values.ts";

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

export interface Claim {
  kind: "functional" | "safety-only";
  profile: "m1";
  features: string[];
  inputDomain: { name: string; type: ValueType }[];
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

export type Toolchain = Omit<ToolchainUsed, "schemaVersion">;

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

const schema = loadSchema("receipt", "toolchain-used");

// null when the receipt may be written or believed, otherwise the first problem.
export function validateReceipt(value: unknown): string | null {
  const problem = schema(value);
  if (problem !== null) return problem;
  const receipt = value as Receipt;
  // Built once: a lookup for each target must not walk the whole list again.
  const hashes = new Map(receipt.artifacts.map((artifact) => [artifact.relativePath, artifact.sha256]));
  return checkRun(receipt) ?? checkSpans(receipt.diagnostics) ?? checkArtifacts(receipt, hashes) ?? first(receipt.targets, (target, i) => {
    const found = checkTarget(target, receipt) ?? checkEvidence(target, i, receipt, hashes);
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
  // With these arguments no bundle is written, so there is no receipt.
  if (receipt.reasonCode === "INVALID_ARGUMENTS") return "INVALID_ARGUMENTS has no receipt";
  const same = (target: TargetResult) => target.status === receipt.status && target.reasonCode === receipt.reasonCode;
  if (receipt.scope === "run") {
    return receipt.targets.every(same) ? null : "a reason with scope run must be the status and reason of every target";
  }
  const worst = receipt.targets.reduce((a, b) => (exitCode(b.status) > exitCode(a.status) ? b : a));
  return same(worst) ? null : "the run's status and reason do not follow from the targets";
}

const backwards = (span: { start: number; end: number }) => span.end < span.start;
const reversed = (span: SourcePosition) => span.endByte < span.startByte || span.endUtf16 < span.startUtf16;

function checkSpans(diagnostics: Diagnostic[]): string | null {
  return diagnostics.some(({ span }) => span !== null && reversed(span)) ? "a span ends before it starts" : null;
}

// The files that a bundle may hold (design "Bundle"). Another one could make a statement that nobody checks.
const NAMED = /^((contracts|toolchain|witnesses|links)\.json|source\/[\s\S]*\.saved|targets\/(0|[1-9][0-9]*)\/((program|precondition)\.vpr|(obligations|runner-result|precondition-result|replay)\.json|(precondition-)?log\.txt))$/;

function checkArtifacts(receipt: Receipt, hashes: Map<string, string>): string | null {
  if (hashes.size !== receipt.artifacts.length) return "an artifact is listed twice";
  const source: { path: string; sha256: string }[] = [];
  for (const { relativePath, sha256, mediaType } of receipt.artifacts) {
    if (relativePath === "receipt.json") return "receipt.json cannot list itself";
    if (!NAMED.test(relativePath)) return `a file that the design does not name: ${relativePath}`;
    if (mediaType !== (relativePath.endsWith(".json") ? "application/json" : "text/plain")) return `wrong media type: ${relativePath}`;
    const target = /^targets\/([0-9]+)\//.exec(relativePath);
    if (target !== null && Number(target[1]) >= receipt.targets.length) return `a file of no target: ${relativePath}`;
    if (relativePath.startsWith("source/")) {
      source.push({ path: relativePath.slice("source/".length, -".saved".length), sha256 });
    }
  }
  if (source.length > 0 && !hashes.has("links.json")) return "saved source without links.json";
  const { snapshotDigest, contractDigest } = receipt.inputs;
  if (snapshotDigest !== undefined && snapshotDigest !== fileListDigest(source)) return "snapshotDigest is not the hash of source/";
  const contract = hashes.get("contracts.json");
  if (contract !== undefined && contractDigest !== undefined && contract !== contractDigest) {
    return "contractDigest is not the hash of contracts.json";
  }
  return null;
}

// What a target says about files must match the files, and a PROVED target needs all that show it (R-EVD-01).
function checkEvidence(
  { target, status, backend, nonVacuity }: TargetResult,
  index: number,
  { inputs: { projectPath, projectFile } }: Receipt,
  hashes: Map<string, string>,
): string | null {
  const savedSource = (file: string) => hashes.get(`source/${projectPath === "." ? "" : `${projectPath}/`}${file}.saved`);
  const saved = savedSource(target.relativePath);
  if (saved !== undefined && target.sourceSha256 !== undefined && saved !== target.sourceSha256) {
    return "sourceSha256 is not the hash of the saved source";
  }
  const log = hashes.get(`targets/${index}/log.txt`);
  if (backend !== undefined && log !== undefined && !backend.logDigests.includes(log)) return "logDigests lacks the hash of log.txt";
  if (status !== "PROVED") return null;
  if (saved === undefined) return "PROVED without the saved source of the target";
  if (savedSource(projectFile!) === undefined) return "PROVED without the saved project file";
  const own = (names: string[]) => names.map((name) => `targets/${index}/${name}`);
  const needed = ["contracts.json", "toolchain.json", ...own(["program.vpr", "obligations.json", "log.txt", "runner-result.json"])];
  if (nonVacuity!.method === "user") needed.push("witnesses.json");
  if (nonVacuity!.method === "silicon") needed.push(...own(["precondition.vpr", "precondition-result.json", "precondition-log.txt"]));
  const missing = needed.find((path) => !hashes.has(path));
  return missing === undefined ? null : `PROVED without the artifact ${missing}`;
}

const KINDS = ["postcondition", "source_division", "contract_division"] as const;

// The rules for how a target ended that are shorter here than in the schema.
function checkParts({ target, status, reasonCode, claim, obligations, backend, nonVacuity, replay }: TargetResult, scope: Receipt["scope"]): string | null {
  if (claim !== undefined && target.sourceSha256 === undefined) return "a Viper program without the function's position";
  if (reasonCode === "TARGET_NOT_FOUND" && target.sourceSha256 !== undefined) return "a position for a function that was not found";
  if (reasonCode === "VACUOUS_CONTRACT" && nonVacuity?.method !== "silicon") return "only Silicon shows that no input exists";
  // Without a main proof only the precondition program can have ended a target, and it runs without a witness.
  if ((claim !== undefined && backend === undefined && nonVacuity?.status === "witness_found") || (backend !== undefined && replay === undefined)) {
    return "a target that had not finished keeps only its target, status, reason and diagnostics";
  }
  if (status === "VIOLATION" && backend?.decision === "verification_failure" && !obligations.some((o) => o.state === "REJECTED")) {
    return "VIOLATION after a verification failure needs a rejected obligation";
  }
  // With scope run the status no longer says how the target ended.
  const replayDue =
    backend?.decision === "timeout" || backend?.decision === "out_of_memory" || obligations.some((o) => o.state === "REJECTED");
  if (scope === "targets" && status !== "TOOL_ERROR" && replayDue && replay?.status === "not_needed") {
    return "replay follows a rejected obligation, a timeout and out of memory";
  }
  return null;
}

function checkTarget(result: TargetResult, { scope, options }: Receipt): string | null {
  const { target, status, diagnostics, claim, obligations, backend, nonVacuity, replay } = result;
  const parts = checkParts(result, scope) ?? checkSpans(diagnostics);
  if (parts !== null) return parts;
  if ((target.utf16Span && backwards(target.utf16Span)) || (target.byteSpan && backwards(target.byteSpan))) {
    return "a span ends before it starts";
  }
  if (claim === undefined) return null;
  const numbered = (clauses: Clause[], list: string) => clauses.every((clause, i) => clause.id === `${list}[${i}]`);
  if (!numbered(claim.preconditions, "requires") || !numbered(claim.postconditions, "ensures")) return "clause IDs are not in order";
  if (claim.features.some((feature, i) => i > 0 && feature <= claim.features[i - 1]!)) return "features are not sorted, or one is listed twice";

  const count = [0, 0, 0];
  let last = 0;
  for (const { id, kind, clauseId, sourceSpan, viperSpan } of obligations) {
    const rank = KINDS.indexOf(kind);
    if (rank < last || id !== `${kind}:${count[rank]!++}`) return `obligation ${id} is not in order`;
    last = rank;
    if (sourceSpan.file !== (clauseId === undefined ? target.relativePath : "contracts.json")) return `obligation ${id} names another file`;
    const { startLine, startColumn, endLine, endColumn } = viperSpan;
    if (reversed(sourceSpan) || endLine < startLine || (endLine === startLine && endColumn < startColumn)) {
      return `obligation ${id}: a span ends before it starts`;
    }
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

  if (backend !== undefined && backend.budget !== Math.ceil(options.timeoutMs / 1000)) return "budget is not the proof time";
  if (status === "PROVED") {
    const observed = new Set(backend!.observedMembers);
    if (!backend!.selectedMembers.every((member) => observed.has(member))) return "PROVED without a check of every member";
  }
  return null;
}
