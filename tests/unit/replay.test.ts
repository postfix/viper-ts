import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide } from "../../src/decision.ts";
import type { Outcome, ReplayRequest, ReplayResult } from "../../src/evidence/container.ts";
import { eligibility, replayTarget, type ReplayOptions } from "../../src/evidence/replay.ts";
import { openProject, type ProjectTarget } from "../../src/frontend/project.ts";
import { loadSchema } from "../../src/json.ts";
import type { BinaryOperator, Expression, FunctionIr, Variable } from "../../src/lower/ir.ts";

// Each test starts a compiler, which on a busy machine takes long.
const LIMIT = { timeout: 600_000 };

const F = "function f(x: bigint): bigint { return x; }\n";
const EXPORTED = `export ${F}`;

// The export name that replay may use, or null when the file is not eligible.
const FILES: [string, string | null][] = [
  [EXPORTED, "f"],
  [`${F}export { f as g, f as h };`, "g"],
  [`export { f as h };\n${EXPORTED}`, "h"],
  [`${F}export { f as default };`, "default"],
  [`${F}export { f as then };`, "then"],
  [`${F}export { f as "a b" };`, "a b"],
  [`import type { T } from "./types.ts";\ntype A = T;\ninterface B { b: A }\n${EXPORTED}export type { A, B };\n`
    + "export function other(b: B): A { return b.b; }\n", "f"],
  [`${EXPORTED}export {};`, "f"],
  [`export default ${F}`, "default"],
  [`${EXPORTED}// import "./types.ts"\nexport function g() { return 'import x from "y"'; }`, "f"],
  [F, null],
  [`${EXPORTED}const y = 1n;`, null],
  [`${EXPORTED}let y;`, null],
  [`${EXPORTED}f(1n);`, null],
  [`${EXPORTED};`, null],
  [`${EXPORTED}class C {}`, null],
  [`${EXPORTED}enum E { A }`, null],
  [`${EXPORTED}namespace N { export type T = bigint }`, null],
  [`${EXPORTED}declare const q: bigint;`, null],
  [`${EXPORTED}export default 1;`, null],
  [`${EXPORTED}export * from "./values.ts";`, null],
  [`${EXPORTED}export { u } from "./values.ts";`, null],
  [`${EXPORTED}export type { T } from "./types.ts";`, null],
  [`import "./values.ts";\n${EXPORTED}`, null],
  [`import { u } from "./values.ts";\n${EXPORTED}`, null],
  [`import { type T } from "./types.ts";\n${EXPORTED}`, null],
  [`${EXPORTED}export function g() { return import("./values.ts"); }`, null],
  [`${EXPORTED}export function g() { return import.meta.url; }`, null],
  [`${F}export type { f };`, null],
  [`${F}export { type f };`, null],
];

async function targets(files: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-replay-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "tsconfig.json"), '{"compilerOptions":{"allowImportingTsExtensions":true,"noEmit":true}}');
  writeFileSync(join(dir, "src/types.ts"), "export type T = bigint;\n");
  writeFileSync(join(dir, "src/values.ts"), "export const u = 1n;\n");
  files.forEach((source, i) => writeFileSync(join(dir, `src/t${i}.ts`), source));
  const project = await openProject({ projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip" });
  const close = async () => {
    await project.close();
    rmSync(dir, { recursive: true, force: true });
  };
  const found: ProjectTarget[] = [];
  try {
    for (const i of files.keys()) found.push(await project.target(`src/t${i}.ts`, "f"));
  } catch (error) {
    // An open compiler would keep the test process alive.
    await close();
    throw error;
  }
  return { found, close };
}

test("only a file that runs nothing when it loads is eligible", LIMIT, async (t) => {
  const { found, close } = await targets(FILES.map(([source]) => source));
  t.after(close);
  for (const [i, [source, name]] of FILES.entries()) {
    const got = await eligibility(found[i]!);
    assert.equal("exportName" in got ? got.exportName : null, name, `${source}: ${JSON.stringify(got)}`);
  }
});

test("the compiled JavaScript is checked by its syntax tree", LIMIT, async (t) => {
  const { found, close } = await targets([EXPORTED]);
  t.after(close);
  const code = "export function f(x) { return x; }\n";
  const of = (javascript?: string) => eligibility({ ...found[0]!, javascript });
  assert.deepEqual(await of(`${code}// import x from "y"\nexport function g() { return \`import("z")\`.match(/"import/); }`), { exportName: "f" });
  for (const javascript of [
    undefined, `import x from "y";\n${code}`, `import "y";\n${code}`, `${code}export * from "y";`, `${code}export { a } from "y";`,
    `${code}function g() { return /"/.test(await0) || import("y") || /"/; }`, `${code}function g() { return \`\${import("y")}\`; }`,
    `var __helper = 1;\n${code}`, `${code}f(1n);`, `"use strict";\n${code}`, `exports.f = 1;`, `${code}(`,
    "export function g() {}", "function f(x) { return x; }",
  ]) {
    assert.ok("reason" in (await of(javascript)), String(javascript));
  }
});

const span = { file: "src/t0.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const lit = (value: bigint): Expression => ({ kind: "literal", value, type: "bigint", span });
const x: Variable = { kind: "parameter", index: 0, name: "x", type: "bigint" };
const X: Expression = { kind: "variable", variable: x, type: "bigint", span };
const R: Expression = { kind: "variable", variable: { kind: "result", index: -1, name: "result", type: "bigint" }, type: "bigint", span };
const bin = (operator: BinaryOperator, left: Expression, right: Expression): Expression => ({
  kind: "binary", operator, left, right, type: "boolean", span,
});
const fn: FunctionIr = {
  name: "f", span, parameters: [x], locals: [], returnType: "bigint", body: [],
  requires: [{ id: "requires[0]", expression: bin(">", X, lit(0n)), span }],
  ensures: [
    { id: "ensures[0]", expression: bin("<", R, lit(100n)), span },
    { id: "ensures[1]", expression: bin("===", R, X), span },
  ],
};

const big = (value: bigint) => ({ type: "bigint" as const, value: String(value) });
const identity = { image: `docker.io/library/node@sha256:${"a".repeat(64)}`, moduleSha256: "b".repeat(64) };
const returned = (value: bigint): Outcome => ({ returned: big(value) });
const threw = (name: string, message: string): Outcome => ({ threw: { name, message } });

// The stand-in container: each input returns itself unless `outcome` says otherwise.
function container(outcome: (value: bigint, index: number) => Outcome | null = returned, failure: ReplayResult["failure"] = null) {
  const calls: ReplayRequest[] = [];
  const run = (request: ReplayRequest): Promise<ReplayResult> => {
    calls.push(request);
    const outcomes = request.inputs.map((input, i) => outcome(BigInt(input[0]!.value as string), i));
    return Promise.resolve({ identity, outcomes, failure });
  };
  return { calls, run };
}

const TARGET = targets([EXPORTED]);
test.after(async () => (await TARGET).close());

async function replay(extra: Partial<ReplayOptions> = {}) {
  return replayTarget({
    fn, target: (await TARGET).found[0]!, counterexamples: [], viperNames: ["v0_x"], userInputs: [], folder: "/work", ...extra,
  });
}
const valid = loadSchema("replay");
const values = (request: ReplayRequest) => request.inputs.map((input) => BigInt(input[0]!.value as string));

test("the inputs run in order, once each, and only those that satisfy the preconditions", LIMIT, async () => {
  const stand = container();
  await replay({
    run: stand.run,
    counterexamples: [{ v0_x: "50" }, { v0_x: "(- 1)" }, { v0_x: "x@1" }, { v0_x: "40" }],
    witness: [big(1n)],
    userInputs: [[big(70n)], [big(50n)], [big(-3n)]],
  });
  const [request] = stand.calls;
  const got = values(request!);
  // 99, 100 and 101 are the literal of ensures[0] with its neighbours; 2 is a fixed value.
  assert.deepEqual(got.slice(0, 7), [50n, 40n, 1n, 70n, 100n, 99n, 101n]);
  assert.equal(new Set(got).size, got.length);
  assert.ok(got.every((value) => value > 0n));
  assert.ok(got.includes(2n ** 64n));
  assert.deepEqual([request!.folder, request!.export], ["/work", "f"]);
  assert.match(Buffer.from(request!.module).toString(), /export function f\(x\)/);
});

test("replay is unavailable without a container or for a file that is not eligible", LIMIT, async () => {
  assert.equal((await replay()).replay.status, "unavailable");
  const stand = container();
  const target = { ...(await TARGET).found[0]!, javascript: "f();" };
  const got = await replay({ run: stand.run, target });
  assert.deepEqual(got.replay, { status: "unavailable" });
  assert.match(got.problem!, /\S/);
  assert.equal(got.record, undefined);
  assert.equal(stand.calls.length, 0);
});

test("without an input that satisfies the preconditions no container is started", LIMIT, async () => {
  const stand = container();
  const never: FunctionIr = { ...fn, requires: [{ id: "requires[0]", expression: bin("<", X, X), span }] };
  assert.deepEqual(await replay({ run: stand.run, fn: never }), { replay: { status: "no_violation_found" } });
  assert.equal(stand.calls.length, 0);
});

test("no violation: every input returned what the contract allows", LIMIT, async () => {
  const stand = container(() => returned(1n));
  const only: FunctionIr = { ...fn, ensures: [fn.ensures[0]!] };
  const got = await replay({ run: stand.run, fn: only });
  assert.deepEqual(got.replay, { status: "no_violation_found" });
  assert.equal(got.problem, undefined);
  assert.equal(valid(got.record), null);
  assert.equal(got.record!.runs.length, stand.calls[0]!.inputs.length);
  assert.deepEqual(got.record!.runs[0]!.violates, null);
});

test("the first failing input and its first broken clause are reported", LIMIT, async () => {
  const stand = container((value, i) => (i === 1 ? returned(value + 1n) : i === 2 ? returned(500n) : returned(value)));
  const got = await replay({ run: stand.run, counterexamples: [{ v0_x: "5" }, { v0_x: "6" }, { v0_x: "7" }] });
  assert.deepEqual(got.replay, {
    status: "violation_found", witness: [big(6n)], concreteOutcome: { returned: big(7n) }, clauseId: "ensures[1]",
    executionIdentity: identity,
  });
  assert.equal(valid(got.record), null);
  assert.deepEqual(got.record!.runs.slice(0, 3).map((run) => run.violates), [null, "ensures[1]", "ensures[0]"]);
});

test("a division by zero is a violation without a clause", LIMIT, async () => {
  const stand = container((value, i) => (i === 0 ? threw("RangeError", "Division by zero") : returned(value)));
  const got = await replay({ run: stand.run, counterexamples: [{ v0_x: "5" }] });
  assert.deepEqual(got.replay, {
    status: "violation_found", witness: [big(5n)], concreteOutcome: { threw: { name: "RangeError", message: "Division by zero" } },
    clauseId: null, executionIdentity: identity,
  });
  assert.equal(got.record!.runs[0]!.violates, "division-by-zero");
});

test("an input without a usable result counts as failed, never as a violation", LIMIT, async () => {
  const bad: (Outcome | null)[] = [
    null, { returned: { type: "other" } }, { returned: { type: "boolean", value: false } },
    threw("RangeError", "Maximum BigInt size exceeded"), threw("TypeError", "Division by zero"),
  ];
  for (const outcome of bad) {
    const got = await replay({ run: container((value, i) => (i === 0 ? outcome : returned(value))).run, fn: { ...fn, ensures: [] } });
    assert.deepEqual(got.replay, { status: "failed" }, JSON.stringify(outcome));
    assert.match(got.problem!, /\S/);
    assert.equal(valid(got.record), null);
  }
});

test("a violation wins over a failure, and a failure over no violation", LIMIT, async () => {
  const late = container((value, i) => (i === 0 ? null : returned(i === 1 ? 500n : value)), "timeout");
  assert.equal((await replay({ run: late.run })).replay.status, "violation_found");
  for (const failure of ["timeout", "output_limit", "exit", "invalid_output", "incomplete"] as const) {
    const got = await replay({ run: container(returned, failure).run, fn: { ...fn, ensures: [] } });
    assert.deepEqual(got.replay, { status: "failed" });
    assert.match(got.problem!, new RegExp(failure));
  }
  const broken = await replay({ run: () => Promise.reject(new Error("no such program")) });
  assert.deepEqual(broken.replay, { status: "failed" });
  assert.match(broken.problem!, /no such program/);
  assert.equal(broken.record, undefined);
});

test("decide() accepts the violation", LIMIT, async () => {
  const got = await replay({ run: container(() => returned(500n)).run });
  const viperSpan = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 };
  const run = {
    outcome: "timeout" as const, result: null, resultBytes: null, failure: "stopped", exitCode: null, elapsedMs: 1, budget: 1,
    options: [], log: Buffer.alloc(0),
  };
  const decision = decide({
    method: "m_f", postconditions: ["ensures[0]", "ensures[1]"], rules: [], enabledRules: new Set(),
    obligations: fn.ensures.map((clause, i) => ({ id: `postcondition:${i}`, kind: "postcondition", clauseId: clause.id, sourceSpan: span, viperSpan })),
    nonVacuity: { method: "none", status: "unknown", limitReached: false }, main: { run, members: ["m_f"] }, replay: got.replay,
  });
  assert.equal(decision.status, "VIOLATION");
});
