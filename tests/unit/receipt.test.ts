import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { ADDED_KINDS, assumptionsOf, closureOf, contractDigestOf, effectObligationsFit, PERMISSION_POLICY, exitCode, explained, obligationsFile, validateReceipt, type Obligation, type ObligationKind, type ReasonCode, type Receipt, type Status, type TargetResult } from "../../src/evidence/receipt.ts";
import { fileListDigest } from "../../src/hash.ts";
import { stableStringify } from "../../src/json.ts";
import { loadSchema } from "../../src/json.ts";
import { LOCK_PATH, loadLockFile, toolchainUsed } from "../../src/toolchain.ts";

const hash = "a".repeat(64);
const commit = "b".repeat(40);
const image = `docker.io/library/node@sha256:${hash}`;
const tool = { version: "1.0", sha256: hash };
const span = { file: "contracts.json", startByte: 1, endByte: 14, startUtf16: 1, endUtf16: 14 };
const silverSpan = { startLine: 2, startColumn: 12, endLine: 2, endColumn: 25 };
const nodeId = "program.vpr:0";
const zero = [{ type: "bigint", value: "0" }] as const;
const identity = { image, moduleSha256: hash, harnessSha256: hash };
const sha = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");

const fixed = (id: string, text: string) => ({ id, text, source: "viper-ts", origin: "verifier" as const });
const ASSUMPTIONS = [
  fixed("typed-callers", "every caller passes values of the declared parameter types"),
  fixed("termination-not-proved", "the function is not proved to end"),
  fixed("resource-limits-not-modeled", "running out of memory and the size limit of bigint in Node are not modeled"),
  fixed("trusted-tools", "the Viper-TS translator and rules, with the conversion of number literals and the meaning of semantics/number.vpr, Z3's floating-point theory, Node's number arithmetic, the runner, TypeScript, Node, Java, Silicon, Silver, Z3 and, for replay, the container program are correct"),
  { id: "domain[0]", text: "x is a value of type bigint", source: "src/abs.ts", origin: "type-annotation" as const },
];

// The abs example from the design.
function abs(): TargetResult {
  return {
    target: { relativePath: "src/abs.ts", symbol: "abs", sourceSha256: hash, utf16Span: { start: 0, end: 68 }, byteSpan: { start: 0, end: 68 } },
    status: "PROVED", reasonCode: null, diagnostics: [],
    claim: {
      kind: "functional", permissionPolicy: PERMISSION_POLICY, profile: "m2", result: { type: "bigint" }, features: ["negate", "return", "scalar.bigint"], inputDomain: [{ name: "x", type: "bigint" }],
      assumptions: [...ASSUMPTIONS], conditionalOn: "external-callers",
      preconditions: [], postconditions: [{ id: "ensures[0]", text: "result >= 0n" }], effects: [],
    },
    obligations: [{ id: "postcondition:0", kind: "postcondition", clauseId: "ensures[0]", sourceSpan: span, silverSpan, nodeId, state: "PROVED", origin: "contract", sourceSha256: hash }],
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

// The obligations that version 3 adds, as the clauses, the search, the members and the callees of a target give them.
function addedOf(target: any, contractDigest: string): any[] {
  const { claim, backend, nonVacuity } = target;
  const judged = backend ? (backend.decision === "success" ? "PROVED" : "UNKNOWN") : "NOT_RUN";
  let line = 100;
  const one = (kind: string, n: number, state: string, more: object = {}, contract = false) => ({
    id: `${kind}:${n}`, kind, ...more, sourceSpan: contract ? span : { ...span, file: target.target.relativePath },
    silverSpan: { ...silverSpan, startLine: ++line, endLine: line }, nodeId,
    origin: contract ? "contract" : "source", sourceSha256: contract ? contractDigest : target.target.sourceSha256,
    state, ...(state !== "PROVED" && state !== "NOT_RUN" && { diagnostic: "d" }),
  });
  const clauses = [...claim.preconditions, ...claim.postconditions, ...(claim.invariants ?? []).flatMap((entry: any) => entry.clauses)];
  const admission = ({ witness_found: "PROVED", impossible: "REJECTED", unknown: "UNKNOWN" } as any)[nonVacuity?.status] ?? judged;
  return [
    ...clauses.map(({ id }: { id: string }, n: number) => one("well_formed", n, judged, { clauseId: id }, true)),
    one("precondition_admission", 0, admission, {}, claim.preconditions.length > 0),
    ...Array.from({ length: backend?.selectedMembers.length ?? 1 }, (_, n) => one("closure_member", n, backend ? "PROVED" : "NOT_RUN")),
    ...(claim.callees ?? []).map((_: unknown, n: number) => one("closure_callee", n, "PROVED", { callee: { index: n } })),
  ];
}

// What a producer adds: the reasons for what is absent, the witness digests, and the hashes of the obligation lists.
function seal<T>(value: T): T {
  const given = value as any;
  for (const target of given.schemaVersion !== 2 ? given.targets ?? [] : []) {
    if (!target.claim || !target.obligations) continue;
    const own = target.obligations.filter(({ kind }: { kind: ObligationKind }) => !ADDED_KINDS.has(kind));
    target.obligations = [...own, ...addedOf(target, given.inputs?.contractDigest ?? hash)];
  }
  const receipt = explained(value as never) as any;
  for (const [i, target] of (receipt.targets ?? []).entries()) {
    const listed = receipt.artifacts.find((a: any) => a.relativePath === `targets/${i}/obligations.json`);
    if (listed && target.claim) listed.sha256 = sha(obligationsFile(target.obligations));
  }
  return receipt;
}

function proved(): Receipt {
  return seal(unsealed());
}

function unsealed(): Receipt {
  return {
    schemaVersion: 4, requestId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    status: "PROVED", reasonCode: null, diagnostics: [], scope: "targets",
    confinement: { mode: "confined", mechanism: "the launcher" },
    inputs: {
      snapshotDigest: fileListDigest([{ path: "src/abs.ts", sha256: hash }, { path: "tsconfig.json", sha256: hash }]), contractDigest: hash, effectiveConfigDigest: hash, dependencyDigests: [],
      projectPath: ".", projectFile: "tsconfig.json", externalRoots: [],
    },
    options: { timeoutMs: 60000 },
    toolchain: {
      frontend: "0.1.0", parser: tool, compiler: tool, node: tool, jvm: tool, runner: tool, z3: tool,
      silicon: commit, silver: commit, replayImage: image, semanticsDigest: hash,
    },
    artifacts: [
      "contracts.json", "toolchain.json", "links.json", "source/src/abs.ts.saved", "source/tsconfig.json.saved", "targets/0/program.vpr",
      "targets/0/map.json", "targets/0/resolved-contract.json", "targets/0/obligations.json", "targets/0/log.txt", "targets/0/runner-result.json",
    ].map(artifact),
    targets: [abs()],
  };
}

// A receipt with one target that ended in the given way.
function ended(target: TargetResult): Receipt {
  return seal({ ...proved(), status: target.status, reasonCode: target.reasonCode, targets: [structuredClone(target)] });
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
    obligations: [{ ...target.obligations[0]!, state: "REJECTED", diagnostic: "d" }],
    backend: { ...target.backend!, decision: "verification_failure" },
    replay: {
      status: "violation_found", witness: [...zero], concreteOutcome: { returned: zero[0] },
      clauseId: "ensures[0]", executionIdentity: identity,
    },
  };
}

function notProved(): TargetResult {
  return { ...violation(), status: "NOT_PROVED", reasonCode: "OBLIGATION_REJECTED", replay: { status: "no_violation_found" } };
}

// Z3 gave up on the one obligation that failed.
function gaveUpOn(): TargetResult {
  const target = notProved();
  return {
    ...target, status: "INCONCLUSIVE", reasonCode: "SOLVER_UNKNOWN",
    obligations: [{ ...target.obligations[0]!, state: "UNKNOWN", gaveUp: true, diagnostic: "d" }],
  };
}

function timeout(): TargetResult {
  const target = notProved();
  return {
    ...target, status: "INCONCLUSIVE", reasonCode: "TIMEOUT",
    obligations: [{ ...target.obligations[0]!, state: "UNKNOWN", diagnostic: "d" }],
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
  const receipt: any = structuredClone(make());
  edit(receipt);
  // Sealed again, so that only the rule that the change breaks can refuse it.
  return seal(receipt);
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
  refused(change(proved, (r) => (r.targets[0].silverSpan = {})), "target", /additional properties/);
  refused(change(proved, (r) => (r.targets[0].backend.extra = 1)), "backend");
  refused(change(proved, (r) => (r.targets[0].obligations[0].diagnostic = "x")), "obligation", /diagnostic|must NOT be valid/);
  refused(change(proved, (r) => (r.status = "PASSED")), "status");
  refused(change(proved, (r) => Object.assign(r.targets[0].obligations[0], { state: "UNSUPPORTED", diagnostic: "d" })), "state");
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
  accepted(seal(two(abs(), unsupported, "UNSUPPORTED", "UNSUPPORTED_SYNTAX")));
  refused(two(abs(), unsupported, "PROVED", null), "run proved with an unsupported target");
  // Exit code 2 wins over 1, and the first target with it gives the status.
  accepted(seal(two(notProved(), unsupported, "UNSUPPORTED", "UNSUPPORTED_SYNTAX")));
  refused(two(notProved(), unsupported, "NOT_PROVED", "OBLIGATION_REJECTED"), "lower exit code");

  const changed = { ...abs(), status: "INPUT_ERROR", reasonCode: "SOURCE_CHANGED" } as TargetResult;
  const run = seal({ ...ended(changed), scope: "run" } as Receipt);
  accepted(run);
  refused({ ...run, scope: "targets" }, "a run reason with scope targets");
  refused(seal({ ...run, targets: [changed, unsupported] }), "a target with another status in a run failure");
  refused(seal({ ...ended(unsupported), scope: "run" as const }), "a target reason with scope run");
  accepted(seal({ ...run, targets: [], inputs: {}, toolchain: { frontend: "0.1.0" }, artifacts: [] }));
  refused(seal({ ...ended(unsupported), targets: [] }), "scope targets without targets");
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
  id: `${kind}:0`, kind, silverSpan, nodeId, state, sourceSha256: hash, ...(state !== "PROVED" && { diagnostic: "d" }),
  ...(kind === "source_division" ? { sourceSpan, origin: "source" as const } : { sourceSpan: span, clauseId: "ensures[0]", origin: "contract" as const }),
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
  gaveUp: gaveUpOn(),
  violationAfterGivingUp: as("VIOLATION", "POSTCONDITION_VIOLATED", violation, (t) => (t.obligations = gaveUpOn().obligations)),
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
      const all = targets.map((target) => structuredClone({ ...target, status, reasonCode }));
      // Without a target there is no folder of one.
      const artifacts = run.artifacts.filter((a) => all.length > 0 || !a.relativePath.startsWith("targets/"));
      assert.equal(validateReceipt(seal({ ...run, artifacts, targets: all })), null, `${reasonCode} with ${all.length} targets`);
    }
  }
  const bare = { ...proved(), status: "INPUT_ERROR", scope: "run", targets: [], inputs: {}, artifacts: [] };
  accepted(seal({ ...bare, reasonCode: "INVALID_PROJECT" }));
  refused(seal({ ...bare, reasonCode: "INVALID_ARGUMENTS" }), "arguments", /INVALID_ARGUMENTS has no receipt/);
});

test("the first target with the deciding exit code gives the run its status", () => {
  const targets = [targetRows.syntax!, targetRows.type!];
  accepted(seal({ ...ended(targets[0]!), targets }));
  refused(seal({ ...ended(targets[1]!), targets }), "the last one");
});

// Two proved targets, each with its files.
function two(): Receipt {
  const receipt = proved();
  const second = { ...abs(), target: { ...abs().target, symbol: "abs2" } };
  const files = ["program.vpr", "map.json", "resolved-contract.json", "obligations.json", "log.txt", "runner-result.json"].map((f) => artifact(`targets/1/${f}`));
  return seal({ ...receipt, targets: [abs(), second], artifacts: [...receipt.artifacts, ...files] });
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
    ["Viper lines backwards", targetRows.rejected!, (t) => (t.obligations[0].silverSpan.endLine = 1)],
    ["Viper columns backwards", targetRows.rejected!, (t) => (t.obligations[0].silverSpan.endColumn = 1)],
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
    const names = many(2000);
    // Sealed with the members, which have one obligation each.
    const receipt = field === "features" ? proved()
      : change(proved, (r) => Object.assign(r.targets[0].backend, { selectedMembers: names, observedMembers: names })) as Receipt;
    const { list, count } = counted(field === "features" ? names : [...names].reverse());
    if (field === "features") receipt.targets[0]!.claim!.features = list;
    else receipt.targets[0]!.backend!.observedMembers = list;
    // The long list of features names no rule, which is said after the list was read.
    if (field === "features") assert.match(validateReceipt(receipt) ?? "accepted", /no rule and no capability/);
    else accepted(receipt);
    assert.ok(count.reads < 20 * names.length, `${field}: ${count.reads} reads`);
  }
});

test("the artifacts are read a few times, however many targets there are", () => {
  const receipt = proved();
  receipt.targets = seal({ schemaVersion: 4, targets: Array.from({ length: 100 }, () => abs()), artifacts: [], inputs: {}, toolchain: {} }).targets;
  receipt.artifacts.push(...receipt.targets.flatMap((_, i) =>
    i === 0 ? [] : ["program.vpr", "map.json", "resolved-contract.json", "obligations.json", "log.txt", "runner-result.json"].map((f) => artifact(`targets/${i}/${f}`))));
  for (const listed of receipt.artifacts) if (listed.relativePath.endsWith("obligations.json")) listed.sha256 = sha(obligationsFile(receipt.targets[0]!.obligations));
  const { list, count } = counted(receipt.artifacts);
  receipt.artifacts = list;
  accepted(receipt);
  assert.ok(count.reads < 20 * list.length, `${count.reads} reads of ${list.length} artifacts`);
});

test("a run has at most 100 targets", () => {
  const run = { ...proved(), status: "INPUT_ERROR", reasonCode: "SOURCE_CHANGED", scope: "run", artifacts: [], inputs: {} };
  const targets = (length: number) => Array.from({ length }, () => early("INPUT_ERROR", "SOURCE_CHANGED"));
  accepted(seal({ ...run, targets: targets(100) }));
  // A contract file with more targets than allowed is recorded without any.
  accepted(seal({ ...run, reasonCode: "INPUT_TOO_LARGE", targets: [] }));
  refused(seal({ ...run, targets: targets(101) }), "101", /targets must NOT have more than 100 items/);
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
  const run = seal({ ...proved(), status: "INPUT_ERROR" as const, reasonCode: "TYPE_ERROR" as const, scope: "run" as const, diagnostics, targets: [], artifacts: [], inputs: {} });
  accepted(run);
  refused({ ...run, diagnostics: [{ message: "m", span: { ...span, file: "../node_modules/p/index.d.ts" } }] }, "span outside", /file/);
});

test("a target that had not finished keeps none of its parts, and the refusal says why", () => {
  const unfinished = (edit: (t: any) => void) => {
    const target: any = { ...abs(), status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR" };
    edit(target);
    return seal({ ...ended(target), scope: "run" as const, artifacts: [], inputs: {} });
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
    ["SOLVER_UNKNOWN beside a rejected obligation", targetRows.gaveUp!, (t) => {
      delete t.obligations[0].gaveUp;
      t.obligations[0].state = "REJECTED";
    }, /SOLVER_UNKNOWN/],
    // The field says it, and no text of a message does.
    ["SOLVER_UNKNOWN without a give-up", targetRows.gaveUp!, (t) => {
      delete t.obligations[0].gaveUp;
      t.obligations[0].diagnostic = "Silicon: postcondition.violated (assertion.false); Z3 gave up on it";
    }, /SOLVER_UNKNOWN/],
    ["a give-up of a rejected obligation", targetRows.rejected!, (t) => (t.obligations[0].gaveUp = true), /state must be equal to constant/],
    ["no replay after a give-up", targetRows.gaveUp!, (t) => (t.replay = { status: "not_needed" }), /replay follows/],
    ["SOLVER_UNKNOWN after a time limit", targetRows.gaveUp!, (t) => (t.backend.decision = "timeout"), /decision must be equal to constant/],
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
  const receipt: Receipt = seal({ ...proved(), toolchain });
  accepted(receipt);
  refused({ ...receipt, toolchain: used }, "schemaVersion in the receipt", /toolchain/);
  refused({ ...receipt, toolchain: { ...toolchain, extra: 1 } }, "unknown field", /extra/);
});

test("a receipt with the profile m1 is still accepted, another profile is not", () => {
  accepted(change(proved, (r) => (r.targets[0].claim.profile = "m1")));
  refused(change(proved, (r) => (r.targets[0].claim.profile = "m5")), "an unknown profile", /profile/);
});

test("a number can be a parameter, a witness and a returned value", () => {
  const nan = { type: "number", value: "7ff8000000000000" } as const;
  const target = violation();
  target.claim!.result = { type: "number" };
  target.claim!.inputDomain = [{ name: "x", type: "number" }];
  target.claim!.features = ["negate-number", "return-number", "scalar.number"];
  target.claim!.assumptions = [...ASSUMPTIONS.slice(0, 4), { ...ASSUMPTIONS[4]!, text: "x is a value of type number" }];
  target.nonVacuity!.witness = [nan];
  target.replay = { ...target.replay!, witness: [nan], concreteOutcome: { returned: nan } };
  accepted(ended(target));
  refused(endedAfter(target, (t) => (t.replay.concreteOutcome.returned = { type: "number", value: "7ff8000000000001" })), "another NaN");
});

// §8 of the spec: the cross-field rules.
test("PROVED cannot hide an obligation that is not proved", () => {
  for (const state of ["REJECTED", "UNKNOWN", "NOT_RUN", "UNSUPPORTED"]) {
    const two = change(proved, (r) => r.targets[0].obligations.push({
      ...division("source_division", "PROVED"), state, ...(state !== "NOT_RUN" && { diagnostic: "d" }),
    }));
    refused(two, state, /state|PROVED/);
  }
});

test("an obligation that the saved list has cannot be left out of the receipt", () => {
  const both = endedAfter(abs(), (t) => t.obligations.push(division("source_division", "PROVED")));
  accepted(both);
  const dropped: any = structuredClone(both);
  dropped.targets[0].obligations = dropped.targets[0].obligations.filter((o: { kind: string }) => o.kind !== "source_division");
  refused(dropped, "left out", /obligations\.json/);
});

test("the obligation state UNSUPPORTED can be written where nothing is proved", () => {
  const unsupported = { ...division("source_division", "UNKNOWN"), state: "UNSUPPORTED" as const };
  accepted(endedAfter(notProved(), (t) => t.obligations.push(unsupported)));
});

test("every field of the spec that a receipt lacks has its reason, and no other field has one", () => {
  const rejected = ended(early("UNSUPPORTED", "UNSUPPORTED_SYNTAX"));
  const lacks = "the target ended with UNSUPPORTED_SYNTAX before";
  assert.deepEqual(rejected.targets[0]!.absent, {
    "target.sourceSha256": "the function was not located: UNSUPPORTED_SYNTAX",
    "target.utf16Span": "the function was not located: UNSUPPORTED_SYNTAX",
    "target.byteSpan": "the function was not located: UNSUPPORTED_SYNTAX",
    claim: `no Viper program was written: ${lacks} one`,
    obligations: `no Viper program was written: ${lacks} one`,
    nonVacuity: `no Viper program was written: ${lacks} one`,
    backend: `no main proof ran: ${lacks} it`,
    replay: `no main proof ran: ${lacks} it`,
  });
  assert.deepEqual(proved().absent, {
    "toolchain.containerEngine": "no container engine was recorded: none is configured, it did not answer, or the run ended first",
  });
  assert.deepEqual(proved().targets[0]!.absent, {
    "replay.witness": "no violation to report: replay is not_needed",
    "replay.clauseId": "no violation to report: replay is not_needed",
    "replay.witnessDigest": "no violation to report: replay is not_needed",
    "replay.concreteOutcome": "no violation to report: replay is not_needed",
    "replay.executionIdentity": "no execution to identify: replay is not_needed",
  });
  assert.deepEqual(proved().targets[0]!.obligations[0]!.absent, {
    diagnostic: "nothing to report: the obligation is PROVED",
  });
  assert.equal(ended(early("UNSUPPORTED", "UNSUPPORTED_SYNTAX")).absent!.targets, undefined);
  const unreached = ended(targetRows.inhabitation!).targets[0]!;
  assert.equal(unreached.absent!["nonVacuity.witness"], "no input is known: nonVacuity is unknown");
  const none = seal({
    ...unsealed(), status: "TOOL_ERROR", reasonCode: "TOOL_MISSING", scope: "run", inputs: {}, targets: [], artifacts: [],
  } as Receipt);
  accepted(none);
  assert.equal(none.absent!.targets, "contracts.json gave no list of targets before the run ended with TOOL_MISSING");
  for (const field of ["inputs.projectPath", "inputs.projectFile"]) {
    assert.equal(none.absent![field], "not recorded: the run ended with TOOL_MISSING first", field);
  }
  const unsealedChange = (edit: (r: any) => void) => {
    const receipt: any = proved();
    edit(receipt);
    return receipt;
  };
  for (const [why, edit] of Object.entries<(r: any) => void>({
    "no reason for the run": (r) => delete r.absent["toolchain.containerEngine"],
    "no reason at all": (r) => delete r.absent,
    "no reason for a target": (r) => delete r.targets[0].absent["replay.witnessDigest"],
    "no reason for an obligation": (r) => delete r.targets[0].obligations[0].absent.diagnostic,
    "a reason for a field that is there": (r) => (r.targets[0].absent.claim = "x"),
    "another reason": (r) => (r.absent["toolchain.containerEngine"] = "all is confined"),
  })) refused(unsealedChange(edit), why, /absent|obligations\.json/);
});

test("a witness has the digest of its canonical form, and the two agree", () => {
  const digest = sha('[{"type":"bigint","value":"0"}]');
  assert.equal(proved().targets[0]!.nonVacuity!.witnessDigest, digest);
  assert.equal(violation().replay!.witnessDigest, undefined);
  assert.equal(ended(violation()).targets[0]!.replay!.witnessDigest, digest);
  for (const [make, part] of [[proved, "nonVacuity"], [() => ended(violation()), "replay"]] as const) {
    for (const forged of ["c".repeat(64), undefined]) {
      const receipt: any = make();
      receipt.targets[0][part].witnessDigest = forged;
      refused(receipt, `${part} ${forged}`, /witnessDigest|absent/);
    }
  }
});

test("each assumption has its source and origin, and the claim is conditional on external callers", () => {
  const withRequires = (edit: (claim: any) => void = () => {}) => endedAfter(abs(), (t) => {
    t.claim.preconditions = [{ id: "requires[0]", text: "x > 0n" }];
    t.claim.assumptions.push({ id: "requires[0]", text: "every caller satisfies: x > 0n", source: "contracts.json", origin: "contract" });
    edit(t.claim);
  });
  accepted(withRequires());
  for (const [why, edit] of Object.entries<(claim: any) => void>({
    "no precondition": (c) => c.assumptions.pop(),
    "no parameter domain": (c) => c.assumptions.splice(4, 1),
    "other source": (c) => (c.assumptions[4].source = "contracts.json"),
    "other origin": (c) => (c.assumptions[5].origin = "verifier"),
    "no origin": (c) => delete c.assumptions[0].origin,
    "one more": (c) => c.assumptions.push(fixed("trust-me", "all is well")),
    "not conditional": (c) => delete c.conditionalOn,
  })) refused(withRequires(edit), why, /assumptions|conditionalOn/);
});

test("an obligation that failed says why, and each names its origin and source", () => {
  const refuse = (why: string, edit: (o: any) => void, message: RegExp) =>
    refused(endedAfter(notProved(), (t) => edit(t.obligations[0])), why, message);
  refuse("rejected without diagnostic", (o) => delete o.diagnostic, /diagnostic/);
  refuse("no origin", (o) => delete o.origin, /origin/);
  refuse("a clause from the source", (o) => (o.origin = "source"), /origin/);
  refuse("no source hash", (o) => delete o.sourceSha256, /sourceSha256/);
  refuse("another source hash", (o) => (o.sourceSha256 = "c".repeat(64)), /sourceSha256/);
});

test("a container run is identified by its image, module and harness", () => {
  accepted(endedAfter(notProved(), (t) => (t.replay.executionIdentity = identity)));
  refused(endedAfter(violation(), (t) => delete t.replay.executionIdentity.harnessSha256), "no harness", /harnessSha256/);
  refused(endedAfter(notProved(), (t) => (t.replay = { status: "unavailable", executionIdentity: identity })), "nothing ran", /replay/);
});

test("the approved external roots and the confinement report have their places", () => {
  accepted(change(proved, (r) => (r.confinement = { mode: "unconfined", mechanism: "none" })));
  refused(change(proved, (r) => delete r.inputs.externalRoots), "roots", /externalRoots/);
  refused(change(proved, (r) => (r.confinement = { mode: "safe" })), "mode", /confinement/);
});

// R-SEC-03: a receipt of version 3 says how the compiler ran. One of version 2 never did.
test("PROVED needs the confinement report in version 3, and its absence is explained by version", () => {
  refused(change(proved, (r) => delete r.confinement), "PROVED without a report", /confinement/);
  const at = (version: 2 | 3) => seal({
    ...unsealed(), schemaVersion: version, status: "TOOL_ERROR", reasonCode: "TOOL_MISSING", scope: "run", inputs: {},
    targets: [], artifacts: [], confinement: undefined,
  } as unknown as Receipt);
  accepted(at(3));
  assert.equal(at(3).absent!.confinement, "the run ended before the compiler's confinement was decided");
  accepted(at(2));
  assert.equal(at(2).absent!.confinement, "no confinement report is made yet, and no confinement is claimed");
});

// Records. The texts are those of the M3 design "Assumptions", for parameters a and b with the field value.
const verifier = (id: string, text: string) => ({ id, text, source: "viper-ts", origin: "verifier" as const });
const annotated = (id: string, text: string) => ({ id, text, source: "src/abs.ts", origin: "type-annotation" as const });
const stated = (id: string, text: string) => ({ id, text, source: "contracts.json", origin: "contract" as const });
const ordinary = (i: number, name: string) => annotated(`domain[${i}]`, `${name} is an ordinary object: not null, an array, a function, a proxy or another exotic object. It may be the same object as another parameter`);
const own = (i: number, name: string, field: string, type: string) =>
  annotated(`domain[${i}].${field}`, `${name}.${field} is an own data property that holds a value of type ${type}, not a getter and not inherited`);
const TYPED_RECORDS = "for each parameter, every caller passes a value that inputDomain describes: a value of the listed type, or an object with the listed fields. Other fields of a declared record type are neither checked nor assumed, so two parameters count as possibly one object also when their types exclude it. The compiler does not check this for all callers";

const cell = (name: string) => ({ name, type: "record" as const, fields: [{ name: "value", type: "bigint" as const }] });
const EFFECTS = [
  { id: "effects[0]", root: "a", field: "value", mode: "write" as const },
  { id: "effects[1]", root: "b", field: "value", mode: "read" as const },
];

test("the assumptions about records, and those about a target without one as they were", () => {
  const n = { name: "n", type: "bigint" as const };
  const two = { name: "a", type: "record" as const, fields: [{ name: "open", type: "boolean" as const }, { name: "value", type: "bigint" as const }] };
  const effects = [
    { id: "effects[0]", root: "a", field: "value", mode: "write" as const },
    { id: "effects[1]", root: "a", field: "open", mode: "read" as const },
    { id: "effects[2]", root: "b", field: "value", mode: "read" as const },
  ];
  assert.deepEqual(assumptionsOf("src/abs.ts", [two, n, cell("b")], [{ id: "requires[0]", text: "a !== b" }], effects), [
    verifier("typed-callers", TYPED_RECORDS),
    ...ASSUMPTIONS.slice(1, 4),
    ordinary(0, "a"),
    own(0, "a", "open", "boolean"),
    own(0, "a", "value", "bigint"),
    stated("domain[0].value.writable", "a.value is writable"),
    annotated("domain[1]", "n is a value of type bigint"),
    ordinary(2, "b"),
    own(2, "b", "value", "bigint"),
    stated("requires[0]", "every caller satisfies: a !== b"),
    verifier("no-interference", "no other code changes the records, their property descriptors or their prototypes during the call"),
  ]);
  assert.deepEqual(assumptionsOf("src/abs.ts", [{ name: "x", type: "bigint" }], [], []), ASSUMPTIONS);
});

// false-heap-update and true-heap-update of the corpus design, hand-made: a writes, b reads, both have `value`.
const zeroValue = { type: "bigint" as const, value: "0" };
const twice = {
  arguments: [{ type: "record" as const, ref: "o0" }, { type: "record" as const, ref: "o0" }],
  objects: [{ id: "o0", fields: { value: zeroValue } }],
};
// Each at its own line of the program: two of one kind never share a place.
const obligation = (kind: ObligationKind, n: number, clauseId?: string): Obligation => ({
  id: `${kind}:${n}`, kind, silverSpan: { ...silverSpan, startLine: 3 + n, endLine: 3 + n }, nodeId, state: "PROVED", sourceSha256: hash,
  ...(clauseId === undefined ? { sourceSpan, origin: "source" } : { clauseId, sourceSpan: span, origin: "contract" }),
});

function update(): TargetResult {
  const domain = [cell("a"), cell("b")];
  const base = abs();
  return {
    ...base,
    claim: {
      ...base.claim!, profile: "m3", features: ["heap.record", "read-field", "return", "scalar.bigint", "write-field"], inputDomain: domain,
      assumptions: assumptionsOf("src/abs.ts", domain, [], EFFECTS), effects: structuredClone(EFFECTS),
    },
    obligations: [
      obligation("postcondition", 0, "ensures[0]"), obligation("frame", 0, "effects[1]"),
      obligation("permission_return", 0, "effects[0]"), obligation("permission_return", 1, "effects[1]"),
      obligation("read_effect", 0), obligation("write_effect", 0),
    ],
    nonVacuity: { method: "candidate", status: "witness_found", witness: structuredClone(twice), limitReached: false },
  };
}
const rejectedAt = (t: any, kind: ObligationKind) => {
  for (const o of t.obligations) Object.assign(o, o.kind === kind ? { state: "REJECTED" } : { state: "UNKNOWN" }, { diagnostic: "d" });
  Object.assign(t, { status: "NOT_PROVED", reasonCode: "OBLIGATION_REJECTED", replay: { status: "no_violation_found" } });
  t.backend.decision = "verification_failure";
};
const updated = (edit: (t: any) => void) => endedAfter(update(), edit);

test("a receipt of a record target is accepted, proved and with each new obligation rejected", () => {
  accepted(ended(update()));
  for (const kind of ["frame", "permission_return", "read_effect", "write_effect"] as const) accepted(updated((t) => rejectedAt(t, kind)));
});

test("PROVED is refused without one permission_return for each effect and one frame for each read effect", () => {
  const drop = (kind: ObligationKind, n: number) => (t: any) =>
    (t.obligations = t.obligations.filter((o: Obligation) => o.id !== `${kind}:${n}`));
  const message = /frame or permission_return/;
  refused(updated(drop("frame", 0)), "no frame", message);
  refused(updated(drop("permission_return", 1)), "no permission_return of the read effect", message);
  refused(updated((t) => {
    drop("permission_return", 0)(t);
    t.obligations.find((o: Obligation) => o.kind === "permission_return").id = "permission_return:0";
  }), "no permission_return of the write effect", message);
  const also = (extra: Obligation, after: string) => (t: any) =>
    t.obligations.splice(t.obligations.findIndex((o: Obligation) => o.id === after) + 1, 0, extra);
  refused(updated(also(obligation("permission_return", 2, "effects[1]"), "permission_return:1")), "a second permission_return", message);
  refused(updated(also(obligation("frame", 1, "effects[0]"), "frame:0")), "a frame of a write effect", message);
  refused(updated((t) => (t.obligations[3].clauseId = "effects[0]")), "two of one effect, none of the other", message);
  refused(updated((t) => (t.obligations[1].clauseId = "effects[2]")), "an effect that is not there", /unknown effect/);
  refused(updated((t) => (t.obligations[1].clauseId = "ensures[0]")), "a frame of a clause", /unknown effect/);
  refused(updated((t) => (t.obligations[0].clauseId = "effects[0]")), "a clause obligation of an effect", /clause/);
  for (const at of [4, 5]) {
    refused(updated((t) => Object.assign(t.obligations[at], { clauseId: "effects[0]", origin: "contract", sourceSpan: span })), "an access with a clauseId");
  }
});

test("a receipt has a write_effect exactly with the feature write-field, and a read_effect only with read-field", () => {
  const without = (kind: ObligationKind) => (t: any) => (t.obligations = t.obligations.filter((o: Obligation) => o.kind !== kind));
  const features = (...list: string[]) => (t: any) => (t.claim.features = [...list, "return", "scalar.bigint"].sort());
  refused(updated(without("write_effect")), "a write without its obligation", /write-field/);
  refused(updated(features("heap.record", "read-field")), "a write_effect without a write", /write-field/);
  refused(updated(features("heap.record", "write-field")), "a read_effect without a read", /read-field/);
  // Clauses read fields too, without an obligation.
  accepted(updated(without("read_effect")));
  accepted(updated((t) => { without("write_effect")(t); without("read_effect")(t); features("heap.record", "read-field")(t); }));
});

test("the rules for a field of a boolean or a number are those of a write and of a read too", () => {
  const features = (...list: string[]) => (t: any) => (t.claim.features = [...list, "return", "scalar.bigint"].sort());
  for (const [type, of] of [["boolean", "scalar.bool"], ["number", "scalar.number"]] as const) {
    accepted(updated(features("heap.record", of, `read-field-${type}`, `write-field-${type}`)));
    refused(updated(features("heap.record", of, `read-field-${type}`)), "a write_effect without a write", /write-field/);
    refused(updated(features("heap.record", of, `write-field-${type}`)), "a read_effect without a read", /read-field/);
  }
});

test("a receipt with two obligations of one kind at one place in the Viper program is refused", () => {
  const at = (from: number, to: number) => (t: any) => (t.obligations[to].silverSpan = { ...t.obligations[from].silverSpan });
  refused(updated(at(2, 3)), "both permission_return at one place", /one place/);
  refused(updated((t) => {
    t.obligations.splice(5, 0, { ...structuredClone(t.obligations[4]), id: "read_effect:1" });
  }), "two read_effect at one place", /one place/);
  // Two kinds can share one.
  accepted(updated(at(4, 5)));
});

test("an effect violation has no clauseId, an access obligation has none, and m1 and m2 have no effects", () => {
  refused(endedAfter(undeclared(), (t) => (t.replay.clauseId = "ensures[0]")), "an effect violation with a clauseId");
  for (const at of [4, 5]) {
    // A clause that the claim has, so that only the rule about the kind can refuse.
    refused(updated((t) => Object.assign(t.obligations[at], { clauseId: "ensures[0]", origin: "contract", sourceSpan: span })), "an access obligation with a clauseId");
  }
  for (const profile of ["m1", "m2"]) {
    refused(updated((t) => (t.claim.profile = profile)), `${profile} with effects`);
  }
});

test("effects are numbered, name a field of a record parameter and occur once", () => {
  // The obligations and assumptions follow the change, so only the rule about effects can refuse.
  const withEffects = (effects: any[], domain = [cell("a"), cell("b")] as any[]) => updated((t) => {
    Object.assign(t.claim, { effects, inputDomain: domain, assumptions: assumptionsOf("src/abs.ts", domain, [], effects) });
    const listed = (kind: ObligationKind, ofKind: any[]) => ofKind.map((effect, n) => obligation(kind, n, effect.id));
    t.obligations = [
      t.obligations[0], ...listed("frame", effects.filter((e) => e.mode === "read")), ...listed("permission_return", effects),
      t.obligations.at(-2), t.obligations.at(-1),
    ];
  });
  const [a, b] = EFFECTS;
  accepted(withEffects([...EFFECTS]));
  const message = /effects/;
  refused(withEffects([b, a].map((e) => ({ ...e }))), "out of order", message);
  refused(withEffects([a, { ...b!, id: "effects[2]" }]), "a number left out", message);
  refused(withEffects([a, { ...b!, root: "c" }]), "an unknown root", message);
  refused(withEffects([a, { ...b!, field: "open" }]), "an unknown field", message);
  refused(withEffects([a, { ...b!, root: "a" }]), "one field twice", message);
  refused(withEffects([a, { ...b!, root: "n" }], [cell("a"), cell("b"), { name: "n", type: "bigint" }]), "a root that is no record");
});

const zeroRead = { operation: "read" as const, object: "o0", field: "value" };
const zeroWrite = { operation: "write" as const, object: "o0", field: "value" };
const apart = {
  arguments: [{ type: "record" as const, ref: "o0" }, { type: "record" as const, ref: "o1" }],
  objects: [{ id: "o0", fields: { value: zeroValue } }, { id: "o1", fields: { value: zeroValue } }],
};
// b has only a read effect, so a write to the second object is undeclared. a is the first object.
function undeclared(): TargetResult {
  const write = { ...zeroWrite, object: "o1" };
  const target = update();
  rejectedAt(target, "write_effect");
  return {
    ...target, status: "VIOLATION", reasonCode: "EFFECT_VIOLATED",
    nonVacuity: { method: "candidate", status: "witness_found", witness: structuredClone(apart), limitReached: false },
    replay: {
      status: "violation_found", witness: structuredClone(apart), clauseId: null, effect: write, executionIdentity: identity,
      concreteOutcome: { returned: zeroValue, heap: structuredClone(apart.objects), accesses: [write, { ...zeroRead }] },
    },
  };
}

test("EFFECT_VIOLATED and replay.effect come together, and no effect of the claim allows the access", () => {
  accepted(ended(undeclared()));
  const refuse = (why: string, edit: (t: any) => void, message = /effect/) => refused(endedAfter(undeclared(), edit), why, message);
  const access = (effect: object) => (t: any) => (t.replay.effect = t.replay.concreteOutcome.accesses[0] = effect);
  refuse("EFFECT_VIOLATED without replay.effect", (t) => { delete t.replay.effect; t.replay.clauseId = "ensures[0]"; });
  refuse("replay.effect with another reason", (t) => (t.reasonCode = "POSTCONDITION_VIOLATED"), /EFFECT_VIOLATED/);
  refuse("an object that is not in the witness", access({ ...zeroWrite, object: "o2" }));
  refuse("an access that the run did not make", (t) => (t.replay.effect = { ...zeroRead, object: "o1" }));
  refuse("no accesses", (t) => { delete t.replay.concreteOutcome.accesses; delete t.replay.concreteOutcome.heap; });
  refuse("a write of a writer", access({ ...zeroWrite }));
  refuse("a read that write includes", access({ ...zeroRead }));
  refuse("a read of a reader", access({ ...zeroRead, object: "o1" }));
  // One shared object: the write through the reader is a write of the writer's object, which is allowed.
  refuse("a write through an alias of a writer", (t) => {
    t.replay.witness = structuredClone(twice);
    access({ ...zeroWrite })(t);
  });
});

test("a run that failed later, and a contradictory violation, keep replay.effect", () => {
  const changed = { ...undeclared(), status: "INPUT_ERROR", reasonCode: "SOURCE_CHANGED" } as TargetResult;
  accepted(seal({ ...ended(changed), scope: "run" } as Receipt));
  const broken = { ...undeclared(), status: "TOOL_ERROR", reasonCode: "RESULT_INCONSISTENT" } as TargetResult;
  accepted(ended(broken));
});

test("a violation that returned shows the heap and the accesses exactly for a record target", () => {
  const scalar = (edit: (t: any) => void) => endedAfter(violation(), edit);
  refused(scalar((t) => Object.assign(t.replay.concreteOutcome, { heap: [], accesses: [] })), "a scalar target with them", /heap and accesses/);
  const record = (why: string, edit: (outcome: any) => void, message: RegExp) =>
    refused(endedAfter(undeclared(), (t) => edit(t.replay.concreteOutcome)), why, message);
  refused(endedAfter(undeclared(), (t) => {
    Object.assign(t, { reasonCode: "POSTCONDITION_VIOLATED" });
    Object.assign(t.replay, { clauseId: "ensures[0]", concreteOutcome: { returned: zeroValue } });
    delete t.replay.effect;
  }), "neither", /heap and accesses/);
  record("an empty heap", (o) => (o.heap = []), /heap does not fit/);
  record("an object left out", (o) => o.heap.pop(), /heap does not fit/);
  record("a foreign object", (o) => o.heap.push({ id: "o2", fields: { value: zeroValue } }), /heap does not fit/);
  record("another ID", (o) => (o.heap[0].id = "o2"), /heap does not fit/);
  record("a field left out", (o) => (o.heap[0].fields = {}), /heap does not fit/);
  record("another field", (o) => (o.heap[0].fields = { open: zeroValue }), /heap does not fit/);
  record("a field too many", (o) => (o.heap[0].fields.open = zeroValue), /heap does not fit/);
  record("another type", (o) => (o.heap[0].fields.value = { type: "boolean", value: true }), /heap does not fit/);
  record("an access to an unknown object", (o) => o.accesses.push({ ...zeroRead, object: "o2" }), /names no field of an object/);
  record("an access to an unknown field", (o) => o.accesses.push({ ...zeroRead, field: "open" }), /names no field of an object/);
  const one = { type: "bigint", value: "1" };
  record("a changed field without a write", (o) => (o.heap[0].fields.value = one), /changed without a write/);
  accepted(endedAfter(undeclared(), (t) => (t.replay.concreteOutcome.heap[1].fields.value = one)));
  // The harness writes a thrown error of replay without them.
  const threw = (outcome: object) => updated((t) => {
    rejectedAt(t, "source_division");
    t.obligations.push({ ...obligation("source_division", 0), state: "REJECTED", diagnostic: "d" });
    Object.assign(t, {
      status: "VIOLATION", reasonCode: "RUNTIME_ERROR",
      replay: { status: "violation_found", witness: structuredClone(twice), clauseId: null, executionIdentity: identity, concreteOutcome: outcome },
    });
  });
  const error = { name: "RangeError", message: "Division by zero" };
  accepted(threw({ threw: error }));
  refused(threw({ threw: error, heap: structuredClone(twice.objects), accesses: [] }), "a thrown error with them", /heap and accesses/);
});

test("replay.effect is the first access that no effect of the claim allows", () => {
  // Only the read effect of b, so that a write to either object is undeclared.
  const only = (effect: object) => endedAfter(undeclared(), (t) => {
    const effects = [{ ...EFFECTS[1]!, id: "effects[0]" }];
    Object.assign(t.claim, { effects, assumptions: assumptionsOf("src/abs.ts", t.claim.inputDomain, [], effects) });
    t.obligations = t.obligations.filter((o: Obligation) => o.id !== "permission_return:1");
    for (const o of t.obligations) if (o.clauseId?.startsWith("effects")) o.clauseId = "effects[0]";
    t.replay.concreteOutcome.accesses = [{ ...zeroRead, object: "o1" }, zeroWrite, { ...zeroWrite, object: "o1" }];
    t.replay.effect = effect;
  });
  accepted(only({ ...zeroWrite }));
  refused(only({ ...zeroWrite, object: "o1" }), "a later one", /first/);
});

test("one field name has one type in all records of a target", () => {
  refused(updated((t) => {
    const value = { type: "boolean", value: true };
    t.claim.inputDomain[1].fields[0].type = "boolean";
    t.claim.assumptions = assumptionsOf("src/abs.ts", t.claim.inputDomain, [], EFFECTS);
    Object.assign(t.nonVacuity.witness, { arguments: apart.arguments, objects: [apart.objects[0], { id: "o1", fields: { value } }] });
  }), "two types", /two types/);
});

test("a field name is not __proto__ and has at most 1,000 characters, with and without a witness", () => {
  // Without a witness, only this rule looks at the names.
  const named = (name: string) => ended(as("INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN", update, (t) => {
    t.nonVacuity = unknownWitness;
    t.claim.inputDomain[0].fields.push({ name, type: "bigint" });
    t.claim.assumptions = assumptionsOf("src/abs.ts", t.claim.inputDomain, [], EFFECTS);
  }));
  accepted(named("x".repeat(1000)));
  for (const name of ["__proto__", "x".repeat(1001)]) refused(named(name), name.slice(0, 20), /field name/);
});

test("a witness and a final heap have at most 128 KiB", () => {
  const long = { type: "bigint", value: `1${"0".repeat(1 << 20)}` };
  refused(endedAfter(abs(), (t) => (t.nonVacuity.witness = [long])), "a scalar witness", /128 KiB/);
  refused(endedAfter(violation(), (t) => (t.replay.witness = [long])), "a replay witness", /128 KiB/);
  refused(updated((t) => (t.nonVacuity.witness.objects[0].fields.value = long)), "a field of a witness", /128 KiB/);
  // 100 for each of two objects, and for each field its name of 5, its value and 100.
  const heap = (digits: number) => endedAfter(undeclared(), (t) =>
    (t.replay.concreteOutcome.heap[1].fields.value = { type: "bigint", value: "1".repeat(digits) }));
  const most = 128 * 1024 - 2 * 100 - 2 * 105 - 1;
  accepted(heap(most));
  refused(heap(most + 1), "a heap", /128 KiB/);
});

test("a target with a record parameter has profile m3", () => {
  for (const profile of ["m1", "m2"]) {
    refused(updated((t) => {
      Object.assign(t.claim, { profile, effects: [], assumptions: assumptionsOf("src/abs.ts", t.claim.inputDomain, [], []) });
      t.obligations = t.obligations.filter((o: Obligation) => o.kind !== "frame" && o.kind !== "permission_return");
    }), `${profile} with records`, /profile/);
  }
});

test("replay.effect that a record target lacks has a reason, and a target without a record gets none", () => {
  const absentOfReplay = (receipt: Receipt) => receipt.targets[0]!.absent?.["replay.effect"];
  assert.equal(absentOfReplay(ended(update())), "no violation to report: replay is not_needed");
  assert.equal(absentOfReplay(updated((t) => rejectedAt(t, "frame"))), "no violation to report: replay is no_violation_found");
  const broke = updated((t) => {
    rejectedAt(t, "postcondition");
    Object.assign(t, {
      status: "VIOLATION", reasonCode: "POSTCONDITION_VIOLATED",
      replay: {
        status: "violation_found", witness: structuredClone(twice), clauseId: "ensures[0]", executionIdentity: identity,
        concreteOutcome: { returned: zeroValue, heap: structuredClone(twice.objects), accesses: [{ ...zeroRead }] },
      },
    });
  });
  accepted(broke);
  assert.equal(absentOfReplay(broke), "no undeclared access");
  assert.equal(absentOfReplay(ended(undeclared())), undefined);
  for (const receipt of [proved(), ended(violation()), ended(notProved())]) assert.equal(absentOfReplay(receipt), undefined);
});

test("each witness of a record target fits its parameters, also the shared object", () => {
  const witness = (edit: (w: any) => void) => updated((t) => edit(t.nonVacuity.witness));
  accepted(witness(() => {}));
  refused(witness((w) => (w.objects[0].fields = {})), "a field left out", /nonVacuity witness/);
  refused(witness((w) => (w.arguments[1].ref = "o1")), "an unknown object", /nonVacuity witness/);
  refused(updated((t) => (t.nonVacuity.witness = [zeroValue, zeroValue])), "values for records", /nonVacuity witness/);
});

// false-heap-tagged-types: the types of a and b exclude a shared object, the witness is one, and no
// assumption may exclude it.
test("a violation with one shared object keeps the assumptions of a proof, with typed-callers for records", () => {
  const shared = updated((t) => {
    rejectedAt(t, "postcondition");
    Object.assign(t, {
      status: "VIOLATION", reasonCode: "POSTCONDITION_VIOLATED",
      replay: {
        status: "violation_found", witness: structuredClone(twice), clauseId: "ensures[0]", executionIdentity: identity,
        concreteOutcome: { returned: zeroValue, heap: structuredClone(twice.objects), accesses: [{ ...zeroRead }] },
      },
    });
  });
  accepted(shared);
  const assumptions = (receipt: Receipt) => receipt.targets[0]!.claim!.assumptions;
  assert.deepEqual(assumptions(shared), assumptions(ended(update())));
  assert.equal(assumptions(shared)[0]!.text, TYPED_RECORDS);
  const scalar: any = structuredClone(shared);
  scalar.targets[0].claim.assumptions[0].text = ASSUMPTIONS[0]!.text;
  refused(scalar, "the text for targets without records", /assumptions/);
  for (const at of assumptions(shared).keys()) {
    const without: any = structuredClone(shared);
    without.targets[0].claim.assumptions.splice(at, 1);
    refused(without, `assumption ${at} removed`, /assumptions/);
  }
});

function listObligations(receipt: any): void {
  const listed = receipt.artifacts.find((of: any) => of.relativePath === "targets/0/obligations.json");
  listed.sha256 = sha(obligationsFile(receipt.targets[0].obligations, receipt.schemaVersion));
}

// Takes from a receipt of one target what version 3 added.
function toVersion2(receipt: any): void {
  receipt.schemaVersion = 2;
  delete receipt.targets[0].claim.permissionPolicy;
  delete receipt.targets[0].claim.result;
  receipt.targets[0].obligations.length = 1;
  const [obligation] = receipt.targets[0].obligations;
  delete obligation.nodeId;
  obligation.absent = { ...obligation.absent, nodeId: "the Viper program carries no node IDs yet" };
  delete receipt.confinement;
  receipt.absent = { ...receipt.absent, confinement: "no confinement report is made yet, and no confinement is claimed" };
  receipt.artifacts = receipt.artifacts.filter((of: any) => !/(map|resolved-contract)\.json$/.test(of.relativePath));
  listObligations(receipt);
}

test("a receipt of version 2 has no SOLVER_UNKNOWN", () => {
  const rejected: any = ended(notProved());
  toVersion2(rejected);
  accepted(rejected);
  const gaveUp: any = ended(gaveUpOn());
  toVersion2(gaveUp);
  refused(gaveUp, "version 2", /SOLVER_UNKNOWN/);
  const violated: any = ended(targetRows.violationAfterGivingUp!);
  toVersion2(violated);
  refused(violated, "version 2", /gaveUp/);
});

test("receipts of versions 2 through 4 are accepted, and other versions are refused", () => {
  for (const version of [2, 3] as const) {
    const receipt: any = proved();
    receipt.schemaVersion = version;
    if (version === 2) toVersion2(receipt);
    else {
      delete receipt.targets[0].claim.result;
      listObligations(receipt);
    }
    accepted(receipt);
  }
  accepted(proved());
  for (const version of [1, 5]) refused(change(proved, (r) => (r.schemaVersion = version)), `version ${version}`);
});

// R-HEAP-01: the chosen permission policy is recorded, in every claim of a version 3 receipt.
test("a claim of version 3 states the permission policy, and only that one", () => {
  refused(change(proved, (r) => delete r.targets[0].claim.permissionPolicy), "no policy", /permissionPolicy/);
  refused(change(proved, (r) => (r.targets[0].claim.permissionPolicy.returned = "none")), "another policy");
  refused(change(proved, (r) => (r.schemaVersion = 2)), "a policy in version 2", /permissionPolicy/);
});

// R-SEM-05: each obligation of a version 3 receipt has the node of the program that states it.
test("an obligation of version 3 has a node ID, and one of version 2 none", () => {
  refused(change(proved, (r) => delete r.targets[0].obligations[0].nodeId), "no node", /nodeId/);
  refused(change(proved, (r) => (r.targets[0].obligations[0].nodeId = "precondition.vpr:0")), "a node of another program");
});

// R-VIP-02: a receipt that lacks one of the new obligations, or has one too many, is refused.
test("version 3 has one well_formed for each clause, one admission and each member", () => {
  // Without sealing again, which would make the new obligations anew.
  const changed = (edit: (obligations: any[], receipt: any) => void) => {
    const receipt: any = proved();
    edit(receipt.targets[0].obligations, receipt);
    receipt.artifacts.find((of: any) => of.relativePath === "targets/0/obligations.json").sha256 =
      sha(obligationsFile(receipt.targets[0].obligations));
    return receipt;
  };
  const drop = (kind: string) => changed((list) => list.splice(list.findIndex((o) => o.kind === kind), 1));
  accepted(changed(() => {}));
  refused(drop("well_formed"), "no well_formed", /well_formed/);
  refused(drop("precondition_admission"), "no admission", /precondition_admission/);
  refused(drop("closure_member"), "no member", /closure_member/);
  refused(changed((list) => list.push({ ...list.find((o) => o.kind === "closure_member"), id: "closure_member:1" })),
    "a member too many", /closure_member/);
  refused(changed((list) => Object.assign(list.find((o) => o.kind === "precondition_admission"), { state: "UNKNOWN", diagnostic: "d" })),
    "an open admission in a PROVED target");
});

// Written by verify before the records work, without a change by hand.
test("the receipts of the stored m2 bundles are still accepted", () => {
  for (const name of ["proved", "violation"]) {
    const receipt = JSON.parse(readFileSync(new URL(`fixtures/m2-bundles/${name}/receipt.json`, import.meta.url), "utf8"));
    assert.equal(receipt.targets[0].claim.profile, "m2");
    assert.equal(validateReceipt(receipt), null, name);
  }
});

// A receipt can come from another person and be 64 MiB, and it is read without a turn of the event loop. So
// its checks look at each list a few times, not once for each entry of another list. Reads of names are
// counted, not time.
let reads = 0;
function watched<T extends object>(item: T, names: (keyof T & string)[]): T {
  const out: any = { ...item };
  for (const name of names) {
    const value = item[name];
    Object.defineProperty(out, name, { enumerable: true, get: () => (reads++, value) });
  }
  return out;
}

test("assumptionsOf looks at each field and each effect a few times", () => {
  const n = 2000;
  const names = Array.from({ length: n }, (_, i) => `f${i}`);
  const domain = [{ name: "a", type: "record" as const, fields: names.map((name) => watched({ name, type: "bigint" as const }, ["name"])) }];
  const effects = names.map((field, i) => watched({ id: `effects[${i}]`, root: "a", field, mode: "write" as const }, ["root", "field", "mode"]));
  reads = 0;
  assert.equal(assumptionsOf("src/abs.ts", domain, [], effects).filter(({ id }) => id.endsWith(".writable")).length, n);
  assert.ok(reads <= 8 * 2 * n, `${reads} reads`);
});

// An effect violation of one record with n fields, all but the last written: each list of the claim and of the
// replay is long.
function wide(n: number): Receipt {
  const names = Array.from({ length: n }, (_, i) => `f${i}`);
  const value = { type: "bigint" as const, value: "0" };
  const domain = [{ name: "a", type: "record" as const, fields: names.map((name) => ({ name, type: "bigint" as const })) }];
  const effects = names.slice(0, -1).map((field, i) => ({ id: `effects[${i}]`, root: "a", field, mode: "write" as const }));
  const witness = { arguments: [{ type: "record" as const, ref: "o0" }], objects: [{ id: "o0", fields: Object.fromEntries(names.map((name) => [name, value])) }] };
  const effect = { operation: "write" as const, object: "o0", field: names.at(-1)! };
  return endedAfter(undeclared(), (t) => {
    Object.assign(t.claim, { inputDomain: domain, effects, assumptions: assumptionsOf("src/abs.ts", domain, [], effects) });
    const [post, frame, first, , read, write] = t.obligations;
    t.obligations = [post, ...effects.map((e, i) => ({ ...first, id: `permission_return:${i}`, clauseId: e.id, silverSpan: { ...silverSpan, startLine: 3 + i, endLine: 3 + i } })), read, write];
    assert.equal(frame.kind, "frame");
    t.nonVacuity.witness = witness;
    Object.assign(t.replay, {
      witness, effect,
      concreteOutcome: {
        returned: value, heap: structuredClone(witness.objects),
        accesses: [...names.slice(0, -1).map((field) => ({ operation: "read", object: "o0", field })), effect],
      },
    });
  });
}

test("validateReceipt looks at each effect and field a few times", () => {
  const n = 600;
  const receipt: any = wide(n);
  accepted(receipt);
  const claim = receipt.targets[0].claim;
  claim.inputDomain[0].fields = claim.inputDomain[0].fields.map((field: any) => watched(field, ["name"]));
  claim.effects = claim.effects.map((effect: any) => watched(effect, ["root", "field"]));
  reads = 0;
  accepted(receipt);
  assert.ok(reads <= 60 * n, `${reads} reads`);
});

test("a record has each field name once, and a target has at most 256 record parameters", () => {
  const named = (domain: any[]) => ended(as("INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN", update, (t) => {
    t.nonVacuity = unknownWitness;
    t.claim.inputDomain = domain;
    t.claim.assumptions = assumptionsOf("src/abs.ts", domain, [], EFFECTS);
  }));
  const records = (count: number) => [cell("a"), cell("b"), ...Array.from({ length: count - 2 }, (_, i) => cell(`p${i}`))];
  accepted(named(records(256)));
  refused(named(records(257)), "257 record parameters", /256 record parameters/);
  const twice = cell("a");
  twice.fields.push(twice.fields[0]!);
  refused(named([twice, cell("b")]), "a field twice", /twice/);
});

test("the record parameters of a target have at most 4,096 fields together", () => {
  // As verify allows. reproduce reads all of them again for each recorded run.
  const named = (more: number) => ended(as("INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN", update, (t) => {
    t.nonVacuity = unknownWitness;
    const fields = Array.from({ length: more }, (_, i) => ({ name: `f${i}`, type: "bigint" }));
    t.claim.inputDomain[0].fields.push(...fields);
    t.claim.assumptions = assumptionsOf("src/abs.ts", t.claim.inputDomain, [], EFFECTS);
  }));
  accepted(named(4094));
  refused(named(4095), "4,097 fields", /more than 4096 fields of record parameters/);
});

// A target of verify has no two parameters of one name. A receipt that has them means the first one.
test("of two parameters of one name an effect means the first", () => {
  const domain = [{ name: "a", type: "bigint" as const }, cell("a"), cell("b")];
  refused(ended(as("INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN", update, (t) => {
    t.nonVacuity = unknownWitness;
    Object.assign(t.claim, { inputDomain: domain, assumptions: assumptionsOf("src/abs.ts", domain, [], EFFECTS) });
  })), "the first is no record", /names no field of a record parameter/);

  // Both write effects are of the first parameter `a`, the object o0.
  const records = [cell("a"), cell("a")];
  const effects = [{ ...EFFECTS[0]!, id: "effects[0]" }];
  refused(endedAfter(undeclared(), (t) => {
    Object.assign(t.claim, { inputDomain: records, effects, assumptions: assumptionsOf("src/abs.ts", records, [], effects) });
    t.obligations = t.obligations.filter((o: Obligation) => o.kind !== "frame" && o.id !== "permission_return:1");
    const writes = [{ ...zeroWrite }, { ...zeroWrite, object: "o1" }];
    t.replay.concreteOutcome.accesses = writes;
    t.replay.effect = writes[0];
  }), "the first writes its object", /an effect of the claim allows replay\.effect/);
});

// `a` with the field "b.c" and `a.b` with the field "c" are two places, however their names are joined.
test("a separator inside a name does not join two fields to one", () => {
  const record = (name: string, field: string) => ({ name, type: "record" as const, fields: [{ name: field, type: "bigint" as const }] });
  const domain = [record("a", "b.c"), record("a.b", "c")];
  const first = { id: "effects[0]", root: "a", field: "b.c", mode: "write" as const };
  const second = { id: "effects[1]", root: "a.b", field: "c", mode: "read" as const };
  const receipt = (assumed: (typeof first | typeof second)[]) => ended(as("INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN", update, (t) => {
    t.nonVacuity = unknownWitness;
    Object.assign(t.claim, {
      inputDomain: domain, effects: [first, second], assumptions: assumptionsOf("src/abs.ts", domain, [], assumed),
    });
  }));
  accepted(receipt([first, second]));
  refused(receipt([first, { ...second, mode: "write" }]), "a.b.c writable by the effect of the other", /assumptions/);
});

// A receipt has a reason for each field that it lacks, of which there are about 20. More are refused before
// each one is looked at.
test("the schema refuses an absent with more than 64 entries", () => {
  const schema = loadSchema("receipt", "toolchain-used");
  const problem = (n: number, at: (receipt: any) => any) => {
    const receipt: any = ended(update());
    at(receipt).absent = Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "x"]));
    return schema(receipt) ?? "";
  };
  for (const at of [(r: any) => r, (r: any) => r.targets[0], (r: any) => r.targets[0].obligations[0]]) {
    assert.doesNotMatch(problem(64, at), /more than/);
    assert.match(problem(65, at), /more than 64 items|more than 64 properties/);
  }
});

// The second barrier: no list is longer than verify can write it (design "Sizes of a receipt").
test("the schema refuses each list that is longer than verify can write", () => {
  const schema = loadSchema("receipt", "toolchain-used");
  const many = <T>(length: number, of: (i: number) => T) => Array.from({ length }, (_, i) => of(i));
  const value = { type: "bigint", value: "0" };
  const object = (i: number, fields = 1) => ({ id: `o${i}`, fields: Object.fromEntries(many(fields, (n) => [`f${n}`, value])) });
  const reference = { type: "record", ref: "o0" };
  const field = (i: number) => ({ name: `f${i}`, type: "bigint" });
  const limits: [string, number, (t: any, n: number) => void][] = [
    ["inputDomain", 65_536, (t, n) => (t.claim.inputDomain = many(n, field))],
    ["fields", 4096, (t, n) => (t.claim.inputDomain[0].fields = many(n, field))],
    ["effects", 4096, (t, n) => (t.claim.effects = many(n, () => EFFECTS[0]))],
    ["witness values", 1310, (t, n) => (t.nonVacuity.witness = many(n, () => value))],
    ["arguments", 1310, (t, n) => (t.nonVacuity.witness = { arguments: many(n, () => reference), objects: [object(0)] })],
    ["objects", 256, (t, n) => (t.nonVacuity.witness = { arguments: [reference], objects: many(n, (i) => object(i)) })],
    ["fields of an object", 1285, (t, n) => (t.nonVacuity.witness = { arguments: [reference], objects: [object(0, n)] })],
    ["heap", 256, (t, n) => (t.replay.concreteOutcome.heap = many(n, (i) => object(i)))],
    ["accesses", 2570, (t, n) => (t.replay.concreteOutcome.accesses = many(n, () => zeroRead))],
  ];
  for (const [name, most, set] of limits) {
    const problem = (n: number) => schema(endedAfter(undeclared(), (t) => set(t, n)));
    assert.doesNotMatch(problem(most) ?? "", /more than/, name);
    assert.match(problem(most + 1) ?? "", /more than/, name);
  }
});

// Written by verify at the start commit of M4, without a change by hand.
test("the receipts of the stored m3 bundles are still accepted", () => {
  for (const name of ["proved", "violation"]) {
    const receipt = JSON.parse(readFileSync(new URL(`fixtures/m3-bundles/${name}/receipt.json`, import.meta.url), "utf8"));
    assert.equal(receipt.targets[0].claim.profile, "m3");
    assert.equal(validateReceipt(receipt), null, name);
  }
});

// M4 design "Receipt": what the schema allows. validateReceipt checks more, which unit 5 adds.
const receiptSchema = loadSchema("receipt", "toolchain-used");
const fits = (receipt: unknown) => assert.equal(receiptSchema(receipt), null);
const loopSpan = { startByte: 10, endByte: 30, startLine: 2 };
const loopSource = { file: "src/abs.ts", startByte: 1, endByte: 2, startUtf16: 1, endUtf16: 2 };
const falseClause = {
  kind: "invariant", clauseId: "invariants[0].clauses[0]", span: loopSource, iteration: 1,
  state: [{ name: "i", value: zero[0] }],
};

// A target of profile m4 with a loop and a call, as the schema sees it.
function looping(): any {
  const target: any = structuredClone(notProved());
  target.claim.profile = "m4";
  target.claim.invariants = [{ id: "invariants[0]", loop: loopSpan, sourceSha256: hash, clauses: [{ id: "invariants[0].clauses[0]", text: "i <= n" }] }];
  target.claim.callees = [{ file: "src/abs.ts", symbol: "g", target: 1, contractSha256: hash }];
  return target;
}
const loopObligation = (kind: string, more: object = {}) => ({
  id: `${kind}:0`, kind, sourceSpan: loopSource, silverSpan, nodeId, state: "REJECTED", diagnostic: "d", origin: "source", sourceSha256: hash, ...more,
});
const clauseObligation = (kind: string) => loopObligation(kind, { origin: "contract", clauseId: "invariants[0].clauses[0]" });
const SOURCE_KINDS = ["loop_permission_entry", "loop_permission_kept", "loop_frame_entry", "loop_frame_kept"];
const called = (kind: string) => loopObligation(kind, { callee: kind === "call_transfer" ? { index: 0 } : { index: 0, id: "requires[0]" } });

test("the schema accepts the claim, the obligations, the trace and the identity of profile m4", () => {
  const target = looping();
  target.obligations = [
    clauseObligation("invariant_entry"), clauseObligation("invariant_kept"), ...SOURCE_KINDS.map((kind) => loopObligation(kind)),
    called("call_effect"), called("call_requires"), called("call_transfer"),
  ];
  target.replay.executionIdentity = { ...identity, files: [{ name: "a.mjs", sha256: hash }, { name: "b.mjs", sha256: hash, path: "src/b.ts" }] };
  fits(ended(target));
  for (const obligation of target.obligations) assert.equal(loadSchema("obligations")({ schemaVersion: 2, obligations: [obligation] }), null, obligation.kind);
  for (const trace of [
    { status: "nothing_found" }, { status: "not_finished" },
    { status: "clause_false", input: [zero[0]], first: falseClause },
    { status: "clause_false", input: [zero[0]], first: { kind: "call_requires", clauseId: "requires[0]", callee: 0, span: loopSource, iteration: null } },
  ]) fits(ended({ ...looping(), trace } as never));
});

test("obligations.json may say that Z3 gave up on an UNKNOWN obligation, and on no other", () => {
  const of = (state: string, schemaVersion = 4) => loadSchema("obligations")({
    schemaVersion, obligations: [{ ...loopObligation("loop_frame_kept"), state, diagnostic: "why", gaveUp: true }],
  });
  assert.equal(of("UNKNOWN"), null);
  assert.notEqual(of("REJECTED"), null);
  assert.notEqual(of("UNKNOWN", 2), null);
});

test("an obligation of a loop or a call has exactly the fields of its kind", () => {
  const bad = [
    loopObligation("invariant_entry"), { ...clauseObligation("invariant_kept"), origin: "source" },
    { ...clauseObligation("invariant_kept"), callee: { index: 0 } },
    loopObligation("loop_frame_kept", { clauseId: "effects[0]" }), loopObligation("loop_permission_entry", { callee: { index: 0 } }),
    loopObligation("call_effect"), loopObligation("call_requires", { callee: { index: 0 } }),
    loopObligation("call_transfer", { callee: { index: 0, id: "requires[0]" } }),
    loopObligation("call_transfer", { callee: { index: -1 } }),
    loopObligation("call_transfer", { callee: { index: 0, name: "g" } }),
  ];
  for (const obligation of bad) {
    assert.notEqual(loadSchema("obligations")({ schemaVersion: 2, obligations: [obligation] }), null, JSON.stringify(obligation));
    assert.notEqual(receiptSchema(ended({ ...looping(), obligations: [obligation] })), null, JSON.stringify(obligation));
  }
});

test("each new reason code ends a target with its status, and a caller that rests on a callee has no claim", () => {
  const reasons: [TargetResult["status"], string][] = [
    ["INPUT_ERROR", "MISSING_INVARIANT"], ["UNSUPPORTED", "UNSUPPORTED_CALL"], ["INPUT_ERROR", "INVALID_CALLEE"],
    ["TOOL_ERROR", "CALLEE_FAILED"], ["NOT_PROVED", "CALLEE_NOT_PROVED"], ["INCONCLUSIVE", "CALLEE_INCONCLUSIVE"],
  ];
  for (const [status, reasonCode] of reasons) {
    fits(ended(early(status, reasonCode as ReasonCode)));
    if (reasonCode === "MISSING_INVARIANT") continue;
    const claimed = { ...timeout(), status, reasonCode };
    assert.notEqual(receiptSchema({ ...proved(), status, reasonCode, targets: [claimed] }), null, `${reasonCode} with a claim`);
  }
});

test("a false clause ends a target NOT_PROVED after a rejected proof or one without a result", () => {
  const trace = { status: "clause_false", input: [zero[0]], first: falseClause };
  for (const reasonCode of ["INVARIANT_FALSE", "CALL_PRECONDITION_FALSE"]) {
    fits(ended({ ...looping(), reasonCode, trace } as never));
    fits(ended({ ...timeout(), status: "NOT_PROVED", reasonCode, trace, claim: looping().claim } as never));
    assert.notEqual(receiptSchema(ended(early("NOT_PROVED", reasonCode as ReasonCode))), null, `${reasonCode} without a proof`);
    const success = { ...looping(), reasonCode, backend: { ...looping().backend, decision: "success" }, obligations: [] };
    assert.notEqual(receiptSchema(ended(success)), null, `${reasonCode} after a success`);
  }
  assert.notEqual(receiptSchema(ended(early("NOT_PROVED", "OBLIGATION_REJECTED"))), null);
  assert.notEqual(receiptSchema(ended(early("TOOL_ERROR", "RUNNER_FAILED"))), null);
  // A trace comes after a proof.
  assert.notEqual(receiptSchema(ended({ ...early("INPUT_ERROR", "MISSING_INVARIANT"), trace: { status: "nothing_found" } } as never)), null);
  assert.notEqual(receiptSchema(ended({ ...looping(), trace: { status: "clause_false" } })), null, "a false clause without it");
});

// Two targets of profile m4: `g` in target 0 has a loop and a `requires` clause, `f` in target 1 calls it.
const CLAUSE = "invariants[0].clauses[0]";
const LOOPS = { loops: ["src/abs.ts:2 in g"], imports: false };
const digestOf = ({ inputDomain, preconditions, postconditions, effects }: any) =>
  sha(stableStringify({ inputDomain, preconditions, postconditions, effects }));
const inSource = { file: "src/abs.ts", startByte: 12, endByte: 20, startUtf16: 12, endUtf16: 20 };
const made = (kind: ObligationKind, more: object = {}) =>
  ({ id: `${kind}:0`, kind, sourceSpan: inSource, silverSpan, nodeId, state: "PROVED", origin: "source", sourceSha256: hash, ...more });

function closed(): any {
  const receipt: any = unsealed();
  const g: any = abs();
  g.target.symbol = "g";
  Object.assign(g.claim, {
    profile: "m4", features: ["control.loop", "negate", "return", "scalar.bigint", "while"], preconditions: [{ id: "requires[0]", text: "x >= 0n" }],
    invariants: [{ id: "invariants[0]", loop: { startByte: 10, endByte: 30, startLine: 2 }, sourceSha256: hash, clauses: [{ id: CLAUSE, text: "i <= x" }] }],
  });
  g.claim.assumptions = assumptionsOf("src/abs.ts", g.claim.inputDomain, g.claim.preconditions, [], LOOPS);
  g.obligations.push(...(["invariant_entry", "invariant_kept"] as const).map((kind) =>
    made(kind, { clauseId: CLAUSE, origin: "contract", sourceSpan: span })));
  const f: any = abs();
  f.target.symbol = "f";
  Object.assign(f.claim, {
    profile: "m4", features: ["call", "call.closed", "return", "scalar.bigint"],
    callees: [{ file: "src/abs.ts", symbol: "g", target: 0, contractSha256: digestOf(g.claim) }],
    assumptions: assumptionsOf("src/abs.ts", f.claim.inputDomain, [], [], LOOPS),
  });
  f.obligations.push(made("call_requires", { callee: { index: 0, id: "requires[0]" } }), made("call_transfer", { callee: { index: 0 } }));
  receipt.targets = [g, f];
  receipt.artifacts.push(...["program.vpr", "map.json", "resolved-contract.json", "obligations.json", "log.txt", "runner-result.json"].map((name) => artifact(`targets/1/${name}`)));
  return receipt;
}
const changedClosed = (edit: (receipt: any) => void) => {
  const receipt = closed();
  edit(receipt);
  return seal(receipt);
};
const broken = (why: string, edit: (g: any, f: any, receipt: any) => void, message: RegExp) =>
  refused(changedClosed((r) => edit(r.targets[0], r.targets[1], r)), why, message);
// Ends target `i` as NOT_PROVED with its first obligation of `kind` rejected, and the run with it.
function reject(receipt: any, i: number, kind: string, reasonCode = "OBLIGATION_REJECTED") {
  const target = receipt.targets[i];
  // After a failed proof no obligation counts as proved.
  for (const obligation of target.obligations) Object.assign(obligation, { state: "UNKNOWN", diagnostic: "d" });
  const rejected = target.obligations.find((o: Obligation) => o.kind === kind);
  Object.assign(rejected, { state: "REJECTED", diagnostic: "d" });
  Object.assign(target, {
    status: "NOT_PROVED", reasonCode, replay: { status: "no_violation_found" },
    backend: { ...target.backend, decision: "verification_failure" },
  });
  Object.assign(receipt, { status: "NOT_PROVED", reasonCode });
}

test("a receipt with a loop and a call is accepted", () => {
  const receipt = changedClosed(() => {});
  assert.equal(validateReceipt(receipt), null);
  const [g, f] = (receipt as any).targets;
  assert.equal(g.absent["claim.callees"], "the function has no call");
  assert.equal(f.absent["claim.invariants"], "the function has no loop");
  assert.match(f.absent.trace, /no trace ran/);
  const loops = f.claim.assumptions.find((a: any) => a.id === "loops-may-not-end");
  assert.equal(loops.text, "these loops are not proved to end, and the claim says nothing about a call that does not: src/abs.ts:2 in g");
  // A target without a loop and a call keeps its reasons.
  assert.deepEqual(Object.keys((proved() as any).targets[0].absent ?? {}).filter((key) => /invariants|callees|trace/.test(key)), []);
});

test("a caller is accepted only with its callee PROVED, with the same contract, and without a cycle", () => {
  broken("another contract", (g) => (g.claim.preconditions[0].text = "x >= 1n"), /contractSha256|assumptions/);
  broken("a forged hash", (_, f) => (f.claim.callees[0].contractSha256 = hash), /contractSha256/);
  broken("a callee that is not a target", (_, f) => (f.claim.callees[0].target = 7), /no target of this receipt/);
  broken("the caller itself", (_, f) => (f.claim.callees[0].target = 1), /no target of this receipt/);
  broken("another name", (_, f) => (f.claim.callees[0].symbol = "h"), /no target of this receipt/);
  broken("another file", (_, f) => (f.claim.callees[0].file = "src/h.ts"), /no target of this receipt|assumptions/);
  broken("a callee twice", (_, f) => f.claim.callees.push({ ...f.claim.callees[0] }), /twice|call_transfer/);
  broken("a callee that is not proved", (g, f, r) => reject(r, 0, "postcondition"), /not PROVED/);
  const run = changedClosed((r) => {
    reject(r, 0, "postcondition");
    Object.assign(r, { scope: "run", status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR" });
    for (const target of r.targets) Object.assign(target, { status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR" });
  });
  assert.equal(validateReceipt(run), null);
  // Each calls the other.
  broken("a cycle", (g, f) => {
    g.claim.features = ["call", "call.closed", "control.loop", "negate", "return", "scalar.bigint", "while"];
    g.claim.callees = [{ file: "src/abs.ts", symbol: "f", target: 1, contractSha256: digestOf(f.claim) }];
    g.claim.assumptions = f.claim.assumptions = assumptionsOf("src/abs.ts", g.claim.inputDomain, [], [], LOOPS);
    g.claim.preconditions = [];
    f.claim.callees[0].contractSha256 = digestOf(g.claim);
    f.obligations = f.obligations.filter((o: Obligation) => o.kind !== "call_requires");
    g.obligations.push(made("call_transfer", { callee: { index: 0 } }));
  }, /cycle/);
});

test("each call of a callee has an obligation for each of its effects and clauses", () => {
  const count = /call_(effect|requires|transfer)/;
  broken("no check of the clause", (_, f) => (f.obligations = f.obligations.filter((o: Obligation) => o.kind !== "call_requires")), count);
  broken("no transfer", (_, f) => (f.obligations = f.obligations.filter((o: Obligation) => !o.kind.startsWith("call"))), count);
  broken("a second transfer without its check", (_, f) =>
    f.obligations.push({ ...f.obligations.at(-1), id: "call_transfer:1", silverSpan: { ...silverSpan, startLine: 3, endLine: 3 } }), count);
  broken("another clause", (_, f) => (f.obligations[1].callee.id = "requires[1]"), count);
  broken("an effect that the callee lacks", (_, f) => (f.obligations[1] = made("call_effect", { callee: { index: 0, id: "effects[0]" } })), count);
  broken("another callee", (_, f) => (f.obligations[2].callee.index = 1), count);
  broken("call obligations without a call", (g) => g.obligations.push(made("call_transfer", { callee: { index: 0 } })), count);
  broken("the feature without the list", (g) => (g.claim.features = ["call", "control.loop", "negate", "return", "while"]), /claim.callees/);
  broken("the list without the feature", (_, f) => (f.claim.features = ["call.closed", "return"]), /claim.callees/);
});

test("each invariant clause has one obligation for the start and one for the round, and each loop one entry", () => {
  const without = (kind: string) => (g: any) => (g.obligations = g.obligations.filter((o: Obligation) => o.kind !== kind));
  broken("no start", without("invariant_entry"), /invariant clause/);
  broken("no round", without("invariant_kept"), /invariant clause/);
  broken("a round twice", (g) => g.obligations.push({ ...g.obligations[2], id: "invariant_kept:1", silverSpan: { ...silverSpan, startLine: 3, endLine: 3 } }), /invariant clause/);
  broken("an ensures clause as invariant", (g) => (g.obligations[1].clauseId = "ensures[0]"), /unknown clause/);
  broken("an unknown clause", (g) => (g.obligations[1].clauseId = "invariants[1].clauses[0]"), /unknown clause/);
  const entry = (g: any) => g.claim.invariants[0];
  const second = (g: any, loop: object) => {
    g.claim.invariants.push({ ...entry(g), id: "invariants[1]", loop, clauses: [{ id: "invariants[1].clauses[0]", text: "true" }] });
    g.obligations.splice(2, 0, made("invariant_entry", { id: "invariant_entry:1", clauseId: "invariants[1].clauses[0]", origin: "contract",
      sourceSpan: span, silverSpan: { ...silverSpan, startLine: 4, endLine: 4 } }));
    g.obligations.push(made("invariant_kept", { id: "invariant_kept:1", clauseId: "invariants[1].clauses[0]", origin: "contract",
      sourceSpan: span, silverSpan: { ...silverSpan, startLine: 4, endLine: 4 } }));
  };
  // Two loops are apart, or one is inside the other.
  for (const loop of [{ startByte: 40, endByte: 50, startLine: 4 }, { startByte: 12, endByte: 20, startLine: 3 }]) {
    const receipt = changedClosed((r) => {
      second(r.targets[0], loop);
      const list = ["src/abs.ts:2 in g", `src/abs.ts:${loop.startLine} in g`];
      for (const [i, target] of r.targets.entries()) {
        target.claim.assumptions = assumptionsOf("src/abs.ts", target.claim.inputDomain, target.claim.preconditions, [], { loops: list, imports: false });
      }
    });
    assert.equal(validateReceipt(receipt), null, JSON.stringify(loop));
  }
  broken("two entries for one loop", (g) => second(g, entry(g).loop), /loops/);
  broken("loops that cross", (g) => second(g, { startByte: 20, endByte: 40, startLine: 3 }), /loops/);
  broken("a loop outside the function", (g) => (entry(g).loop = { startByte: 60, endByte: 99, startLine: 2 }), /loop.*function/);
  broken("another source", (g) => (entry(g).sourceSha256 = "c".repeat(64)), /sourceSha256/);
  broken("the list without the feature", (g) => (g.claim.features = ["control.loop", "negate", "return"]), /claim.invariants/);
  broken("the feature without the list", (_, f) => (f.claim.features = ["call", "call.closed", "return", "while"]), /claim.invariants/);
  broken("IDs out of order", (g) => (entry(g).id = "invariants[1]"), /clause IDs/);
});

test("the assumptions of a closure with a loop or a callee in another file", () => {
  broken("the loops of a callee left out", (_, f) => (f.claim.assumptions = assumptionsOf("src/abs.ts", f.claim.inputDomain, [], [])), /assumptions/);
  const elsewhere = changedClosed((r) => {
    const [g, f] = r.targets;
    g.target.relativePath = "src/g.ts";
    f.claim.callees[0].file = "src/g.ts";
    f.claim.features = ["call", "call.closed", "import-function", "return", "scalar.bigint"];
    const list = { loops: ["src/g.ts:2 in g"], imports: false };
    g.claim.assumptions = assumptionsOf("src/g.ts", g.claim.inputDomain, g.claim.preconditions, [], list);
    f.claim.assumptions = assumptionsOf("src/abs.ts", f.claim.inputDomain, [], [], { ...list, imports: true });
    for (const obligation of g.obligations) if (obligation.clauseId === undefined) obligation.sourceSpan = { ...obligation.sourceSpan, file: "src/g.ts" };
    r.artifacts.push(artifact("source/src/g.ts.saved"));
    r.inputs.snapshotDigest = fileListDigest(["src/abs.ts", "tsconfig.json", "src/g.ts"].map((path) => ({ path, sha256: hash })));
  });
  assert.equal(validateReceipt(elsewhere), null);
  const resolution = (elsewhere as any).targets[1].claim.assumptions.find((a: any) => a.id === "module-resolution");
  assert.match(resolution.text, /^at run time each import leads to the JavaScript that the compiler writes/);
  const text = assumptionsOf("src/abs.ts", [], [], [], { loops: Array.from({ length: 103 }, (_, i) => `src/abs.ts:${i} in g`), imports: false })
    .find((a) => a.id === "loops-may-not-end")!.text;
  assert.ok(text.endsWith("src/abs.ts:99 in g and 3 more"), text.slice(-80));
});

test("a target with a loop or a call has profile m4", () => {
  for (const i of [0, 1]) broken("profile m3", (g, f) => ([g, f][i].claim.profile = "m3"), /profile m4/);
});

test("INVARIANT_FALSE and CALL_PRECONDITION_FALSE come with the clause that the trace found false", () => {
  // The bytes of the loop, and those of the call, which are the position of its obligations.
  const loopSpan = { ...inSource, startByte: 10, endByte: 30 };
  const callSpan = closed().targets[1].obligations.find((o: Obligation) => o.kind === "call_requires").sourceSpan;
  const loopClause = { kind: "invariant", clauseId: CLAUSE, span: loopSpan, iteration: 1, state: [{ name: "i", value: zero[0] }] };
  const callClause = { kind: "call_requires", clauseId: "requires[0]", callee: 0, span: callSpan, iteration: null, state: [] };
  const invariant = (edit: (t: any, r: any) => void = () => {}) => changedClosed((r) => {
    r.targets.length = 1;
    r.artifacts = r.artifacts.filter((a: any) => !a.relativePath.startsWith("targets/1/"));
    reject(r, 0, "invariant_kept", "INVARIANT_FALSE");
    r.targets[0].trace = { status: "clause_false", input: [...zero], first: structuredClone(loopClause) };
    edit(r.targets[0], r);
  });
  const precondition = (edit: (t: any) => void = () => {}) => changedClosed((r) => {
    reject(r, 1, "call_requires", "CALL_PRECONDITION_FALSE");
    r.targets[1].trace = { status: "clause_false", input: [...zero], first: structuredClone(callClause) };
    edit(r.targets[1]);
  });
  assert.equal(validateReceipt(invariant()), null);
  assert.equal(validateReceipt(precondition()), null);
  refused(invariant((t) => delete t.trace), "no trace", /trace/);
  refused(invariant((t) => (t.trace = { status: "nothing_found" })), "nothing found", /trace/);
  refused(invariant((t) => (t.trace.first = callClause)), "a call clause", /trace|callee/);
  refused(precondition((t) => (t.trace.first = loopClause)), "a loop clause", /trace|unknown clause/);
  refused(invariant((t) => (t.trace.first.clauseId = "invariants[0].clauses[1]")), "an unknown clause", /unknown clause/);
  refused(invariant((t) => (t.trace.first.clauseId = "ensures[0]")), "an ensures clause", /unknown clause/);
  refused(precondition((t) => (t.trace.first.clauseId = "requires[1]")), "an unknown requires", /unknown clause/);
  refused(precondition((t) => (t.trace.first.callee = 1)), "an unknown callee", /unknown clause/);
  refused(invariant((t) => (t.trace.first.callee = 0)), "a loop clause with a callee", /trace/);
  refused(invariant((t) => (t.trace.first.iteration = null)), "a loop without a round", /trace/);
  refused(precondition((t) => (t.trace.first.iteration = 0)), "a call with a round", /trace/);
  refused(invariant((t) => (t.trace.input = [{ type: "boolean", value: true }])), "another input", /trace/);
  refused(invariant((t) => (t.trace.first.state = [{ name: "n".repeat(130 * 1024), value: zero[0] }])), "a long state", /trace/);
  // The trace stands at the loop of the clause, or at a call that has the obligation of the clause.
  for (const span of [{ ...loopSpan, startByte: 0, endByte: 1 }, { ...loopSpan, endByte: 29 }]) {
    refused(invariant((t) => (t.trace.first.span = span)), "another place than the loop", /span/);
  }
  refused(precondition((t) => (t.trace.first.span = { ...callSpan, endByte: callSpan.endByte + 1 })), "another place than the call", /span/);
  // The clause that is false must be open in the proof.
  refused(invariant((t) => (t.obligations.find((o: Obligation) => o.kind === "invariant_kept").state = "UNSUPPORTED")
    && (t.obligations.find((o: Obligation) => o.kind === "invariant_entry").state = "UNSUPPORTED")
    && Object.assign(t.obligations[0], { state: "REJECTED" })), "a clause that no proof looked at", /neither rejected nor unknown/);
  // A proof that succeeded has no trace.
  broken("a trace beside PROVED", (g) => (g.trace = { status: "nothing_found" }), /trace/);
  refused(updated((t) => {
    t.claim.profile = "m4";
    t.trace = { status: "nothing_found" };
  }), "a trace without a loop or a call", /trace|files/);
});

// The files that replay wrote beside the target's: an imported module has the path of its source.
const WRITTEN = [{ name: "harness-worker.mjs", sha256: hash }, { name: "hooks.mjs", sha256: hash }];
const IMPORTED = [...WRITTEN, { name: "m1.mjs", sha256: hash, path: "src/g.ts" }];
// The receipt of a violation of a target without a loop and a call, with this profile and these files.
const plainWith = (profile: string, files?: object[]) => endedAfter(violation(), (t) => {
  t.claim.profile = profile;
  if (files) t.replay.executionIdentity = { ...identity, files };
});
const closedWith = (files?: object[]) => changedClosed((r) => {
  reject(r, 1, "call_requires");
  r.targets[1].replay.executionIdentity = files ? { ...identity, files } : identity;
});

test("the replay of a target with profile m4 names the files that it wrote", () => {
  assert.equal(validateReceipt(closedWith(WRITTEN)), null);
  refused(closedWith(), "m4 without files", /files/);
});

test("the replay of profile m3 names files only when the target imports some", () => {
  assert.equal(validateReceipt(plainWith("m3")), null);
  assert.equal(validateReceipt(plainWith("m3", IMPORTED)), null);
  refused(plainWith("m3", WRITTEN), "m3 with files and no imported one", /files/);
});

test("the replay of profile m1 and m2 names no other file", () => {
  for (const profile of ["m1", "m2"]) {
    assert.equal(validateReceipt(plainWith(profile)), null);
    refused(plainWith(profile, IMPORTED), `${profile} with files`, /files/);
  }
});

test("the files of an execution identity have each name once, in the order of their names", () => {
  for (const files of [[...IMPORTED].reverse(), [...IMPORTED, IMPORTED.at(-1)!]]) {
    refused(plainWith("m3", files), "m3", /sorted/);
    refused(closedWith(files), "m4", /sorted/);
  }
});

// The hash of a callee's contract is taken once, however many callers it has.
test("a callee with many callers is read for its hash once", () => {
  const reads = (callers: number) => {
    const receipt = changedClosed((r) => {
      const [, f] = r.targets;
      const files = r.artifacts.filter((a: any) => a.relativePath.startsWith("targets/1/"));
      for (let i = 2; i <= callers; i++) {
        r.targets.push({ ...structuredClone(f), target: { ...f.target, symbol: `f${i}` } });
        r.artifacts.push(...files.map((a: any) => ({ ...a, relativePath: a.relativePath.replace("targets/1/", `targets/${i}/`) })));
      }
    });
    const claim = receipt.targets[0].claim;
    const { postconditions } = claim;
    let count = 0;
    Object.defineProperty(claim, "postconditions", { enumerable: true, get: () => (count++, postconditions) });
    assert.equal(validateReceipt(receipt), null);
    return count;
  };
  assert.equal(reads(5), reads(1));
});

// Design "Replay eligibility": the added export is under the name of the target.
test("an added export names the target", () => {
  const added = (name: unknown) => endedAfter(violation(), (t) => (t.replay.executionIdentity = { ...identity, addedExport: name }));
  accepted(added(violation().target.symbol));
  refused(added("other"), "another name", /addedExport/);
  refused(added(true), "not a name", /addedExport/);
});

// R-VIP-02: each rule of the new obligations alone refuses its receipt.
test("the new obligations agree with the admission, their origin, the callees and the version", () => {
  const admission = (r: any) => r.targets[0].obligations.find((o: any) => o.kind === "precondition_admission");
  const edited = (make: () => Receipt, edit: (receipt: any) => void) => {
    const receipt: any = structuredClone(make());
    edit(receipt);
    for (const [i, target] of receipt.targets.entries()) {
      const listed = receipt.artifacts.find((of: any) => of.relativePath === `targets/${i}/obligations.json`);
      if (listed) listed.sha256 = sha(obligationsFile(target.obligations, receipt.schemaVersion));
    }
    return receipt;
  };
  const failed = () => ended(violation());
  accepted(failed());
  refused(edited(failed, (r) => Object.assign(admission(r), { state: "UNKNOWN", diagnostic: "d" })), "open", /agrees with nonVacuity/);
  refused(edited(failed, (r) => (admission(r).origin = admission(r).origin === "source" ? "contract" : "source")), "origin", /another origin/);
  refused(edited(proved, (r) => {
    r.schemaVersion = 2;
    delete r.targets[0].claim.result;
  }), "version 2", /version 2|nodeId|permissionPolicy|confinement/);
  refused(edited(proved, (r) => {
    r.schemaVersion = 2;
    delete r.targets[0].claim.permissionPolicy;
    delete r.targets[0].claim.result;
    delete r.confinement;
    r.absent.confinement = "no confinement report is made yet, and no confinement is claimed";
    for (const o of r.targets[0].obligations) {
      delete o.nodeId;
      o.absent.nodeId = "the Viper program carries no node IDs yet";
    }
  }), "a new kind", /a kind of obligation that version 2 does not have/);
  const calling = () => changedClosed(() => {}) as Receipt;
  accepted(edited(calling, () => {}));
  refused(edited(calling, (r) => {
    const list = r.targets[1].obligations;
    list.splice(list.findIndex((o: any) => o.kind === "closure_callee"), 1);
  }), "a callee without its obligation", /closure_callee/);
});

// A version 2 receipt is repeated as version 2, which reads none of this: it would be a claim that nobody checks.
test("a receipt of version 2 has none of the files and fields of version 3", () => {
  const older = (change: (receipt: any) => void = () => {}) => {
    const receipt: any = structuredClone(proved());
    const [target] = receipt.targets;
    receipt.schemaVersion = 2;
    delete target.claim.permissionPolicy;
    delete target.claim.result;
    delete receipt.confinement;
    receipt.absent.confinement = "no confinement report is made yet, and no confinement is claimed";
    target.obligations = target.obligations.filter(({ kind }: { kind: ObligationKind }) => !ADDED_KINDS.has(kind));
    for (const o of target.obligations) {
      delete o.nodeId;
      o.absent.nodeId = "the Viper program carries no node IDs yet";
    }
    receipt.artifacts = receipt.artifacts.filter((of: any) => !/map|resolved-contract|invocations/.test(of.relativePath));
    receipt.artifacts.find((of: any) => of.relativePath === "targets/0/obligations.json").sha256 = sha(obligationsFile(target.obligations, 2));
    change(receipt);
    return receipt;
  };
  accepted(older());
  for (const path of ["invocations.json", "targets/0/map.json", "targets/0/resolved-contract.json"]) {
    refused(older((r) => r.artifacts.push(artifact(path))), path, /a file that version 2 does not have/);
  }
  const later = proved() as any;
  refused(older((r) => ((r.confinement = later.confinement), delete r.absent.confinement)), "confinement", /version 2 has no/);
  refused(older((r) => (r.targets[0].claim.permissionPolicy = later.targets[0].claim.permissionPolicy)), "policy", /permissionPolicy is there exactly in versions 3 and 4/);
  refused(older((r) => {
    const [first] = r.targets[0].obligations;
    first.nodeId = later.targets[0].obligations[0].nodeId;
    delete first.absent.nodeId;
    r.artifacts.find((of: any) => of.relativePath === "targets/0/obligations.json").sha256 = sha(obligationsFile(r.targets[0].obligations, 2));
  }), "nodeId", /nodeId exactly in versions 3 and 4/);
});

// The features of a claim are those of its rules, of the types of its inputs and of the rules that its callees
// bring. A forger also adjusts the assumptions, so they are written again here for the forged claims.
function forged(edit: (g: any, f: any) => void, base: (g: any, f: any) => void = () => {}): unknown {
  return changedClosed(({ targets }: any) => {
    base(targets[0], targets[1]);
    edit(targets[0], targets[1]);
    for (const target of targets) target.claim.features.sort();
    targets[1].claim.callees[0].contractSha256 = contractDigestOf(targets[0].claim);
    const member = (at: number) => ({ file: targets[at].target.relativePath, symbol: targets[at].target.symbol, claim: targets[at].claim });
    for (const [i, { target, claim }] of targets.entries()) {
      claim.assumptions = assumptionsOf(target.relativePath, claim.inputDomain, claim.preconditions, claim.effects,
        closureOf(i, member), claim.features.includes("scalar.string"));
    }
  });
}
const adds = (claim: any, ...features: string[]) => claim.features.push(...features);
const drops = (claim: any, ...features: string[]) => (claim.features = claim.features.filter((one: string) => !features.includes(one)));
const constFunctions = (g: any, f: any) => {
  for (const { claim } of [g, f]) {
    adds(claim, "function-value", "function.value");
    claim.profile = "m5";
  }
};
const withMath = (g: any) => {
  adds(g.claim, "math-abs-number", "scalar.math", "scalar.number");
  g.claim.profile = "m5";
};
function forgery(why: string, edit: (g: any, f: any) => void, message: RegExp, base?: (g: any, f: any) => void) {
  if (base) assert.equal(validateReceipt(forged(() => {}, base)), null, `${why}: before the change`);
  refused(forged(edit, base), why, message);
}

test("a claim cannot leave out what a function value brings", () => {
  forgery("a caller without both", (_, f) => {
    drops(f.claim, "function-value", "function.value");
    f.claim.profile = "m4";
  }, /function-value/, constFunctions);
  forgery("a callee without the capability", (g) => {
    drops(g.claim, "function.value");
    g.claim.profile = "m4";
  }, /features/, constFunctions);
});

test("a claim cannot leave out the capability of one of its rules or input types", () => {
  forgery("Math", (g) => {
    drops(g.claim, "scalar.math");
    g.claim.profile = "m4";
  }, /features/, withMath);
  forgery("bigint", (g) => drops(g.claim, "scalar.bigint"), /features/);
  forgery("the loop", (g) => drops(g.claim, "control.loop"), /features/);
});

test("a claim cannot have a feature that nothing in it brings", () => {
  forgery("Math without a rule of it", (g) => {
    adds(g.claim, "scalar.math");
    g.claim.profile = "m5";
  }, /features/);
  forgery("calls without a call", (g) => adds(g.claim, "call.closed"), /features/);
  forgery("no such rule", (g) => adds(g.claim, "no-such-rule"), /no rule and no capability/);
});

test("profile m4 is only that of a target with a loop or a call", () => {
  refused(plainWith("m4", WRITTEN), "m4 without a loop or a call", /profile m4/);
});

test("the rule import-function stands with each callee in another file, and only with a callee", () => {
  forgery("an import without a callee", (g) => adds(g.claim, "import-function"), /import-function/);
  // An import can lead back to the own file, so beside a callee of it the rule is accepted.
  assert.equal(validateReceipt(forged((_, f) => adds(f.claim, "import-function"))), null);
});

test("the constant rules are those of the types of claim.constants", () => {
  const constant = (g: any) => {
    g.claim.constants = [{ name: "K", file: "src/abs.ts", value: { type: "bigint", value: "1" }, span: inSource }];
    adds(g.claim, "constant-bigint", "module.constant");
    g.claim.profile = "m5";
  };
  forgery("another type", (g) => {
    drops(g.claim, "constant-bigint");
    adds(g.claim, "constant-string", "scalar.string");
  }, /constant-/, constant);
});

test("a stored receipt of version 2 cannot gain a rule of the profile m5", () => {
  const receipt = JSON.parse(readFileSync(new URL("fixtures/m3-bundles/proved/receipt.json", import.meta.url), "utf8"));
  assert.equal(validateReceipt(receipt), null);
  const claim = receipt.targets[0].claim;
  claim.features = [...claim.features, "math-abs-number"].sort();
  assert.match(validateReceipt(receipt) ?? "accepted", /version 2/);
});

test("with a tagged value a claim may name a base type that no other field of it names", () => {
  const tagged = (g: any, f: any) => {
    drops(g.claim, "return");
    g.claim.result = { type: "string", nullable: ["null"] };
    adds(g.claim, "return-tagged", "scalar.tagged", "scalar.string");
    g.claim.profile = "m5";
    adds(f.claim, "equal-tagged", "scalar.tagged", "scalar.string");
    f.claim.profile = "m5";
  };
  assert.equal(validateReceipt(forged(() => {}, tagged)), null);
});

test("a claim has the capability of the type that each of its rules works on", () => {
  forgery("a call that gives a string", (_, f) => {
    drops(f.claim, "scalar.string");
    f.claim.profile = "m4";
  }, /capabilities/, (_, f) => {
    adds(f.claim, "call-string", "scalar.string");
    f.claim.profile = "m5";
  });
});

// g gives a string or null, and f only compares what g gives: no rule of f names a string.
const nullableString = (g: any, f: any) => {
  for (const { claim } of [g, f]) claim.profile = "m5";
  g.claim.result = { type: "string", nullable: ["null"] };
  drops(g.claim, "return");
  adds(g.claim, "return-tagged", "scalar.tagged", "scalar.string");
  adds(f.claim, "equal-tagged", "scalar.tagged", "scalar.string");
};

test("the base type of a nullable result is that of claim.result, also for a caller", () => {
  forgery("a result without its string", (g) => drops(g.claim, "scalar.string"), /capabilities/, nullableString);
  forgery("a callee's result without its string", (_, f) => drops(f.claim, "scalar.string"), /capabilities/, nullableString);
  forgery("another result type", (g) => (g.claim.result = { type: "bigint" }), /claim.result/, nullableString);
});

test("claim.result is there exactly in version 4", () => {
  refused(change(proved, (r) => delete r.targets[0].claim.result), "no result", /claim.result/);
});

// Generated by verify for this small corpus case, with tests/unit/helpers/front.ts's runner stand-in: v3 is explicit, v4 is default.
test("stored v3 and v4 receipts of the bigint-literal case are version-correct and valid", () => {
  for (const version of [3, 4] as const) {
    const path = `fixtures/receipts/t262-true-literals-bigint-v${version}.json`;
    const receipt = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
    assert.equal(receipt.schemaVersion, version);
    assert.equal(receipt.status, "PROVED");
    assert.equal(receipt.targets.length, 1);
    assert.equal(receipt.targets[0].claim.profile, "m3");
    assert.equal("result" in receipt.targets[0].claim, version === 4);
    if (version === 4) assert.deepEqual(receipt.targets[0].claim.result, { type: "boolean" });
    assert.equal(loadSchema("receipt", "toolchain-used")(receipt), null);
    assert.equal(validateReceipt(receipt), null);
    assert.doesNotMatch(JSON.stringify(receipt), /\/(?:home|tmp|var|mnt)\/|\.local\/state|claude-tmp/i);
  }
});

test('a target with an array trusts the meaning of its three semantics files', () => {
  const [trusted] = assumptionsOf('a.ts', [], [], [], { loops: [], imports: false }, false, true)
    .filter(({ id }) => id === 'trusted-tools');
  assert.ok(trusted!.text.includes('The same holds for the meaning of semantics/array.vpr, semantics/element.vpr and semantics/index.vpr, with the facts that relate array keys to numbers'), trusted!.text);
});

// An array receipt, hand-made: f reads an element of a and writes one of b.
function elements(): TargetResult {
  const domain = [{ name: "a", type: "array" as const, element: "bigint" as const }, { name: "b", type: "array" as const, element: "bigint" as const }];
  const effects = [
    { id: "effects[0]", root: "a", elements: true as const, mode: "read" as const },
    { id: "effects[1]", root: "b", elements: true as const, mode: "write" as const },
  ];
  const base = abs();
  return {
    ...base,
    claim: {
      ...base.claim!, profile: "m6", features: ["heap.array", "read-element", "return", "scalar.bigint", "scalar.number", "write-element"], inputDomain: domain,
      assumptions: assumptionsOf("src/abs.ts", domain, [], effects, { loops: [], imports: false }, false, true), effects,
    },
    obligations: [
      obligation("postcondition", 0, "ensures[0]"), obligation("frame", 0, "effects[0]"), obligation("permission_return", 0, "effects[0]"),
      obligation("read_effect", 0), obligation("write_effect", 0), obligation("index_bounds", 0), obligation("index_bounds", 1),
      obligation("element_frame", 0),
    ],
    nonVacuity: { method: "candidate", status: "witness_found", witness: {
      arguments: [{ type: "record" as const, ref: "o0" }, { type: "record" as const, ref: "o0" }],
      objects: [{ id: "o0", elements: [] }],
    }, limitReached: false },
  };
}

test("a proved array receipt is refused without the element_frame of its element type, and with more lines than its types", () => {
  accepted(ended(elements()));
  const edited = (edit: (t: any) => void) => endedAfter(elements(), edit);
  const message = /element_frame or element_return/;
  refused(edited((t) => (t.obligations = t.obligations.filter((o: Obligation) => o.kind !== "element_frame"))), "no element_frame", message);
  refused(edited((t) => t.obligations.push(obligation("element_frame", 1))), "a second element_frame of one type", message);
  // A type that no effect names has its element_return; this claim can name at most three such types.
  accepted(edited((t) => t.obligations.push(obligation("element_return", 0))));
  refused(edited((t) => t.obligations.push(...[0, 1, 2, 3].map((n) => obligation("element_return", n)))), "too many element_return", message);
  refused(updated((t) => t.obligations.push(obligation("element_return", 0))), "a target without an array", message);
});

// The literal of a function without an array parameter has a type that no effect names.
test("an array receipt without an array parameter takes its element_return", () => {
  accepted(endedAfter(elements(), (t) => {
    const domain = [{ name: "x", type: "bigint" as const }];
    Object.assign(t.claim, { features: ["heap.array", "read-element", "return", "scalar.bigint", "scalar.number"], inputDomain: domain, effects: [],
      assumptions: assumptionsOf("src/abs.ts", domain, [], [], { loops: [], imports: false }, false, true) });
    t.obligations = [obligation("postcondition", 0, "ensures[0]"), obligation("read_effect", 0), obligation("index_bounds", 0),
      obligation("element_return", 0)];
    t.nonVacuity.witness = [{ type: "bigint", value: "0" }];
  }));
});

test("an array receipt has an index_bounds for each read and write of an element", () => {
  const without = (...ids: string[]) => endedAfter(elements(), (t) => (t.obligations = t.obligations.filter((o: Obligation) => !ids.includes(o.id))));
  refused(without("index_bounds:0", "index_bounds:1"), "none", /index_bounds/);
  refused(without("index_bounds:1"), "one of two", /index_bounds/);
  // With a record too, the number is not known, but a write of an element still has one.
  refused(endedAfter(elements(), (t) => {
    t.claim.features.push("heap.record", "write-field");
    t.claim.features.sort();
    t.obligations = t.obligations.filter((o: Obligation) => o.kind !== "index_bounds");
  }), "none beside a write of a field", /index_bounds/);
});

// Guards of the arrays that nothing else holds (code-review-35-3).
test("a replay of arrays is refused when its heap or an access cannot follow, and the profile is m6", () => {
  const value = (n: string) => ({ type: "bigint" as const, value: n });
  const apart = {
    arguments: [{ type: "record" as const, ref: "o0" }, { type: "record" as const, ref: "o1" }],
    objects: [{ id: "o0", elements: [value("1")] }, { id: "o1", elements: [value("1")] }],
  };
  const violated = (edit: (heap: any[], accesses: any[]) => void) => endedAfter(elements(), (t) => {
    const heap = [{ id: "o0", length: 1, elements: { 0: value("1") } }, { id: "o1", length: 1, elements: { 0: value("2") } }];
    const accesses = [{ operation: "read", object: "o0", field: "0" }, { operation: "write", object: "o1", field: "0" }];
    edit(heap, accesses);
    for (const o of t.obligations) Object.assign(o, o.kind === "postcondition" ? { state: "REJECTED" } : { state: "UNKNOWN" }, { diagnostic: "d" });
    t.backend.decision = "verification_failure";
    Object.assign(t, {
      status: "VIOLATION", reasonCode: "POSTCONDITION_VIOLATED",
      nonVacuity: { method: "candidate", status: "witness_found", witness: structuredClone(apart), limitReached: false },
      replay: { status: "violation_found", witness: structuredClone(apart), clauseId: "ensures[0]", executionIdentity: identity,
        concreteOutcome: { returned: zeroValue, heap, accesses } },
    });
  });
  accepted(violated(() => {}));
  refused(violated((heap) => (heap[1].length = 2)), "longer without a write at the end", /heap|follow/);
  refused(violated((heap) => (heap[1].elements = {})), "an element disappeared", /heap|follow/);
  refused(violated((_, accesses) => accesses.push({ operation: "write", object: "o1", field: "length" })), "a write of length", /names no field/);
  refused(endedAfter(elements(), (t) => (t.claim.profile = "m5")), "another profile", /profile m6/);
});

test("effectObligationsFit looks at each array parameter a few times, not once for each effect on elements", () => {
  const n = 2000;
  const domain = Array.from({ length: n }, (_, i) => watched({ name: `a${i}`, type: "array" as const, element: "bigint" as const }, ["name"]));
  const effects = domain.map((_, i) => ({ id: `effects[${i}]`, root: `a${i}`, elements: true as const, mode: "write" as const }));
  reads = 0;
  effectObligationsFit([{ kind: "permission_return", clauseId: "effects[0]" }], effects, domain);
  assert.ok(reads <= 8 * n, `${reads} reads`);
});
