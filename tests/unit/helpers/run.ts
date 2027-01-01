// A project with stand-in tools, for tests that run `verify` or `analyze` without Java and Z3.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Outcome, RunnerError, RunnerInput, RunnerRun } from "../../../src/backend/runner.ts";
import { readBundle } from "../../../src/evidence/bundle.ts";
import { loadSchema } from "../../../src/json.ts";
import { stripNodes } from "../../../src/silver/map.ts";
import { verify, type VerifyOptions } from "../../../src/verify.ts";
import { launcher } from "../launcher.ts";
import { ENGINE } from "./engine.ts";
import { ALL_CAPABILITIES } from "./gates.ts";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
const validate = loadSchema("command-output");
export const h = (text: string) => createHash("sha256").update(text).digest("hex");
const realLock = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));

export interface Target { file?: string; symbol?: string; requires?: string[]; ensures?: string[]; effects?: object[]; invariants?: object[] }
const contractOf = ({ file = "src/f.ts", symbol = "f", requires = [], ensures = ["result >= 0n"], effects = [], invariants = [] }: Target) =>
  ({ file, symbol, requires, ensures, effects, invariants });

export function setup(t: TestContext, { files, targets = [{}] }: { files: Record<string, string>; targets?: Target[] }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-run-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content, { mode });
    return at(path);
  };
  for (const [path, content] of Object.entries({ "tsconfig.json": "{}", ...files })) write(`app/${path}`, content);
  write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets: targets.map(contractOf) }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  const host = {
    schemaVersion: 1,
    javaPath: write("jdk/bin/java", "java"),
    runnerJarPath: write("runner.jar", "runner"),
    z3Path: write("z3", "z3"),
    confinePath: launcher(),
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
  /** Adds a container program that runs the module on this computer. */
  const withEngine = () => {
    const config = JSON.parse(readFileSync(options.configPath!, "utf8"));
    writeFileSync(options.configPath!, JSON.stringify({ ...config, containerPath: write("engine", ENGINE, 0o755), containerEngine: "podman" }));
  };
  return { dir, at, write, options, withEngine };
}

export type Answer = { outcome?: Outcome; errors?: RunnerError[] };

// The blocks of semantics/ that a program has as a whole: their functions are no members of it.
const PRELUDES = readdirSync(join(REPOSITORY, "semantics")).filter((name) => name.endsWith(".vpr"))
  .map((name) => readFileSync(join(REPOSITORY, "semantics", name), "utf8"));

// The members that Silicon reports: no method without a body, which the header of a callee and the maker of an
// array are.
export function membersOf(program: string): string[] {
  const own = PRELUDES.reduce((text, prelude) => text.replace(prelude, ""), program);
  return [...own.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!).filter((name) => !/^(?:m\d+_|js_init_array_)/.test(name) && name !== "js_num_rem");
}

// A runner that answers as Silicon would: `decide` gives the errors of each program.
export function standIn(decide: (program: string, input: RunnerInput) => Answer = () => ({})) {
  return async (input: RunnerInput): Promise<RunnerRun> => {
    const program = stripNodes(readFileSync(input.programPath, "utf8"));
    const members = membersOf(program);
    const given = decide(program, input);
    const errors = given.errors ?? (program.includes("assert false") && given.outcome === undefined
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

// An error at each of the last `count` ensures lines of the method `member`, which are those of the contract,
// at the position that Silicon gives: without the outermost parentheses.
export function refuseEnsures(program: string, extra: Partial<RunnerError> = {}, count = 1, member = membersOf(program).at(-1)!): RunnerError[] {
  const lines = program.split("\n");
  const from = lines.findIndex((line) => line.startsWith(`method ${member}(`));
  const body = lines.findIndex((line, n) => n > from && line === "{");
  const own = lines.flatMap((line, n) => (n > from && n < body && line.startsWith("  ensures ") ? [n] : [])).slice(-count);
  return own.map((n) => {
    const line = lines[n]!;
    const inner = line.startsWith("  ensures (");
    return {
      kind: "postcondition.violated", reason: "assertion.false", member, message: "",
      start: { line: n + 1, column: inner ? 12 : 11 }, end: { line: n + 1, column: inner ? line.length : line.length + 1 }, ...extra,
    };
  });
}

// `verify`, with the checks that every result must pass: its output has the schema's form, and readBundle
// checks the receipt, every hash and that no file is left out.
export async function run(options: VerifyOptions) {
  const { output, exitCode } = await verify(options);
  assert.equal(validate(output), null, JSON.stringify(output));
  const bundle = output.receipt === null ? undefined : await readBundle(options.out);
  return { output, exitCode, bundle, receipt: bundle?.receipt };
}
