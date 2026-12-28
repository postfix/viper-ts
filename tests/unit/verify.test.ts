import assert from "node:assert/strict";
import { ENGINE } from "./helpers/engine.ts";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { stripNodes } from "../../src/silver/map.ts";
import type { Outcome, RunnerError, RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import { readBundle } from "../../src/evidence/bundle.ts";
import { ADDED_KINDS, assumptionsOf, explained, obligationsFile, validateReceipt, type Diagnostic } from "../../src/evidence/receipt.ts";
import { parseClauses } from "../../src/frontend/contracts.ts";
import { SourceSnapshot } from "../../src/frontend/snapshot.ts";
import { loadSchema } from "../../src/json.ts";
import { installedPrograms } from "../../src/toolchain.ts";
import { fitBundle } from "../../src/evidence/fit.ts";
import { structureOf } from "../../src/json.ts";
import { receiptDiagnostics, verify, withoutHome, type VerifyOptions } from "../../src/verify.ts";
import { ALL_CAPABILITIES, WITHOUT_RECORDS } from "./helpers/gates.ts";
import { gone } from "./helpers/gone.ts";
import { withStart } from "./helpers/started.ts";
import { launcher } from "./launcher.ts";
import { HANG_MS } from "./helpers/hang.ts";

// Each run starts a compiler, which on a busy machine takes long.
const LIMIT = { timeout: 600_000 };
const INTERRUPT = fileURLToPath(new URL("fixtures/verify/interrupt.ts", import.meta.url));
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const validate = loadSchema("command-output");
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const realLock = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));

const ABS = "export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n";

interface Target { file?: string; symbol?: string; requires?: string[]; ensures?: string[]; effects?: object[]; invariants?: object[] }
const contractOf = ({ file = "src/abs.ts", symbol = "abs", requires = [], ensures = ["result >= 0n"], effects = [], invariants = [] }: Target) =>
  ({ file, symbol, requires, ensures, effects, invariants });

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
    confinePath: launcher(),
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
    openCapabilities: ALL_CAPABILITIES,
    runner: standIn(),
  };
  return { dir, at, write, options };
}

// The obligations without those that version 3 adds, which checks.test.ts and the last tests here look at.
const own = <T extends { kind: string }>(obligations: T[]) => obligations.filter(({ kind }) => !ADDED_KINDS.has(kind as never));

// A runner that answers as Silicon would: `decide` gives the errors of each program.
function standIn(decide: (program: string, input: RunnerInput) => { outcome?: Outcome; errors?: RunnerError[] } = () => ({})) {
  return async (input: RunnerInput): Promise<RunnerRun> => {
    const program = stripNodes(readFileSync(input.programPath, "utf8"));
    // Silicon does not report a header of a callee, a method without a body.
    const members = [...program.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!).filter((name) => !/^m\d+_/.test(name));
    const precondition = program.includes("assert false");
    // The probes that follow a proof are refused: tests/unit/caveats.test.ts has the other answers.
    const probes = members.filter((name) => name.startsWith("p_")).map((member): RunnerError => (
      { kind: "postcondition.violated", reason: "assertion.false", member, message: "", start: null, end: null }));
    const given = probes.length > 0 ? { errors: probes } : decide(program, input);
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
      start: { program: "<javaPath>", arguments: ["-jar", "<runnerJar>"], environment: {} },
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

// An error at each postcondition, at the position that Silicon gives: without the outermost parentheses.
const refuseEnsures = (program: string): RunnerError[] => program.split("\n").flatMap((line, n) => (line.startsWith("  ensures (")
  ? [{
      kind: "postcondition.violated", reason: "assertion.false", member: "m_abs", message: "",
      start: { line: n + 1, column: line.indexOf("(") + 2 }, end: { line: n + 1, column: line.length },
    }]
  : []));
const refusing = standIn((program) => (program.includes("assert false") ? {} : { errors: refuseEnsures(program) }));

function withEngine(t: TestContext, targets: Target[] = [{ ensures: ["result > 0n"] }]) {
  const s = setup(t, { targets });
  const config = JSON.parse(readFileSync(s.options.configPath!, "utf8"));
  writeFileSync(s.options.configPath!, JSON.stringify({ ...config, containerPath: s.write("engine", ENGINE, 0o755), containerEngine: "podman" }));
  return s;
}

// A run failure replaces each target's reason, so no reason under `absent` may be built from it as the target's own.
const hidden = (reasonCode: string) => `not recorded: the run ended with ${reasonCode}, which replaces the target's own result`;

// The process says that it is another computer, for as long as `work` runs.
async function onAnotherPlatform<T>(work: () => Promise<T>): Promise<T> {
  const real = Object.getOwnPropertyDescriptor(process, "arch")!;
  Object.defineProperty(process, "arch", { ...real, value: "arm64" });
  try {
    return await work();
  } finally {
    Object.defineProperty(process, "arch", real);
  }
}

// The run is refused as a whole: the types that the compiler saw are not those of the project.
function refusedProject(result: Awaited<ReturnType<typeof run>>, path: string, targets = 1) {
  const receipt = ended(result, "INPUT_ERROR", "INVALID_PROJECT", targets);
  assert.ok(receipt.diagnostics.some(({ message }) => message.includes(path)), JSON.stringify(receipt.diagnostics));
}

// Most of the time of a test is that of its compiler processes, and each test has its own folder, stand-ins and
// programs: four run at once. Those after the suite run one at a time, because they replace something that the
// whole process shares, or keep the main thread busy for so long that the others would wait for them.
describe("verify", { concurrency: 4 }, () => {

// Only reproduce sets receiptVersion, for a bundle of version 2 (evidence design "Version of the receipt").
// A confinePath that leads to no file: the launcher of the package is not used then.
const NO_LAUNCHER = "/nonexistent/viper-confine";

test("a run that repeats a version 2 bundle writes version 2 everywhere, also when it ends early", LIMIT, async (t) => {
  const cases = [[undefined, "PROVED"], [[{ ensures: ["result >="] }], "INPUT_ERROR"]] as const;
  for (const [targets, status] of cases) {
    const s = setup(t, targets && { targets: [...targets].map((target) => ({ ensures: [...target.ensures] })) });
    const { output, bundle, receipt } = await run({ ...s.options, receiptVersion: 2 });
    assert.equal(output.status, status);
    assert.equal(receipt!.schemaVersion, 2);
    const list = bundle!.files.get("targets/0/obligations.json");
    if (list) assert.equal(JSON.parse(list.toString()).schemaVersion, 2);
  }
});

test("a true contract is PROVED, and the bundle holds what was run", LIMIT, async (t) => {
  const s = setup(t);
  const { output, exitCode, bundle, receipt } = await run(s.options);
  assert.deepEqual([exitCode, output.status, output.reasonCode, output.targets], [
    0, "PROVED", null, [{ file: "src/abs.ts", symbol: "abs", status: "PROVED", reasonCode: null }],
  ]);
  assert.deepEqual([...bundle!.files.keys()].sort(), [
    "contracts.json", "invocations.json", "targets/0/log.txt", "targets/0/map.json", "targets/0/obligations.json",
    "targets/0/probe-log.txt", "targets/0/probe-result.json", "targets/0/probe.vpr", "targets/0/program.vpr",
    "targets/0/resolved-contract.json", "targets/0/runner-result.json", "toolchain.json",
  ]);
  // A package.json above the temporary folder is saved too, and then source/ stands for that folder.
  const saved = (path: string) => bundle!.source.get(join(receipt!.inputs.projectPath!, path));
  assert.equal(saved("src/abs.ts")!.toString(), ABS);
  assert.ok(saved("tsconfig.json"));
  assert.equal(receipt!.scope, "targets");
  assert.equal(receipt!.inputs.contractDigest, h(readFileSync(s.options.contracts, "utf8")));
  assert.deepEqual(receipt!.options, { timeoutMs: 60_000 });
  assert.deepEqual(receipt!.inputs.externalRoots, []);
  assert.equal(receipt!.schemaVersion, 4);
  assert.deepEqual(Object.keys(receipt!.toolchain).sort(), [
    "codeDigest", "compiler", "frontend", "jvm", "node", "parser", "replayImage", "runner", "semanticsDigest", "silicon", "silver", "z3",
  ]);
  assert.deepEqual(JSON.parse(bundle!.files.get("toolchain.json")!.toString()), { schemaVersion: 2, ...receipt!.toolchain });
  const [target] = receipt!.targets;
  assert.deepEqual(target!.target.utf16Span, { start: 0, end: ABS.length - 1 });
  assert.deepEqual(target!.claim!.features, [
    "conditional", "greater-equal", "less", "literal-bigint", "negate", "return", "scalar.bigint",
  ]);
  // A target without a loop or a call keeps the profile of M3.
  assert.deepEqual([target!.claim!.profile, target!.claim!.effects], ["m3", []]);
  assert.equal(target!.claim!.permissionPolicy!.id, "guarded-exclusive");
  assert.deepEqual(target!.claim!.postconditions, [{ id: "ensures[0]", text: "result >= 0n" }]);
  assert.deepEqual(target!.claim!.inputDomain, [{ name: "x", type: "bigint" }]);
  assert.deepEqual(own(target!.obligations).map((o) => [o.id, o.state]), [["postcondition:0", "PROVED"]]);
  assert.deepEqual(target!.backend!.selectedMembers, ["m_abs"]);
  assert.deepEqual(target!.backend!.logDigests, [h("log of m_abs")]);
  assert.deepEqual([target!.nonVacuity!.method, target!.replay], ["candidate", { status: "not_needed" }]);
  assert.deepEqual(readdirSync(s.at("work")), []);
});

// Each target needs the one closed capability, by a type of its signature or by a rule.
const GATED = [
  { closed: "scalar.bool", by: "a type", reasonCode: "UNSUPPORTED_TYPE", ensures: ["result === !x"], at: "boolean",
    source: "export function abs(x: boolean): boolean {\n  return !x;\n}\n" },
  { closed: "scalar.bool", by: "a statement rule", reasonCode: "UNSUPPORTED_SYNTAX", ensures: [], at: "{}",
    source: "export function abs(x: bigint): bigint {\n  {}\n  return x;\n}\n" },
  { closed: "scalar.bigint", by: "a type", reasonCode: "UNSUPPORTED_TYPE", ensures: ["result >= 0n"], at: "bigint", source: ABS },
  { closed: "scalar.number", by: "a type", reasonCode: "UNSUPPORTED_TYPE", ensures: [], at: "number",
    source: "export function abs(x: number): number {\n  return x;\n}\n" },
  { closed: "scalar.number", by: "a rule in a clause", reasonCode: "UNSUPPORTED_SYNTAX", ensures: ["1 === 1"], at: "1 === 1", source: ABS },
  { closed: "scalar.string", by: "a type", reasonCode: "UNSUPPORTED_TYPE", ensures: [], at: "string",
    source: "export function abs(x: string): string {\n  return x;\n}\n" },
  { closed: "scalar.tagged", by: "a type", reasonCode: "UNSUPPORTED_TYPE", ensures: [], at: "bigint | null",
    source: "export function abs(x: bigint | null): bigint | null {\n  return x;\n}\n" },
  { closed: "scalar.math", by: "a rule", reasonCode: "UNSUPPORTED_SYNTAX", ensures: [], at: "Math.abs(x)",
    source: "export function abs(x: number): number {\n  return Math.abs(x);\n}\n" },
  { closed: "scalar.number-bits", by: "a rule", reasonCode: "UNSUPPORTED_SYNTAX", ensures: [], at: "x & 1",
    source: "export function abs(x: number): number {\n  return x & 1;\n}\n" },
  { closed: "scalar.number-shift", by: "a rule", reasonCode: "UNSUPPORTED_SYNTAX", ensures: [], at: "x >>> 1",
    source: "export function abs(x: number): number {\n  return x >>> 1;\n}\n" },
  { closed: "scalar.bigint-bits", by: "a rule", reasonCode: "UNSUPPORTED_SYNTAX", ensures: [], at: "x & 255n",
    source: "export function abs(x: bigint): bigint {\n  return x & 255n;\n}\n" },
  { closed: "scalar.number-remainder", by: "a rule", reasonCode: "UNSUPPORTED_SYNTAX", ensures: [], at: "x % 3",
    source: "export function abs(x: number): number {\n  return x % 3;\n}\n" },
  { closed: "scalar.bigint-power", by: "a rule", reasonCode: "UNSUPPORTED_SYNTAX", ensures: [], at: "x ** 2n",
    source: "export function abs(x: bigint): bigint {\n  return x ** 2n;\n}\n" },
  // The advice stays beside the gate.
  { closed: "function.inferred-result", by: "an unwritten result type", reasonCode: "UNSUPPORTED_TYPE", ensures: [],
    at: "export function abs(x: bigint) {\n  return x;\n}", advice: ["the result type must be written"],
    source: "export function abs(x: bigint) {\n  return x;\n}\n" },
  { closed: "module.constant", by: "a rule", reasonCode: "UNSUPPORTED_SYNTAX", ensures: [], at: "LIMIT",
    source: "const LIMIT = 10n;\nexport function abs(x: bigint): bigint {\n  return x + LIMIT;\n}\n" },
  { closed: "module.constant", by: "a rule in a clause", reasonCode: "UNSUPPORTED_SYNTAX", ensures: ["result === LIMIT"], at: "result === LIMIT",
    source: "const LIMIT = 10n;\nexport function abs(x: bigint): bigint {\n  return x;\n}\n" },
] as const;

for (const { closed, by, reasonCode, ensures, at, source, ...row } of GATED) {
  test(`a function that needs the closed capability ${closed} by ${by} is UNSUPPORTED`, LIMIT, async (t) => {
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: [...ensures] }] });
    const openCapabilities = new Set([...ALL_CAPABILITIES].filter((id) => id !== closed));
    const { exitCode, output, receipt } = await run({ ...s.options, openCapabilities });
    assert.deepEqual([exitCode, output.status, output.reasonCode], [2, "UNSUPPORTED", reasonCode], JSON.stringify(output));
    // §8: UNSUPPORTED lists exact diagnostic spans: the first type, statement or clause that needs the capability.
    const [{ message, span }, ...more] = receipt!.targets[0]!.diagnostics as [Diagnostic];
    assert.deepEqual([message, (more as Diagnostic[]).map((one) => one.message)], [
      `the capability ${closed} is closed: its rules are not qualified, see semantics/qualification.json`,
      "advice" in row ? [...row.advice] : [],
    ]);
    const inClause = span!.file === "contracts.json";
    assert.equal(span!.file, by === "a rule in a clause" ? "contracts.json" : "src/abs.ts");
    const text = inClause ? readFileSync(s.options.contracts, "utf8") : source;
    assert.equal(text.slice(span!.startUtf16, span!.endUtf16), inClause ? JSON.stringify(at) : at);
    // No program is written for it.
    assert.equal(receipt!.targets[0]!.claim, undefined);
  });
}

// The one function without a body is taken as given, and the receipt says so for a target with `%` on numbers only.
for (const [body, said] of [["return x % 3;", true], ["let r = x; r %= 3; return r;", true], ["return x / 3;", false]] as const) {
  test(`the receipt of ${body} ${said ? "names" : "does not name"} the postconditions of js_num_rem`, LIMIT, async (t) => {
    const source = `export function abs(x: number): number {\n  ${body}\n}\n`;
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: [] }] });
    const { output, receipt } = await run({ ...s.options, openCapabilities: ALL_CAPABILITIES });
    assert.ok(receipt !== undefined, JSON.stringify(output));
    const claim = receipt.targets[0]!.claim!;
    const trusted = claim.assumptions.find(({ id }) => id === "trusted-tools")!.text;
    assert.deepEqual(trusted.includes("the postconditions of js_num_rem in semantics/remainder.vpr"), said);
  });
}

// The obligations of `**` pass the checks of the decision and of the receipt.
test("a proved target with ** lists an obligation for the exponent of each power", LIMIT, async (t) => {
  const source = "export function abs(x: bigint): bigint {\n  let r = x ** 2n;\n  r **= 3n;\n  return r;\n}\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: ["result === result ** 1n"] }] });
  const { output, receipt } = await run({ ...s.options, openCapabilities: ALL_CAPABILITIES });
  assert.ok(receipt !== undefined, JSON.stringify(output));
  const [target] = receipt.targets;
  assert.equal(target!.status, "PROVED", JSON.stringify(target));
  assert.deepEqual(target!.obligations!.filter(({ kind }) => kind.endsWith("_exponent")).map(({ kind, state }) => [kind, state]).sort(),
    [["contract_exponent", "PROVED"], ["source_exponent", "PROVED"], ["source_exponent", "PROVED"]]);
});

// The proof takes the bit-vector functions of bits.vpr as given, and the receipt says so for such a target only.
for (const [body, profile, said] of [["return x & 1;", "m5", true], ["let r = x; r >>>= 1; return r;", "m5", true], ["return x + 1;", "m3", false]] as const) {
  test(`the receipt of ${body} has the profile ${profile} and ${said ? "names" : "does not name"} the bit operators`, LIMIT, async (t) => {
    const source = `export function abs(x: number): number {\n  ${body}\n}\n`;
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: [] }] });
    const { output, receipt } = await run({ ...s.options, openCapabilities: ALL_CAPABILITIES });
    assert.ok(receipt !== undefined, JSON.stringify(output));
    const claim = receipt.targets[0]!.claim!;
    const trusted = claim.assumptions.find(({ id }) => id === "trusted-tools")!.text;
    assert.deepEqual([claim.profile, trusted.includes("semantics/bits.vpr, Z3's bit-vector theory and its fp.to_ieee_bv")], [profile, said]);
  });
}

const NUMBER = (body: string) => `export function abs(x: number): number {\n  ${body}\n}\n`;
const MATH_GATE = "the capability scalar.math is closed: its rules are not qualified, see semantics/qualification.json";
// Every use of the library's `Math`, also one that would be refused with the gate open, names the gate.
for (const [name, source, ensures, at] of [
  ["a call", NUMBER("return Math.round(x);"), [], "Math.round(x)"],
  ["a constant", NUMBER("return x * Math.PI;"), [], "Math.PI"],
  ["a function without an exact meaning", NUMBER("return Math.pow(x, 2);"), [], "Math"],
  ["a call statement", NUMBER("Math.abs(x);\n  return x;"), [], "Math.abs(x)"],
  ["a clause", NUMBER("return x;"), ["Math.abs(result) >= 0"], JSON.stringify("Math.abs(result) >= 0")],
] as const) {
  test(`with scalar.math closed, ${name} that uses Math names the gate`, LIMIT, async (t) => {
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: [...ensures] }] });
    const openCapabilities = new Set([...ALL_CAPABILITIES].filter((id) => id !== "scalar.math"));
    const { output, receipt } = await run({ ...s.options, openCapabilities });
    assert.deepEqual([output.status, output.reasonCode], ["UNSUPPORTED", "UNSUPPORTED_SYNTAX"], JSON.stringify(output));
    const [{ message, span }] = receipt!.targets[0]!.diagnostics as [Diagnostic];
    const text = span!.file === "contracts.json" ? readFileSync(s.options.contracts, "utf8") : source;
    assert.deepEqual([message, text.slice(span!.startUtf16, span!.endUtf16)], [MATH_GATE, at]);
  });
}

test("with scalar.math closed, a Math of the project and a clause that is wrong otherwise do not name the gate", LIMIT, async (t) => {
  const source = "const Math = { twice: 2 };\nexport function abs(x: number): number {\n  return Math.twice;\n}\n" +
    "export function own(Math: number): number {\n  return Math;\n}\n" +
    "export function wrong(x: number): number {\n  return x;\n}\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [
    { symbol: "abs", ensures: [] }, { symbol: "own", ensures: ["result === Math"] }, { symbol: "wrong", ensures: ["result === missing"] }] });
  const openCapabilities = new Set([...ALL_CAPABILITIES].filter((id) => id !== "scalar.math"));
  const { receipt } = await run({ ...s.options, runner: standIn(), openCapabilities });
  assert.ok(receipt!.targets.every((one) => !JSON.stringify(one.diagnostics).includes("scalar.math")), JSON.stringify(receipt!.targets));
  assert.deepEqual(receipt!.targets.slice(1).map((one) => one.reasonCode), [null, "INVALID_CONTRACT"]);
});

// The type check of a clause refuses such a comparison of a value that cannot be `null`. While tagged values
// are closed, the target ends at their gate, as every target that uses them.
for (const clause of ["result !== null", "undefined !== result"]) {
  test(`the clause ${clause} on a bigint is judged by the gate first, and then in words of TypeScript`, LIMIT, async (t) => {
    const s = setup(t, { targets: [{ ensures: [clause] }] });
    const openCapabilities = new Set([...ALL_CAPABILITIES].filter((id) => id !== "scalar.tagged"));
    const closed = await run({ ...s.options, openCapabilities });
    assert.deepEqual([closed.output.status, closed.output.reasonCode], ["UNSUPPORTED", "UNSUPPORTED_SYNTAX"], JSON.stringify(closed.output));
    assert.deepEqual(closed.receipt!.targets[0]!.diagnostics.map((one) => one.message),
      ["the capability scalar.tagged is closed: its rules are not qualified, see semantics/qualification.json"]);
    const open = await run({ ...s.options, out: s.at("out/open") });
    assert.equal(open.output.reasonCode, "INVALID_CONTRACT", JSON.stringify(open.output));
    const operands = clause.startsWith("result") ? "bigint and null or undefined" : "null or undefined and bigint";
    assert.equal(open.receipt!.targets[0]!.diagnostics[0]!.message, `ensures[0]: not-equal does not accept ${operands}`);
  });
}

test("without the parameter of the tests, the gates of semantics/qualification.json count", LIMIT, async (t) => {
  const s = setup(t);
  const { openCapabilities: _, ...options } = s.options;
  const { capabilities } = JSON.parse(readFileSync(join(REPOSITORY, "semantics/qualification.json"), "utf8"));
  const open = ["scalar.bool", "scalar.bigint"].every((id) => capabilities.find((one: { id: string }) => one.id === id).gate === "open");
  const { output } = await run(options);
  assert.equal(output.status, open ? "PROVED" : "UNSUPPORTED", JSON.stringify(output));
});

test("a wrong or missing tool ends the run before the contracts are read", LIMIT, async (t) => {
  const s = setup(t);
  writeFileSync(s.at("z3"), "other");
  writeFileSync(s.options.contracts, "not JSON");
  const result = await run(s.options);
  const receipt = ended(result, "TOOL_ERROR", "TOOL_HASH_MISMATCH", 0);
  assert.equal(receipt.toolchain.z3, undefined);
  assert.ok(receipt.toolchain.jvm);
  // z3 was reached and hashed, and is left out because its hash is wrong.
  assert.equal(receipt.absent!["toolchain.z3"],
    "not recorded: it is missing, does not match the lock file, or was not reached before the run ended with TOOL_HASH_MISMATCH");
  assert.deepEqual([...result.bundle!.files.keys()], ["toolchain.json"]);
});

test("a broken lock file or host configuration still gives a receipt", LIMIT, async (t) => {
  const s = setup(t);
  writeFileSync(s.options.lockPath, "{}");
  const lock = ended(await run(s.options), "TOOL_ERROR", "INVALID_LOCK_FILE", 1);
  assert.deepEqual(Object.keys(lock.toolchain).sort(), ["codeDigest", "frontend", "semanticsDigest"]);
  const other = setup(t, { config: { extra: 1 } });
  ended(await run(other.options), "TOOL_ERROR", "INVALID_HOST_CONFIG", 1);
});

test("an existing --out directory gives OUTPUT_EXISTS and nothing is written", LIMIT, async (t) => {
  const s = setup(t);
  s.write("out/run/keep", "kept");
  const { output, exitCode } = await run({ ...s.options, lockPath: s.at("none") });
  assert.deepEqual([exitCode, output.status, output.reasonCode, output.receipt, output.targets], [2, "INPUT_ERROR", "OUTPUT_EXISTS", null, []]);
  assert.deepEqual(readdirSync(s.at("out/run")), ["keep"]);
});

// Without a receipt the run's diagnostics are all that is printed, and they name --out.
test("an output without a receipt has the home folder as ~", LIMIT, async (t) => {
  const s = setup(t);
  const options = { ...s.options, host: { HOME: s.dir } };
  s.write("out/run/keep", "kept");
  for (const [out, message] of [[s.at("out/run"), "~/out/run exists"], [s.dir, "~ exists"]] as const) {
    const { output } = await run({ ...options, out });
    assert.deepEqual(output.diagnostics, [{ message, span: null }]);
  }
  // A file stands where a folder of --out has to be made.
  s.write("blocked", "a file");
  const { output } = await run({ ...options, out: s.at("blocked/run") });
  assert.equal(output.reasonCode, "EVIDENCE_WRITE_FAILED");
  assert.match(output.diagnostics[0]!.message, /~\/blocked/);
  assert.ok(!JSON.stringify(output).includes(s.dir), JSON.stringify(output));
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
  // The reasons for what is absent follow from the other fields, and validateReceipt has checked them.
  assert.deepEqual(result.receipt!.targets.map(({ absent: _, ...target }) => target), [{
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
  assert.deepEqual(receipt.targets.map((target) => own(target.obligations).map((o) => o.state)), [["PROVED"], ["PROVED"]]);
});

test("a target that cannot be judged ends alone, with the source of each rejection", LIMIT, async (t) => {
  const source = `${ABS}export function loop(x: bigint): bigint { while (x > 0n) { x = x - 1n; } return x; }
export function text(x: symbol): symbol { return x; }
export function fall(x: bigint): bigint { if (true) { return x; } }
`;
  const cases: [Target, string, string][] = [
    [{}, "PROVED", "null"],
    [{ symbol: "none" }, "INPUT_ERROR", "TARGET_NOT_FOUND"],
    [{ file: "src/none.ts" }, "INPUT_ERROR", "TARGET_NOT_FOUND"],
    [{ symbol: "loop" }, "INPUT_ERROR", "MISSING_INVARIANT"],
    [{ symbol: "text" }, "UNSUPPORTED", "UNSUPPORTED_TYPE"],
    [{ symbol: "fall", ensures: ["nothing"] }, "UNSUPPORTED", "MISSING_RETURN"],
    [{ ensures: ["result >= zz", "result + 1n"] }, "INPUT_ERROR", "INVALID_CONTRACT"],
    [{ effects: [{ root: "x", field: "v", mode: "read" }] }, "INPUT_ERROR", "INVALID_CONTRACT"],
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
  assert.match(rejection!.message, /the loop has no invariant/);
  assert.deepEqual(clause!.diagnostics.map(({ span }) => span!.file), ["contracts.json", "contracts.json"]);
});

// The printed result alone tells where each target was rejected: what receipt.json has, and no key without any.
test("each printed target has the diagnostics of the receipt, and no list when it has none", LIMIT, async (t) => {
  const source = `${ABS}export function loop(x: bigint): bigint { while (x > 0n) { x = x - 1n; } return x; }
export function caller(x: bigint): bigint { return loop(x); }
export function other(x: bigint): bigint { do { x = x - 1n; } while (x > 0n); return x; }
`;
  const symbols = ["abs", "loop", "caller", "other"];
  const s = setup(t, { files: { "src/abs.ts": source }, targets: symbols.map((symbol) => ({ symbol, ensures: [] })) });
  const { output, receipt } = await run(s.options);
  assert.deepEqual(output.targets.map((one) => String(one.reasonCode)), ["null", "MISSING_INVARIANT", "INVALID_CALLEE", "UNSUPPORTED_SYNTAX"]);
  const [proved, ...rejected] = output.targets;
  assert.ok(!("diagnostics" in proved!), JSON.stringify(proved));
  assert.deepEqual(rejected.map((one) => one.diagnostics), receipt!.targets.slice(1).map((one) => one.diagnostics));
  const [{ message, span }] = rejected[0]!.diagnostics as [Diagnostic];
  assert.match(message, /the loop has no invariant.*"startByte": \d+, "endByte": \d+/);
  assert.equal(source.slice(span!.startUtf16, span!.endUtf16), "while (x > 0n) { x = x - 1n; }");
});

test("a type error is printed with its position, among the diagnostics of the run", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/abs.ts": "export function abs(x: bigint): bigint {\n  return true;\n}\n" } });
  const { output, receipt } = await run(s.options);
  assert.equal(output.reasonCode, "TYPE_ERROR");
  assert.deepEqual(output.diagnostics, receipt!.diagnostics);
  assert.equal(output.diagnostics[0]!.span!.file, "src/abs.ts");
  assert.deepEqual(output.targets.map((one) => one.diagnostics), receipt!.targets.map((one) => one.diagnostics.length ? one.diagnostics : undefined));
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
  assert.deepEqual(receipt!.targets[0]!.nonVacuity, {
    method: "user", status: "witness_found", witness: [{ type: "bigint", value: "-7" }], limitReached: false,
    witnessDigest: h('[{"type":"bigint","value":"-7"}]'),
  });
  assert.match(receipt!.targets[1]!.diagnostics[0]!.message, /needs a bigint for x/);
  assert.ok(bundle!.files.has("witnesses.json"));
});

test("impossible preconditions give VACUOUS_CONTRACT without a main proof", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ requires: ["x > 0n", "x < 0n"] }] });
  const runner = standIn((program) => (program.includes("assert false") ? { outcome: "success" } : {}));
  const { output, exitCode, receipt, bundle } = await run({ ...s.options, runner });
  assert.deepEqual([exitCode, output.status, output.reasonCode], [2, "INPUT_ERROR", "VACUOUS_CONTRACT"]);
  const [target] = receipt!.targets;
  assert.deepEqual([target!.nonVacuity!.method, target!.nonVacuity!.status, target!.backend, target!.replay], ["silicon", "impossible", undefined, undefined]);
  assert.deepEqual(own(target!.obligations).map((o) => o.state), ["NOT_RUN"]);
  assert.deepEqual([...bundle!.files.keys()].filter((path) => path.startsWith("targets/")).sort(), [
    "targets/0/map.json", "targets/0/obligations.json", "targets/0/precondition-log.txt", "targets/0/precondition-result.json",
    "targets/0/precondition.vpr", "targets/0/program.vpr", "targets/0/resolved-contract.json",
  ]);
});

test("a precondition program that fails ends the target; one that runs out of time does not", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ requires: ["x * x === 2n"] }] });
  const when = (outcome: Outcome) => standIn((program) => (program.includes("assert false") ? { outcome } : {}));
  const failed = await run({ ...s.options, runner: when("internal_error") });
  assert.deepEqual([failed.exitCode, failed.output.reasonCode], [3, "RUNNER_FAILED"]);
  assert.equal(failed.receipt!.targets[0]!.backend, undefined);
  const slow = await run({ ...s.options, out: s.at("out/slow"), runner: when("timeout") });
  assert.deepEqual([slow.exitCode, slow.output.reasonCode], [2, "PRECONDITION_INHABITATION_UNKNOWN"]);
  const [target] = slow.receipt!.targets;
  assert.deepEqual([target!.nonVacuity!.status, target!.backend!.decision, target!.replay], ["unknown", "success", { status: "not_needed" }]);
});

test("a rejected obligation without a container program is NOT_PROVED, with replay unavailable", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ ensures: ["result > 0n"] }] });
  const { output, exitCode, receipt, bundle } = await run({ ...s.options, runner: refusing });
  assert.deepEqual([exitCode, output.status, output.reasonCode], [1, "NOT_PROVED", "OBLIGATION_REJECTED"]);
  const [target] = receipt!.targets;
  assert.deepEqual(target!.replay, { status: "unavailable" });
  assert.match(target!.diagnostics[0]!.message, /container program.*not_configured/);
  assert.deepEqual(own(target!.obligations).map((o) => o.state), ["REJECTED"]);
  assert.ok(!bundle!.files.has("targets/0/replay.json"));
});

test("replay gets only the analysis time that the run has left", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ ensures: ["result > 0n"] }] });
  const given: (number | undefined)[] = [];
  const compilers: (string | undefined)[] = [];
  await run({
    ...s.options,
    runner: refusing,
    replay: async ({ analysisLimitMs, compiler }) => {
      given.push(analysisLimitMs);
      compilers.push(compiler);
      return { replay: { status: "unavailable" }, inputs: [], outcomes: [] };
    },
  });
  const [left] = given;
  assert.ok(left !== undefined && left > 0 && left < 600_000, `analysisLimitMs ${left}`);
  // The same program that reads the clauses, named explicitly.
  assert.match(compilers[0] ?? "none", /[/\\]lib[/\\]tsc$/);
});

test("the clauses are read within the analysis time that the run has left", LIMIT, async (t) => {
  const s = setup(t);
  const given: (number | undefined)[] = [];
  const compilers: (string | undefined)[] = [];
  await run({
    ...s.options,
    parse: async (clauses, start, compiler, limitMs) => {
      given.push(limitMs);
      compilers.push(compiler);
      return parseClauses(clauses, start, compiler, limitMs);
    },
  });
  const [left] = given;
  assert.ok(left !== undefined && left > 0 && left < 600_000, `limitMs ${left}`);
  // The approved compiler, named: the client would choose one itself.
  assert.match(compilers[0] ?? "none", /[/\\]lib[/\\]tsc$/);
});

test("a failing input found by replay gives VIOLATION and replay.json", LIMIT, async (t) => {
  const s = withEngine(t);
  const { output, exitCode, receipt, bundle } = await run({ ...s.options, runner: refusing });
  assert.deepEqual([exitCode, output.status, output.reasonCode], [1, "VIOLATION", "POSTCONDITION_VIOLATED"], JSON.stringify(receipt!.targets[0]));
  const { replay, diagnostics } = receipt!.targets[0]!;
  assert.deepEqual([replay!.status, replay!.witness, replay!.clauseId], ["violation_found", [{ type: "bigint", value: "0" }], "ensures[0]"]);
  assert.equal(replay!.executionIdentity!.image, realLock.replayImage);
  assert.deepEqual(diagnostics, []);
  const recorded = JSON.parse(bundle!.files.get("targets/0/replay.json")!.toString());
  assert.equal(recorded.runs[0].violates, "ensures[0]");
  assert.deepEqual(receipt!.toolchain.containerEngine, { name: "podman", version: "5.0.0" });
});

// Evidence design "Invocation manifest": the compiler that reads what replay will load judges a target.
test("invocations.json lists the compiler start of replay under its target", LIMIT, async (t) => {
  const s = withEngine(t);
  const { bundle } = await run({ ...s.options, runner: refusing });
  const { runs } = JSON.parse(bundle!.files.get("invocations.json")!.toString());
  const started = runs.map(({ tool, target }: { tool: string; target: number | null }) => `${tool} ${target}`);
  assert.ok(started.includes("compiler 0"), started.join(", "));
});

test("a main proof that runs out of time replays, and is INCONCLUSIVE without a violation", LIMIT, async (t) => {
  const s = withEngine(t, [{}]);
  const { output, exitCode, receipt } = await run({ ...s.options, runner: standIn(() => ({ outcome: "timeout" })) });
  assert.deepEqual([exitCode, output.status, output.reasonCode], [2, "INCONCLUSIVE", "TIMEOUT"]);
  const [target] = receipt!.targets;
  // The container ran, so the receipt says which image, module and harness it ran (R-SEC-04).
  const { executionIdentity, ...replay } = target!.replay!;
  assert.deepEqual(replay, { status: "no_violation_found" });
  assert.equal(executionIdentity!.harnessSha256, h(readFileSync(join(REPOSITORY, "src/evidence/harness.mjs"), "utf8")));
  assert.deepEqual([target!.backend!.exitCode, target!.backend!.observedMembers], [null, []]);
});

test("SIGTERM during the analysis gives exit code 143, no output, no bundle, no process and no folder", LIMIT, async (t) => {
  // The compiler is a shell script here, which the filter does not run.
  const s = setup(t, { config: { confinePath: NO_LAUNCHER, allowUnconfinedCompiler: true } });
  const compiler = s.write("tsc", `#!/bin/sh\necho $$ > ${s.at("pid.tmp")}\nmv ${s.at("pid.tmp")} ${s.at("pid")}\nexec sleep 600\n`, 0o755);
  const { runner: _, ...options } = s.options;
  const child = spawn(process.execPath, [INTERRUPT, JSON.stringify({ ...options, compiler })], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => void child.kill("SIGKILL"));
  // So that a compiler which verify does not kill does not outlive a failed test.
  t.after(() => {
    try {
      const pid = Number(readFileSync(s.at("pid"), "utf8"));
      // Never 0, which an empty file gives: it names the group of this process.
      if (pid > 1) process.kill(pid, "SIGKILL");
    } catch {
      // It was killed, as the test expects.
    }
  });
  let stdout = "";
  child.stdout.on("data", (data) => (stdout += data));
  const ended = new Promise<number | null>((done) => child.on("close", done));
  while (!existsSync(s.at("pid")) && child.exitCode === null) await new Promise((done) => setTimeout(done, 20));
  child.kill("SIGTERM");
  assert.deepEqual([await ended, stdout], [143, ""]);
  assert.deepEqual(readdirSync(s.at("work")), []);
  assert.ok(!existsSync(s.at("out")));
  assert.ok(await gone(Number(readFileSync(s.at("pid"), "utf8"))), "the compiler still runs");
});

const tsc = () => join(installedPrograms().typescriptPlatform, "lib", "tsc");

test("a project with another TypeScript version is refused", LIMIT, async (t) => {
  const files = { "node_modules/typescript/package.json": '{"name":"typescript","version":"5.0.0"}' };
  const s = setup(t, { files });
  const { output } = await run(s.options);
  assert.deepEqual([output.status, output.reasonCode], ["UNSUPPORTED", "UNSUPPORTED_COMPILER_VERSION"]);
});

test("a success that leaves out a member of the program is not accepted", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x / 2n;\n}\n" }, targets: [{ ensures: ["true"] }] });
  const runner = standIn();
  const result = await run({
    ...s.options,
    runner: async (input) => {
      const answer = await runner(input);
      const checked = answer.result!.checkedMembers;
      assert.ok(checked.length > 1, checked.join());
      return { ...answer, result: { ...answer.result!, checkedMembers: checked.filter((name) => name.startsWith("m_")) } };
    },
  });
  assert.deepEqual([result.output.status, result.output.reasonCode], ["TOOL_ERROR", "RESULT_INCONSISTENT"]);
});

test("a compiler that dies between two targets ends the run for both", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: two });
  const compiler = s.write("tsc.sh", `#!/bin/sh\necho $$ >> ${s.at("pids")}\nexec ${tsc()} "$@"\n`, 0o755);
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const runner = standIn();
  const result = await run({
    ...s.options,
    compiler,
    runner: async (input) => {
      // Only the compiler of the project still runs: the one that read the clauses has ended.
      const pids = readFileSync(s.at("pids"), "utf8").trim().split("\n").map(Number).filter((pid) => pid > 1 && alive(pid));
      for (const pid of pids) process.kill(pid, "SIGKILL");
      for (const pid of pids) assert.ok(await gone(pid));
      return runner(input);
    },
  });
  assert.equal(result.receipt!.scope, "run");
  assert.deepEqual(result.output.targets.map((target) => target.reasonCode), ["COMPILER_FAILED", "COMPILER_FAILED"]);
});

test("a tool that is inside the project is refused", LIMIT, async (t) => {
  const s = setup(t);
  const config = JSON.parse(readFileSync(s.options.configPath!, "utf8"));
  s.write("config.json", JSON.stringify({ ...config, z3Path: s.write("app/z3", "z3") }));
  const { output } = await run(s.options);
  assert.deepEqual([output.status, output.reasonCode], ["TOOL_ERROR", "INVALID_HOST_CONFIG"]);
});

test("an input file that cannot be read is named relative to the project, with the error code", LIMIT, async (t) => {
  const s = setup(t);
  chmodSync(s.options.contracts, 0o000);
  const { output, receipt } = await run(s.options);
  assert.deepEqual([output.reasonCode, output.diagnostics], ["INVALID_CONTRACT", [{ message: "contracts.json cannot be read: EACCES", span: null }]]);
  assert.ok(!JSON.stringify(receipt).includes(s.dir));
  const missing = await run({ ...s.options, contracts: s.at("beside.json"), out: s.at("out/missing") });
  assert.ok(missing.output.diagnostics[0]!.message.startsWith("../beside.json cannot be read"), missing.output.diagnostics[0]!.message);
  assert.ok(!JSON.stringify(missing.receipt).includes(s.dir));
});

test("a message about the host configuration names the setting and no folder", LIMIT, async (t) => {
  const s = setup(t);
  const home = s.at("home");
  const options = { ...s.options, configPath: undefined, host: { HOME: home } };
  const projectFile = s.write("home/project/tsconfig.json", "{}");
  const inside = { schemaVersion: 1, javaPath: s.at("jdk/bin/java"), runnerJarPath: s.at("runner.jar"), z3Path: s.write("home/project/z3", "z3") };
  for (const [name, config, message] of [
    ["broken", "{", /viper-ts\/config\.json cannot be read/],
    ["inside", JSON.stringify(inside), /^z3Path in the host configuration is inside the project$/],
  ] as const) {
    s.write("home/.config/viper-ts/config.json", config);
    const { output, receipt } = await run({ ...options, projectFile, out: s.at(`out/${name}`) });
    assert.equal(output.reasonCode, "INVALID_HOST_CONFIG", name);
    assert.match(output.diagnostics[0]!.message, message);
    assert.ok(!JSON.stringify([output.diagnostics, receipt]).includes(s.dir), JSON.stringify(output.diagnostics));
  }
});

test("link/../c.json is the c.json beside the link, as the path is written", LIMIT, async (t) => {
  const s = setup(t);
  // Outside the project: a link in it that leads outside would refuse the whole project.
  s.write("beside/c.json", readFileSync(s.options.contracts, "utf8"));
  s.write("private/sub/x", "");
  s.write("private/c.json", "TOP-SECRET-TEXT");
  symlinkSync(s.at("private/sub"), s.at("beside/link"));
  const { output } = await run({ ...s.options, contracts: `${s.at("beside")}/link/../c.json` });
  assert.equal(output.status, "PROVED");
});

test("the receipt names the paths in the runner's options without a folder, and the runner gets the real paths", LIMIT, async (t) => {
  const s = setup(t);
  const runner = standIn();
  const given: string[] = [];
  const result = await run({
    ...s.options,
    runner: async (input) => {
      given.push(input.z3Path);
      const answer = await runner(input);
      return { ...answer, options: [...answer.options, `--z3Exe=${input.z3Path}`, `--tempDirectory=${input.workDir}/silicon`] };
    },
  });
  assert.equal(result.output.status, "PROVED");
  const { options } = result.receipt!.targets[0]!.backend!;
  assert.deepEqual(options, ["--exhaleMode=1", "--z3Exe=<z3Path>", "--tempDirectory=<temporary folder>"]);
  // Of the proof and of the probes that follow it.
  assert.deepEqual(given, [s.at("z3"), s.at("z3")]);
});

test("a path of the configuration that leads outside, with a fallback inside, refuses the project", LIMIT, async (t) => {
  const s = setup(t, {
    files: {
      "tsconfig.json": '{"compilerOptions":{"paths":{"t":["../shared/t.ts","./fallback/t.ts"]}}}',
      "fallback/t.ts": "export type T = bigint;\n",
      "src/abs.ts": 'import type { T } from "t";\nexport function abs(x: T): T {\n  return x < 0n ? -x : x;\n}\n',
    },
  });
  s.write("shared/t.ts", "export type T = number;\n");
  refusedProject(await run(s.options), "shared");
});

test("a configuration that extends a linked package from outside refuses the project", LIMIT, async (t) => {
  const s = setup(t, { files: { "tsconfig.json": '{"extends":"cfg/tsconfig.json"}' } });
  s.write("cfg/tsconfig.json", '{"compilerOptions":{"strict":true}}');
  s.write("cfg/package.json", '{"name":"cfg"}');
  mkdirSync(s.at("app/node_modules"));
  symlinkSync(s.at("cfg"), s.at("app/node_modules/cfg"));
  refusedProject(await run(s.options), "cfg");
});

test("an include of a file outside refuses the project", LIMIT, async (t) => {
  const s = setup(t, { files: { "tsconfig.json": '{"include":["src","../elsewhere"]}' } });
  s.write("elsewhere/out.ts", ABS);
  refusedProject(await run(s.options), "elsewhere");
});

test("a monorepo verified from its root may use a sibling through a link", LIMIT, async (t) => {
  const s = setup(t, {
    files: {
      "packages/b/package.json": '{"name":"b","type":"module","exports":{".":"./index.ts"}}',
      "packages/b/index.ts": "export type N = bigint;\n",
      "packages/a/abs.ts": 'import type { N } from "b";\nexport function abs(x: N): N {\n  return x < 0n ? -x : x;\n}\n',
      "tsconfig.json": '{"files":["packages/a/abs.ts"]}',
    },
    targets: [{ file: "packages/a/abs.ts" }],
  });
  mkdirSync(s.at("app/node_modules"));
  symlinkSync("../packages/b", s.at("app/node_modules/b"));
  const { output, receipt } = await run(s.options);
  assert.deepEqual([output.status, output.reasonCode], ["PROVED", null], JSON.stringify(receipt));
});

test("a message of a target about the work folder names no folder", LIMIT, async (t) => {
  const s = withEngine(t);
  // A replay cannot start in a folder with a comma in its path.
  const workDir = s.at("w,k");
  mkdirSync(workDir);
  const { receipt } = await run({ ...s.options, workDir, runner: refusing });
  const messages = JSON.stringify(receipt!.targets[0]!.diagnostics);
  assert.match(messages, /comma.*TMPDIR/);
  assert.ok(!JSON.stringify(receipt).includes(s.dir), messages);
});

// The last guard, for a text that names a path although none should.
test("the home folder is written as ~ also behind a link, and not at all when it is /", LIMIT, async (t) => {
  const s = setup(t);
  s.write("real/x", "");
  symlinkSync(s.at("real"), s.at("linked"));
  assert.equal(withoutHome(`${s.at("real")}/a`, s.at("linked")), "~/a");
  assert.equal(withoutHome(`${s.at("linked")}/a`, s.at("linked")), "~/a");
  assert.equal(withoutHome("/etc/a", "/"), "/etc/a");
  // The folder itself, where its name ends; another folder whose name begins with it stays.
  const home = "/home/me";
  assert.equal(withoutHome("mkdir '/home/me'", home), "mkdir '~'");
  assert.equal(withoutHome("/home/me exists, not /home/me: see /home/me.", `${home}/`), "~ exists, not ~: see ~.");
  for (const other of ["/home/me2/a", "/home/me2", "/home/me.bak/a", "/home/me-old", "/home/me_1"]) {
    assert.equal(withoutHome(other, home), other);
  }
});

// §8 of the spec: all targets have a result, so none can be left out of a receipt to make the rest a proof.
test("a bundle whose receipt lacks a requested target is refused", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: two });
  const { receipt } = await run(s.options);
  const kept = { ...receipt!, targets: receipt!.targets.slice(0, 1), artifacts: receipt!.artifacts.filter((a) => !a.relativePath.startsWith("targets/1/")) };
  writeFileSync(join(s.options.out, "receipt.json"), JSON.stringify(kept));
  rmSync(join(s.options.out, "targets/1"), { recursive: true });
  await assert.rejects(readBundle(s.options.out), /the targets are not those of contracts\.json/);
});

// A sender can edit the receipt and the files together. These edits keep every hash and derived field right, so
// only a comparison with contracts.json or with the runner's result shows them.
test("a PROVED bundle that its own files contradict is refused", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ requires: ["x > -100n"], ensures: ["result >= 0n", "result === x || result === -x"] }] });
  const { receipt, bundle } = await run(s.options);
  assert.equal(receipt!.status, "PROVED");
  const file = (path: string) => join(s.options.out, path);
  const forge = async (edit: (target: any, result: any) => void) => {
    const forged: any = structuredClone(receipt);
    const result = JSON.parse(bundle!.files.get("targets/0/runner-result.json")!.toString());
    edit(forged.targets[0], result);
    const claim = forged.targets[0].claim;
    claim.assumptions = assumptionsOf("src/abs.ts", claim.inputDomain, claim.preconditions);
    const written = {
      "targets/0/obligations.json": obligationsFile(explained(forged).targets[0]!.obligations),
      "targets/0/runner-result.json": Buffer.from(JSON.stringify(result)),
    };
    for (const [path, bytes] of Object.entries(written)) {
      writeFileSync(file(path), bytes);
      Object.assign(forged.artifacts.find((one: any) => one.relativePath === path), { sha256: h(bytes.toString()), sizeBytes: bytes.length });
    }
    const sealed = explained(forged);
    // The receipt itself is in order.
    assert.equal(validateReceipt(sealed), null);
    writeFileSync(file("receipt.json"), JSON.stringify(sealed));
    return readBundle(s.options.out);
  };
  await forge(() => {});
  const clauses = /the clauses of targets\/0 are not those of contracts\.json/;
  await assert.rejects(forge((target) => {
    target.claim.postconditions.pop();
    target.obligations = target.obligations.filter((one: { clauseId?: string }) => one.clauseId !== "ensures[1]");
  }), clauses, "a postcondition left out");
  await assert.rejects(forge((target) => {
    target.claim.preconditions = [];
    // With what version 3 has of it, so that the receipt stays in order.
    target.obligations = target.obligations.filter((one: { clauseId?: string }) => one.clauseId !== "requires[0]");
    target.obligations.filter((one: { kind: string }) => one.kind === "well_formed")
      .forEach((one: { id: string }, n: number) => (one.id = `well_formed:${n}`));
    const admission = target.obligations.find((one: { kind: string }) => one.kind === "precondition_admission");
    Object.assign(admission, { origin: "source", sourceSha256: target.target.sourceSha256, sourceSpan: { ...admission.sourceSpan, file: "src/abs.ts" } });
  }), clauses, "a precondition left out");
  await assert.rejects(forge((target) => (target.claim.postconditions[0].text = "result >= -1n")), clauses, "another text");
  await assert.rejects(forge((_, result) => (result.outcome = "verification_failure")), /runner-result\.json of targets\/0/, "no success");
  await assert.rejects(forge((_, result) => (result.checkedMembers = [])), /runner-result\.json of targets\/0/, "other members");
});

test("after a run failure, the reasons of a refused and a vacuous target claim nothing about how they ended", LIMIT, async (t) => {
  const source = `${TWO["src/abs.ts"]}export function loop(x: bigint): bigint { while (x > 0n) { x = x - 1n; } return x; }\n`;
  const s = setup(t, {
    files: { "src/abs.ts": source },
    targets: [{ symbol: "loop" }, { requires: ["x > 0n", "x < 0n"] }, { symbol: "other" }],
  });
  // Nothing fails in the precondition program of abs, so its preconditions are impossible.
  const runner = standIn((program) => (program.includes("m_abs") && program.includes("assert false") ? { errors: [] } : {}));
  const result = await run({
    ...s.options,
    runner: async (input) => {
      if (readFileSync(input.programPath, "utf8").includes("m_other")) writeFileSync(s.at("app/src/abs.ts"), ABS);
      return runner(input);
    },
  });
  const [refused, vacuous] = ended(result, "INPUT_ERROR", "SOURCE_CHANGED", 3).targets;
  for (const field of ["claim", "obligations", "nonVacuity", "backend", "replay"]) {
    assert.equal(refused!.absent![field], hidden("SOURCE_CHANGED"), field);
  }
  assert.ok(vacuous!.claim);
  assert.equal(vacuous!.absent!.backend, hidden("SOURCE_CHANGED"));
});

// §8 "All targets have a result": also those of a run that ends before contracts.json is accepted.
for (const [reasonCode, broken] of [
  ["TOOL_HASH_MISMATCH", (s: ReturnType<typeof setup>) => writeFileSync(s.at("z3"), "other")],
  ["TOOL_MISSING", (s: ReturnType<typeof setup>) => rmSync(s.at("z3"))],
  ["INVALID_HOST_CONFIG", (s: ReturnType<typeof setup>) => writeFileSync(s.options.configPath!, "{}")],
] as const) {
  test(`${reasonCode}: every requested target has a result`, LIMIT, async (t) => {
    const s = setup(t, { files: TWO, targets: two });
    broken(s);
    const receipt = ended(await run(s.options), "TOOL_ERROR", reasonCode, 2);
    assert.deepEqual(receipt.targets.map((one) => one.target), [
      { relativePath: "src/abs.ts", symbol: "abs" }, { relativePath: "src/abs.ts", symbol: "other" },
    ]);
    assert.equal(receipt.absent!.targets, undefined);
  });
}

test("targets that cannot be read safely are not named, and the receipt says why it has none", LIMIT, async (t) => {
  const s = setup(t);
  writeFileSync(s.at("z3"), "other");
  const good = readFileSync(s.options.contracts, "utf8");
  s.write("elsewhere.json", good);
  symlinkSync(s.at("elsewhere.json"), s.at("app/link.json"));
  const cases = {
    // The last of two equal keys would win.
    "duplicate key": s.write("app/twice.json", good.replace('"symbol":"abs"', '"symbol":"x","symbol":"abs"')),
    "a target twice": s.write("app/same.json", JSON.stringify({ schemaVersion: 1, targets: [contractOf({}), contractOf({})] })),
    "not the format": s.write("app/other.json", "{}"),
    "a link": s.at("app/link.json"),
    "no file": s.at("app/none.json"),
  };
  for (const [why, contracts] of Object.entries(cases)) {
    const receipt = ended(await run({ ...s.options, contracts, out: s.at(`out/${why}`) }), "TOOL_ERROR", "TOOL_HASH_MISMATCH", 0);
    assert.equal(receipt.absent!.targets, "contracts.json gave no list of targets before the run ended with TOOL_HASH_MISMATCH", why);
  }
});

test("an unaccepted contract file leaves a reason for the targets that the receipt lacks", LIMIT, async (t) => {
  const s = setup(t);
  writeFileSync(s.options.contracts, "{}");
  const receipt = ended(await run(s.options), "INPUT_ERROR", "INVALID_CONTRACT", 0);
  assert.equal(receipt.absent!.targets, "contracts.json gave no list of targets before the run ended with INVALID_CONTRACT");
});

// Passes the test run of replay, whose module is `id`, and answers the run of the target as an engine that
// could not create the container.
const FULL_DISK = ENGINE.replace("  import(folder", `  if (request.export !== "id") {
    console.error("Error: no space left on device");
    process.exit(125);
  }
  import(folder`);

test("a replay whose container was never created names no execution", LIMIT, async (t) => {
  const s = withEngine(t);
  writeFileSync(s.at("engine"), FULL_DISK);
  const { receipt, bundle } = await run({ ...s.options, runner: refusing });
  const [target] = receipt!.targets;
  assert.deepEqual([target!.status, target!.reasonCode], ["TOOL_ERROR", "CONFINEMENT_FAILED"]);
  assert.equal(target!.replay!.status, "failed");
  assert.equal(target!.replay!.executionIdentity, undefined);
  assert.equal(target!.absent!["replay.executionIdentity"],
    "no execution to identify: replay is failed, and it is not confirmed that a container started");
  assert.ok(!bundle!.files.has("targets/0/replay.json"));
  assert.match(target!.diagnostics.at(-1)!.message, /it is not confirmed that the container started/);
});

// Each engine is configured and there, and cannot start a container or cannot confine one.
const BROKEN_ENGINES: [string, (engine: string) => string][] = [
  ["another program", (engine) => engine.replace("podman version 5.0.0", "hello")],
  ["a failed test run", (engine) => engine.replace("returned: request.inputs[0][0]", 'returned: { type: "bigint", value: "8" }')],
  ["a test run that sees no confinement", (engine) => engine.replace("returned: request.inputs[0][0]", 'returned: { type: "bigint", value: "-1" }')],
  ["a test run that names what it did not expect", (engine) => engine.replace("returned: request.inputs[0][0]", 'threw: { name: "NotConfined", message: "environment variable \\"TOKEN\\"" }')],
  ["an image inspection and a listing that both fail", (engine) => engine.replace("const args = process.argv.slice(2);", "const args = process.argv.slice(2);\nif (args[0] === \"image\" || args[0] === \"ps\") process.exit(125);")],
];

test("a configured container program that cannot start or confine is a TOOL_ERROR of the target", LIMIT, async (t) => {
  for (const [name, broken] of BROKEN_ENGINES) {
    const s = withEngine(t);
    writeFileSync(s.at("engine"), broken(ENGINE));
    const { output, exitCode, receipt } = await run({ ...s.options, runner: refusing });
    assert.deepEqual([exitCode, output.status, output.reasonCode], [3, "TOOL_ERROR", "CONFINEMENT_FAILED"], name);
    const [target] = receipt!.targets;
    assert.equal(target!.replay!.status, "failed", name);
    assert.match(target!.diagnostics.at(-1)!.message, /says nothing about the code/, name);
    if (name.includes("names")) assert.match(target!.diagnostics.at(-1)!.message, /not_confined: environment variable "TOKEN"/);
  }
});

test("a missing image leaves replay unavailable and the target NOT_PROVED", LIMIT, async (t) => {
  const s = withEngine(t);
  writeFileSync(s.at("engine"), ENGINE.replace("const args = process.argv.slice(2);",
    'const args = process.argv.slice(2);\nif (args[0] === "image" && args[1] === "inspect") process.exit(1);'));
  const { output, receipt } = await run({ ...s.options, runner: refusing });
  assert.deepEqual([output.status, output.reasonCode], ["NOT_PROVED", "OBLIGATION_REJECTED"]);
  assert.equal(receipt!.targets[0]!.replay!.status, "unavailable");
});

test("a target with a record ends before lowering: its contract is checked, then the closed gate", LIMIT, async (t) => {
  const interfaces = "interface Cell { value: bigint }\n";
  const source = `${interfaces}export function parameter(a: Cell): bigint { return a.value; }
export function literal(x: bigint): bigint { const c = { value: x }; return c.value; }
export function effect(a: Cell): bigint { return a.value; }
`;
  const read = { root: "a", field: "value", mode: "read" as const };
  const targets = [
    { symbol: "parameter", ensures: ["result === a.value"], effects: [read] },
    { symbol: "literal", ensures: ["result === x"] },
    { symbol: "effect", ensures: ["true"], effects: [{ ...read, field: "more" }] },
  ];
  const s = setup(t, { files: { "src/abs.ts": source }, targets });
  // Only heap.record is closed, and not the gates of semantics/qualification.json, which a campaign closes all.
  const { receipt } = await run({ ...s.options, openCapabilities: WITHOUT_RECORDS });
  assert.deepEqual(receipt!.targets.map((one) => [one.status, one.reasonCode]),
    [["UNSUPPORTED", "UNSUPPORTED_TYPE"], ["UNSUPPORTED", "UNSUPPORTED_SYNTAX"], ["INPUT_ERROR", "INVALID_CONTRACT"]]);
  const [parameter, literal, effect] = receipt!.targets.map((one) => one.diagnostics[0]!);
  const text = ({ span }: typeof parameter & {}) => source.slice(span!.startUtf16, span!.endUtf16);
  assert.match(parameter!.message, /heap\.record is closed/);
  assert.equal(text(parameter!), "Cell");
  assert.equal(text(literal!), "{ value: x }");
  assert.equal(effect!.message, "effects[0]: the type of a has no field more");
  assert.equal(effect!.span!.file, "contracts.json");
});

test("a closed capability is refused also when only a field or the result of a call needs it", LIMIT, async (t) => {
  const source = [
    "interface Cell { value: number }",
    "export function copy(a: Cell, b: Cell): bigint { a.value = b.value; return 0n; }",
    "export function named(a: Cell): bigint { return 0n; }",
    "export function one(x: bigint): number { return 1; }",
    "export function dropped(x: bigint): bigint { one(x); return x; }",
  ].join("\n") + "\n";
  const target = (symbol: string, effects: object[] = []) => ({ symbol, ensures: [], effects });
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [
    target("copy", [{ root: "a", field: "value", mode: "write" }, { root: "b", field: "value", mode: "read" }]),
    target("named", [{ root: "a", field: "value", mode: "read" }]),
    target("one"),
    target("dropped"),
  ] });
  const openCapabilities = new Set([...ALL_CAPABILITIES].filter((id) => id !== "scalar.number"));
  const { receipt } = await run({ ...s.options, openCapabilities });
  const message = "the capability scalar.number is closed: its rules are not qualified, see semantics/qualification.json";
  assert.deepEqual(receipt!.targets.map((one) => [one.status, one.reasonCode, one.claim, one.diagnostics.map((d) => d.message)]),
    receipt!.targets.map(() => ["UNSUPPORTED", "UNSUPPORTED_TYPE", undefined, [message]]));
  const at = receipt!.targets.map((one) => {
    const { startUtf16, endUtf16 } = one.diagnostics[0]!.span!;
    return source.slice(startUtf16, endUtf16);
  });
  // The first use of the field, the record type whose field only an effect names, the result type and the call.
  assert.deepEqual(at, ["a.value", "Cell", "number", "one(x)"]);
});

// Records, from the source to the receipt, with the stand-in for Silicon.
const CELLS = "interface Cell { value: bigint }\nexport function f(a: Cell, b: Cell): bigint {\n  a.value = a.value + 1n;\n  return b.value;\n}\n";
const UPDATE: Target = {
  symbol: "f",
  ensures: ["a === b ? result === old(b.value) + 1n : result === old(b.value)"],
  effects: [{ root: "a", field: "value", mode: "write" }, { root: "b", field: "value", mode: "read" }],
};

test("a record target has its effects, objects and assumptions in the claim, and PROVED needs them all", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/abs.ts": CELLS }, targets: [UPDATE] });
  const { exitCode, output, receipt, bundle } = await run(s.options);
  // PROVED also says that the facts of the decision had the effects: its obligations would not fit none.
  assert.deepEqual([exitCode, output.status, output.reasonCode], [0, "PROVED", null], JSON.stringify(receipt?.targets[0]));
  const { claim, obligations } = receipt!.targets[0]!;
  assert.deepEqual(claim!.effects, [
    { id: "effects[0]", root: "a", field: "value", mode: "write" },
    { id: "effects[1]", root: "b", field: "value", mode: "read" },
  ]);
  const fields = [{ name: "value", type: "bigint" }];
  assert.deepEqual(claim!.inputDomain, [{ name: "a", type: "record", fields }, { name: "b", type: "record", fields }]);
  for (const feature of ["heap.record", "read-field", "write-field", "scalar.bigint"]) assert.ok(claim!.features.includes(feature), feature);
  // The texts of the M3 design, "Assumptions".
  const object = (name: string) =>
    `${name} is an ordinary object: not null, an array, a function, a proxy or another exotic object. It may be the same object as another parameter`;
  const property = (name: string) => `${name}.value is an own data property that holds a value of type bigint, not a getter and not inherited`;
  const texts = new Map(claim!.assumptions.map(({ id, text }) => [id, text]));
  assert.deepEqual(
    ["domain[0]", "domain[0].value", "domain[0].value.writable", "domain[1]", "domain[1].value", "domain[1].value.writable", "no-interference"]
      .map((id) => texts.get(id)),
    [object("a"), property("a"), "a.value is writable", object("b"), property("b"), undefined,
      "no other code changes the records, their property descriptors or their prototypes during the call"],
  );
  assert.equal(claim!.assumptions.at(-1)!.id, "no-interference");
  assert.match(texts.get("typed-callers")!, /a value that inputDomain describes/);
  assert.deepEqual(own(obligations).map((o) => [o.kind, o.clauseId ?? null]), [
    ["postcondition", "ensures[0]"], ["frame", "effects[1]"], ["permission_return", "effects[0]"], ["permission_return", "effects[1]"],
    ["read_effect", null], ["read_effect", null], ["write_effect", null],
  ]);
  assert.match(stripNodes(bundle!.files.get("targets/0/program.vpr")!.toString()), /^field f0_value: Int$/m);
  const resolved = JSON.parse(bundle!.files.get("targets/0/resolved-contract.json")!.toString());
  const contracts = bundle!.files.get("contracts.json")!;
  const at = ({ startByte, endByte }: { startByte: number; endByte: number }) => contracts.subarray(startByte, endByte).toString();
  assert.deepEqual(resolved.effects.map(({ span, ...effect }: { span: never }) => effect), claim!.effects);
  for (const { span, field } of resolved.effects) assert.ok(at(span).includes(field), at(span));
  const [ensures] = resolved.clauses;
  assert.ok(at(ensures.span).includes(ensures.text), at(ensures.span));
  assert.equal(ensures.expression,
    "(if (=== a:record b:record) (=== result:bigint (+ entry:(b).value:bigint 1:bigint)) (=== result:bigint entry:(b).value:bigint))");
});

// A copy of the program that loses an obligation of one access: its own emitter is not the only witness that
// each access of the body is checked.
test("an access whose obligation is missing from the emitted ones ends as TOOL_ERROR", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/abs.ts": CELLS }, targets: [UPDATE] });
  const program = s.at("program");
  for (const path of ["src", "schemas", "semantics", "toolchain.lock.json", "package.json"]) {
    cpSync(join(REPOSITORY, path), join(program, path), { recursive: true });
  }
  symlinkSync(join(REPOSITORY, "node_modules"), join(program, "node_modules"));
  const analysis = join(program, "src/analysis.ts");
  const emitted = "program.obligations.map(";
  const source = readFileSync(analysis, "utf8");
  assert.ok(source.includes(emitted));
  writeFileSync(analysis, source.replace(emitted,
    'program.obligations.filter((one, i, all) => i !== all.findLastIndex((other) => other.kind === "read_effect")).map('));
  const copy: { verify: typeof verify } = await import(join(program, "src/verify.ts"));
  const { output, exitCode } = await copy.verify(s.options);
  assert.deepEqual([exitCode, output.status, output.reasonCode], [3, "TOOL_ERROR", "RESULT_INCONSISTENT"], JSON.stringify(output));
  const { receipt } = await readBundle(s.options.out);
  assert.match(receipt.targets[0]!.diagnostics[0]!.message, /one for each field read and field write of the body/);
});

// A copy of the program that loses the obligations of one kind of division: what the body and the clauses
// need is counted apart from the program that makes the obligations.
for (const kind of ["source_division", "contract_division"]) {
  test(`a ${kind} missing from the emitted obligations ends as TOOL_ERROR`, LIMIT, async (t) => {
    const source = "export function abs(x: bigint): bigint {\n  const half = x / 2n;\n  return x % 2n === 0n ? half : half;\n}\n";
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ requires: ["x / 2n >= 0n"], ensures: ["result === x / 2n"] }] });
    const program = s.at("program");
    for (const path of ["src", "schemas", "semantics", "toolchain.lock.json", "package.json"]) {
      cpSync(join(REPOSITORY, path), join(program, path), { recursive: true });
    }
    symlinkSync(join(REPOSITORY, "node_modules"), join(program, "node_modules"));
    const analysis = join(program, "src/analysis.ts");
    const emitted = "program.obligations.map(";
    const text = readFileSync(analysis, "utf8");
    assert.ok(text.includes(emitted));
    writeFileSync(analysis, text.replace(emitted, `program.obligations.filter((one) => one.kind !== "${kind}").map(`));
    const copy: { verify: typeof verify } = await import(join(program, "src/verify.ts"));
    const { output, exitCode } = await copy.verify(s.options);
    assert.deepEqual([exitCode, output.status, output.reasonCode], [3, "TOOL_ERROR", "RESULT_INCONSISTENT"], JSON.stringify(output));
    const { receipt } = await readBundle(s.options.out);
    assert.match(receipt.targets[0]!.diagnostics[0]!.message, /one for each division and remainder/);
  });
}

// A small project that would make `verify` run out of memory ends its target, and the next one is still judged.
const HONEST: Target = { symbol: "honest", ensures: ["result === n"] };
const honest = "export function honest(n: bigint): bigint { return n; }\n";
const numbered = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => `${prefix}${i.toString(36)}`);

for (const [name, source, effects, message] of [
  ["20,000 fields, parameters and effects",
    () => `interface C { ${numbered(20_000, "f").map((f) => `${f}: bigint`).join("; ")} }\n` +
      `export function f(${numbered(28_000, "p").map((p) => `${p}:C`).join(",")}): bigint { return 0n; }\n`,
    () => numbered(20_000, "f").map((field) => ({ root: "p0", field, mode: "read" })), /more than 4096 effects/],
  ["23,000 record parameters with one effect each",
    () => `interface C { v: bigint }\nexport function f(${numbered(23_000, "p").map((p) => `${p}:C`).join(",")}): bigint { return pa.v; }\n`,
    () => numbered(23_000, "p").map((root) => ({ root, field: "v", mode: "read" })), /more than 4096 effects/],
  // Each check of an access names all 256 record parameters, here with long names.
  ["256 records and 4,000 accesses",
    () => `interface C { v: bigint }\nexport function f(${numbered(256, "p".repeat(100)).map((p) => `${p}:C`).join(",")}): bigint ` +
      `{ let n=0n;const a=${"p".repeat(100)}1;${"n=a.v;".repeat(4_000)}return n; }\n`,
    () => numbered(256, "p".repeat(100)).map((root) => ({ root, field: "v", mode: "read" })), /Viper program would be longer than 67108864/],
] as const) {
  test(`${name}: the target ends with a reason, and the next one is judged`, { timeout: HANG_MS }, async (t) => {
    const targets = [{ symbol: "f", ensures: [], effects: effects() }, HONEST];
    const s = setup(t, { files: { "src/abs.ts": source() + honest }, targets });
    const { receipt } = await run(s.options);
    assert.deepEqual(receipt!.targets.map((one) => [one.status, one.reasonCode]),
      [["UNSUPPORTED", "UNSUPPORTED_SYNTAX"], ["PROVED", null]]);
    assert.match(receipt!.targets[0]!.diagnostics[0]!.message, message);
  });
}

test("the programs of one run are kept in memory up to a limit, and the targets before it keep their results", LIMIT, async (t) => {
  const source = "export function one(n: bigint): bigint { return n; }\nexport function two(n: bigint): bigint { return n; }\n";
  const targets = ["one", "two"].map((symbol) => ({ symbol, ensures: ["result === n"] }));
  const s = setup(t, { files: { "src/abs.ts": source }, targets });
  const { receipt } = await run({ ...s.options, maxRunProgramBytes: 200 });
  assert.deepEqual(receipt!.targets.map((one) => [one.status, one.reasonCode]),
    [["PROVED", null], ["UNSUPPORTED", "UNSUPPORTED_SYNTAX"]]);
  assert.match(receipt!.targets[1]!.diagnostics[0]!.message, /programs of one run/);
});

// Each target has its own share of the receipt, so that one large target does not use up that of the run.
test("a target over its share of the receipt ends, and the one after it keeps its result", LIMIT, async (t) => {
  const fields = Array.from({ length: 200 }, (_, i) => `f${i}`);
  const source = `interface C { ${fields.map((f) => `${f}: bigint`).join("; ")} }\n` +
    `export function large(a: C): bigint { let n = 0n; ${fields.map((f) => `n = a.${f};`).join("")} return n; }\n` +
    "export function honest(n: bigint): bigint { return n; }\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ symbol: "large", ensures: [] }, { symbol: "honest", ensures: ["result === n"] }] });
  const { receipt } = await run({ ...s.options, maxTargetReceiptBytes: 800_000 });
  assert.deepEqual(receipt!.targets.map((one) => one.reasonCode), ["UNSUPPORTED_SYNTAX", null]);
  assert.match(receipt!.targets[0]!.diagnostics[0]!.message, /more than 800000 bytes in the receipt/);
  assert.equal(receipt!.targets[0]!.claim, undefined);
});

// The precondition program is kept too.
test("the precondition program counts for the programs of one run", LIMIT, async (t) => {
  // Without a candidate that satisfies the clause, Silicon is asked for an input.
  const s = setup(t, { targets: [{ requires: ["x * x === 2n"] }] });
  const runner = standIn((program) => (program.includes("assert false") ? {} : {}));
  const { bundle } = await run({ ...s.options, runner });
  const size = (name: string) => stripNodes(bundle!.files.get(`targets/0/${name}.vpr`)!.toString()).length;
  const both = size("program") + size("precondition");
  const small = await run({ ...s.options, runner, out: s.at("out/small"), maxRunProgramBytes: both - 1 });
  assert.equal(small.receipt!.targets[0]!.reasonCode, "UNSUPPORTED_SYNTAX");
});

// Design "Limits of one target": each clause is parsed as a file of its own, which takes memory and time.
test("a target with more than 1,000 clauses ends before they are parsed, and the others keep their results", LIMIT, async (t) => {
  const source = "export function many(p: boolean): boolean { return p; }\nexport function honest(n: bigint): bigint { return n; }\n";
  const targets = [
    { symbol: "many", requires: Array<string>(600).fill("p"), ensures: Array<string>(401).fill("result === p") },
    { symbol: "honest", ensures: ["result === n"] },
  ];
  const s = setup(t, { files: { "src/abs.ts": source }, targets });
  let parsed = 0;
  const { receipt } = await run({ ...s.options, parse: (clauses, start, compiler, limit) => (parsed += clauses.length, parseClauses(clauses, start, compiler, limit)) });
  assert.deepEqual(receipt!.targets.map((one) => one.reasonCode), ["UNSUPPORTED_SYNTAX", null]);
  assert.match(receipt!.targets[0]!.diagnostics[0]!.message, /more than 1000 clauses/);
  assert.equal(parsed, 1);
});

test("the targets of one run have at most 10,000 clauses parsed, and those with the most end", LIMIT, async (t) => {
  const names = Array.from({ length: 12 }, (_, i) => `f${i}`);
  const source = [...names, "honest"].map((name) => `export function ${name}(p: boolean): boolean { return p; }\n`).join("");
  const targets = [...names, "honest"].map((symbol) => ({ symbol, requires: Array<string>(symbol === "honest" ? 1 : 1000).fill("p"), ensures: [] }));
  const s = setup(t, { files: { "src/abs.ts": source }, targets });
  let parsed = 0;
  const { receipt } = await run({ ...s.options, parse: (clauses, start, compiler, limit) => (parsed += clauses.length, parseClauses(clauses, start, compiler, limit)) });
  assert.deepEqual(receipt!.targets.map((one) => one.reasonCode),
    [...names.map((_, i) => (i < 9 ? null : "UNSUPPORTED_SYNTAX")), null]);
  assert.match(receipt!.targets[9]!.diagnostics[0]!.message, /more than 10000 clauses/);
  assert.equal(parsed, 9001);
});


// The estimate before the proof is never below what the target then has in the receipt.
for (const [what, errors] of [["proved", false], ["rejected", true]] as const) {
  test(`a target whose ${what} result does not fit the receipt of one run ends before its proof`, LIMIT, async (t) => {
    const source = "interface C { value: bigint }\nexport function f(a: C, b: C, n: bigint): bigint { a.value = n; return b.value / a.value; }\n";
    const targets = [{ symbol: "f", ensures: ["result === 1n"], effects: ["a", "b"].map((root) => ({ root, field: "value", mode: "write" })) }];
    const s = setup(t, { files: { "src/abs.ts": source }, targets });
    let proofs = 0;
    const runner = standIn((program) => {
      proofs++;
      return errors && !program.includes("assert false") ? { outcome: "timeout" } : {};
    });
    const { receipt } = await run({ ...s.options, runner });
    const length = Buffer.byteLength(JSON.stringify({ targets: receipt!.targets }, null, 2));
    proofs = 0;
    const small = await run({ ...s.options, runner, out: s.at("out/small"), maxRunReceiptBytes: length });
    assert.deepEqual([small.receipt!.targets[0]!.reasonCode, proofs], ["UNSUPPORTED_SYNTAX", 0]);
  });
}

// replay.json is a file of a bundle too. A container can print enough to make its indented text too long, and
// that would end the whole run without a receipt.
test("a replay record whose indented text is over the file limit is written without spaces", LIMIT, async (t) => {
  const s = setup(t);
  const runner = standIn((program) => (program.includes("assert false") ? {} : { outcome: "timeout" }));
  const replay = async () => ({
    replay: { status: "unavailable" as const }, inputs: [], outcomes: [],
    record: { runs: Array<number>(10_000_000).fill(1) } as never,
  });
  // Without readBundle: the record is no replay record, and no container started for it.
  const { output } = await verify({ ...s.options, runner, replay });
  assert.ok(output.receipt !== null, JSON.stringify(output));
  assert.equal(JSON.parse(readFileSync(output.receipt, "utf8")).targets[0].reasonCode, "TIMEOUT");
  assert.equal(statSync(join(s.options.out, "targets/0/replay.json")).size, 20_000_011);
});

// The evaluation of clauses has a limit of work. What it left untried is said, also when no main proof runs.
const COSTLY = Array<string>(400).fill(`${Array<string>(30).fill("x").join(" * ")} > 0n`);

test("a witness that needs too much work is named, also when the contract is vacuous", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ requires: [...COSTLY, "x === x + 1n"] }] });
  const input = [{ type: "bigint", value: "9".repeat(9999) }];
  const witnesses = s.write("app/witnesses.json", JSON.stringify({ schemaVersion: 1, targets: [{ file: "src/abs.ts", symbol: "abs", inputs: [input] }] }));
  // Silicon proves that no input exists.
  const runner = standIn(() => ({ errors: [] }));
  const { receipt } = await run({ ...s.options, witnesses, runner });
  const [target] = receipt!.targets;
  assert.equal(target!.reasonCode, "VACUOUS_CONTRACT");
  assert.match(target!.diagnostics.map(({ message }) => message).join("\n"), /witness file: inputs\[0\] needs more evaluation work than the limit/);
});

test("a precondition that uses up the limit of work is named", LIMIT, async (t) => {
  // The first clause lets a long candidate through to the products.
  const s = setup(t, { targets: [{ requires: [`x > ${"9".repeat(9000)}n`, ...COSTLY, "x === x + 1n"] }] });
  const { receipt } = await run(s.options);
  const [target] = receipt!.targets;
  assert.equal(target!.reasonCode, "PRECONDITION_INHABITATION_UNKNOWN");
  assert.match(target!.diagnostics.map(({ message }) => message).join("\n"), /witness search stopped at its limit of evaluation work/);
});

// Design "What a run writes and keeps". A message can repeat names of the project, which can be of any length.
test("a message with a very long name of the project is cut, and the receipt is written", LIMIT, async (t) => {
  const long = "L".repeat(10_000);
  const source = `interface B { v: bigint }\ninterface ${long} extends B {}\ntype A = ${long};\n` +
    "export function f(a: A): bigint { return 0n; }\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ symbol: "f", ensures: [] }] });
  const { receipt, output } = await run(s.options);
  assert.ok(receipt, output.diagnostics[0]?.message);
  const messages = receipt.targets[0]!.diagnostics.map((one) => one.message);
  assert.ok(messages.length > 0 && messages.every((message) => message.length <= 500), `${messages.map((m) => m.length)}`);
  assert.match(messages.join(), /characters left out/);
  assert.deepEqual(output.targets[0]!.diagnostics, receipt.targets[0]!.diagnostics);
});

test("the diagnostics of one target have a limit, and the last one says how many are left out", () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ message: `${i} ${"x".repeat(1000)}`, span: null }));
  const kept = receiptDiagnostics(many, "/home/nobody");
  assert.ok(kept.length <= 101, `${kept.length}`);
  assert.ok(Buffer.byteLength(JSON.stringify(kept, null, 2)) <= 48 * 1024);
  assert.equal(kept.at(-1)!.message, `${300 - kept.length + 1} more diagnostics are not listed`);
  assert.deepEqual(receiptDiagnostics(kept, "/home/nobody"), kept);
  const short = many.slice(0, 101).map((one, i) => ({ ...one, message: `${i}` }));
  assert.deepEqual(receiptDiagnostics(short, "/home/nobody"), short);
});

const IDENTITY = { image: `docker.io/library/node@sha256:${"a".repeat(64)}`, moduleSha256: "b".repeat(64), harnessSha256: "c".repeat(64) };
const bigint = (value: string) => ({ type: "bigint" as const, value });
// A replay of abs with `count` runs, of which the second is a violation when asked for.
const recorded = (count: number, violation: boolean, returned = "-1") => withStart(async () => {
  const runs = Array.from({ length: count }, (_, i) => ({
    input: [bigint(`${i + 1}`)], returned: bigint(returned), violates: violation && i === 1 ? "ensures[0]" : null,
  }));
  const replay = violation
    ? { status: "violation_found" as const, witness: runs[1]!.input, concreteOutcome: { returned: runs[1]!.returned }, clauseId: "ensures[0]", executionIdentity: IDENTITY }
    : { status: "no_violation_found" as const, executionIdentity: IDENTITY };
  return { replay, inputs: [], outcomes: [], record: { schemaVersion: 2 as const, executionIdentity: IDENTITY, runs } };
});
const timingOut = standIn((program) => (program.includes("assert false") ? {} : { outcome: "timeout" }));
const replayFile = (bundle: { files: Map<string, Buffer> }, target = 0) =>
  bundle.files.get(`targets/${target}/replay.json`)!.toString();

test("replay.json is written without spaces", LIMIT, async (t) => {
  const s = setup(t);
  const { bundle } = await run({ ...s.options, runner: timingOut, replay: recorded(2, false) });
  assert.doesNotMatch(replayFile(bundle!), /\n /);
});

for (const violation of [false, true]) {
  test(`a replay record that does not fit the bundle is left out${violation ? " but for the run of the violation" : ""}`, LIMIT, async (t) => {
    const s = setup(t);
    const full = await run({ ...s.options, runner: timingOut, replay: recorded(1000, violation) });
    const small = await run({ ...s.options, out: s.at("out/small"), runner: timingOut, replay: recorded(1000, violation), maxBundleBytes: 50_000 });
    assert.ok(small.receipt, small.output.diagnostics[0]?.message);
    const [before, after] = [full.receipt!.targets[0]!, small.receipt.targets[0]!];
    assert.deepEqual([after.status, after.reasonCode], [before.status, before.reasonCode]);
    assert.equal(after.replay!.status, violation ? "violation_found" : "failed");
    assert.match(after.diagnostics.map((one) => one.message).join(), /replay\.json were left out/);
    assert.equal(JSON.parse(replayFile(small.bundle!)).runs.length, violation ? 1 : 0);
    assert.equal(JSON.parse(replayFile(small.bundle!)).cut, true);
  });
}

test("a long log is cut when the bundle would be too long", LIMIT, async (t) => {
  const s = setup(t);
  const stand = standIn();
  const runner = async (input: RunnerInput) => ({ ...(await stand(input)), log: Buffer.alloc(1024 * 1024, "a") });
  const { receipt, bundle, output } = await run({ ...s.options, runner, maxBundleBytes: 500_000 });
  assert.ok(receipt, output.diagnostics[0]?.message);
  assert.equal(receipt.targets[0]!.status, "PROVED");
  assert.ok(bundle!.files.get("targets/0/log.txt")!.length < 70_000);
});

test("a long result of a failed proof is cut when the bundle would be too long", LIMIT, async (t) => {
  const s = setup(t);
  const errors = Array.from({ length: 1000 }, () =>
    ({ kind: "assert.failed", reason: "assertion.false", member: "m_abs", start: null, end: null, message: "m".repeat(1000) }));
  const runner = standIn((program) => (program.includes("assert false") ? {} : { errors }));
  const { receipt, bundle, output } = await run({ ...s.options, runner, maxBundleBytes: 500_000 });
  assert.ok(receipt, output.diagnostics[0]?.message);
  const result = JSON.parse(bundle!.files.get("targets/0/runner-result.json")!.toString());
  assert.deepEqual([result.outcome, result.errors.length], ["verification_failure", 1]);
});

// What is judged depends on the input alone, not on what the proofs and replays of the targets before gave.
test("the targets before one do not decide by their results whether it fits the receipt", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: [{ ensures: ["result >= 0n"] }, { symbol: "other", ensures: ["result >= 0n"] }] });
  const options = { ...s.options, maxRunReceiptBytes: 640_000 };
  const proved = await run(options);
  const long = await run({ ...options, out: s.at("out/long"), runner: timingOut, replay: recorded(2, true, `-${"9".repeat(100_000)}`) });
  assert.deepEqual(proved.receipt!.targets.map((one) => one.claim !== undefined), [true, true]);
  assert.deepEqual(long.receipt!.targets.map((one) => one.claim !== undefined), [true, true]);
});

test("100 small targets are all judged", { timeout: HANG_MS }, async (t) => {
  const names = numbered(100, "g");
  const source = names.map((name) => `export function ${name}(n: bigint): bigint { return n; }\n`).join("");
  const s = setup(t, { files: { "src/abs.ts": source }, targets: names.map((symbol) => ({ symbol, ensures: ["result === n"] })) });
  const { receipt } = await run(s.options);
  assert.deepEqual(receipt!.targets.filter((one) => one.status !== "PROVED"), []);
});

test("the returned value of a target without a bigint parameter counts in its share of the receipt", LIMIT, async (t) => {
  const source = "export function big(p: boolean): bigint { return 1n; }\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ symbol: "big", ensures: ["result === 1n"] }] });
  const { receipt } = await run({ ...s.options, maxTargetReceiptBytes: 300_000 });
  assert.equal(receipt!.targets[0]!.reasonCode, "UNSUPPORTED_SYNTAX");
});

// The state of a trace can list a string or a bigint that can also be `null`, which is as long as any other.
for (const [type, value] of [["string | null", "\"a\""], ["bigint | undefined", "1n"]] as const) {
  test(`a local of type ${type} counts as a long value in the receipt share of its target`, LIMIT, async (t) => {
    const source = `export function f(p: boolean): boolean {\n  let v: ${type} = ${value};\n  while (!p) { p = true; }\n  return p;\n}\n`;
    const loop = { startByte: source.indexOf("while"), endByte: source.indexOf("\n  return p") };
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ symbol: "f", ensures: [], invariants: [{ loop, clauses: ["true"] }] }] });
    const { receipt } = await run({ ...s.options, maxTargetReceiptBytes: 700_000 });
    assert.match(receipt!.targets[0]!.diagnostics[0]?.message ?? "", /more than 700000 bytes in the receipt/, JSON.stringify(receipt!.targets[0]));
  });
}

// The receipt has a limit on its values too, and a target is admitted by an estimate that is never below.
test("a target whose values do not fit the receipt of one run ends before its proof", LIMIT, async (t) => {
  const source = "interface C { value: bigint }\nexport function f(a: C, b: C, n: bigint): bigint { a.value = n; return b.value; }\n";
  const targets = [{ symbol: "f", ensures: ["result === n"], effects: ["a", "b"].map((root) => ({ root, field: "value", mode: "write" })) }];
  const s = setup(t, { files: { "src/abs.ts": source }, targets });
  const full = await run(s.options);
  const { marks } = structureOf(Buffer.from(JSON.stringify(full.receipt!.targets)));
  const small = await run({ ...s.options, out: s.at("out/small"), maxRunReceiptMarks: marks });
  assert.equal(small.receipt!.targets[0]!.reasonCode, "UNSUPPORTED_SYNTAX");
  assert.match(small.receipt!.targets[0]!.diagnostics[0]!.message, /values in the receipt/);
});

test("a count of what was not listed before is not lost when the list is cut again", () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ message: `${i} ${"x".repeat(600)}`, span: null }));
  const kept = receiptDiagnostics([...many, { message: "2900 more rejections are not listed", span: null }], "/home/nobody");
  assert.ok(kept.length < 101);
  assert.equal(kept.at(-1)!.message, `${3000 - (kept.length - 1)} more diagnostics are not listed`);
  // The count of rejected parameters has the range of its function, and a run can have the counts of two lists.
  const span = { file: "src/a.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
  const two = receiptDiagnostics(
    [...many, { message: "50 more errors", span: null }, { message: "2900 more rejections are not listed", span }], "/home/nobody");
  assert.equal(two.at(-1)!.message, `${3050 - (two.length - 1)} more diagnostics are not listed`);
});

const fitted = (name: string, bytes: Buffer, limit = 1000) => {
  const files = new Map([[`targets/0/${name}`, bytes]]);
  const targets = [{ diagnostics: [] as { message: string }[] }] as never[];
  fitBundle(files, targets, { bytes: limit, marks: 80_000_000 });
  return { bytes: files.get(`targets/0/${name}`)!, said: (targets[0] as { diagnostics: { message: string }[] }).diagnostics.map((d) => d.message).join() };
};

test("a result file that is not whole JSON is cut like a log, and stays unreadable", () => {
  const { bytes, said } = fitted("runner-result.json", Buffer.from(`{"errors":["${"x".repeat(3_000_000)}`));
  assert.ok(bytes.length < 70_000, String(bytes.length));
  assert.throws(() => JSON.parse(bytes.toString()));
  assert.match(said, /the middle of runner-result\.json was left out/);
});

test("a cut result says what was left out, also in the file", () => {
  const error = { kind: "k", reason: null, member: null, start: null, end: null, message: "m", counterexample: { a: "x".repeat(100_000) } };
  const result = { schemaVersion: 1, outcome: "verification_failure", siliconVersion: "1", options: [], checkedMembers: [], errors: [error], elapsedMs: 1 };
  const one = fitted("runner-result.json", Buffer.from(JSON.stringify(result)));
  assert.equal(JSON.parse(one.bytes.toString()).cut, true);
  assert.match(one.said, /the counterexample/);
  assert.doesNotMatch(one.said, /all but the first/);
  const two = fitted("runner-result.json", Buffer.from(JSON.stringify({ ...result, errors: [error, error] })));
  assert.match(two.said, /all but the first error/);
});

test("counterexamples with too many different names are cut from the results", () => {
  const error = (from: number) => ({
    kind: "k", reason: null, member: null, start: null, end: null, message: "",
    counterexample: Object.fromEntries(Array.from({ length: 600_000 }, (_, i) => [(from + i).toString(36), ""])),
  });
  const result = (from: number) => Buffer.from(JSON.stringify(
    { schemaVersion: 1, outcome: "verification_failure", siliconVersion: "1", options: [], checkedMembers: [], errors: [error(from)], elapsedMs: 1 }));
  const files = new Map([0, 1].map((i) => [`targets/${i}/runner-result.json`, result(i * 600_000)]));
  const targets = [{ diagnostics: [] }, { diagnostics: [] }] as never[];
  fitBundle(files, targets, { bytes: 512 * 1024 * 1024, marks: 80_000_000, keys: 1_000_000 });
  const cut = [...files.values()].filter((bytes) => (JSON.parse(bytes.toString()) as { cut?: boolean }).cut);
  assert.equal(cut.length, 1);
});

test("a file with more values than one file may have is made smaller, though the bundle has room", () => {
  const error = { kind: "k", reason: null, member: null, start: null, end: null, message: "",
    counterexample: Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`k${i}`, ""])) };
  const bytes = Buffer.from(JSON.stringify(
    { schemaVersion: 1, outcome: "verification_failure", siliconVersion: "1", options: [], checkedMembers: [], errors: [error], elapsedMs: 1 }));
  const files = new Map([["targets/0/runner-result.json", bytes]]);
  fitBundle(files, [{ diagnostics: [] }] as never[], { bytes: 512 * 1024 * 1024, marks: 80_000_000, fileMarks: 1000 });
  assert.equal((JSON.parse(files.get("targets/0/runner-result.json")!.toString()) as { cut?: boolean }).cut, true);
});

// Evidence design "Limits": what version 3 adds takes no room of a limit that version 2 had.
test("a target that just fits a limit without node IDs, map and policy still fits with them", LIMIT, async (t) => {
  const s = setup(t);
  let runs = 0;
  const fits = async (limit: Partial<VerifyOptions>) => {
    const { receipt, output } = await run({ ...s.options, runner: standIn(), ...limit, out: s.at(`out/${runs++}`) });
    return receipt!.targets[0]!.status === "PROVED" && output.status === "PROVED";
  };
  for (const name of ["maxTargetReceiptBytes", "maxRunProgramBytes"] as const) {
    // The smallest limit that a run of version 2 fits. It is a few thousand, so the search doubles up to it first:
    // each step is a run of verify.
    let low = 0;
    let high = 1024;
    while (!await fits({ [name]: high, receiptVersion: 2 })) {
      low = high;
      high *= 2;
      assert.ok(high <= 1 << 24, `${name}: no run fits`);
    }
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (await fits({ [name]: middle, receiptVersion: 2 })) high = middle;
      else low = middle;
    }
    assert.equal(await fits({ [name]: high }), true, `${name} ${high}`);
    assert.equal(await fits({ [name]: high - 1 }), false, `${name} ${high - 1}`);
  }
});

// R-SEM-05: the reader of a bundle refuses a map that says something else than the other files.
test("a bundle with a forged map or node ID is refused", LIMIT, async (t) => {
  const s = setup(t);
  const { bundle } = await run(s.options);
  const read = (path: string) => bundle!.files.get(path)!.toString();
  const forged = async (why: string, path: string, edit: (text: string) => string | null) => {
    const out = s.at(`forged/${why}`);
    cpSync(s.options.out, out, { recursive: true });
    const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
    const listed = receipt.artifacts.find((artifact: { relativePath: string }) => artifact.relativePath === path);
    const text = edit(readFileSync(join(out, path), "utf8"));
    if (text === null) {
      rmSync(join(out, path));
      receipt.artifacts.splice(receipt.artifacts.indexOf(listed), 1);
    } else {
      assert.notEqual(text, readFileSync(join(out, path), "utf8"), why);
      writeFileSync(join(out, path), text);
      Object.assign(listed, { sha256: h(text), sizeBytes: Buffer.byteLength(text) });
    }
    writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
    await assert.rejects(readBundle(out), (error: { reasonCode?: string }) => error.reasonCode === "bundle", why);
  };
  const map = "targets/0/map.json";
  const edited = (edit: (value: any) => void) => (text: string) => {
    const value = JSON.parse(text);
    edit(value);
    return JSON.stringify(value);
  };
  const nodes: string[] = JSON.parse(read(map)).programs["program.vpr"];
  const at = nodes.findIndex((node) => node.split(" ").includes("postcondition:0"));
  await forged("no-map", map, () => null);
  await forged("another-line", map, edited((v) => (v.programs["program.vpr"][0] = v.programs["program.vpr"][0].replace(/^\d+/, "999"))));
  await forged("a-node-more", map, edited((v) => v.programs["program.vpr"].push("999 0")));
  await forged("another-source", map, edited((v) => (v.sources[0].sha256 = "0".repeat(64))));
  await forged("past-the-file", map, edited((v) => (v.origins[0] = v.origins[0].replace(/^(\d+ \d+) \d+/, "$1 9999999"))));
  await forged("no-such-obligation", map, edited((v) => (v.programs["program.vpr"][0] += " postcondition:7")));
  await forged("obligation-moved", map, edited((v) => {
    v.programs["program.vpr"][at] = v.programs["program.vpr"][at].replace(" postcondition:0", "");
    v.programs["program.vpr"][0] += " postcondition:0";
  }));
  await forged("another-clause", map, edited((v) => {
    const origin = Number(v.programs["program.vpr"][at].split(" ")[1]);
    v.origins[origin] = v.origins[origin].replace("ensures[0]", "ensures[1]");
  }));
  await forged("another-node-comment", "targets/0/program.vpr", (text) => text.replace("//@1\n", "//@2\n"));
  await forged("no-invocations", "invocations.json", () => null);
  await forged("another-input", "invocations.json", (text) => text.replace(/"inputSha256": ?"[0-9a-f]{64}"/, `"inputSha256": "${"0".repeat(64)}"`));
});

// R-EVD-01: the manifest names what was started, in order.
test("the bundle lists every compiler and prover that the run started, with no path of the computer", LIMIT, async (t) => {
  const s = setup(t);
  const { bundle } = await run({ ...s.options, runner: standIn() });
  const text = bundle!.files.get("invocations.json")!.toString();
  const { command, runs } = JSON.parse(text);
  assert.deepEqual(command, { name: "verify", timeoutMs: s.options.timeoutMs, witnesses: false });
  assert.deepEqual([...new Set(runs.map((one: { target: number | null; tool: string }) => `${one.target} ${one.tool}`))],
    ["null compiler", "0 runner", "0 probe"]);
  const [compiler] = runs;
  assert.deepEqual([compiler.program, compiler.arguments[0], compiler.environment.VIPER_TS_COMPILER], ["<compiler>", "--api", "<compiler>"]);
  const proof = runs.findLast((one: { tool: string }) => one.tool === "runner");
  assert.equal(proof.inputSha256, h(bundle!.files.get("targets/0/program.vpr")!.toString()));
  assert.doesNotMatch(text, new RegExp(`${s.at("")}|${installedPrograms().typescriptPlatform}`));
  // An input that no candidate gives is searched for by a proof of its own, with its own program.
  const searched = setup(t, { targets: [{ requires: ["x * x === x * 7n + 98n"] }] });
  const second = (await run({ ...searched.options, runner: standIn() })).bundle!;
  const search = JSON.parse(second.files.get("invocations.json")!.toString()).runs
    .find((one: { tool: string }) => one.tool === "precondition");
  assert.equal(search.inputSha256, h(second.files.get("targets/0/precondition.vpr")!.toString()));
  assert.match(second.files.get("targets/0/precondition.vpr")!.toString(), /\/\/@0$/m);
  assert.ok(JSON.parse(second.files.get("targets/0/map.json")!.toString()).programs["precondition.vpr"].length > 0);
  // A run of version 2 has no manifest.
  const older = await run({ ...s.options, runner: standIn(), receiptVersion: 2, out: s.at("out/two") });
  assert.equal(older.bundle!.files.has("invocations.json"), false);
});

// R-VIP-02: the states of the obligations that no error of Silicon judges.
test("admission and the closure are judged by the input and by the members that were checked", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ requires: ["x > 0n"], ensures: ["result === x"] }] });
  const added = async (options: Partial<VerifyOptions>, name: string) => {
    const { receipt } = await run({ ...s.options, runner: standIn(), ...options, out: s.at(`out/${name}`) });
    const target = receipt!.targets[0]!;
    return [target.status, target.obligations.filter(({ kind }) => ADDED_KINDS.has(kind)).map(({ id, state }) => `${id} ${state}`)];
  };
  assert.deepEqual(await added({}, "proved"), ["PROVED",
    ["well_formed:0 PROVED", "well_formed:1 PROVED", "precondition_admission:0 PROVED", "closure_member:0 PROVED"]]);
  // A run of version 2 has none of them.
  assert.deepEqual(await added({ receiptVersion: 2 }, "older"), ["PROVED", []]);
});

// ---- the confinement of the compiler (R-SEC-03) ----

// The program that each parse of a run was told to start.
async function ran(options: VerifyOptions) {
  const starts: (string | undefined)[] = [];
  const result = await run({
    ...options,
    parse: (clauses, start, compiler, limit) => (starts.push(start.program), parseClauses(clauses, start, compiler, limit)),
  });
  return { ...result, starts };
}

test("where the compiler cannot be confined and the user did not consent, the run ends before it starts", LIMIT, async (t) => {
  const s = setup(t, { config: { confinePath: NO_LAUNCHER } });
  const marker = s.at("started");
  const compiler = s.write("compiler", `#!/bin/sh\ntouch '${marker}'\n`, 0o755);
  const { exitCode, output, receipt, starts } = await ran({ ...s.options, compiler });
  assert.deepEqual([exitCode, output.status, output.reasonCode], [3, "TOOL_ERROR", "CONFINEMENT_FAILED"], JSON.stringify(output));
  assert.deepEqual([receipt!.scope, receipt!.targets.map((target) => target.reasonCode)], ["run", ["CONFINEMENT_FAILED"]]);
  assert.match(output.diagnostics[0]!.message, /confinePath.*allowUnconfinedCompiler/);
  assert.equal(receipt!.confinement, undefined);
  assert.deepEqual(starts, []);
  assert.ok(!existsSync(marker));
});

test("by consent in the host configuration the compiler runs unconfined, and only where it cannot be confined", LIMIT, async (t) => {
  const unconfined = setup(t, { config: { confinePath: NO_LAUNCHER, allowUnconfinedCompiler: true } });
  const first = await ran(unconfined.options);
  assert.deepEqual([first.output.status, first.starts.length], ["PROVED", 1], JSON.stringify(first.output));
  assert.match(first.starts[0]!, /\/work\/verify-[^/]+\/unconfined-compiler$/);
  assert.deepEqual(first.receipt!.confinement, {
    mode: "unconfined",
    mechanism: "TypeScript compiler: none; allowUnconfinedCompiler in the host configuration. It ran with all rights of the user.",
  });
  const confined = setup(t, { config: { allowUnconfinedCompiler: true } });
  const second = await ran(confined.options);
  assert.deepEqual([second.output.status, second.starts], ["PROVED", [launcher()]]);
  // invocations.json says the same of the compiler in both, so a repeat of the one as the other has no difference.
  const compilers = ({ bundle }: typeof first) => JSON.parse(bundle!.files.get("invocations.json")!.toString()).runs
    .filter(({ tool }: { tool: string }) => tool === "compiler");
  assert.deepEqual(compilers(second), compilers(first));
  assert.ok(compilers(first).length > 0);
  const { version, sha256 } = realLock.tools.confine;
  assert.deepEqual(second.receipt!.confinement,
    { mode: "confined", mechanism: `TypeScript compiler: seccomp filter of viper-confine ${version}, sha256 ${sha256}` });
  // A repeat of a receipt of version 2 makes one of version 2, which had no report.
  const { receipt } = await run({ ...confined.options, out: confined.at("out/two"), receiptVersion: 2 });
  assert.deepEqual([receipt!.schemaVersion, receipt!.confinement], [2, undefined]);
});

test("without confinePath the launcher of the package confines the compiler", LIMIT, async (t) => {
  const s = setup(t, { config: { confinePath: undefined } });
  // The launcher of this computer stands in for the one of a package, which only packing builds.
  const installed = { ...installedPrograms(), launcher: launcher() };
  const { output, receipt, starts } = await ran({ ...s.options, installed });
  assert.deepEqual([output.status, starts], ["PROVED", [installed.launcher]], JSON.stringify(output));
  assert.equal(receipt!.confinement!.mode, "confined");
});

test("a viper-confine of another hash is refused, with the consent too", LIMIT, async (t) => {
  const s = setup(t, { config: { allowUnconfinedCompiler: true } });
  const other = s.write("viper-confine", "#!/bin/sh\n", 0o755);
  s.write("config.json", JSON.stringify({ ...JSON.parse(readFileSync(s.options.configPath!, "utf8")), confinePath: other }));
  const { output, starts } = await ran(s.options);
  assert.deepEqual([output.status, output.reasonCode, starts], ["TOOL_ERROR", "TOOL_HASH_MISMATCH", []]);
});

const TEXT = { "src/abs.ts": "export function abs(x: string): string { return x; }\n" };

// The merge of the strings with the evidence work: a resolved contract names the new forms.
test("the resolved contract of a target with strings quotes each string by its units", LIMIT, async (t) => {
  const s = setup(t, { files: TEXT, targets: [{ requires: ["x.length > 1"], ensures: ['result !== "a b"'] }] });
  const { bundle } = await run({ ...s.options, runner: standIn() });
  const resolved = JSON.parse(bundle!.files.get("targets/0/resolved-contract.json")!.toString());
  assert.deepEqual(resolved.clauses.map((one: { expression: string }) => one.expression),
    ["(> (length x:string) 3ff0000000000000:number)", "(!== result:string 006100200062:string)"]);
});

test("a target with a string has profile m5, and its receipt names the meaning of the strings", LIMIT, async (t) => {
  const s = setup(t, { files: TEXT, targets: [{ ensures: ["result === x"] }] });
  const { exitCode, output, receipt, bundle } = await run(s.options);
  assert.deepEqual([exitCode, output.status], [0, "PROVED"], JSON.stringify(receipt!.targets[0]));
  const { claim, nonVacuity } = receipt!.targets[0]!;
  assert.equal(claim!.profile, "m5");
  assert.deepEqual(claim!.inputDomain, [{ name: "x", type: "string" }]);
  assert.ok(claim!.features.includes("scalar.string") && claim!.features.includes("return-string"), claim!.features.join());
  assert.match(claim!.assumptions.find(({ id }) => id === "trusted-tools")!.text, /semantics\/string\.vpr.*sequence theory/);
  assert.deepEqual(nonVacuity!.witness, [{ type: "string", value: "" }]);
  assert.match(bundle!.files.get("targets/0/program.vpr")!.toString(), /^domain JSUnit /);
  // A stored receipt cannot have the one without the other.
  const stored = JSON.parse(bundle!.files.get("receipt.json")?.toString() ?? readFileSync(join(s.options.out, "receipt.json"), "utf8"));
  assert.equal(validateReceipt(stored), null);
  const changed = (change: (claim: Record<string, unknown>) => void) => {
    const copy = structuredClone(stored);
    change(copy.targets[0].claim);
    return validateReceipt(copy);
  };
  assert.match(changed((claim) => { claim["profile"] = "m3"; })!, /profile m5/);
  assert.match(changed((claim) => { claim["features"] = (claim["features"] as string[]).filter((one) => one !== "scalar.string"); })!, /profile m5/);
});

test("a violation on a string is replayed with that string", LIMIT, async (t) => {
  const s = setup(t, { files: TEXT, targets: [{ ensures: ["result !== \"a\""] }] });
  const config = JSON.parse(readFileSync(s.options.configPath!, "utf8"));
  writeFileSync(s.options.configPath!, JSON.stringify({ ...config, containerPath: s.write("engine", ENGINE, 0o755), containerEngine: "podman" }));
  const { exitCode, output, receipt } = await run({ ...s.options, runner: refusing });
  assert.deepEqual([exitCode, output.status, output.reasonCode], [1, "VIOLATION", "POSTCONDITION_VIOLATED"], JSON.stringify(receipt!.targets[0]));
  const { replay, claim } = receipt!.targets[0]!;
  assert.deepEqual([claim!.profile, replay!.witness], ["m5", [{ type: "string", value: "0061" }]]);
});

test("the receipt of a call with literal unions lists the domains and their obligations", LIMIT, async (t) => {
  const source = `export type Mode = "on" | "off";
export interface C { mode: Mode }
export function set(c: C, x: Mode): Mode { c.mode = x; return x; }
export function abs(c: C, x: Mode): Mode { return set(c, x); }
`;
  const effects = [{ root: "c", field: "mode", mode: "write" as const }];
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ symbol: "abs", ensures: ["result === x"], effects }, { symbol: "set", ensures: ["result === x"], effects }] });
  // Silicon checks no method without a body, which is how a callee stands in the caller's program.
  const runner = standIn();
  const withoutHeaders: typeof runner = async (input) => {
    const answer = await runner(input);
    const headers = new Set([...readFileSync(input.programPath, "utf8").matchAll(/^method (m\d+_\w+)/gm)].map((found) => found[1]));
    return { ...answer, result: answer.result && { ...answer.result, checkedMembers: answer.result.checkedMembers.filter((name) => !headers.has(name)) } };
  };
  const { exitCode, output, receipt } = await run({ ...s.options, runner: async (input) => {
    const answer = await withoutHeaders(input);
    return { ...answer, resultBytes: answer.result && Buffer.from(JSON.stringify(answer.result)) };
  } });
  assert.deepEqual([exitCode, output.status], [0, "PROVED"], JSON.stringify(receipt!.targets[0]));
  const [caller, callee] = receipt!.targets;
  assert.deepEqual(callee!.claim!.inputDomain, [
    { name: "c", type: "record", fields: [{ name: "mode", type: "string", literals: ["006f00660066", "006f006e"] }] },
    { name: "x", type: "string", literals: ["006f00660066", "006f006e"] },
  ]);
  assert.match(callee!.claim!.assumptions.find(({ id }) => id === "domain[1]")!.text, /x is a value of type string, one of "off", "on"/);
  assert.equal(callee!.obligations.filter(({ kind }) => kind === "declared_type").length, 2);
  assert.deepEqual(caller!.obligations.filter(({ kind }) => kind === "call_requires").map(({ callee }) => callee!.id), ["domain[1]", "domain[0].mode"]);
});

test("a loop keeps the domain of an assigned literal union and of a written field, with an obligation each", LIMIT, async (t) => {
  const source = `export type Mode = "on" | "off";
export interface C { mode: Mode }
export function abs(c: C, y: Mode, n: bigint): Mode { while (n > 0n) { c.mode = y; y = c.mode; n = n - 1n; } return y; }
`;
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: ["true"], effects: [{ root: "c", field: "mode", mode: "write" }], invariants: [{ loop: { startByte: source.indexOf("while"), endByte: source.indexOf(" return y") }, clauses: ["true"] }] }] });
  const { exitCode, output, receipt } = await run(s.options);
  assert.deepEqual([exitCode, output.status], [0, "PROVED"], JSON.stringify(receipt!.targets[0]));
  const of = (kind: string) => receipt!.targets[0]!.obligations.filter((o) => o.kind === kind).length;
  assert.deepEqual([of("declared_type_entry"), of("declared_type_kept"), of("declared_type")], [2, 2, 2]);
});

test("the receipt of a target with nullable types lists what they allow, also in a loop", LIMIT, async (t) => {
  const source = `export function abs(a: bigint | undefined, n: bigint): bigint | undefined {
  let y: bigint | undefined = a;
  while (n > 0n) { y = a; n = n - 1n; }
  return y;
}
`;
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: ["result === a"], invariants: [{ loop: { startByte: source.indexOf("while"), endByte: source.indexOf("\n  return y") }, clauses: ["y === a"] }] }] });
  const { exitCode, output, receipt } = await run(s.options);
  assert.deepEqual([exitCode, output.status], [0, "PROVED"], JSON.stringify(receipt!.targets[0]));
  const { claim, obligations } = receipt!.targets[0]!;
  assert.equal(claim!.profile, "m5");
  assert.deepEqual(claim!.inputDomain[0], { name: "a", type: "bigint", nullable: ["undefined"] });
  assert.match(claim!.assumptions.find(({ id }) => id === "domain[0]")!.text, /a is a value of type bigint, or undefined/);
  const of = (kind: string) => obligations.filter((o) => o.kind === kind).length;
  assert.deepEqual([of("declared_type_entry"), of("declared_type_kept"), of("declared_type")], [1, 1, 1]);
});

test("a violation that needs undefined is replayed", LIMIT, async (t) => {
  const source = "export function abs(x: bigint | undefined): boolean { return x === undefined; }\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ requires: ["x === undefined"], ensures: ["result === false"] }] });
  const refusing = standIn((program) => {
    const start = program.indexOf("r_result == false");
    return program.includes("assert false") ? {} : { errors: [{ kind: "postcondition.violated", reason: "assertion.false", member: "m_abs", start: null, end: null, message: "" }] };
  });
  const { receipt } = await run({ ...s.options, runner: refusing });
  const { claim } = receipt!.targets[0]!;
  assert.equal(claim!.profile, "m5");
});

test("a call passes tagged values as a tag and a payload and checks the callee's domain", LIMIT, async (t) => {
  const source = `export function pick(a: bigint | undefined, p: boolean): bigint | undefined { let y = a; if (p) y = 1n; return y; }
export function abs(a: bigint | undefined): bigint | undefined { return pick(a, a === undefined); }
`;
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: ["true"] }, { symbol: "pick", ensures: ["true"] }] });
  let program = "";
  const runner = standIn();
  const { exitCode, output, receipt } = await run({ ...s.options, runner: async (input) => {
    const text = readFileSync(input.programPath, "utf8");
    if (text.includes(":= m0_pick(")) program = text;
    const answer = await runner(input);
    const headers = new Set([...text.matchAll(/^method (m\d+_\w+)/gm)].map((found) => found[1]));
    const result = answer.result && { ...answer.result, checkedMembers: answer.result.checkedMembers.filter((name) => !headers.has(name)) };
    return { ...answer, result, resultBytes: result && Buffer.from(JSON.stringify(result)) };
  } });
  assert.deepEqual([exitCode, output.status], [0, "PROVED"], JSON.stringify(receipt!.targets[0]));
  assert.ok(program.includes("returns (r_result_t: Int, r_result: Int)"), program);
  assert.ok(program.includes("assert (v0_a_t == 0 || v0_a_t == 2)"), program);
  assert.match(program, /t\d+_t, t\d+ := m0_pick\(v0_a_t, v0_a, t\d+\)/);
  assert.deepEqual(receipt!.targets[0]!.obligations.filter((o) => o.kind === "call_requires").map((o) => o.callee!.id), ["domain[0]"]);
});

test("the receipt of a narrowing lists an obligation for each, of the source and of a clause", LIMIT, async (t) => {
  const source = "export function abs(x: bigint | null): bigint {\n  if (x !== null) return x + 1n;\n  return 0n;\n}\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ requires: ["x !== null", "x > 0n"], ensures: ["result > 1n"] }] });
  const { exitCode, output, receipt } = await run(s.options);
  assert.deepEqual([exitCode, output.status], [0, "PROVED"], JSON.stringify(receipt!.targets[0]));
  const found = receipt!.targets[0]!.obligations.filter((o) => o.kind === "narrowing");
  assert.deepEqual(found.map((o) => [o.clauseId ?? null, o.origin]), [["requires[1]", "contract"], [null, "source"]]);
});

// `undefined` is JavaScript's only where the compiler resolves it to the global of that name.
const NULL_OR_NOT = (body: string, before = "") => `${before}export function abs(x: bigint | null): boolean { ${body} }\n`;
const HIDDEN = "const undefined = null;\n";
const UNDEFINED_CASES: [name: string, files: Record<string, string>, ensures: string, status: string][] = [
  ["a constant of the file", { "src/abs.ts": NULL_OR_NOT("return x === undefined;", HIDDEN) }, "result === false", "UNSUPPORTED"],
  ["an import", { "src/abs.ts": NULL_OR_NOT("return x === undefined;", "import { undefined } from \"./b.js\";\n"), "src/b.ts": `${HIDDEN}export { undefined };\n` },
    "result === false", "UNSUPPORTED"],
  ["a namespace", { "src/abs.ts": NULL_OR_NOT("return x === undefined;", "namespace undefined { export const one = 1; }\n") }, "result === false", "INPUT_ERROR"],
  ["globalThis.undefined", { "src/abs.ts": NULL_OR_NOT("return x === globalThis.undefined;") }, "result === false", "UNSUPPORTED"],
  ["a clause in a file with a constant of that name", { "src/abs.ts": NULL_OR_NOT("return x === null;", HIDDEN) }, "result === (x === undefined)", "UNSUPPORTED"],
  ["a clause in a file with an import of that name",
    { "src/abs.ts": NULL_OR_NOT("return x === null;", "import { undefined } from \"./b.js\";\n"), "src/b.ts": `${HIDDEN}export { undefined };\n` },
    "result === (x === undefined)", "UNSUPPORTED"],
  ["the global one, in the body and in a clause", { "src/abs.ts": NULL_OR_NOT("return x === undefined;") }, "result === (x === undefined)", "PROVED"],
  ["the global one, beside a property of that name", { "src/abs.ts": NULL_OR_NOT("return x === undefined;", "export const other = { undefined: null };\n") },
    "result === (x === undefined)", "PROVED"],
  ["a clause without it, in a file that hides it", { "src/abs.ts": NULL_OR_NOT("return x === null;", HIDDEN) }, "result === (x === null)", "PROVED"],
];

for (const [name, files, ensures, status] of UNDEFINED_CASES) {
  test(`undefined: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files, targets: [{ ensures: [ensures] }] });
    // With its gate open a constant of that name is read as the constant that it is (constants.test.ts).
    const openCapabilities = new Set([...ALL_CAPABILITIES].filter((id) => id !== "module.constant"));
    const { output, receipt } = await run({ ...s.options, openCapabilities });
    assert.equal(output.status, status, JSON.stringify(receipt?.targets[0] ?? output));
  });
}

// A check inside a comparison of values that can be null or undefined, or inside such a conditional, would
// stand under their tags: the clause is refused.
const PARTIAL = "export function abs(b: boolean | null, p: boolean, x: bigint, y: bigint | null, n: number, s: string | null, a: bigint | null): boolean { return false; }\n";
const PARTIAL_CASES: [name: string, clause: string, refused: boolean][] = [
  ["a division in a boolean", "(b === (1n / x > 0n)) === false", true],
  ["a remainder in a boolean, behind &&", "b === (p && 1n % x === 0n)", true],
  ["a use of a nullable value in a boolean", "(b === (y > 0n)) === false", true],
  ["a division behind || in a boolean", "b === (p || 1n / x > 0n) || true", true],
  ["a division in a choice of strings", "s === (1n / x > 0n ? \"a\" : \"b\")", true],
  ["a division in a branch of a tagged conditional", "(p ? 1n / x : null) === null", true],
  ["a division in the condition of a tagged conditional", "(1n / x > 0n ? null : undefined) === null", true],
  ["a nullable condition of a tagged conditional", "((b ? y : null) === null) === false", true],
  ["a nullable condition of a tagged conditional that is used as a boolean", "(b ? b : null) && true", true],
  ["a division two levels down", "((a === (p ? x / x : x)) === p) === p", true],
  ["no division in the boolean", "(b === (x > 0n)) === false", false],
  ["a number division, which never throws", "b === (1 / n > 0)", false],
  ["a division beside the comparison", "x === 0n || 1n / x > 0n || b === null", false],
  ["a use of a nullable value beside the comparison", "y !== null && y > 0n && b === null", false],
];

for (const [name, clause, refused] of PARTIAL_CASES) {
  test(`tagged comparison: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files: { "src/abs.ts": PARTIAL }, targets: [{ ensures: [clause] }] });
    const { output, receipt } = await run(s.options);
    const target = receipt?.targets[0];
    assert.deepEqual([output.status, target?.reasonCode ?? null], refused ? ["INPUT_ERROR", "INVALID_CONTRACT"] : ["PROVED", null], JSON.stringify(target ?? output));
  });
}
test("a violation on .length is replayed, and the receipt states how long a string can be", LIMIT, async (t) => {
  const source = "export function abs(x: string): boolean { return x.length > 0; }\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: ["result === false"] }] });
  const config = JSON.parse(readFileSync(s.options.configPath!, "utf8"));
  writeFileSync(s.options.configPath!, JSON.stringify({ ...config, containerPath: s.write("engine", ENGINE, 0o755), containerEngine: "podman" }));
  const { exitCode, output, receipt, bundle } = await run({ ...s.options, runner: refusing });
  assert.deepEqual([exitCode, output.status], [1, "VIOLATION"], JSON.stringify(receipt!.targets[0]));
  const { replay, claim } = receipt!.targets[0]!;
  assert.deepEqual(replay!.witness, [{ type: "string", value: "0061" }]);
  assert.ok(claim!.features.includes("length-string") && claim!.features.includes("return-boolean"), claim!.features.join());
  assert.match(claim!.assumptions.find(({ id }) => id === "trusted-tools")!.text, /2\^53 - 1 code units/);
  assert.match(bundle!.files.get("targets/0/program.vpr")!.toString(), /requires js_str_len\(v0_x\) <= 9007199254740991/);
});

test("a violation on a concatenation is replayed, and the receipt says what JavaScript can throw", LIMIT, async (t) => {
  const source = "export function abs(x: string): boolean { return x + \"b\" !== \"b\"; }\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: ["result === false"] }] });
  const config = JSON.parse(readFileSync(s.options.configPath!, "utf8"));
  writeFileSync(s.options.configPath!, JSON.stringify({ ...config, containerPath: s.write("engine", ENGINE, 0o755), containerEngine: "podman" }));
  const { exitCode, output, receipt } = await run({ ...s.options, runner: refusing });
  assert.deepEqual([exitCode, output.status], [1, "VIOLATION"], JSON.stringify(receipt!.targets[0]));
  const { replay, claim } = receipt!.targets[0]!;
  assert.notEqual((replay!.witness as { value: string }[])[0]!.value, "");
  assert.ok(claim!.features.includes("add-string"), claim!.features.join());
  assert.match(claim!.assumptions.find(({ id }) => id === "trusted-tools")!.text, /RangeError/);
});

// As ENGINE, but the run of an input is the harness of the work folder, which also has objects and their heap.
const HARNESS_ENGINE = ENGINE.replace('import(folder + "/module.mjs").then(', `if (request.export !== "id") {
    const { status } = require("node:child_process").spawnSync(process.execPath, [folder + "/harness.mjs"], { input: JSON.stringify(request), stdio: ["pipe", "inherit", "inherit"] });
    process.exit(status);
  }
  import(folder + "/module.mjs").then(`);

// A field that can be `null` or `undefined`: its values in the witness and in the final heap, and what the
// claim assumes of it.
const NULLABLE_FIELD: [name: string, body: string, ensures: string, before: string, after: string][] = [
  ["a write of null", "c.v = null; return true;", "c.v !== null || old(c.v) === null", "bigint", "null"],
  ["a write over null", "const was = c.v; c.v = 1n; return was === null;", "result === false", "null", "bigint"],
];

for (const [name, body, ensures, before, after] of NULLABLE_FIELD) {
  test(`a violation with a nullable field is replayed: ${name}`, LIMIT, async (t) => {
    const source = `export interface C { v: bigint | null }\nexport function abs(c: C): boolean { ${body} }\n`;
    const effects = [{ root: "c", field: "v", mode: "write" }];
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ symbol: "abs", ensures: [ensures], effects }] });
    const config = JSON.parse(readFileSync(s.options.configPath!, "utf8"));
    writeFileSync(s.options.configPath!, JSON.stringify({ ...config, containerPath: s.write("engine", HARNESS_ENGINE, 0o755), containerEngine: "podman" }));
    const { exitCode, output, receipt } = await run({ ...s.options, runner: refusing });
    assert.deepEqual([exitCode, output.status], [1, "VIOLATION"], JSON.stringify(receipt!.targets[0]));
    const { replay, claim } = receipt!.targets[0]!;
    const { objects } = replay!.witness as unknown as { objects: { fields: { v: { type: string } } }[] };
    assert.equal(objects[0]!.fields.v.type, before);
    const heap = replay!.concreteOutcome!.heap as unknown as { fields: { v: { type: string } } }[];
    assert.equal(heap[0]!.fields.v.type, after);
    assert.deepEqual(claim!.inputDomain, [{ name: "c", type: "record", fields: [{ name: "v", type: "bigint", nullable: ["null"] }] }]);
    assert.match(claim!.assumptions.find(({ id }) => id === "domain[0].v")!.text, /a value of type bigint, or null, not a getter/);
  });
}

// A rejected narrowing, in the body and in a clause, up to the written receipt.
const refuseNarrowing = standIn((program) => (program.includes("assert false") ? {} : {
  errors: program.split("\n").flatMap((line, n): RunnerError[] => [...line.matchAll(/(?<!function )js_narrow_\w+\([^()]*\)/g)].map((found) => ({
    kind: "application.precondition", reason: "assertion.false", member: "m_abs", message: "",
    start: { line: n + 1, column: found.index + 1 }, end: { line: n + 1, column: found.index + found[0].length + 1 },
  }))),
}));
const NARROWED: [name: string, source: string, target: Target, status: string, reasonCode: string, invariant?: string][] = [
  ["in a clause", "export function abs(x: bigint | null): boolean { return true; }\n", { ensures: ["x > 0n || true"] },
    "NOT_PROVED", "CONTRACT_NOT_WELL_DEFINED"],
  ["in the body", `export function abs(k: bigint): bigint {
  let y: bigint | null = 1n;
  while (k > 0n) { y = 2n; k = k - 1n; }
  return y + 1n;
}
`, { ensures: ["result > 0n"] }, "NOT_PROVED", "OBLIGATION_REJECTED", "true"],
];

for (const [name, source, target, status, reasonCode, invariant] of NARROWED) {
  test(`a rejected narrowing ${name} is written as its verdict`, LIMIT, async (t) => {
    const invariants = invariant === undefined ? []
      : [{ loop: { startByte: source.indexOf("while"), endByte: source.indexOf("\n  return y") }, clauses: [invariant] }];
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ...target, invariants }] });
    const { output, receipt } = await run({ ...s.options, runner: refuseNarrowing });
    const found = receipt?.targets[0];
    assert.deepEqual([output.status, found?.reasonCode], [status, reasonCode], JSON.stringify(found ?? output));
    assert.ok(found!.obligations.some(({ kind, state }) => kind === "narrowing" && state === "REJECTED"));
  });
}

// R-SEM-03: a concatenation is not rejected for what a side can be by its type; the proof has to show that it is a
// string. Where it cannot, the message says what the model leaves out, for that obligation only.
test("a rejected narrowing of a side of + or += says that JavaScript would convert it", LIMIT, async (t) => {
  const source = `export function abs(x: string | undefined, y: bigint | null): string {
  let t: string = "a";
  t += x;
  let n: bigint = 0n;
  if (y !== null) n = y;
  return t + x;
}
`;
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: ["true"] }] });
  s.options.runner = refuseNarrowing;
  const { receipt } = await run(s.options);
  const [target] = receipt!.targets;
  assert.deepEqual([target!.status, target!.reasonCode], ["NOT_PROVED", "OBLIGATION_REJECTED"], JSON.stringify(target));
  const said = target!.obligations.filter(({ kind }) => kind === "narrowing")
    .map(({ diagnostic }) => /may be null or undefined.*does not model the conversion to "null" or "undefined".*guard it or require it/.test(diagnostic!));
  assert.deepEqual(said.sort(), [false, true, true]);
});

// At 7d58c69 both were PROVED: the narrowing of the local stood under the tag of `z`, which `requires` sets to
// null, so no obligation judged it. No precondition may name x or s: a trial input with a value would hide that.
test("a clause cannot use a nullable result of a call as its base type inside such a comparison", LIMIT, async (t) => {
  for (const [type, use] of [["bigint", "y + 1n > 0n"], ["string", "y.length > 0"]]) {
    const source = `export function opt(x: ${type} | null): ${type} | null { return x; }
export function abs(x: ${type} | null, z: boolean | null, n: bigint): boolean { const y = opt(x); let i = 0n; while (i < n) { i++; } return true; }
`;
    const loop = { startByte: source.indexOf("while"), endByte: source.indexOf(" return true") };
    const s = setup(t, { files: { "src/abs.ts": source }, targets: [
      { requires: ["z === null"], ensures: ["true"], invariants: [{ loop, clauses: [`(z === (${use})) === false`] }] },
      { symbol: "opt", ensures: ["true"] },
    ] });
    const { output, receipt } = await run(s.options);
    assert.equal(receipt?.targets[0]!.reasonCode, "INVALID_CONTRACT", `${type}: ${JSON.stringify(receipt?.targets[0] ?? output)}`);
  }
});

test("a clause cannot compare a nullable result of a call inside a boolean", LIMIT, async (t) => {
  const source = `export function g(x: boolean | null): boolean | null { return x; }
export function abs(y: bigint | null, n: bigint): boolean { const z = g(null); let i = 0n; while (i < n) { i++; } return true; }
`;
  const loop = { startByte: source.indexOf("while"), endByte: source.indexOf(" return true") };
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [
    { ensures: ["true"], invariants: [{ loop, clauses: ["(z === (y > 0n)) === false"] }] }, { symbol: "g", ensures: ["true"] },
  ] });
  const { output, receipt } = await run(s.options);
  assert.equal(receipt?.targets[0]!.reasonCode, "INVALID_CONTRACT", JSON.stringify(receipt?.targets[0] ?? output));
});

// What version 3 adds takes no room when verify makes a bundle smaller: a log is not cut for it.
test("fitBundle counts no byte, value or key name of the new files", () => {
  const result = Buffer.from(JSON.stringify({ schemaVersion: 1, outcome: "verification_failure", siliconVersion: "1", options: [],
    checkedMembers: [], elapsedMs: 1, errors: [{ kind: "k", reason: null, member: null, start: null, end: null, message: "",
      counterexample: Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`k${i}`, ""])) }] }));
  const log = Buffer.alloc(200_000, "x");
  const map = Buffer.from(JSON.stringify(Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`m${i}`, [1, 2]]))));
  const program = Buffer.from("x//@0\n".repeat(30_000));
  const files = new Map<string, Uint8Array>([["targets/0/log.txt", log], ["targets/0/runner-result.json", result],
    ["targets/0/map.json", map], ["targets/0/program.vpr", program]]);
  // Hashes: the difference of two large buffers takes minutes to print.
  const hashes = () => Object.fromEntries([...files].map(([path, bytes]) => [path, h(Buffer.from(bytes).toString())]));
  const unchanged = hashes();
  // Each limit has a little room over what the two files of version 2 need.
  assert.ok(result.length > 64 * 1024, "a result that could be made smaller");
  fitBundle(files, [{ diagnostics: [] }] as never[], { bytes: log.length + result.length + 60_000, marks: 30_000, keys: 15_000 });
  assert.deepEqual(hashes(), unchanged);
});

// Version 2 has a give-up as a rejected obligation: what version 3 says of it takes no room of version 2.
test("fitBundle counts no byte of what version 3 says of a give-up", () => {
  const found = "Silicon: postcondition.violated (assertion.false)";
  const obligations = (gaveUp: boolean) => Array.from({ length: 1000 }, (_, i) => ({
    id: `postcondition:${i}`, kind: "postcondition" as const, origin: "contract" as const,
    ...(gaveUp ? { state: "UNKNOWN" as const, gaveUp: true as const, diagnostic: `${found}; Z3 gave up on it` }
      : { state: "REJECTED" as const, diagnostic: found }),
  })) as never[];
  const log = Buffer.alloc(200_000, "x");
  const files = new Map<string, Uint8Array>([["targets/0/log.txt", log], ["targets/0/obligations.json", obligationsFile(obligations(true))]]);
  const older = log.length + obligationsFile(obligations(false)).length;
  fitBundle(files, [{ diagnostics: [], obligations: obligations(true), backend: undefined }] as never[], { bytes: older, marks: 80_000_000 });
  assert.equal(files.get("targets/0/log.txt")!.length, log.length);
});

// A target that is not PROVED needs no map for its receipt, so only the reader of the map refuses it.
test("a bundle of a target that was not proved without its map or resolved contract, or with another form, is refused", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ ensures: ["result > 0n"] }] });
  const { bundle } = await run({ ...s.options, runner: refusing });
  assert.equal(bundle!.receipt.targets[0]!.status, "NOT_PROVED");
  for (const name of ["map.json", "resolved-contract.json"]) {
    for (const [why, text] of [["gone", null], ["another form", `{"extra":1,${bundle!.files.get(`targets/0/${name}`)!.toString().slice(1)}`]] as const) {
      const out = s.at(`forged/${name} ${why}`);
      cpSync(s.options.out, out, { recursive: true });
      const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
      const at = receipt.artifacts.findIndex((of: { relativePath: string }) => of.relativePath === `targets/0/${name}`);
      if (text === null) {
        rmSync(join(out, "targets/0", name));
        receipt.artifacts.splice(at, 1);
      } else {
        writeFileSync(join(out, "targets/0", name), text);
        Object.assign(receipt.artifacts[at], { sha256: h(text), sizeBytes: Buffer.byteLength(text) });
      }
      writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
      await assert.rejects(readBundle(out), (error: { reasonCode?: string }) => error.reasonCode === "bundle", `${name} ${why}`);
    }
  }
});

test("the resolved contract says that ensures reads an assigned parameter at entry", LIMIT, async (t) => {
  const source = "export function abs(x: bigint): bigint {\n  x = x + 1n;\n  return x;\n}\n";
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [{ ensures: ["x >= old(x)", "result === x"] }] });
  const { bundle } = await run({ ...s.options, runner: standIn() });
  const { clauses } = JSON.parse(bundle!.files.get("targets/0/resolved-contract.json")!.toString());
  assert.deepEqual(clauses.map((one: { expression: string }) => one.expression),
    ["(>= entry:x:bigint entry:x:bigint)", "(=== result:bigint entry:x:bigint)"]);
});

// Evidence design "Limits": what version 3 adds takes no room of a limit that version 2 had, so nothing is cut
// earlier. The smallest limit at which version 2 keeps the whole replay record keeps it in version 3 too.
test("the new parts of the receipt cut no file that version 2 kept whole", LIMIT, async (t) => {
  const s = setup(t);
  let runs = 0;
  const whole = async (maxBundleBytes: number, more: Partial<VerifyOptions> = {}) => {
    const options = { ...s.options, out: s.at(`out/${runs++}`), runner: timingOut, replay: recorded(200, false), maxBundleBytes, ...more };
    const { output } = await verify(options);
    return output.receipt !== null && !replayFile(await readBundle(options.out)).includes('"cut":true');
  };
  let [low, high] = [0, 250_000];
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (await whole(middle, { receiptVersion: 2 })) high = middle;
    else low = middle;
  }
  assert.ok(await whole(high), `version 3 cuts at ${high} bytes`);
});

test("a target without a written result type has profile m5 and names its rule", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/abs.ts": "export function abs(x: bigint) { if (x < 0n) { return -x; } return x; }\n" } });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.status, "PROVED", JSON.stringify(receipt?.targets[0] ?? output));
  const { claim } = receipt!.targets[0]!;
  assert.equal(claim!.profile, "m5");
  assert.ok(claim!.features.includes("function.inferred-result") && claim!.features.includes("inferred-result-bigint"), claim!.features.join());
  // With the gate closed the target is refused as before.
  const closed = new Set([...ALL_CAPABILITIES].filter((id) => id !== "function.inferred-result"));
  const second = await run({ ...s.options, runner: standIn(), openCapabilities: closed, out: s.at("out/closed") });
  assert.deepEqual([second.receipt!.targets[0]!.reasonCode, second.receipt!.targets[0]!.diagnostics.map(({ message }) => message)],
    ["UNSUPPORTED_TYPE", ["the capability function.inferred-result is closed: its rules are not qualified, see semantics/qualification.json",
      "the result type must be written"]]);
});

// M5 design "A changed Math": the search of the project and the assumption intrinsic.math, for a target that uses
// Math itself, in a clause alone or through a function that it calls.
const MATH_SOURCE = `export function half(x: number): number { return Math.max(x, 0, 1); }
export function caller(x: number): number { return half(x); }
export function clause(x: number): number { return x; }
export function none(x: number): number { return x; }
`;
const MATH_TARGETS: Target[] = [
  { file: "src/math.ts", symbol: "half", ensures: ["Math.round(result) === result || Math.PI > 3"] },
  { file: "src/math.ts", symbol: "caller", ensures: [] },
  { file: "src/math.ts", symbol: "clause", ensures: ["Math.sign(result) === Math.sign(x)"] },
  { file: "src/math.ts", symbol: "none", ensures: [] },
];

test("a target that uses Math, and its caller, list intrinsic.math and have the Math functions in their program", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/math.ts": MATH_SOURCE }, targets: MATH_TARGETS });
  const { receipt, output } = await run(s.options);
  const targets = receipt!.targets;
  assert.deepEqual(targets.map(({ status }) => status), targets.map(() => "PROVED"), JSON.stringify(output));
  const assumed = targets.map(({ claim }) => claim!.assumptions.filter(({ id }) => id === "intrinsic.math").length);
  assert.deepEqual(assumed, [1, 1, 1, 0]);
  assert.equal(targets[0]!.claim!.assumptions.find(({ id }) => id === "intrinsic.math")!.text,
    "`Math` and the functions that the target takes from it are those of ECMAScript whenever the target runs. If other code replaces one of them, the proof does not hold. "
    + "The TypeScript source files that the compiler loads for the project, without those in `node_modules`, were searched for uses of `Math` and of the global object by name or by type. "
    + "Not searched: JavaScript files, packages, files that the compiler does not load, code made from text (`eval`, `Function`), values of type `any` or `unknown`, "
    + "the global object where its type does not say so, such as `this` in a function or the target of an event, and the program that loads the project.");
  assert.deepEqual(targets.map(({ claim }) => /semantics\/math\.vpr/.test(claim!.assumptions.find(({ id }) => id === "trusted-tools")!.text)),
    [true, true, true, false]);
  assert.deepEqual(targets.map(({ claim }) => claim!.profile), ["m5", "m4", "m5", "m3"]);
  const program = readFileSync(join(s.options.out, "targets/0/program.vpr"), "utf8");
  assert.match(program, /domain JSMath/);
  // Folded from the left: the second call takes what the first gave.
  assert.equal(program.match(/:= js_math_max\(/g)?.length, 2);
  assert.match(program, /js_math_round\(r_result\)/);
  assert.doesNotMatch(readFileSync(join(s.options.out, "targets/3/program.vpr"), "utf8"), /JSMath|js_math/);
});

test("a change of Math anywhere in the project refuses the targets that use Math, and no other", LIMIT, async (t) => {
  const files = { "src/math.ts": MATH_SOURCE, "src/other.ts": "Math.abs = (x: number) => x;\n" };
  const s = setup(t, { files, targets: MATH_TARGETS });
  const { receipt } = await run(s.options);
  const refused = ["UNSUPPORTED_SYNTAX", "Math may be changed at src/other.ts:1"];
  assert.deepEqual(receipt!.targets.map(({ reasonCode, diagnostics }) => (reasonCode === null ? null : [reasonCode, diagnostics[0]!.message])),
    [refused, refused, refused, null]);
});

test("with the gate of Math closed, no target searches or calls it", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/math.ts": MATH_SOURCE }, targets: MATH_TARGETS });
  const openCapabilities = new Set([...ALL_CAPABILITIES].filter((id) => id !== "scalar.math"));
  const { receipt } = await run({ ...s.options, openCapabilities });
  // The third uses Math only in a clause, which the gate judges as it does a body.
  assert.deepEqual(receipt!.targets.map(({ status }) => status), ["UNSUPPORTED", "UNSUPPORTED", "UNSUPPORTED", "PROVED"],
    JSON.stringify(receipt!.targets.map(({ diagnostics }) => diagnostics)));
  assert.deepEqual(receipt!.targets[2]!.diagnostics.map(({ message }) => message), [MATH_GATE]);
});

test("a module constant is read while its gate is open, and its profile is that of the milestone", LIMIT, async (t) => {
  const source = `const STEP = 2n;
export function f(x: bigint): bigint { return x + STEP; }
`;
  const project = () => setup(t, { files: { "src/k.ts": source }, targets: [{ file: "src/k.ts", symbol: "f", ensures: ["result > x"] }] });
  const s = project();
  const closed = new Set([...ALL_CAPABILITIES].filter((id) => id !== "module.constant"));
  const refused = (await run({ ...s.options, openCapabilities: closed })).receipt!.targets[0]!;
  assert.deepEqual([refused.reasonCode, refused.diagnostics[0]!.message], ["UNSUPPORTED_SYNTAX", "the capability module.constant is closed: its rules are not qualified, see semantics/qualification.json"]);
  const [proved] = (await run(project().options)).receipt!.targets;
  assert.equal(proved!.status, "PROVED", JSON.stringify(proved));
  assert.equal(proved!.claim!.profile, "m5");
});

const CONSTANTS = {
  "src/k.ts": "export const LIMIT = -5n;\n",
  "src/c.ts": `import { LIMIT as low } from "./k.js";
const STEP = 2n;
export function f(x: bigint): bigint { return x < low ? low : x + STEP; }
export function g(x: bigint): bigint { return f(x); }
export function h(x: bigint): bigint { const step = 2n; return x + step; }
`,
  "src/own.ts": `const STEP = 2n;
export function f(x: bigint): bigint { return x + STEP; }
export function g(x: bigint): bigint { return f(x); }
`,
};
const AT = (file: string, symbol: string, ensures: string[]) => ({ file, symbol, ensures });

test("the claim lists the constants of a target, and module-resolution stands for each target that uses one", LIMIT, async (t) => {
  const targets = [AT("src/c.ts", "f", ["result >= low || result === STEP"]), AT("src/c.ts", "g", []), AT("src/c.ts", "h", []),
    AT("src/own.ts", "f", []), AT("src/own.ts", "g", [])];
  const s = setup(t, { files: CONSTANTS, targets });
  const { receipt, bundle } = await run(s.options);
  assert.equal(receipt!.targets.map(({ status }) => status).join(), "PROVED,PROVED,PROVED,PROVED,PROVED",
    JSON.stringify(receipt!.targets.map(({ diagnostics }) => diagnostics)));
  const [imported, caller, local, own, ownCaller] = receipt!.targets.map(({ claim }) => claim!);
  assert.deepEqual(imported!.constants!.map(({ name, file, value }) => [name, file, value]),
    [["STEP", "src/c.ts", { type: "bigint", value: "2" }], ["LIMIT", "src/k.ts", { type: "bigint", value: "-5" }]]);
  const source = CONSTANTS["src/k.ts"];
  const { span } = imported!.constants![1]!;
  assert.equal(source.slice(span.startByte, span.endByte), "LIMIT = -5n");
  assert.deepEqual([caller!.constants, local!.constants], [undefined, undefined]);
  const resolution = (claim: typeof imported) => claim!.assumptions.some(({ id }) => id === "module-resolution");
  // A constant of the own file asks for it too, and so does a callee that uses one.
  assert.deepEqual([imported, caller, local, own, ownCaller].map(resolution), [true, true, false, true, true]);
  for (const claim of [imported, caller, own, ownCaller]) {
    assert.match(claim!.assumptions.find(({ id }) => id === "module-resolution")!.text,
      /Packages and files outside the project are not searched for a call of the function/);
  }
  assert.ok(bundle);
});

test("the digest of a contract has the constants, so another value is another claim of the caller", LIMIT, async (t) => {
  const of = async (value: string) => {
    const s = setup(t, { files: { "src/c.ts": `const STEP = ${value};
export function f(x: bigint): bigint { return x + STEP; }
export function g(x: bigint): bigint { return f(x); }
` }, targets: [AT("src/c.ts", "f", []), AT("src/c.ts", "g", [])] });
    return (await run(s.options)).receipt!.targets[1]!.claim!.callees![0]!.contractSha256;
  };
  assert.notEqual(await of("2n"), await of("3n"));
  assert.equal(await of("2n"), await of("2n"));
});

// Writing the result type of the caller would not help: what is refused is the callee.
test("a caller without a written result type, of a refused function, names the refused callee", LIMIT, async (t) => {
  const source = `export function g(x: bigint): bigint { return x | 1n; }
export function direct(x: bigint) { return g(x); }
export function held(x: bigint) { const a = g(x); return a; }
`;
  const targets = ["g", "direct", "held"].map((symbol) => ({ file: "src/c.ts", symbol, ensures: [] }));
  const s = setup(t, { files: { "src/c.ts": source }, targets });
  const { receipt } = await run(s.options);
  const message = "the called function g of src/c.ts is UNSUPPORTED (UNSUPPORTED_SYNTAX), so no proof of this function was started";
  assert.deepEqual(receipt!.targets.slice(1).map(({ reasonCode, diagnostics }) => [reasonCode, diagnostics.map((one) => one.message)]),
    [["UNSUPPORTED_CALL", [message]], ["UNSUPPORTED_CALL", [message]]]);
});

test("Math stands in a loop invariant and in a dropped call with a call inside; a refused form in a clause is INVALID_CONTRACT", LIMIT, async (t) => {
  const source = `export function id(x: number): number { return x; }
export function f(x: number): number { let y = x; while (y > 1) { Math.abs(id(y)); y = Math.floor(y / 2); } return y; }
export function g(x: number): number { return x; }
export function h(x: number): number { return x; }
`;
  const loop = { startByte: source.indexOf("while"), endByte: source.indexOf(" return y") };
  const targets: Target[] = [
    { file: "src/m.ts", symbol: "id", ensures: [] },
    { file: "src/m.ts", symbol: "f", ensures: [], invariants: [{ loop, clauses: ["Math.abs(y) === Math.abs(y) || y !== y"] }] },
    { file: "src/m.ts", symbol: "g", ensures: ["Math.pow(result, 2) >= 0"] },
    { file: "src/m.ts", symbol: "h", ensures: ["Math.abs === Math.abs"] },
  ];
  const s = setup(t, { files: { "src/m.ts": source }, targets });
  const { receipt } = await run(s.options);
  const found = receipt!.targets.map(({ status, reasonCode, diagnostics }) => [status, reasonCode, diagnostics.map((one) => one.message)]);
  assert.deepEqual(found.slice(0, 2), [["PROVED", null, []], ["PROVED", null, []]], JSON.stringify(found));
  assert.deepEqual(found.slice(2), [
    ["INPUT_ERROR", "INVALID_CONTRACT", ["ensures[0]: Math.pow has no exact meaning in ECMAScript"]],
    ["INPUT_ERROR", "INVALID_CONTRACT", ["ensures[0]: Math.abs is supported only as a call", "ensures[0]: Math.abs is supported only as a call"]],
  ]);
});

// M5 design "Value at the time of the call": a file of an import cycle can call a function before the file of a
// constant has run, and then the function throws a ReferenceError.
const K = "export const N = 5n;\n";
const READER = "import { N } from './k.js';\nexport function f(): bigint { return N; }\n";
const early = (of = "a") => `import { f } from './${of}.js';\ntry { f(); } catch {}\nexport {};\n`;
const CALLEE = {
  "src/g.ts": "import { N } from './k.js';\nexport function g(): bigint { return N; }\n",
  "src/a.ts": "import './e.js';\nimport { g } from './g.js';\nexport function f(): bigint { return g(); }\n",
};
const options = (more: object) => JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module: "es2022", moduleResolution: "bundler",
  rootDir: "src", outDir: "out", types: [], ...more }, include: ["src"] });
// The same where the compiler resolves as a bundler does: a .ts file without import is then no module, and its
// `declare module` declares one.
const bundled = (imports: string, built: Record<string, string> = { "out/e.js": "" }) => ({ ...built, "package.json": `{"type":"module","imports":{${imports}}}`,
  "src/a.ts": `import '#e';\n${READER}` });
// The reader imports "#e", which package.json maps to JavaScript without types.
const aliased = (imports: string) => ({ "out/e.js": "", "tsconfig.json": options({ module: "nodenext", moduleResolution: "nodenext" }),
  "package.json": `{"type":"module","imports":{${imports}}}`, "src/a.ts": `import '#e';\n${READER}` });
const CYCLES: Record<string, [files: Record<string, string>, refusedFor: string | null]> = {
  "a file that the reader loads calls it": [{ "src/a.ts": `import './e.js';\n${READER}`, "src/e.ts": early() }, "src/e.ts"],
  "the same file behind the import of the constant": [{ "src/a.ts": `${READER}import './e.js';\n`, "src/e.ts": early() }, "src/e.ts"],
  "a cycle through a third file": [{ "src/a.ts": `import './t.js';\n${READER}`, "src/t.ts": "import './e.js';\n", "src/e.ts": early() }, "src/e.ts"],
  "a cycle at the caller, and the callee reads it": [{ ...CALLEE, "src/e.ts": early() }, "src/e.ts"],
  "a cycle of a file that only passes the function on": [{
    "src/a.ts": READER, "src/b.ts": "import './e.js';\nexport { f } from './a.js';\n", "src/e.ts": early("b"),
  }, "src/e.ts"],
  "such a cycle and a constant of the reader's own file": [{
    "src/a.ts": "const N = 5n;\nexport function f(): bigint { return N; }\n", "src/b.ts": "import './e.js';\nexport { f } from './a.js';\n",
    "src/e.ts": early("b"),
  }, "src/e.ts"],
  "a path back through JavaScript that is not read": [{
    "src/a.ts": `import './e.js';\n${READER}`, "src/e.d.ts": "export {};\n", "src/e.js": "import { f } from './a.js';\nf();\n",
  }, "src/a.ts"],
  "a cycle of files that run nothing": [{ "src/a.ts": `import './e.js';\n${READER}`, "src/e.ts": "import { f } from './a.js';\nexport function h(): bigint { return f(); }\n" }, null],
  "a cycle with code that does not load the function": [{
    "src/a.ts": READER, "src/e.ts": "import './t.js';\nString(1);\nexport {};\n", "src/t.ts": "import './e.js';\n",
  }, null],
  "code that calls it from outside every cycle": [{ "src/a.ts": READER, "src/e.ts": early() }, null],
  "a cycle that only types make": [{ "src/a.ts": `import type { T } from './e.js';\n${READER}export type U = T;\n`, "src/e.ts": `${early()}export type T = bigint;\n` }, null],
  "a cycle that the compiler drops with the types": [{ "src/a.ts": `import { T } from './e.js';\n${READER}export type U = T;\n`, "src/e.ts": `${early()}export type T = bigint;\n` }, null],
  // Under rewriteRelativeImportExtensions the JavaScript names another file than the source.
  "an import that the compiler rewrites from .tsx to .js": [{ "tsconfig.json": options({ rewriteRelativeImportExtensions: true, jsx: "react" }),
    "src/a.ts": `import './e.tsx';\n${READER}`, "src/e.tsx": early() }, "src/e.tsx"],
  "an import that the compiler rewrites from .tsx to .jsx": [{ "tsconfig.json": options({ rewriteRelativeImportExtensions: true, jsx: "preserve" }),
    "src/a.ts": `import './e.tsx';\n${READER}`, "src/e.tsx": early() }, "src/e.tsx"],
  "a cycle that the compiler drops with the types, under that option": [{ "tsconfig.json": options({ rewriteRelativeImportExtensions: true }),
    "src/a.ts": `import { T } from './e.ts';\n${READER}export type U = T;\n`, "src/e.ts": `${early("a")}export type T = bigint;\n` }, null],
  // JavaScript that is not read, behind a path that is not relative.
  "an alias of package.json to a declaration file beside JavaScript": [{ ...aliased('"#e":{"types":"./src/e.d.ts","default":"./out/e.js"}'),
    "src/e.d.ts": "export {};\n" }, "src/a.ts"],
  "an alias of package.json without types": [aliased('"#e":"./out/e.js"'), "src/a.ts"],
  "an alias that only declare module types": [{ ...aliased('"#e":"./out/e.js"'), "src/amb.d.ts": "declare module '#e';\n" }, "src/a.ts"],
  "the own name of the package through its exports": [{ "tsconfig.json": options({ module: "nodenext", moduleResolution: "nodenext" }),
    "package.json": '{"name":"me","type":"module","exports":{"./e":{"types":"./src/e.d.ts","default":"./out/e.js"}}}',
    "src/a.ts": `import 'me/e';\n${READER}`, "src/e.d.ts": "export {};\n" }, "src/a.ts"],
  "an alias of paths to a declaration file": [{ "tsconfig.json": options({ paths: { "@/*": ["./src/*"] } }),
    "src/a.ts": `import '@/e';\n${READER}`, "src/e.d.ts": "export {};\n" }, "src/a.ts"],
  // A `declare module` in a file that the compiler compiles is not what Node loads.
  "an alias that a declare module in a .ts file types": [{ ...bundled('"#e":"./out/e.js"'), "src/amb.ts": "declare module '#e';\n" }, "src/a.ts"],
  "such a declare module with a body": [{ ...bundled('"#e":"./out/e.js"'), "out/e.js": "export const q = 1;\n",
    "src/amb.ts": "declare module '#e' { export const q: number; }\n",
    "src/a.ts": `import { q } from '#e';\nexport const z = q;\n${READER}` }, "src/a.ts"],
  "such a declare module of a pattern": [{ ...bundled('"#x/*":"./out/*.js"'), "src/amb.ts": "declare module '#x/*';\n",
    "src/a.ts": `import '#x/e';\n${READER}` }, "src/a.ts"],
  "a linked package of the workspace with a declaration file beside its JavaScript": [{ "src/a.ts": `import 'w';\n${READER}`,
    "packages/w/package.json": '{"name":"w","type":"module","exports":{"types":"./i.d.ts","default":"./i.js"}}',
    "packages/w/i.d.ts": "export {};\n", "packages/w/i.js": "" }, "src/a.ts"],
  "a name of imports that ends like an asset": [{ ...aliased('"#e.css":"./out/e.js"'), "src/amb.d.ts": "declare module '*.css';\n",
    "src/a.ts": `import '#e.css';\n${READER}` }, "src/a.ts"],
  "JavaScript with a query that ends like an asset": [{ "src/a.ts": `import './e.js?q=x.css';\n${READER}`,
    "src/amb.d.ts": "declare module '*.css';\n" }, "src/a.ts"],
  "JavaScript with a fragment that ends like an asset": [{ "src/a.ts": `import './e.js#x.css';\n${READER}`,
    "src/amb.d.ts": "declare module '*.css';\n" }, "src/a.ts"],
  "the own name of the package with a name that ends like an asset": [{ "tsconfig.json": options({ module: "nodenext", moduleResolution: "nodenext" }),
    "package.json": '{"name":"me","type":"module","exports":{"./e.css":"./out/e.js"}}', "out/e.js": "",
    "src/a.ts": `import 'me/e.css';\n${READER}`, "src/amb.d.ts": "declare module '*.css';\n" }, "src/a.ts"],
  // What the compiler resolves to a script or a declaration file is judged by that file, whatever its name ends in.
  "a linked package of the workspace under a name that ends like an asset": [{ "src/a.ts": `import 'w/e.css';\n${READER}`,
    "src/amb.d.ts": "declare module '*.css';\n",
    "packages/w/package.json": '{"name":"w","type":"module","exports":{"./e.css":{"types":"./i.d.ts","default":"./i.js"}}}',
    "packages/w/i.d.ts": "export {};\n", "packages/w/i.js": "" }, "src/a.ts"],
  // And what it resolves to nothing, as before the build, is no asset for these names.
  "a name of imports that ends like an asset and leads to a file that is not built": [{ ...bundled('"#e.css":"./out/e.js"', {}),
    "src/a.ts": `import '#e.css';\n${READER}`, "src/amb.d.ts": "declare module '*.css';\n" }, "src/a.ts"],
  "such a name of the own package": [{ "tsconfig.json": options({}), "package.json": '{"name":"me","type":"module","exports":{"./e.css":"./out/e.js"}}',
    "src/a.ts": `import 'me/e.css';\n${READER}`, "src/amb.d.ts": "declare module '*.css';\n" }, "src/a.ts"],
  // What loads no code of the project.
  // `x.d.css.ts` is the types of the file x.css and of nothing else; `x.css.d.ts` can be those of x.css.js.
  "a style sheet with its types in x.d.css.ts": [{ "tsconfig.json": options({ allowArbitraryExtensions: true }),
    "src/a.ts": `import './x.css';\n${READER}`, "src/x.css": "", "src/x.d.css.ts": "export {};\n" }, null],
  "a style sheet with its types in x.css.d.ts": [{ "src/a.ts": `import './x.css';\n${READER}`, "src/x.css": "", "src/x.css.d.ts": "export {};\n" }, "src/a.ts"],
  // The compiler adds .ts to the whole of `./x.d.css`, so this file can be the types of the script x.d.css.js.
  "an import of x.d.css with types in x.d.css.ts": [{ "src/a.ts": `import './x.d.css';\n${READER}`, "src/x.d.css.ts": "export {};\n",
    "src/x.d.css.js": "globalThis.ready = true;\n" }, "src/a.ts"],
  "a script file that paths leads to": [{ "tsconfig.json": options({ paths: { "@/*": ["./src/*"] } }), "src/a.ts": `import '@/x.js';\n${READER}`,
    "src/x.ts": "(globalThis as { ready?: boolean }).ready = true;\n" }, null],
  "an asset with a fragment": [{ "src/a.ts": `import './l.css#top';\n${READER}`, "src/amb.d.ts": "declare module '*.css#top';\n" }, null],
  "a package that only declare module types": [{ "src/a.ts": `import 'pkg';\n${READER}`, "src/amb.d.ts": "declare module 'pkg';\n",
    "node_modules/pkg/package.json": '{"name":"pkg","type":"module","exports":"./i.js"}', "node_modules/pkg/i.js": "",
    "node_modules/@types/pkg/index.d.ts": "interface Unused { x: bigint }\n" }, null],
  "a main file beside a script file": [{ "src/a.ts": READER, "src/main.ts": "import { f } from './a.js';\nimport './x.js';\nString(f());\n",
    "src/x.ts": "(globalThis as { ready?: boolean }).ready = true;\n" }, null],
  "a script file that the reader loads": [{ "src/a.ts": `import './x.js';\n${READER}`, "src/x.ts": "(globalThis as { ready?: boolean }).ready = true;\n" }, null],
  "types of a declaration file, imported without type": [{ "src/a.ts": `import { T } from './types.js';\n${READER}export type U = T;\n`,
    "src/types.d.ts": "export type T = bigint;\n" }, null],
  "an asset with a query": [{ "src/a.ts": `import u from './l.svg?url';\n${READER}export const v = u;\n`,
    "src/amb.d.ts": "declare module '*.svg?url' { const url: string; export default url; }\n" }, null],
  "a font": [{ "src/a.ts": `import w from './p.woff2';\n${READER}export const v = w;\n`,
    "src/amb.d.ts": "declare module '*.woff2' { const url: string; export default url; }\n" }, null],
  "a module of Node": [{ "src/a.ts": `import 'node:fs';\n${READER}`, "src/amb.d.ts": "declare module 'node:fs' {}\n" }, null],
  "a package": [{ "src/a.ts": `import 'pkg';\n${READER}`, "node_modules/pkg/package.json": '{"name":"pkg","type":"module","exports":{"types":"./i.d.ts","default":"./i.js"}}',
    "node_modules/pkg/i.d.ts": "export {};\n", "node_modules/pkg/i.js": "" }, null],
};
for (const [name, [files, refused]] of Object.entries(CYCLES)) {
  test(`a constant and an import cycle: ${name}`, LIMIT, async (t) => {
    const callee = "src/g.ts" in files ? [{ file: "src/g.ts", symbol: "g", ensures: [] }] : [];
    const s = setup(t, { files: { "src/k.ts": K, ...files }, targets: [{ file: "src/a.ts", symbol: "f", ensures: [] }, ...callee] });
    // Where a name leads nowhere the compiler looks above the project folder, and a link there leads out.
    if (name.includes("not built") || name === "such a name of the own package") {
      const above = join(dirname(s.options.projectFile), "../node_modules");
      rmSync(above);
      mkdirSync(above);
      symlinkSync(join(REPOSITORY, "node_modules/typescript"), join(above, "typescript"));
    }
    if ("packages/w/i.js" in files) {
      const modules = join(dirname(s.options.projectFile), "node_modules");
      mkdirSync(modules, { recursive: true });
      symlinkSync("../packages/w", join(modules, "w"));
    }
    const { receipt } = await run(s.options);
    const [first, second] = receipt!.targets;
    const said = first!.diagnostics.map(({ message }) => message).join();
    assert.equal(first!.status, refused === null ? "PROVED" : "UNSUPPORTED", said || JSON.stringify(receipt!.diagnostics));
    if (refused !== null) assert.ok(said.includes(refused) && /import cycle|cannot follow/.test(said), said);
    // The callee is in no cycle, but the file of the cycle calls it through its caller: it is refused too.
    if (second) assert.equal(second.status, "UNSUPPORTED", JSON.stringify(second.diagnostics));
  });
}

// Function values design "When the value exists": a call of a function that a `const` holds reads it, with no
// constant anywhere.
const HELD = "export const g = (): bigint => 5n;\n";
const CALLS_HELD = "import { g } from './g.js';\nexport function f(): bigint { return g(); }\n";
const HELD_CYCLES: Record<string, [files: Record<string, string>, targets: [file: string, symbol: string][]]> = {
  "a callee of another file": [{ "src/a.ts": `import './e.js';\n${CALLS_HELD}`, "src/e.ts": early() }, [["src/a.ts", "f"]]],
  "a caller of the caller, in the only file of the cycle": [{ "src/a.ts": CALLS_HELD,
    "src/h.ts": "import './e.js';\nimport { f } from './a.js';\nexport function k(): bigint { return f(); }\n",
    "src/e.ts": "import { k } from './h.js';\ntry { k(); } catch {}\nexport {};\n" }, [["src/h.ts", "k"], ["src/a.ts", "f"]]],
};
for (const [name, [files, targets]] of Object.entries(HELD_CYCLES)) {
  test(`a function value and an import cycle: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files: { "src/g.ts": HELD, ...files },
      targets: [...targets, ["src/g.ts", "g"] as const].map(([file, symbol]) => ({ file, symbol, ensures: [] })) });
    const { receipt } = await run(s.options);
    const said = receipt!.targets[0]!.diagnostics.map(({ message }) => message).join();
    assert.equal(receipt!.targets[0]!.status, "UNSUPPORTED", said);
    assert.match(said, /src\/e\.ts is in an import cycle/);
    // The function value itself is proved: its claim is about its body.
    assert.equal(receipt!.targets.at(-1)!.status, "PROVED", JSON.stringify(receipt!.targets.at(-1)));
  });
}

// Design "Gate and rules": the receipt of a target shows what of function values its claim rests on.
const rulesOfFirst = async (t: TestContext, files: Record<string, string>, more: [file: string, symbol: string][] = []) => {
  const s = setup(t, { files, targets: [["src/a.ts", "f"] as const, ...more].map(([file, symbol]) => ({ file, symbol, ensures: [] })) });
  const [first] = (await run(s.options)).receipt!.targets;
  assert.equal(first!.status, "PROVED", JSON.stringify(first));
  const rules = first!.claim!.features.filter((feature) => feature === "function-value" || feature === "default-import");
  return [rules, first!.claim!.profile];
};

test("the claim of a caller of a function value or through a default import names the rule", LIMIT, async (t) => {
  assert.deepEqual(await rulesOfFirst(t, { "src/a.ts": CALLS_HELD, "src/g.ts": HELD }, [["src/g.ts", "g"]]), [["function-value"], "m5"]);
  assert.deepEqual(await rulesOfFirst(t, { "src/a.ts": "import n from './g.js';\nexport function f(): bigint { return n(); }\n",
    "src/g.ts": "export default function g(): bigint { return 5n; }\n" }, [["src/g.ts", "g"]]),
    [["default-import", "function-value"], "m5"]);
});

test("the claim of a target that reads a constant beside function values names the rule", LIMIT, async (t) => {
  const reader = "import { N } from './k.js';\nexport function f(): bigint { return N; }\n";
  assert.deepEqual(await rulesOfFirst(t, { "src/a.ts": reader, "src/k.ts": `${K}${HELD}` }), [["function-value"], "m5"]);
  assert.deepEqual(await rulesOfFirst(t, { "src/a.ts": reader, "src/k.ts": K }), [[], "m5"]);
  // Also a caller of the reader, and a cycle that only function values make quiet.
  assert.deepEqual(await rulesOfFirst(t, { "src/a.ts": "import { g } from './g.js';\nexport function f(): bigint { return g(); }\n",
    "src/g.ts": "import { N } from './k.js';\nexport function g(): bigint { return N; }\n", "src/k.ts": `${K}${HELD}` }, [["src/g.ts", "g"]]),
    [["function-value"], "m5"]);
  assert.deepEqual(await rulesOfFirst(t, { "src/a.ts": `import './e.js';\n${reader}`, "src/k.ts": K,
    "src/e.ts": "import { f } from './a.js';\nexport const h = (): bigint => f();\n" }), [["function-value"], "m5"]);
});
// The own name of a function expression hides a constant of that name in the clauses too: it is refused there.
test("a clause cannot use the own name of a function expression, also when a constant has it", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/a.ts": "const K = 5n;\nexport const f = function K(): bigint { return 5n; };\n" },
    targets: [{ file: "src/a.ts", symbol: "f", ensures: ["result === K"] }] });
  const [first] = (await run(s.options)).receipt!.targets;
  assert.deepEqual([first!.reasonCode, first!.diagnostics[0]!.message], ["INVALID_CONTRACT", "ensures[0]: K is not allowed here"]);
});
// Design "Gate and rules": while the gate is closed each of these is refused with its message.
test("with the gate of function values closed, what needs one of their rules is refused", LIMIT, async (t) => {
  const openCapabilities = new Set([...ALL_CAPABILITIES].filter((id) => id !== "function.value"));
  const gate = "the capability function.value is closed: its rules are not qualified, see semantics/qualification.json";
  for (const [files, more] of [
    [{ "src/a.ts": "export const f = (): bigint => 5n;\n" }, []],
    [{ "src/a.ts": "export default function f(): bigint { return 5n; }\n" }, []],
    [{ "src/a.ts": CALLS_HELD, "src/g.ts": HELD }, [["src/g.ts", "g"]]],
    [{ "src/a.ts": "import n from './g.js';\nexport function f(): bigint { return n(); }\n",
      "src/g.ts": "export default function g(): bigint { return 5n; }\n" }, [["src/g.ts", "g"]]],
  ] as [Record<string, string>, [string, string][]][]) {
    const s = setup(t, { files, targets: [["src/a.ts", "f"] as const, ...more].map(([file, symbol]) => ({ file, symbol, ensures: [] })) });
    const [first] = (await run({ ...s.options, openCapabilities })).receipt!.targets;
    assert.deepEqual([first!.status, first!.diagnostics[0]!.message], ["UNSUPPORTED", gate], files["src/a.ts"]);
  }
});
// Design "When the value exists": a call of a function value rests on module-resolution, as a constant does.
test("the claim of a caller of a function value states what the check of early calls leaves out", LIMIT, async (t) => {
  const assumed = async (files: Record<string, string>, targets: [file: string, symbol: string][]) => {
    const s = setup(t, { files, targets: targets.map(([file, symbol]) => ({ file, symbol, ensures: [] })) });
    const { receipt } = await run(s.options);
    return receipt!.targets.map((one) => {
      assert.equal(one.status, "PROVED", JSON.stringify(one));
      return one.claim!.assumptions.find(({ id }) => id === "module-resolution")?.text.match(/before the file of the constant or of the called function has run$/) != null;
    });
  };
  const one = "export const g = (): bigint => 5n;\n";
  assert.deepEqual(await assumed({ "src/a.ts": `${one}export function f(): bigint { return g(); }\n` }, [["src/a.ts", "f"], ["src/a.ts", "g"]]), [true, false]);
  assert.deepEqual(await assumed({ "src/a.ts": `${one}export function h(): bigint { return g(); }\nexport function f(): bigint { return h(); }\n` },
    [["src/a.ts", "f"], ["src/a.ts", "h"], ["src/a.ts", "g"]]), [true, true, false]);
  assert.deepEqual(await assumed({ "src/a.ts": CALLS_HELD, "src/g.ts": HELD }, [["src/a.ts", "f"], ["src/g.ts", "g"]]), [true, false]);
});
test("a caller cannot drop the rule of its function value callee and what rests on it", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/a.ts": CALLS_HELD, "src/g.ts": HELD }, targets: [{ file: "src/a.ts", symbol: "f", ensures: [] }, { file: "src/g.ts", symbol: "g", ensures: [] }] });
  const { receipt } = await run(s.options);
  assert.equal(validateReceipt(receipt), null);
  const forged = structuredClone(receipt!);
  const claim = forged.targets[0]!.claim!;
  claim.features = claim.features.filter((one) => one !== "function-value" && one !== "function.value");
  claim.profile = "m4";
  const imports = claim.assumptions.find(({ id }) => id === "module-resolution")!;
  imports.text = imports.text.slice(0, imports.text.indexOf(". Packages"));
  assert.notEqual(validateReceipt(forged), null);
});

test("the refusal of an early call of a function value names it", LIMIT, async (t) => {
  const s = setup(t, { files: {
    "src/a.ts": "import type {} from './e.js';\nimport { g } from './g.js';\nexport function f(): bigint { return g(); }\n",
    "src/g.ts": "export const g = (): bigint => 5n;\n",
    "src/e.ts": "import { f } from './a.js';\nimport './d.js';\nf();\n",
    "src/d.ts": "import './e.js';\n",
  }, targets: [{ file: "src/a.ts", symbol: "f", ensures: [] }, { file: "src/g.ts", symbol: "g", ensures: [] }] });
  const [first] = (await run(s.options)).receipt!.targets;
  assert.deepEqual([first!.status, first!.diagnostics[0]!.message], ["UNSUPPORTED",
    "src/e.ts is in an import cycle and runs code when it is loaded, so it can call the function before the file of a constant or of a called function has run"]);
});


}); // describe("verify")

for (const [option, reasonCode] of [["contracts", "INVALID_CONTRACT"], ["witnesses", "INVALID_WITNESS_FILE"]] as const) {
  test(`${option}: a path that leads through a link, or names a pipe, is refused unread`, LIMIT, async (t) => {
    const s = setup(t);
    s.write("private/secret.json", "TOP-SECRET-TEXT");
    mkdirSync(s.at("packages/a"), { recursive: true });
    // A link to the file, a linked folder inside the project and one beside it.
    symlinkSync(s.at("private/secret.json"), s.at("app/link.json"));
    symlinkSync(s.at("private"), s.at("app/folder"));
    symlinkSync(s.at("private"), s.at("shared"));
    // A link of the user's own that leads through a link in the project.
    symlinkSync(s.at("app/folder"), s.at("mine"));
    // Links that stay inside the project are links too.
    s.write("app/in/secret.json", "TOP-SECRET-TEXT");
    symlinkSync(s.at("app/in"), s.at("app/inner"));
    // A folder that was one, and is a link now.
    s.write("app/was/secret.json", "{}");
    rmSync(s.at("app/was"), { recursive: true });
    symlinkSync(s.at("private"), s.at("app/was"));
    execFileSync("mkfifo", [s.at("app/pipe.json")]);
    const before = process.cwd();
    t.after(() => process.chdir(before));
    process.chdir(s.at("packages/a"));
    const paths = ["app/link.json", "app/folder/secret.json", "mine/secret.json", "app/inner/secret.json", "app/was/secret.json", "app/pipe.json"]
      .map((path) => s.at(path)).concat("../../shared/secret.json", "../../app/folder/secret.json");
    for (const [i, path] of paths.entries()) {
      const result = await run({ ...s.options, [option]: path, out: s.at(`out/${i}`) });
      assert.deepEqual([result.output.status, result.output.reasonCode], ["INPUT_ERROR", reasonCode], path);
      assert.ok(!result.bundle!.files.has(`${option}.json`), path);
      const written = [JSON.stringify(result.output), JSON.stringify(result.receipt), ...[...result.bundle!.files.values()].map(String)];
      assert.doesNotMatch(written.join(), /TOP-SECRET/, path);
    }
  });
}

test("ordinary input files inside, beside and above the project work, by absolute and relative paths", LIMIT, async (t) => {
  const s = setup(t);
  const text = readFileSync(s.options.contracts, "utf8");
  s.write("app/src/inside.json", text);
  s.write("beside/contracts.json", text);
  s.write("above.json", text);
  const before = process.cwd();
  t.after(() => process.chdir(before));
  process.chdir(s.at("app"));
  const paths = [s.at("app/src/inside.json"), "src/inside.json", s.at("beside/contracts.json"), "../beside/contracts.json", s.at("above.json"), "../above.json"];
  for (const [i, contracts] of paths.entries()) {
    assert.equal((await run({ ...s.options, contracts, out: s.at(`out/${i}`) })).output.status, "PROVED", contracts);
  }
});

test("an unexpected exception gives INTERNAL_ERROR and keeps the targets that had finished", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: two });
  const runner = standIn();
  let stderr = "";
  t.mock.method(process.stderr, "write", (text: string) => ((stderr += text), true));
  const result = await run({
    ...s.options,
    runner: async (input) => {
      if (readFileSync(input.programPath, "utf8").includes("m_other")) throw new Error("broken \u001b\u009b");
      return runner(input);
    },
  });
  // The stack names folders of this computer, so it is only for the terminal.
  const installation = fileURLToPath(new URL("../..", import.meta.url));
  assert.ok(!JSON.stringify([result.receipt, result.output]).includes(installation));
  assert.match(stderr, /^Error: broken \\u001b\\u009b\n +at .*verify\.test\.ts/);
  const receipt = ended(result, "TOOL_ERROR", "INTERNAL_ERROR", 2);
  assert.match(receipt.diagnostics[0]!.message, /says nothing about the code.*broken/s);
  const [first, second] = receipt.targets;
  assert.deepEqual(own(first!.obligations).map((o) => o.state), ["PROVED"]);
  assert.ok(first!.backend);
  // An unfinished target keeps only its `target`, and that with what was found: its position and hash.
  const { target, absent, ...rest } = second!;
  assert.equal(absent!.claim, "not recorded: the run ended with INTERNAL_ERROR, which replaces the target's own result");
  assert.deepEqual(rest, { status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR", diagnostics: [], obligations: [] });
  const text = TWO["src/abs.ts"];
  const span = { start: text.indexOf("export function other"), end: text.length - 1 };
  assert.deepEqual(target, { relativePath: "src/abs.ts", symbol: "other", sourceSha256: h(text), utf16Span: span, byteSpan: span });
});

test("a result that no valid receipt can hold gives a receipt with INTERNAL_ERROR", LIMIT, async (t) => {
  const s = setup(t);
  const runner = standIn();
  t.mock.method(process.stderr, "write", () => true);
  const result = await run({ ...s.options, runner: async (input) => ({ ...(await runner(input)), elapsedMs: -1 }) });
  assert.deepEqual([result.output.status, result.output.reasonCode], ["TOOL_ERROR", "INTERNAL_ERROR"]);
  assert.equal(result.receipt?.reasonCode, "INTERNAL_ERROR");
});

test("a work folder that cannot be removed is named, and the result stays", LIMIT, async (t) => {
  const s = setup(t);
  const runner = standIn();
  let kept = "";
  let stderr = "";
  t.mock.method(process.stderr, "write", (text: string) => ((stderr += text), true));
  // The message names the folder: its characters must not reach the terminal as they are.
  const workDir = s.at("work\u001b\u009b");
  mkdirSync(workDir);
  try {
    const result = await run({
      ...s.options,
      workDir,
      runner: async (input) => {
        kept = join(input.workDir, "kept");
        // The probes start the runner once more, which finds the folder there.
        mkdirSync(kept, { recursive: true });
        writeFileSync(join(kept, "file"), "");
        chmodSync(kept, 0o555);
        return runner(input);
      },
    });
    assert.deepEqual([result.output.status, result.receipt!.status], ["PROVED", "PROVED"]);
    assert.ok(stderr.includes("work\\u001b\\u009b/verify-"), stderr);
    assert.doesNotMatch(stderr, /[\x1b\x9b]/);
  } finally {
    chmodSync(kept, 0o755);
  }
});

test("an unexpected file system error is given by its code", LIMIT, async (t) => {
  const s = setup(t);
  t.mock.method(process.stderr, "write", () => true);
  const { output, receipt } = await run({ ...s.options, runner: async () => (readFileSync(s.at("absent")), assert.fail()) });
  assert.equal(output.reasonCode, "INTERNAL_ERROR");
  assert.equal(output.diagnostics[0]!.message, "Viper-TS failed, which says nothing about the code. ENOENT");
  assert.ok(!JSON.stringify(receipt).includes(s.dir), JSON.stringify(receipt));
});

test("an error with a reason code that is none of the design's is an internal error", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: two });
  const runner = standIn();
  t.mock.method(process.stderr, "write", () => true);
  const result = await run({
    ...s.options,
    runner: async (input) => {
      // Also a name that every object has.
      if (readFileSync(input.programPath, "utf8").includes("m_other")) throw Object.assign(new Error("odd"), { reasonCode: "toString" });
      return runner(input);
    },
  });
  const receipt = ended(result, "TOOL_ERROR", "INTERNAL_ERROR", 2);
  // The finished target keeps its results, which the bare receipt after an invalid one would not have.
  assert.deepEqual(own(receipt.targets[0]!.obligations).map((o) => o.state), ["PROVED"]);
});

test("a path that is refused after the targets are done leaves no target PROVED", LIMIT, async (t) => {
  const s = setup(t, { files: TWO, targets: two });
  const runner = standIn();
  let late = false;
  // The compiler asks for nothing new at the end of a run that a test can make, so the list is put in.
  const refused = SourceSnapshot.prototype.refusedPaths;
  t.mock.method(SourceSnapshot.prototype, "refusedPaths", function (this: SourceSnapshot) {
    return late ? ["/outside/late.ts"] : refused.call(this);
  });
  const result = await run({
    ...s.options,
    runner: async (input) => {
      late ||= readFileSync(input.programPath, "utf8").includes("m_other");
      return runner(input);
    },
  });
  refusedProject(result, "late.ts", 2);
});

test("an unsupported platform is UNSUPPORTED with exit code 2, and no tool failure", LIMIT, async (t) => {
  const s = setup(t);
  const result = await onAnotherPlatform(() => run(s.options));
  assert.deepEqual([result.exitCode, result.output.status, result.output.reasonCode], [2, "UNSUPPORTED", "UNSUPPORTED_PLATFORM"]);
  assert.equal(result.receipt!.scope, "run");
});

test("when replay throws, the receipt does not deny the program and the proof that the bundle holds", LIMIT, async (t) => {
  const s = setup(t, { targets: [{ ensures: ["result > 0n"] }] });
  t.mock.method(process.stderr, "write", () => true);
  const result = await run({ ...s.options, runner: refusing, replay: () => Promise.reject(new Error("broken")) });
  const [target] = ended(result, "TOOL_ERROR", "INTERNAL_ERROR").targets;
  assert.ok(result.bundle!.files.has("targets/0/program.vpr"));
  assert.ok(result.bundle!.files.has("targets/0/log.txt"));
  assert.equal(target!.absent!.claim, hidden("INTERNAL_ERROR"));
  assert.equal(target!.absent!.backend, hidden("INTERNAL_ERROR"));
});

// M3 design "Limits of one target": receipt.json has a limit, and no target loses its result
// because of the size of the others.
test("targets that together would give too long a receipt end one by one, and the others keep their results", LIMIT, async (t) => {
  const fields = Array.from({ length: 4096 }, (_, i) => `f${i}`);
  const names = Array.from({ length: 14 }, (_, i) => `f${i}`);
  const source = `interface C { ${fields.map((f) => `${f}: bigint`).join("; ")} }\n` + names.map((name) =>
    `export function ${name}(a: C): bigint { let n = 0n; ${fields.map((f) => `n = a.${f};`).join("")} return n; }\n`).join("");
  const honest = "export function honest(n: bigint): bigint { return n; }\n";
  const targets = [...names.map((symbol) => ({ symbol, ensures: [] as string[] })), { symbol: "honest", ensures: ["result === n"] }];
  const s = setup(t, { files: { "src/abs.ts": source + honest }, targets });
  const { receipt } = await run(s.options);
  assert.ok(receipt, "no receipt");
  const reasons = receipt.targets.map((one) => one.reasonCode);
  const kept = reasons.indexOf("UNSUPPORTED_SYNTAX");
  // With what the targets ended with, so that a failure on another computer shows its cause.
  assert.ok(kept >= 6, `${kept} targets kept: ${JSON.stringify(receipt.targets.map((one) => [one.reasonCode, one.diagnostics[0]?.message]))}`);
  assert.deepEqual(reasons, [...names.map((_, i) => (i < kept ? reasons[0] : "UNSUPPORTED_SYNTAX")), null]);
  assert.match(receipt.targets[kept]!.diagnostics[0]!.message, /more than 83886080 bytes in the receipt together/);
});

test("NaN and Infinity reach the program as the literals of their bits, and the claim names their rules", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/a.ts": "export function f(x: number): number { return x < 0 ? NaN : -Infinity; }\n" },
    targets: [{ file: "src/a.ts", symbol: "f", ensures: ["result !== result || result === -Infinity"] }] });
  const [first] = (await run(s.options)).receipt!.targets;
  assert.equal(first!.status, "PROVED", JSON.stringify(first));
  assert.deepEqual(first!.claim!.features.filter((feature) => feature.startsWith("global-") || feature === "scalar.builtins"),
    ["global-infinity", "global-nan", "scalar.builtins"]);
  assert.equal(first!.claim!.profile, "m5");
  const program = readFileSync(join(s.options.out, "targets/0/program.vpr"), "utf8");
  assert.match(program, /js_bits64\(9221120237041090560\)/);
  assert.match(program, /js_bits64\(9218868437227405312\)/);
  const closed = new Set([...ALL_CAPABILITIES].filter((id) => id !== "scalar.builtins"));
  const [refused] = (await run({ ...setup(t, { files: { "src/a.ts": "export function f(): number { return NaN; }\n" },
    targets: [{ file: "src/a.ts", symbol: "f", ensures: [] }] }).options, openCapabilities: closed })).receipt!.targets;
  assert.deepEqual([refused!.status, refused!.diagnostics[0]!.message],
    ["UNSUPPORTED", "the capability scalar.builtins is closed: its rules are not qualified, see semantics/qualification.json"]);
});

test("a clause that names NaN or Infinity is refused while the gate is closed", LIMIT, async (t) => {
  const closed = new Set([...ALL_CAPABILITIES].filter((id) => id !== "scalar.builtins"));
  const s = setup(t, { files: { "src/a.ts": "export function f(x: number): number { return x; }\n" },
    targets: [{ file: "src/a.ts", symbol: "f", requires: ["x < Infinity"], ensures: [] }] });
  const [refused] = (await run({ ...s.options, openCapabilities: closed })).receipt!.targets;
  assert.deepEqual([refused!.status, refused!.diagnostics[0]!.message],
    ["UNSUPPORTED", "the capability scalar.builtins is closed: its rules are not qualified, see semantics/qualification.json"]);
});

test("the predicates of Number are functions of the program, on a number and on a tagged value", LIMIT, async (t) => {
  const source = "export function f(x: number, y: number | undefined): boolean {\n  return Number.isSafeInteger(x) && Number.isNaN(y) && x <= Number.MAX_SAFE_INTEGER;\n}\n";
  const s = setup(t, { files: { "src/a.ts": source },
    targets: [{ file: "src/a.ts", symbol: "f", requires: ["Number.isFinite(x)"], ensures: ["Number.isInteger(x) || !result"] }] });
  const [first] = (await run(s.options)).receipt!.targets;
  assert.equal(first!.status, "PROVED", JSON.stringify(first));
  const program = readFileSync(join(s.options.out, "targets/0/program.vpr"), "utf8");
  for (const call of [/js_number_is_safe_integer\(v0_x\)/, /js_number_is_nan_tagged\(\w+, v1_y\)/, /js_number_is_finite\(v0_x\)/, /domain JSBuiltins/]) assert.match(program, call);
  const assumed = first!.claim!.assumptions.find(({ id }) => id === "intrinsic.number");
  assert.match(assumed!.text, /^`Number` and the functions that the target takes from it/);
  assert.match(first!.claim!.assumptions.find(({ id }) => id === "trusted-tools")!.text, /semantics\/builtins\.vpr/);
});

const CHANGES_NUMBER: Record<string, string> = {
  "an assignment of the global": "(globalThis as any).Number = 1;",
  "an assignment of a member": "(Number as any).isNaN = () => true;",
  "defineProperty": "Object.defineProperty(Number, 'isNaN', { value: () => true });",
  "Number as a value": "export const n: unknown = Number;",
  "prototype": "export const p: object = Number.prototype;",
  "constructor of a literal": "export const c: Function = (0).constructor;",
  "constructor by a key": "export const c: unknown = ({})['constructor'];",
  "constructor in a pattern": "export const { constructor: C } = 5;",
  "constructor of a variable": "interface HasMaker { constructor: Function }\nconst x: HasMaker = 5;\nexport const c = x.constructor;",
  "constructor of a parameter": "export interface HasMaker { constructor: Function }\nexport const c = (x: HasMaker) => x.constructor;",
  "constructor of Object(1)": "export const c: unknown = Object(1).constructor;",
  "constructor of the prototype": "export const c: unknown = Number.prototype.constructor;",
};
for (const [name, change] of Object.entries(CHANGES_NUMBER)) {
  test(`a target that uses a member of Number is refused: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files: { "src/a.ts": "export function f(x: number): boolean { return Number.isNaN(x); }\n", "src/b.ts": `export {};\n${change}\n` },
      targets: [{ file: "src/a.ts", symbol: "f", ensures: [] }] });
    const [first] = (await run(s.options)).receipt!.targets;
    assert.equal(first!.status, "UNSUPPORTED", JSON.stringify(first));
    assert.match(first!.diagnostics[0]!.message, /^Number may be changed at src\/b\.ts:/);
  });
}

test("Number(x), new Number(x) and reads of its members change nothing", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/a.ts": "export function f(x: number): boolean { return Number.isNaN(x); }\n",
    "src/b.ts": "export const a = Number('1') + Number.parseInt('2');\nexport const b: object = new Number(1);\n" },
    targets: [{ file: "src/a.ts", symbol: "f", ensures: [] }] });
  const [first] = (await run(s.options)).receipt!.targets;
  assert.equal(first!.status, "PROVED", JSON.stringify(first));
});

test("Object.is is SameValue on numbers, compares tags and payloads, and needs an unchanged Object", LIMIT, async (t) => {
  const source = "export function f(x: number, m: number | undefined, a: bigint): boolean {\n  return Object.is(x, -0) || Object.is(m, x) || Object.is(a, 1n);\n}\n";
  const s = setup(t, { files: { "src/a.ts": source }, targets: [{ file: "src/a.ts", symbol: "f", ensures: ["result === result && (Object.is(x, x) || !result)"] }] });
  const [first] = (await run(s.options)).receipt!.targets;
  assert.equal(first!.status, "PROVED", JSON.stringify(first));
  const program = readFileSync(join(s.options.out, "targets/0/program.vpr"), "utf8");
  for (const text of [/js_object_is_number\(v0_x, /, /js_object_is_number\(\w+, v0_x\)|js_object_is_number\(v1_m, v0_x\)/, /function js_object_is_number\(/]) assert.match(program, text);
  assert.ok(first!.claim!.assumptions.some(({ id }) => id === "intrinsic.object"));
  const changed = setup(t, { files: { "src/a.ts": source, "src/b.ts": "export {};\n(Object as any).is = () => true;\n" },
    targets: [{ file: "src/a.ts", symbol: "f", ensures: [] }] });
  const [refused] = (await run(changed.options)).receipt!.targets;
  assert.match(refused!.diagnostics[0]!.message, /^Object may be changed at src\/b\.ts:2$/);
});
