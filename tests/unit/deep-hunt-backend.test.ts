import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { probeRunner, runRunner } from "../../src/backend/runner.ts";
import { readMainProof } from "../../src/decision.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { waitFor } from "./helpers/wait.ts";

const LIMIT = { timeout: HANG_MS };
const USAGE = "java.lang.IllegalArgumentException: requirement failed: usage: --input <file.vpr>";

function tempDir(t: TestContext, prefix = "viper-ts-deep-hunt-backend-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    // Restore permissions on any locked subdirectories created by cleanup tests before removing.
    const unlock = (path: string) => {
      try { chmodSync(path, 0o755); } catch { /* ignore */ }
      try {
        for (const entry of readdirSync(path, { withFileTypes: true })) {
          if (entry.isDirectory()) unlock(join(path, entry.name));
        }
      } catch { /* ignore */ }
    };
    unlock(dir);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function nodeScript(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  return path;
}

const VALID_SUCCESS = {
  schemaVersion: 1,
  outcome: "success",
  siliconVersion: "1.1-SNAPSHOT",
  checkedMembers: ["good"],
  errors: [],
  elapsedMs: 5,
};

const VALID_FAILURE = {
  schemaVersion: 1,
  outcome: "verification_failure",
  siliconVersion: "1.1-SNAPSHOT",
  checkedMembers: ["bad"],
  errors: [{ kind: "postcondition.violated", reason: null, member: "bad", start: null, end: null, message: "m" }],
  elapsedMs: 7,
};

const WRITE_VALID = (payload: object) => `
const fs = require("node:fs");
const args = process.argv.slice(2);
const configPath = args[args.indexOf("--config") + 1];
const outputPath = args[args.indexOf("--output") + 1];
const sent = JSON.parse(fs.readFileSync(configPath, "utf8")).siliconOptions;
fs.writeFileSync(outputPath, JSON.stringify({ options: sent, ...${JSON.stringify(payload)} }));
`;

test("runner-src-main-scala-viperts-runner-p1-02: shutdown timeout after writing success stays timeout to preserve exit-code-0 proof invariant", LIMIT, async (t) => {
  const dir = tempDir(t);
  const work = mkdtempSync(join(dir, "work-"));
  const ready = join(dir, "ready");
  const javaPath = nodeScript(dir, "java-timeout-valid", `
${WRITE_VALID(VALID_SUCCESS)}
fs.writeFileSync(${JSON.stringify(ready)}, "ok");
setInterval(() => {}, 1000);
`);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = runRunner({
    javaPath,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: join(dir, "z3"),
    programPath: join(dir, "program.vpr"),
    workDir: work,
    timeoutMs: 1000,
  });
  await waitFor(() => existsSync(ready), "runner wrote result.json and entered shutdown hang", pending);
  // Process limit is input.timeoutMs + STOP_AFTER_MS (30_000).
  t.mock.timers.tick(31_000);
  const got = await pending;

  assert.equal(got.outcome, "timeout");
  assert.equal(got.result, null);
  assert.equal(got.exitCode, null);
  assert.deepEqual(readdirSync(work), []);
  // Feed into readMainProof: must stay clean timeout (replayDue), never RESULT_INCONSISTENT.
  const proof = readMainProof({ run: got, members: ["f"] }, []);
  assert.equal(proof.failure, null);
  assert.equal(proof.replayDue, true);
});

test("runner-src-main-scala-viperts-runner-p1-02: shutdown timeout after writing verification_failure keeps errors", LIMIT, async (t) => {
  const dir = tempDir(t);
  const work = mkdtempSync(join(dir, "work-"));
  const ready = join(dir, "ready");
  const javaPath = nodeScript(dir, "java-timeout-failure", `
${WRITE_VALID(VALID_FAILURE)}
fs.writeFileSync(${JSON.stringify(ready)}, "ok");
setInterval(() => {}, 1000);
`);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = runRunner({
    javaPath,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: join(dir, "z3"),
    programPath: join(dir, "program.vpr"),
    workDir: work,
    timeoutMs: 1000,
  });
  await waitFor(() => existsSync(ready), "runner wrote failure result.json", pending);
  t.mock.timers.tick(31_000);
  const got = await pending;

  assert.equal(got.outcome, "verification_failure");
  assert.deepEqual(got.result, { ...VALID_FAILURE, options: got.options });
  assert.equal(got.failure, null);
  assert.equal(got.exitCode, null);
});

test("runner-src-main-scala-viperts-runner-p1-02: timeout with partial or contradictory result still returns timeout", LIMIT, async (t) => {
  const dir = tempDir(t);
  const work = mkdtempSync(join(dir, "work-"));
  const readyPartial = join(dir, "ready-partial");
  const javaPartial = nodeScript(dir, "java-timeout-partial", `
const fs = require("node:fs");
const args = process.argv.slice(2);
const outputPath = args[args.indexOf("--output") + 1];
fs.writeFileSync(outputPath, '{"schemaVersion":1,');
fs.writeFileSync(${JSON.stringify(readyPartial)}, "ok");
setInterval(() => {}, 1000);
`);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p1 = runRunner({
    javaPath: javaPartial,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: join(dir, "z3"),
    programPath: join(dir, "program.vpr"),
    workDir: work,
    timeoutMs: 1000,
  });
  await waitFor(() => existsSync(readyPartial), "runner wrote partial result.json", p1);
  t.mock.timers.tick(31_000);
  const got1 = await p1;
  assert.equal(got1.outcome, "timeout");
  assert.equal(got1.result, null);
  assert.equal(got1.failure, "The runner was stopped at its time limit");

  const readyContradiction = join(dir, "ready-contradiction");
  const javaContradiction = nodeScript(dir, "java-timeout-contradiction", `
${WRITE_VALID({ ...VALID_SUCCESS, options: ["--exhaleMode=0"] })}
fs.writeFileSync(${JSON.stringify(readyContradiction)}, "ok");
setInterval(() => {}, 1000);
`);
  const p2 = runRunner({
    javaPath: javaContradiction,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: join(dir, "z3"),
    programPath: join(dir, "program.vpr"),
    workDir: work,
    timeoutMs: 1000,
  });
  await waitFor(() => existsSync(readyContradiction), "runner wrote contradictory result.json", p2);
  t.mock.timers.tick(31_000);
  const got2 = await p2;
  assert.equal(got2.outcome, "timeout");
  assert.equal(got2.result, null);
  assert.equal(got2.failure, "The runner was stopped at its time limit");
});

test("src-backend-p2-01: JVM OOM exit code 3 with empty or partial result.json is classified as out_of_memory", LIMIT, async (t) => {
  const dir = tempDir(t);
  const work = mkdtempSync(join(dir, "work-"));

  for (const [name, content] of [["empty", ""], ["truncated", '{"schemaVersion":1,"outcome":']] as const) {
    const javaPath = nodeScript(dir, `java-oom-${name}`, `
const fs = require("node:fs");
const args = process.argv.slice(2);
const outputPath = args[args.indexOf("--output") + 1];
fs.writeFileSync(outputPath, ${JSON.stringify(content)});
process.exit(3);
`);
    const got = await runRunner({
      javaPath,
      runnerJarPath: join(dir, "runner.jar"),
      z3Path: join(dir, "z3"),
      programPath: join(dir, "program.vpr"),
      workDir: work,
      timeoutMs: HANG_MS,
    });
    assert.equal(got.outcome, "out_of_memory", name);
    assert.equal(got.result, null, name);
    assert.equal(got.resultBytes?.toString(), content, name);
    assert.equal(got.exitCode, 3, name);
    assert.match(got.failure!, /The result file cannot be read/, name);
  }
});

test("src-backend-p1-01: probeRunner rejects Java or Z3 that exceeds the output limit", LIMIT, async (t) => {
  const dir = tempDir(t);
  const work = mkdtempSync(join(dir, "work-"));
  const goodJava = nodeScript(dir, "good-java", `
process.stderr.write(${JSON.stringify(USAGE + "\n")});
process.exit(1);
`);
  const goodZ3 = nodeScript(dir, "good-z3", `
process.stdout.write("Z3 version 4.13.3 - 64 bit\\n");
process.exit(0);
`);
  const loudJava = nodeScript(dir, "loud-java", `
const fs = require("node:fs");
fs.writeSync(2, ${JSON.stringify(USAGE + "\n")});
const chunk = Buffer.alloc(1024 * 1024, 0x61);
try {
  for (let i = 0; i < 17; i++) fs.writeSync(1, chunk);
} catch {}
process.exit(1);
`);
  const loudZ3 = nodeScript(dir, "loud-z3", `
const fs = require("node:fs");
const chunk = Buffer.alloc(1024 * 1024, 0x61);
try {
  for (let i = 0; i < 17; i++) fs.writeSync(1, chunk);
} catch {}
process.exit(0);
`);

  const javaProblem = await probeRunner({
    javaPath: loudJava,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: goodZ3,
    workDir: work,
    timeoutMs: HANG_MS,
  });
  assert.equal(javaProblem, "Java and the runner JAR do not start: wrote too much output");

  const z3Problem = await probeRunner({
    javaPath: goodJava,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: loudZ3,
    workDir: work,
    timeoutMs: HANG_MS,
  });
  assert.equal(z3Problem, "Z3 does not start: wrote too much output");
});

test("src-backend-p1-02: runRunner temp folder cleanup failure does not mask computed outcome", LIMIT, async (t) => {
  const dir = tempDir(t);
  const work = mkdtempSync(join(dir, "work-"));
  const javaPath = nodeScript(dir, "java-lock-cwd", `
${WRITE_VALID(VALID_SUCCESS)}
const path = require("node:path");
const locked = path.join(process.cwd(), "locked");
fs.mkdirSync(locked);
fs.writeFileSync(path.join(locked, "keep"), "x");
fs.chmodSync(locked, 0o555);
process.exit(0);
`);

  const stderrLines: string[] = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  t.mock.method(process.stderr, "write", ((chunk: string | Uint8Array) => {
    stderrLines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  t.after(() => { process.stderr.write = origWrite; });

  const got = await runRunner({
    javaPath,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: join(dir, "z3"),
    programPath: join(dir, "program.vpr"),
    workDir: work,
    timeoutMs: HANG_MS,
  });

  assert.equal(got.outcome, "success");
  assert.deepEqual(got.result, { ...VALID_SUCCESS, options: got.options });
  assert.equal(got.failure, null);
  assert.ok(stderrLines.some((line) => line.includes("was not removed:")), `expected stderr warning, got: ${stderrLines.join("")}`);
});

test("src-backend-p2-02: probeRunner temp folder cleanup failure does not mask probe outcome", LIMIT, async (t) => {
  const dir = tempDir(t);
  const work = mkdtempSync(join(dir, "work-"));
  const lockCwd = `
const fs = require("node:fs");
const path = require("node:path");
const locked = path.join(process.cwd(), "locked");
fs.mkdirSync(locked);
fs.writeFileSync(path.join(locked, "keep"), "x");
fs.chmodSync(locked, 0o555);
`;
  const goodJavaLocking = nodeScript(dir, "good-java-lock", `
${lockCwd}
process.stderr.write(${JSON.stringify(USAGE + "\n")});
process.exit(1);
`);
  const badJavaLocking = nodeScript(dir, "bad-java-lock", `
${lockCwd}
process.stderr.write("Error: Unable to access jarfile\\n");
process.exit(1);
`);
  const goodZ3 = nodeScript(dir, "good-z3", `
process.stdout.write("Z3 version 4.13.3 - 64 bit\\n");
process.exit(0);
`);

  const stderrLines: string[] = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  t.mock.method(process.stderr, "write", ((chunk: string | Uint8Array) => {
    stderrLines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  t.after(() => { process.stderr.write = origWrite; });

  const ok = await probeRunner({
    javaPath: goodJavaLocking,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: goodZ3,
    workDir: work,
    timeoutMs: HANG_MS,
  });
  assert.equal(ok, undefined);
  assert.ok(stderrLines.some((line) => line.includes("was not removed:")), `expected stderr warning, got: ${stderrLines.join("")}`);

  stderrLines.length = 0;
  const failed = await probeRunner({
    javaPath: badJavaLocking,
    runnerJarPath: join(dir, "runner.jar"),
    z3Path: goodZ3,
    workDir: work,
    timeoutMs: HANG_MS,
  });
  assert.equal(failed, "Java and the runner JAR do not start: exit code 1: Error: Unable to access jarfile");
  assert.ok(stderrLines.some((line) => line.includes("was not removed:")), `expected stderr warning, got: ${stderrLines.join("")}`);
});

test("review-r1-p0: shutdown-timeout recovered verification_failure (exitCode null) is accepted by readMainProof while success with exitCode null stays inconsistent", () => {
  const err = {
    kind: "postcondition.violated",
    reason: "assertion.false",
    member: "f",
    message: "Postcondition might not hold",
    start: { line: 10, column: 3 },
    end: { line: 10, column: 15 },
  };
  const validFailure = {
    schemaVersion: 1 as const,
    backend: "silicon" as const,
    siliconVersion: "1",
    options: [],
    outcome: "verification_failure" as const,
    checkedMembers: ["f"],
    errors: [err],
    elapsedMs: 12,
  };
  const recoveredFailureRun = {
    outcome: "verification_failure" as const,
    result: validFailure,
    resultBytes: Buffer.from(JSON.stringify(validFailure)),
    exitCode: null,
    log: Buffer.alloc(0),
    elapsedMs: 100,
    failure: null,
    command: ["java", "-jar", "runner.jar"],
    containment: "group" as const,
    budget: 1000,
    options: [],
  };
  const proof = readMainProof(
    { run: recoveredFailureRun, members: ["f"] },
    [{
      id: "postcondition:0",
      kind: "postcondition",
      clauseId: "ensures[0]",
      sourceSpan: { file: "contracts.json", startByte: 0, endByte: 5, startUtf16: 0, endUtf16: 5 },
      silverSpan: { startLine: 10, startColumn: 3, endLine: 10, endColumn: 15 },
      origin: "contract",
      sourceSha256: "a".repeat(64),
    }],
  );
  assert.equal(proof.failure, null);
  assert.equal(proof.obligations[0]?.state, "REJECTED");

  const validSuccess = { ...validFailure, outcome: "success" as const, errors: [] };
  const nullExitSuccessRun = { ...recoveredFailureRun, outcome: "success" as const, result: validSuccess };
  const badProof = readMainProof({ run: nullExitSuccessRun, members: ["f"] }, []);
  assert.equal(badProof.failure?.reasonCode, "RESULT_INCONSISTENT");
});
