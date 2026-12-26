// What `npm pack` puts into the package. It reads dist/, which `npm run build` writes before the tests.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

// A copy of what the package is made of, so that packing it writes nothing into this checkout, and then
// `npm pack` there as a user runs it, with its scripts.
function pack(t: TestContext, zig: string | undefined) {
  const folder = temporary(t);
  const source = join(folder, "source");
  for (const name of ["package.json", "toolchain.lock.json", "NOTICE", "LICENSE", "README.md", "confine", "dist", "schemas", "semantics"]) {
    cpSync(join(root, name), join(source, name), { recursive: true });
  }
  const { VIPER_TS_ZIG: _, ...env } = process.env;
  const { status, stderr } = spawnSync("npm", ["pack", "--pack-destination", folder], {
    cwd: source, encoding: "utf8", env: { ...env, ...(zig !== undefined && { VIPER_TS_ZIG: zig }) },
  });
  return { folder, status, stderr, packed: readdirSync(folder).filter((name) => name.endsWith(".tgz")) };
}

// The test of a real pack needs a zig. On GitHub it runs in any case, and so fails without one.
const skipped = (env: NodeJS.ProcessEnv) => env.VIPER_TS_ZIG || env.GITHUB_ACTIONS === "true" ? false
  : "VIPER_TS_ZIG names no zig, so no real package is built here (doc/toolchain.md)";

test("the test of a real pack is skipped only without a zig and outside GitHub", () => {
  assert.equal(skipped({ VIPER_TS_ZIG: "zig" }), false);
  assert.equal(skipped({ GITHUB_ACTIONS: "true" }), false);
  assert.match(String(skipped({})), /VIPER_TS_ZIG/);
});

test("the packed file has the launcher of the lock file, executable, with its two licences", { timeout: HANG_MS, skip: skipped(process.env) }, (t) => {
  const { folder, status, stderr } = pack(t, process.env.VIPER_TS_ZIG);
  assert.equal(status, 0, stderr);
  execFileSync("sh", ["-c", 'tar -xzpf "$1"/viper-ts-*.tgz -C "$1"', "sh", folder]);
  const prebuilt = join(folder, "package", "prebuilt", "linux-x64");
  const { tools } = JSON.parse(readFileSync(join(folder, "package", "toolchain.lock.json"), "utf8"));
  assert.equal(sha(join(prebuilt, "viper-confine")), tools.confine.sha256);
  assert.equal(statSync(join(prebuilt, "viper-confine")).mode & 0o111, 0o111);
  for (const name of ["musl-COPYRIGHT", "zig-LICENSE"]) assert.ok(statSync(join(prebuilt, name)).size > 0, name);
  assert.equal(execFileSync("git", ["ls-files", "prebuilt"], { cwd: root, encoding: "utf8" }), "");
});

test("no package is packed without a zig", { timeout: HANG_MS }, (t) => {
  const { status, stderr, packed } = pack(t, undefined);
  assert.notEqual(status, 0);
  assert.match(stderr, /VIPER_TS_ZIG.*zig 0\.17\.1/);
  assert.deepEqual(packed, []);
});

// confine/package.sh in a folder of its own, with a build script that writes `built` as the launcher and then
// does `last`. `pin` is what the lock file has of the launcher.
function packageScript(t: TestContext, built: string, zig: string | undefined,
  { last = "true", pin = { sha256: createHash("sha256").update("launcher").digest("hex") } as object } = {}) {
  const folder = temporary(t);
  mkdirSync(join(folder, "confine"));
  copyFileSync(join(root, "confine/package.sh"), join(folder, "confine/package.sh"));
  chmodSync(join(folder, "confine/package.sh"), 0o755);
  writeFileSync(join(folder, "confine/build.sh"), `#!/bin/sh\nprintf ${built} > "$2/viper-confine"\necho m > "$2/musl-COPYRIGHT"\necho z > "$2/zig-LICENSE"\n${last}\n`, { mode: 0o755 });
  writeFileSync(join(folder, "toolchain.lock.json"), JSON.stringify({ tools: { confine: pin } }));
  const { VIPER_TS_ZIG: _, ...env } = process.env;
  const { status, stderr } = spawnSync(join(folder, "confine/package.sh"), { encoding: "utf8", env: { ...env, ...(zig !== undefined && { VIPER_TS_ZIG: zig }) } });
  // Everything that the script left in prebuilt/, also a folder that it built in.
  const left = existsSync(join(folder, "prebuilt")) ? readdirSync(join(folder, "prebuilt")) : [];
  return { status, stderr, launcher: join(folder, "prebuilt/linux-x64/viper-confine"), left };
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

// The licence texts are copied after the program is written.
test("a build step that fails after the program is written leaves nothing in prebuilt/", { timeout: HANG_MS }, (t) => {
  for (const failure of [{ last: "exit 1" }, { pin: {} }]) {
    const { status, left } = packageScript(t, "launcher", "zig", failure);
    assert.notEqual(status, 0, JSON.stringify(failure));
    assert.deepEqual(left, [], JSON.stringify(failure));
  }
  const good = packageScript(t, "launcher", "zig");
  assert.deepEqual(good.left, ["linux-x64"]);
  assert.equal(statSync(join(good.launcher, "..")).mode & 0o777, 0o755);
});

test("a stray file in prebuilt/ is not packed", { timeout: HANG_MS }, (t) => {
  const folder = temporary(t);
  for (const name of ["package.json", "prebuilt/stray", "prebuilt/.build.left/viper-confine", "prebuilt/linux-x64/viper-confine"]) {
    mkdirSync(join(folder, name, ".."), { recursive: true });
    writeFileSync(join(folder, name), name === "package.json" ? readFileSync(join(root, name)) : "x");
  }
  const [packed] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: folder, encoding: "utf8" }));
  const files: string[] = packed.files.map(({ path }: { path: string }) => path);
  assert.deepEqual(files.filter((path) => path.startsWith("prebuilt/")), ["prebuilt/linux-x64/viper-confine"]);
});

test("without a zig the build step says what is missing", { timeout: HANG_MS }, (t) => {
  const { status, stderr, launcher } = packageScript(t, "launcher", undefined);
  assert.notEqual(status, 0);
  assert.match(stderr, /VIPER_TS_ZIG.*zig 0\.17\.1.*doc\/toolchain\.md/);
  assert.equal(existsSync(launcher), false);
});

test("only packing builds the launcher: `npm run build` needs no zig", () => {
  const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.doesNotMatch(scripts.build, /confine|launcher/);
  assert.equal(scripts["build:launcher"], "confine/package.sh");
  assert.equal(scripts.prepack, "npm run build:launcher");
});

test("ci.yml builds the launcher of the package", () => {
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(workflow, /- run: npm run build:launcher\n/);
});

// Its test of a real pack would be skipped without a zig, and record.ts alone says why at the start.
test("a recorded run stops at once without VIPER_TS_ZIG", { timeout: HANG_MS }, (t) => {
  const folder = temporary(t);
  const { VIPER_TS_ZIG: _, ...env } = process.env;
  // Without a host configuration it could start no run, whatever it checks first.
  const { status, stderr } = spawnSync(process.execPath, [join(root, "tests/record.ts"), join(folder, "logs")],
    { encoding: "utf8", env: { ...env, HOME: folder, XDG_CONFIG_HOME: folder } });
  assert.notEqual(status, 0);
  assert.match(stderr, /set VIPER_TS_ZIG/);
});
