// Whole runs of targets that call targets (M4 design "Order of a run" and "Status of a caller"), with a
// stand-in for the runner only.
import { fault, lengths } from "./helpers/callers.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripNodes } from "../../src/silver/map.ts";
import type { Outcome, RunnerError, RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import type { VerifyOptions } from "../../src/verify.ts";
import type { CapabilityId } from "../../src/frontend/capabilities.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";
import { launcher } from "./launcher.ts";

const { verify } = await import("../../src/verify.ts");
const { readBundle } = await import("../../src/evidence/bundle.ts");
const { reproduce } = await import("../../src/reproduce.ts");

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const root = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-callers-")));
after(() => rmSync(root, { recursive: true, force: true }));
const LIMIT = { timeout: 600_000 };

// A runner that answers as Silicon would, with the outcome that `decide` gives for the member of a program.
// "gave_up" and "canceled" stand for a failed proof on which Z3 gave up, and one that reached a resource limit.
type Answer = Outcome | "gave_up";
function standIn(decide: (member: string) => Answer | undefined = () => undefined) {
  // An error at the postcondition, at the position that Silicon gives: without the outermost parentheses. The
  // headers of the callees stand before the checked method.
  const refused = (program: string, member: string): RunnerError[] => program.split("\n").flatMap((line, n, all) =>
    (line.startsWith("  ensures (") && n > all.findIndex((one) => one.startsWith(`method ${member}(`)) ? [{
      kind: "postcondition.violated", reason: "assertion.false", member, message: "",
      start: { line: n + 1, column: line.indexOf("(") + 2 }, end: { line: n + 1, column: line.length },
    }] : []));
  return async (input: RunnerInput): Promise<RunnerRun> => {
    const program = stripNodes(readFileSync(input.programPath, "utf8"));
    // Silicon does not check a method without a body, which is the header of a callee, `m<number>_<name>`.
    const members = [...program.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!).filter((name) => !/^m\d/.test(name));
    const precondition = program.includes("assert false");
    // The probes that follow a proof are refused: tests/unit/caveats.test.ts has the other answers.
    const probes = members.filter((name) => name.startsWith("p_")).map((member): RunnerError => (
      { kind: "postcondition.violated", reason: "assertion.false", member, message: "", start: null, end: null }));
    const answer = probes.length > 0 ? undefined : members.map(decide).find((one) => one !== undefined);
    const given = answer === "gave_up" ? "verification_failure" : answer;
    const errors: RunnerError[] = probes.length > 0 ? probes : precondition && given === undefined
      ? [{ kind: "assert.failed", reason: "assertion.false", member: members.at(-1)!, start: null, end: null, message: "" }]
      : given === "verification_failure" && !precondition ? refused(program, members.at(-1)!).map((error) =>
        (answer === "gave_up" ? { ...error, reasonUnknown: "(incomplete (theory arithmetic))" } : error)) : [];
    const outcome = given ?? (errors.length > 0 ? "verification_failure" : "success");
    const budget = Math.ceil(input.timeoutMs / 1000);
    const options = ["--exhaleMode=1"];
    const answered = outcome === "success" || outcome === "verification_failure";
    const result = answered
      ? { schemaVersion: 1 as const, outcome, siliconVersion: "1", options, checkedMembers: members, errors, elapsedMs: 1 }
      : null;
    return {
      outcome, result, resultBytes: result && Buffer.from(JSON.stringify(result)), failure: answered ? null : outcome,
      start: { program: "<javaPath>", arguments: ["-jar", "<runnerJar>", "--input", `<${basename(input.programPath)}>`], environment: {} },
      exitCode: answered ? 0 : null, elapsedMs: 5, budget, options, log: Buffer.from(`log of ${members.join()}`),
    };
  };
}

const times = (name: string) => (member: string): Outcome | undefined => (member === `m_${name}` ? "timeout" : undefined);

// A function `(x: bigint): bigint` for each name, with `body` as its statements. `other` functions of the file
// are no targets, and `over` changes the contract of a target, given the text of the file.
function setup(
  bodies: Record<string, string>, requires: Record<string, string[]> = {}, others: string[] = [],
  over: Record<string, (source: string) => object> = {}, files: Record<string, string> = {}, links: Record<string, string> = {},
) {
  const dir = mkdtempSync(join(root, "p-"));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
    return at(path);
  };
  write("app/tsconfig.json", "{}");
  const source = [...Object.entries(bodies), ...others.map((name) => [name, "return x;"])]
    .map(([name, body]) => `export function ${name}(x: bigint): bigint {\n  ${body}\n}\n`).join("");
  write("app/src/abs.ts", source);
  for (const [path, text] of Object.entries(files)) write(`app/${path}`, text);
  for (const [path, to] of Object.entries(links)) symlinkSync(to, at(`app/${path}`));
  write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets: Object.keys(bodies).map((symbol) =>
    ({ file: "src/abs.ts", symbol, requires: requires[symbol] ?? [], ensures: ["result === x"], effects: [], invariants: [], ...over[symbol]?.(source) })) }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  const host = { schemaVersion: 1, javaPath: write("jdk/bin/java", "java"), runnerJarPath: write("runner.jar", "runner"), z3Path: write("z3", "z3"), confinePath: launcher() };
  write("jdk/lib/modules", "modules");
  const real = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));
  const lock = { ...real, tools: { ...real.tools,
    java: { version: "21", sha256: h(`${h("java")} bin/java\n${h("modules")} lib/modules\n`) },
    runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
    z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
  } };
  mkdirSync(at("work"));
  let runs = 0;
  const base = {
    projectFile: at("app/tsconfig.json"), contracts: at("app/contracts.json"), timeoutMs: 60_000,
    lockPath: write("lock.json", JSON.stringify(lock)), configPath: write("config.json", JSON.stringify(host)),
    host: {}, workDir: at("work"), openCapabilities: ALL_CAPABILITIES,
  };
  return async (more: Partial<VerifyOptions> = {}) => {
    const options: VerifyOptions = { ...base, out: at(`out/${runs++}`), runner: standIn(), ...more };
    const { output } = await verify(options);
    assert.ok(output.receipt !== null, JSON.stringify(output));
    const bundle = await readBundle(options.out);
    const { targets } = bundle.receipt;
    const files = (index: number) => [...bundle.files.keys()].filter((path) => path.startsWith(`targets/${index}/`));
    const repeat = (runner = standIn()) =>
      reproduce({ bundle: options.out, lockPath: base.lockPath, configPath: base.configPath, host: {}, workDir: base.workDir, openCapabilities: ALL_CAPABILITIES, runner });
    return { targets, files, repeat, bundle };
  };
}

// Whether `limit` for the programs of a run is just enough for target `index`.
async function fitsExactly(run: ReturnType<typeof setup>, index: number, limit: number, runner = standIn) {
  const of = async (maxRunProgramBytes: number) => (await run({ runner: runner(), maxRunProgramBytes })).targets[index]!.status;
  assert.deepEqual([await of(limit), await of(limit - 1)], ["PROVED", "UNSUPPORTED"], `limit ${limit}`);
}
const total = (...names: string[]) => names.reduce((sum, name) => sum + lengths.get(name)!, 0);

const reasons = (targets: { status: string; reasonCode: string | null }[]) => targets.map((one) => one.reasonCode ?? one.status);
const TWICE = { f: "g(x); g(x); return x;", g: "return x;", other: "return x;" };

test("a caller is proved after its callee, which the receipt links, and its repeat matches", LIMIT, async () => {
  const run = setup(TWICE);
  const { targets, repeat } = await run();
  assert.deepEqual(reasons(targets), ["PROVED", "PROVED", "PROVED"]);
  const [f, g] = targets;
  assert.equal(f!.claim!.profile, "m4");
  assert.ok(f!.claim!.features.includes("call"));
  assert.deepEqual(f!.claim!.callees!.map(({ symbol, target }) => [symbol, target]), [["g", 1]]);
  assert.deepEqual(f!.obligations.filter(({ kind }) => kind === "call_transfer").length, 2);
  assert.deepEqual([g!.claim!.profile, g!.claim!.callees], ["m3", undefined]);
  assert.deepEqual((await repeat()).output, { result: "match", differences: [] });
});

// The obligations of the caller are rejected. Without a container, only the trace runs its inputs.
test("a caller with a rejected obligation is traced, and its repeat matches", LIMIT, async () => {
  const run = setup(TWICE);
  const refused = () => standIn((member) => (member === "m_f" ? "verification_failure" : undefined));
  const { targets, repeat } = await run({ runner: refused() });
  const f = targets[0]!;
  assert.deepEqual([f.status, f.reasonCode, f.trace], ["NOT_PROVED", "OBLIGATION_REJECTED", { status: "nothing_found" }]);
  assert.deepEqual((await repeat(refused())).output, { result: "match", differences: [] });
});

test("no proof of a caller is started when its callee is not PROVED, and each cause has its reason", LIMIT, async () => {
  const run = setup(TWICE);
  for (const [outcome, status, reasonCode] of [
    ["timeout", "INCONCLUSIVE", "CALLEE_INCONCLUSIVE"],
    ["verification_failure", "NOT_PROVED", "CALLEE_NOT_PROVED"],
    ["internal_error", "TOOL_ERROR", "CALLEE_FAILED"],
  ] as const) {
    const proved: string[] = [];
    const { targets, files } = await run({ runner: standIn((member) => (proved.push(member), member === "m_g" ? outcome : undefined)) });
    const f = targets[0]!;
    assert.deepEqual([f.status, f.reasonCode, targets[2]!.status], [status, reasonCode, "PROVED"]);
    assert.equal(f.claim, undefined);
    assert.deepEqual(f.obligations, []);
    assert.deepEqual(files(0), []);
    assert.ok(!proved.includes("m_f"), proved.join());
    assert.equal(f.diagnostics.length, 1);
    assert.match(f.diagnostics[0]!.message, /the called function g of src\/abs\.ts is /);
    assert.equal(f.diagnostics[0]!.span!.file, "src/abs.ts");
  }
});

test("a callee that runs out of time in one run only leaves the repeat undecided", LIMIT, async () => {
  const run = setup(TWICE);
  const late = standIn(times("g"));
  const differences = [{ target: 0, item: "resource_limit" }, { target: 1, item: "resource_limit" }];
  assert.deepEqual((await (await run()).repeat(late)).output, { result: "undecided", differences });
  assert.deepEqual((await (await run({ runner: late })).repeat()).output, { result: "undecided", differences });
});

const gaveUp = (name: string) => () => standIn((member) => (member === `m_${name}` ? "gave_up" : undefined));
const endsAs = (name: string, answer: Answer) => () => standIn((member) => (member === `m_${name}` ? answer : undefined));

test("a callee on which Z3 gave up makes its caller CALLEE_INCONCLUSIVE, and its repeat matches", LIMIT, async () => {
  const run = setup(TWICE);
  const { targets, repeat } = await run({ runner: gaveUp("g")() });
  assert.deepEqual(reasons(targets), ["CALLEE_INCONCLUSIVE", "SOLVER_UNKNOWN", "PROVED"]);
  const g = targets[1]!;
  assert.deepEqual(g.obligations.filter(({ kind }) => kind === "postcondition").map(({ state, gaveUp }) => [state, gaveUp]), [["UNKNOWN", true]]);
  // Replay was due. Without a container program it is unavailable.
  assert.equal(g.replay!.status, "unavailable");
  assert.deepEqual((await repeat(gaveUp("g")())).output, { result: "match", differences: [] });
});

// A function with a loop or a call is traced also after a give-up.
test("a caller on which Z3 gave up is traced, and its repeat matches", LIMIT, async () => {
  const run = setup(TWICE);
  const { targets, repeat } = await run({ runner: gaveUp("f")() });
  const f = targets[0]!;
  assert.deepEqual([f.status, f.reasonCode, f.trace], ["INCONCLUSIVE", "SOLVER_UNKNOWN", { status: "nothing_found" }]);
  assert.deepEqual((await repeat(gaveUp("f")())).output, { result: "match", differences: [] });
});

// M1 design "`reproduce`", "A target on which Z3 gave up in one of the two runs".
test("a give-up in one run only is a mismatch beside a verdict, and undecided beside a time limit", LIMIT, async () => {
  const run = setup({ f: "return x;" });
  const results = async (recorded: () => ReturnType<typeof standIn>, repeated: () => ReturnType<typeof standIn>) => {
    const { output } = await (await run({ runner: recorded() })).repeat(repeated());
    return "differences" in output ? [output.result, output.differences.map(({ item }) => item).join()] : [JSON.stringify(output)];
  };
  const proved = () => standIn();
  const gaveUpRun = gaveUp("f");
  const rejectedRun = endsAs("f", "verification_failure");
  const lateRun = endsAs("f", "timeout");
  const found: unknown[] = [];
  for (const other of [proved, rejectedRun, lateRun]) {
    found.push(await results(gaveUpRun, other), await results(other, gaveUpRun));
  }
  // The give-up has a diagnostic with a position, which is a difference of the receipt.
  const verdict = ["mismatch", "obligations,status,reasonCode,receipt"];
  const limit = ["undecided", "resource_limit"];
  assert.deepEqual(found, [verdict, verdict, verdict, verdict, limit, limit]);
});

test("a target that is not listed and a cycle are refused as calls that are not supported", LIMIT, async () => {
  const unlisted = await setup({ f: "helper(x); return x;" }, {}, ["helper"])();
  assert.deepEqual(reasons(unlisted.targets), ["UNSUPPORTED_CALL"]);
  assert.match(unlisted.targets[0]!.diagnostics[0]!.message, /helper of src\/abs\.ts is not a target/);

  const cycle = await setup({ f: "g(x); return x;", g: "f(x); return x;", self: "self(x); return x;", above: "f(x); return x;" })();
  assert.deepEqual(reasons(cycle.targets), ["UNSUPPORTED_CALL", "UNSUPPORTED_CALL", "UNSUPPORTED_CALL", "UNSUPPORTED_CALL"]);
  const [f, g, self, above] = cycle.targets.map((one) => one.diagnostics[0]!.message);
  assert.match(f!, /the call of g in f is recursive, because g calls f/);
  assert.match(g!, /the call of f in g is recursive, because f calls g/);
  assert.match(self!, /the call of self in self is recursive: /);
  assert.match(above!, /the called function f .* is UNSUPPORTED/);
});

test("a callee without a typed form ends its caller, which then counts no size", LIMIT, async () => {
  for (const [body, requires, status, reasonCode] of [
    ["return [x][0]!;", [], "UNSUPPORTED", "UNSUPPORTED_CALL"],
    // Its parameters and result type are accepted, and its clause is not: its callers are checked, not lowered.
    ["return x;", ["x > 0"], "INPUT_ERROR", "INVALID_CALLEE"],
  ] as const) {
    const run = setup({ f: "g(x); return x;", g: body, other: "return x;" }, { g: [...requires] });
    const full = await run();
    assert.deepEqual(reasons(full.targets).slice(2), ["PROVED"]);
    assert.deepEqual([full.targets[0]!.status, full.targets[0]!.reasonCode], [status, reasonCode]);
    assert.deepEqual(full.files(0), []);
    // Neither the callee nor the caller was lowered, so only the last target counts.
    await fitsExactly(run, 2, total("other"));
  }
});

test("which target is over a limit of the run does not depend on the proof of a callee", LIMIT, async () => {
  const run = setup(TWICE);
  await run();
  // The caller was lowered and sized, so its program counts also when its callee then ends it.
  for (const runner of [standIn, () => standIn(times("g"))]) await fitsExactly(run, 2, total("g", "f", "other"), runner);
});

// An assignment that is left out gives no error and no missing obligation, also in a function without a loop or
// a call (D28).
test("a program that lost an assignment is not PROVED, also without a loop or a call", LIMIT, async (t) => {
  t.after(() => delete fault.change);
  const run = setup({ f: "let y = 0n; y = x; return y;" });
  assert.deepEqual(reasons((await run()).targets), ["PROVED"]);
  fault.change = (text) => text.split("\n").filter((line) => !line.includes("v1_y := v0_x")).join("\n");
  const [f] = (await run()).targets;
  assert.deepEqual([f!.status, f!.reasonCode], ["TOOL_ERROR", "RESULT_INCONSISTENT"]);
  assert.match(f!.diagnostics[0]!.message, /v1_y is assigned 1 times and not 2/);
});

const WITHOUT_M4: ReadonlySet<CapabilityId> = new Set([...ALL_CAPABILITIES].filter((id) => id !== "control.loop" && id !== "call.closed"));
const LOOP = "while (x > 0n) { x = x - 1n; }";
const entry = (loop: string, clauses: string[]) => (source: string) => {
  const startByte = source.indexOf(loop);
  return { invariants: [{ loop: { startByte, endByte: startByte + loop.length }, clauses }] };
};

// M4 design "Capability": while a gate is closed, a target that needs it ends with UNSUPPORTED_SYNTAX, whatever
// else a loop or a call would say about it. Each target of this table has its reason with the gates open.
test("with its gate closed, a loop or a call gives UNSUPPORTED_SYNTAX and none of its own reasons", LIMIT, async () => {
  type Case = [reason: string, bodies: Record<string, string>, over?: Record<string, (source: string) => object>, others?: string[]];
  const cases: Case[] = [
    ["MISSING_INVARIANT", { f: `${LOOP} return x;` }],
    // An entry for no loop, also in a function without one, a wrong clause of an invariant and of the function.
    ["INVALID_CONTRACT", { f: `${LOOP} return x;` }, { f: entry("x > 0n", ["x >= 0n"]) }],
    ["INVALID_CONTRACT", { f: "return x;" }, { f: entry("return x;", ["x >= 0n"]) }],
    ["INVALID_CONTRACT", { f: `${LOOP} return x;` }, { f: entry(LOOP, ["x >= y"]) }],
    ["INVALID_CONTRACT", { f: `${LOOP} return x;` }, { f: (source) => ({ ...entry(LOOP, ["x <= 0n"])(source), ensures: ["result === y"] }) }],
    ["INVALID_CONTRACT", { f: `${LOOP} return x;` }, { f: (source) => ({ ...entry(LOOP, ["x <= 0n"])(source), effects: [{ root: "x", field: "v", mode: "read" }] }) }],
    ["MISSING_RETURN", { f: "while (true) { x = x + 1n; }" }],
    ["UNSUPPORTED_TYPE", { f: "while (x > 0n) { const y: any = x; x = y - 1n; } return x;" }],
    ["UNSUPPORTED_CALL", { f: "return helper(x);" }, {}, ["helper"]],
    ["UNSUPPORTED_CALL", { f: "return f(x);" }],
    ["UNSUPPORTED_CALL", { f: "return g(x);", g: "return f(x);" }],
    ["UNSUPPORTED_CALL", { f: "return g(x);", g: "return [x][0]!;" }],
    ["INVALID_CALLEE", { f: "return g(x);", g: "return x;" }, { g: () => ({ requires: ["x > 0"] }) }],
  ];
  for (const [reason, bodies, over = {}, others = []] of cases) {
    const run = setup(bodies, {}, others, over);
    const open = await run();
    assert.equal(open.targets[0]!.reasonCode, reason, JSON.stringify(bodies));
    const closed = await run({ openCapabilities: WITHOUT_M4 });
    const f = closed.targets[0]!;
    assert.deepEqual([f.status, f.reasonCode, f.claim], ["UNSUPPORTED", "UNSUPPORTED_SYNTAX", undefined], `${reason} ${JSON.stringify(bodies)}`);
    for (const { message } of f.diagnostics) assert.match(message, /^the capability (control\.loop|call\.closed) is closed/);
    for (const other of closed.targets) assert.doesNotMatch(String(other.reasonCode), /CALL|INVARIANT/);
  }
});

test("the gates of loops and of calls are independent, and a caller of a gated loop is not supported", LIMIT, async () => {
  const run = setup({ f: "return g(x);", g: `${LOOP} return x;`, h: "return k(x);", k: "return x;" }, {}, [], { g: entry(LOOP, ["x <= 0n"]) });
  const loops = await run({ openCapabilities: new Set([...ALL_CAPABILITIES].filter((id) => id !== "control.loop")) });
  assert.deepEqual(reasons(loops.targets), ["UNSUPPORTED_CALL", "UNSUPPORTED_SYNTAX", "PROVED", "PROVED"]);
  // The gate of calls alone, without a loop.
  const calls = await setup({ f: "return g(x);", g: "return x;" })({ openCapabilities: new Set([...ALL_CAPABILITIES].filter((id) => id !== "call.closed")) });
  assert.deepEqual(reasons(calls.targets), ["UNSUPPORTED_SYNTAX", "PROVED"]);
});

// A call of a callee without a signature says nothing at the call. The caller still cannot be proved.
test("a caller of a refused callee is never PROVED, also with a call that no run reaches", LIMIT, async () => {
  for (const call of [
    "x = g(x); return x;", "g(x); h(x); return x;", "if (x > x) { g(x); } return x;", "if (false) { x = g(x); } return x;",
    "return x > x ? g(x) : x;", "if (x > x && g(x) === x) { h(x); } return x;", "return x; g(x);", "return h(g(x));",
  ]) {
    for (const [body, contract, reason] of [
      ["return [x][0]!;", {}, "UNSUPPORTED_CALL"],
      ["return x;", { effects: [{ root: "x", field: "v", mode: "read" }] }, "INVALID_CALLEE"],
    ] as const) {
      const { targets } = await setup({ f: call, g: body, h: "return x;" }, {}, [], { g: () => contract })();
      assert.notEqual(targets[1]!.status, "PROVED");
      assert.notEqual(targets[0]!.status, "PROVED", `${call} with g: ${body}`);
      assert.equal(targets[0]!.claim, undefined);
      assert.equal(targets[0]!.reasonCode, reason, `${call} with g: ${body}`);
    }
  }
});

// The name of a callee in another file has the real path of that file, however contracts.json names its target.
test("a callee that contracts.json names through a link is refused with the file to write", LIMIT, async () => {
  const run = setup({ f: "return x;", g: "return x;" }, {}, [], {
    f: () => ({ file: "src/main.ts" }), g: () => ({ file: "linked/g.ts" }),
  }, {
    // Otherwise the compiler reads each file through the link first, and names it so.
    "tsconfig.json": '{ "files": ["src/main.ts"] }',
    "src/main.ts": 'import { g } from "./g.js";\nexport function f(x: bigint): bigint {\n  return g(x);\n}\n',
    "src/g.ts": "export function g(x: bigint): bigint {\n  return x;\n}\n",
  }, { linked: "src" });
  const { targets } = await run();
  assert.equal(targets[0]!.reasonCode, "UNSUPPORTED_CALL");
  assert.equal(targets[0]!.diagnostics[0]!.message,
    'g of src/g.ts is not a target in contracts.json: list it with its contract, with "file": "src/g.ts" also when contracts.json names that file by another path');
});

// The repeat reaches the limit at another of the two callees: the reason is the same, the call is another one.
test("a repeat in which another callee runs out is undecided, and no mismatch", LIMIT, async () => {
  const run = setup({ f: "g(x); other(x); return x;", g: "return x;", other: "return x;" });
  const { targets, repeat } = await run({ runner: standIn(times("g")) });
  assert.deepEqual(reasons(targets), ["CALLEE_INCONCLUSIVE", "TIMEOUT", "PROVED"]);
  assert.deepEqual((await repeat(standIn(times("other")))).output, {
    result: "undecided",
    differences: [{ target: 0, item: "resource_limit" }, { target: 1, item: "resource_limit" }, { target: 2, item: "resource_limit" }],
  });
});

// R-VIP-02 and R-EVD-01: a callee has its closure obligation, and the resolved contract names it and each loop.
test("a caller has one obligation for its callee, and its resolved contract has the callee and the loop", LIMIT, async () => {
  const run = setup({ f: `g(x); ${LOOP} return x;`, g: "return x;" }, {}, [], { f: entry(LOOP, ["x <= 0n || x > 0n"]) });
  const { targets, bundle } = await run();
  const [f] = targets;
  assert.deepEqual(reasons(targets), ["PROVED", "PROVED"]);
  assert.deepEqual(f!.obligations.filter(({ kind }) => kind === "closure_callee").map(({ id, state }) => [id, state]),
    [["closure_callee:0", "PROVED"]]);
  const resolved = JSON.parse(bundle.files.get("targets/0/resolved-contract.json")!.toString());
  assert.deepEqual(resolved.callees, f!.claim!.callees);
  assert.equal(resolved.callees[0].symbol, "g");
  assert.deepEqual(resolved.loops.map((one: { clauses: { expression: string }[] }) => one.clauses.map((clause) => clause.expression)),
    [["(|| (<= x:bigint 0:bigint) (> x:bigint 0:bigint))"]]);
});

// The outputs that have no result differ in their other fields.
const resultOf = (output: object) => ("result" in output ? output.result : undefined);

// A time limit in one run says nothing about the bundle: undecided, never a mismatch.
test("a callee or a replayed target that ran out of time in one run is undecided", LIMIT, async () => {
  const pair = setup({ f: "return g(x);", g: "return x;" });
  const late = await pair({ runner: standIn(times("g")) });
  assert.deepEqual(reasons(late.targets), ["CALLEE_INCONCLUSIVE", "TIMEOUT"]);
  assert.equal(resultOf((await late.repeat()).output), "undecided");
  assert.equal(resultOf((await (await pair()).repeat(standIn(times("g")))).output), "undecided");

  const single = setup({ f: "return x;" });
  const replayed = await single({ runner: standIn(times("f")) });
  assert.deepEqual(replayed.targets[0]!.replay, { status: "unavailable" });
  assert.equal(resultOf((await replayed.repeat()).output), "undecided");
  assert.equal(resultOf((await (await single()).repeat(standIn(times("f")))).output), "undecided");
});

// R-SEM-05: an obligation that no node of the program states must not reach a receipt.
test("an obligation on a line without a node ends the target with INTERNAL_ERROR", LIMIT, async (t) => {
  t.after(() => delete fault.program);
  const run = setup({ f: "return x;" });
  fault.program = (program) => ({ ...program, obligations: program.obligations.map((one) =>
    ({ ...one, silverSpan: { ...one.silverSpan, startLine: 100_000, endLine: 100_000 } })) });
  const { targets, bundle } = await run();
  assert.deepEqual([targets[0]!.status, targets[0]!.reasonCode], ["TOOL_ERROR", "INTERNAL_ERROR"]);
  assert.match(JSON.stringify(bundle.receipt.diagnostics), /on a line without a node/);
});
