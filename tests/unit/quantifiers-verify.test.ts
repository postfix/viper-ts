// Whole runs of targets with a quantifier. Until a quantifier is lowered to Viper such a target ends
// UNSUPPORTED; what a run says beside the proof is tested with a stand-in for that lowering, for the runner and
// for the container program (doc/viper-ts-quantifiers-design.md, "Replay and witnesses").
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RunnerError, RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import type { Clause, Expression, FunctionIr } from "../../src/lower/ir.ts";
import { quantifiedClause } from "../../src/lower/quantifiers.ts";
import { emitPrecondition, emitProgram } from "../../src/silver/emit.ts";
import { stripNodes } from "../../src/silver/map.ts";
import type { VerifyOptions } from "../../src/verify.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";
import { launcher } from "./launcher.ts";

const { verify } = await import("../../src/verify.ts");
const { readBundle } = await import("../../src/evidence/bundle.ts");

const LIMIT = { timeout: 600_000 };
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const root = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-quantified-")));
after(() => rmSync(root, { recursive: true, force: true }));

const NOT_LOWERED = "forall and exists are not lowered to Viper in this version, so nothing about this target is proved";
const EMPTY = "the entry witness makes each quantified precondition empty";

// The lowering that does not exist: each clause with a quantifier is written as one that says nothing about it, a
// `requires` as true and another clause as false.
function standInEmit(ran: { programs: number; members: string[] }): NonNullable<VerifyOptions["emit"]> {
  const quantified = (e: Expression): boolean =>
    e.kind === "quantifier" || (e.kind === "binary" && (quantified(e.left) || quantified(e.right)));
  const plain = (holds: boolean) => (clause: Clause): Clause => {
    if (!quantified(clause.expression)) return clause;
    const { span } = clause.expression;
    const one = (value: bigint): Expression => ({ kind: "literal", type: "bigint", value, span });
    const expression: Expression = { kind: "binary", operator: "===", left: one(1n), right: one(holds ? 1n : 2n), type: "boolean", span };
    return { ...clause, expression };
  };
  const without = (fn: FunctionIr): FunctionIr =>
    ({ ...fn, requires: fn.requires.map(plain(true)), ensures: fn.ensures.map(plain(false)) });
  return {
    program: (fn) => {
      ran.programs += 1;
      const made = emitProgram(without(fn));
      ran.members.splice(0, ran.members.length, ...made.members);
      return made;
    },
    precondition: (fn) => emitPrecondition(without(fn)),
  };
}

// Says of each program what Silicon would: each `ensures (1 == 2)` of the checked method is false.
function standInRunner(ran: { runs: number }, members: readonly string[]) {
  return async (input: RunnerInput): Promise<RunnerRun> => {
    ran.runs += 1;
    const program = stripNodes(readFileSync(input.programPath, "utf8"));
    const member = members.at(-1)!;
    const errors: RunnerError[] = program.split("\n").flatMap((line, n) => (line.startsWith("  ensures (1 == 2)") ? [{
      kind: "postcondition.violated", reason: "assertion.false", member, message: "",
      start: { line: n + 1, column: line.indexOf("(") + 2 }, end: { line: n + 1, column: line.length },
    }] : []));
    const outcome = errors.length > 0 ? "verification_failure" as const : "success" as const;
    const options = ["--exhaleMode=1"];
    const result = { schemaVersion: 1 as const, outcome, siliconVersion: "1", options, checkedMembers: [...members], errors, elapsedMs: 1 };
    return {
      outcome, result, resultBytes: Buffer.from(JSON.stringify(result)), failure: null,
      start: { program: "<javaPath>", arguments: ["-jar", "<runnerJar>", "--input", `<${basename(input.programPath)}>`], environment: {} },
      exitCode: 0, elapsedMs: 5, budget: Math.ceil(input.timeoutMs / 1000), options, log: Buffer.from("log"),
    };
  };
}

// A container program that runs the harness of the work folder with this process's Node, as this test's own
// compiled function needs no confinement.
const ENGINE = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "--version") console.log("podman version 5.0.0");
if (args[0] === "run") {
  const folder = args.find((one) => one.startsWith("--mount=")).match(/src=([^,]+)/)[1];
  const input = require("node:fs").readFileSync(0);
  // The test run of replay: answered as a confined container would.
  const request = JSON.parse(input);
  if (request.export === "id") return console.log(JSON.stringify({ index: 0, returned: request.inputs[0][0] }));
  require("node:child_process").spawnSync(process.execPath, [folder + "/harness.mjs"], { input, stdio: ["pipe", "inherit", "inherit"] });
}
`;

/** A run of the targets of `source`, each with its `requires` and `ensures`. */
async function run(
  source: string, targets: Record<string, { requires: string[]; ensures: string[] }>,
  { members, ...more }: Partial<VerifyOptions> & { members?: string[] },
) {
  const dir = mkdtempSync(join(root, "p-"));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
    return at(path);
  };
  write("app/tsconfig.json", "{}");
  write("app/src/a.ts", source);
  write("app/contracts.json", JSON.stringify({ schemaVersion: 2, targets: Object.entries(targets).map(([symbol, clauses]) =>
    ({ file: "src/a.ts", symbol, ...clauses, effects: [{ root: "a", elements: true, mode: "read" }], invariants: [] })) }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  const host = { schemaVersion: 1, javaPath: write("jdk/bin/java", "java"), runnerJarPath: write("runner.jar", "runner"), z3Path: write("z3", "z3"), confinePath: launcher(),
    containerPath: write("engine", ENGINE), containerEngine: "podman" };
  chmodSync(at("engine"), 0o755);
  write("jdk/lib/modules", "modules");
  const real = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));
  const lock = { ...real, tools: { ...real.tools,
    java: { version: "21", sha256: h(`${h("java")} bin/java\n${h("modules")} lib/modules\n`) },
    runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
    z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
  } };
  mkdirSync(at("work"));
  const ran = { runs: 0 };
  const { output } = await verify({
    projectFile: at("app/tsconfig.json"), contracts: at("app/contracts.json"), timeoutMs: 60_000, out: at("out"),
    lockPath: write("lock.json", JSON.stringify(lock)), configPath: write("config.json", JSON.stringify(host)),
    host: {}, workDir: at("work"), openCapabilities: ALL_CAPABILITIES, runner: standInRunner(ran, members ?? []), ...more,
  });
  assert.ok(output.receipt !== null, JSON.stringify(output));
  const { receipt } = await readBundle(at("out"));
  assert.ok(receipt.targets.length > 0, JSON.stringify(receipt.diagnostics));
  return { targets: receipt.targets, ran };
}

const SOURCE = "export function f(a: bigint[]): bigint {\n  return 0n;\n}\n";
const ALL_POSITIVE = "forall(i, 0, a.length, a[i] > 0n)";

test("a target with a quantifier ends UNSUPPORTED until the lowering is there, and so does its caller", LIMIT, async () => {
  const source = `${SOURCE}export function g(a: bigint[]): bigint {\n  return f(a);\n}\n`;
  const { targets, ran } = await run(source, {
    f: { requires: [], ensures: ["a.length >= 0", ALL_POSITIVE] },
    g: { requires: [], ensures: ["result === 0n"] },
  }, {});
  assert.deepEqual(targets.map(({ status, reasonCode }) => [status, reasonCode]),
    [["UNSUPPORTED", "UNSUPPORTED_SYNTAX"], ["UNSUPPORTED", "UNSUPPORTED_SYNTAX"]], JSON.stringify(targets));
  const [f, g] = targets;
  // The header of the callee in the caller's program would hold the clause.
  assert.deepEqual(g!.diagnostics.map(({ message }) => message), [NOT_LOWERED]);
  assert.deepEqual(f!.diagnostics.map(({ message }) => message), [NOT_LOWERED]);
  // The span is that of the clause with the quantifier.
  assert.notEqual(f!.diagnostics[0]!.span, null);
  assert.equal(ran.runs, 0);
});

test("a violation of a quantified clause names its first failing key, and empty preconditions are told", LIMIT, async () => {
  const emitted = { programs: 0, members: [] as string[] };
  const { targets } = await run(SOURCE, {
    f: { requires: [ALL_POSITIVE], ensures: ["forall(i, 0, a.length, a[i] > 1n)"] },
  }, { emit: standInEmit(emitted), members: emitted.members });
  const [f] = targets;
  assert.deepEqual([f!.status, f!.reasonCode], ["VIOLATION", "POSTCONDITION_VIOLATED"], JSON.stringify(f));
  assert.deepEqual(f!.diagnostics.map(({ message }) => message), [EMPTY, "ensures[0] is false for i = 0"]);
  assert.equal(f!.diagnostics[0]!.span, null);
  assert.notEqual(f!.diagnostics[1]!.span, null);
  assert.equal(emitted.programs, 1);
});

test("no note where the witness gives a quantified precondition a key", LIMIT, async () => {
  const emitted = { programs: 0, members: [] as string[] };
  const { targets } = await run(SOURCE, {
    f: { requires: ["a.length === 1", ALL_POSITIVE], ensures: ["a.length === 1"] },
  }, { emit: standInEmit(emitted), members: emitted.members });
  const [f] = targets;
  assert.equal(f!.status, "PROVED", JSON.stringify(f));
  assert.deepEqual(f!.diagnostics, []);
});

test("a shared callee's quantified clause is inspected once", () => {
  const span = { file: "src/a.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
  const quantified: Clause = {
    id: "ensures[0]", span,
    expression: { kind: "quantifier", type: "boolean", quantifier: "forall", ranges: [], body: { kind: "literal", type: "boolean", value: true, span }, span },
  };
  const reads: number[] = [];
  const layer = (depth: number): FunctionIr => {
    const child = depth === 0 ? undefined : layer(depth - 1);
    const fn = {
      requires: [], ensures: depth === 0 ? [quantified] : [], body: [],
      callees: child === undefined ? [] : [{ fn: child }, { fn: child }],
    } as unknown as FunctionIr;
    const index = reads.length;
    reads.push(0);
    return new Proxy(fn, { get(target, key, receiver) {
      if (key === "callees") reads[index]!++;
      return Reflect.get(target, key, receiver);
    } });
  };
  const fn = layer(14);
  assert.equal(quantifiedClause(fn), quantified);
  assert.deepEqual(reads, [0, ...Array(14).fill(1)]);
});

test("negative shared-call DAGs are visited once at 22, 24, and 50 layers", () => {
  for (const depth of [22, 24, 50]) {
    const reads = Array<number>(depth + 1).fill(0);
    let visits = 0;
    const layer = (currentDepth: number): FunctionIr => {
      const child = currentDepth === 0 ? undefined : layer(currentDepth - 1);
      const fn = {
        requires: [], ensures: [], body: [],
        callees: child === undefined ? [] : [{ fn: child }, { fn: child }],
      } as unknown as FunctionIr;
      return new Proxy(fn, { get(target, key, receiver) {
        if (key === "callees") {
          reads[currentDepth]!++;
          if (++visits > depth + 1) throw new Error(`quantifier lookup exceeded ${depth + 1} visits`);
        }
        return Reflect.get(target, key, receiver);
      } });
    };

    assert.equal(quantifiedClause(layer(depth)), undefined);
    assert.deepEqual(reads, Array<number>(depth + 1).fill(1));
  }
});
