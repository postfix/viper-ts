import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decide } from "../../src/decision.ts";
import { probeReplay, replayInContainer, type Outcome, type ReplayRequest, type ReplayResult } from "../../src/evidence/container.ts";
import { eligibility, replayTarget, type ReplayOptions } from "../../src/evidence/replay.ts";
import { openProject, type ProjectTarget } from "../../src/frontend/project.ts";
import { loadSchema } from "../../src/json.ts";
import type { BinaryOperator, Expression, FunctionIr, ValueType, Variable } from "../../src/lower/ir.ts";
import type { Value } from "../../src/values.ts";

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
  // The compiled JavaScript has no type annotation, so the number stands where it would crash the compiler.
  [`function g(a: number = 1e20): number { return a; }\n${EXPORTED}`, "f"],
  // A shebang is read although the compiler gets the JavaScript behind padding.
  [`#!/usr/bin/env node\n${EXPORTED}`, "f"],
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
  [`${F}export type { f as t };\nexport { type f as u, f as h };`, "h"],
  [`${EXPORTED}export function g(a: import("./types.ts").T): typeof import("./values.ts") { throw a; }`, "f"],
  // JavaScript reads a comparison with a regular expression where TypeScript reads type arguments.
  [`${F}function evil(x: bigint): bigint { return 666n; }
function g(a: any, b: any): any { return (a as any) < (b as any) > (/1; } export { f as h }; function q() { / as any) || 2 / -1; }
export { evil as h, f as real };`, "real"],
  [`${EXPORTED}export function g(a: any, b: any, c: any): any { return (a as any) < (import("./values.ts") as any) > (c(), b); }`, null],
];

async function targets(files: string[], options: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-replay-"));
  mkdirSync(join(dir, "src"));
  const compilerOptions = { allowImportingTsExtensions: true, noEmit: true, ...options };
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions }));
  // The helpers that the compiler imports with importHelpers.
  mkdirSync(join(dir, "node_modules/tslib"), { recursive: true });
  writeFileSync(join(dir, "node_modules/tslib/package.json"), '{"name":"tslib","types":"index.d.ts"}');
  writeFileSync(join(dir, "node_modules/tslib/index.d.ts"),
    "export declare function __addDisposableResource(env: any, value: any, async: boolean): any;\n"
    + "export declare function __disposeResources(env: any): any;\n");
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
  // The source decides the name: the JavaScript is not asked for it.
  assert.deepEqual(await of("export function other() {}"), { exportName: "f" });
  assert.deepEqual(await of(`${code}// import x from "y"\nexport function g() { return \`import("z")\`.match(/"import/); }`), { exportName: "f" });
  for (const javascript of [
    undefined, `import x from "y";\n${code}`, `import "y";\n${code}`, `${code}export * from "y";`, `${code}export { a } from "y";`,
    `${code}function g() { return /"/.test(await0) || import("y") || /"/; }`, `${code}function g() { return \`\${import("y")}\`; }`,
    `var __helper = 1;\n${code}`, `${code}f(1n);`, `"use strict";\n${code}`, `exports.f = 1;`,
    // Only the syntax check sees this one.
    `${code}export function g() { return (; }`,
  ]) {
    assert.ok("reason" in (await of(javascript)), String(javascript));
  }
});

test("the name is the one under which the emitted module has the target", LIMIT, async (t) => {
  const source = FILES.find(([, name]) => name === "real")![0];
  const { found, close } = await targets([source]);
  t.after(close);
  const got = await eligibility(found[0]!);
  assert.ok("exportName" in got);
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "module.mjs"), found[0]!.javascript!);
  const program = `import * as m from ${JSON.stringify(pathToFileURL(join(dir, "module.mjs")).href)};`
    + `console.log(String(m[${JSON.stringify(got.exportName)}](1n)), String(m.h(1n)));`;
  const printed = execFileSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" });
  assert.equal(printed, "1 666\n");
});

test("an import that the compiler adds makes the file ineligible", LIMIT, async (t) => {
  const source = `${EXPORTED}export function g() { using r = null; }`;
  const { found, close } = await targets([source], { importHelpers: true, target: "es2022", lib: ["esnext"] });
  t.after(close);
  assert.match(found[0]!.javascript!, /from "tslib"/);
  const got = await eligibility(found[0]!);
  assert.match("reason" in got ? got.reason : "", /JavaScript contains an import/);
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
  name: "f", span, parameters: [x], locals: [], returnType: "bigint", body: [], fields: [], effects: [],
  requires: [{ id: "requires[0]", expression: bin(">", X, lit(0n)), span }],
  ensures: [
    { id: "ensures[0]", expression: bin("<", R, lit(100n)), span },
    { id: "ensures[1]", expression: bin("===", R, X), span },
  ],
};

const big = (value: bigint) => ({ type: "bigint" as const, value: String(value) });
const identity = { image: `docker.io/library/node@sha256:${"a".repeat(64)}`, moduleSha256: "b".repeat(64), harnessSha256: "c".repeat(64) };
const returned = (value: bigint): Outcome => ({ returned: big(value) });
const threw = (name: string, message: string): Outcome => ({ threw: { name, message } });

// The targets here have no records, so each input of a request is a list of values.
const scalars = (request: ReplayRequest) => request.inputs as Value[][];
const input = (values: Value[]) => ({ arguments: values, objects: [] });

// The stand-in container: each input returns itself unless `outcome` says otherwise.
function container(outcome: (value: bigint, index: number) => Outcome | null = returned, failure: ReplayResult["failure"] = null) {
  const calls: ReplayRequest[] = [];
  const run = (request: ReplayRequest): Promise<ReplayResult> => {
    calls.push(request);
    const outcomes = scalars(request).map((input, i) => outcome(BigInt(input[0]!.value as string), i));
    return Promise.resolve({ identity, started: true, outcomes, failure });
  };
  return { calls, run };
}

const TARGET = targets([EXPORTED]);
test.after(async () => (await TARGET).close());

type Extra = Partial<Omit<ReplayOptions, "model" | "witness" | "recorded" | "userInputs">> &
  { viperNames?: string[]; witness?: Value[]; recorded?: Value[]; userInputs?: Value[][] };

async function replay({ viperNames = ["v0_x"], witness, recorded, userInputs = [], ...extra }: Extra = {}) {
  const { parameters } = extra.fn ?? fn;
  return replayTarget({
    fn, target: (await TARGET).found[0]!, counterexamples: [], folder: "/work",
    model: viperNames.map((name, i) => ({ name, type: parameters[i]!.type as ValueType })),
    witness: witness && input(witness), recorded: recorded && input(recorded), userInputs: userInputs.map(input), ...extra,
  });
}
const valid = loadSchema("replay");
const values = (request: ReplayRequest) => scalars(request).map((input) => BigInt(input[0]!.value as string));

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
  assert.deepEqual(got.replay, { status: "no_violation_found", executionIdentity: identity });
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
    assert.deepEqual(got.replay, { status: "failed", executionIdentity: identity }, JSON.stringify(outcome));
    assert.match(got.problem!, /\S/);
    assert.equal(valid(got.record), null);
  }
});

test("a violation wins over a failure, and a failure over no violation", LIMIT, async () => {
  const late = container((value, i) => (i === 0 ? null : returned(i === 1 ? 500n : value)), "timeout");
  assert.equal((await replay({ run: late.run })).replay.status, "violation_found");
  for (const failure of ["timeout", "output_limit", "exit", "invalid_output", "incomplete"] as const) {
    const got = await replay({ run: container(returned, failure).run, fn: { ...fn, ensures: [] } });
    assert.deepEqual(got.replay, { status: "failed", executionIdentity: identity });
    assert.match(got.problem!, new RegExp(failure));
  }
  const broken = await replay({ run: () => Promise.reject(new Error("no such program")) });
  assert.deepEqual(broken.replay, { status: "failed" });
  assert.match(broken.problem!, /no such program/);
  assert.equal(broken.record, undefined);
});

// R-SEC-04: a container that ran is identified, also when it printed no line.
test("a program past its limit without a line keeps its identity and replay.json", LIMIT, async (t) => {
  const state = mkdtempSync(join(tmpdir(), "viper-ts-stand-in-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  // A removal ends the client, as it does with a real container.
  writeFileSync(join(state, "rm-kills"), "");
  const path = fileURLToPath(new URL("../replay/fixtures/engine.sh", import.meta.url));
  const engine = { name: "podman" as const, version: "stand-in", path, env: { STATE: state } };
  const got = await replay({
    folder: mkdtempSync(join(state, "work-")),
    run: (request) => replayInContainer(engine, identity.image, { ...request, timeoutMs: 500 }),
  });
  assert.equal(got.replay.status, "failed");
  assert.match(got.problem!, /timeout/);
  assert.equal(valid(got.record), null);
  assert.deepEqual(got.replay.executionIdentity, got.record!.executionIdentity);
  assert.ok(got.record!.runs.length > 0 && got.record!.runs.every((one) => one.noResult));
});

test("decide() accepts the violation", LIMIT, async () => {
  const got = await replay({ run: container(() => returned(500n)).run });
  const silverSpan = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 };
  const run = {
    outcome: "timeout" as const, result: null, resultBytes: null, failure: "stopped", exitCode: null, elapsedMs: 1, budget: 1,
    options: [], log: Buffer.alloc(0),
  };
  const decision = decide({
    method: "m_f", postconditions: ["ensures[0]", "ensures[1]"], rules: [], enabledRules: new Set(),
    obligations: fn.ensures.map((clause, i) => ({ id: `postcondition:${i}`, kind: "postcondition", clauseId: clause.id, sourceSpan: span, silverSpan, origin: "contract", sourceSha256: "a".repeat(64) })),
    nonVacuity: { method: "candidate", status: "witness_found", witness: [big(1n)], limitReached: false }, main: { run, members: ["m_f"] }, replay: got.replay,
  });
  assert.equal(decision.status, "VIOLATION");
});

test("the time left for the analysis limits the compiler that reads the JavaScript", LIMIT, async () => {
  const failed = (error: unknown) => (error as { reasonCode?: string }).reasonCode === "COMPILER_FAILED";
  await assert.rejects(replay({ run: container().run, analysisLimitMs: 0 }), failed);
  await assert.rejects(eligibility((await TARGET).found[0]!, { analysisLimitMs: 0 }), failed);
});

test("a recorded witness is tried first", LIMIT, async () => {
  const stand = container();
  await replay({ run: stand.run, recorded: [big(33n)], counterexamples: [{ v0_x: "5" }, { v0_x: "33" }] });
  assert.deepEqual(values(stand.calls[0]!).slice(0, 2), [33n, 5n]);
  assert.equal(values(stand.calls[0]!).filter((value) => value === 33n).length, 1);
  // A bundle can come from another person: a recorded witness must satisfy the preconditions too.
  await replay({ run: stand.run, recorded: [big(-3n)] });
  assert.ok(!values(stand.calls[1]!).includes(-3n));
});

// A signal handler runs from the event loop, as an immediate does.
test("the event loop gets a turn between inputs and between results", LIMIT, async () => {
  const seen: boolean[] = [];
  let handled = false;
  const first = () => {
    handled = false;
    setImmediate(() => { handled = true; });
  };
  const input = (text: string, read: () => void) => [{ type: "bigint" as const, get value() { read(); return text; } }];
  let reads = 0;
  const userInputs = [input("5", () => { if (reads++ === 0) first(); }), input("6", () => { if (seen.length === 0) seen.push(handled); })];
  const outcome = (read: () => void): Outcome => ({ get returned() { read(); return big(1n); } });
  let judged = 0;
  await replay({
    userInputs, fn: { ...fn, ensures: [] },
    run: (request) => Promise.resolve({
      identity, started: true, failure: null,
      outcomes: request.inputs.map((_, i) =>
        i === 0 ? outcome(() => { if (judged++ === 0) first(); }) : i === 1 ? outcome(() => { if (seen.length === 1) seen.push(handled); }) : returned(1n)),
    }),
  });
  assert.deepEqual(seen, [true, true]);
});

test("the event loop gets a turn between the clauses of one input and of one result", LIMIT, async () => {
  let count = 0;
  let next: NodeJS.Immediate | undefined;
  const start = () => {
    clearImmediate(next);
    count = 0;
    next = setImmediate(function tick() {
      count += 1;
      next = setImmediate(tick);
    });
  };
  const fifty = (list: string, expression: Expression) =>
    Array.from({ length: 50 }, (_, i) => ({ id: `${list}[${i}]`, expression, span }));
  let started = false;
  const five = [{ type: "bigint" as const, get value() { if (!started) start(); started = true; return "5"; } }];
  const seen: number[] = [];
  await replay({
    userInputs: [five],
    fn: { ...fn, requires: fifty("requires", bin("===", X, lit(5n))), ensures: fifty("ensures", bin("===", R, X)) },
    run: (request) => {
      seen.push(count);
      start();
      return container().run(request);
    },
  });
  seen.push(count);
  clearImmediate(next);
  assert.ok(seen.every((turns) => turns >= 49), String(seen));
});

// Design "Limits": 8 MiB for all inputs of a target together, each value counting its text and 100 bytes.
const TEXT_LIMIT = 8 * 1024 * 1024;
const textOf = (inputs: ReplayRequest["inputs"]) =>
  (inputs as Value[][]).reduce((sum, input) => sum + input.reduce((of, { value }) => of + String(value).length + 100, 0), 0);
const many = (count: number, literal: bigint): FunctionIr => ({
  ...fn, requires: [], ensures: [],
  parameters: Array.from({ length: count }, (_, index) => ({ kind: "parameter", index, name: `p${index}`, type: "bigint" })),
  body: [{ kind: "return", value: lit(literal), span }],
});
const names = (count: number) => Array.from({ length: count }, (_, i) => `v${i}_p${i}`);
const ones = (count: number) => Object.fromEntries(names(count).map((name) => [name, "1"]));
const LEFT_OUT = /inputs were left out/;
const SKIPPED = /longer than 128 KiB were skipped/;

test("1,000 parameters with a long literal stay under the limit, after Silicon's input", LIMIT, async () => {
  const stand = container((value) => returned(value));
  const got = await replay({
    run: stand.run, fn: many(1000, BigInt("7".repeat(10_000))), viperNames: names(1000), counterexamples: [ones(1000)],
  });
  const [request] = stand.calls;
  assert.ok(textOf(request!.inputs) <= TEXT_LIMIT);
  // Every generated input holds the literal many times, and is too long for one input.
  assert.deepEqual(request!.inputs, [Array(1000).fill(big(1n))]);
  assert.match(got.problem!, SKIPPED);
});

test("950 parameters with small values give a record that can be saved", LIMIT, async () => {
  const stand = container((value) => returned(value));
  const got = await replay({ run: stand.run, fn: many(950, 7n) });
  assert.ok(textOf(stand.calls[0]!.inputs) <= TEXT_LIMIT);
  assert.ok(stand.calls[0]!.inputs.length > 50);
  assert.ok(Buffer.byteLength(JSON.stringify(got.record)) < 64 * 1024 * 1024);
  assert.deepEqual(got.replay, { status: "no_violation_found", executionIdentity: identity });
  assert.match(got.problem!, LEFT_OUT);
});

// One parameter and a value that counts `size` bytes with the 100 for the value.
const sized = (size: number, digit = "9") => [{ type: "bigint" as const, value: digit.repeat(size - 100) }];
const free: FunctionIr = { ...fn, requires: [], ensures: [] };
// Design "Limits": 128 KiB for one input. 64 such inputs fill the total.
const ONE = 128 * 1024;
const full = (count: number) => Array.from({ length: count }, (_, i) => sized(ONE, "1").map((v) => ({ ...v, value: `${100 + i}${v.value.slice(3)}` })));

test("the inputs fill the total limit, and one byte more is left out", LIMIT, async () => {
  const exact = container(() => returned(1n));
  const got = await replay({ run: exact.run, fn: free, userInputs: full(64) });
  assert.equal(exact.calls[0]!.inputs.length, 64);
  assert.match(got.problem!, LEFT_OUT);
  for (const [size, count] of [[200, 65], [201, 64]] as const) {
    const stand = container(() => returned(1n));
    await replay({ run: stand.run, fn: free, userInputs: [...full(63), sized(ONE - 200, "3"), sized(size, "4")] });
    assert.equal(stand.calls[0]!.inputs.length, count);
  }
});

test("no input is added after the first that does not fit", LIMIT, async () => {
  const stand = container(() => returned(1n));
  await replay({ run: stand.run, fn: free, userInputs: [...full(63), sized(ONE - 200, "3"), sized(300, "4"), sized(101, "5")] });
  assert.equal(stand.calls[0]!.inputs.length, 64);
});

test("one input of Silicon at the limit runs, and a longer one is skipped", LIMIT, async () => {
  for (const [size, runs] of [[ONE, true], [ONE + 1, false]] as const) {
    const stand = container(() => returned(1n));
    const got = await replay({ run: stand.run, fn: free, counterexamples: [{ v0_x: sized(size)[0]!.value }, { v0_x: "7" }] });
    assert.equal(SKIPPED.test(got.problem ?? ""), !runs);
    assert.deepEqual(stand.calls[0]!.inputs.slice(0, runs ? 2 : 1), runs ? [sized(size), [big(7n)]] : [[big(7n)]]);
  }
});

test("a generated input at the limit runs, and a longer one is skipped", LIMIT, async () => {
  for (const [size, runs] of [[ONE, true], [ONE + 1, false]] as const) {
    const literal = 5n * 10n ** BigInt(size - 101);
    const stand = container(() => returned(1n));
    await replay({ run: stand.run, fn: { ...free, body: [{ kind: "return", value: lit(literal), span }] } });
    assert.deepEqual(stand.calls[0]!.inputs[0], [big(runs ? literal : 0n)]);
  }
});

test("a repeat and an input that breaks a precondition take no room", LIMIT, async () => {
  const stand = container(() => returned(1n));
  const second: Variable = { ...x, index: 1, name: "y" };
  const positive: FunctionIr = {
    ...free, parameters: [x, second],
    requires: [{ id: "requires[0]", expression: bin(">", { kind: "variable", variable: second, type: "bigint", span }, lit(0n)), span }],
  };
  const tall = (digit: string, y: bigint) => [{ type: "bigint" as const, value: digit.repeat(ONE / 2 - 300) }, big(y)];
  // 63 full inputs leave room for two of half the size.
  const before = Array.from({ length: 63 }, (_, i) => [big(BigInt(`${100 + i}${"0".repeat(ONE - 204)}`)), big(1n)]);
  await replay({ run: stand.run, fn: positive, viperNames: ["v0_x", "v1_y"], userInputs: [...before, tall("1", 1n), tall("1", 1n), tall("2", -1n), tall("3", 1n)] });
  assert.deepEqual(stand.calls[0]!.inputs.slice(63), [tall("1", 1n), tall("3", 1n)]);
});

test("a violation counts although inputs were left out", LIMIT, async () => {
  const got = await replay({
    run: container((value) => returned(value + 1n)).run, fn: { ...free, ensures: [fn.ensures[1]!] },
    userInputs: [[big(5n)], ...full(64)],
  });
  assert.equal(got.replay.status, "violation_found");
  assert.match(got.problem!, LEFT_OUT);
});

test("a returned value longer than 128 KiB is no usable result", LIMIT, async () => {
  const bounded: FunctionIr = { ...free, ensures: [fn.ensures[0]!] };
  const long = (size: number) => BigInt("9".repeat(size));
  const over = (other: bigint) => container((_, i) => returned(i === 0 ? long(ONE + 1) : i === 1 ? other : 1n));
  const at = await replay({ run: container((_, i) => returned(i === 0 ? long(ONE) : 1n)).run, fn: bounded });
  assert.deepEqual(at.replay.concreteOutcome, { returned: big(long(ONE)) });
  const none = await replay({ run: over(1n).run, fn: bounded });
  assert.equal(none.replay.status, "failed");
  assert.match(none.problem!, /without a usable result/);
  const stand = over(200n);
  const other = await replay({ run: stand.run, fn: bounded });
  assert.deepEqual([other.replay.status, other.replay.witness], ["violation_found", stand.calls[0]!.inputs[1]]);
});

// The checks walk the whole file on the main thread, so the file of the target has a limit for replay.
test("a file longer than 1,048,576 UTF-16 units is not replayed", LIMIT, async (t) => {
  const sized = (length: number) => `${EXPORTED}\n//${"x".repeat(length - EXPORTED.length - 3)}`;
  const { found, close } = await targets([sized(1_048_576), sized(1_048_577)]);
  t.after(close);
  assert.deepEqual(await eligibility(found[0]!), { exportName: "f" });
  assert.deepEqual(await eligibility(found[1]!), { reason: "the file is longer than 1,048,576 UTF-16 units" });
});

test("a skipped input is named also when no input is left to run", LIMIT, async () => {
  const stand = container();
  const long = sized(ONE + 1)[0]!.value;
  // Only the value of Silicon's counterexample meets the precondition, and it is too long for one input.
  const only: FunctionIr = { ...free, requires: [{ id: "requires[0]", expression: bin("===", X, lit(BigInt(long))), span }] };
  const got = await replay({ run: stand.run, fn: only, counterexamples: [{ v0_x: long }] });
  assert.equal(stand.calls.length, 0);
  assert.deepEqual(got.replay, { status: "no_violation_found" });
  assert.match(got.problem!, SKIPPED);
});

// The problem goes into the receipt, which is made to be passed on.
test("why replay could not run names no folder", LIMIT, async () => {
  const problem = async (error: Error) => (await replay({ run: () => Promise.reject(error), fn: free })).problem;
  const spawn = Object.assign(new Error("spawn /home/u/podman ENOENT"), { code: "ENOENT", syscall: "spawn /home/u/podman" });
  assert.equal(await problem(spawn), "Replay could not run: containerPath in the host configuration cannot be started: ENOENT");
  const open = Object.assign(new Error("EACCES: permission denied, open '/home/u/x'"), { code: "EACCES", syscall: "open" });
  assert.equal(await problem(open), "Replay could not run: EACCES");
  assert.equal(await problem(new Error("bad folder /home/u/x")), "Replay could not run: bad folder <path>");
});

test("the notes on inputs follow the reason why replay failed", LIMIT, async () => {
  const userInputs = [sized(ONE + 1), ...full(64)];
  const limited = await replay({ run: container(() => returned(1n), "timeout").run, fn: free, userInputs });
  const thrown = await replay({ run: () => Promise.reject(new Error("no engine")), fn: free, userInputs });
  for (const [got, reason] of [[limited, /^Replay did not finish: .*timeout/], [thrown, /^Replay could not run: no engine/]] as const) {
    assert.equal(got.replay.status, "failed");
    assert.match(got.problem!, reason);
    assert.match(got.problem!, SKIPPED);
    assert.match(got.problem!, LEFT_OUT);
  }
});

// An engine that runs the module of the work folder on this computer, without any confinement.
const UNCONFINED = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "run") {
  const folder = args.find((one) => one.startsWith("--mount=")).match(/src=([^,]+)/)[1];
  const request = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  import(folder + "/module.mjs").then((module) => request.inputs.forEach((input, index) => {
    try {
      const value = module[request.export](...input.map((one) => BigInt(one.value)));
      console.log(JSON.stringify({ index, returned: { type: "bigint", value: String(value) } }));
    } catch ({ name, message }) {
      console.log(JSON.stringify({ index, threw: { name, message } }));
    }
  }));
}
`;

test("the test run of replay sees from inside that nothing confines it", LIMIT, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-engine-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "engine");
  writeFileSync(path, UNCONFINED, { mode: 0o755 });
  const engine = { name: "podman" as const, version: "1", path, env: { SECRET_TOKEN: "s3cret-value", http_proxy: "user:pw@host" } };
  const found: string[] = [];
  assert.equal(await probeReplay(engine, "image", undefined, undefined, (what) => found.push(what)), "not_confined");
  // Names only: the value of a variable may be the secret.
  assert.match(found.join(), /environment variable "SECRET_TOKEN"/);
  assert.doesNotMatch(found.join(), /s3cret|user:pw/);
});
