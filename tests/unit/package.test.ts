// What `npm pack` puts into the package. It reads dist/, which `npm run build` writes before the tests.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { HANG_MS } from "./helpers/hang.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("the package has the three files that replay runs in the container, the command and no corpus", { timeout: HANG_MS }, () => {
  const [packed] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" }));
  const files: string[] = packed.files.map(({ path }: { path: string }) => path);
  for (const name of ["dist/cli.js", "dist/evidence/harness.mjs", "dist/evidence/harness-worker.mjs", "dist/evidence/hooks.mjs"]) {
    assert.ok(files.includes(name), name);
  }
  assert.deepEqual(files.filter((path) => /^(corpus|tests|src|runner)\//.test(path)), []);
});

const temporary = (t: TestContext) => {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-package-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("the packed file has the launcher of the lock file, executable, with its two licences", { timeout: HANG_MS }, (t) => {
  const folder = temporary(t);
  execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", folder], { cwd: root, stdio: "ignore" });
  execFileSync("sh", ["-c", 'tar -xzpf "$1"/viper-ts-*.tgz -C "$1"', "sh", folder]);
  const prebuilt = join(folder, "package", "prebuilt", "linux-x64");
  const { tools } = JSON.parse(readFileSync(join(folder, "package", "toolchain.lock.json"), "utf8"));
  assert.equal(sha(join(prebuilt, "viper-confine")), tools.confine.sha256);
  assert.equal(statSync(join(prebuilt, "viper-confine")).mode & 0o111, 0o111);
  for (const name of ["musl-COPYRIGHT", "zig-LICENSE"]) assert.ok(statSync(join(prebuilt, name)).size > 0, name);
  assert.equal(execFileSync("git", ["ls-files", "prebuilt"], { cwd: root, encoding: "utf8" }), "");
});

// confine/package.sh in a folder of its own, with a build script that writes `built` as the launcher.
function packageScript(t: TestContext, built: string, zig: string | undefined) {
  const folder = temporary(t);
  mkdirSync(join(folder, "confine"));
  copyFileSync(join(root, "confine/package.sh"), join(folder, "confine/package.sh"));
  chmodSync(join(folder, "confine/package.sh"), 0o755);
  writeFileSync(join(folder, "confine/build.sh"), `#!/bin/sh\nprintf ${built} > "$2/viper-confine"\necho m > "$2/musl-COPYRIGHT"\necho z > "$2/zig-LICENSE"\n`, { mode: 0o755 });
  const sha256 = createHash("sha256").update("launcher").digest("hex");
  writeFileSync(join(folder, "toolchain.lock.json"), JSON.stringify({ tools: { confine: { sha256 } } }));
  const { VIPER_TS_ZIG: _, ...env } = process.env;
  const { status, stderr } = spawnSync(join(folder, "confine/package.sh"), { encoding: "utf8", env: { ...env, ...(zig !== undefined && { VIPER_TS_ZIG: zig }) } });
  return { status, stderr, launcher: join(folder, "prebuilt/linux-x64/viper-confine") };
}

test("the build step puts the launcher into prebuilt/ only with the hash of the lock file", { timeout: HANG_MS }, (t) => {
  const good = packageScript(t, "launcher", "zig");
  assert.equal(good.status, 0, good.stderr);
  assert.equal(statSync(good.launcher).mode & 0o777, 0o755);
  const other = packageScript(t, "changed", "zig");
  assert.notEqual(other.status, 0);
  assert.match(other.stderr, /toolchain\.lock\.json/);
  assert.equal(existsSync(other.launcher), false);
});

test("without a zig the build step says what is missing", { timeout: HANG_MS }, (t) => {
  const { status, stderr, launcher } = packageScript(t, "launcher", undefined);
  assert.notEqual(status, 0);
  assert.match(stderr, /VIPER_TS_ZIG.*zig 0\.17\.1.*doc\/toolchain\.md/);
  assert.equal(existsSync(launcher), false);
});

test("the build script of package.json builds the launcher", () => {
  const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.match(scripts.build, /^confine\/package\.sh && /);
});
