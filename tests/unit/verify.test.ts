import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Outcome, RunnerError, RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import { readBundle } from "../../src/evidence/bundle.ts";
import { loadSchema } from "../../src/json.ts";
import { verify, type VerifyOptions } from "../../src/verify.ts";

// Each run starts a compiler, which on a busy machine takes long.
const LIMIT = { timeout: 600_000 };
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const validate = loadSchema("command-output");
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const realLock = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));

const ABS = "export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n";

interface Target { file?: string; symbol?: string; requires?: string[]; ensures?: string[]; effects?: object[] }
const contractOf = ({ file = "src/abs.ts", symbol = "abs", requires = [], ensures = ["result >= 0n"], effects = [] }: Target) =>
  ({ file, symbol, requires, ensures, effects, invariants: [] });

// A project, stand-in tools with a lock file that pins them, and a host configuration.
function setup(t: TestContext, { files = {}, targets = [{}], config = {} }: { files?: Record<string, string>; targets?: Target[]; config?: object } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-verify-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content, { mode });
    return at(path);
  };
  for (const [path, content] of Object.entries({ "tsconfig.json": "{}", "src/abs.ts": ABS, ...files })) write(`app/${path}`, content);
  write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets: targets.map(contractOf) }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  const host = {
    schemaVersion: 1,
    javaPath: write("jdk/bin/java", "java"),
    runnerJarPath: write("runner.jar", "runner"),
    z3Path: write("z3", "z3"),
    ...config,
  };
  write("jdk/lib/modules", "modules");
  const lock = {
    ...realLock,
    tools: {
      ...realLock.tools,
      java: { version: "21", sha256: h(`${h("java")} bin/java\n${h("modules")} lib/modules\n`) },
      runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
      z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
    },
  };
  mkdirSync(at("work"));
  const options: VerifyOptions = {
    projectFile: at("app/tsconfig.json"),
    contracts: at("app/contracts.json"),
    out: at("out/run"),
    timeoutMs: 60_000,
    lockPath: write("lock.json", JSON.stringify(lock)),
    configPath: write("config.json", JSON.stringify(host)),
    host: {},
    workDir: at("work"),
    runner: standIn(),
  };
  return { dir, at, write, options };
}

// A runner that answers as Silicon would: `decide` gives the errors of each program.
function standIn(decide: (program: string, input: RunnerInput) => { outcome?: Outcome; errors?: RunnerError[] } = () => ({})) {
  return async (input: RunnerInput): Promise<RunnerRun> => {
    const program = readFileSync(input.programPath, "utf8");
    const members = [...program.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!);
    const precondition = program.includes("assert false");
    const given = decide(program, input);
    const errors = given.errors ?? (precondition && given.outcome === undefined
      ? [{ kind: "assert.failed", reason: "assertion.false", member: members.at(-1)!, start: null, end: null, message: "" }]
      : []);
    const outcome = given.outcome ?? (errors.length > 0 ? "verification_failure" : "success");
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

async function run(options: VerifyOptions) {
  const { output, exitCode } = await verify(options);
  assert.equal(validate(output), null, JSON.stringify(output));
  // readBundle checks the receipt, every hash and that no file is left out.
  const bundle = output.receipt === null ? undefined : await readBundle(options.out);
  if (bundle) assert.equal(output.receipt, join(options.out, "receipt.json"));
  return { output, exitCode, bundle, receipt: bundle?.receipt };
}

test("a true contract is PROVED, and the bundle holds what was run", LIMIT, async (t) => {
  const s = setup(t);
  const { output, exitCode, bundle, receipt } = await run(s.options);
  assert.deepEqual([exitCode, output.status, output.reasonCode, output.targets], [
    0, "PROVED", null, [{ file: "src/abs.ts", symbol: "abs", status: "PROVED", reasonCode: null }],
  ]);
  assert.deepEqual([...bundle!.files.keys()].sort(), [
    "contracts.json", "targets/0/log.txt", "targets/0/obligations.json", "targets/0/program.vpr",
    "targets/0/runner-result.json", "toolchain.json",
  ]);
  // A package.json above the temporary folder is saved too, and then source/ stands for that folder.
  const saved = (path: string) => bundle!.source.get(join(receipt!.inputs.projectPath!, path));
  assert.equal(saved("src/abs.ts")!.toString(), ABS);
  assert.ok(saved("tsconfig.json"));
  assert.equal(receipt!.scope, "targets");
  assert.equal(receipt!.inputs.contractDigest, h(readFileSync(s.options.contracts, "utf8")));
  assert.deepEqual(receipt!.options, { timeoutMs: 60_000 });
  assert.deepEqual(Object.keys(receipt!.toolchain).sort(), [
    "java", "node", "replayImage", "runner", "semanticsDigest", "silicon", "silver", "typescript", "viperTs", "z3",
  ]);
  assert.deepEqual(JSON.parse(bundle!.files.get("toolchain.json")!.toString()), { schemaVersion: 1, ...receipt!.toolchain });
  const [target] = receipt!.targets;
  assert.deepEqual(target!.target.utf16Span, { start: 0, end: ABS.length - 1 });
  assert.deepEqual(target!.claim!.features, ["conditional", "greater-equal", "less", "literal-bigint", "negate", "return"]);
  assert.deepEqual(target!.claim!.postconditions, [{ id: "ensures[0]", text: "result >= 0n" }]);
  assert.deepEqual(target!.claim!.inputDomain, [{ name: "x", type: "bigint" }]);
  assert.deepEqual(target!.obligations.map((o) => [o.id, o.state]), [["postcondition:0", "PROVED"]]);
  assert.deepEqual(target!.backend!.selectedMembers, ["m_abs"]);
  assert.deepEqual(target!.backend!.logDigests, [h("log of m_abs")]);
  assert.deepEqual([target!.nonVacuity!.method, target!.replay], ["candidate", { status: "not_needed" }]);
  assert.deepEqual(readdirSync(s.at("work")), []);
});

const two = [{}, { symbol: "other" }];
const TWO = { "src/abs.ts": `${ABS}export function other(x: bigint): bigint {\n  return x < 0n ? 0n : x;\n}\n` };

// The output of a run that ends for a reason with scope run: every target has that reason.
function ended(result: Awaited<ReturnType<typeof run>>, status: string, reasonCode: string, targets = 1) {
  const { output, exitCode, receipt } = result;
  assert.deepEqual([exitCode, output.status, output.reasonCode], [status === "TOOL_ERROR" ? 3 : 2, status, reasonCode], JSON.stringify(output));
  assert.deepEqual(output.targets.map((one) => [one.status, one.reasonCode]), Array(targets).fill([status, reasonCode]));
  assert.equal(receipt!.scope, "run");
  return receipt!;
}

test("a wrong or missing tool ends the run before the contracts are read", LIMIT, async (t) => {
  const s = setup(t);
  writeFileSync(s.at("z3"), "other");
  writeFileSync(s.options.contracts, "not JSON");
  const result = await run(s.options);
  const receipt = ended(result, "TOOL_ERROR", "TOOL_HASH_MISMATCH", 0);
  assert.equal(receipt.toolchain.z3, undefined);
  assert.ok(receipt.toolchain.java);
  assert.deepEqual([...result.bundle!.files.keys()], ["toolchain.json"]);
});

test("a broken lock file or host configuration still gives a receipt", LIMIT, async (t) => {
  const s = setup(t);
  writeFileSync(s.options.lockPath, "{}");
  const lock = ended(await run(s.options), "TOOL_ERROR", "INVALID_LOCK_FILE", 0);
  assert.deepEqual(Object.keys(lock.toolchain).sort(), ["semanticsDigest", "viperTs"]);
  const other = setup(t, { config: { extra: 1 } });
  ended(await run(other.options), "TOOL_ERROR", "INVALID_HOST_CONFIG", 0);
});

test("an existing --out directory gives OUTPUT_EXISTS and nothing is written", LIMIT, async (t) => {
  const s = setup(t);
  s.write("out/run/keep", "kept");
  const { output, exitCode } = await run({ ...s.options, lockPath: s.at("none") });
  assert.deepEqual([exitCode, output.status, output.reasonCode, output.receipt, output.targets], [2, "INPUT_ERROR", "OUTPUT_EXISTS", null, []]);
  assert.deepEqual(readdirSync(s.at("out/run")), ["keep"]);
});

test("a bundle that cannot be written gives EVIDENCE_WRITE_FAILED without a receipt", LIMIT, async (t) => {
  const s = setup(t);
  s.write("out", "a file");
  const { output, exitCode } = await run(s.options);
  assert.deepEqual([exitCode, output.status, output.reasonCode, output.receipt], [3, "TOOL_ERROR", "EVIDENCE_WRITE_FAILED", null]);
  assert.deepEqual(output.targets, [{ file: "src/abs.ts", symbol: "abs", status: "TOOL_ERROR", reasonCode: "EVIDENCE_WRITE_FAILED" }]);
});

test("a contract file that cannot be read, or breaks its format or size", LIMIT, async (t) => {
  const s = setup(t);
  rmSync(s.options.contracts);
  let result = await run(s.options);
  ended(result, "INPUT_ERROR", "INVALID_CONTRACT", 0);
  assert.ok(!result.bundle!.files.has("contracts.json"));

  const empty = JSON.stringify({ schemaVersion: 1, targets: [] });
  writeFileSync(s.options.contracts, empty);
  result = await run({ ...s.options, out: s.at("out/empty") });
  assert.equal(result.output.reasonCode, "INVALID_CONTRACT");
  assert.equal(result.bundle!.files.get("contracts.json")!.toString(), empty);
  assert.equal(result.receipt!.inputs.contractDigest, h(empty));

  writeFileSync(s.options.contracts, " ".repeat((1 << 20) + 1));
  result = await run({ ...s.options, out: s.at("out/large") });
  ended(result, "INPUT_ERROR", "INPUT_TOO_LARGE", 0);
  assert.ok(!result.bundle!.files.has("contracts.json"));
});

test("a witness file that is missing or wrong ends the run, after the contracts", LIMIT, async (t) => {
  const s = setup(t);
  let result = await run({ ...s.options, witnesses: s.at("none.json") });
  ended(result, "INPUT_ERROR", "INVALID_WITNESS_FILE");
  assert.ok(!result.bundle!.files.has("witnesses.json"));
  const bad = s.write("witnesses.json", "{}");
  result = await run({ ...s.options, witnesses: bad, out: s.at("out/bad") });
  ended(result, "INPUT_ERROR", "INVALID_WITNESS_FILE");
  assert.equal(result.bundle!.files.get("witnesses.json")!.toString(), "{}");
  assert.deepEqual(result.receipt!.targets, [{
    target: { relativePath: "src/abs.ts", symbol: "abs" }, status: "INPUT_ERROR", reasonCode: "INVALID_WITNESS_FILE", diagnostics: [], obligations: [],
  }]);
});

test("a type error ends the run for every target, with the source in the bundle", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/abs.ts": 'export function abs(x: bigint): bigint {\n  return "x";\n}\n' }, targets: two });
  const result = await run(s.options);
  const receipt = ended(result, "INPUT_ERROR", "TYPE_ERROR", 2);
  assert.match(receipt.diagnostics[0]!.message, /TS2322/);
  assert.ok(receipt.inputs.snapshotDigest);
  assert.equal(result.bundle!.source.size > 0, true);
});

test("an unexpected exception gives INTERNAL_ERROR and keeps the targets that had finished", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: two });
  const runner = standIn();
  const result = await run({
    ...s.options,
    runner: async (input) => {
      if (readFileSync(input.programPath, "utf8").includes("m_other")) throw new Error("broken");
      return runner(input);
    },
  });
  const receipt = ended(result, "TOOL_ERROR", "INTERNAL_ERROR", 2);
  assert.match(receipt.diagnostics[0]!.message, /says nothing about the code.*broken/s);
  const [first, second] = receipt.targets;
  assert.deepEqual(first!.obligations.map((o) => o.state), ["PROVED"]);
  assert.ok(first!.backend);
  assert.deepEqual(second, {
    target: { relativePath: "src/abs.ts", symbol: "other" }, status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR", diagnostics: [], obligations: [],
  });
});

test("a source file that changes after the first target gives SOURCE_CHANGED", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: two });
  const runner = standIn();
  const result = await run({
    ...s.options,
    runner: async (input) => {
      if (readFileSync(input.programPath, "utf8").includes("m_other")) writeFileSync(s.at("app/src/abs.ts"), ABS);
      return runner(input);
    },
  });
  const receipt = ended(result, "INPUT_ERROR", "SOURCE_CHANGED", 2);
  assert.deepEqual(receipt.targets.map((target) => target.obligations.map((o) => o.state)), [["PROVED"], ["PROVED"]]);
});

test("a target that cannot be judged ends alone, with the source of each rejection", LIMIT, async (t) => {
  const source = `${ABS}export function loop(x: bigint): bigint { while (x > 0n) { x = x - 1n; } return x; }
export function text(x: string): string { return x; }
export function fall(x: bigint): bigint { if (true) { return x; } }
`;
  const cases: [Target, string, string][] = [
    [{}, "PROVED", "null"],
    [{ symbol: "none" }, "INPUT_ERROR", "TARGET_NOT_FOUND"],
    [{ file: "src/none.ts" }, "INPUT_ERROR", "TARGET_NOT_FOUND"],
    [{ symbol: "loop" }, "UNSUPPORTED", "UNSUPPORTED_SYNTAX"],
    [{ symbol: "text" }, "UNSUPPORTED", "UNSUPPORTED_TYPE"],
    [{ symbol: "fall", ensures: ["nothing"] }, "UNSUPPORTED", "MISSING_RETURN"],
    [{ ensures: ["result >= zz", "result + 1n"] }, "INPUT_ERROR", "INVALID_CONTRACT"],
    [{ effects: [{ root: "x", field: "v", mode: "read" }] }, "UNSUPPORTED", "UNSUPPORTED_SYNTAX"],
  ];
  // One contract file cannot list a function twice.
  const s = setup(t, { files: { "src/abs.ts": source, "src/b.ts": ABS, "src/c.ts": ABS } });
  cases[6]![0].file = "src/b.ts";
  cases[7]![0].file = "src/c.ts";
  writeFileSync(s.options.contracts, JSON.stringify({ schemaVersion: 1, targets: cases.map(([target]) => contractOf(target)) }));
  const { output, exitCode, receipt } = await run(s.options);
  assert.deepEqual(output.targets.map((one) => [one.status, String(one.reasonCode)]), cases.map(([, status, reason]) => [status, reason]));
  assert.deepEqual([exitCode, output.status, output.reasonCode, receipt!.scope], [2, "INPUT_ERROR", "TARGET_NOT_FOUND", "targets"]);
  const [, missing, , loop, , , clause] = receipt!.targets;
  assert.equal(missing!.target.sourceSha256, undefined);
  assert.equal(loop!.target.sourceSha256, h(source));
  assert.equal(loop!.claim, undefined);
  const [rejection] = loop!.diagnostics;
  assert.equal(source.slice(rejection!.span!.startUtf16, rejection!.span!.endUtf16), "while (x > 0n) { x = x - 1n; }");
  assert.equal(rejection!.span!.file, "src/abs.ts");
  assert.deepEqual(clause!.diagnostics.map(({ span }) => span!.file), ["contracts.json", "contracts.json"]);
});

test("witness values are judged for each target, after its clauses", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: two });
  const witnesses = s.write("witnesses.json", JSON.stringify({
    schemaVersion: 1,
    targets: [
      { file: "src/abs.ts", symbol: "abs", inputs: [[{ type: "bigint", value: "-7" }]] },
      { file: "src/abs.ts", symbol: "other", inputs: [[{ type: "boolean", value: true }]] },
    ],
  }));
  const { output, receipt, bundle } = await run({ ...s.options, witnesses });
  assert.deepEqual(output.targets.map((one) => one.reasonCode), [null, "INVALID_WITNESS_FILE"]);
  assert.deepEqual(receipt!.targets[0]!.nonVacuity, { method: "user", status: "witness_found", witness: [{ type: "bigint", value: "-7" }], limitReached: false });
  assert.match(receipt!.targets[1]!.diagnostics[0]!.message, /needs a bigint for x/);
  assert.ok(bundle!.files.has("witnesses.json"));
});
