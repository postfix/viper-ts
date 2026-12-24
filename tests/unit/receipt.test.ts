import assert from "node:assert/strict";
import { test } from "node:test";
import { exitCode, validateReceipt, type ReasonCode, type Receipt, type Status, type TargetResult } from "../../src/evidence/receipt.ts";
import { fileListDigest } from "../../src/hash.ts";
import { loadSchema } from "../../src/json.ts";
import { LOCK_PATH, loadLockFile, toolchainUsed } from "../../src/toolchain.ts";

const hash = "a".repeat(64);
const commit = "b".repeat(40);
const image = `docker.io/library/node@sha256:${hash}`;
const tool = { version: "1.0", sha256: hash };
const span = { file: "contracts.json", startByte: 1, endByte: 14, startUtf16: 1, endUtf16: 14 };
const viperSpan = { startLine: 2, startColumn: 12, endLine: 2, endColumn: 25 };
const zero = [{ type: "bigint", value: "0" }] as const;

// The abs example from the design.
function abs(): TargetResult {
  return {
    target: { relativePath: "src/abs.ts", symbol: "abs", sourceSha256: hash, utf16Span: { start: 0, end: 68 }, byteSpan: { start: 0, end: 68 } },
    status: "PROVED", reasonCode: null, diagnostics: [],
    claim: {
      kind: "functional", profile: "m2", features: ["negate", "return"], inputDomain: [{ name: "x", type: "bigint" }],
      assumptions: ["typed-callers", "termination-not-proved", "resource-limits-not-modeled", "trusted-tools"],
      preconditions: [], postconditions: [{ id: "ensures[0]", text: "result >= 0n" }], effects: [],
    },
    obligations: [{ id: "postcondition:0", kind: "postcondition", clauseId: "ensures[0]", sourceSpan: span, viperSpan, state: "PROVED" }],
    backend: {
      selectedMembers: ["m_abs"], observedMembers: ["m_abs"], decision: "success", exitCode: 0, elapsedMs: 1450,
      budget: 60, logDigests: [hash], options: ["--exhaleMode=1"],
    },
    nonVacuity: { method: "candidate", status: "witness_found", witness: [...zero], limitReached: false },
    replay: { status: "not_needed" },
  };
}

const artifact = (relativePath: string): Receipt["artifacts"][number] =>
  ({ relativePath, sha256: hash, sizeBytes: 1, mediaType: relativePath.endsWith(".json") ? "application/json" : "text/plain" });

function proved(): Receipt {
  return {
    schemaVersion: 1, requestId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    status: "PROVED", reasonCode: null, diagnostics: [], scope: "targets",
    inputs: {
      snapshotDigest: fileListDigest([{ path: "src/abs.ts", sha256: hash }, { path: "tsconfig.json", sha256: hash }]), contractDigest: hash, effectiveConfigDigest: hash, dependencyDigests: [],
      projectPath: ".", projectFile: "tsconfig.json",
    },
    options: { timeoutMs: 60000 },
    toolchain: {
      viperTs: "0.1.0", typescript: tool, node: tool, java: tool, runner: tool, z3: tool,
      silicon: commit, silver: commit, replayImage: image, semanticsDigest: hash,
    },
    artifacts: [
      "contracts.json", "toolchain.json", "links.json", "source/src/abs.ts.saved", "source/tsconfig.json.saved", "targets/0/program.vpr",
      "targets/0/obligations.json", "targets/0/log.txt", "targets/0/runner-result.json",
    ].map(artifact),
    targets: [abs()],
  };
}

// A receipt with one target that ended in the given way.
function ended(target: TargetResult): Receipt {
  return { ...proved(), status: target.status, reasonCode: target.reasonCode, targets: [target] };
}

function early(status: TargetResult["status"], reasonCode: TargetResult["reasonCode"]): TargetResult {
  return { target: { relativePath: "src/abs.ts", symbol: "abs" }, status, reasonCode, diagnostics: [], obligations: [] };
}

function vacuous(): TargetResult {
  const { backend: _b, replay: _r, ...target } = abs();
  return {
    ...target, status: "INPUT_ERROR", reasonCode: "VACUOUS_CONTRACT",
    obligations: [{ ...target.obligations[0]!, state: "NOT_RUN" }],
    nonVacuity: { method: "silicon", status: "impossible", limitReached: false },
  };
}

function violation(): TargetResult {
  const target = abs();
  return {
    ...target, status: "VIOLATION", reasonCode: "POSTCONDITION_VIOLATED",
    obligations: [{ ...target.obligations[0]!, state: "REJECTED" }],
    backend: { ...target.backend!, decision: "verification_failure" },
    replay: {
      status: "violation_found", witness: [...zero], concreteOutcome: { returned: zero[0] },
      clauseId: "ensures[0]", executionIdentity: { image, moduleSha256: hash },
    },
  };
}

function notProved(): TargetResult {
  return { ...violation(), status: "NOT_PROVED", reasonCode: "OBLIGATION_REJECTED", replay: { status: "no_violation_found" } };
}

function timeout(): TargetResult {
  const target = notProved();
  return {
    ...target, status: "INCONCLUSIVE", reasonCode: "TIMEOUT",
    obligations: [{ ...target.obligations[0]!, state: "UNKNOWN" }],
    backend: { ...target.backend!, decision: "timeout", exitCode: null, observedMembers: [] },
  };
}

const accepted = (receipt: unknown) => assert.equal(validateReceipt(receipt), null);
// With a pattern where another rule could refuse the same receipt.
function refused(receipt: unknown, why: string, message = /./) {
  assert.match(validateReceipt(receipt) ?? "accepted", message, why);
  assert.notEqual(validateReceipt(receipt), null, why);
}

// A receipt for a changed copy of a target. The run's status follows the change, so only the target's rules can refuse.
function endedAfter(target: TargetResult, edit: (target: any) => void): Receipt {
  const copy = structuredClone(target);
  edit(copy);
  return ended(copy);
}

// Applies one change to a copy of a good receipt.
function change(make: () => Receipt, edit: (receipt: any) => void): unknown {
  const receipt = structuredClone(make());
  edit(receipt);
  return receipt;
}

test("exit code of each status", () => {
  assert.deepEqual(
    (["PROVED", "VIOLATION", "NOT_PROVED", "UNSUPPORTED", "INCONCLUSIVE", "INPUT_ERROR", "TOOL_ERROR"] as const).map(exitCode),
    [0, 1, 1, 2, 2, 2, 3],
  );
});

test("a complete receipt of each way a target ends is accepted", () => {
  accepted(proved());
  for (const target of [
    early("UNSUPPORTED", "UNSUPPORTED_SYNTAX"), early("INPUT_ERROR", "TARGET_NOT_FOUND"),
    vacuous(), violation(), notProved(), timeout(),
  ]) accepted(ended(target));
});

test("PROVED is refused when a required part is missing", () => {
  for (const key of ["claim", "obligations", "backend", "nonVacuity", "replay"]) {
    refused(change(proved, (r) => delete r.targets[0][key]), key);
  }
  for (const key of ["sourceSha256", "utf16Span", "byteSpan"]) {
    refused(change(proved, (r) => delete r.targets[0].target[key]), key);
  }
  for (const key of Object.keys(proved().inputs)) refused(change(proved, (r) => delete r.inputs[key]), key);
  for (const key of Object.keys(proved().toolchain)) refused(change(proved, (r) => delete r.toolchain[key]), key);
  for (const { relativePath } of proved().artifacts) {
    refused(change(proved, (r) => (r.artifacts = r.artifacts.filter((a: any) => a.relativePath !== relativePath))), relativePath);
  }
  refused(change(proved, (r) => (r.targets = [])), "no targets");
});

test("PROVED is refused when a part is unknown", () => {
  refused(change(proved, (r) => (r.extra = 1)), "root");
  refused(change(proved, (r) => (r.targets[0].silverSpan = {})), "target");
  refused(change(proved, (r) => (r.targets[0].backend.extra = 1)), "backend");
  refused(change(proved, (r) => (r.targets[0].obligations[0].diagnostic = "")), "obligation");
  refused(change(proved, (r) => (r.status = "PASSED")), "status");
  refused(change(proved, (r) => (r.targets[0].obligations[0].state = "UNSUPPORTED")), "state");
});

test("PROVED is refused when the parts do not agree", () => {
  const edits: Record<string, (t: any) => void> = {
    "obligation unknown": (t) => (t.obligations[0].state = "UNKNOWN"),
    "decision": (t) => (t.backend.decision = "verification_failure"),
    "exit code": (t) => (t.backend.exitCode = 1),
    "member not checked": (t) => (t.backend.observedMembers = []),
    "no member": (t) => (t.backend.selectedMembers = t.backend.observedMembers = []),
    "no witness": (t) => (t.nonVacuity = { method: "none", status: "unknown", limitReached: true }),
    "witness left out": (t) => delete t.nonVacuity.witness,
    "witness of another type": (t) => (t.nonVacuity.witness = [{ type: "boolean", value: true }]),
    "witness too long": (t) => t.nonVacuity.witness.push({ type: "bigint", value: "1" }),
    "replay ran": (t) => (t.replay = { status: "no_violation_found" }),
    "clause without obligation": (t) => t.claim.postconditions.push({ id: "ensures[1]", text: "true" }),
    "obligation without clause": (t) => (t.claim.postconditions = []),
    "safety-only with postconditions": (t) => (t.claim.kind = "safety-only"),
    "clause numbering": (t) => (t.claim.postconditions[0].id = t.obligations[0].clauseId = "ensures[1]"),
    "obligation numbering": (t) => (t.obligations[0].id = "postcondition:1"),
    "assumption missing": (t) => t.claim.assumptions.pop(),
    "effects in M1": (t) => t.claim.effects.push({ id: "effects[0]", text: "x" }),
    "reason on PROVED": (t) => (t.reasonCode = "TIMEOUT"),
  };
  for (const [why, edit] of Object.entries(edits)) refused(change(proved, (r) => edit(r.targets[0])), why);
  refused(change(proved, (r) => (r.inputs.contractDigest = "c".repeat(64))), "contract digest");
});

test("reasonCode is null exactly when the status is PROVED, and belongs to the status", () => {
  refused(change(proved, (r) => (r.reasonCode = "TIMEOUT")), "reason on a proved run");
  refused(ended(early("UNSUPPORTED", null)), "no reason");
  refused(ended(early("UNSUPPORTED", "TARGET_NOT_FOUND")), "reason of another status");
});

test("the run's status follows from its scope and targets", () => {
  const two = (first: TargetResult, second: TargetResult, status: string, reasonCode: string | null) => ({
    ...proved(), status, reasonCode, targets: [first, second],
    artifacts: [...proved().artifacts],
  });
  const unsupported = early("UNSUPPORTED", "UNSUPPORTED_SYNTAX");
  accepted(two(abs(), unsupported, "UNSUPPORTED", "UNSUPPORTED_SYNTAX"));
  refused(two(abs(), unsupported, "PROVED", null), "run proved with an unsupported target");
  // Exit code 2 wins over 1, and the first target with it gives the status.
  accepted(two(notProved(), unsupported, "UNSUPPORTED", "UNSUPPORTED_SYNTAX"));
  refused(two(notProved(), unsupported, "NOT_PROVED", "OBLIGATION_REJECTED"), "lower exit code");

  const changed = { ...abs(), status: "INPUT_ERROR", reasonCode: "SOURCE_CHANGED" } as TargetResult;
  const run = { ...ended(changed), scope: "run" } as Receipt;
  accepted(run);
  refused({ ...run, scope: "targets" }, "a run reason with scope targets");
  refused({ ...run, targets: [changed, unsupported] }, "a target with another status in a run failure");
  refused({ ...ended(unsupported), scope: "run" }, "a target reason with scope run");
  accepted({ ...run, targets: [], inputs: {}, toolchain: { viperTs: "0.1.0" }, artifacts: [] });
  refused({ ...ended(unsupported), targets: [] }, "scope targets without targets");
});

test("each way a target ends has its own parts", () => {
  const refuse = (make: () => TargetResult, why: string, edit: (t: any) => void) => refused(endedAfter(make(), edit), why);
  const rejected = () => early("UNSUPPORTED", "UNSUPPORTED_SYNTAX");

  refuse(rejected, "obligations before the Viper program", (t) => (t.obligations = abs().obligations));
  refuse(rejected, "claim alone", (t) => (t.claim = abs().claim));
  refuse(rejected, "backend without claim", (t) => Object.assign(t, { backend: abs().backend, replay: abs().replay }));
  refuse(vacuous, "vacuous with backend", (t) => Object.assign(t, { backend: abs().backend, replay: abs().replay }));
  refuse(vacuous, "vacuous without claim", (t) => { delete t.claim; delete t.nonVacuity; t.obligations = []; });
  refuse(vacuous, "vacuous with obligations run", (t) => (t.obligations[0].state = "UNKNOWN"));
  refuse(vacuous, "vacuous without proof", (t) => (t.nonVacuity.status = "unknown"));
  refuse(notProved, "backend without replay", (t) => delete t.replay);
  refuse(notProved, "NOT_RUN after the main proof", (t) => (t.obligations[0].state = "NOT_RUN"));
  refuse(notProved, "nothing rejected", (t) => (t.obligations[0].state = "UNKNOWN"));
  refuse(notProved, "reason for divisions", (t) => (t.reasonCode = "CONTRACT_NOT_WELL_DEFINED"));
  refuse(notProved, "violation without VIOLATION", (t) => (t.replay = violation().replay));
  refuse(violation, "VIOLATION without a violation", (t) => (t.replay = { status: "no_violation_found" }));
  refuse(violation, "violation without witness", (t) => delete t.replay.witness);
  refuse(violation, "violation of an unknown clause", (t) => (t.replay.clauseId = "ensures[5]"));
  refuse(violation, "returned as RUNTIME_ERROR", (t) => (t.reasonCode = "RUNTIME_ERROR"));
  refuse(violation, "witness without violation", (t) => (t.replay.status = "no_violation_found"));
  refuse(timeout, "rejected after a timeout", (t) => (t.obligations[0].state = "REJECTED"));
  refuse(timeout, "out of memory reason", (t) => (t.reasonCode = "OUT_OF_MEMORY"));

  const threw = violation();
  threw.reasonCode = "RUNTIME_ERROR";
  threw.replay = { ...threw.replay!, concreteOutcome: { threw: { name: "RangeError", message: "Division by zero" } }, clauseId: null };
  accepted(ended(threw));
});

test("paths in a receipt cannot leave their folder", () => {
  for (const path of ["/etc/passwd", "../x", "a/../x", "a//b", "./a", "a/", "a\n/../x", ""]) {
    refused(change(proved, (r) => (r.artifacts[0].relativePath = path)), path);
    refused(change(proved, (r) => (r.targets[0].target.relativePath = path)), path);
    refused(change(proved, (r) => (r.inputs.projectPath = path)), path);
  }
});

test("the schema compiles without warnings", () => {
  const warnings: unknown[] = [];
  const { warn } = console;
  console.warn = (...args) => void warnings.push(args);
  try {
    accepted(proved());
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warnings, []);
});

const sourceSpan = { ...span, file: "src/abs.ts" };
const division = (kind: "source_division" | "contract_division", state: "PROVED" | "REJECTED" | "UNKNOWN") => ({
  id: `${kind}:0`, kind, viperSpan, state,
  ...(kind === "source_division" ? { sourceSpan } : { sourceSpan: span, clauseId: "ensures[0]" }),
});

// The abs target with another end.
function as(status: Status, reasonCode: ReasonCode, make: () => TargetResult, edit: (t: any) => void = () => {}): TargetResult {
  const target: any = { ...structuredClone(make()), status, reasonCode };
  edit(target);
  return target;
}

// A target that ended at the precondition program.
function atPrecondition(reasonCode: ReasonCode): TargetResult {
  return as("TOOL_ERROR", reasonCode, vacuous, (t) => (t.nonVacuity = { method: "none", status: "unknown", limitReached: true }));
}

function inconclusive(reasonCode: ReasonCode, decision: string): TargetResult {
  return as("INCONCLUSIVE", reasonCode, timeout, (t) => (t.backend.decision = decision));
}

const unknownWitness = { method: "none", status: "unknown", limitReached: true };

// Design table "Status, reason code, scope, when": the ways a single target can end.
const targetRows: Record<string, TargetResult> = {
  options: early("UNSUPPORTED", "UNSUPPORTED_COMPILER_OPTIONS"),
  syntax: early("UNSUPPORTED", "UNSUPPORTED_SYNTAX"),
  type: early("UNSUPPORTED", "UNSUPPORTED_TYPE"),
  missingReturn: early("UNSUPPORTED", "MISSING_RETURN"),
  contract: early("INPUT_ERROR", "INVALID_CONTRACT"),
  witnessFile: early("INPUT_ERROR", "INVALID_WITNESS_FILE"),
  notFound: early("INPUT_ERROR", "TARGET_NOT_FOUND"),
  path: early("INPUT_ERROR", "PATH_NOT_ALLOWED"),
  vacuous: vacuous(),
  postcondition: violation(),
  runtime: as("VIOLATION", "RUNTIME_ERROR", violation, (t) => {
    t.obligations = [{ ...t.obligations[0], state: "UNKNOWN" }, division("source_division", "REJECTED")];
    t.replay.concreteOutcome = { threw: { name: "RangeError", message: "Division by zero" } };
    t.replay.clauseId = null;
  }),
  violationAfterTimeout: as("VIOLATION", "POSTCONDITION_VIOLATED", violation, (t) => {
    t.backend.decision = "timeout";
    t.obligations[0].state = "UNKNOWN";
  }),
  notWellDefined: as("NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED", notProved, (t) =>
    (t.obligations = [{ ...t.obligations[0], state: "UNKNOWN" }, division("contract_division", "REJECTED")])),
  rejected: notProved(),
  timeout: timeout(),
  memory: inconclusive("OUT_OF_MEMORY", "out_of_memory"),
  inhabitation: as("INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN", abs, (t) => (t.nonVacuity = unknownWitness)),
  runnerFailed: as("TOOL_ERROR", "RUNNER_FAILED", timeout, (t) => {
    t.backend.decision = "internal_error";
    t.replay = { status: "not_needed" };
  }),
  runnerFailedEarly: atPrecondition("RUNNER_FAILED"),
  inputError: as("TOOL_ERROR", "RESULT_INCONSISTENT", timeout, (t) => (t.backend.decision = "input_error")),
  missingMember: as("TOOL_ERROR", "RESULT_INCONSISTENT", abs, (t) => (t.backend.observedMembers = [])),
  unmatchedError: as("TOOL_ERROR", "RESULT_INCONSISTENT", timeout, (t) => {
    t.backend.decision = "verification_failure";
    t.replay = { status: "not_needed" };
  }),
  inconsistentEarly: atPrecondition("RESULT_INCONSISTENT"),
};

// The reasons with scope "run". INVALID_ARGUMENTS has no bundle, and so no receipt.
const runRows: [Status, ReasonCode][] = [
  ["UNSUPPORTED", "UNSUPPORTED_PLATFORM"], ["UNSUPPORTED", "UNSUPPORTED_COMPILER_VERSION"], ["UNSUPPORTED", "UNSUPPORTED_COMPILER_OPTIONS"],
  ["INPUT_ERROR", "INVALID_PROJECT"], ["INPUT_ERROR", "INVALID_CONTRACT"], ["INPUT_ERROR", "INVALID_WITNESS_FILE"],
  ["INPUT_ERROR", "TYPE_ERROR"], ["INPUT_ERROR", "PATH_NOT_ALLOWED"], ["INPUT_ERROR", "SOURCE_CHANGED"],
  ["INPUT_ERROR", "INPUT_TOO_LARGE"], ["INPUT_ERROR", "OUTPUT_EXISTS"],
  ["TOOL_ERROR", "INVALID_HOST_CONFIG"], ["TOOL_ERROR", "INVALID_LOCK_FILE"],
  ["TOOL_ERROR", "TOOL_MISSING"], ["TOOL_ERROR", "TOOL_HASH_MISMATCH"], ["TOOL_ERROR", "COMPILER_FAILED"],
  ["TOOL_ERROR", "INTERNAL_ERROR"], ["TOOL_ERROR", "EVIDENCE_WRITE_FAILED"],
];

test("each reason code of a target is accepted", () => {
  for (const [name, target] of Object.entries(targetRows)) assert.equal(validateReceipt(ended(target)), null, name);
});

test("each reason code of a run is accepted, with targets that never started and with finished ones", () => {
  for (const [status, reasonCode] of runRows) {
    const run = { ...proved(), status, reasonCode, scope: "run" as const };
    for (const targets of [[], [early(status, reasonCode)], [abs(), ...Object.values(targetRows)]]) {
      const all = targets.map((target) => ({ ...target, status, reasonCode }));
      // Without a target there is no folder of one.
      const artifacts = run.artifacts.filter((a) => all.length > 0 || !a.relativePath.startsWith("targets/"));
      assert.equal(validateReceipt({ ...run, artifacts, targets: all }), null, `${reasonCode} with ${all.length} targets`);
    }
  }
  const bare = { ...proved(), status: "INPUT_ERROR", scope: "run", targets: [], inputs: {}, artifacts: [] };
  accepted({ ...bare, reasonCode: "INVALID_PROJECT" });
  refused({ ...bare, reasonCode: "INVALID_ARGUMENTS" }, "arguments", /INVALID_ARGUMENTS has no receipt/);
});

test("the first target with the deciding exit code gives the run its status", () => {
  const targets = [targetRows.syntax!, targetRows.type!];
  accepted({ ...ended(targets[0]!), targets });
  refused({ ...ended(targets[1]!), targets }, "the last one");
});

// Two proved targets, each with its files.
function two(): Receipt {
  const receipt = proved();
  const second = { ...abs(), target: { ...abs().target, symbol: "abs2" } };
  const files = ["program.vpr", "obligations.json", "log.txt", "runner-result.json"].map((f) => artifact(`targets/1/${f}`));
  return { ...receipt, targets: [abs(), second], artifacts: [...receipt.artifacts, ...files] };
}

test("PROVED needs the files of every target, and the receipt must match them", () => {
  accepted(two());
  refused(change(two, (r) => (r.artifacts = r.artifacts.filter((a: any) => a.relativePath !== "targets/1/log.txt"))), "second target");
  const other = "c".repeat(64);
  const edits: Record<string, (r: any) => void> = {
    "no saved source": (r) => (r.artifacts = r.artifacts.filter((a: any) => !a.relativePath.startsWith("source/"))),
    "source of the target not saved": (r) => (r.targets[0].target.relativePath = "src/other.ts"),
    "other source hash": (r) => (r.targets[0].target.sourceSha256 = other),
    "snapshot digest": (r) => (r.inputs.snapshotDigest = other),
    "source file beside the digest": (r) => r.artifacts.push(artifact("source/extra.ts.saved")),
    "no log digest": (r) => (r.targets[0].backend.logDigests = []),
    "other log digest": (r) => (r.targets[0].backend.logDigests = [other]),
    "user witness without the file": (r) => (r.targets[0].nonVacuity.method = "user"),
    "Silicon witness without its files": (r) => (r.targets[0].nonVacuity.method = "silicon"),
    "listed twice": (r) => r.artifacts.push(r.artifacts[0]),
    "lists itself": (r) => r.artifacts.push(artifact("receipt.json")),
    "media type": (r) => (r.artifacts[0].mediaType = "text/plain"),
    "files of no target": (r) => r.artifacts.push(artifact("targets/1/log.txt")),
    "does not name": (r) => r.artifacts.push(artifact("targets/0/extra.txt")),
  };
  for (const [why, edit] of Object.entries(edits)) refused(change(proved, edit), why);

  const project = change(proved, (r) => {
    r.inputs.projectPath = "app";
    for (const a of r.artifacts) a.relativePath = a.relativePath.replace("source/", "source/app/");
    r.inputs.snapshotDigest = fileListDigest([{ path: "app/src/abs.ts", sha256: hash }, { path: "app/tsconfig.json", sha256: hash }]);
  });
  accepted(project);

  for (const [method, names] of [["user", ["witnesses.json"]], ["silicon", ["targets/0/precondition.vpr", "targets/0/precondition-result.json", "targets/0/precondition-log.txt"]]] as const) {
    accepted(change(proved, (r) => {
      r.targets[0].nonVacuity.method = method;
      r.artifacts.push(...names.map(artifact));
    }));
  }
});

test("source positions name the contract file or the target's file", () => {
  const refuse = (target: TargetResult, why: string, edit: (t: any) => void) => refused(endedAfter(target, edit), why);
  refuse(targetRows.rejected!, "clause in a source file", (t) => (t.obligations[0].sourceSpan.file = "src/abs.ts"));
  refuse(targetRows.runtime!, "division in another file", (t) => (t.obligations[1].sourceSpan.file = "src/other.ts"));
  for (const file of ["../../etc/passwd", "/etc/passwd", "a\nb"]) {
    refuse(targetRows.syntax!, file, (t) => (t.diagnostics = [{ message: "m", span: { ...span, file } }]));
    refused(change(proved, (r) => (r.diagnostics = [{ message: "m", span: { ...span, file } }])), file);
  }
});

test("each way a target can end wrongly is refused", () => {
  const rows: [string, TargetResult, (t: any) => void][] = [
    ["rejected without replay", targetRows.rejected!, (t) => (t.replay = { status: "not_needed" })],
    ["timeout without replay", targetRows.timeout!, (t) => (t.replay = { status: "not_needed" })],
    ["memory without replay", targetRows.memory!, (t) => (t.replay = { status: "not_needed" })],
    ["a proof without the function", targetRows.rejected!, (t) => (t.target = { relativePath: "src/abs.ts", symbol: "abs" })],
    ["not found, but with spans", targetRows.notFound!, (t) => (t.target = abs().target)],
    ["vacuous by a user witness", vacuous(), (t) => (t.nonVacuity.method = "user")],
    ["precondition program after a witness", targetRows.inconsistentEarly!, (t) => (t.nonVacuity = abs().nonVacuity)],
    ["TOOL_ERROR before the Viper program", targetRows.syntax!, (t) => Object.assign(t, { status: "TOOL_ERROR", reasonCode: "RUNNER_FAILED" })],
    ["RUNNER_FAILED with a result", targetRows.runnerFailed!, (t) => (t.backend.decision = "timeout")],
    ["unknown inhabitation after a timeout", targetRows.inhabitation!, (t) => ((t.backend.decision = "timeout"), (t.obligations[0].state = "UNKNOWN"), (t.replay.status = "failed"))],
    ["unknown inhabitation with a witness", targetRows.inhabitation!, (t) => (t.nonVacuity = abs().nonVacuity)],
    ["timeout reason for memory", targetRows.memory!, (t) => (t.reasonCode = "TIMEOUT")],
    ["unknown clause", targetRows.notWellDefined!, (t) => (t.obligations[1].clauseId = "ensures[7]")],
    ["replay witness of another type", targetRows.postcondition!, (t) => (t.replay.witness = [{ type: "boolean", value: true }])],
    ["kinds out of order", targetRows.runtime!, (t) => t.obligations.reverse()],
    ["bigint text", targetRows.postcondition!, (t) => (t.replay.witness[0].value = "007")],
    ["hash format", targetRows.postcondition!, (t) => (t.replay.executionIdentity.moduleSha256 = "A".repeat(64))],
    ["source span backwards", targetRows.rejected!, (t) => (t.obligations[0].sourceSpan.endByte = 0)],
    ["UTF-16 span backwards", targetRows.rejected!, (t) => (t.obligations[0].sourceSpan.endUtf16 = 0)],
    ["diagnostic span backwards", targetRows.syntax!, (t) => (t.diagnostics = [{ message: "m", span: { ...span, endByte: 0 } }])],
    ["byte span backwards", targetRows.rejected!, (t) => (t.target.byteSpan = { start: 2, end: 1 })],
    ["Viper lines backwards", targetRows.rejected!, (t) => (t.obligations[0].viperSpan.endLine = 1)],
    ["Viper columns backwards", targetRows.rejected!, (t) => (t.obligations[0].viperSpan.endColumn = 1)],
    ["budget", targetRows.rejected!, (t) => (t.backend.budget = 1)],
    ["exhale mode", targetRows.rejected!, (t) => (t.backend.options = [])],
    ["no features", targetRows.rejected!, (t) => (t.claim.features = [])],
    ["features out of order", targetRows.rejected!, (t) => t.claim.features.reverse()],
    ["a feature twice", targetRows.rejected!, (t) => (t.claim.features = ["negate", "negate"])],
  ];
  for (const [why, target, edit] of rows) refused(endedAfter(target, edit), why);
});

// Counts how often elements of a list are read, to tell linear work from quadratic work without a clock.
function counted<T>(items: T[]) {
  const count = { reads: 0 };
  const list = new Proxy(items, {
    get: (target, key, receiver) => {
      if (typeof key === "string" && /^[0-9]+$/.test(key)) count.reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  return { list, count };
}

const many = (length: number) => Array.from({ length }, (_, i) => `m_${String(i).padStart(6, "0")}`);

test("members and features are each read a few times, however many there are", () => {
  for (const field of ["observedMembers", "features"] as const) {
    const receipt = proved();
    const names = many(2000);
    const { list, count } = counted(field === "features" ? names : [...names].reverse());
    if (field === "features") receipt.targets[0]!.claim!.features = list;
    else Object.assign(receipt.targets[0]!.backend!, { selectedMembers: names, observedMembers: list });
    accepted(receipt);
    assert.ok(count.reads < 20 * names.length, `${field}: ${count.reads} reads`);
  }
});

test("the artifacts are read a few times, however many targets there are", () => {
  const receipt = proved();
  receipt.targets = Array.from({ length: 100 }, () => abs());
  receipt.artifacts.push(...receipt.targets.flatMap((_, i) =>
    i === 0 ? [] : ["program.vpr", "obligations.json", "log.txt", "runner-result.json"].map((f) => artifact(`targets/${i}/${f}`))));
  const { list, count } = counted(receipt.artifacts);
  receipt.artifacts = list;
  accepted(receipt);
  assert.ok(count.reads < 20 * list.length, `${count.reads} reads of ${list.length} artifacts`);
});

test("a run has at most 100 targets", () => {
  const run = { ...proved(), status: "INPUT_ERROR", reasonCode: "SOURCE_CHANGED", scope: "run", artifacts: [], inputs: {} };
  const targets = (length: number) => Array.from({ length }, () => early("INPUT_ERROR", "SOURCE_CHANGED"));
  accepted({ ...run, targets: targets(100) });
  // A contract file with more targets than allowed is recorded without any.
  accepted({ ...run, reasonCode: "INPUT_TOO_LARGE", targets: [] });
  refused({ ...run, targets: targets(101) }, "101", /targets must NOT have more than 100 items/);
});

test("PROVED needs the saved project file", () => {
  const receipt = change(proved, (r) => {
    r.artifacts = r.artifacts.filter((a: any) => a.relativePath !== "source/tsconfig.json.saved");
    r.inputs.snapshotDigest = fileListDigest([{ path: "src/abs.ts", sha256: hash }]);
  });
  refused(receipt, "no project file", /saved project file/);
});

test("a type error outside the project is recorded without a span", () => {
  const diagnostics = [{ message: "../node_modules/p/index.d.ts: error 2304", span: null }];
  const run = { ...proved(), status: "INPUT_ERROR", reasonCode: "TYPE_ERROR", scope: "run", diagnostics, targets: [], artifacts: [], inputs: {} };
  accepted(run);
  refused({ ...run, diagnostics: [{ message: "m", span: { ...span, file: "../node_modules/p/index.d.ts" } }] }, "span outside", /file/);
});

test("a target that had not finished keeps none of its parts, and the refusal says why", () => {
  const unfinished = (edit: (t: any) => void) => {
    const target: any = { ...abs(), status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR" };
    edit(target);
    return { ...ended(target), scope: "run", artifacts: [], inputs: {} };
  };
  refused(unfinished((t) => {
    delete t.backend;
    delete t.replay;
    t.obligations[0].state = "NOT_RUN";
  }), "after the witness search", /had not finished keeps only/);
  refused(unfinished((t) => delete t.replay), "during the main proof", /had not finished keeps only/);
  accepted(unfinished((t) => {
    for (const key of ["claim", "backend", "replay", "nonVacuity"]) delete t[key];
    t.obligations = [];
    t.target = { relativePath: "src/abs.ts", symbol: "abs" };
  }));
});

test("replay may be left out of a finished target when a later failure hides how it ended", () => {
  // A rejected obligation beside an error that matches none: TOOL_ERROR without replay, and then SOURCE_CHANGED.
  const target = as("INPUT_ERROR", "SOURCE_CHANGED", notProved, (t) => (t.replay = { status: "not_needed" }));
  accepted({ ...ended(target), scope: "run" });
});

test("the budget is the proof time rounded up to whole seconds", () => {
  const receipt = change(proved, (r) => {
    r.options.timeoutMs = 1500;
    r.targets[0].backend.budget = 2;
  });
  accepted(receipt);
});

test("guards of single rules", () => {
  const rows: [string, TargetResult, (t: any) => void, RegExp][] = [
    ["UTF-16 span of the function backwards", targetRows.rejected!, (t) => (t.target.utf16Span = { start: 2, end: 1 }), /span ends before/],
    ["postcondition reason for a throw", targetRows.runtime!, (t) => (t.reasonCode = "POSTCONDITION_VIOLATED"), /returned/],
    ["only a contract division rejected", targetRows.notWellDefined!, (t) => (t.reasonCode = "OBLIGATION_REJECTED"), /obligations must contain/],
    ["NOT_PROVED with nothing rejected", targetRows.notWellDefined!, (t) => (t.obligations[1].state = "UNKNOWN"), /obligations must contain/],
    ["impossible without VACUOUS_CONTRACT", targetRows.inconsistentEarly!, (t) => (t.nonVacuity = vacuous().nonVacuity), /reasonCode must be equal to constant/],
    ["replay after success", targetRows.inhabitation!, (t) => (t.replay = { status: "failed" }), /replay\/status must be equal to constant/],
    ["VIOLATION with nothing rejected", targetRows.postcondition!, (t) => (t.obligations[0].state = "UNKNOWN"), /rejected obligation/],
  ];
  for (const [why, target, edit, message] of rows) refused(endedAfter(target, edit), why, message);
  refused(change(proved, (r) => (r.diagnostics = [{ message: "m", span: { ...span, endByte: 0 } }])), "run diagnostic", /span ends before/);
});

test("row 8 of the status table: RESULT_INCONSISTENT may follow a proof in which all succeeded", () => {
  // Row 7 also needs every rule used to be in semantics/rules.json, which a receipt does not show.
  accepted(ended(as("TOOL_ERROR", "RESULT_INCONSISTENT", abs)));
});

test("a result of toolchainUsed is toolchain.json, and without schemaVersion the receipt's toolchain part", () => {
  const lock = loadLockFile(LOCK_PATH);
  const used = toolchainUsed({
    lock,
    tools: (["typescript", "node", "java", "runner", "z3"] as const).map((name) => ({ name, state: "ok" as const, version: "1", sha256: hash })),
    engine: { name: "podman", version: "5.4.2", path: "/usr/bin/podman", env: {} },
    semanticsDigest: hash,
  });
  assert.equal(loadSchema("toolchain-used")(used), null);
  const { schemaVersion, ...toolchain } = used;
  const receipt: Receipt = { ...proved(), toolchain };
  accepted(receipt);
  refused({ ...receipt, toolchain: used }, "schemaVersion in the receipt", /toolchain/);
  refused({ ...receipt, toolchain: { ...toolchain, extra: 1 } }, "unknown field", /extra/);
});

test("a receipt with the profile m1 is still accepted, another profile is not", () => {
  accepted(change(proved, (r) => (r.targets[0].claim.profile = "m1")));
  refused(change(proved, (r) => (r.targets[0].claim.profile = "m3")), "an unknown profile", /profile/);
});

test("a number can be a parameter, a witness and a returned value", () => {
  const nan = { type: "number", value: "7ff8000000000000" } as const;
  const target = violation();
  target.claim!.inputDomain = [{ name: "x", type: "number" }];
  target.nonVacuity!.witness = [nan];
  target.replay = { ...target.replay!, witness: [nan], concreteOutcome: { returned: nan } };
  accepted(ended(target));
  refused(endedAfter(target, (t) => (t.replay.concreteOutcome.returned = { type: "number", value: "7ff8000000000001" })), "another NaN");
});
