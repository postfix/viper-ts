// Whole runs of targets that call targets (M4 design "Order of a run" and "Status of a caller"), with the
// stand-ins of helpers/callers.ts.
import { lengths } from "./helpers/callers.ts";
import "./helpers/container-files.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Outcome, RunnerError, RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import type { VerifyOptions } from "../../src/verify.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";

const { verify } = await import("../../src/verify.ts");
const { readBundle } = await import("../../src/evidence/bundle.ts");
const { reproduce } = await import("../../src/reproduce.ts");

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const root = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-callers-")));
after(() => rmSync(root, { recursive: true, force: true }));
const LIMIT = { timeout: 600_000 };

// A runner that answers as Silicon would, with the outcome that `decide` gives for the member of a program.
function standIn(decide: (member: string) => Outcome | undefined = () => undefined) {
  // An error at the postcondition, at the position that Silicon gives: without the outermost parentheses.
  const refused = (program: string, member: string): RunnerError[] => program.split("\n").flatMap((line, n) =>
    (line.startsWith("  ensures (") ? [{
      kind: "postcondition.violated", reason: "assertion.false", member, message: "",
      start: { line: n + 1, column: line.indexOf("(") + 2 }, end: { line: n + 1, column: line.length },
    }] : []));
  return async (input: RunnerInput): Promise<RunnerRun> => {
    const program = readFileSync(input.programPath, "utf8");
    const members = [...program.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!);
    const precondition = program.includes("assert false");
    const given = members.map(decide).find((one) => one !== undefined);
    const errors: RunnerError[] = precondition && given === undefined
      ? [{ kind: "assert.failed", reason: "assertion.false", member: members.at(-1)!, start: null, end: null, message: "" }]
      : given === "verification_failure" && !precondition ? refused(program, members.at(-1)!) : [];
    const outcome = given ?? (errors.length > 0 ? "verification_failure" : "success");
    const budget = Math.ceil(input.timeoutMs / 1000);
    const options = ["--exhaleMode=1"];
    const answered = outcome === "success" || outcome === "verification_failure";
    const result = answered
      ? { schemaVersion: 1 as const, outcome, siliconVersion: "1", options, checkedMembers: members, errors, elapsedMs: 1 }
      : null;
    return {
      outcome, result, resultBytes: result && Buffer.from(JSON.stringify(result)), failure: answered ? null : outcome,
      exitCode: answered ? 0 : null, elapsedMs: 5, budget, options, log: Buffer.from(`log of ${members.join()}`),
    };
  };
}

const times = (name: string) => (member: string): Outcome | undefined => (member === `m_${name}` ? "timeout" : undefined);

// A function `(x: bigint): bigint` for each name, with `body` as its statements. `other` functions of the file
// are no targets.
function setup(bodies: Record<string, string>, requires: Record<string, string[]> = {}, others: string[] = []) {
  const dir = mkdtempSync(join(root, "p-"));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
    return at(path);
  };
  write("app/tsconfig.json", "{}");
  write("app/src/abs.ts", [...Object.entries(bodies), ...others.map((name) => [name, "return x;"])]
    .map(([name, body]) => `export function ${name}(x: bigint): bigint {\n  ${body}\n}\n`).join(""));
  write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets: Object.keys(bodies).map((symbol) =>
    ({ file: "src/abs.ts", symbol, requires: requires[symbol] ?? [], ensures: ["result === x"], effects: [], invariants: [] })) }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  const host = { schemaVersion: 1, javaPath: write("jdk/bin/java", "java"), runnerJarPath: write("runner.jar", "runner"), z3Path: write("z3", "z3") };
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

// The stand-ins take the form of a caller from a check of a function without calls.
before(async () => { assert.deepEqual(reasons((await setup({ g: "return x;" })()).targets), ["PROVED"]); }, LIMIT);

test("a caller is proved after its callee, which the receipt links, and its repeat matches", LIMIT, async () => {
  const run = setup(TWICE);
  const { targets, repeat } = await run();
  assert.deepEqual(reasons(targets), ["PROVED", "PROVED", "PROVED"]);
  const [f, g] = targets;
  assert.equal(f!.claim!.profile, "m4");
  assert.ok(f!.claim!.features.includes("call"));
  assert.deepEqual(f!.claim!.callees!.map(({ symbol, target }) => [symbol, target]), [["g", 1]]);
  assert.deepEqual(f!.obligations.filter(({ kind }) => kind === "call_transfer").length, 2);
  assert.equal(g!.claim!.callees, undefined);
  assert.deepEqual((await repeat()).output, { result: "match", differences: [] });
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
