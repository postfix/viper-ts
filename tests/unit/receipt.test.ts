import assert from "node:assert/strict";
import { test } from "node:test";
import { exitCode, validateReceipt, type Receipt, type TargetResult } from "../../src/evidence/receipt.ts";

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
      kind: "functional", profile: "m1", features: ["negate", "return"], inputDomain: [{ name: "x", type: "bigint" }],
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
      snapshotDigest: hash, contractDigest: hash, effectiveConfigDigest: hash, dependencyDigests: [],
      projectPath: ".", projectFile: "tsconfig.json",
    },
    options: { timeoutMs: 60000 },
    toolchain: {
      viperTs: "0.1.0", typescript: tool, node: tool, java: tool, runner: tool, z3: tool,
      silicon: commit, silver: commit, replayImage: image, semanticsDigest: hash,
    },
    artifacts: [
      "contracts.json", "toolchain.json", "source/src/abs.ts.saved", "targets/0/program.vpr",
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
const refused = (receipt: unknown, why: string) => assert.notEqual(validateReceipt(receipt), null, why);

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
  for (const { relativePath } of proved().artifacts.filter((a) => !a.relativePath.startsWith("source/"))) {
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
  const refuse = (make: () => TargetResult, why: string, edit: (t: any) => void) =>
    refused(change(() => ended(make()), (r) => edit(r.targets[0])), why);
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
