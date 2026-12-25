import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import { readBundle } from "../../src/evidence/bundle.ts";
import { reproduce } from "../../src/reproduce.ts";
import { verify, type VerifyOptions } from "../../src/verify.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// A runner that answers as Silicon would, and rejects the postcondition of every program.
const runner = async (input: RunnerInput): Promise<RunnerRun> => {
  const program = readFileSync(input.programPath, "utf8");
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

test("a run that replays a file of an approved folder outside the project gives a receipt that reproduces", { timeout: 600_000 }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-outside-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content, { mode });
    return at(path);
  };
  write("app/package.json", '{"type":"module"}');
  write("app/tsconfig.json", '{"compilerOptions":{"module":"nodenext"}}');
  write("app/src/abs.ts", 'export { b } from "../../lib/b.js";\nexport { c } from "./c.js";\n'
    + "export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n");
  write("app/src/c.ts", "export function c(x: bigint): bigint {\n  return x;\n}\n");
  write("lib/package.json", '{"type":"module"}');
  write("lib/b.ts", "export function b(x: bigint): bigint {\n  return x;\n}\n");
  write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets: [
    { file: "src/abs.ts", symbol: "abs", requires: [], ensures: ["result > 0n"], effects: [], invariants: [] },
  ] }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  write("jdk/lib/modules", "modules");
  const host = {
    schemaVersion: 1,
    javaPath: write("jdk/bin/java", "java"),
    runnerJarPath: write("runner.jar", "runner"),
    z3Path: write("z3", "z3"),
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

  const { output } = await verify(options);
  assert.deepEqual([output.status, output.reasonCode], ["VIOLATION", "POSTCONDITION_VIOLATED"], JSON.stringify(output));
  const [target] = (await readBundle(options.out)).receipt.targets;
  // The names that source/ has for the two files.
  assert.deepEqual(target!.replay!.executionIdentity!.files!.flatMap((file) => file.path ?? []).sort(), ["app/src/c.ts", "lib/b.ts"]);
  assert.deepEqual(await reproduce({ ...shared, bundle: options.out }), { output: { result: "match", differences: [] }, exitCode: 0 });
});
