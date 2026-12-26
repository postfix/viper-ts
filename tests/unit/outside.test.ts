import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { stripNodes } from "../../src/silver/map.ts";
import type { RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import { readBundle } from "../../src/evidence/bundle.ts";
import { reproduce } from "../../src/reproduce.ts";
import { verify, type VerifyOptions } from "../../src/verify.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";
import { launcher } from "./launcher.ts";

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const ABS = "export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n";
const LIMIT = { timeout: 600_000 };

// A runner that answers as Silicon would, and rejects the postcondition of every program.
const runner = async (input: RunnerInput): Promise<RunnerRun> => {
  const program = stripNodes(readFileSync(input.programPath, "utf8"));
  const member = [...program.matchAll(/^(?:method|function) (\w+)/gm)].at(-1)![1]!;
  const errors = program.includes("assert false")
    ? [{ kind: "assert.failed", reason: "assertion.false", member, start: null, end: null, message: "" }]
    : program.split("\n").flatMap((line, n) => (line.startsWith("  ensures (") ? [{
      kind: "postcondition.violated", reason: "assertion.false", member, message: "",
      start: { line: n + 1, column: line.indexOf("(") + 2 }, end: { line: n + 1, column: line.length },
    }] : []));
  const options = ["--exhaleMode=1"];
  const outcome = "verification_failure" as const;
  const result = { schemaVersion: 1 as const, outcome, siliconVersion: "1", options, checkedMembers: [member], errors, elapsedMs: 1 };
  return {
    outcome, result, resultBytes: Buffer.from(JSON.stringify(result)), failure: null,
    start: { program: "<javaPath>", arguments: ["-jar", "<runnerJar>"], environment: {} },
    exitCode: 0, elapsedMs: 5, budget: Math.ceil(input.timeoutMs / 1000), options, log: Buffer.from("log"),
  };
};

// A container program that says that every input gave 0.
const ENGINE = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "--version") console.log("podman version 5.0.0");
if (args[0] === "run") {
  const request = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  if (request.export === "id") console.log(JSON.stringify({ index: 0, returned: request.inputs[0][0] }));
  else request.inputs.forEach((_, index) => console.log(JSON.stringify({ index, returned: { type: "bigint", value: "0" } })));
}
`;

const contract = (file: string, symbol: string, ensures: string[]) =>
  ({ file, symbol, requires: [], ensures, effects: [], invariants: [] });

// A project in app/ and an approved folder lib/ beside it, with stand-in tools.
function setup(t: TestContext, files: Record<string, string>, target = contract("src/abs.ts", "abs", ["result > 0n"])) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-outside-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content, { mode });
    return at(path);
  };
  const project = {
    "app/package.json": '{"type":"module"}', "app/tsconfig.json": '{"compilerOptions":{"module":"nodenext"}}',
    "lib/package.json": '{"type":"module"}', ...files,
  };
  for (const [path, content] of Object.entries(project)) write(path, content);
  write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets: [target] }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  write("jdk/lib/modules", "modules");
  const host = {
    schemaVersion: 1,
    javaPath: write("jdk/bin/java", "java"),
    runnerJarPath: write("runner.jar", "runner"),
    z3Path: write("z3", "z3"),
    confinePath: launcher(),
    containerPath: write("engine", ENGINE, 0o755),
    containerEngine: "podman",
    externalRoots: [at("lib")],
  };
  const real = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));
  const lockPath = write("lock.json", JSON.stringify({
    ...real,
    tools: {
      ...real.tools,
      java: { version: "21", sha256: sha256(`${sha256("java")} bin/java\n${sha256("modules")} lib/modules\n`) },
      runner: { version: "0.1.0", sha256: sha256("runner"), url: "https://example.invalid/r" },
      z3: { version: "4.13.3", sha256: sha256("z3"), url: "https://example.invalid/z3" },
    },
  }));
  mkdirSync(at("work"));
  const shared = {
    lockPath, host: {}, workDir: at("work"), configPath: write("config.json", JSON.stringify(host)),
    openCapabilities: ALL_CAPABILITIES, runner,
  };
  const options: VerifyOptions = {
    ...shared, projectFile: at("app/tsconfig.json"), contracts: at("app/contracts.json"), out: at("out"), timeoutMs: 60_000,
  };
  return { at, write, shared, options };
}

test("a run that replays a file of an approved folder outside the project gives a receipt that reproduces", LIMIT, async (t) => {
  const { options, shared } = setup(t, {
    "app/src/abs.ts": 'export { b } from "../../lib/b.js";\nexport { c } from "./c.js";\n' + ABS,
    "app/src/c.ts": "export function c(x: bigint): bigint {\n  return x;\n}\n",
    "lib/b.ts": "export function b(x: bigint): bigint {\n  return x;\n}\n",
  });
  const { output } = await verify(options);
  assert.deepEqual([output.status, output.reasonCode], ["VIOLATION", "POSTCONDITION_VIOLATED"], JSON.stringify(output));
  const [target] = (await readBundle(options.out)).receipt.targets;
  // The names that source/ has for the two files.
  assert.deepEqual(target!.replay!.executionIdentity!.files!.flatMap((file) => file.path ?? []).sort(), ["app/src/c.ts", "lib/b.ts"]);
  assert.deepEqual(await reproduce({ ...shared, bundle: options.out }), { output: { result: "match", differences: [] }, exitCode: 0 });
});

test("a refused option that a file outside the project sets has a message with its name and no span", LIMIT, async (t) => {
  const { options } = setup(t, {
    "app/tsconfig.json": '{"extends":"../lib/base.json"}', "app/src/abs.ts": ABS,
    "lib/base.json": '{"compilerOptions":{"strict":false}}',
  });
  const { output } = await verify(options);
  assert.equal(output.reasonCode, "UNSUPPORTED_COMPILER_OPTIONS", JSON.stringify(output));
  assert.deepEqual((await readBundle(options.out)).receipt.diagnostics, [
    { message: "../lib/base.json: tsconfig.json: strict must not be turned off", span: null },
  ]);
});

test("a call of a function outside the project is refused without advice that contracts.json cannot follow", LIMIT, async (t) => {
  const { options } = setup(t, {
    "app/src/abs.ts": 'import { b } from "../../lib/b.js";\nexport function abs(x: bigint): bigint {\n  return b(x);\n}\n',
    "lib/b.ts": "export function b(x: bigint): bigint {\n  return x;\n}\n",
  });
  const { output } = await verify(options);
  assert.equal(output.reasonCode, "UNSUPPORTED_CALL", JSON.stringify(output));
  const [target] = (await readBundle(options.out)).receipt.targets;
  assert.match(target!.diagnostics[0]!.message, /outside the project folder, and contracts\.json cannot name it/);
});
