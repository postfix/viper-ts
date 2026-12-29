import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decide } from "../../src/decision.ts";
import { probeReplay, replayInContainer, writeWorkFolder, type Outcome, type ReplayRequest, type ReplayResult } from "../../src/evidence/container.ts";
import { eligibility, replayTarget, type ReplayOptions } from "../../src/evidence/replay.ts";
import { openProject, type ProjectTarget } from "../../src/frontend/project.ts";
import { loadSchema } from "../../src/json.ts";
import type { BinaryOperator, Expression, FunctionIr, ValueType, Variable } from "../../src/lower/ir.ts";
import type { ReplayModules } from "../../src/evidence/container.ts";
import type { Value } from "../../src/values.ts";
import { DIRECT } from "../../src/confine.ts";
import { HANG_MS } from "./helpers/hang.ts";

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
  [`${EXPORTED}const y = 1n;`, "f"],
  [`${EXPORTED}const y = 1n + 1n;`, null],
  [`${EXPORTED}let y = 1n;`, null],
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
  writeFileSync(join(dir, "src/lib.ts"), "export function g(x: bigint): bigint { return x; }\n"
    + "export function f(x: bigint): bigint { return x; }\nexport default g;\n");
  // Modules that only a declaration names.
  writeFileSync(join(dir, "src/pkg.d.ts"), ["pkg", "lib.ts"].map((name) => `declare module "${name}" { export const g: any; }\n`).join(""));
  files.forEach((source, i) => writeFileSync(join(dir, `src/t${i}.ts`), source));
  const project = await openProject({ projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip", start: DIRECT });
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

// A target that the file does not export gets a line behind the compiled JavaScript.
const NOT_EXPORTED = [
  `${F}export {};`,
  `${F}export function g() { return 1n; }`,
  `${F}export type { f };`,
  `${F}export { type f };`,
  // A type export is not in the compiled file, so the name is free there.
  `${F}function g() {}\nexport type { g as f };`,
];

test("a target that its file does not export is eligible under its own name, with an added export", LIMIT, async (t) => {
  const taken = [`${F}function g() {}\nexport { g as f };`, `${F}function g() {}\nexport { g as "f" };`];
  const other = [`${F}const y = 1n + 1n;\nexport {};`, `${F}f(1n);\nexport {};`, `${F}export function g() { return import("./values.ts"); }`];
  // A file with no import and no export runs as a script, where an added export would make it a module.
  other.push(F);
  const { found, close } = await targets([...NOT_EXPORTED, ...taken, ...other]);
  t.after(close);
  const got = await Promise.all(found.map((target) => eligibility(target, { start: DIRECT })));
  assert.deepEqual(got.slice(0, NOT_EXPORTED.length), NOT_EXPORTED.map(() => ({ exportName: "f", addedExport: "f" })));
  assert.deepEqual(got.slice(NOT_EXPORTED.length, NOT_EXPORTED.length + taken.length),
    taken.map(() => ({ reason: "f is not exported, and the file exports something else under that name" })));
  for (const one of got.slice(NOT_EXPORTED.length + taken.length)) assert.ok("reason" in one, JSON.stringify(one));
});

test("the added export is a line of its own behind the unchanged JavaScript of the compiler", LIMIT, async (t) => {
  const { found, close } = await targets([`${F}export {};`]);
  t.after(close);
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const code = "function f(x) { return x; }";
  const endings = [`${code}\n`, code, `${code} // a comment`, `${code}\n//# sourceMappingURL=t0.js.map`, `${code}\r\n`];
  for (const [i, javascript] of endings.entries()) {
    const stand = container();
    await replayTarget({
      fn, target: { ...found[0]!, javascript }, counterexamples: [], folder: "/work", userInputs: [], start: DIRECT,
      model: [{ name: "v0_x", type: "bigint" }], run: stand.run,
    });
    const [request] = stand.calls;
    const module = Buffer.from(request!.module).toString();
    assert.equal(module, `${javascript}\nexport { f };\n`);
    assert.equal(request!.export, "f");
    writeFileSync(join(dir, `m${i}.mjs`), module);
    const loaded = await import(pathToFileURL(join(dir, `m${i}.mjs`)).href);
    assert.equal(loaded.f(7n), 7n, module);
  }
});

test("the identity names the added export, and only that of a target that needs one", LIMIT, async (t) => {
  const { found, close } = await targets([`${F}export {};`, `${F}export { f as positive };`, EXPORTED]);
  t.after(close);
  for (const [i, added] of ["f", undefined, undefined].entries()) {
    const stand = container((value) => returned(value + 1n));
    const got = await replayTarget({
      fn, target: found[i]!, counterexamples: [], folder: "/work", userInputs: [], start: DIRECT,
      model: [{ name: "v0_x", type: "bigint" }], run: stand.run,
    });
    assert.equal(got.replay.status, "violation_found");
    assert.deepEqual(got.replay.executionIdentity, { ...identity, ...(added && { addedExport: added }) });
    assert.deepEqual(got.record!.executionIdentity, got.replay.executionIdentity);
    assert.equal(valid(got.record), null);
    if (!added) assert.deepEqual(Buffer.from(stand.calls[0]!.module).toString(), found[i]!.javascript);
  }
});

test("only a file that runs nothing when it loads is eligible", LIMIT, async (t) => {
  const { found, close } = await targets(FILES.map(([source]) => source));
  t.after(close);
  for (const [i, [source, name]] of FILES.entries()) {
    const got = await eligibility(found[i]!, { start: DIRECT });
    assert.equal("exportName" in got ? got.exportName : null, name, `${source}: ${JSON.stringify(got)}`);
  }
});

test("the compiled JavaScript is checked by its syntax tree", LIMIT, async (t) => {
  const { found, close } = await targets([EXPORTED]);
  t.after(close);
  const code = "export function f(x) { return x; }\n";
  const of = (javascript?: string) => eligibility({ ...found[0]!, javascript }, { start: DIRECT });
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
  const got = await eligibility(found[0]!, { start: DIRECT });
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
  const got = await eligibility(found[0]!, { start: DIRECT });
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
  name: "f", span, parameters: [x], locals: [], returnType: "bigint", callees: [], body: [], fields: [], effects: [],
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
    const outcomes = scalars(request).map((input, i) => outcome(BigInt((input[0] as { value: string }).value), i));
    return Promise.resolve({ identity: { ...identity, files: [] }, started: true, outcomes, failure });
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
    fn, target: (await TARGET).found[0]!, counterexamples: [], folder: "/work", start: DIRECT,
    model: viperNames.map((name, i) => ({ name, type: parameters[i]!.type as ValueType })),
    witness: witness && input(witness), recorded: recorded && input(recorded), userInputs: userInputs.map(input), ...extra,
  });
}
const valid = loadSchema("replay");

test("replay returns the container start, also of a container that did not run", LIMIT, async () => {
  const start = { program: "<container program>", arguments: ["run"], environment: {} };
  const { run } = container();
  const ran = await replay({ run: async (request) => ({ ...await run(request), start }) });
  const failed = await replay({ run: async (request) => ({ ...await run(request), start, started: false, engineFailed: true }) });
  assert.deepEqual([ran.start, failed.start, failed.record], [start, start, undefined]);
});
const values = (request: ReplayRequest) => scalars(request).map((input) => BigInt((input[0] as { value: string }).value));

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
  assert.deepEqual(await replay({ run: stand.run, fn: never }), { replay: { status: "no_violation_found" }, inputs: [], unsuggested: "NO_COUNTEREXAMPLE", outcomes: [] });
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

// Node's message names no operator, so the violation counts only where the trace reaches a negative exponent.
test("a negative exponent is a violation without a clause, when the trace of the input reaches one", LIMIT, async () => {
  const power: FunctionIr = { ...fn, requires: [], ensures: [], body: [{ kind: "return", value: bin("**", lit(2n), X), span }] };
  const message = "undefined must be positive";
  const stand = container((value) => (value < 0n ? threw("RangeError", message) : returned(2n ** (value % 8n))));
  const got = await replay({ run: stand.run, fn: power, counterexamples: [{ v0_x: "(- 3)" }] });
  assert.deepEqual(got.replay, {
    status: "violation_found", witness: [big(-3n)], concreteOutcome: { threw: { name: "RangeError", message } },
    clauseId: null, executionIdentity: identity,
  });
  assert.equal(valid(got.record), null);
  assert.equal(got.record!.runs[0]!.violates, "negative-exponent");
  // The same error from a target without a power is none that the proof models.
  const other = await replay({ run: stand.run, fn: { ...power, body: [{ kind: "return", value: X, span }] }, counterexamples: [{ v0_x: "(- 3)" }] });
  assert.equal(other.replay.status, "failed");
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
    run: async (request) => {
      const ran = await replayInContainer(engine, identity.image, { ...request, timeoutMs: 500 });
      // What invocations.json says of the container: no name, folder or value of this computer.
      const { program, arguments: given, environment, inputSha256 } = ran.start!;
      assert.deepEqual([program, environment], ["<container program>", { STATE: "<STATE>" }]);
      assert.ok(given.includes("--name=<container>") && given.includes("--mount=type=bind,src=<temporary folder>,dst=/work,readonly"));
      assert.match(inputSha256!, /^[0-9a-f]{64}$/);
      assert.doesNotMatch(JSON.stringify(ran.start), new RegExp(state));
      return ran;
    },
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
    method: "m_f", postconditions: ["ensures[0]", "ensures[1]"], effects: [], needed: [], calls: [], loops: [], lowered: [], invariants: [], callees: [], divisions: [], rules: [], enabledRules: new Set(),
    obligations: fn.ensures.map((clause, i) => ({ id: `postcondition:${i}`, kind: "postcondition", clauseId: clause.id, sourceSpan: span, silverSpan, origin: "contract", sourceSha256: "a".repeat(64) })),
    nonVacuity: { method: "candidate", status: "witness_found", witness: [big(1n)], limitReached: false }, main: { run, members: ["m_f"] }, replay: got.replay,
  });
  assert.equal(decision.status, "VIOLATION");
});

test("the time left for the analysis limits the compiler that reads the JavaScript", LIMIT, async () => {
  const failed = (error: unknown) => (error as { reasonCode?: string }).reasonCode === "COMPILER_FAILED";
  await assert.rejects(replay({ run: container().run, analysisLimitMs: 0 }), failed);
  await assert.rejects(eligibility((await TARGET).found[0]!, { start: DIRECT, analysisLimitMs: 0 }), failed);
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
      identity: { ...identity, files: [] }, started: true, failure: null,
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
  (inputs as Value[][]).reduce((sum, input) => sum + input.reduce((of, found) => of + String((found as { value?: unknown }).value).length + 100, 0), 0);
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
    const got = await replay({
      run: stand.run, fn: free, inputDomain: [{ name: "x", type: "bigint" }],
      counterexamples: [{ v0_x: sized(size)[0]!.value }, { v0_x: "7" }],
    });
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
  assert.deepEqual(await eligibility(found[0]!, { start: DIRECT }), { exportName: "f" });
  assert.deepEqual(await eligibility(found[1]!, { start: DIRECT }), { reason: "the file is longer than 1,048,576 UTF-16 units" });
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

// Records (M3 design "Judging"): a has a write effect on value, b only a read effect.
const cellVariable = (index: number): Variable => ({ kind: "parameter", index, name: "ab"[index]!, type: "record", fields: ["value"] });
const fieldOf = (index: number, state: "entry" | "current"): Expression =>
  ({ kind: "field", object: cellVariable(index), field: "value", type: "bigint", state, span });
const effect = (i: number, parameter: number, mode: "read" | "write") => ({ id: `effects[${i}]`, parameter, field: "value", mode, span });
const records: FunctionIr = {
  name: "f", span, parameters: [cellVariable(0), cellVariable(1)], locals: [], returnType: "bigint", callees: [], body: [],
  fields: [{ name: "value", type: "bigint" }], effects: [effect(0, 0, "write"), effect(1, 1, "read")], requires: [], ensures: [],
};
const object = (id: string, value: bigint) => ({ id, fields: { value: big(value) } });
const reference = (ref: string) => ({ type: "record" as const, ref });
const apart = { arguments: [reference("o0"), reference("o1")], objects: [object("o0", 3n), object("o1", 4n)] };
const shared = { arguments: [reference("o0"), reference("o0")], objects: [object("o0", 3n)] };
const access = (operation: "read" | "write" | "other", id: string, field = "value") => ({ operation, object: id, field });
type Records = Extract<ReplayRequest["inputs"][number], { objects: unknown }>;
// What a function that does nothing prints.
const idle = ({ objects }: Records): Outcome => ({ returned: big(0n), heap: objects as Outcome['heap'] & object, accesses: [], agree: true });

// Replays `first` before every generated input, which does nothing.
async function replayRecords(first: Records, outcome: Outcome, fn: FunctionIr = records, resultBudget?: number) {
  const run = (request: ReplayRequest): Promise<ReplayResult> => Promise.resolve({
    identity: { ...identity, files: [] }, started: true, failure: null,
    outcomes: (request.inputs as Records[]).map((one, i) => (i === 0 ? outcome : idle(one))),
  });
  const got = await replayTarget({ fn, target: (await TARGET).found[0]!, start: DIRECT, counterexamples: [], model: [], folder: "/work", userInputs: [first], run, resultBudget });
  assert.equal(valid(got.record), null);
  assert.deepEqual(got.record!.runs[0]!.input, first);
  return got;
}
const changed = (value: bigint, ...more: ReturnType<typeof access>[]): Outcome =>
  ({ returned: big(0n), heap: [object("o0", value), object("o1", 4n)], accesses: more, agree: true });

test("an input with objects that did only what the effects allow is no violation", LIMIT, async () => {
  const got = await replayRecords(apart, changed(9n, access("read", "o0"), access("write", "o0"), access("read", "o1")));
  assert.deepEqual(got.replay, { status: "no_violation_found", executionIdentity: identity });
  assert.equal(got.problem, undefined);
});

test("each fault of a line with objects gives no usable result, never a violation", LIMIT, async () => {
  const good = changed(9n, access("write", "o0"), access("write", "o1"));
  // As it is, it is a violation: b is only read.
  assert.equal((await replayRecords(apart, good)).replay.status, "violation_found");
  const { heap: _, ...noHeap } = good;
  const { accesses: __, ...noAccesses } = good;
  const { agree: ___, ...noAgree } = good;
  const flag = { type: "boolean" as const, value: true };
  const bad: Outcome[] = [
    noHeap, noAccesses, noAgree, { ...good, agree: false },
    { ...good, accesses: [...good.accesses!, access("other", "o0")] },
    { ...good, accesses: [...good.accesses!, access("read", "o2")] },
    { ...good, accesses: [...good.accesses!, access("read", "o0", "other")] },
    { ...good, accesses: [...good.accesses!, access("read", "o0", "constructor")] },
    { ...good, heap: [object("o0", 9n)] },
    { ...good, heap: [object("o0", 9n), object("o1", 4n), object("o2", 4n)] },
    { ...good, heap: [object("o0", 9n), object("o0", 9n)] },
    { ...good, heap: [object("o0", 9n), { id: "o1", fields: {} }] },
    { ...good, heap: [object("o0", 9n), { id: "o1", fields: { value: big(4n), extra: big(1n) } }] },
    { ...good, heap: [object("o0", 9n), { id: "o1", fields: { value: flag } }] },
    // A field changed, and no write of it was seen.
    changed(9n, access("read", "o0"), access("write", "o1")),
    { returned: big(0n) },
    { threw: { name: "RangeError", message: "Division by zero" } },
    { threw: { name: "RangeError", message: "Division by zero" }, heap: apart.objects, accesses: [], agree: false },
  ];
  for (const outcome of bad) {
    const got = await replayRecords(apart, outcome);
    assert.deepEqual(got.replay, { status: "failed", executionIdentity: identity }, JSON.stringify(outcome));
    assert.equal(got.record!.runs[0]!.violates, null, JSON.stringify(outcome));
  }
});

test("an input without objects takes no line with objects", LIMIT, async () => {
  for (const extra of [{ heap: [] }, { accesses: [] }, { agree: true }]) {
    const got = await replay({ run: container((value) => ({ ...returned(value), ...extra })).run, fn: { ...fn, ensures: [] } });
    assert.equal(got.replay.status, "failed", JSON.stringify(extra));
  }
});

test("a final heap of 128 KiB is used, and one byte more is not", LIMIT, async () => {
  // 100 for the object, then the name, the digits and 100 for the value.
  for (const [digits, status] of [[128 * 1024 - 205, "no_violation_found"], [128 * 1024 - 204, "failed"]] as const) {
    const long = BigInt("9".repeat(digits));
    const one = { arguments: [reference("o0"), reference("o0")], objects: [object("o0", 3n)] };
    const got = await replayRecords(one, { returned: big(0n), heap: [object("o0", long)], accesses: [access("write", "o0")], agree: true });
    assert.equal(got.replay.status, status);
  }
});

test("a write through an alias of a writer is allowed, and a write of the same value through a reader is not", LIMIT, async () => {
  const written: Outcome = { returned: big(0n), heap: shared.objects, accesses: [access("write", "o0")], agree: true };
  assert.equal((await replayRecords(shared, written)).replay.status, "no_violation_found");
  const through = changed(3n, access("read", "o1"), access("write", "o1"), access("write", "o0"));
  const got = await replayRecords(apart, through);
  assert.deepEqual(got.replay, {
    status: "violation_found", witness: apart, clauseId: null, effect: access("write", "o1"), executionIdentity: identity,
    concreteOutcome: { returned: big(0n), heap: through.heap!, accesses: through.accesses! as never },
  });
  assert.equal(got.record!.runs[0]!.violates, "undeclared-access");
});

test("a read needs an effect of either mode on the same object and field", LIMIT, async () => {
  const none: FunctionIr = { ...records, effects: [effect(0, 0, "write")] };
  const read = changed(3n, access("read", "o0"), access("read", "o1"));
  assert.deepEqual((await replayRecords(apart, read, none)).replay.effect, access("read", "o1"));
  const other: FunctionIr = { ...records, effects: [{ ...effect(0, 0, "write"), field: "other" }] };
  assert.deepEqual((await replayRecords(apart, read, other)).replay.effect, access("read", "o0"));
});

test("a division by zero comes before a false clause, and a false clause before an undeclared access", LIMIT, async () => {
  const ensures = [{ id: "ensures[0]", expression: bin("===", fieldOf(0, "current"), fieldOf(0, "entry")), span }];
  const fn: FunctionIr = { ...records, ensures };
  const all = changed(9n, access("write", "o0"), access("write", "o1"));
  const clause = await replayRecords(apart, all, fn);
  assert.deepEqual([clause.replay.clauseId, clause.replay.effect], ["ensures[0]", undefined]);
  assert.equal(clause.record!.runs[0]!.violates, "ensures[0]");
  assert.deepEqual(clause.replay.concreteOutcome, { returned: big(0n), heap: all.heap, accesses: all.accesses });
  const threw: Outcome = { threw: { name: "RangeError", message: "Division by zero" }, heap: all.heap!, accesses: all.accesses!, agree: true };
  const division = await replayRecords(apart, threw, fn);
  assert.deepEqual(division.replay, {
    status: "violation_found", witness: apart, clauseId: null, executionIdentity: identity,
    concreteOutcome: { threw: { name: "RangeError", message: "Division by zero" } },
  });
  // Another error is one that the proof does not model.
  const other = await replayRecords(apart, { ...threw, threw: { name: "TypeError", message: "no" } }, fn);
  assert.equal(other.replay.status, "failed");
});

// Repeats are told by the whole input: these two give the same values to a and b.
test("two equal objects and one shared object are two inputs, and both run", LIMIT, async () => {
  const equal = { arguments: [reference("o0"), reference("o1")], objects: [object("o0", 3n), object("o1", 3n)] };
  const one = { arguments: [reference("o0"), reference("o0")], objects: [object("o0", 3n)] };
  const stand = { inputs: [] as Records[] };
  await replayTarget({
    fn: records, target: (await TARGET).found[0]!, start: DIRECT, counterexamples: [], model: [], folder: "/work", userInputs: [equal, one],
    run: (request) => {
      stand.inputs = request.inputs as Records[];
      return Promise.resolve({ identity: { ...identity, files: [] }, started: true, failure: null, outcomes: stand.inputs.map(idle) });
    },
  });
  assert.deepEqual(stand.inputs.slice(0, 2), [equal, one]);
});

// The compiled function, the harness and the judging together, without a container: the source is this test's own.
test("records through the harness: one shared object breaks a false clause, and a reader's write is found", LIMIT, async (t) => {
  const cell = "{ value: bigint }";
  const source = (body: string) => `export function f(a: ${cell}, b: ${cell}): bigint { ${body} }`;
  const bodies = ["a.value = a.value + 1n; return b.value;", "b.value = b.value; return 0n;"];
  const { found, close } = await targets(bodies.map(source));
  t.after(close);
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-replay-harness-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (request: ReplayRequest): Promise<ReplayResult> => {
    writeWorkFolder(dir, request.module);
    // No round of the harness ends with the clock, so the lines come in the order of the inputs.
    const stdout = execFileSync(process.execPath, ["--import", CLOCK, join(dir, "harness.mjs")], {
      input: JSON.stringify({ schemaVersion: 1, export: request.export, inputs: request.inputs }), encoding: "utf8", timeout: HANG_MS,
    });
    const outcomes = stdout.trimEnd().split("\n").map((line) => {
      const { index: _, ...outcome } = JSON.parse(line);
      return outcome as Outcome;
    });
    return Promise.resolve({ identity: { ...identity, files: [] }, started: true, outcomes, failure: null });
  };
  const replayed = async (i: number, fn: FunctionIr) => {
    const got = await replayTarget({ fn, target: found[i]!, start: DIRECT, counterexamples: [], model: [], folder: "/work", userInputs: [], run });
    assert.equal(valid(got.record), null);
    return got.replay;
  };
  const result: Expression = { kind: "variable", variable: { kind: "result", index: -1, name: "result", type: "bigint" }, type: "bigint", span };
  const ensures = [{ id: "ensures[0]", expression: bin("===", result, fieldOf(1, "entry")), span }];
  const update = await replayed(0, { ...records, ensures });
  assert.deepEqual([update.status, update.clauseId, update.witness], ["violation_found", "ensures[0]", shared0]);
  const write = await replayed(1, records);
  assert.deepEqual([write.status, write.clauseId, write.effect], ["violation_found", null, access("write", "o1")]);
});
const shared0 = { arguments: [reference("o0"), reference("o0")], objects: [object("o0", 0n)] };

// The limit of evaluation work (design "Work of evaluation"). A clause of many nodes that is true.
const costlyTrue = (count: number): Expression => {
  let clause = bin("===", X, X);
  for (let i = 0; i < count; i++) clause = bin("&&", clause, bin("===", X, X));
  return clause;
};
const UNCHECKED = /preconditions .* limit of evaluation work/;
const UNJUDGED = /postconditions .* limit of evaluation work/;

test("inputs whose preconditions are past the limit of work are not run, and replay is not without a violation", LIMIT, async () => {
  // Every input would break the clause.
  const stand = container(() => returned(500n));
  const slow: FunctionIr = { ...fn, requires: [{ id: "requires[0]", expression: costlyTrue(100), span }] };
  const none = await replay({ run: stand.run, fn: slow, workBudget: 100 });
  assert.deepEqual(none.replay, { status: "failed" });
  assert.match(none.problem!, UNCHECKED);
  assert.equal(stand.calls.length, 0);
  // With work for two of them, those two run, and with no violation replay has not finished.
  const two = container((value) => returned(value));
  const got = await replay({ run: two.run, fn: { ...slow, ensures: [] }, workBudget: 1000 });
  assert.equal(two.calls[0]!.inputs.length, 2);
  assert.deepEqual(got.replay, { status: "failed", executionIdentity: identity });
  assert.match(got.problem!, UNCHECKED);
  assert.match(got.problem!, /Replay did not finish: inputs that were not checked/);
  assert.doesNotMatch(got.problem!, /without a usable result/);
  // A violation among them counts.
  assert.equal((await replay({ run: stand.run, fn: slow, workBudget: 1000 })).replay.status, "violation_found");
});

test("each source of inputs has work of its own", LIMIT, async () => {
  const stand = container();
  const slow: FunctionIr = {
    ...fn, ensures: [],
    requires: [{ id: "requires[0]", expression: bin("||", bin("===", X, lit(-7n)), costlyTrue(100)), span }],
  };
  await replay({ run: stand.run, fn: slow, counterexamples: [{ v0_x: "5" }], userInputs: [[big(-7n)]], workBudget: 100 });
  // Silicon's input is past the limit. The witness file's and the first candidate, -7 both, run once.
  assert.deepEqual(stand.calls[0]!.inputs, [[big(-7n)]]);
});

// The value of x decides how much of the clause is read: for 500n it is past a limit that 5n stays within.
const costlyAbove: Expression = bin("||", bin("<", X, lit(100n)), costlyTrue(100));
const judged: FunctionIr = {
  ...fn, requires: [], ensures: [{ id: "ensures[0]", expression: costlyAbove, span }, { ...fn.ensures[0]!, id: "ensures[1]" }],
};
const verdicts = (got: Awaited<ReturnType<typeof replay>>) =>
  got.record!.runs.map(({ input, violates, pastLimit }) => [((input as Value[])[0] as { value: unknown }).value, violates, pastLimit ?? false]);

test("a result whose postconditions are past the limit of work is marked, never as nothing broken", LIMIT, async () => {
  const stand = container(() => returned(500n));
  const none = await replay({ run: stand.run, fn: judged, resultBudget: 100 });
  assert.deepEqual(none.replay, { status: "failed", executionIdentity: identity });
  assert.match(none.problem!, UNJUDGED);
  assert.ok(none.record!.runs.every((run) => run.violates === null && run.pastLimit === true));
  assert.equal(valid(none.record), null);
  for (const forged of [{ pastLimit: false }, { violates: "ensures[0]" }]) {
    assert.notEqual(valid({ ...none.record!, runs: [{ ...none.record!.runs[0]!, ...forged }] }), null);
  }
});

test("the judgment of a result depends on that result only, not on the others or their order", LIMIT, async () => {
  const stand = container(() => returned(500n));
  const run = (witness?: Value[]) =>
    replay({ run: stand.run, fn: judged, userInputs: [[big(500n)], [big(5n)]], witness, resultBudget: 200 });
  const without = verdicts(await run());
  assert.deepEqual(without.slice(0, 2), [["500", null, true], ["5", "ensures[1]", false]]);
  // With one more input in front, or with another first, each input gets the same answer.
  const expected = new Map(without.map(([value, ...verdict]) => [value, verdict]));
  for (const [value, ...verdict] of [...verdicts(await run([big(501n)])), ...verdicts(await run([big(5n)]))]) {
    if (expected.has(value)) assert.deepEqual(verdict, expected.get(value), String(value));
  }
});

test("an access that the effects do not allow is a violation also when the postconditions are past the limit", LIMIT, async () => {
  const reads = bin("===", fieldOf(0, "current"), fieldOf(0, "current"));
  let many = reads;
  for (let i = 0; i < 100; i++) many = bin("&&", many, reads);
  const slow: FunctionIr = { ...records, ensures: [{ id: "ensures[0]", expression: many, span }] };
  // b is only read, so this write breaks the contract.
  const got = await replayRecords(apart, changed(3n, access("write", "o1")), slow, 100);
  assert.equal(got.replay.status, "violation_found");
  assert.deepEqual([got.record!.runs[0]!.violates, got.record!.runs[0]!.pastLimit], ["undeclared-access", true]);
});

// Replay across files (M4 design "Replay across files"). The files that modulesOf gives are written by hand.
const LIB = "export function g(x) { return x; }\n";
const oneFile = (javascript = LIB, more: Partial<ReplayModules> = {}): ReplayModules => ({
  files: [{ name: "m1.mjs", path: "src/lib.ts", javascript }],
  links: [["module.mjs", "./lib.ts", "m1.mjs"]],
  ...more,
});
const CALLS = 'import { g } from "./lib.ts";\nexport function f(x: bigint): bigint { return g(x); }\n';

const ACROSS: [string, string | null][] = [
  [CALLS, "f"],
  ['import { g as h } from "./lib.ts";\nexport function f(x: bigint): bigint { return h(x); }\n', "f"],
  [`export { g } from "./lib.ts";\n${EXPORTED}`, "f"],
  [`import type { T } from "./types.ts";\nexport type { T } from "./types.ts";\n${EXPORTED}`, "f"],
  // A re-export names a function of another file: the name of the target is that of its own file.
  [`export { g as h, g as f2 } from "./lib.ts";\n${F}export { f as k };`, "k"],
  [`export { f as h } from "./lib.ts";\n${F}export { f as k };`, "k"],
  [`import g from "./lib.ts";\n${EXPORTED}`, null],
  [`import g, { g as h } from "./lib.ts";\n${EXPORTED}`, null],
  [`import * as m from "./lib.ts";\n${EXPORTED}`, null],
  [`import "./lib.ts";\n${EXPORTED}`, null],
  [`import { g } from "pkg";\n${EXPORTED}`, null],
  [`import { g } from "lib.ts";\n${EXPORTED}`, null],
  [`import { g } from "./lib.ts" with { type: "json" };\n${EXPORTED}`, null],
  [`export * from "./lib.ts";\n${EXPORTED}`, null],
  [`export * as m from "./lib.ts";\n${EXPORTED}`, null],
  [`export { g } from "pkg";\n${EXPORTED}`, null],
  [`${CALLS}const y = 1n + 1n;`, null],
  [`${CALLS}const y = 1n;`, "f"],
  [`${CALLS}export function h() { return import("./lib.ts"); }`, null],
];

test("a file with named imports and re-exports by relative paths is eligible with its modules", LIMIT, async (t) => {
  const { found, close } = await targets(ACROSS.map(([source]) => source), { module: "esnext" });
  t.after(close);
  for (const [i, [source, name]] of ACROSS.entries()) {
    const linked = oneFile();
    const got = await eligibility(found[i]!, { start: DIRECT, modules: linked });
    assert.equal("exportName" in got ? got.exportName : null, name, `${source}: ${JSON.stringify(got)}`);
  }
  // Without the modules such a file is as before.
  assert.deepEqual(await eligibility(found[0]!, { start: DIRECT }), { reason: "the file has more than functions and types" });
});

test("the compiled JavaScript of each file has no import but the linked ones, and runs nothing", LIMIT, async (t) => {
  const { found, close } = await targets([CALLS]);
  t.after(close);
  const of = async (javascript: string, modules = oneFile()) => {
    const got = await eligibility({ ...found[0]!, javascript }, { start: DIRECT, modules });
    return "exportName" in got;
  };
  const code = 'import { g } from "./lib.ts";\nexport function f(x) { return g(x); }\n';
  assert.equal(await of(code), true);
  assert.equal(await of(`${code}export { g as h } from "./lib.ts";`), true);
  for (const javascript of [
    code.replace("./lib.ts", "./other.ts"), `import { a } from "node:fs";\n${code}`, `import g2 from "./lib.ts";\n${code}`,
    `import * as m from "./lib.ts";\n${code}`, `import "./lib.ts";\n${code}`, `${code}export * from "./lib.ts";`,
    `${code}export { a } from "./other.ts";`, `${code}g(1n);`, `${code}function h() { return import("./lib.ts"); }`,
    `import { g as k } from "./lib.ts" with { type: "json" };\n${code}`,
  ]) {
    assert.equal(await of(javascript), false, javascript);
  }
  // Each of the other files by itself, with the links of its own.
  assert.equal(await of(code, oneFile(`${LIB}export const y = -1n, z = null;`)), true);
  assert.equal(await of(`${code}const y = 1n;`), true);
  for (const javascript of [`${LIB}g(1n);`, `${LIB}const y = g(1n);`, `${LIB}let y = 1n;`, `import { f } from "./t0.ts";\n${LIB}`, "export function g( {"]) {
    assert.equal(await of(code, oneFile(javascript)), false, javascript);
  }
  const back = oneFile(`import { f } from "./t0.ts";\n${LIB}`, {
    links: [["module.mjs", "./lib.ts", "m1.mjs"], ["m1.mjs", "./t0.ts", "module.mjs"]],
  });
  assert.equal(await of(code, back), true);
});

// M5 design "Replay and witnesses": a file, and its JavaScript, can have `const` statements with literals.
test("a file with constants of literals is eligible", LIMIT, async (t) => {
  const literals = `const a = 1n, b = -2, c = "s" as const, d = (true), e = null, g = undefined;\nexport ${EXPORTED.replace("export ", "")}`;
  const computed = ["const y = 1n + 1n;", "const y = Math.PI;", "const y = BigInt(1);", "let y = 1n;", "var y = 1n;", "const y = { a: 1n };",
    "const y = `a`;", "const y = -true;"];
  const { found, close } = await targets([literals, `export const k = 5n;\n${EXPORTED}`, ...computed.map((line) => `${line}\n${EXPORTED}`)]);
  t.after(close);
  const got = await Promise.all(found.map((target) => eligibility(target, { start: DIRECT })));
  assert.deepEqual(got.map((one) => "exportName" in one), [true, true, ...computed.map(() => false)], JSON.stringify(got));
});

test("at most 100 files are loaded", LIMIT, async (t) => {
  const { found, close } = await targets([CALLS]);
  t.after(close);
  const of = async (others: number) => {
    const files = Array.from({ length: others }, (_, i) => ({ name: `m${i + 1}.mjs`, path: `src/m${i + 1}.ts`, javascript: LIB }));
    return "exportName" in (await eligibility(found[0]!, { start: DIRECT, modules: oneFile(LIB, { files }) }));
  };
  assert.equal(await of(99), true);
  assert.equal(await of(100), false);
});

// The targets of the profile m4: with a call or with a loop. The others keep the receipts of M3.
const helper: FunctionIr = { ...fn, name: "g", ensures: [] };
const calling: FunctionIr = { ...fn, callees: [{ file: "src/lib.ts", symbol: "g", target: 1, fn: helper }] };
const looping: FunctionIr = {
  ...fn,
  body: [{
    kind: "if", condition: lit(1n), span, elseBody: [],
    thenBody: [{ kind: "loop", index: 0, form: "while", test: [], condition: lit(0n), body: [], update: [], invariants: [], scope: [], span }],
  }],
};

test("the identity names the other files of the run for a loop, a call or an imported file, and else not", LIMIT, async (t) => {
  // The compiler drops the import of a type, so Node loads no file for it.
  const types = `import { T } from "./types.ts";\nexport function f(x: bigint): T { return x; }\n`;
  const { found, close } = await targets([CALLS, types]);
  t.after(close);
  const files = [{ name: "package.json", sha256: "d".repeat(64) }];
  const run = (request: ReplayRequest): Promise<ReplayResult> => Promise.resolve({
    identity: { ...identity, files }, started: true, failure: null, outcomes: scalars(request).map(([value]) => ({ returned: value! })),
  });
  const none: ReplayModules = { files: [], links: [] };
  const rows: [string, Extra, object][] = [
    ["neither", { fn }, identity],
    ["a call", { fn: calling }, { ...identity, files }],
    ["a loop", { fn: looping }, { ...identity, files }],
    ["an imported file", { fn, target: found[0]!, modules: () => Promise.resolve(oneFile()) }, { ...identity, files }],
    // Only an import of types: Node loads nothing for it, so the run has no file of the project to name.
    ["an import that Node does not load", { fn, target: found[1]!, modules: () => Promise.resolve(none) }, identity],
  ];
  for (const [what, extra, expected] of rows) {
    const got = await replay({ run, ...extra, fn: { ...extra.fn!, ensures: [] } });
    assert.deepEqual(got.replay.executionIdentity, expected, what);
    assert.deepEqual(got.record!.executionIdentity, expected, what);
  }
});

test("the modules are asked for only when the file imports, and go to the container", LIMIT, async (t) => {
  const { found, close } = await targets([CALLS, EXPORTED]);
  t.after(close);
  let asked = 0;
  const modules = () => (asked++, Promise.resolve(oneFile()));
  const stand = container();
  for (const target of [fn, calling]) await replay({ run: stand.run, fn: target, target: found[0]!, modules });
  assert.deepEqual([asked, stand.calls[0]!.modules, stand.calls[1]!.modules], [2, oneFile(), oneFile()]);
  await replay({ run: stand.run, target: found[1]!, modules });
  assert.deepEqual([asked, "modules" in stand.calls[2]!], [2, false]);
});

test("a run that is refused before it loads anything is as in M3 for a target without a loop and a call", LIMIT, async (t) => {
  const { found, close } = await targets([CALLS]);
  t.after(close);
  const stand = container();
  const without = await replay({ run: stand.run, target: found[0]! });
  assert.equal(without.problem, "Replay does not run this file: the file has more than functions and types");
  const refusals: ReplayModules[] = [oneFile(`${LIB}g(1n);`), oneFile(LIB, { links: [] })];
  for (const modules of [{ reason: "a path is not relative" }, ...refusals]) {
    const got = await replay({ run: stand.run, target: found[0]!, modules: () => Promise.resolve(modules) });
    assert.deepEqual(got, without);
  }
  // A target with a call is told why its files cannot be loaded.
  const told = await replay({
    run: stand.run, fn: calling, target: found[0]!, modules: () => Promise.resolve({ reason: "a path is not relative" }),
  });
  assert.equal(told.problem, "Replay does not run this file: a path is not relative");
  assert.equal(stand.calls.length, 0);
});

test("the inputs are chosen also when no container runs", LIMIT, async () => {
  const stand = container();
  const options = { counterexamples: [{ v0_x: "5" }] };
  const ran = await replay({ ...options, run: stand.run });
  const target = { ...(await TARGET).found[0]!, javascript: "f();" };
  for (const got of [await replay(options), await replay({ ...options, run: stand.run, target })]) {
    assert.equal(got.replay.status, "unavailable");
    assert.deepEqual(got.inputs, ran.inputs);
    assert.deepEqual(got.outcomes, ran.inputs.map(() => null));
  }
});

// Ends a round of the harness when the target asks for more time than the round gives, not by a clock.
const CLOCK = new URL("fixtures/replay/clock.mjs", import.meta.url).href;

// The harness in plain Node, on a work folder as the container gets it. A run that has an input without an end
// is killed, as the container is.
async function harness(module: string, inputs: unknown[], { modules }: { modules?: ReplayModules } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-harness-"));
  try {
    writeWorkFolder(folder, Buffer.from(module), modules);
    const child = spawn(process.execPath, ["--import", CLOCK, join(folder, "harness.mjs")],
      { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, CLOCK_DIR: folder } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.stdin.end(JSON.stringify({ schemaVersion: 1, export: "f", inputs }));
    const timer = setTimeout(() => child.kill("SIGKILL"), HANG_MS);
    const code = await new Promise<number | null>((done) => child.once("close", done));
    clearTimeout(timer);
    return { code, stderr, lines: stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const line = (index: number, value: bigint) => ({ index, returned: big(value) });
// Stands for a target: a negative input never ends, another one needs that many milliseconds of the clock of
// fixtures/replay/clock.mjs.
const WAITS = `export function f(n) {
  const fs = process.getBuiltinModule("node:fs");
  const [needs, go] = [process.env.CLOCK_DIR + "/needs", process.env.CLOCK_DIR + "/go"];
  // By another name first, so that no half of the number is read.
  fs.writeFileSync(needs + ".part", String(n));
  fs.renameSync(needs + ".part", needs);
  const cell = new Int32Array(new SharedArrayBuffer(4));
  while (n < 0n || !fs.existsSync(go)) Atomics.wait(cell, 0, 0, 5);
  fs.unlinkSync(go);
  return n;
}\n`;

test("a stopped input runs again with more time, and an endless one takes nothing from those that end", LIMIT, async () => {
  const inputs = [[big(0n)], [big(500n)], [big(2000n)], [big(5000n)], [big(-1n)], [big(1n)]];
  const { code, lines } = await harness(WAITS, inputs);
  // The last round has all the time that is left, so the endless input ends with the process.
  assert.equal(code, null);
  // In the order in which they end: one round after the other.
  assert.deepEqual(lines, [line(0, 0n), line(5, 1n), line(1, 500n), line(2, 2000n), line(3, 5000n)]);
});

test("an endless input takes nothing from one behind it that needs two seconds", LIMIT, async () => {
  const { lines } = await harness(WAITS, [[big(1n)], [big(-1n)], [big(2000n)], [big(3n)]]);
  assert.deepEqual(lines, [line(0, 1n), line(3, 3n), line(2, 2000n)]);
});

test("a worker that ends by itself leaves its input without a line, and the next inputs run", LIMIT, async () => {
  const module = `export function f(n) {
    if (n === 1n) process.exit(3);
    if (n === 2n) { const all = []; for (;;) all.push(new Array(100000).fill(1.5)); }
    return n;
  }\n`;
  const { code, lines } = await harness(module, [[big(0n)], [big(1n)], [big(2n)], [big(3n)]]);
  assert.equal(code, 0);
  assert.deepEqual(lines, [line(0, 0n), line(3, 3n)]);
});

test("a module that cannot be loaded ends the harness with an error", LIMIT, async () => {
  const { code, lines } = await harness("export function (", [[big(0n)]]);
  assert.equal(code, 1);
  assert.deepEqual(lines, []);
});

test("the files of a target are loaded by the table, a path that is not in it is refused", LIMIT, async () => {
  const modules: ReplayModules = {
    files: [
      { name: "m1.mjs", path: "src/b.ts", javascript: 'export { h as g } from "./sub/c";\n' },
      { name: "m2.mjs", path: "src/sub/c.ts", javascript: 'import { f } from "../a.js";\nexport function h(x) { return x * 2n; }\n' },
    ],
    links: [["module.mjs", "./b.js", "m1.mjs"], ["m1.mjs", "./sub/c", "m2.mjs"], ["m2.mjs", "../a.js", "module.mjs"]],
  };
  const module = 'import { g } from "./b.js";\nexport function f(x) { return g(x); }\n';
  assert.deepEqual((await harness(module, [[big(21n)]], { modules })).lines, [line(0, 42n)]);
  const refused = await harness(module, [[big(21n)]], { modules: { ...modules, links: modules.links.slice(0, 2) } });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /m2\.mjs imports a path that is not in the table/);
  // Also a file that is there, under its own name in the folder.
  const direct = await harness('import { g } from "./m1.mjs";\nexport function f(x) { return g(x); }\n', [[big(1n)]], { modules });
  assert.equal(direct.code, 1);
});

test("the list of the work folder has every file but the harness and the module, with its hash", () => {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-work-"));
  try {
    const modules = oneFile();
    const written = writeWorkFolder(folder, Buffer.from(EXPORTED), modules);
    const hashOf = (name: string) => createHash("sha256").update(readFileSync(join(folder, name))).digest("hex");
    const others = readdirSync(folder).filter((name) => name !== "harness.mjs" && name !== "module.mjs").sort();
    assert.deepEqual(others, ["harness-worker.mjs", "hooks.mjs", "m1.mjs", "modules.json", "package.json"]);
    assert.deepEqual(written.files, others.map((name) => ({ name, sha256: hashOf(name), ...(name === "m1.mjs" && { path: "src/lib.ts" }) })));
    assert.equal(written.harnessSha256, hashOf("harness.mjs"));
    assert.equal(readFileSync(join(folder, "m1.mjs"), "utf8"), LIB);
    for (const name of readdirSync(folder)) assert.equal(statSync(join(folder, name)).mode & 0o777, 0o644);
    // A name of another form could leave the folder or take the place of one of its files.
    for (const name of ["../m1.mjs", "harness.mjs", "module.mjs", "m0.mjs"]) {
      const bad = { files: [{ name, path: "src/x.ts", javascript: "" }], links: [] };
      assert.throws(() => writeWorkFolder(folder, Buffer.from(""), bad), /file/, name);
    }
    const twice = { files: [...oneFile().files, ...oneFile().files], links: [] };
    assert.throws(() => writeWorkFolder(folder, Buffer.from(""), twice), /file/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("lines are taken in any order, and at most one for each input", LIMIT, async (t) => {
  const state = mkdtempSync(join(tmpdir(), "viper-ts-stand-in-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const path = fileURLToPath(new URL("../replay/fixtures/engine.sh", import.meta.url));
  const engine = { name: "podman" as const, version: "stand-in", path, env: { STATE: state } };
  const printed = async (...lines: object[]) => {
    writeFileSync(join(state, "output"), lines.map((one) => `${JSON.stringify(one)}\n`).join(""));
    const request = { folder: mkdtempSync(join(state, "work-")), module: Buffer.from(EXPORTED), export: "f" };
    const { outcomes, failure } = await replayInContainer(engine, identity.image, { ...request, inputs: [[big(0n)], [big(1n)]] });
    return { outcomes, failure };
  };
  assert.deepEqual(await printed(line(1, 1n), line(0, 0n)), { outcomes: [returned(0n), returned(1n)], failure: null });
  assert.deepEqual(await printed(line(1, 1n), line(1, 5n), line(0, 0n)), { outcomes: [returned(0n), returned(1n)], failure: "invalid_output" });
  assert.deepEqual(await printed(line(2, 2n), line(0, 0n)), { outcomes: [returned(0n), null], failure: "invalid_output" });
});

test("an added export is only written for a name that is an identifier", LIMIT, async (t) => {
  const { found, close } = await targets([`${F}export {};`]);
  t.after(close);
  const got = await eligibility({ ...found[0]!, symbol: "f }; globalThis.x = 1; export { f" }, { start: DIRECT });
  assert.ok("reason" in got);
});

test("a type under the name of a target that is not exported is no value, and the export is added", LIMIT, async (t) => {
  const { found, close } = await targets([
    `interface T { x: bigint }\n${F}export { T as f };`,
    `type T = bigint;\n${F}export { T as f };`,
    `import type { T } from "./types.ts";\n${F}export { T as f };`,
    `const g = 1n;\n${F}export { g as f };`,
  ]);
  t.after(close);
  const got = await Promise.all(found.map((target) => eligibility(target, { start: DIRECT })));
  assert.deepEqual(got.slice(0, 3), Array(3).fill({ exportName: "f", addedExport: "f" }));
  assert.ok("reason" in got[3]!);
});

// Node refuses to load a file that imports a name which its module does not export. With the added export it
// would load.
test("no added export when a loaded file imports or re-exports the name from the target's module", LIMIT, async (t) => {
  const { found, close } = await targets(
    ['import { g } from "./lib.ts";\nfunction f(x: bigint): bigint { return g(x); }\nexport {};\n'], { module: "esnext" });
  t.after(close);
  const lib = (line: string) => oneFile(`${line}\n${LIB}`, {
    links: [["module.mjs", "./lib.ts", "m1.mjs"], ["m1.mjs", "./t0.ts", "module.mjs"], ["m1.mjs", "./other.ts", "m1.mjs"]],
  });
  const of = async (line: string) => eligibility(found[0]!, { start: DIRECT, modules: lib(line) });
  for (const line of [
    'import { f } from "./t0.ts";', 'import { f as k } from "./t0.ts";', 'import { "f" as k } from "./t0.ts";',
    'import { g as k, f as l } from "./t0.ts";', 'export { f } from "./t0.ts";', 'export { f as z } from "./t0.ts";',
  ]) {
    assert.deepEqual(await of(line), {
      reason: "f is not exported, and src/lib.ts imports that name from its file, which Node refuses", always: true,
    }, line);
  }
  // Another name, and the same name from another file.
  for (const line of ['import { h as f } from "./t0.ts";', 'import { f } from "./other.ts";']) {
    assert.deepEqual(await of(line), { exportName: "f", addedExport: "f" }, line);
  }
  // A namespace object would show the new key, and `export *` would pass it on: replay loads neither.
  for (const line of ['import * as m from "./t0.ts";', 'export * from "./t0.ts";']) {
    assert.ok("reason" in (await of(line)), line);
  }
  // The target's file can import from itself.
  const itself = await eligibility({ ...found[0]!, javascript: `import { f as k } from "./t0.ts";\n${found[0]!.javascript}` },
    { start: DIRECT, modules: oneFile(LIB, { links: [["module.mjs", "./lib.ts", "m1.mjs"], ["module.mjs", "./t0.ts", "module.mjs"]] }) });
  assert.deepEqual(itself, { reason: "f is not exported, and its own file imports that name from itself, which Node refuses", always: true });
});

test("a target that is exported keeps its way when a file imports another name", LIMIT, async (t) => {
  const { found, close } = await targets([`import { g } from "./lib.ts";\n${F}export { f as k };\n`], { module: "esnext" });
  t.after(close);
  const modules = oneFile(`import { k } from "./t0.ts";\n${LIB}`, {
    links: [["module.mjs", "./lib.ts", "m1.mjs"], ["m1.mjs", "./t0.ts", "module.mjs"]],
  });
  assert.deepEqual(await eligibility(found[0]!, { start: DIRECT, modules }), { exportName: "k" });
});

// As "the search judges the values in several turns of the event loop" in witness.test.ts (code-review-28).
test("replay judges the values in several turns of the event loop", LIMIT, async () => {
  let turn = 0, running = true;
  const reads: number[] = [];
  const tick = () => { turn++; if (running) setImmediate(tick); };
  const counted: Expression = { kind: "literal", type: "bigint", span, get value() { reads[turn] = (reads[turn] ?? 0) + 1; return -1n; } };
  const square: Expression = { kind: "binary", operator: "*", left: X, right: X, type: "bigint", span };
  const heavy: FunctionIr = {
    ...fn, body: Array.from({ length: 500 }, (_, i) => ({ kind: "return" as const, value: lit(BigInt(10 * i + 5)), span })),
    requires: [{ id: "requires[0]", expression: bin(">", square, counted), span }],
  };
  setImmediate(tick);
  await replay({ run: container().run, fn: heavy });
  running = false;
  const most = Math.max(...reads.filter((n) => n !== undefined));
  assert.ok(most > 0 && most < 500, `${most} reads in one turn`);
});

// Function values design "Replay": their statements load nothing. Only while their gate is open.
test("a file with function values is eligible only while their gate is open, with the export name of each form", LIMIT, async (t) => {
  const g = "const g = (x: bigint): bigint => x;\n";
  const { found, close } = await targets([
    "export const f = (x: bigint): bigint => x;", "const f = function h(x: bigint): bigint { return x; };\nexport {};",
    "const f = (x: bigint): bigint => x;\nexport { f as k };", `${F}${g}export {};`,
    "export default function f(x: bigint): bigint { return x; }",
  ]);
  t.after(close);
  const eligible = (functionValues: boolean) => Promise.all(found.map((target) => eligibility(target, { start: DIRECT, functionValues })));
  assert.deepEqual(await eligible(true), [{ exportName: "f" }, { exportName: "f", addedExport: "f" }, { exportName: "k" },
    { exportName: "f", addedExport: "f" }, { exportName: "default" }]);
  const closed = await eligible(false);
  assert.deepEqual(closed.map((one) => ("reason" in one ? one.reason : one.exportName)),
    [...Array(4).fill("the file has more than functions and types"), "default"]);
});
