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

function install(t: TestContext, built: string | undefined, launcher = "launcher") {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-install-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, { mode });
  };
  // Every download gives the bytes "x". The runner has no address, so it is not downloaded.
  write("bin/curl", '#!/bin/sh\ncase "$4" in null) exit 22;; esac\nprintf x > "$3"\n', 0o755);
  write("bin/tar", "#!/bin/sh\n", 0o755);
  write("bin/unzip", '#!/bin/sh\nmkdir -p "$4/z3-1-x64-glibc-1/bin"\nprintf x > "$4/z3-1-x64-glibc-1/bin/z3"\n', 0o755);
  write("workspace/toolchain.lock.json", JSON.stringify({ tools: {
    z3: { sha256: sha("x"), url: "https://localhost/z3" },
    runner: { sha256: sha("built") },
    confine: { sha256: sha("launcher") },
  } }));
  if (built !== undefined) write("workspace/runner/target/scala-2.13/viper-ts-runner.jar", built);
  // Stands in for the build with the zig of the download.
  write("workspace/confine/build.sh", `#!/bin/sh\nprintf ${launcher} > "$2/viper-confine"\n`, 0o755);
  mkdirSync(join(dir, "temp"));
  write("github-env", "");
  const { status, stderr } = spawnSync("bash", [SCRIPT], { encoding: "utf8", env: {
    PATH: `${join(dir, "bin")}:${process.env.PATH}`, GITHUB_WORKSPACE: join(dir, "workspace"),
    RUNNER_TEMP: join(dir, "temp"), XDG_CONFIG_HOME: join(dir, "config"),
    JDK_URL: "https://localhost/jdk", JDK_SHA256: sha("x"), Z3_ZIP_SHA256: sha("x"),
    ZIG_URL: "https://localhost/zig", ZIG_SHA256: sha("x"), GITHUB_ENV: join(dir, "github-env"),
  } });
  return { status, stderr, config: join(dir, "config/viper-ts/config.json"), env: () => readFileSync(join(dir, "github-env"), "utf8"), dir };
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

// The job builds in another folder, on another computer, than the one that wrote the committed hash. It
// shows that the build gives those bytes only while nothing in the job writes the lock file.
test("ci.yml tests the built JAR against the committed lock file", () => {
  const workflow = readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8");
  assert.match(workflow, /run: \.github\/install-tools\.sh\n/);
  assert.doesNotMatch(workflow, />\s*toolchain\.lock\.json|mv .* toolchain\.lock\.json/);
});

test("install-tools builds viper-confine, configures it and refuses one of another hash", (t) => {
  const { status, stderr, config } = install(t, "built");
  assert.equal(status, 0, stderr);
  assert.equal(readFileSync(JSON.parse(readFileSync(config, "utf8")).confinePath, "utf8"), "launcher");
  const other = install(t, "built", "changed");
  assert.notEqual(other.status, 0);
  assert.equal(existsSync(other.config), false);
});

// The next steps of the job build the package, which needs the zig.
test("install-tools names its zig to the later steps of the job", (t) => {
  const { status, stderr, env, dir } = install(t, "built");
  assert.equal(status, 0, stderr);
  assert.equal(env(), `VIPER_TS_ZIG=${join(dir, "temp/tools/zig/zig")}\n`);
});
