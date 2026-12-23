// .github/install-tools.sh with stand-ins for the download and unpack programs: the runner JAR
// that it installs is the one that was built, and only when it has the hash in the lock file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../.github/install-tools.sh", import.meta.url));
const sha = (content: string) => createHash("sha256").update(content).digest("hex");

function install(t: TestContext, built: string | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-install-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, { mode });
  };
  // Every download gives the bytes "x". The address of the runner cannot be downloaded.
  write("bin/curl", '#!/bin/sh\ncase "$4" in *not-published) exit 22;; esac\nprintf x > "$3"\n', 0o755);
  write("bin/tar", "#!/bin/sh\n", 0o755);
  write("bin/unzip", '#!/bin/sh\nmkdir -p "$4/z3-1-x64-glibc-1/bin"\nprintf x > "$4/z3-1-x64-glibc-1/bin/z3"\n', 0o755);
  write("workspace/toolchain.lock.json", JSON.stringify({ tools: {
    z3: { sha256: sha("x"), url: "https://localhost/z3" },
    runner: { sha256: sha("built"), url: "https://localhost/not-published" },
  } }));
  if (built !== undefined) write("workspace/runner/target/scala-2.13/viper-ts-runner.jar", built);
  mkdirSync(join(dir, "temp"));
  const { status, stderr } = spawnSync("bash", [SCRIPT], { encoding: "utf8", env: {
    PATH: `${join(dir, "bin")}:${process.env.PATH}`, GITHUB_WORKSPACE: join(dir, "workspace"),
    RUNNER_TEMP: join(dir, "temp"), XDG_CONFIG_HOME: join(dir, "config"),
    JDK_URL: "https://localhost/jdk", JDK_SHA256: sha("x"), Z3_ZIP_SHA256: sha("x"),
  } });
  return { status, stderr, config: join(dir, "config/viper-ts/config.json") };
}

test("install-tools installs the runner JAR that was built", (t) => {
  const { status, stderr, config } = install(t, "built");
  assert.equal(status, 0, stderr);
  assert.equal(readFileSync(JSON.parse(readFileSync(config, "utf8")).runnerJarPath, "utf8"), "built");
});

test("install-tools fails when the runner JAR is missing or has other bytes", (t) => {
  for (const built of [undefined, "changed"]) {
    const { status, config } = install(t, built);
    assert.notEqual(status, 0, String(built));
    assert.equal(existsSync(config), false, String(built));
  }
});

// The step of ci.yml that pins the built JAR, run on a copy of a lock file.
function addHash(t: TestContext, lock: object) {
  const workflow = readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8");
  const step = /- name: Add the hash of the built JAR to the lock file\n +run: \|\n((?: {10}.*\n)+)/.exec(workflow);
  assert.ok(step, "ci.yml has no such step");
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-lock-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "runner/target/scala-2.13"), { recursive: true });
  writeFileSync(join(dir, "runner/target/scala-2.13/viper-ts-runner.jar"), "built");
  writeFileSync(join(dir, "toolchain.lock.json"), JSON.stringify(lock));
  // The options that GitHub gives a `run` step.
  const { status, stderr } = spawnSync("bash", ["-e", "-c", step[1]!], {
    cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: dir },
  });
  return { status, stderr, lock: JSON.parse(readFileSync(join(dir, "toolchain.lock.json"), "utf8")) };
}

test("ci.yml adds the hash of the built JAR to a lock file without a runner entry", (t) => {
  const { status, stderr, lock } = addHash(t, { tools: {} });
  assert.equal(status, 0, stderr);
  assert.equal(lock.tools.runner.sha256, sha("built"));
});

test("ci.yml fails when the committed lock file already has a runner entry", (t) => {
  const committed = { tools: { runner: { version: "1", sha256: sha("published"), url: "https://localhost/jar" } } };
  const { status, stderr, lock } = addHash(t, committed);
  assert.notEqual(status, 0);
  assert.match(stderr, /already has a runner entry/);
  assert.deepEqual(lock, committed);
});
