import assert from "node:assert/strict";
import fs, { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { runRunner } from "../../src/backend/runner.ts";
import { emitProgram } from "../../src/silver/emit.ts";
import { lowerControl } from "../unit/fixtures/controlled.ts";
import { fixture, hostTools, script, temporaryFolder } from "./helpers/tools.ts";

const folder = temporaryFolder();
const work = temporaryFolder();

const run = (tools: { javaPath: string; runnerJarPath: string; z3Path: string }, program: string, timeoutMs = 120_000) =>
  runRunner({ ...tools, programPath: program, workDir: work, timeoutMs });

// A stand-in for Java: `body` sees the arguments as `args` and the path after --output as `output`.
const java = (name: string, body: string) => ({
  javaPath: script(folder, name, `const fs = require("node:fs"); const args = process.argv.slice(2);
const output = args[args.indexOf("--output") + 1];
${body}`),
  runnerJarPath: "/jar/viper-ts-runner.jar",
  z3Path: "/z3/bin/z3",
});

const answer = {
  schemaVersion: 1,
  outcome: "success",
  siliconVersion: "1.1-SNAPSHOT",
  checkedMembers: ["good"],
  errors: [] as unknown[],
  elapsedMs: 5,
};
// The stand-in writes `value` and, unless `value` has its own, the options from its configuration.
const writes = (value: object) => `{
const sent = JSON.parse(fs.readFileSync(args[args.indexOf("--config") + 1], "utf8")).siliconOptions;
fs.writeFileSync(output, JSON.stringify({ options: sent, ...${JSON.stringify(value)} }));
}`;
const failure = { ...answer, outcome: "verification_failure" };
const error = { kind: "postcondition.violated", reason: null, member: "good", start: null, end: null, message: "m" };

test("starts Java with the fixed flags and options and keeps its input open", async () => {
  const seen = join(folder, "seen.json");
  const tools = java("record", `let open = true; process.stdin.on("end", () => (open = false)).resume();
setTimeout(() => {
  const config = JSON.parse(fs.readFileSync(args[args.indexOf("--config") + 1], "utf8"));
  const javaTempExists = fs.existsSync(args[4].slice("-Djava.io.tmpdir=".length));
  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args, config, open, javaTempExists }));
  ${writes(answer)}
  console.log("to stdout"); console.error("to stderr");
  process.exit(0);
}, 200);`);
  const got = await run(tools, "/p/program.vpr", 1001);
  const { args, config, open, javaTempExists } = JSON.parse(readFileSync(seen, "utf8"));
  const [javaTemp, configPath, outputPath] = [args[4].slice("-Djava.io.tmpdir=".length), args[10], args[12]];
  assert.deepEqual(args, ["-Xss128m", "-Xmx4g", "-XX:+ExitOnOutOfMemoryError", "-XX:-UsePerfData",
    `-Djava.io.tmpdir=${javaTemp}`, "-jar", "/jar/viper-ts-runner.jar",
    "--input", "/p/program.vpr", "--config", configPath, "--output", outputPath]);
  const temp = config.siliconOptions[7].slice("--tempDirectory=".length);
  assert.deepEqual(config, { schemaVersion: 1, siliconOptions: ["--exhaleMode=1", "--moreJoins=2",
    "--numberOfParallelVerifiers=1", "--numberOfErrorsToReport=0", "--counterexample=variables", "--z3Exe=/z3/bin/z3",
    "--timeout=2", `--tempDirectory=${temp}`, "--proverArgs=-memory:4096", "--disableDefaultPlugins",
    "--reportReasonUnknown", "--proverConfigArgs=smt.relevancy=0"] });
  for (const path of [javaTemp, configPath, outputPath, temp]) assert.ok(path.startsWith(work + "/"), path);
  assert.equal(open, true);
  assert.equal(javaTempExists, true);
  assert.deepEqual(got.options, config.siliconOptions);
  assert.equal(got.budget, 2);
  assert.equal(got.outcome, "success");
  assert.deepEqual(got.result, { ...answer, options: got.options });
  assert.deepEqual(JSON.parse(got.resultBytes!.toString()), got.result);
  assert.equal(got.failure, null);
  assert.equal(got.exitCode, 0);
  assert.ok(got.elapsedMs > 0);
  assert.equal(got.log.toString(), "to stdout\nto stderr\n");
  assert.deepEqual(readdirSync(work), []);
});

const invalid = async (name: string, body: string, outcome: string, exitCode: number | null) => {
  const got = await run(java(name, body), "/p/program.vpr");
  assert.equal(got.outcome, outcome, name);
  assert.equal(got.result, null, name);
  assert.equal(typeof got.failure, "string", name);
  assert.equal(got.exitCode, exitCode, name);
  assert.deepEqual(readdirSync(work), [], name);
  return got;
};

test("a missing or invalid result file is an internal error", async () => {
  await invalid("no-file", "process.exit(1);", "internal_error", 1);
  await invalid("exit-0", "", "internal_error", 0);
  const garbage = await invalid("garbage", `fs.writeFileSync(output, "{");`, "internal_error", 0);
  assert.equal(garbage.resultBytes?.toString(), "{");
  await invalid("schema", writes({ ...answer, outcome: "proved" }), "internal_error", 0);
  await invalid("unknown-field", writes({ ...answer, extra: 1 }), "internal_error", 0);
  await invalid("too-large", `${writes(answer)} fs.appendFileSync(output, " ".repeat(64 * 1024 * 1024));`, "internal_error", 0);
});

test("a result that contradicts itself or names other options is invalid", async () => {
  await invalid("other-options", writes({ ...answer, options: ["--exhaleMode=0"] }), "internal_error", 0);
  await invalid("success-with-errors", writes({ ...answer, errors: [error] }), "internal_error", 0);
  await invalid("failure-without-errors", writes(failure), "internal_error", 0);
});

// The receipt refuses an empty name, so the result that has one must be refused first.
test("a result with an empty member name is invalid", async () => {
  const got = await run(java("empty-name", `${writes({ ...answer, outcome: "timeout", checkedMembers: [""] })}`), "/p/program.vpr");
  assert.deepEqual([got.outcome, got.result], ["internal_error", null]);
});

test("a runner that failed before it read the options may list none", async () => {
  const got = await run(java("no-options", writes({ ...answer, outcome: "internal_error", options: [] })), "/p/a.vpr");
  assert.equal(got.failure, null);
  assert.deepEqual(got.result?.options, []);
});

test("Java that runs out of memory without a result file is out_of_memory", async () => {
  await invalid("heap", "process.exit(3);", "out_of_memory", 3);
});

test("after exit code 3 a complete result counts and a partial one is out_of_memory", async () => {
  const body = `${writes({ ...failure, errors: [error] })} process.exit(3);`;
  const got = await run(java("heap-complete", body), "/p/program.vpr");
  assert.equal(got.outcome, "verification_failure");
  assert.deepEqual(got.result?.errors, [error]);
  assert.equal(got.exitCode, 3);
  await invalid("heap-partial", `fs.writeFileSync(output, '{"schemaVersion":1,'); process.exit(3);`, "out_of_memory", 3);
});

test("a result is not used when the runner crashed or wrote too much", async () => {
  await invalid("exit-1", `${writes(answer)} process.exit(1);`, "internal_error", 1);
  await invalid("killed", `${writes(answer)} process.kill(process.pid, "SIGKILL");`, "internal_error", null);
  const loud = `${writes(answer)} process.stdout.write(Buffer.alloc(17 * 1024 * 1024));`;
  const got = await invalid("output", loud, "internal_error", null);
  assert.equal(got.log.length, 16 * 1024 * 1024);
});

test("Java that cannot start is an internal error", async () => {
  const got = await run({ javaPath: join(folder, "none"), runnerJarPath: "/j", z3Path: "/z" }, "/p/program.vpr");
  assert.equal(got.outcome, "internal_error");
  assert.equal(got.exitCode, null);
  assert.match(got.failure!, /ENOENT/);
  assert.deepEqual(readdirSync(work), []);
});

// The failure goes into the receipt, which is made to be passed on.
test("why a runner gave no result names no folder", async () => {
  const none = await run(java("no-result", ""), "/p/program.vpr");
  assert.equal(none.failure, "The result file cannot be read: ENOENT");
  const garbage = await run(java("path-result", `fs.writeFileSync(output, "{ " + __filename);`), "/p/program.vpr");
  assert.equal(garbage.failure, "The result file cannot be read: it is not valid JSON");
  const absent = await run({ javaPath: join(folder, "none"), runnerJarPath: "/j", z3Path: "/z" }, "/p/program.vpr");
  assert.equal(absent.failure, "Java cannot be started (javaPath in the host configuration): ENOENT");
});

// Such as the /proc of another PID namespace, or no free file descriptor: the path to Java is not the cause.
test("a runner that fails for another reason than its start does not name javaPath", async (t) => {
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", ((path: string, encoding: "utf8") => {
    if (path === "/proc/self/status") throw Object.assign(new Error("none free"), { code: "EMFILE", syscall: "open" });
    return read(path, encoding);
  }) as typeof fs.readFileSync);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const got = await run(java("never", ""), "/p/program.vpr");
  assert.equal(got.outcome, "internal_error");
  assert.equal(got.failure, "The runner could not run: EMFILE");
});

test("a runner that reaches the process limit is stopped and keeps a valid result or gives timeout", async () => {
  const timedOut = await run(java("slow-no-result", `setInterval(() => {}, 1000);`), "/p/program.vpr", 1000);
  assert.equal(timedOut.outcome, "timeout");
  assert.equal(timedOut.result, null);
  assert.equal(timedOut.exitCode, null);
  assert.ok(timedOut.elapsedMs >= 31_000);
  assert.deepEqual(readdirSync(work), []);

  const finished = await run(java("slow-with-result", `${writes(answer)} setInterval(() => {}, 1000);`), "/p/program.vpr", 1000);
  assert.equal(finished.outcome, "success");
  assert.deepEqual(finished.result, { ...answer, options: finished.options });
  assert.equal(finished.failure, null);
  assert.equal(finished.exitCode, null);
  assert.ok(finished.elapsedMs >= 31_000);
  assert.deepEqual(readdirSync(work), []);
});

// From here on the real Java, runner and Z3. A proof can take long on a busy computer.
const real = (name: string, timeoutMs?: number, tools = hostTools()) => run(tools, fixture(name), timeoutMs);

test("a true program succeeds", async () => {
  const got = await real("ok.vpr");
  assert.equal(got.outcome, "success", got.log.toString());
  assert.equal(got.exitCode, 0);
  assert.deepEqual(got.result?.checkedMembers, ["good"]);
  assert.deepEqual(got.result?.errors, []);
  assert.deepEqual(got.result?.options, got.options);
});

test("a failed proof gives the error and its place", async () => {
  const got = await real("rejected.vpr");
  assert.equal(got.outcome, "verification_failure", got.log.toString());
  assert.deepEqual(got.result?.checkedMembers.toSorted(), ["bad", "good"]);
  const [error, ...others] = got.result!.errors;
  assert.deepEqual(others, []);
  assert.equal(error.kind, "postcondition.violated");
  assert.equal(error.member, "bad");
  assert.equal(error.start?.line, 11);
});

test("a failed proof gives counterexample values", async () => {
  const got = await real("counterexample.vpr");
  assert.equal(got.outcome, "verification_failure", got.log.toString());
  assert.equal(got.result?.errors[0].counterexample?.v0_x, "123456789");
});

// readCounterexample relies on this text (M3 design "Counterexamples"), so a new Silicon must not change it
// unseen: a reference is `$Ref!val!<n>`, one object has one text, and the values at entry are listed.
test("a counterexample names the references and the values at entry", async () => {
  const got = await real("references.vpr");
  assert.equal(got.outcome, "verification_failure", got.log.toString());
  const of = (member: string) => got.result!.errors.find((error) => error.member === member)!.counterexample!;
  const same = of("same");
  const distinct = of("distinct");
  for (const model of [same, distinct]) {
    for (const name of ["v0_a", "v1_b"]) assert.match(model[name]!, /^\$Ref!val!(0|[1-9][0-9]*)$/, JSON.stringify(model));
  }
  assert.equal(same.v0_a, same.v1_b);
  assert.notEqual(distinct.v0_a, distinct.v1_b);
  assert.deepEqual([same.s0_0, same.s1_0, distinct.s0_0, distinct.s1_0], ["123456789", "123456789", "123456789", "(- 5)"]);
});

// Every reason that Z3 gives for the claims in the Silicon tests of the runner, here through the result file.
test("an error names the reason that Z3 gave for its unknown answer", async () => {
  const got = await real("unknown-reasons.vpr");
  assert.equal(got.outcome, "verification_failure", got.log.toString());
  assert.deepEqual(Object.fromEntries(got.result!.errors.map((error) => [error.member, error.reasonUnknown])), {
    falsehood: "(incomplete quantifiers)",
    product: "(incomplete quantifiers)",
    cubes: "(incomplete (theory arithmetic))",
  });
});

for (const name of ["syntax-error.vpr", "type-error.vpr"]) {
  test(`${name} is an input error`, async () => {
    const got = await real(name);
    assert.equal(got.outcome, "input_error", got.log.toString());
    assert.equal(got.exitCode, 0);
    assert.ok(got.result!.errors.length > 0);
  });
}

test("16 if statements in a row are proved, and a false contract gives one error", async () => {
  const got = await real("branches-16.vpr", 300_000);
  assert.equal(got.outcome, "verification_failure", got.log.toString());
  assert.deepEqual(got.result?.checkedMembers.toSorted(), ["bad", "good"]);
  assert.deepEqual(got.result?.errors.map((error) => error.member), ["bad"]);
});

test("a missing Z3 is an internal error", async () => {
  const got = await real("ok.vpr", undefined, { ...hostTools(), z3Path: join(folder, "no-z3") });
  assert.equal(got.outcome, "internal_error", got.log.toString());
  // The runner itself reports it: a crash of the runner would leave no result.
  assert.equal(got.exitCode, 0);
  assert.deepEqual(got.result?.errors.map((error) => error.kind), ["external.tool.error"]);
  assert.match(got.result!.errors[0].message, /no-z3/);
});

// A stand-in for Z3 that starts the real one with other arguments or less input.
const z3 = (name: string, body: string) => ({
  ...hostTools(),
  z3Path: script(folder, name, `const { spawn } = require("node:child_process");
const real = ${JSON.stringify(hostTools().z3Path)};
const args = process.argv.slice(2);
const start = (more, input) => spawn(real, more, { stdio: [input, "inherit", "inherit"] })
  .on("exit", (code) => process.exit(code ?? 1));
${body}`),
});

test("Java has no file in the shared /tmp folder", async () => {
  // While Silicon waits for Z3, the stand-in looks at the Java process that started it.
  const seen = join(folder, "java-files.json");
  const looks = z3("z3-looks", `const fs = require("node:fs");
const java = "/proc/" + process.ppid;
if (!args.some((arg) => arg.includes("version"))) {
  const open = fs.readdirSync(java + "/fd").flatMap((fd) => {
    try { return [fs.readlinkSync(java + "/fd/" + fd)]; } catch { return []; }
  });
  const mapped = fs.readFileSync(java + "/maps", "utf8").split("\\n").map((line) => line.slice(line.indexOf("/")));
  const perf = "/tmp/hsperfdata_" + require("node:os").userInfo().username + "/" + process.ppid;
  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
    command: fs.readFileSync(java + "/cmdline", "utf8"),
    shared: [...open, ...mapped, ...(fs.existsSync(perf) ? [perf] : [])]
      .filter((path) => path.startsWith("/tmp/") && !path.startsWith(${JSON.stringify(work + "/")})),
  }));
}
start(args, "inherit");`);
  const got = await real("ok.vpr", undefined, looks);
  assert.equal(got.outcome, "success", got.log.toString());
  const { command, shared } = JSON.parse(readFileSync(seen, "utf8"));
  assert.match(command, /viper-ts-runner\.jar/);
  assert.deepEqual(shared, []);
});

test("a Z3 that reaches its memory limit gives out_of_memory", async () => {
  const limited = z3("z3-16mb", `start(args.map((arg) => arg.replace("-memory:4096", "-memory:16")), "inherit");`);
  const got = await real("ok.vpr", undefined, limited);
  assert.equal(got.outcome, "out_of_memory", got.log.toString());
});

test("a Z3 that never answers reaches the process limit", async () => {
  const got = await real("ok.vpr", 1000, z3("z3-silent", "setInterval(() => {}, 1000);"));
  assert.equal(got.outcome, "timeout", got.log.toString());
  assert.equal(got.result, null);
  assert.equal(got.exitCode, null);
});

test("a Z3 that stops answering reaches Silicon's own limit", async () => {
  // Silicon's startup ends with one check, so the second check is the first one of a proof.
  const stalls = z3("z3-stalls", `if (args.includes("-version") || args.includes("--version")) start(args, "inherit");
else {
  const child = start(args, "pipe");
  let checks = 0;
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.startsWith("(check-sat")) checks++;
    if (checks < 2) child.stdin.write(line + "\\n");
  }).on("close", () => child.stdin.end());
}`);
  const got = await real("ok.vpr", 20_000, stalls);
  assert.equal(got.outcome, "timeout", got.log.toString());
  assert.equal(got.exitCode, 0);
  assert.equal(got.result?.outcome, "timeout");
});

test("a method without a body is not checked, and an error inside a loop keeps the values at entry", async () => {
  const fns = await lowerControl(`interface Cell { value: bigint }
    export function one(): bigint { return 1n; }
    export function f(a: Cell): bigint { let i = 0n; while (i < 3n) { i = i + one(); a.value = i; } return i; }`,
  [{ symbol: "one", ensures: ["result === 1n"] }, { symbol: "f", effects: ["w a.value"], invariants: [["a.value === old(a.value)"]] }]);
  const { text } = emitProgram(fns[1]!);
  const programPath = join(work, "bodiless.vpr");
  writeFileSync(programPath, text);
  const got = await run(hostTools(), programPath);
  assert.equal(got.outcome, "verification_failure", got.log.toString() + text);
  assert.deepEqual(got.result?.checkedMembers, ["m_f"]);
  const model = got.result!.errors[0].counterexample!;
  assert.ok(model["v0_a"] !== undefined && model["s0_0"] !== undefined, JSON.stringify(model));
});
