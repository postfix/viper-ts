// Every JSON file that a run or `report` writes, checked against its schema, for every status and reason that
// runs with a stand-in for the prover can end with, in versions 2 and 3 of the receipt.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Outcome, RunnerError, RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import type { ReplayRequest, ReplayResult } from "../../src/evidence/container.ts";
import { replayTarget } from "../../src/evidence/replay.ts";
import { loadSchema } from "../../src/json.ts";
import { report } from "../../src/report.ts";
import { stripNodes } from "../../src/silver/map.ts";
import { verify, type VerifyOptions } from "../../src/verify.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";
import { launcher } from "./launcher.ts";
import { withStart } from "./helpers/started.ts";

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const root = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-schemas-")));
after(() => rmSync(root, { recursive: true, force: true }));

// The schema of each JSON file of a bundle, by its name.
const SCHEMAS = {
  "receipt.json": loadSchema("receipt", "toolchain-used"),
  "contracts.json": loadSchema("contracts"),
  "witnesses.json": loadSchema("witnesses"),
  "links.json": loadSchema("links"),
  "toolchain.json": loadSchema("toolchain-used"),
  "invocations.json": loadSchema("invocations"),
  "obligations.json": loadSchema("obligations"),
  "map.json": loadSchema("map"),
  "resolved-contract.json": loadSchema("resolved-contract"),
  "replay.json": loadSchema("replay"),
  "runner-result.json": loadSchema("runner-result"),
  "precondition-result.json": loadSchema("runner-result"),
  "probe-result.json": loadSchema("runner-result"),
};
const checkRedacted = loadSchema("redacted-report");

// How the stand-in ends the proofs of a member: "gave_up" is a failed proof on which Z3 gave up, "stray" an
// error that belongs to no obligation.
type Answer = Outcome | "gave_up" | "stray" | "outside" | "unread";
interface Answers { main?: (member: string) => Answer | undefined; precondition?: Outcome }

// A runner that answers as Silicon would. A failed proof has an error at each `ensures` of the checked method.
function standIn({ main = () => undefined, precondition }: Answers) {
  return async (input: RunnerInput): Promise<RunnerRun> => {
    const program = stripNodes(readFileSync(input.programPath, "utf8"));
    const members = [...program.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!)
      // Silicon lists the members with a body; the fact functions of semantics/index.vpr and the initialisers of
      // arrays have none.
      .filter((name) => !/^m\d/.test(name) && !/^js_ix_(literal|length|whole|compare|add|sub)$/.test(name) && !/^js_init_array_/.test(name));
    const member = members.at(-1)!;
    const probe = program.includes("assert false");
    const answer = probe ? precondition : members.map(main).find((one) => one !== undefined);
    const lines = program.split("\n");
    const header = lines.findIndex((line) => line.startsWith(`method ${member}(`));
    const refused: RunnerError[] = lines.flatMap((line, n) => (line.startsWith("  ensures (") && n > header ? [{
      kind: "postcondition.violated", reason: "assertion.false", member, message: "",
      start: { line: n + 1, column: line.indexOf("(") + 2 }, end: { line: n + 1, column: line.length },
    }] : []));
    // "outside": the bound of each element read with a constant index fails.
    const bounds: RunnerError[] = lines.flatMap((line, n) => (/^  assert \d+ < js_length\(/.test(line) && n > header ? [{
      kind: "assert.failed", reason: "assertion.false", member, message: "",
      start: { line: n + 1, column: line.indexOf("assert ") + 8 }, end: { line: n + 1, column: line.length + 1 },
    }] : []));
    // "unread": each element read of a clause is outside the array.
    const unread: RunnerError[] = lines.flatMap((line, n) => [...line.matchAll(/js_ix_get_\w+\(\w+, \d+\)/g)]
      .filter(() => n > header).map((found) => ({
        kind: "application.precondition", reason: "assertion.false", member, message: "",
        start: { line: n + 1, column: found.index + 1 }, end: { line: n + 1, column: found.index + found[0].length + 1 },
      })));
    const errors: RunnerError[] = probe && answer === undefined
      ? [{ kind: "assert.failed", reason: "assertion.false", member, start: null, end: null, message: "" }]
      : answer === "stray" ? [{ kind: "assert.failed", reason: "assertion.false", member, start: null, end: null, message: "" }]
      : answer === "outside" ? bounds
      : answer === "unread" ? unread
      : !probe && (answer === "gave_up" || answer === "verification_failure")
        ? refused.map((error) => (answer === "gave_up" ? { ...error, reasonUnknown: "(incomplete (theory arithmetic))" } : error)) : [];
    const outcome: Outcome = answer === "gave_up" || answer === "stray" || answer === "outside" || answer === "unread" ? "verification_failure"
      : answer ?? (errors.length > 0 ? "verification_failure" : "success");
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

const IDENTITY = { image: `docker.io/library/node@sha256:${"0".repeat(64)}`, moduleSha256: "0".repeat(64), harnessSha256: "0".repeat(64), files: [] };
// Stands for the container: each input gets the outcome that `of` gives.
const replayOf = (of: (input: never) => object): VerifyOptions["replay"] => withStart(({ broken: _, ...wanted }) => replayTarget({
  ...wanted,
  run: async ({ inputs }: ReplayRequest) =>
    ({ identity: IDENTITY, started: true, failure: null, outcomes: (inputs as never[]).map(of) }) as unknown as ReplayResult,
}));
const returns = (value: string) => replayOf(() => ({ returned: { type: "bigint", value } }));

interface Case {
  // The statements of each target `(x: bigint): bigint`, or the whole source.
  bodies?: Record<string, string>;
  source?: string;
  contracts?: Record<string, object>;
  answers?: Answers;
  options?: Partial<VerifyOptions>;
  witnesses?: object;
  expected: string[];
  // What a run of version 2 gives, where it is something else. `null`: version 2 has no such run.
  older?: string[] | null;
}

const LOOP = "while (x > 0n) { x = x - 1n; }";
const loop = (clauses: string[]) => (source: string) => {
  const startByte = source.indexOf(LOOP);
  return { invariants: [{ loop: { startByte, endByte: startByte + LOOP.length }, clauses }] };
};
const only = (name: string, answer: Answer) => ({ main: (member: string) => (member === `m_${name}` ? answer : undefined) });
const all = (answer: Answer) => ({ main: () => answer });
const CALL = { f: "return g(x);", g: "return x;" };
const RECORD = "export function f(a: { v: bigint }, x: bigint): bigint {\n  a.v = 5n;\n  return x;\n}\n";

const CASES: Record<string, Case> = {
  proved: { expected: ["PROVED"], witnesses: { schemaVersion: 1, targets: [{ file: "src/abs.ts", symbol: "f", inputs: [[{ type: "bigint", value: "1" }]] }] } },
  unreplayed: { answers: all("verification_failure"), expected: ["OBLIGATION_REJECTED"] },
  replayed: { answers: all("verification_failure"), options: { replay: replayOf((input: object[]) => ({ returned: input[0] })) }, expected: ["OBLIGATION_REJECTED"] },
  violated: { answers: all("verification_failure"), contracts: { f: { ensures: ["result > 0n"] } }, options: { replay: returns("0") }, expected: ["POSTCONDITION_VIOLATED"] },
  threw: { bodies: { f: "return x / x;" }, answers: all("verification_failure"), options: { replay: replayOf(() => ({ threw: { name: "RangeError", message: "Division by zero" } })) }, expected: ["RUNTIME_ERROR"] },
  effect: {
    source: RECORD, contracts: { f: { ensures: ["result === x"], effects: [{ root: "a", field: "v", mode: "read" }] } }, answers: all("verification_failure"),
    options: { replay: replayOf((input: { arguments: object[]; objects: object[] }) => ({ returned: input.arguments[1], heap: input.objects, accesses: [{ operation: "write", object: "o0", field: "v" }], agree: true })) },
    expected: ["EFFECT_VIOLATED"],
  },
  gaveUp: { answers: all("gave_up"), expected: ["SOLVER_UNKNOWN"], older: ["OBLIGATION_REJECTED"] },
  gaveUpAndViolated: { answers: all("gave_up"), contracts: { f: { ensures: ["result > 0n"] } }, options: { replay: returns("0") }, expected: ["POSTCONDITION_VIOLATED"] },
  late: { answers: all("timeout"), expected: ["TIMEOUT"] },
  memory: { answers: all("out_of_memory"), expected: ["OUT_OF_MEMORY"] },
  crashed: { answers: all("internal_error"), expected: ["RUNNER_FAILED"] },
  stray: { answers: all("stray"), expected: ["RESULT_INCONSISTENT"] },
  vacuous: { contracts: { f: { requires: ["x > 0n && x < 0n"] } }, answers: { precondition: "success" }, expected: ["VACUOUS_CONTRACT"] },
  unknownInput: { contracts: { f: { requires: ["x * x === 2n"] } }, answers: { precondition: "timeout" }, expected: ["PRECONDITION_INHABITATION_UNKNOWN"] },
  syntax: { bodies: { f: "const y = [...[x]]; return x;" }, expected: ["UNSUPPORTED_SYNTAX"] },
  type: { source: "export function f(x: symbol): symbol {\n  return x;\n}\n", expected: ["UNSUPPORTED_TYPE"] },
  noReturn: { bodies: { f: "while (true) { x = x + 1n; }" }, expected: ["MISSING_RETURN"] },
  calls: { bodies: CALL, expected: ["PROVED", "PROVED"] },
  calleeRefused: { bodies: CALL, answers: only("g", "verification_failure"), expected: ["CALLEE_NOT_PROVED", "OBLIGATION_REJECTED"] },
  calleeLate: { bodies: CALL, answers: only("g", "timeout"), expected: ["CALLEE_INCONCLUSIVE", "TIMEOUT"] },
  calleeFailed: { bodies: CALL, answers: only("g", "internal_error"), expected: ["CALLEE_FAILED", "RUNNER_FAILED"] },
  unlisted: { source: "export function f(x: bigint): bigint {\n  return g(x);\n}\nexport function g(x: bigint): bigint {\n  return x;\n}\n", bodies: { f: "" }, expected: ["UNSUPPORTED_CALL"] },
  badCallee: { bodies: CALL, contracts: { g: { requires: ["x > 0"] } }, expected: ["INVALID_CALLEE", "INVALID_CONTRACT"] },
  noInvariant: { bodies: { f: `${LOOP} return x;` }, expected: ["MISSING_INVARIANT"] },
  falseInvariant: { bodies: { f: `${LOOP} return x;` }, contracts: { f: loop(["x > 0n"]) }, answers: all("verification_failure"), expected: ["INVARIANT_FALSE"] },
  loop: { bodies: { f: `${LOOP} return x;` }, contracts: { f: loop(["x <= 0n || x > 0n"]) }, expected: ["PROVED"] },
  falseCall: { bodies: { f: "return g(0n);", g: "return x;" }, contracts: { g: { requires: ["x > 0n"] } }, answers: only("f", "verification_failure"), expected: ["CALL_PRECONDITION_FALSE", "PROVED"] },
  typeError: { bodies: { f: "const y: bigint = 1; return x;" }, expected: ["TYPE_ERROR"] },
  contract: { contracts: { f: { ensures: ["result >="] } }, expected: ["INVALID_CONTRACT"] },
  outOfBounds: {
    source: "export function f(a: bigint[], x: bigint): bigint {\n  const y = a[0]!;\n  return x;\n}\n",
    contracts: { f: { ensures: ["result === x"], effects: [{ root: "a", elements: true, mode: "read" }] } },
    answers: all("outside"), expected: ["INDEX_NOT_IN_BOUNDS"],
  },
  unreadClause: {
    source: "export function f(a: bigint[], x: bigint): bigint {\n  return x;\n}\n",
    contracts: { f: { ensures: ["a[0] > 0n || result === x"], effects: [{ root: "a", elements: true, mode: "read" }] } },
    answers: all("unread"), expected: ["CONTRACT_NOT_WELL_DEFINED"],
  },
  // A write and an update: the obligations of the receipt are those that the statements need.
  arrayWritten: {
    source: "export function f(a: bigint[], x: bigint): bigint {\n  a[0] = x;\n  a[1]! += 1n;\n  return x;\n}\n",
    contracts: { f: { requires: ["a.length > 1"], ensures: ["result === x"], effects: [{ root: "a", elements: true, mode: "write" }] } },
    expected: ["PROVED"],
    older: null,
  },
  // A literal, also in a loop: a new array needs no effect, and the loop has its own lines.
  arrayMade: {
    source: "export function f(x: bigint): bigint {\n  const c = [x, 2n];\n  for (let i = 0; i < 2; i++) {\n    const d = [c[0]!];\n    d[0] = x;\n  }\n  return c[1]!;\n}\n",
    contracts: {
      f: (source: string) => {
        const loop = "for (let i = 0; i < 2; i++) {\n    const d = [c[0]!];\n    d[0] = x;\n  }";
        const startByte = source.indexOf(loop);
        return { ensures: ["result === 2n"], invariants: [{ loop: { startByte, endByte: startByte + loop.length }, clauses: ["i >= 0"] }] };
      },
    },
    expected: ["PROVED"],
    older: null,
  },
  // A read of an element beside a division, a narrowing and a loop counter: their obligations have one order.
  arrayDivided: {
    source: "export function f(a: bigint[], b: bigint, n: bigint | null): bigint {\n  if (n === null) return 0n;\n  return a[0]! / b + n;\n}\n",
    contracts: { f: { requires: ["a.length > 0", "b !== 0n", "a[0] / b === a[0] / b"], ensures: ["a.length > 0"], effects: [{ root: "a", elements: true, mode: "read" }] } },
    expected: ["PROVED"],
    older: null,
  },
  // The receipt holds the witness's array, the array after the call and the accesses.
  arrayViolated: {
    source: "export function f(a: bigint[], x: bigint): bigint {\n  return x;\n}\n",
    contracts: { f: { requires: ["a.length > 0"], ensures: ["result === a[0]"], effects: [{ root: "a", elements: true, mode: "read" }] } },
    answers: all("verification_failure"),
    options: { replay: replayOf((input: { arguments: object[]; objects: { id: string; elements: object[] }[] }) => ({
      returned: input.arguments[1], agree: true, accesses: [{ operation: "read", object: "o0", field: "length" }],
      heap: input.objects.map(({ id, elements }) => ({ id, length: elements.length, elements: Object.fromEntries(elements.entries()) })),
    })) },
    expected: ["POSTCONDITION_VIOLATED"],
    older: null,
  },
  // The accesses of the clauses count to the limit of those of the body.
  arrayAccesses: {
    source: `export function f(a: bigint[]): bigint {\n  let s = 0n;\n  ${"s = a[0]!; ".repeat(199)}\n  return s;\n}\n`,
    contracts: { f: { requires: ["a.length > 0 && a[0] === a[0]"], ensures: [], effects: [{ root: "a", elements: true, mode: "read" }] } },
    expected: ["INVALID_CONTRACT"],
    older: null,
  },
  noTarget: { bodies: { f: "return x;" }, contracts: { f: { symbol: "gone" } }, expected: ["TARGET_NOT_FOUND"] },
};

// The reasons of the receipt's schema that no case here ends with, and why.
const ELSEWHERE: Record<string, string> = {
  BUILTIN_MAY_CHANGE: "javascript.test.ts", CALL_MAY_BE_EARLY: "javascript.test.ts",
  UNSUPPORTED_PLATFORM: "another computer", UNSUPPORTED_COMPILER_VERSION: "another TypeScript",
  UNSUPPORTED_COMPILER_OPTIONS: "a run of verify.test.ts", INVALID_ARGUMENTS: "the command line", INVALID_PROJECT: "the project's configuration",
  INVALID_WITNESS_FILE: "verify.test.ts", PATH_NOT_ALLOWED: "verify.test.ts", SOURCE_CHANGED: "a change during the run",
  INPUT_TOO_LARGE: "the size limits", OUTPUT_EXISTS: "no receipt is written", INVALID_HOST_CONFIG: "verify.test.ts",
  INVALID_LOCK_FILE: "verify.test.ts", TOOL_MISSING: "verify.test.ts", TOOL_HASH_MISMATCH: "verify.test.ts",
  COMPILER_FAILED: "a compiler that ends", INTERNAL_ERROR: "a fault of Viper-TS", EVIDENCE_WRITE_FAILED: "no receipt is written",
  CONFINEMENT_FAILED: "a container that is not confined",
};

// Writes the project, runs verify and returns the reasons of the run and its targets.
async function run(name: string, given: Case, receiptVersion?: 2 | 3) {
  const dir = mkdtempSync(join(root, "p-"));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
    return at(path);
  };
  const bodies = given.bodies ?? { f: "return x;" };
  const source = given.source ?? Object.entries(bodies).map(([symbol, body]) =>
    `export function ${symbol}(x: bigint): bigint {\n  ${body}\n}\n`).join("");
  write("app/tsconfig.json", "{}");
  write("app/src/abs.ts", source);
  // An effect on elements stands only in a file of version 2.
  const elements = JSON.stringify(given.contracts ?? {}).includes('"elements"');
  write("app/contracts.json", JSON.stringify({ schemaVersion: elements ? 2 : 1, targets: Object.keys(bodies).map((symbol) => {
    const over = given.contracts?.[symbol];
    return { file: "src/abs.ts", symbol, requires: [], ensures: ["result === x"], effects: [], invariants: [],
      ...(typeof over === "function" ? over(source) : over) };
  }) }));
  if (given.witnesses) write("app/witnesses.json", JSON.stringify(given.witnesses));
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
  const tools = { lockPath: write("lock.json", JSON.stringify(lock)), configPath: write("config.json", JSON.stringify(host)), host: {} };
  const out = at("out/run");
  const { output } = await verify({
    ...tools, projectFile: at("app/tsconfig.json"), contracts: at("app/contracts.json"), out, timeoutMs: 60_000, workDir: at("work"),
    openCapabilities: ALL_CAPABILITIES, runner: standIn(given.answers ?? {}), ...given.options,
    ...(given.witnesses && { witnesses: at("app/witnesses.json") }), ...(receiptVersion && { receiptVersion }),
  });
  assert.ok(output.receipt !== null, `${name}: ${JSON.stringify(output)}`);
  const written: string[] = [];
  for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const relative = path.slice(out.length + 1);
    if (!entry.isFile() || !relative.endsWith(".json") || relative.startsWith("source/")) continue;
    const check = SCHEMAS[entry.name as keyof typeof SCHEMAS];
    assert.ok(check, `${name}: no schema is known for ${relative}`);
    assert.equal(check(JSON.parse(readFileSync(path, "utf8"))), null, `${name}, version ${receiptVersion ?? 4}: ${relative}`);
    written.push(entry.name);
  }
  // `report` reads version 2 and 3.
  const redacted = at("redacted.json");
  const reported = await report({ ...tools, bundle: out, out: redacted });
  assert.equal(reported.output.status, "WRITTEN", `${name}: ${JSON.stringify(reported.output)}`);
  assert.equal(checkRedacted(JSON.parse(readFileSync(redacted, "utf8"))), null, `${name}: the redacted report`);
  const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
  assert.equal(receipt.schemaVersion, receiptVersion ?? 4, name);
  const targets: { status: string; reasonCode: string | null }[] = receipt.scope === "targets" ? receipt.targets : [receipt];
  return { reasons: targets.map((one) => one.reasonCode ?? one.status), written };
}

test("every JSON file that runs and report write fits its schema", { timeout: 1_200_000 }, async () => {
  const seen = new Set<string>();
  const written = new Set<string>();
  for (const [name, given] of Object.entries(CASES)) {
    for (const version of [3, 2] as const) {
      const expected = version === 2 && given.older !== undefined ? given.older : given.expected;
      if (expected === null) continue;
      const got = await run(name, given, version === 2 ? 2 : undefined);
      assert.deepEqual(got.reasons, expected, `${name}, version ${version}`);
      got.reasons.forEach((reason) => seen.add(reason));
      got.written.forEach((file) => written.add(file));
    }
  }
  assert.deepEqual([...written].sort(), Object.keys(SCHEMAS).sort());
  // A new reason needs a case here, or a line that says why it has none.
  const receipt = JSON.parse(readFileSync(join(REPOSITORY, "schemas/receipt.schema.json"), "utf8"));
  const reasons = (receipt.definitions.outcome.anyOf as { properties: { reasonCode: { enum?: string[] } } }[])
    .flatMap((one) => one.properties.reasonCode.enum ?? []);
  assert.deepEqual(reasons.filter((reason) => !seen.has(reason) && !(reason in ELSEWHERE)), []);
});
