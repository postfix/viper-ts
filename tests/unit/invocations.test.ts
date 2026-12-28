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
type Repeat = Parameters<typeof invocationsDiffer>[2];
const repeat = (more: Partial<Repeat> = {}): Repeat => ({ replayDiffers: new Set(), limited: new Set(), programDiffers: new Set(), unfinished: new Set(), mayCompile: [new Set(), new Set()], otherEngine: false, ...more });
const differ = (edit: (value: InvocationFile) => void, more?: Partial<Repeat>) => invocationsDiffer(file(), changed(edit), repeat(more));

test("a repeat does not compare the time limit, a container's environment or what its replay changes", () => {
  assert.equal(differ(() => {}), false);
  assert.equal(differ((v) => (v.command.timeoutMs = 9)), false);
  assert.equal(differ((v) => (v.runs[1]!.timeoutMs = 9)), false);
  assert.equal(differ((v) => (v.runs[1]!.config!.siliconOptions[0] = "--timeout=9")), false);
  assert.equal(differ((v) => (v.runs[2]!.environment = { HOME: "<HOME>" })), false);
  assert.equal(differ((v) => v.runs.pop(), { replayDiffers: new Set([0]) }), false);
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

const judged = (target: object = {}) =>
  ({ scope: "targets", targets: [{ status: "NOT_PROVED", replay: { status: "no_violation_found" }, ...target }] }) as never;

test("a file that a program wrote is accepted only with its start", () => {
  for (const [tool, name] of [["runner", "log.txt"], ["precondition", "precondition-log.txt"], ["container", "replay.json"]] as const) {
    const without = changed((v) => (v.runs = v.runs.filter((one) => one.tool !== tool)));
    // The file of this start, and what the proof that stays listed needs.
    const there = [name, ...(tool === "runner" ? [] : ["program.vpr", "log.txt"])];
    const only = (path: string) => (there.some((one) => path === `targets/0/${one}`) ? hash : undefined);
    // A replay that failed may leave no replay.json, so that only the rule of this test is at work.
    assert.equal(invocationProblem(without, judged({ replay: { status: "failed" } }), only), `targets/0 has ${name} and no ${tool} start`);
    assert.equal(invocationProblem(without, judged({ status: "TOOL_ERROR" }), only), null, name);
  }
});

test("a target with a backend needs the start of its runner, also without its log", () => {
  const without = changed((v) => (v.runs = v.runs.filter((one) => one.tool !== "runner")));
  assert.equal(invocationProblem(without, judged({ backend: {} }), () => undefined),
    "the container of target 0 has no replay.json");
  assert.equal(invocationProblem(without, judged({ backend: {}, replay: { status: "failed" } }), () => undefined),
    "targets/0 has a backend and no runner start");
  assert.equal(invocationProblem(without, judged({ backend: {}, status: "TOOL_ERROR", replay: undefined }), () => undefined), null);
});

test("a start is accepted only with what stands for it", () => {
  // The listed starts have no precondition and no probe program.
  const all = (path: string) => (/precondition|probe/.test(path) ? undefined : hash);
  assert.equal(invocationProblem(file(), judged(), all), null);
  const without = (name: string) => (path: string) => (path === `targets/0/${name}` ? undefined : all(path));
  assert.match(invocationProblem(file(), judged(), (path) => all(path) && "b".repeat(64))!, /not the hash of program\.vpr/);
  assert.match(invocationProblem(file(), judged(), without("log.txt"))!, /has not its program\.vpr and log\.txt/);
  assert.match(invocationProblem(file(), judged(), without("replay.json"))!, /has no replay\.json/);
  assert.equal(invocationProblem(file(), judged({ replay: { status: "failed" } }), without("replay.json")), null);
  assert.match(invocationProblem(file(), judged({ replay: { status: "not_needed" } }), all)!, /has no replay that would start it/);
  assert.equal(invocationProblem(file(), judged({ status: "TOOL_ERROR", replay: undefined }), () => undefined), null);
  const refused = (edit: (value: InvocationFile) => void, message: RegExp) =>
    assert.match(invocationProblem(changed(edit), judged(), all) ?? "accepted", message);
  refused((v) => (v.runs[1]!.program = "/bin/evil"), /another program/);
  refused((v) => v.runs.push(v.runs[1]!), /listed twice/);
  refused((v) => v.runs.push(v.runs[2]!), /listed twice/);
  refused((v) => delete v.runs[1]!.inputSha256, /not the hash/);
  refused((v) => (v.runs[1]!.target = null), /of no target/);
  refused((v) => (v.runs[0]!.target = 3), /of no target of the receipt/);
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

// The input of the container has the recorded witness first in a repeat, so it need not be that of the run.
test("the input of the container is not compared between two runs", () => {
  assert.equal(differ((v) => (v.runs[2]!.inputSha256 = "b".repeat(64))), false);
});

test("a time limit of one run leaves open which compiler and container starts there are", () => {
  const limited = { limited: new Set([0]) };
  const more = (v: InvocationFile) =>
    v.runs.push({ target: 0, tool: "compiler", program: "<compiler>", arguments: ["--api"], environment: {} });
  assert.equal(differ(more, limited), false);
  assert.equal(differ((v) => v.runs.pop(), limited), false);
  // A proof that one run did not make is not compared, and one that both made is.
  assert.equal(differ((v) => v.runs.splice(1, 1), limited), false);
  assert.equal(differ((v) => v.runs[1]!.arguments.push("-Xmx1g"), limited), true);
  assert.equal(differ(more), true);
});

test("another container engine leaves only the container out", () => {
  const other = { otherEngine: true };
  assert.equal(differ((v) => v.runs[2]!.arguments.push("--privileged"), other), false);
  assert.equal(differ((v) => v.runs.pop(), other), false);
  assert.equal(differ((v) => v.runs[0]!.arguments.push("--runExternalCode"), other), true);
  assert.equal(differ((v) => v.runs.push({ ...v.runs[0]!, target: 0 }), other), true);
});

// An input that Silicon found is not searched for again, so the precondition program of the run has no twin.
test("a precondition start that does not happen again is compared with the proof of the repeated run", () => {
  const searched = (edit: (value: InvocationFile) => void = () => {}) => {
    const recorded = changed((v) => v.runs.push({
      ...v.runs[1]!, tool: "precondition", arguments: ["-jar", "<runnerJar>", "<precondition.vpr>"], inputSha256: "c".repeat(64),
    }));
    recorded.runs[1]!.arguments = ["-jar", "<runnerJar>", "<program.vpr>"];
    const repeated = structuredClone(recorded);
    repeated.runs.pop();
    edit(recorded);
    return invocationsDiffer(recorded, repeated, repeat());
  };
  assert.equal(searched(), false);
  assert.equal(searched((v) => (v.runs.at(-1)!.program = "/bin/evil")), true);
  assert.equal(searched((v) => v.runs.at(-1)!.arguments.push("-Xmx1g")), true);
  assert.equal(searched((v) => (v.runs.at(-1)!.environment = { PATH: "/tmp" })), true);
  assert.equal(searched((v) => v.runs.at(-1)!.config!.siliconOptions.push("--x")), true);
});

test("where replay finished in neither run, only the container is left out", () => {
  const unfinished = { unfinished: new Set([0]) };
  assert.equal(differ((v) => v.runs.pop(), unfinished), false);
  assert.equal(differ((v) => v.runs.push({ ...v.runs[0]!, target: 0 }), unfinished), true);
});

test("where replay finished in neither run, a compiler start of one run needs a record that allows it", () => {
  const allowed = { unfinished: new Set([0]), mayCompile: [new Set([0]), new Set([0])] as const };
  const start = (v: InvocationFile) => ({ ...v.runs[0]!, target: 0 });
  assert.equal(differ((v) => v.runs.push(start(v)), allowed), false);
  // Each run answers for its own start: here it is the repeated one that has it.
  assert.equal(differ((v) => v.runs.push(start(v)), { ...allowed, mayCompile: [new Set([0]), new Set()] }), true);
  const recorded = changed((v) => v.runs.push(start(v)));
  assert.equal(invocationsDiffer(recorded, file(), repeat(allowed)), false);
  // A recorded start that the repeat does not make anywhere.
  recorded.runs.at(-1)!.arguments = ["--other"];
  assert.equal(invocationsDiffer(recorded, file(), repeat(allowed)), true);
  recorded.runs.at(-1)!.arguments = ["--api"];
  assert.equal(invocationsDiffer(recorded, file(), repeat({ ...allowed, mayCompile: [new Set(), new Set([0])] })), true);
});

// A bundle whose files agree has the hash of its saved program here, so another program changes both.
test("the input of a proof whose program differs is not reported a second time", () => {
  const program = { programDiffers: new Set([0]) };
  assert.equal(differ((v) => (v.runs[1]!.inputSha256 = "b".repeat(64)), program), false);
  assert.equal(differ((v) => v.runs[1]!.arguments.push("-Xmx1g"), program), true);
  assert.equal(differ((v) => v.runs.splice(1, 1), program), true);
});
