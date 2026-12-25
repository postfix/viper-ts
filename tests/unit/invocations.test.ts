// invocations.json (evidence design "Invocation manifest", R-EVD-01).
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runRunner } from "../../src/backend/runner.ts";
import { invocationProblem, invocationsDiffer, withoutPaths, type InvocationFile } from "../../src/evidence/invocations.ts";

const hash = "a".repeat(64);
const file = (): InvocationFile => ({
  schemaVersion: 1, command: { name: "verify", timeoutMs: 1000, witnesses: false },
  runs: [
    { target: null, tool: "compiler", program: "<compiler>", arguments: ["--api"], environment: {} },
    {
      target: 0, tool: "runner", program: "<javaPath>", arguments: ["-jar", "<runnerJar>"], environment: {},
      config: { siliconOptions: ["--timeout=1", "--moreJoins=2"] }, inputSha256: hash, timeoutMs: 2000,
    },
    { target: 0, tool: "container", program: "<container program>", arguments: ["run"], environment: {}, inputSha256: hash },
  ],
});
const changed = (edit: (value: InvocationFile) => void) => {
  const value = file();
  edit(value);
  return value;
};
const differ = (edit: (value: InvocationFile) => void, replay = new Set<number>()) => invocationsDiffer(file(), changed(edit), replay);

test("a repeat does not compare the time limit, a container's environment or what its replay changes", () => {
  assert.equal(differ(() => {}), false);
  assert.equal(differ((v) => (v.command.timeoutMs = 9)), false);
  assert.equal(differ((v) => (v.runs[1]!.timeoutMs = 9)), false);
  assert.equal(differ((v) => (v.runs[1]!.config!.siliconOptions[0] = "--timeout=9")), false);
  assert.equal(differ((v) => (v.runs[2]!.environment = { HOME: "<HOME>" })), false);
  assert.equal(differ((v) => v.runs.pop(), new Set([0])), false);
});

test("every other change of a start is a difference", () => {
  for (const edit of [
    (v: InvocationFile) => (v.runs[0]!.arguments = []),
    (v: InvocationFile) => (v.runs[1]!.program = "<other>"),
    (v: InvocationFile) => v.runs[1]!.arguments.push("-Xmx1g"),
    (v: InvocationFile) => v.runs[1]!.config!.siliconOptions.pop(),
    (v: InvocationFile) => (v.runs[1]!.inputSha256 = "b".repeat(64)),
    (v: InvocationFile) => v.runs.splice(1, 1),
    (v: InvocationFile) => v.runs.pop(),
    (v: InvocationFile) => (v.command.witnesses = true),
  ]) assert.equal(differ(edit), true, String(edit));
});

test("each proof was given the program that is saved for it", () => {
  assert.equal(invocationProblem(file(), () => hash), null);
  assert.match(invocationProblem(file(), () => "b".repeat(64))!, /not the hash of program\.vpr/);
});

test("a path is a placeholder", () => {
  assert.deepEqual(["--api", "--cwd=/home/x/p", "/usr/bin/tsc"].map(withoutPaths), ["--api", "--cwd=<path>", "<path>"]);
});

// The list is that of the start: the same arguments, with a placeholder for each path.
test("the runner says what it was started with, without a path of this computer", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-invocations-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const java = join(dir, "java");
  writeFileSync(java, `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/given'\nexit 1\n`);
  chmodSync(java, 0o755);
  writeFileSync(join(dir, "program.vpr"), "");
  const { start } = await runRunner({
    javaPath: java, runnerJarPath: join(dir, "runner.jar"), z3Path: join(dir, "z3"), programPath: join(dir, "program.vpr"),
    workDir: dir, timeoutMs: 60_000,
  });
  const given = readFileSync(join(dir, "given"), "utf8").trimEnd().split("\n");
  assert.equal(start!.program, "<javaPath>");
  assert.deepEqual(start!.arguments, given.map((argument, i) => {
    const before = given[i - 1];
    if (before === "-jar") return "<runnerJar>";
    if (before === "--input") return "<program.vpr>";
    if (before === "--config" || before === "--output") return "<temporary folder>";
    return argument.replace(/^(-Djava\.io\.tmpdir=).*/, "$1<temporary folder>");
  }));
  assert.ok(start!.config!.siliconOptions.includes("--z3Exe=<z3Path>"));
  assert.doesNotMatch(JSON.stringify(start), new RegExp(dir));
});
