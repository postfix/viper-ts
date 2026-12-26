// What the recorder of the qualification runs takes from the test runner.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { passedLinks } from "./helpers/qualification.ts";
import { unpassedInRun } from "./helpers/traceability.ts";
import { HANG_MS } from "./helpers/hang.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("the reporter gives the counts and the names of the tests that passed, failed and skipped", { timeout: HANG_MS }, () => {
  const args = ["--test", "--test-reporter=./tests/reporter.ts", "--test-reporter-destination=stdout", "tests/unit/fixtures/record/sample.ts"];
  // Without the first variable, a run inside a run does not report its own tests. The second one has
  // the reporters of tests/record.ts when it runs this test.
  const { NODE_TEST_CONTEXT: _, NODE_OPTIONS: __, ...env } = process.env;
  const run = spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    tests: 5, passed: 1, failed: 1, skipped: 1,
    passedTests: [{ file: "tests/unit/fixtures/record/sample.ts", test: "group passes" }],
    skippedTests: ["group skips"],
    // A test that is still to do shows nothing, whether it fails or not.
    failedTests: [{ file: "tests/unit/fixtures/record/sample.ts", test: "fails" }],
  });
});

test("a run checks only its linked tests and reports its missing test", () => {
  const links = [
    { file: "tests/unit/a.test.ts", test: "proves" },
    { file: "tests/backend/b.test.ts", test: "proves" },
  ];
  assert.deepEqual(unpassedInRun("unit", links, [], [], []), [links[0]]);
  assert.deepEqual(unpassedInRun("backend", links, [links[1]!], [], []), []);
});

test("a linked test counts only when it ran and passed", () => {
  const links = [
    { file: "tests/a.test.ts", test: "proves" },
    { file: "tests/a.test.ts", test: "rejects" },
    { file: "tests/a.test.ts", test: "equal-neighbor" },
    { file: "tests/b.test.ts", test: "proves" },
  ];
  const passed = [
    { file: "tests/a.test.ts", test: "group proves on bigint" },
    { file: "tests/a.test.ts", test: "rejects on bigint" },
    { file: "tests/a.test.ts", test: "not-equal-neighbor" },
  ];
  assert.deepEqual(passedLinks(links, passed, []), [links[0], links[1]]);
  // One of the tests behind a link was skipped.
  assert.deepEqual(passedLinks(links, passed, ["rejects on number"]), [links[0]]);
});

// Spec R-VIP-04: a trial with a stub backend cannot count as a proof gate.
test("tests/record.ts starts no run when the runner is not the pinned one", { timeout: HANG_MS }, (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-record-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, { mode });
    return join(dir, path);
  };
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  // Without the folder of the runner's build, which git lists as one entry.
  for (const file of files.filter((one) => !lstatSync(join(root, one)).isDirectory())) cpSync(join(root, file), join(dir, "copy", file));
  symlinkSync(join(root, "node_modules"), join(dir, "copy", "node_modules"));
  const hash = (content: string) => createHash("sha256").update(content).digest("hex");
  const config = {
    schemaVersion: 1,
    javaPath: write("jdk/bin/java", "java", 0o755),
    runnerJarPath: write("runner.jar", "stub"),
    z3Path: write("z3", "z3"),
  };
  write("jdk/lib/modules", "modules");
  write("config/viper-ts/config.json", JSON.stringify(config));
  // The lock of the copy pins the stand-in Java and Z3, and another runner than the stub.
  const lock = JSON.parse(readFileSync(join(root, "toolchain.lock.json"), "utf8"));
  lock.tools.java.sha256 = hash(`${hash("java")} bin/java\n${hash("modules")} lib/modules\n`);
  lock.tools.z3.sha256 = hash("z3");
  write("copy/toolchain.lock.json", JSON.stringify(lock));
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  for (const args of [["init", "-q"], ["add", "-A"], [...identity, "commit", "-qm", "copy"]]) {
    execFileSync("git", args, { cwd: join(dir, "copy") });
  }
  const { NODE_TEST_CONTEXT: _, NODE_OPTIONS: __, ...env } = process.env;
  const run = spawnSync(process.execPath, ["tests/record.ts", join(dir, "logs")], {
    cwd: join(dir, "copy"), env: { ...env, XDG_CONFIG_HOME: join(dir, "config"), VIPER_TS_ZIG: "zig" }, encoding: "utf8",
  });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /Tool runner: mismatch/);
  assert.deepEqual(readdirSync(join(dir, "logs")), []);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: join(dir, "copy"), encoding: "utf8" }), "");
});
