import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { satisfies } from "../../src/evaluate.ts";
import { checkInput, followsFrom, isTooLarge, type ElementHeap, type ElementObject, type Input } from "../../src/evidence/input.ts";
import { readCounterexample, type ModelParameter } from "../../src/evidence/model.ts";
import { explained, explainTarget, PERMISSION_POLICY, RECEIPT_VERSION, validateReceipt, type Claim, type Receipt, type TargetResult } from "../../src/evidence/receipt.ts";
import { replayTarget } from "../../src/evidence/replay.ts";
import { candidates, findInput } from "../../src/evidence/witness.ts";
import type { Parameter } from "../../src/frontend/subset.ts";
import type { Expression, FunctionIr } from "../../src/lower/ir.ts";
import { numberText, stringText, type Value } from "../../src/values.ts";
import { sha256 } from "../../src/hash.ts";

const span = { file: "src.ts", startByte: 0, endByte: 10, startUtf16: 0, endUtf16: 10 };
const silverSpan = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 };
const big = (value: bigint): Value => ({ type: "bigint", value: String(value) });
const num = (value: number): Value => ({ type: "number", value: numberText(value) });
const str = (value: string): Value => ({ type: "string", value: stringText(value) });
const lit = (value: bigint | boolean | number | string | null | undefined, type: Expression["type"]): Expression =>
  ({ kind: "literal", value, type, span });

// 1. src-evidence-c1-p1-01 (model.ts)
test("src-evidence-c1-p1-01: readCounterexample fills unmodeled string-literal fields from their declared union", () => {
  const openHex = stringText("open");
  const closedHex = stringText("closed");
  const inputDomain: Parameter[] = [{
    name: "r",
    type: "record",
    fields: [
      { name: "n", type: "bigint" },
      { name: "status", type: "string", literals: [closedHex, openHex] },
    ],
  }];
  const modelParams: ModelParameter[] = [{
    name: "v0_r",
    type: "record",
    fields: [
      { name: "n", type: "bigint", entry: "e0_n" },
      { name: "status", type: "string", entry: null },
    ],
  }];
  const input = readCounterexample({ v0_r: "$Ref!val!0", e0_n: "7" }, modelParams, inputDomain);
  assert.ok(input !== null);
  assert.equal(checkInput(input, inputDomain), null);
  assert.deepEqual(input.objects[0]!.fields!.status, { type: "string", value: closedHex });

  // Also works when literals are supplied directly on ModelField without inputDomain.
  const directParams: ModelParameter[] = [{
    name: "v0_r",
    type: "record",
    fields: [
      { name: "n", type: "bigint", entry: "e0_n" },
      { name: "status", type: "string", entry: null, literals: [openHex] },
    ],
  }];
  const direct = readCounterexample({ v0_r: "$Ref!val!0", e0_n: "7" }, directParams);
  assert.ok(direct !== null);
  assert.deepEqual(direct.objects[0]!.fields!.status, { type: "string", value: openHex });

  // Aliased record parameters intersect their string-literal unions.
  const aHex = stringText("a");
  const bHex = stringText("b");
  const cHex = stringText("c");
  const aliasedDomain: Parameter[] = [
    { name: "p", type: "record", fields: [{ name: "tag", type: "string", literals: [aHex, bHex] }] },
    { name: "q", type: "record", fields: [{ name: "tag", type: "string", literals: [bHex, cHex] }] },
  ];
  const aliasedParams: ModelParameter[] = [
    { name: "v0_p", type: "record", fields: [{ name: "tag", type: "string", entry: null }] },
    { name: "v1_q", type: "record", fields: [{ name: "tag", type: "string", entry: null }] },
  ];
  const aliased = readCounterexample({ v0_p: "$Ref!val!0", v1_q: "$Ref!val!0" }, aliasedParams, aliasedDomain);
  assert.ok(aliased !== null);
  assert.equal(checkInput(aliased, aliasedDomain), null);
  assert.deepEqual(aliased.objects[0]!.fields!.tag, { type: "string", value: bHex });
});

// 2. src-evidence-c1-p1-02 (input.ts)
test("src-evidence-c1-p1-02: followsFrom requires after.elements to contain the grown tail index", () => {
  const before: ElementObject = { id: "o0", elements: [big(1n)] };
  const domain = { element: "bigint" as const };
  const written = new Set(["1"]);
  const missingTail: ElementHeap = { id: "o0", length: 2, elements: { "0": big(1n) } };
  assert.equal(followsFrom(before, missingTail, domain, written), false);

  const presentTail: ElementHeap = { id: "o0", length: 2, elements: { "0": big(1n), "1": big(2n) } };
  assert.equal(followsFrom(before, presentTail, domain, written), true);
});

// 3. src-evidence-c1-p1-04 (receipt.ts)
test("src-evidence-c1-p1-04: explainTarget populates absent['replay.effect'] for array-only targets", () => {
  const arrayClaim: Claim = {
    kind: "safety-only",
    profile: "m6",
    features: ["heap.array"],
    inputDomain: [{ name: "a", type: "array", element: "bigint" }],
    result: { type: "bigint" },
    assumptions: [],
    conditionalOn: "external-callers",
    preconditions: [],
    postconditions: [],
    effects: [],
    permissionPolicy: PERMISSION_POLICY,
  };
  const baseTarget: TargetResult = {
    target: { relativePath: "src.ts", symbol: "f", sourceSha256: "0".repeat(64), utf16Span: { start: 0, end: 10 }, byteSpan: { start: 0, end: 10 } },
    status: "PROVED",
    reasonCode: null,
    diagnostics: [],
    claim: arrayClaim,
    obligations: [],
    replay: { status: "not_needed" },
  };
  const notNeeded = explainTarget(baseTarget);
  assert.equal(notNeeded.absent?.["replay.effect"], "no violation to report: replay is not_needed");

  const violationNoEffect = explainTarget({
    ...baseTarget,
    status: "VIOLATION",
    reasonCode: "POSTCONDITION_VIOLATED",
    replay: {
      status: "violation_found",
      witness: { arguments: [{ type: "record", ref: "o0" }], objects: [{ id: "o0", elements: [] }] },
      concreteOutcome: { returned: big(0n), heap: [{ id: "o0", length: 0, elements: {} }], accesses: [] },
      clauseId: "ensures[0]",
    },
  });
  assert.equal(violationNoEffect.absent?.["replay.effect"], "no undeclared access");

  const violationWithEffect = explainTarget({
    ...baseTarget,
    status: "VIOLATION",
    reasonCode: "EFFECT_VIOLATED",
    replay: {
      status: "violation_found",
      witness: { arguments: [{ type: "record", ref: "o0" }], objects: [{ id: "o0", elements: [big(1n)] }] },
      concreteOutcome: { returned: big(1n), heap: [{ id: "o0", length: 1, elements: { "0": big(1n) } }], accesses: [{ operation: "read", object: "o0", field: "0" }] },
      clauseId: null,
      effect: { operation: "read", object: "o0", field: "0" },
    },
  });
  assert.equal(violationWithEffect.absent?.["replay.effect"], undefined);
});

// 4. src-evidence-c1-p3-01 (receipt.ts)
test("src-evidence-c1-p3-01: heapProblem preserves per-object field nullability domains across record parameters", async () => {
  const { assumptionsOf, obligationsFile } = await import("../../src/evidence/receipt.ts");
  const { capabilitiesOf } = await import("../../src/frontend/capabilities.ts");
  const sourceHash = "a".repeat(64);
  const inputDomain: Parameter[] = [
    { name: "a", type: "record", fields: [{ name: "x", type: "number", nullable: ["null"] }] },
    { name: "b", type: "record", fields: [{ name: "x", type: "number", nullable: ["undefined"] }] },
  ];
  const effects: Claim["effects"] = [
    { id: "effects[0]", root: "a", field: "x", mode: "write" },
    { id: "effects[1]", root: "b", field: "x", mode: "write" },
  ];
  const ensures = [{ id: "ensures[0]", text: "result === true" }];
  const rules = ["return-boolean"];
  const { capabilities } = capabilitiesOf(rules, ["record", "number?", "boolean"]);
  const features = [...rules, ...capabilities].sort();
  const claim: Claim = {
    kind: "functional",
    profile: "m5",
    features,
    inputDomain,
    result: { type: "boolean" },
    assumptions: assumptionsOf("src.ts", inputDomain, [], effects),
    conditionalOn: "external-callers",
    preconditions: [],
    postconditions: ensures,
    effects,
    permissionPolicy: PERMISSION_POLICY,
  };
  const contractSpan = { ...span, file: "contracts.json" };
  const obligations: TargetResult["obligations"] = [
    { id: "postcondition:0", kind: "postcondition", clauseId: "ensures[0]", sourceSpan: contractSpan, silverSpan, state: "REJECTED", diagnostic: "postcondition failed", origin: "contract", sourceSha256: sourceHash, nodeId: "program.vpr:0" },
    { id: "permission_return:0", kind: "permission_return", clauseId: "effects[0]", sourceSpan: contractSpan, silverSpan: { ...silverSpan, startLine: 2, endLine: 2 }, state: "UNKNOWN", diagnostic: "d", origin: "contract", sourceSha256: sourceHash, nodeId: "program.vpr:1" },
    { id: "permission_return:1", kind: "permission_return", clauseId: "effects[1]", sourceSpan: contractSpan, silverSpan: { ...silverSpan, startLine: 3, endLine: 3 }, state: "UNKNOWN", diagnostic: "d", origin: "contract", sourceSha256: sourceHash, nodeId: "program.vpr:2" },
    { id: "well_formed:0", kind: "well_formed", clauseId: "ensures[0]", sourceSpan: contractSpan, silverSpan: { ...silverSpan, startLine: 4, endLine: 4 }, state: "UNKNOWN", diagnostic: "d", origin: "contract", sourceSha256: sourceHash, nodeId: "program.vpr:3" },
    { id: "precondition_admission:0", kind: "precondition_admission", sourceSpan: span, silverSpan: { ...silverSpan, startLine: 5, endLine: 5 }, state: "PROVED", origin: "source", sourceSha256: sourceHash, nodeId: "program.vpr:4" },
    { id: "closure_member:0", kind: "closure_member", sourceSpan: span, silverSpan: { ...silverSpan, startLine: 6, endLine: 6 }, state: "PROVED", origin: "source", sourceSha256: sourceHash, nodeId: "program.vpr:5" },
  ];
  const witness: Input = {
    arguments: [{ type: "record", ref: "o0" }, { type: "record", ref: "o1" }],
    objects: [
      { id: "o0", fields: { x: num(1) } },
      { id: "o1", fields: { x: num(2) } },
    ],
  };
  const accesses = [
    { operation: "write" as const, object: "o0", field: "x" },
    { operation: "write" as const, object: "o1", field: "x" },
  ];
  const makeReceipt = (o0x: Value, o1x: Value): Receipt => {
    const target: TargetResult = {
      target: { relativePath: "src.ts", symbol: "f", sourceSha256: sourceHash, utf16Span: { start: 0, end: 10 }, byteSpan: { start: 0, end: 10 } },
      status: "VIOLATION",
      reasonCode: "POSTCONDITION_VIOLATED",
      diagnostics: [],
      claim,
      obligations,
      backend: {
        selectedMembers: ["f"],
        observedMembers: ["f"],
        decision: "verification_failure",
        exitCode: 1,
        elapsedMs: 1,
        budget: 60,
        logDigests: ["b".repeat(64)],
        options: ["--exhaleMode=1"],
      },
      nonVacuity: { method: "candidate", status: "witness_found", witness, limitReached: false },
      replay: {
        status: "violation_found",
        witness,
        concreteOutcome: {
          returned: { type: "boolean", value: false },
          heap: [
            { id: "o0", fields: { x: o0x } },
            { id: "o1", fields: { x: o1x } },
          ],
          accesses,
        },
        clauseId: "ensures[0]",
        executionIdentity: { image: "docker.io/library/node@sha256:" + "c".repeat(64), moduleSha256: "d".repeat(64), harnessSha256: "e".repeat(64) },
      },
    };
    const explainedTarget = explainTarget(target);
    const obligationsBytes = obligationsFile(explainedTarget.obligations, RECEIPT_VERSION);
    return explained({
      schemaVersion: RECEIPT_VERSION,
      requestId: "00000000-0000-4000-8000-000000000000",
      status: "VIOLATION",
      reasonCode: "POSTCONDITION_VIOLATED",
      diagnostics: [],
      scope: "targets",
      inputs: { contractDigest: sourceHash, projectPath: ".", projectFile: "tsconfig.json" },
      confinement: { mode: "unconfined", mechanism: "none" },
      options: { timeoutMs: 60000 },
      toolchain: {
        frontend: "0.1.0",
        parser: { version: "1", sha256: "1".repeat(64) },
        compiler: { version: "1", sha256: "1".repeat(64) },
        node: { version: "1", sha256: "1".repeat(64) },
        jvm: { version: "1", sha256: "1".repeat(64) },
        runner: { version: "1", sha256: "1".repeat(64) },
        z3: { version: "1", sha256: "1".repeat(64) },
        silicon: "b".repeat(40),
        silver: "b".repeat(40),
        replayImage: "docker.io/library/node@sha256:" + "1".repeat(64),
        semanticsDigest: "1".repeat(64),
      },
      artifacts: [
        { relativePath: "targets/0/obligations.json", sha256: sha256(obligationsBytes), sizeBytes: obligationsBytes.length, mediaType: "application/json" },
      ],
      targets: [target],
    });
  };

  // Valid: o0.x is null (declared on a), o1.x is undefined (declared on b).
  assert.equal(validateReceipt(makeReceipt({ type: "null" }, { type: "undefined" })), null);
  // Invalid: o0.x is undefined (only declared on b, not a).
  assert.match(validateReceipt(makeReceipt({ type: "undefined" }, { type: "undefined" })) ?? "", /final heap does not fit/);
  // Invalid: o1.x is null (only declared on a, not b).
  assert.match(validateReceipt(makeReceipt({ type: "null" }, { type: "null" })) ?? "", /final heap does not fit/);
});

// 5. src-evidence-c2-p1-01 (replay.ts)
test("src-evidence-c2-p1-01: inputsOf skips duplicates and precondition-failing inputs before checking aggregate room", async () => {
  const { lower } = await import("./fixtures/lowered.ts");
  const { openProject } = await import("../../src/frontend/project.ts");
  const { DIRECT } = await import("../../src/confine.ts");
  const { writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-replay-room-"));
  let project: Awaited<ReturnType<typeof openProject>> | undefined;
  try {
    const source = "export function f(x: bigint): bigint { return x; }\n";
    writeFileSync(join(dir, "src.ts"), source);
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, target: "ES2022", module: "esnext", noEmit: true }, files: ["src.ts"] }));
    const [fn] = await lower(source, [{ symbol: "f", requires: ["x >= 0n"], ensures: [] }]);
    project = await openProject({ projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip", start: DIRECT });
    const target = await project.target("src.ts", "f");
    const ONE = 128 * 1024;
    const sized = (size: number, prefix: string): Input => ({
      arguments: [{ type: "bigint", value: prefix + "1".repeat(size - 100 - prefix.length) }],
      objects: [],
    });
    const filler = Array.from({ length: 63 }, (_, i) => sized(ONE, `${100 + i}`));
    const nearFull = sized(ONE - 200, "3"); // leaves 200 bytes of room
    const duplicateLarge = filler[0]!; // 128 KiB > 200 bytes, but duplicate!
    const failingLarge = sized(300, "-9"); // 300 > 200 bytes, but fails x >= 0n!
    const smallValid: Input = { arguments: [big(7n)], objects: [] }; // 101 bytes <= 200 bytes!
    let seenInputs: unknown[] = [];
    const report = await replayTarget({
      fn: fn!,
      target,
      counterexamples: [],
      model: [{ name: "v0_x", type: "bigint" }],
      userInputs: [...filler, nearFull, duplicateLarge, failingLarge, smallValid],
      folder: dir,
      start: DIRECT,
      run: async (req) => {
        seenInputs = req.inputs;
        return {
          started: true,
          failure: null,
          engineFailed: false,
          outcomes: req.inputs.map(() => ({ returned: big(0n) })),
          identity: { image: "img", moduleSha256: "a".repeat(64), harnessSha256: "b".repeat(64), files: [] },
        };
      },
    });
    assert.equal(seenInputs.length, 65, "duplicate and failing inputs must not abort smallValid");
    assert.deepEqual(seenInputs[64], [big(7n)]);
    assert.equal(report.replay.status, "no_violation_found");
  } finally {
    await project?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// 6. src-evidence-c2-p1-04 (witness.ts)
test("src-evidence-c2-p1-04: literals() visits length, wrap, and narrow expressions", () => {
  const fn: FunctionIr = {
    name: "f",
    span,
    parameters: [
      { kind: "parameter", index: 0, name: "s", type: "string" },
      { kind: "parameter", index: 1, name: "a", type: "bigint" },
      { kind: "parameter", index: 2, name: "b", type: "bigint" },
    ],
    locals: [],
    returnType: "boolean",
    requires: [
      {
        id: "requires[0]",
        span,
        expression: {
          kind: "binary",
          operator: "===",
          type: "boolean",
          span,
          left: { kind: "length", type: "number", span, operand: { kind: "variable", type: "string", span, variable: { kind: "parameter", index: 0, name: "s", type: "string" } } },
          right: { kind: "length", type: "number", span, operand: lit("long_literal", "string") },
        },
      },
    ],
    ensures: [],
    fields: [],
    effects: [],
    callees: [],
    body: [
      {
        kind: "assign",
        span,
        variable: { kind: "local", index: 3, name: "w", type: "bigint?" },
        value: { kind: "wrap", type: "bigint?", span, operand: lit(424242n, "bigint") },
      },
      {
        kind: "assign",
        span,
        variable: { kind: "local", index: 4, name: "n", type: "bigint" },
        value: { kind: "narrow", type: "bigint", span, operand: { kind: "wrap", type: "bigint?", span, operand: lit(777777n, "bigint") } },
      },
      { kind: "return", span, value: lit(true, "boolean") },
    ],
  };
  const all = [...candidates(fn)];
  const strings = new Set(all.map((i) => (i.arguments[0] as Extract<Value, { type: "string" }>).value));
  const as = new Set(all.map((i) => (i.arguments[1] as Extract<Value, { type: "bigint" }>).value));
  const bs = new Set(all.map((i) => (i.arguments[2] as Extract<Value, { type: "bigint" }>).value));
  assert.ok(strings.has(stringText("long_literal")), "string literal under length must be collected");
  assert.ok(as.has("424242"), "bigint literal under wrap must be collected");
  assert.ok(bs.has("777777"), "bigint literal under narrow must be collected");
});

// 7. src-evidence-c2-p2-01 (witness.ts)
test("src-evidence-c2-p2-01: variable-length record[] allows lengths up to shared-record capacity", () => {
  const fieldNames = Array.from({ length: 8 }, (_, i) => `f${i}`);
  const param = { kind: "parameter" as const, index: 0, name: "a", type: "record[]" as const, fields: fieldNames };
  const fn: FunctionIr = {
    name: "f",
    span,
    parameters: [param],
    locals: [],
    returnType: "boolean",
    requires: [{
      id: "requires[0]",
      span,
      expression: {
        kind: "binary",
        operator: "===",
        type: "boolean",
        span,
        left: { kind: "array-length", type: "number", state: "entry", span, operand: { kind: "variable", type: "record[]", span, variable: param } },
        right: lit(200, "number"),
      },
    }],
    ensures: [],
    fields: fieldNames.map((name) => ({ name, type: "number" as const })),
    effects: [],
    callees: [],
    body: [{ kind: "return", span, value: lit(true, "boolean") }],
  };
  const domain: Parameter[] = [{
    name: "a",
    type: "array",
    element: "record",
    fields: fieldNames.map((name) => ({ name, type: "number" as const })),
  }];
  const first = candidates(fn).next().value;
  assert.ok(first !== undefined, "must generate a candidate of length 200");
  assert.equal(checkInput(first, domain), null);
  assert.equal(isTooLarge(first), false);
  assert.equal(satisfies(fn.requires, first), true);
  assert.equal(first.objects[0]!.elements!.length, 200);
});

// 8. src-evidence-c2-p1-02 (witness.ts)
test("src-evidence-c2-p1-02: two fixed-length record[] tuples that fit via shared objects are not rejected by tooLong", () => {
  const fieldNames = ["f0", "f1", "f2", "f3"];
  const fn: FunctionIr = {
    name: "f",
    span,
    parameters: [
      { kind: "parameter", index: 0, name: "a", type: "record[]", length: 200, fields: fieldNames },
      { kind: "parameter", index: 1, name: "b", type: "record[]", length: 200, fields: fieldNames },
    ],
    locals: [],
    returnType: "boolean",
    requires: [],
    ensures: [],
    fields: fieldNames.map((name) => ({ name, type: "bigint" })),
    effects: [],
    callees: [],
    body: [{ kind: "return", span, value: lit(true, "boolean") }],
  };
  const domain: Parameter[] = [
    { name: "a", type: "array", element: "record", length: 200, fields: fieldNames.map((name) => ({ name, type: "bigint" })) },
    { name: "b", type: "array", element: "record", length: 200, fields: fieldNames.map((name) => ({ name, type: "bigint" })) },
  ];
  const generated = candidates(fn).next().value;
  assert.ok(generated !== undefined, "must generate candidates for shared-capable record[] tuples");
  assert.equal(checkInput(generated, domain), null);
  assert.equal(isTooLarge(generated), false);
});

// 9. src-evidence-c2-p1-03 (witness.ts)
test("src-evidence-c2-p1-03: findInput propagates recordArrayCandidates 4000-attempt cutoff into nonVacuity.limitReached", async () => {
  // Two record[] parameters with different fixed lengths (1 vs 2) would never alias, so instead use
  // many record[] parameters of variable length 0..3 plus an unsatisfiable precondition.
  // With 7 variable-length record[] parameters, aliasCases has Bell(7) = 877 cases per position;
  // for each position, when parameters have differing chosen lengths, aliased cases fail `fits` without yielding,
  // hitting the 4000-attempt cutoff well before 1000 unique inputs are yielded.
  const params = Array.from({ length: 7 }, (_, index) => ({
    kind: "parameter" as const,
    index,
    name: `a${index}`,
    type: "record[]" as const,
    fields: ["x"],
  }));
  const fn: FunctionIr = {
    name: "f",
    span,
    parameters: params,
    locals: [],
    returnType: "boolean",
    requires: [{
      id: "requires[0]",
      span,
      expression: lit(false, "boolean"),
    }],
    ensures: [],
    fields: [{ name: "x", type: "bigint" }],
    effects: [],
    callees: [],
    body: [{ kind: "return", span, value: lit(true, "boolean") }],
  };
  // Verify directly that candidates(fn) yields fewer than 1000 inputs yet hits the cutoff.
  let cutoff = false;
  const yielded = [...candidates(fn, () => { cutoff = true; })];
  assert.ok(yielded.length < 1000, `expected < 1000 yielded candidates, got ${yielded.length}`);
  assert.equal(cutoff, true, "expected recordArrayCandidates to hit the 4000-attempt cutoff");

  const search = await findInput(
    fn,
    [],
    [],
    async () => ({
      run: {
        outcome: "timeout",
        exitCode: null,
        elapsedMs: 1,
        log: "",
        result: null,
        failure: null,
      },
      members: ["f"],
      preconditionClauses: [],
    } as any),
  );
  assert.equal(search.nonVacuity.limitReached, true);
});

// 10. review-r1-p2 (model.ts): disjoint string-literal unions on aliased record views return null
test("review-r1-p2: readCounterexample returns null when aliased views have disjoint string-literal unions", () => {
  const overlapping = readCounterexample(
    { a: "$Ref!val!0", b: "$Ref!val!0" },
    [
      { name: "a", type: "record", fields: [{ name: "tag", type: "string", entry: null, literals: ["x", "y"] }] },
      { name: "b", type: "record", fields: [{ name: "tag", type: "string", entry: null, literals: ["y", "z"] }] },
    ],
  );
  assert.ok(overlapping !== null);
  assert.deepEqual(overlapping.objects?.[0], { id: "o0", fields: { tag: { type: "string", value: "y" } } });

  const disjoint = readCounterexample(
    { a: "$Ref!val!0", b: "$Ref!val!0" },
    [
      { name: "a", type: "record", fields: [{ name: "tag", type: "string", entry: null, literals: ["x"] }] },
      { name: "b", type: "record", fields: [{ name: "tag", type: "string", entry: null, literals: ["y"] }] },
    ],
  );
  assert.equal(disjoint, null);
});

// 11. review-r1-p2 (witness.ts): cross-shape aliasing accounts for added field bytes against MAX_INPUT_BYTES
test("review-r1-p2: recordArrayCandidates accounts for cross-shape aliased field bytes when pruning", () => {
  const huge = "z".repeat(40_000);
  const fn: FunctionIr = {
    name: "f",
    span,
    parameters: [
      { kind: "parameter", index: 0, name: "r", type: "record", fields: ["a"] },
      { kind: "parameter", index: 1, name: "xs", type: "record[]", length: 1, fields: ["b", "c", "d"] },
    ],
    locals: [],
    returnType: "boolean",
    requires: [],
    ensures: [],
    fields: [
      { name: "a", type: "string", literals: [huge] },
      { name: "b", type: "string", literals: [huge] },
      { name: "c", type: "string", literals: [huge] },
      { name: "d", type: "string", literals: [huge] },
    ],
    effects: [],
    callees: [],
    body: [{ kind: "return", span, value: lit(true, "boolean") }],
  };
  // Merging b, c, d (~120 KiB) onto r (already ~40 KiB) exceeds 128 KiB and must be pruned.
  const yielded = [...candidates(fn)];
  assert.equal(yielded.length, 0);
});
