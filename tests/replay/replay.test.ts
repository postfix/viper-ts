// verify with the real proof tools and a real container: what replay reports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { readBundle } from "../../src/evidence/bundle.ts";
import type { TargetResult } from "../../src/evidence/receipt.ts";
import type { HostEnvironment } from "../../src/process.ts";
import { numberText, type Value } from "../../src/values.ts";
import { verify } from "../../src/verify.ts";
import { FALSE_CASES } from "../backend/fixtures/heap.ts";
import { hostTools } from "../backend/helpers/tools.ts";
import { ALL_CAPABILITIES } from "../unit/helpers/gates.ts";

const LIMIT = { timeout: 900_000 };
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
// CI runs this file once with each engine.
const containerEngine = process.env.VIPER_TS_CONTAINER_ENGINE ?? "podman";
const containerPath = process.env.VIPER_TS_CONTAINER_PATH ?? `/usr/bin/${containerEngine}`;

/** `loop` has the invariant clauses of the one `while` of the source. */
interface Case { source: string; symbol?: string; requires?: string[]; ensures: string[]; effects?: string[]; loop?: string[] }

/** `w a.value` or `r b.value`, as in the heap fixtures. */
const effect = (text: string) => {
  const [mode, path] = text.split(" ");
  const [root, field] = path!.split(".");
  return { root, field, mode: mode === "w" ? "write" : "read" };
};

// A Z3 that never answers, so the runner is stopped at its time limit on any machine.
function silentZ3(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-replay-z3-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const z3Path = join(folder, "z3");
  writeFileSync(z3Path, "#!/bin/sh\nexec sleep 600\n", { mode: 0o755 });
  return z3Path;
}

const COUNT = "export function count(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }";

// A project with one file for each case, and a run of verify over all of them.
// `files` are sources that no target is in.
async function run(t: TestContext, cases: Record<string, Case>, more: { z3Path?: string; timeoutMs?: number; witnesses?: object[]; files?: Record<string, string> } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-replay-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
    return join(dir, path);
  };
  write("app/tsconfig.json", "{}");
  write("app/src/types.ts", "export type T = bigint;\n");
  for (const [name, { source }] of Object.entries(cases)) write(`app/src/${name}.ts`, `${source}\n`);
  for (const [name, source] of Object.entries(more.files ?? {})) write(`app/src/${name}.ts`, `${source}\n`);
  // Where the one loop stands, as a contract names it.
  const invariants = (source: string, clauses: string[] | undefined) => {
    if (!clauses) return [];
    const startByte = source.indexOf("while");
    return [{ loop: { startByte, endByte: source.indexOf("}", startByte) + 1 }, clauses }];
  };
  const targets = Object.entries(cases).map(([name, { source, symbol = "f", requires = [], ensures, effects = [], loop }]) =>
    ({ file: `src/${name}.ts`, symbol, requires, ensures, effects: effects.map(effect), invariants: invariants(source, loop) }));
  // A case that imports `count` brings in this file and its target, after those of the cases.
  if (Object.values(cases).some(({ source }) => source.includes('"./count.js"'))) {
    write("app/src/count.ts", `${COUNT}\n`);
    targets.push({
      file: "src/count.ts", symbol: "count", requires: ["n >= 0n"], ensures: ["result === n"], effects: [],
      invariants: invariants(COUNT, ["i <= n"]),
    });
  }
  symlinkSync(join(REPOSITORY, "node_modules"), join(dir, "node_modules"));
  const tools = { ...hostTools(), ...(more.z3Path && { z3Path: more.z3Path }) };
  // The lock file of the project, with the runner that the tests were given: it is not published yet.
  const lock = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));
  const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  lock.tools.runner = { version: "0.1.0", sha256: hash(tools.runnerJarPath), url: "https://example.invalid/runner" };
  if (more.z3Path) lock.tools.z3.sha256 = hash(more.z3Path);
  mkdirSync(join(dir, "work"));
  const { output } = await verify({
    projectFile: join(dir, "app/tsconfig.json"),
    contracts: write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets })),
    ...(more.witnesses && { witnesses: write("app/witnesses.json", JSON.stringify({ schemaVersion: 1, targets: more.witnesses })) }),
    out: join(dir, "out"),
    timeoutMs: more.timeoutMs ?? 60_000,
    lockPath: write("lock.json", JSON.stringify(lock)),
    configPath: write("config.json", JSON.stringify({ schemaVersion: 1, ...tools, containerPath, containerEngine })),
    host: process.env as HostEnvironment,
    workDir: join(dir, "work"),
    openCapabilities: ALL_CAPABILITIES,
  });
  assert.notEqual(output.receipt, null, JSON.stringify(output));
  const { receipt, files } = await readBundle(join(dir, "out"));
  const results = new Map(receipt.targets.map((target) => [target.target.relativePath.slice(4, -3), target]));
  const replayed = (name: string) => {
    const bytes = files.get(`targets/${Object.keys(cases).indexOf(name)}/replay.json`);
    return bytes && JSON.parse(bytes.toString()).runs as { violates: string | null }[];
  };
  return { output, receipt, results, replayed };
}

const big = (value: bigint) => ({ type: "bigint", value: String(value) });
const ABS = "export function f(x: bigint): bigint { return x < 0n ? -x : x; }";

const number = (value: number) => ({ type: "number", value: numberText(value) });

// The parts of a target that say how it ended.
const ended = ({ status, reasonCode, replay }: TargetResult) =>
  [status, reasonCode, replay?.status, (replay?.witness as Value[] | undefined)?.map((found) => String((found as { value?: unknown }).value)), replay?.clauseId];

test("replay confirms a false contract on the compiled function, or says why it cannot run", LIMIT, async (t) => {
  const violation = (witness: string, clause = "ensures[0]") =>
    ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", [witness], clause];
  const unavailable = ["NOT_PROVED", "OBLIGATION_REJECTED", "unavailable", undefined, undefined];
  const cases: Record<string, Case> = {
    positive: { source: ABS, ensures: ["result > 0n"] },
    unusual: {
      source: "export function f(x: bigint): bigint { return x * 2n === 246913578n ? 0n : x; }",
      ensures: ["result === x"],
    },
    both: { source: "export function f(x: bigint): bigint { return x; }", ensures: ["result > x", "result < x"] },
    renamed: { source: ABS.replace("export ", "") + "\nexport { f as positive };", ensures: ["result > 0n"] },
    // An awaiting importer calls an export named `then`, with arguments of its own, so such a target is refused
    // before any proof, also alone: see replaced.test.ts.
    then: { symbol: "then", source: ABS.replace("function f(", "function then("), ensures: ["result > 0n"] },
    division: { source: "export function f(x: bigint): bigint { return 1n / x; }", ensures: ["result === result"] },
    vacuous: { source: ABS, requires: ["x > 0n", "x < 0n"], ensures: ["result > 0n"] },
    variable: { source: `let one = 1n;\n${ABS}`, ensures: ["result > 0n"] },
    // A constant with a literal is no other code: Node runs the file (M5 design, "Replay and witnesses").
    constant: { source: `const one = 1n;\n${ABS}`, ensures: ["result > 0n"] },
    reexport: { source: `export type { T } from "./types.js";\n${ABS}`, ensures: ["result > 0n"] },
    typed: { source: `import { type T } from "./types.js";\n${ABS}`, ensures: ["result > 0n"] },
  };
  const { results, replayed } = await run(t, cases);
  assert.deepEqual(Object.fromEntries([...results].map(([name, target]) => [name, ended(target)])), {
    positive: violation("0"),
    unusual: violation("123456789"),
    both: violation("0"),
    renamed: violation("0"),
    then: ["UNSUPPORTED", "UNSUPPORTED_SYNTAX", undefined, undefined, undefined],
    division: ["VIOLATION", "RUNTIME_ERROR", "violation_found", ["0"], null],
    vacuous: ["INPUT_ERROR", "VACUOUS_CONTRACT", undefined, undefined, undefined],
    variable: unavailable,
    constant: violation("0"),
    // These two import only types: Node loads no other file for them, so replay runs them.
    reexport: violation("0"),
    typed: violation("0"),
  });
  assert.deepEqual(results.get("positive")!.replay!.concreteOutcome, { returned: big(0n) });
  assert.equal(replayed("both")![0]!.violates, "ensures[0]");
  assert.equal(replayed("variable"), undefined);
  assert.equal(replayed("vacuous"), undefined);
});

test("replay runs violations after a loop and through a callee in another file, not behind a false invariant", LIMIT, async (t) => {
  const caller = 'import { count } from "./count.js";\nexport function f(n: bigint): bigint { return count(n); }';
  const loop = "export function f(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }";
  const requires = ["n >= 0n"];
  const { results } = await run(t, {
    after: { source: loop, requires, ensures: ["result === n + 1n"], loop: ["i <= n"] },
    early: { source: loop, requires, ensures: ["result === n"], loop: ["i > 0n"] },
    across: { source: caller, requires, ensures: ["result === n + 1n"] },
    proved: { source: caller, requires, ensures: ["result === n"] },
  });
  const violation = ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", ["0"], "ensures[0]"];
  assert.deepEqual(ended(results.get("after")!), violation);
  assert.deepEqual(ended(results.get("across")!), violation);
  const early = results.get("early")!;
  assert.deepEqual([early.status, early.reasonCode], ["NOT_PROVED", "INVARIANT_FALSE"]);
  assert.notEqual(early.replay?.status, "violation_found");
  assert.equal(results.get("proved")!.status, "PROVED");
});

// Design "Replay eligibility": the module gets one more export, of the function that was proved.
test("a function that its file does not export is replayed, and only when the file cannot give another one", LIMIT, async (t) => {
  const hidden = ABS.replace("export ", "");
  const loop = "function f(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }";
  const requires = ["n >= 0n"];
  const positive = (source: string) => ({ source, ensures: ["result > 0n"] });
  const cases: Record<string, Case> = {
    hidden: positive(`${hidden}\nexport {};`),
    // A local variable of the same name hides the function only where it stands.
    shadowed: positive(`${hidden}\nexport function g(): bigint { const f = 1n; return f; }`),
    exported: positive(ABS),
    looped: { source: `${loop}\nexport {};`, requires, ensures: ["result === n + 1n"], loop: ["i <= n"] },
    across: {
      source: 'import { count } from "./count.js";\nfunction f(n: bigint): bigint { return count(n); }\nexport {};',
      requires, ensures: ["result === n + 1n"],
    },
    script: positive(hidden),
    assigned: positive(`${hidden}\n(f as any) = 1n;\nexport {};`),
    evaluated: positive(`${hidden}\nexport function g(): unknown { return eval("f = null"); }`),
    taken: positive(`${hidden}\nfunction g(x: bigint): bigint { return 1n; }\nexport { g as f };`),
  };
  const { results, replayed } = await run(t, cases);
  const violation = ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", ["0"], "ensures[0]"];
  const refused = ["UNSUPPORTED", "UNSUPPORTED_SYNTAX", undefined, undefined, undefined];
  assert.deepEqual(Object.fromEntries([...results].filter(([name]) => name !== "count").map(([name, target]) => [name, ended(target)])), {
    hidden: violation, shadowed: violation, exported: violation, looped: violation,
    // Known loss (doc/support.md, "Known problems"): `eval("f = null")` of another file, evaluated.ts, refuses the
    // import that across.ts calls, since 82a1bfc. Node changes no import there, so a violation should be shown.
    across: ["UNSUPPORTED", "UNSUPPORTED_CALL", undefined, undefined, undefined],
    script: refused, assigned: refused, evaluated: refused, taken: refused,
  });
  const added = (name: string) => results.get(name)!.replay!.executionIdentity!.addedExport;
  assert.deepEqual(["hidden", "shadowed", "exported", "looped"].map(added), ["f", "f", undefined, "f"]);
  for (const name of ["across", "script", "assigned", "evaluated", "taken"]) assert.equal(replayed(name), undefined);
});

// The added export must not let a project load that Node refuses, and a type is no other export under the name.
test("an added export is refused where another file imports the name, and a type under the name leaves it", LIMIT, async (t) => {
  // `f` calls nothing, but its file imports a file, which leads to the file that asks for `name`.
  const source = (other: string) =>
    `import { g } from "./${other}.js";\nfunction f(x: bigint): bigint { return x < 0n ? -x : x; }\nexport function h(): bigint { return g(); }`;
  const imported = (line: string) => `// @ts-ignore\n${line}\nexport function g(): bigint { return 1n; }`;
  const positive = (text: string) => ({ source: text, ensures: ["result > 0n"] });
  const cases: Record<string, Case> = {
    imported: positive(source("asks")),
    passedOn: positive(source("passes")),
    harmless: positive(source("fine")),
    typed: positive(`interface T { x: bigint }\n${ABS.replace("export ", "")}\nexport { T as f };`),
  };
  const { results } = await run(t, cases, {
    files: {
      asks: `${imported('import { f } from "./imported.js";')}\nexport function k(): bigint { return f(1n); }`,
      passes: imported('export { f as z } from "./passedOn.js";'),
      fine: imported('import { h } from "./harmless.js";') + "\nexport function k(): bigint { return h(); }",
    },
  });
  const violation = ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", ["0"], "ensures[0]"];
  const unavailable = ["NOT_PROVED", "OBLIGATION_REJECTED", "unavailable", undefined, undefined];
  assert.deepEqual(Object.fromEntries([...results].map(([name, target]) => [name, ended(target)])),
    { imported: unavailable, passedOn: unavailable, harmless: violation, typed: violation });
  for (const [name, file] of [["imported", "asks"], ["passedOn", "passes"]] as const) {
    assert.match(results.get(name)!.diagnostics.map(({ message }) => message).join("\n"),
      new RegExp(`src/${file}\\.ts imports that name from its file, which Node refuses`));
  }
  assert.equal(results.get("typed")!.replay!.executionIdentity!.addedExport, "f");
});

test("a false contract whose proof runs out of time is still replayed", LIMIT, async (t) => {
  const { results } = await run(t, { positive: { source: ABS, ensures: ["result > 0n"] } }, { z3Path: silentZ3(t), timeoutMs: 1000 });
  const target = results.get("positive")!;
  assert.equal(target.backend!.decision, "timeout");
  assert.deepEqual(ended(target), ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", ["0"], "ensures[0]"]);
});

test("replay confirms violations that need -0 and NaN", LIMIT, async (t) => {
  const cases: Record<string, Case> = {
    // 0 meets the clause and -0 breaks it: the two differ in their digits only.
    zero: { source: "export function f(x: number): number { return 1 / x; }", requires: ["x === 0"], ensures: ["result === 1 / 0"] },
    nan: { source: "export function f(x: number): boolean { return x === x; }", ensures: ["result"] },
  };
  const { results } = await run(t, cases);
  const violation = (value: number) =>
    ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", [number(value).value], "ensures[0]"];
  assert.deepEqual(Object.fromEntries([...results].map(([name, target]) => [name, ended(target)])),
    { zero: violation(-0), nan: violation(NaN) });
});

test("after a timeout, an input of the witness file shows a violation that no tried value does", LIMIT, async (t) => {
  // The rounding of the product gives a discount above the price for this price only.
  const source = "export function f(price: number, percent: number): number {\n" +
    "  let discount = price * percent / 100;\n  if (discount > 50) { discount = 50; }\n  return price - discount;\n}";
  const contract = {
    source, requires: ["price >= 0 && price <= 1_000_000", "percent >= 0 && percent <= 100"], ensures: ["result >= 0"],
  };
  const input = [number(11.884899125710964), number(100)];
  const { results } = await run(t, { discount: contract },
    { z3Path: silentZ3(t), timeoutMs: 1000, witnesses: [{ file: "src/discount.ts", symbol: "f", inputs: [input] }] });
  const target = results.get("discount")!;
  assert.equal(target.backend!.decision, "timeout");
  assert.deepEqual(ended(target),
    ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", input.map(({ value }) => value), "ensures[0]"]);
});

// Records: the objects of a witness, and what the compiled function did with their fields.
const object = (id: string, value: bigint) => ({ id, fields: { value: big(value) } });
const reference = (ref: string) => ({ type: "record", ref });
const shared = (value: bigint) => ({ arguments: [reference("o0"), reference("o0")], objects: [object("o0", value)] });

test("replay shows a violation that needs one object, and a write or a read that no effect allows", LIMIT, async (t) => {
  const { results } = await run(t, {
    update: FALSE_CASES.update,
    // The value stays the same: only the write breaks the contract.
    same: FALSE_CASES.writeReader,
    read: {
      source: "interface Cell { value: bigint }\nexport function f(a: Cell, b: Cell): bigint { a.value = 1n; return b.value; }",
      effects: ["w a.value"], ensures: ["a.value === 1n"],
    },
  });
  const update = results.get("update")!;
  assert.deepEqual([update.status, update.reasonCode, update.replay!.clauseId], ["VIOLATION", "POSTCONDITION_VIOLATED", "ensures[0]"]);
  const witness = update.replay!.witness as ReturnType<typeof shared>;
  assert.deepEqual([witness.arguments, witness.objects.map(({ id }) => id)], [[reference("o0"), reference("o0")], ["o0"]]);
  for (const [name, effect, objects] of [
    ["same", { operation: "write", object: "o0", field: "value" }, ["o0"]],
    // With one object the effect on `a` covers the read, so the witness has two.
    ["read", { operation: "read", object: "o1", field: "value" }, ["o0", "o1"]],
  ] as const) {
    const { status, reasonCode, replay } = results.get(name)!;
    assert.deepEqual([status, reasonCode, replay!.clauseId, replay!.effect], ["VIOLATION", "EFFECT_VIOLATED", null, effect], name);
    assert.deepEqual((replay!.witness as ReturnType<typeof shared>).objects.map(({ id }) => id), objects, name);
  }
});

test("after a timeout, an object of the witness file shows a violation that no tried value does", LIMIT, async (t) => {
  // Only a root that no list of values holds breaks the clause, and only when both arguments are one object.
  const contract = {
    source: "interface Cell { value: bigint }\nexport function f(a: Cell, b: Cell): bigint { a.value = a.value; return b.value; }",
    effects: ["w a.value", "r b.value"],
    ensures: ["a !== b || result * result !== 15241578750190521n"],
  };
  const input = shared(123456789n);
  const { results } = await run(t, { square: contract },
    { z3Path: silentZ3(t), timeoutMs: 1000, witnesses: [{ file: "src/square.ts", symbol: "f", inputs: [input] }] });
  const target = results.get("square")!;
  assert.equal(target.backend!.decision, "timeout");
  assert.deepEqual([target.status, target.reasonCode, target.replay!.witness], ["VIOLATION", "POSTCONDITION_VIOLATED", input]);
});
