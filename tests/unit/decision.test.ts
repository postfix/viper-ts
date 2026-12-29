import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileListDigest, sha256 } from "../../src/hash.ts";
import type { RunnerError, RunnerRun, Outcome } from "../../src/backend/runner.ts";
import { assumptionsOf, PERMISSION_POLICY, explained, obligationsFile, validateReceipt, type NonVacuity, type ReasonCode, type Receipt, type Replay, type Status } from "../../src/evidence/receipt.ts";
import { decide, readMainProof, readPrecondition, runDecision, statusOf, type Facts, type UnjudgedObligation } from "../../src/decision.ts";
import type { HeapObject, Input } from "../../src/evidence/input.ts";
import type { ObligationKind } from "../../src/evidence/receipt.ts";
import { capabilitiesOf, inputTypes, RULE_IDS } from "../../src/frontend/capabilities.ts";
import type { Parameter } from "../../src/frontend/subset.ts";

// The features of a claim with these rules. A name that is no rule, which a case gives as one that is not
// enabled, is left out of the claim.
function featuresOf(names: readonly string[], domain: readonly Parameter[]): string[] {
  const rules = names.filter((name) => RULE_IDS.has(name));
  return [...rules, ...capabilitiesOf(rules, inputTypes(domain)).capabilities].sort();
}

const MEMBERS = ["js_bigint_div", "m_f"];
const SPAN = { file: "src/f.ts", startByte: 0, endByte: 5, startUtf16: 0, endUtf16: 5 };
const silver = (line: number) => ({ startLine: line, startColumn: 3, endLine: line, endColumn: 9 });
const POST: UnjudgedObligation = {
  id: "postcondition:0", kind: "postcondition", clauseId: "ensures[0]",
  sourceSpan: { ...SPAN, file: "contracts.json" }, silverSpan: silver(2), origin: "contract", sourceSha256: "a".repeat(64),
};
const SRC: UnjudgedObligation = {
  id: "source_division:0", kind: "source_division", sourceSpan: SPAN, silverSpan: silver(5), origin: "source", sourceSha256: "a".repeat(64),
};
const CLAUSE: UnjudgedObligation = {
  id: "contract_division:0", kind: "contract_division", clauseId: "ensures[0]",
  sourceSpan: { ...SPAN, file: "contracts.json" }, silverSpan: silver(3), origin: "contract", sourceSha256: "a".repeat(64),
};

function error(kind: string, line: number, extra: Partial<RunnerError> = {}): RunnerError {
  return {
    kind, reason: "assertion.false", member: "m_f", start: { line, column: 3 }, end: { line, column: 9 },
    message: kind, ...extra,
  };
}
const rejected = error("postcondition.violated", 2);

function run(outcome: Outcome, errors: RunnerError[] = [], checkedMembers = MEMBERS): RunnerRun {
  return {
    outcome,
    result: { schemaVersion: 1, outcome, siliconVersion: "1", options: ["--exhaleMode=1"], checkedMembers, errors, elapsedMs: 1 },
    resultBytes: null, failure: null, exitCode: 0, elapsedMs: 1, budget: 60, options: ["--exhaleMode=1"], log: Buffer.alloc(0),
  };
}
const main = (outcome: Outcome, errors?: RunnerError[], checked?: string[]) => ({ run: run(outcome, errors, checked), members: MEMBERS });
const pre = (outcome: Outcome, errors?: RunnerError[], checked: string[] = ["m_f"]) => ({ run: run(outcome, errors, checked), members: ["m_f"] });
const stopped = (outcome: Outcome) => ({ run: { ...run(outcome), result: null, failure: "stopped" }, members: MEMBERS });

const known: NonVacuity = { method: "candidate", status: "witness_found", witness: [{ type: "bigint", value: "0" }], limitReached: false };
const unknown: NonVacuity = { method: "none", status: "unknown", limitReached: true };
// The witness search found nothing, and the precondition program did not show that no input exists.
const unsettled = (): Partial<Facts> => ({ nonVacuity: unknown, precondition: pre("verification_failure", [error("assert.failed", 7)]) });
const impossible: NonVacuity = { method: "silicon", status: "impossible", limitReached: false };

const identity = { image: `docker.io/library/node@sha256:${"a".repeat(64)}`, moduleSha256: "b".repeat(64), harnessSha256: "c".repeat(64) };
const broke: Replay = {
  status: "violation_found", witness: [{ type: "bigint", value: "0" }],
  concreteOutcome: { returned: { type: "bigint", value: "0" } }, clauseId: "ensures[0]", executionIdentity: identity,
};
const divided: Replay = { ...broke, concreteOutcome: { threw: { name: "RangeError", message: "Division by zero" } }, clauseId: null };

// What the body and the clauses say that the program has to check.
const needed = ({ kind, clauseId, sourceSpan }: UnjudgedObligation) => ({ kind, ...(clauseId === undefined ? {} : { clauseId }), sourceSpan });

function facts(extra: Partial<Facts> = {}): Facts {
  return {
    method: "m_f", obligations: [POST, SRC], postconditions: ["ensures[0]"], rules: ["return"],
    enabledRules: new Set(["return", "add"]), nonVacuity: known, main: main("success"), effects: [], needed: [], calls: [], loops: [], lowered: [], invariants: [], callees: [],
    // Those of the obligations: the test of the divisions gives its own list.
    divisions: (extra.obligations ?? [POST, SRC]).filter(({ kind }) => kind.endsWith("_division")).map(needed), ...extra,
  };
}
const is = (got: { status: Status; reasonCode: ReasonCode | null }, status: Status, reasonCode: ReasonCode | null) =>
  assert.deepEqual([got.status, got.reasonCode], [status, reasonCode]);
const states = (got: { obligations: { state: string }[] }) => got.obligations.map((o) => o.state);

test("only a mapped quantified call-requires site accepts an insufficient-permission error", () => {
  const call: UnjudgedObligation = {
    id: "call_requires:0", kind: "call_requires", callee: { index: 0, id: "requires[0]" }, sourceSpan: SPAN,
    silverSpan: silver(9), origin: "contract", sourceSha256: "a".repeat(64),
  };
  const failed = error("assert.failed", 9, { reason: "insufficient.permission" });
  const site = { id: call.id, kind: "call_requires" as const, silverSpan: call.silverSpan };
  const quantified = readMainProof({ ...main("verification_failure", [failed]), quantifiedPermissionSites: [site] }, [call]);
  assert.equal(quantified.failure, null);
  assert.deepEqual(states(quantified), ["REJECTED"]);

  const plain = readMainProof(main("verification_failure", [failed]), [call]);
  assert.notEqual(plain.failure, null);
  assert.deepEqual(states(plain), ["UNKNOWN"]);
});

test("row 7: PROVED needs a complete success", () => {
  const got = decide(facts());
  is(got, "PROVED", null);
  assert.deepEqual(states(got), ["PROVED", "PROVED"]);
  assert.deepEqual(got.diagnostics, []);
  is(decide(facts({ replay: { status: "not_needed" } })), "PROVED", null);
  is(decide(facts({ obligations: [], postconditions: [] })), "PROVED", null);
});

// Silicon's text is free and can name any file of this computer.
test("a message of Silicon ends before the first absolute folder", () => {
  const crashed = (message: string) => {
    const broken = main("internal_error", [error("internal", 1, { message })]);
    return decide(facts({ main: broken })).diagnostics[0]!.message;
  };
  assert.match(crashed("Cannot run program \"/home/some one/z3\": error=2"), /Cannot run program "<path>$/);
  assert.match(crashed("see file:///home/u/x"), /see file:\/\/<path>$/);
  assert.match(crashed("a / b in src/abs.ts and ~/x"), /a \/ b in src\/abs\.ts and ~\/x$/);
});

test("row 1: a tool failure wins over every later row", () => {
  const all = { ...unsettled(), replay: broke };
  const got = decide(facts({ main: main("internal_error"), ...all }));
  is(got, "TOOL_ERROR", "RUNNER_FAILED");
  assert.deepEqual(states(got), ["UNKNOWN", "UNKNOWN"]);
  assert.match(got.diagnostics[0]!.message, /Silicon|runner/i);
  is(decide(facts({ main: stopped("internal_error") })), "TOOL_ERROR", "RUNNER_FAILED");
  is(decide(facts({ main: main("input_error"), ...all })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  is(decide(facts({ precondition: pre("internal_error"), main: undefined, nonVacuity: unknown })), "TOOL_ERROR", "RUNNER_FAILED");
});

test("a result for another program or one that cannot be assigned is inconsistent", () => {
  const bad = [
    main("success", [], ["m_f"]),
    main("success", [], []),
    main("success", [], [...MEMBERS, "m_g"]),
    main("success", [], ["js_bigint_div", "m_g"]),
    main("success", [rejected]),
    main("verification_failure", []),
    main("verification_failure", [rejected], ["m_f"]),
    main("verification_failure", [error("postcondition.violated", 9)]),
    main("verification_failure", [error("application.precondition", 2)]),
    main("verification_failure", [error("postcondition.violated", 5)]),
    main("verification_failure", [error("assert.failed", 2)]),
    main("verification_failure", [rejected, error("exceptional.error", 2)]),
    main("verification_failure", [error("postcondition.violated", 2, { start: null, end: null, member: null })]),
    main("verification_failure", [error("postcondition.violated", 2, { end: { line: 2, column: 10 } })]),
    main("verification_failure", [error("postcondition.violated", 2, { member: "m_g" })]),
    main("verification_failure", [rejected, error("postcondition.violated", 2, { member: "m_g" })]),
    stopped("success"),
    stopped("verification_failure"),
    { run: { ...run("success"), outcome: "timeout" as const }, members: MEMBERS },
    { run: run("surprise" as Outcome), members: MEMBERS },
    { run: run("success", [], []), members: [] },
  ];
  for (const [i, program] of bad.entries()) {
    const got = decide(facts({ main: program }));
    assert.deepEqual([got.status, got.reasonCode], ["TOOL_ERROR", "RESULT_INCONSISTENT"], `case ${i}`);
    assert.equal(got.diagnostics.length, 1);
  }
});

test("row 2: impossible preconditions", () => {
  const got = decide(facts({ precondition: pre("success"), nonVacuity: impossible, main: undefined }));
  is(got, "INPUT_ERROR", "VACUOUS_CONTRACT");
  assert.deepEqual(states(got), ["NOT_RUN", "NOT_RUN"]);
});

test("a contradiction about the preconditions is never PROVED", () => {
  const assertFalse = [error("assert.failed", 7)];
  for (const extra of [
    { precondition: pre("success") },
    { precondition: pre("success"), nonVacuity: impossible },
    { precondition: pre("verification_failure", assertFalse), nonVacuity: impossible, main: undefined },
    { precondition: undefined, nonVacuity: impossible, main: undefined },
    { precondition: pre("success"), nonVacuity: unknown, main: undefined },
    { precondition: pre("success"), nonVacuity: { ...impossible, method: "none" as const }, main: undefined },
    { precondition: pre("success", [], []), nonVacuity: impossible, main: undefined },
    { precondition: pre("success"), nonVacuity: impossible, main: undefined, replay: broke },
    { main: undefined },
  ]) {
    is(decide(facts(extra)), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
});

test("the known input must agree with the precondition run", () => {
  const notShown = pre("verification_failure", [error("assert.failed", 7)]);
  const silicon: NonVacuity = { ...known, method: "silicon" };
  const user: NonVacuity = { ...known, method: "user" };
  is(decide(facts({ nonVacuity: silicon, precondition: notShown })), "PROVED", null);
  is(decide(facts({ nonVacuity: user })), "PROVED", null);
  for (const extra of [
    { nonVacuity: silicon },
    ...[silicon, user, known].flatMap((nonVacuity) =>
      (["timeout", "out_of_memory"] as const).map((outcome) => ({ nonVacuity, precondition: pre(outcome) }))),
    { nonVacuity: user, precondition: notShown },
    { nonVacuity: known, precondition: notShown },
    { nonVacuity: unknown },
    { nonVacuity: { ...unknown, method: "candidate" as const }, precondition: notShown },
    { nonVacuity: { ...known, method: "odd" as "user" } },
    { rules: [] },
    // Not a list of values: no input.
    ...[null, "", false, 0].map((witness) => ({ nonVacuity: { ...known, witness: witness as never } })),
    { nonVacuity: { ...known, status: "odd" as "unknown" } },
  ] as Partial<Facts>[]) {
    // A contradiction is a tool failure also where the status would not be PROVED.
    const also = "rules" in extra ? [extra] : [extra, { ...extra, main: main("verification_failure", [rejected]) }, { ...extra, main: main("timeout") }];
    for (const each of also) is(decide(facts(each)), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
});

test("the precondition program", () => {
  assert.equal(readPrecondition(pre("success")).kind, "impossible");
  const counterexample = { v0_x: "1" };
  const failed = readPrecondition(pre("verification_failure", [error("assert.failed", 7, { counterexample }), error("application.precondition", 4)]));
  assert.deepEqual(failed, { kind: "not_shown", counterexamples: [counterexample] });
  assert.deepEqual(readPrecondition(pre("timeout")), { kind: "limit", limit: "timeout" });
  assert.deepEqual(readPrecondition(pre("out_of_memory")), { kind: "limit", limit: "out_of_memory" });
  for (const [program, reasonCode] of [
    [pre("internal_error"), "RUNNER_FAILED"],
    [pre("input_error"), "RESULT_INCONSISTENT"],
    [pre("success", [], []), "RESULT_INCONSISTENT"],
    [pre("success", [error("assert.failed", 7)]), "RESULT_INCONSISTENT"],
    [pre("verification_failure", []), "RESULT_INCONSISTENT"],
    [pre("verification_failure", [error("postcondition.violated", 7)]), "RESULT_INCONSISTENT"],
    [pre("verification_failure", [error("assert.failed", 7)], ["m_g"]), "RESULT_INCONSISTENT"],
  ] as const) {
    const got = readPrecondition(program);
    assert.equal(got.kind === "tool_error" && got.reasonCode, reasonCode);
  }
});

test("row 3: a violation found by replay", () => {
  const all = { ...unsettled(), main: main("verification_failure", [rejected]) };
  is(decide(facts({ ...all, replay: broke })), "VIOLATION", "POSTCONDITION_VIOLATED");
  is(decide(facts({ ...all, replay: divided })), "VIOLATION", "RUNTIME_ERROR");
  is(decide(facts({ main: main("timeout"), replay: broke })), "VIOLATION", "POSTCONDITION_VIOLATED");
  is(decide(facts({ main: main("out_of_memory"), replay: divided })), "VIOLATION", "RUNTIME_ERROR");
});

test("a negative exponent is a runtime error, and in a clause its check says that the clause has no value", () => {
  const negative: Replay = { ...broke, concreteOutcome: { threw: { name: "RangeError", message: "undefined must be positive" } }, clauseId: null };
  is(decide(facts({ ...unsettled(), main: main("verification_failure", [rejected]), replay: negative })), "VIOLATION", "RUNTIME_ERROR");
  const obligations = [POST, SRC, { ...CLAUSE, id: "contract_exponent:0", kind: "contract_exponent" as const }];
  const failed = main("verification_failure", [error("application.precondition", 3)]);
  is(decide(facts({ obligations, main: failed })), "NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED");
});

test("a returned number that breaks a clause is a violation", () => {
  const nan = { type: "number", value: "7ff8000000000000" } as const;
  const replay: Replay = { ...broke, witness: [nan], concreteOutcome: { returned: nan } };
  const failed = main("verification_failure", [rejected]);
  is(decide(facts({ main: failed, replay })), "VIOLATION", "POSTCONDITION_VIOLATED");
  is(decide(facts({ main: main("timeout"), replay })), "VIOLATION", "POSTCONDITION_VIOLATED");
});

test("an incomplete or contradictory violation is inconsistent", () => {
  const failed = main("verification_failure", [rejected]);
  for (const replay of [
    { ...broke, witness: undefined },
    { ...broke, concreteOutcome: undefined },
    { ...broke, executionIdentity: undefined },
    { ...broke, clauseId: undefined },
    { ...broke, clauseId: null },
    { ...broke, clauseId: "ensures[7]" },
    { ...divided, clauseId: "ensures[0]" },
    // Node's own limits and other errors are failed inputs, not violations.
    { ...divided, concreteOutcome: { threw: { name: "RangeError", message: "Maximum BigInt size exceeded" } } },
    { ...divided, concreteOutcome: { threw: { name: "TypeError", message: "Division by zero" } } },
    { ...divided, concreteOutcome: { threw: { name: "RangeError", message: "Division by zero " } } },
    { ...divided, concreteOutcome: { threw: { name: "RangeError", message: "Division by zero" }, returned: { type: "bigint", value: "0" } } as never },
    { ...broke, concreteOutcome: { returned: { type: "other" } } as never },
    { ...broke, concreteOutcome: { returned: undefined } as never },
    { ...broke, concreteOutcome: {} as never },
  ]) {
    is(decide(facts({ main: failed, replay })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
  is(decide(facts({ replay: broke })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  for (const status of ["no_violation_found", "unavailable", "failed"] as const) {
    is(decide(facts({ replay: { status } })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
});

test("row 4: rejected obligations", () => {
  const got = decide(facts({ main: main("verification_failure", [rejected, rejected]), ...unsettled() }));
  is(got, "NOT_PROVED", "OBLIGATION_REJECTED");
  assert.deepEqual(states(got), ["REJECTED", "UNKNOWN"]);
  is(decide(facts({ main: main("verification_failure", [error("application.precondition", 5)]) })), "NOT_PROVED", "OBLIGATION_REJECTED");
  const obligations = [POST, SRC, CLAUSE];
  const division = [error("application.precondition", 3)];
  is(decide(facts({ obligations, main: main("verification_failure", division) })), "NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED");
  is(decide(facts({ obligations, main: main("verification_failure", [...division, rejected]) })), "NOT_PROVED", "OBLIGATION_REJECTED");
  for (const status of ["no_violation_found", "unavailable", "failed"] as const) {
    is(decide(facts({ main: main("verification_failure", [rejected]), replay: { status } })), "NOT_PROVED", "OBLIGATION_REJECTED");
  }
});

test("a quantified invariant permission failure keeps the paired well-formedness classification", () => {
  const invariant: UnjudgedObligation = {
    id: "invariant_entry:0", kind: "invariant_entry", clauseId: "invariants[0].clauses[0]",
    sourceSpan: SPAN, silverSpan: silver(9), origin: "contract", sourceSha256: "a".repeat(64),
  };
  const wellFormed: UnjudgedObligation = {
    id: "well_formed:0", kind: "well_formed", clauseId: invariant.clauseId,
    sourceSpan: SPAN, silverSpan: silver(9), origin: "contract", sourceSha256: "a".repeat(64),
  };
  const permission = error("invariant.not.established", 9, { reason: "insufficient.permission" });
  const undefinedRead = error("not.wellformed", 9, { reason: "insufficient.permission" });
  const permissionSite = { id: invariant.id, kind: "invariant_entry" as const, silverSpan: invariant.silverSpan };
  const got = decide(facts({
    obligations: [POST, SRC, invariant, wellFormed],
    main: { ...main("verification_failure", [permission, undefinedRead]), quantifiedPermissionSites: [permissionSite] },
  }));
  is(got, "NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED");
  assert.deepEqual(got.obligations.filter(({ kind }) => kind === "invariant_entry" || kind === "well_formed")
    .map(({ kind, state }) => [kind, state]), [["invariant_entry", "UNKNOWN"], ["well_formed", "REJECTED"]]);

  const unrelated: UnjudgedObligation = {
    ...invariant, id: "invariant_kept:0", kind: "invariant_kept", silverSpan: silver(10),
  };
  const mixed = decide(facts({
    obligations: [POST, SRC, invariant, wellFormed, unrelated],
    main: { ...main("verification_failure", [permission, undefinedRead,
      error("invariant.not.preserved", 10, { reason: "assertion.false" })]), quantifiedPermissionSites: [permissionSite] },
  }));
  is(mixed, "NOT_PROVED", "OBLIGATION_REJECTED");
});

// M1 design "How a status is chosen": the two reasons with which Z3 says that it stopped looking.
const gaveUp = (reasonUnknown: string) => ({ ...rejected, reasonUnknown });
const proofOf = (errors: RunnerError[], extra: Partial<Facts> = {}) =>
  decide(facts({ main: main("verification_failure", errors), ...extra }));

test("row 4a: an obligation that Z3 gave up on is UNKNOWN and the target INCONCLUSIVE", () => {
  for (const reason of ["(incomplete (theory arithmetic))", "canceled"]) {
    const got = proofOf([gaveUp(reason)], unsettled());
    is(got, "INCONCLUSIVE", "SOLVER_UNKNOWN");
    assert.deepEqual(states(got), ["UNKNOWN", "UNKNOWN"]);
    assert.deepEqual(got.obligations.map(({ gaveUp }) => gaveUp), [true, undefined]);
    assert.match(got.diagnostics[0]!.message, /Z3 gave up/);
    assert.equal(got.diagnostics[0]!.span, got.obligations[0]!.sourceSpan);
    assert.equal(readMainProof(main("verification_failure", [gaveUp(reason)]), [POST]).replayDue, true);
  }
  // One failed check of the obligation with another reason, or with none, keeps it rejected.
  for (const other of [gaveUp("(incomplete quantifiers)"), rejected, gaveUp("unheard of")]) {
    for (const errors of [[other], [gaveUp("canceled"), other], [other, gaveUp("canceled")]]) {
      const got = proofOf(errors);
      is(got, "NOT_PROVED", "OBLIGATION_REJECTED");
      assert.equal(states(got)[0], "REJECTED");
      assert.equal(got.obligations[0]!.gaveUp, undefined);
    }
  }
});

test("row 4: a rejected obligation decides beside one that Z3 gave up on", () => {
  const obligations = [POST, SRC, CLAUSE];
  const division = [{ ...error("application.precondition", 3), reasonUnknown: "canceled" }];
  is(proofOf(division, { obligations }), "INCONCLUSIVE", "SOLVER_UNKNOWN");
  is(proofOf([...division, rejected], { obligations }), "NOT_PROVED", "OBLIGATION_REJECTED");
  is(proofOf([error("application.precondition", 3), gaveUp("canceled")], { obligations }), "NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED");
  // A run that shows the failure is stronger than what Z3 could not decide.
  is(proofOf([gaveUp("canceled")], { replay: broke }), "VIOLATION", "POSTCONDITION_VIOLATED");
});

// A bundle of version 2 repeats as the run that made it judged it.
test("a receipt of version 2 has no UNKNOWN for a check that Z3 gave up on", () => {
  const got = proofOf([gaveUp("canceled")], { receiptVersion: 2 });
  is(got, "NOT_PROVED", "OBLIGATION_REJECTED");
  assert.equal(states(got)[0], "REJECTED");
});

test("row 5: the proof ran out of time or memory", () => {
  const got = decide(facts({ main: main("timeout", [error("timeout", 1, { start: null, end: null, member: null })]), ...unsettled() }));
  is(got, "INCONCLUSIVE", "TIMEOUT");
  assert.deepEqual(states(got), ["UNKNOWN", "UNKNOWN"]);
  is(decide(facts({ main: stopped("timeout"), replay: { status: "failed" } })), "INCONCLUSIVE", "TIMEOUT");
  is(decide(facts({ main: stopped("out_of_memory") })), "INCONCLUSIVE", "OUT_OF_MEMORY");
});

test("a proof that ran out of time shows no member as checked that Silicon did not report", () => {
  const members = MEMBERS.map((_, n): UnjudgedObligation => ({
    id: `closure_member:${n}`, kind: "closure_member", sourceSpan: SPAN, origin: "source", sourceSha256: "0".repeat(64), silverSpan: silver(10 + n),
  } as UnjudgedObligation));
  const got = decide(facts({ obligations: [POST, SRC, ...members], main: main("timeout", [], ["js_bigint_div"]), ...unsettled(),
    added: members.map(needed) } as Partial<Facts>));
  assert.deepEqual(got.obligations.filter(({ kind }) => kind === "closure_member").map(({ id, state }) => [id, state]),
    [["closure_member:0", "PROVED"], ["closure_member:1", "UNKNOWN"]]);
});

test("row 6: no input is known", () => {
  is(decide(facts(unsettled())), "INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN");
  is(decide(facts({ precondition: pre("out_of_memory"), nonVacuity: unknown })), "INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN");
  is(decide(facts({ precondition: pre("timeout"), nonVacuity: unknown })), "INCONCLUSIVE", "PRECONDITION_INHABITATION_UNKNOWN");
});

test("row 8: anything else", () => {
  for (const extra of [
    { nonVacuity: { ...known, witness: undefined } },
    { nonVacuity: { ...known, method: "none" as const } },
    { nonVacuity: { ...unknown, status: "odd" as "unknown" } },
    { rules: ["return", "power"] },
    { enabledRules: new Set<string>() },
    { obligations: [SRC] },
    { obligations: [POST, POST] },
    { postconditions: ["ensures[0]", "ensures[1]"] },
    { postconditions: [] },
    { method: "m_g" },
  ]) {
    is(decide(facts(extra)), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
});

test("what verify.ts needs before replay", () => {
  const first = { v0_x: "1" };
  const second = { v0_x: "2" };
  const got = readMainProof(main("verification_failure", [
    error("postcondition.violated", 2, { counterexample: first }), error("application.precondition", 5, { counterexample: second }),
  ]), [POST, SRC]);
  assert.equal(got.failure, null);
  assert.equal(got.replayDue, true);
  assert.deepEqual(got.counterexamples, [first, second]);
  assert.equal(readMainProof(stopped("timeout"), []).replayDue, true);
  assert.equal(readMainProof(stopped("out_of_memory"), []).replayDue, true);
  assert.equal(readMainProof(main("success"), []).replayDue, false);
  assert.equal(readMainProof(main("verification_failure", [rejected], []), [POST]).replayDue, false);
});

test("every reason code has the status that the receipt schema gives it", () => {
  const schema = JSON.parse(readFileSync(new URL("../../schemas/receipt.schema.json", import.meta.url), "utf8"));
  let count = 0;
  for (const { properties } of schema.definitions.outcome.anyOf) {
    const codes: (ReasonCode | null)[] = properties.reasonCode.enum ?? [properties.reasonCode.const];
    for (const code of codes) {
      assert.equal(statusOf(code), properties.status.const, String(code));
      count += 1;
    }
  }
  assert.equal(count, 48);
});

test("the run's status comes from the first target with the highest exit code", () => {
  const of = (...codes: (ReasonCode | null)[]) => runDecision(codes.map((reasonCode) => ({ status: statusOf(reasonCode), reasonCode })));
  is(of(null, null), "PROVED", null);
  is(of(null, "OBLIGATION_REJECTED", "POSTCONDITION_VIOLATED"), "NOT_PROVED", "OBLIGATION_REJECTED");
  is(of("OBLIGATION_REJECTED", "UNSUPPORTED_SYNTAX", "TIMEOUT"), "UNSUPPORTED", "UNSUPPORTED_SYNTAX");
  is(of("VACUOUS_CONTRACT", "RUNNER_FAILED", "RESULT_INCONSISTENT"), "TOOL_ERROR", "RUNNER_FAILED");
  is(of(), "TOOL_ERROR", "INTERNAL_ERROR");
});

// receipt.ts is the second reader of the same rules: what decide() says must fit its receipt. The receipt is
// complete, so that the schema and then the rules in receipt.ts both run for every decision.
test("every decision can be written to a receipt", () => {
  const sha = "a".repeat(64);
  const tool = { version: "1.0", sha256: sha };
  const commit = "b".repeat(40);
  const failed = main("verification_failure", [rejected]);
  const due: Replay = { status: "no_violation_found" };
  const exited = (program: { run: RunnerRun; members: string[] }, exitCode: number) =>
    ({ ...program, run: { ...program.run, exitCode } });
  const silicon: NonVacuity = { ...known, method: "silicon" };
  const notShown = pre("verification_failure", [error("assert.failed", 7)]);
  const cases: Partial<Facts>[] = [
    {}, { nonVacuity: { ...known, method: "user" } }, { nonVacuity: silicon, precondition: notShown },
    { main: exited(main("success"), 3) }, { main: exited(failed, 3), replay: due },
    { precondition: exited(pre("success"), 3), nonVacuity: unknown, main: undefined },
    { main: failed, replay: due }, { main: failed, replay: broke }, { main: failed, replay: divided },
    { main: failed, replay: { status: "unavailable" } }, { main: main("timeout"), replay: due },
    { main: stopped("out_of_memory"), replay: { status: "failed" } }, unsettled(), { main: main("internal_error") },
    { main: main("success", [], ["m_f"]) }, { precondition: pre("success"), nonVacuity: impossible, main: undefined },
    { precondition: pre("internal_error"), nonVacuity: unknown, main: undefined },
    { main: failed, obligations: [POST, CLAUSE], replay: { status: "failed" } },
    { main: main("verification_failure", [error("application.precondition", 3)]), obligations: [POST, CLAUSE], replay: due },
  ];
  const paths = ["contracts.json", "toolchain.json", "witnesses.json", "links.json", "source/src/f.ts.saved", "source/tsconfig.json.saved",
    ...["program.vpr", "map.json", "resolved-contract.json", "obligations.json", "log.txt", "runner-result.json", "precondition.vpr", "precondition-result.json",
      "precondition-log.txt"].map((name) => `targets/0/${name}`)];
  const artifacts = paths.map((relativePath): Receipt["artifacts"][number] =>
    ({ relativePath, sha256: sha, sizeBytes: 1, mediaType: relativePath.endsWith(".json") ? "application/json" : "text/plain" }));
  // A record target: a has a write effect, b a read effect, and they are two objects.
  const apart: Input = {
    arguments: [{ type: "record", ref: "o0" }, { type: "record", ref: "o1" }],
    objects: ["o0", "o1"].map((id) => ({ id, fields: { value: { type: "bigint", value: "0" } } })),
  };
  const domain = ["a", "b"].map((name) => ({ name, type: "record" as const, fields: [{ name: "value", type: "bigint" as const }] }));
  const toSecond = { ...write, object: "o1" };
  const record: Partial<Facts> = {
    nonVacuity: { ...known, witness: apart }, obligations: Object.values(OWN), effects: [...EFFECTS], needed: ACCESSES,
  };
  const unwritten = main("verification_failure", [rejecting(OWN.write)]);
  cases.push(record, { ...record, main: unwritten, replay: due }, {
    ...record, main: unwritten,
    replay: {
      ...undeclared, witness: apart, effect: toSecond,
      concreteOutcome: { returned: { type: "bigint", value: "0" }, heap: apart.objects as HeapObject[], accesses: [toSecond] },
    },
  });
  cases.push({ main: main("verification_failure", [gaveUp("canceled")]), replay: due },
    { main: main("verification_failure", [gaveUp("canceled")]), replay: broke });
  const reached = new Set<ReasonCode | null>();
  for (const [i, extra] of cases.entries()) {
    const given = facts(extra);
    const claimed = given.effects;
    const inputDomain = claimed.length > 0 ? domain : [{ name: "x", type: "bigint" as const }];
    const mapped = given.obligations.map((one) => ({ ...one, nodeId: "program.vpr:0" }));
    const contract = { sourceSpan: { ...SPAN, file: "contracts.json" }, origin: "contract" as const, sourceSha256: sha };
    const source = { sourceSpan: SPAN, origin: "source" as const, sourceSha256: sha };
    const added: UnjudgedObligation[] = [
      { id: "well_formed:0", kind: "well_formed", clauseId: "ensures[0]", ...contract, silverSpan: silver(100), nodeId: "program.vpr:0" },
      { id: "precondition_admission:0", kind: "precondition_admission", ...source, silverSpan: silver(101), nodeId: "program.vpr:0" },
      ...(given.main?.members ?? ["m_f"]).map((_, n): UnjudgedObligation =>
        ({ id: `closure_member:${n}`, kind: "closure_member", ...source, silverSpan: silver(102 + n), nodeId: "program.vpr:0" })),
    ];
    const { status, reasonCode, obligations, diagnostics } = decide({ ...given, obligations: [...mapped, ...added],
      added: added.map(({ kind, clauseId, sourceSpan }) => ({ kind, ...(clauseId !== undefined && { clauseId }), sourceSpan })) });
    const receipt: Receipt = {
      schemaVersion: 4, requestId: "00000000-0000-4000-8000-000000000000", status, reasonCode, diagnostics: [], scope: "targets",
      confinement: { mode: "confined", mechanism: "the launcher" },
      inputs: {
        snapshotDigest: fileListDigest([{ path: "src/f.ts", sha256: sha }, { path: "tsconfig.json", sha256: sha }]),
        contractDigest: sha, effectiveConfigDigest: sha, dependencyDigests: [], projectPath: ".", projectFile: "tsconfig.json", externalRoots: [],
      },
      options: { timeoutMs: 60_000 },
      toolchain: {
        frontend: "0.1.0", parser: tool, compiler: tool, node: tool, jvm: tool, runner: tool, z3: tool, silicon: commit, silver: commit,
        replayImage: identity.image, semanticsDigest: sha,
      },
      artifacts,
      targets: [{
        target: { relativePath: "src/f.ts", symbol: "f", sourceSha256: sha, utf16Span: { start: 0, end: 1 }, byteSpan: { start: 0, end: 1 } },
        status, reasonCode, diagnostics, obligations,
        claim: {
          kind: "functional", permissionPolicy: PERMISSION_POLICY, profile: "m3", result: { type: "bigint" }, features: featuresOf(claimed.length > 0 ? ["read-field", "return", "write-field"] : given.rules, inputDomain), inputDomain,
          assumptions: assumptionsOf("src/f.ts", inputDomain, [], claimed), conditionalOn: "external-callers",
          preconditions: [], postconditions: [{ id: "ensures[0]", text: "result >= 0n" }], effects: claimed,
        },
        nonVacuity: given.nonVacuity,
        ...(given.main && {
          backend: {
            selectedMembers: given.main.members, observedMembers: given.main.run.result?.checkedMembers ?? [],
            decision: given.main.run.outcome, exitCode: given.main.run.exitCode, elapsedMs: 1, budget: 60, logDigests: [sha],
            options: ["--exhaleMode=1"],
          },
          replay: given.replay ?? { status: "not_needed" },
        }),
      }],
    };
    for (const listed of receipt.artifacts) {
      if (listed.relativePath === "targets/0/obligations.json") listed.sha256 = sha256(obligationsFile(obligations));
    }
    assert.equal(validateReceipt(explained(receipt)), null, `case ${i} ${status} ${reasonCode}`);
    if (given.replay === broke) {
      const tagged = structuredClone(explained(receipt));
      const target = tagged.targets[0]!;
      const claim = target.claim!;
      claim.profile = "m5";
      claim.result = { type: "number", nullable: ["null", "undefined"] };
      claim.features = [...new Set([
        ...featuresOf(["return-tagged"], claim.inputDomain), ...capabilitiesOf([], ["number?" as never]).capabilities,
      ])].sort();
      claim.postconditions[0]!.text = "result === 1";
      target.replay!.concreteOutcome = { returned: { type: "number", value: "0000000000000000" } };
      for (const returned of [
        { type: "number", value: "0000000000000000" }, { type: "null" }, { type: "undefined" },
      ] as const) {
        const allowed = structuredClone(tagged);
        allowed.targets[0]!.replay!.concreteOutcome = { returned };
        assert.equal(validateReceipt(allowed), null, `allowed ${returned.type} replay result`);
      }
      const mismatched = structuredClone(tagged);
      mismatched.targets[0]!.replay!.concreteOutcome = { returned: { type: "bigint", value: "0" } };
      assert.equal(validateReceipt(mismatched), "targets/0: replay's returned value fits claim.result");

      const missingRule = structuredClone(tagged);
      missingRule.targets[0]!.claim!.features = claim.features.filter((feature) => feature !== "return-tagged");
      assert.equal(validateReceipt(missingRule), "targets/0: the rules of return in features are not that of claim.result");
      const conflictingRule = structuredClone(tagged);
      conflictingRule.targets[0]!.claim!.features = claim.features.map((feature) => feature === "return-tagged" ? "return-number" : feature).sort();
      assert.equal(validateReceipt(conflictingRule), "targets/0: the rules of return in features are not that of claim.result");

      const legacy = structuredClone(tagged);
      legacy.schemaVersion = 3;
      delete legacy.targets[0]!.claim!.result;
      legacy.artifacts.find(({ relativePath }) => relativePath === "targets/0/obligations.json")!.sha256 =
        sha256(obligationsFile(legacy.targets[0]!.obligations, 3));
      assert.equal(validateReceipt(explained(legacy)), null, "version 3 keeps its existing return-rule policy");
    }
    reached.add(reasonCode);
  }
  // Every reason that decide() gives.
  assert.deepEqual(reached, new Set<ReasonCode | null>([
    null, "RUNTIME_ERROR", "POSTCONDITION_VIOLATED", "EFFECT_VIOLATED", "CONTRACT_NOT_WELL_DEFINED", "OBLIGATION_REJECTED", "TIMEOUT", "SOLVER_UNKNOWN",
    "OUT_OF_MEMORY", "PRECONDITION_INHABITATION_UNKNOWN", "VACUOUS_CONTRACT", "RUNNER_FAILED", "RESULT_INCONSISTENT",
  ]));
});

// 1-4: each part of the position counts, and every obligation at it is rejected.
test("an error must have the whole position of an obligation", () => {
  const off = (part: Partial<RunnerError>) => main("verification_failure", [error("postcondition.violated", 2, part)]);
  for (const part of [
    { start: { line: 1, column: 3 } }, { start: { line: 2, column: 4 } }, { end: { line: 3, column: 9 } },
  ]) {
    is(decide(facts({ main: off(part) })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
  is(decide(facts({ main: off({ member: null }) })), "NOT_PROVED", "OBLIGATION_REJECTED");
  const twice = [POST, { ...POST, id: "postcondition:1", clauseId: "ensures[1]" }];
  assert.deepEqual(states(readMainProof(off({}), twice)), ["REJECTED", "REJECTED"]);
  // Two divisions on one line.
  const beside = { ...SRC, id: "source_division:1", silverSpan: { startLine: 5, startColumn: 12, endLine: 5, endColumn: 20 } };
  const got = readMainProof(main("verification_failure", [error("application.precondition", 5)]), [SRC, beside]);
  assert.deepEqual(states(got), ["REJECTED", "UNKNOWN"]);
});

test("a precondition program without members says nothing", () => {
  const got = readPrecondition({ run: run("success", [], []), members: [] });
  assert.equal(got.kind, "tool_error");
});

test("only an insufficient-permission error inside a mapped quantified requires defers to the main proof", () => {
  const quantifiedRequires = [{
    member: "m_f",
    silverSpan: { startLine: 10, startColumn: 3, endLine: 10, endColumn: 50 },
  }];
  const notWellFormed = (extra: Partial<RunnerError> = {}) => error("not.wellformed", 10, {
    reason: "insufficient.permission", start: { line: 10, column: 15 }, end: { line: 10, column: 28 }, ...extra,
  });
  const read = (errors: RunnerError[]) => readPrecondition({
    ...pre("verification_failure", errors), preconditionClauses: quantifiedRequires,
  });

  assert.equal(read([notWellFormed()]).kind, "not_shown");
  for (const wrong of [
    notWellFormed({ member: "m_other" }),
    notWellFormed({ start: { line: 10, column: 2 } }),
    notWellFormed({ reason: "assertion.false" }),
    error("assignment.failed", 10, { reason: "insufficient.permission" }),
  ]) {
    assert.equal(read([wrong]).kind, "tool_error");
  }
  assert.equal(read([notWellFormed(), error("assignment.failed", 20)]).kind, "tool_error");
});

test("a run target whose status does not fit its reason code is an internal error", () => {
  const proved = { status: "PROVED" as const, reasonCode: null };
  for (const target of [
    { status: "odd" as Status, reasonCode: null },
    { status: "PROVED" as const, reasonCode: "TIMEOUT" as const },
    { status: "TOOL_ERROR" as const, reasonCode: null },
    { status: undefined as unknown as Status, reasonCode: "odd" as ReasonCode },
    { status: "odd" as Status, reasonCode: "odd" as ReasonCode },
  ]) {
    is(runDecision([proved, target]), "TOOL_ERROR", "INTERNAL_ERROR");
    is(runDecision([target]), "TOOL_ERROR", "INTERNAL_ERROR");
  }
});

// Java can run out of memory after the result file is written. The receipt allows PROVED with exit code 0 only.
test("a success from a runner that did not end with exit code 0 is inconsistent", () => {
  const ended = (program: { run: RunnerRun; members: string[] }, exitCode: number | null) =>
    ({ ...program, run: { ...program.run, exitCode } });
  for (const exitCode of [3, 1, null]) {
    is(decide(facts({ main: ended(main("success"), exitCode) })), "TOOL_ERROR", "RESULT_INCONSISTENT");
    assert.equal(readPrecondition(ended(pre("success"), exitCode)).kind, "tool_error");
  }
  // Exit code 3 takes nothing from a result that claims no proof.
  is(decide(facts({ main: ended(main("verification_failure", [rejected]), 3) })), "NOT_PROVED", "OBLIGATION_REJECTED");
});

// Records. The obligations, proofs and replay results are hand-made, in the shared types.
const shared: Input = {
  arguments: [{ type: "record", ref: "o0" }, { type: "record", ref: "o0" }],
  objects: [{ id: "o0", fields: { value: { type: "bigint", value: "0" } } }],
};
const sharedKnown: NonVacuity = { ...known, witness: shared };

test("a known input of a record target is the object form", () => {
  is(decide(facts({ nonVacuity: sharedKnown })), "PROVED", null);
  for (const witness of [{}, { arguments: [] }, { objects: [] }, { arguments: 0, objects: 0 }]) {
    is(decide(facts({ nonVacuity: { ...known, witness: witness as never } })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
});

const write = { operation: "write", object: "o0", field: "value" } as const;
const undeclared: Replay = {
  status: "violation_found", witness: shared, clauseId: null, effect: write, executionIdentity: identity,
  concreteOutcome: { returned: { type: "bigint", value: "0" }, heap: shared.objects as HeapObject[], accesses: [write] },
};
const recordFailed = (replay: Replay) =>
  decide(facts({ nonVacuity: sharedKnown, main: main("verification_failure", [rejected]), replay }));

test("row 3: an access that no effect allows is EFFECT_VIOLATED", () => {
  is(recordFailed(undeclared), "VIOLATION", "EFFECT_VIOLATED");
  is(decide(facts({ nonVacuity: sharedKnown, main: main("timeout"), replay: undeclared })), "VIOLATION", "EFFECT_VIOLATED");
  // The other violations of a record target have the heap and the accesses beside the result.
  const { effect: _, ...plain } = undeclared;
  is(recordFailed({ ...plain, clauseId: "ensures[0]" }), "VIOLATION", "POSTCONDITION_VIOLATED");
  const threw = { threw: { name: "RangeError", message: "Division by zero" }, heap: shared.objects as HeapObject[], accesses: [write] };
  is(recordFailed({ ...plain, concreteOutcome: threw }), "VIOLATION", "RUNTIME_ERROR");
  for (const replay of [
    { ...undeclared, clauseId: "ensures[0]" },
    { ...undeclared, clauseId: undefined },
    { ...undeclared, concreteOutcome: threw },
    { ...undeclared, concreteOutcome: { returned: { type: "bigint" as const, value: "0" } } },
    { ...undeclared, concreteOutcome: { returned: { type: "bigint" as const, value: "0" }, accesses: [write] } },
    { ...undeclared, concreteOutcome: { returned: { type: "other" } as never, heap: shared.objects as HeapObject[], accesses: [write] } },
    { ...undeclared, concreteOutcome: { returned: { type: "bigint" as const, value: "0" }, heap: shared.objects as HeapObject[], needed: [] } },
    { ...undeclared, effect: { ...write, operation: "read" as const } },
  ]) {
    is(recordFailed(replay), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
  is(decide(facts({ nonVacuity: sharedKnown, replay: undeclared })), "TOOL_ERROR", "RESULT_INCONSISTENT");
});

// The obligations of the effects. Which error of Silicon rejects a kind is for obligations.ts to say, so the
// tests ask it: they hold whatever it answers.
const EFFECTS = [
  { id: "effects[0]", root: "a", field: "value", mode: "write" },
  { id: "effects[1]", root: "b", field: "value", mode: "read" },
] as const;
const obligation = (kind: ObligationKind, n: number, line: number, clauseId?: string): UnjudgedObligation => ({
  ...(clauseId === undefined ? SRC : { ...POST, clauseId }), id: `${kind}:${n}`, kind, silverSpan: silver(line),
});
const OWN = {
  post: POST,
  frame: obligation("frame", 0, 10, "effects[1]"),
  first: obligation("permission_return", 0, 11, "effects[0]"),
  second: obligation("permission_return", 1, 12, "effects[1]"),
  read: obligation("read_effect", 0, 13),
  write: obligation("write_effect", 0, 14),
};
// What analysis.ts finds in the body of this program: one read and one write of a field.
const accessOf = ({ kind, sourceSpan }: UnjudgedObligation) => ({ kind, sourceSpan });
const ACCESSES = [accessOf(OWN.read), accessOf(OWN.write)];
const ofRecord = (extra: Partial<Facts> = {}) =>
  facts({ nonVacuity: sharedKnown, obligations: Object.values(OWN), effects: [...EFFECTS], needed: ACCESSES, ...extra });
// An error of Silicon that rejects this obligation.
function rejecting(one: UnjudgedObligation): RunnerError {
  const line = one.silverSpan.startLine;
  const errors = ["postcondition.violated", "assert.failed", "application.precondition"].flatMap((kind) =>
    ["assertion.false", "insufficient.permission"].map((reason) => error(kind, line, { reason })));
  const found = errors.find((thrown) => readMainProof(main("verification_failure", [thrown]), [one]).failure === null);
  assert.ok(found, `no error rejects ${one.kind}`);
  return found;
}

test("PROVED needs one permission_return for each effect and one frame for each read effect", () => {
  is(decide(ofRecord()), "PROVED", null);
  const without = (left: UnjudgedObligation) => Object.values(OWN).filter((one) => one !== left);
  for (const obligations of [
    without(OWN.first), without(OWN.second), without(OWN.frame),
    [...Object.values(OWN), { ...OWN.second, id: "permission_return:2" }],
    [...Object.values(OWN), { ...OWN.frame, id: "frame:1", clauseId: "effects[0]" }],
    [...without(OWN.second), { ...OWN.first, id: "permission_return:1", silverSpan: silver(20) }],
  ]) {
    is(decide(ofRecord({ obligations })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
  // Without the effects, their obligations are not those of the claim.
  is(decide(ofRecord({ effects: [] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
});

test("Facts cannot be made without the effects and the obligations that the body needs", () => {
  const { effects: _, ...noEffects } = facts();
  const { needed: __, ...noAccesses } = facts();
  // @ts-expect-error: the effects are required, so that no caller leaves their obligations unchecked.
  const first: Facts = noEffects;
  // @ts-expect-error: so are the accesses.
  const second: Facts = noAccesses;
  assert.ok(first && second);
});

test("PROVED needs one read_effect or write_effect for each access of the body", () => {
  const without = (left: UnjudgedObligation) => Object.values(OWN).filter((one) => one !== left);
  const elsewhere = { ...SPAN, startByte: 7, endByte: 9 };
  const again = (one: UnjudgedObligation) => ({ ...one, id: `${one.kind}:1`, silverSpan: silver(21) });
  for (const obligations of [
    without(OWN.read), without(OWN.write),
    [...Object.values(OWN), again(OWN.read)], [...Object.values(OWN), again(OWN.write)],
    [...without(OWN.read), { ...OWN.read, sourceSpan: elsewhere }],
    [...without(OWN.write), again(OWN.read)],
  ]) {
    is(decide(ofRecord({ obligations })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
  // As often as the body has them, and each at its place.
  const twice = [...Object.values(OWN), { ...again(OWN.read), sourceSpan: elsewhere }];
  is(decide(ofRecord({ obligations: twice, needed: [...ACCESSES, { kind: "read_effect", sourceSpan: elsewhere }] })), "PROVED", null);
  is(decide(ofRecord({ needed: [...ACCESSES, ACCESSES[0]!] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  is(decide(ofRecord({ needed: [] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  // A target without a record has neither.
  is(decide(facts({ needed: ACCESSES })), "TOOL_ERROR", "RESULT_INCONSISTENT");
});

// A caller relies on these lines through the header of the callee, and Silicon does not say that one is missing.
test("PROVED needs one element_frame and element_return for each that the arrays need", () => {
  const line = (kind: "element_frame" | "element_return", at: number): UnjudgedObligation =>
    ({ id: `${kind}:0`, kind, sourceSpan: SPAN, silverSpan: silver(at), origin: "source", sourceSha256: "a".repeat(64) });
  const all = [POST, SRC, line("element_frame", 30), line("element_return", 31)];
  const elementLines = ["element_frame", "element_return"];
  is(decide(facts({ obligations: all, elementLines })), "PROVED", null);
  for (const left of elementLines) {
    is(decide(facts({ obligations: all.filter(({ kind }) => kind !== left), elementLines })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  }
  is(decide(facts({ obligations: all })), "TOOL_ERROR", "RESULT_INCONSISTENT");
});

// A fact of the translation in front of an access can be why its index is not shown to be inside.
test("a rejected translation_check is reported also beside a rejected index_bounds", () => {
  const line = (kind: "index_bounds" | "translation_check", at: number): UnjudgedObligation =>
    ({ id: `${kind}:0`, kind, sourceSpan: SPAN, silverSpan: silver(at), origin: "source", sourceSha256: "a".repeat(64) });
  const got = decide(facts({
    obligations: [POST, SRC, line("index_bounds", 30), line("translation_check", 31)],
    main: main("verification_failure", [error("assert.failed", 30), error("assert.failed", 31)]),
  }));
  assert.equal(got.reasonCode, "INDEX_NOT_IN_BOUNDS");
  assert.deepEqual(got.diagnostics.map(({ message }) => message.slice(0, 9)).sort(), ["Viper-TS ", "the index"]);
});

test("two obligations of one kind at one place in the Viper program are never PROVED", () => {
  const list = Object.values(OWN);
  const shared = list.map((one) => (one === OWN.second ? { ...one, silverSpan: OWN.first.silverSpan } : one));
  is(decide(ofRecord({ obligations: shared })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  const other = { ...SPAN, startByte: 7, endByte: 9 };
  const twice = [...list, { ...OWN.read, id: "read_effect:1", sourceSpan: other }];
  is(decide(ofRecord({ obligations: twice, needed: [...ACCESSES, { kind: "read_effect", sourceSpan: other }] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  // Two kinds can share a place.
  is(decide(ofRecord({ obligations: list.map((one) => (one === OWN.write ? { ...one, silverSpan: OWN.read.silverSpan } : one)) })), "PROVED", null);
});

test("a missing or rejected obligation of a record is never PROVED", () => {
  for (const broken of [OWN.frame, OWN.first, OWN.second, OWN.read, OWN.write]) {
    is(decide(ofRecord({ obligations: Object.values(OWN).filter((one) => one !== broken) })), "TOOL_ERROR", "RESULT_INCONSISTENT");
    const failed = main("verification_failure", [rejecting(broken)]);
    for (const status of ["no_violation_found", "unavailable", "failed"] as const) {
      const got = decide(ofRecord({ main: failed, replay: { status } }));
      is(got, "NOT_PROVED", "OBLIGATION_REJECTED");
      assert.equal(got.obligations.find(({ id }) => id === broken.id)!.state, "REJECTED");
    }
    assert.equal(readMainProof(failed, Object.values(OWN)).replayDue, true, broken.kind);
    // A rejected obligation without a replay, and a clause that replay shows broken in the same run.
    is(decide(ofRecord({ main: failed })), "NOT_PROVED", "OBLIGATION_REJECTED");
    const both = main("verification_failure", [rejecting(broken), rejected]);
    const { effect: _, ...plain } = undeclared;
    is(decide(ofRecord({ main: both, replay: { ...plain, clauseId: "ensures[0]" } })), "VIOLATION", "POSTCONDITION_VIOLATED");
  }
});

// Spec R-VIP-02: a missing expected obligation blocks acceptance.
test("PROVED needs one source_division or contract_division for each division and remainder", () => {
  const both = [needed(SRC), needed(CLAUSE)];
  is(decide(facts({ obligations: [POST, SRC, CLAUSE], divisions: both })), "PROVED", null);
  const elsewhere = { ...SRC, sourceSpan: { ...SPAN, startByte: 1 } };
  for (const [obligations, divisions] of [
    [[POST, CLAUSE], both], [[POST, SRC], both], [[POST], [needed(SRC)]],
    // Two divisions of one clause stand at one place in contracts.json and are still two.
    [[POST, SRC, CLAUSE], [...both, needed(CLAUSE)]],
    // One that nothing needs, one at another place and one of another clause.
    [[POST, SRC, CLAUSE], [needed(SRC)]], [[POST, elsewhere], [needed(SRC)]],
    [[POST, CLAUSE], [{ ...needed(CLAUSE), clauseId: "requires[0]" }]],
  ] as const) {
    const got = decide(facts({ obligations: [...obligations], divisions: [...divisions] }));
    is(got, "TOOL_ERROR", "RESULT_INCONSISTENT");
    assert.match(got.diagnostics[0]!.message, /one for each division and remainder/);
  }
});


// A target with one loop, which has one clause, and one call of a function with an effect and a clause.
const place = (n: number) => ({ file: "src/f.ts", startByte: n, endByte: n + 1, startUtf16: n, endUtf16: n + 1 });
const LOOP = { file: "src/f.ts", startByte: 10, endByte: 40, startUtf16: 10, endUtf16: 40 };
const CLAUSE_SPAN = { ...SPAN, file: "contracts.json", startByte: 50, endByte: 55 };
const CLAUSE_ID = "invariants[0].clauses[0]";
const at = (kind: ObligationKind, n: number, line: number, more: Partial<UnjudgedObligation> = {}): UnjudgedObligation =>
  ({ id: `${kind}:0`, kind, sourceSpan: place(n), silverSpan: silver(line), origin: "source", sourceSha256: "a".repeat(64), ...more });
const LOOPED: UnjudgedObligation[] = [
  POST,
  at("invariant_entry", 0, 10, { clauseId: CLAUSE_ID, sourceSpan: CLAUSE_SPAN, origin: "contract" }),
  at("invariant_kept", 0, 10, { clauseId: CLAUSE_ID, sourceSpan: CLAUSE_SPAN, origin: "contract" }),
  at("loop_permission_entry", 0, 11, { sourceSpan: LOOP }), at("loop_permission_kept", 0, 11, { sourceSpan: LOOP }),
  at("loop_frame_entry", 0, 12, { sourceSpan: LOOP }), at("loop_frame_kept", 0, 12, { sourceSpan: LOOP }),
  at("call_effect", 21, 13, { callee: { index: 0, id: "effects[0]" } }),
  at("call_requires", 20, 14, { callee: { index: 0, id: "requires[0]" } }),
  at("call_transfer", 20, 15, { callee: { index: 0 } }),
];
const NEEDED = LOOPED.filter(({ kind }) => kind.startsWith("invariant") || kind.startsWith("call"))
  .map(({ kind, clauseId, sourceSpan, callee }) => ({ kind, sourceSpan, ...(clauseId && { clauseId }), ...(callee && { callee }) }));
const WHILE = 248 as never;
const sourceLoop = { node: { kind: WHILE } as never, span: LOOP, scope: [], condition: place(16), update: null };
const bodyLoop = { span: LOOP, kind: WHILE, condition: place(16), update: null };
const ENTRY = { id: "invariants[0]", loop: { startByte: 10, endByte: 40 }, clauses: [{ id: CLAUSE_ID, text: "i <= n", span: CLAUSE_SPAN }] };

const looped = (extra: Partial<Facts> = {}) => facts({
  obligations: LOOPED, needed: NEEDED, calls: [place(20)], callees: [{ symbol: "g", status: "PROVED" }],
  loops: [sourceLoop], lowered: [bodyLoop], invariants: [ENTRY], ...extra,
});
const tool = (got: ReturnType<typeof decide>, message?: RegExp) => {
  is(got, "TOOL_ERROR", "RESULT_INCONSISTENT");
  if (message) assert.match(got.diagnostics[0]!.message, message);
};

test("a target with a loop and a call is PROVED when everything agrees", () => {
  is(decide(looped()), "PROVED", null);
});

test("a caller is never PROVED unless every callee is PROVED in this run", () => {
  for (const status of ["VIOLATION", "NOT_PROVED", "INCONCLUSIVE", "UNSUPPORTED", "INPUT_ERROR", "TOOL_ERROR"] as const) {
    tool(decide(looped({ callees: [{ symbol: "g", status }] })), /g is not PROVED/);
  }
  tool(decide(looped({ callees: [] })), /callee/);
  tool(decide(looped({ callees: [{ symbol: "g", status: "PROVED" }, { symbol: "h", status: "PROVED" }] })), /callee/);
});

test("each obligation of a loop or a call left out, added or moved is noticed", () => {
  for (const [i, entry] of NEEDED.entries()) {
    const name = `${entry.kind} ${i}`;
    tool(decide(looped({ needed: NEEDED.filter((_, n) => n !== i) })));
    tool(decide(looped({ needed: [...NEEDED, entry] })));
    tool(decide(looped({ needed: NEEDED.map((one, n) => (n === i ? { ...one, sourceSpan: place(99) } : one)) })));
    const obligation = LOOPED.findIndex((o) => o.kind === entry.kind);
    const without = decide(looped({ obligations: LOOPED.filter((_, n) => n !== obligation) }));
    assert.equal(without.status, "TOOL_ERROR", name);
  }
});

test("the calls of the source and of the lowered body are the same", () => {
  tool(decide(looped({ calls: [] })), /call/);
  tool(decide(looped({ calls: [place(20), place(30)] })), /call/);
  // A call that the lowering dropped: neither the program nor neededOf has it.
  const gone = (o: { kind: string }) => !o.kind.startsWith("call");
  tool(decide(looped({ obligations: LOOPED.filter(gone), needed: NEEDED.filter(gone) })), /call/);
});

test("a loop, a condition or an update that the lowering dropped is noticed", () => {
  const gone = (o: { kind: string }) => !o.kind.startsWith("loop") && !o.kind.startsWith("invariant");
  tool(decide(looped({ lowered: [], obligations: LOOPED.filter(gone), needed: NEEDED.filter(gone) })), /loop/);
  tool(decide(looped({ lowered: [{ ...bodyLoop, condition: place(17) }] })), /loop/);
  tool(decide(looped({ lowered: [{ ...bodyLoop, kind: 249 as never }] })), /loop/);
  const updated = { ...sourceLoop, update: place(18) };
  tool(decide(looped({ loops: [updated] })), /loop/);
  is(decide(looped({ loops: [updated], lowered: [{ ...bodyLoop, update: place(18) }] })), "PROVED", null);
  // The entries of the contract name the loops by their bytes.
  tool(decide(looped({ invariants: [] })), /invariant|loop/);
  tool(decide(looped({ invariants: [{ ...ENTRY, loop: { startByte: 11, endByte: 40 } }] })), /loop/);
  // A clause that the lowering dropped: the obligations and neededOf both lack it.
  const two = { ...ENTRY, clauses: [...ENTRY.clauses, { ...ENTRY.clauses[0]!, id: "invariants[0].clauses[1]" }] };
  tool(decide(looped({ invariants: [two] })), /invariant clause/);
});

test("the automatic lines of a loop come in pairs at one position of a loop", () => {
  for (const kind of ["loop_permission_entry", "loop_permission_kept", "loop_frame_entry", "loop_frame_kept"]) {
    tool(decide(looped({ obligations: LOOPED.filter((o) => o.kind !== kind) })), /pairs/);
    tool(decide(looped({ obligations: LOOPED.map((o) => (o.kind === kind ? { ...o, silverSpan: silver(40) } : o)) })), /pairs/);
  }
  const moved = LOOPED.map((o) => (o.kind.startsWith("loop") ? { ...o, sourceSpan: place(60) } : o));
  tool(decide(looped({ obligations: moved })), /pairs/);
});

test("what textProblem found in the program refuses PROVED", () => {
  tool(decide(looped({ text: "the exit of loop 0 is missing" })), /exit of loop 0/);
});

const falseClause = { kind: "invariant" as const, clauseId: CLAUSE_ID, span: LOOP, iteration: 3, state: [] };
const clauseFalse = (first: object = falseClause) =>
  ({ status: "clause_false" as const, input: [{ type: "bigint" as const, value: "0" }], first: first as typeof falseClause });
const refusedAt = (...lines: [string, number][]) => main("verification_failure", lines.map(([kind, line]) =>
  error(kind, line, kind === "assert.failed" ? {} : {})));

test("a clause that is false on a real input gives NOT_PROVED, a rejected clause without one says so", () => {
  const rejected = refusedAt(["invariant.not.preserved", 10]);
  is(decide(looped({ main: rejected, trace: clauseFalse() })), "NOT_PROVED", "INVARIANT_FALSE");
  // Also when the proof ran out of time.
  is(decide(looped({ main: stopped("timeout"), trace: clauseFalse() })), "NOT_PROVED", "INVARIANT_FALSE");
  is(decide(looped({ main: stopped("timeout"), trace: { status: "nothing_found" } })), "INCONCLUSIVE", "TIMEOUT");
  const atCall = { kind: "call_requires", clauseId: "requires[0]", callee: 0, span: place(20), iteration: null, state: [] };
  is(decide(looped({ main: refusedAt(["assert.failed", 14]), trace: clauseFalse(atCall) })), "NOT_PROVED", "CALL_PRECONDITION_FALSE");
  const weak = decide(looped({ main: rejected, trace: { status: "nothing_found" } }));
  is(weak, "NOT_PROVED", "OBLIGATION_REJECTED");
  assert.match(weak.diagnostics[0]!.message, /no tried input makes the clause false, so it may be true and too weak to prove$/);
  assert.equal(weak.diagnostics[0]!.span, CLAUSE_SPAN);
  const open = decide(looped({ main: rejected, trace: { status: "not_finished" } }));
  assert.match(open.diagnostics[0]!.message, /not followed to their end/);
});

test("a false clause of the trace comes before a give-up, and an invariant that Z3 gave up on says what the trace found", () => {
  const rejected = refusedAt(["invariant.not.preserved", 10]);
  const run = rejected.run;
  const errors = run.result!.errors.map((one) => ({ ...one, reasonUnknown: "canceled" }));
  const gaveUpOn = { ...rejected, run: { ...run, result: { ...run.result!, errors } } };
  is(decide(looped({ main: gaveUpOn, trace: clauseFalse() })), "NOT_PROVED", "INVARIANT_FALSE");
  const got = decide(looped({ main: gaveUpOn, trace: { status: "nothing_found" } }));
  is(got, "INCONCLUSIVE", "SOLVER_UNKNOWN");
  assert.deepEqual(got.diagnostics.map(({ span }) => span), [CLAUSE_SPAN, CLAUSE_SPAN]);
  assert.match(got.diagnostics[1]!.message, /no tried input makes the clause false/);
});

test("a trace that contradicts the proof or Node is a tool failure or says nothing", () => {
  tool(decide(looped({ trace: clauseFalse() })), /trace/);
  tool(decide(looped({ main: refusedAt(["postcondition.violated", 2]), trace: { inconsistent: "Node returned 1 and the trace 2" } })),
    /Node returned 1/);
  // The obligations of the clause are proved, so the trace cannot be what rejected the proof.
  const elsewhere = decide(looped({ main: refusedAt(["postcondition.violated", 2]),
    trace: clauseFalse({ ...falseClause, clauseId: "invariants[0].clauses[9]" }) }));
  is(elsewhere, "NOT_PROVED", "OBLIGATION_REJECTED");
});

// R-VIP-02: how the obligations that no error of Silicon judges count in the decision.
test("an open closure obligation, one too many and an ill-formed clause decide the status", () => {
  const added = (kind: "closure_member" | "closure_callee" | "well_formed", n: number, more: object = {}): UnjudgedObligation =>
    ({ id: `${kind}:${n}`, kind, sourceSpan: SPAN, silverSpan: silver(20 + n), origin: "source", sourceSha256: "a".repeat(64), ...more });
  const given = (list: UnjudgedObligation[], more: Partial<Facts> = {}) =>
    decide(facts({ obligations: [POST, SRC, ...list], added: list.map(needed), ...more }));
  const members = [0, 1, 2].map((n) => added("closure_member", n));
  const open = given(members);
  is(open, "TOOL_ERROR", "RESULT_INCONSISTENT");
  assert.match(open.diagnostics[0]!.message, /open although the proof succeeded/);
  is(given(members.slice(0, 2)), "PROVED", null);
  const extra = given(members.slice(0, 2), { added: members.slice(0, 1).map(needed) });
  assert.match(extra.diagnostics[0]?.message ?? "none", /not those of the clauses, the admission and the closure/);
  const callee = added("closure_callee", 0, { callee: { index: 0 } });
  const unproved = given([callee], { callees: [{ symbol: "g", status: "NOT_PROVED" }] });
  assert.equal(unproved.obligations.at(-1)!.state, "UNKNOWN");
  const clause = added("well_formed", 0, { clauseId: "ensures[0]" });
  const illFormed = main("verification_failure", [error("not.wellformed", 20, { reason: "division.by.zero" })]);
  is(given([clause], { main: illFormed }), "NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED");
});

// An index that is not shown to be inside the array is no violation: the domain is not admitted (M6 design).
test("a rejected index_bounds ends as INDEX_NOT_IN_BOUNDS, and each element read needs one", () => {
  const BOUNDS: UnjudgedObligation = {
    id: "index_bounds:0", kind: "index_bounds", sourceSpan: SPAN, silverSpan: silver(6), origin: "source", sourceSha256: "a".repeat(64),
  };
  const all = { obligations: [POST, BOUNDS], needed: [needed(BOUNDS)], divisions: [] };
  is(decide(facts({ ...all, main: main("verification_failure", [error("assert.failed", 6)]) })), "NOT_PROVED", "INDEX_NOT_IN_BOUNDS");
  assert.deepEqual(decide(facts({ ...all, main: main("verification_failure", [error("assert.failed", 6)]) })).diagnostics,
    [{ message: "the index was not shown to be a whole number from 0 to below the length", span: SPAN }]);
  is(decide(facts({ ...all, needed: [] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  is(decide(facts({ obligations: [POST], needed: [needed(BOUNDS)], divisions: [] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
});

// A clause that reads outside an array says nothing: it is the contract that is not well-defined (M6 design).
test("a rejected contract_index ends as CONTRACT_NOT_WELL_DEFINED, and each element read of a clause needs one", () => {
  const READ: UnjudgedObligation = {
    id: "contract_index:0", kind: "contract_index", clauseId: "ensures[0]", sourceSpan: SPAN, silverSpan: silver(6), origin: "contract",
    sourceSha256: "a".repeat(64),
  };
  const all = { obligations: [POST, READ], needed: [], divisions: [needed(READ)] };
  const failed = main("verification_failure", [error("application.precondition", 6)]);
  is(decide(facts({ ...all, main: failed })), "NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED");
  is(decide(facts({ ...all, divisions: [] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
});

test("a rejected contract_range ends as CONTRACT_NOT_WELL_DEFINED, and a lost one is noticed", () => {
  const RANGE: UnjudgedObligation = {
    id: "contract_range:0", kind: "contract_range", clauseId: "ensures[0]", sourceSpan: SPAN, silverSpan: silver(6), origin: "contract",
    sourceSha256: "a".repeat(64),
  };
  const all = { obligations: [POST, RANGE], needed: [], divisions: [needed(RANGE)] };
  const failed = main("verification_failure", [error("application.precondition", 6)]);
  is(decide(facts({ ...all, main: failed })), "NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED");
  is(decide(facts({ ...all, divisions: [] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
  is(decide(facts({ ...all, obligations: [POST] })), "TOOL_ERROR", "RESULT_INCONSISTENT");
});
