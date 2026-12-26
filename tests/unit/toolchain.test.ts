import { openCapabilities } from "../../src/frontend/capabilities.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import { loadSchema } from "../../src/json.ts";
import {
  checkContainerEngine, checkEnv as check, checkPlatform, checkTools, containerEnvironment, hostConfigPath, installedPrograms,
  codeDigest, loadHostConfig, loadLockFile, LOCK_PATH, requireTools, toolchainUsed, typescriptDigest,
} from "../../src/toolchain.ts";
import { probeCompiler } from "../../src/compiler-probe.ts";
import { probeReplay } from "../../src/evidence/container.ts";
import type { CheckEnvOptions, HostConfig, LockFile } from "../../src/toolchain.ts";
import { launcher } from "./launcher.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { hasEnded, waitFor } from "./helpers/wait.ts";

// Stand-in tools: small files whose hashes are written here by hand or with the rule of the design.
function folder(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-toolchain-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content, { mode });
    return at(path);
  };
  return { dir, at, write };
}

const HEX = "0".repeat(64);
const pin = { version: "1", sha256: HEX };
const lockFile = () => ({
  schemaVersion: 1,
  platform: "linux-x64",
  tools: { typescript: pin, node: pin, java: pin, z3: { ...pin, url: "https://example.invalid/z3" } },
  sources: { silicon: "1".repeat(40), silver: "2".repeat(40) },
  replayImage: `docker.io/library/node@sha256:${HEX}`,
});
const hostConfig = () => ({ schemaVersion: 1, javaPath: "/j/bin/java", runnerJarPath: "/r.jar", z3Path: "/z3" });

const fails = (reasonCode: string) => ({ name: "ToolError", reasonCode });

test("loadLockFile accepts a lock file without a runner entry", (t) => {
  const f = folder(t);
  assert.deepEqual(loadLockFile(f.write("lock.json", JSON.stringify(lockFile()))), lockFile());
});

// Nothing is published yet, so the runner has no address to load it from. Its version and hash are pinned.
test("loadLockFile accepts a runner entry without an address, but not another tool without one", (t) => {
  const f = folder(t);
  const lock = { ...lockFile(), tools: { ...lockFile().tools, runner: pin } };
  assert.deepEqual(loadLockFile(f.write("lock.json", JSON.stringify(lock))), lock);
  const noZ3Address = { ...lock, tools: { ...lock.tools, z3: pin } };
  assert.throws(() => loadLockFile(f.write("z3.json", JSON.stringify(noZ3Address))), fails("INVALID_LOCK_FILE"));
});

test("the committed lock file pins the runner of build.sbt by version and hash, with no address", () => {
  const build = readFileSync(new URL("../../runner/build.sbt", import.meta.url), "utf8");
  const { runner } = loadLockFile(LOCK_PATH).tools;
  assert.deepEqual(Object.keys(runner ?? {}), ["version", "sha256"]);
  assert.equal(runner!.version, /^ +version := "(.+)",$/m.exec(build)![1]);
});

test("loadLockFile refuses a missing, malformed, unknown-field or oversized file", (t) => {
  const f = folder(t);
  const bad = ["{", JSON.stringify({ ...lockFile(), extra: 1 }), JSON.stringify(lockFile()) + " ".repeat(1 << 20)];
  for (const path of [f.at("none.json"), f.dir, ...bad.map((text, i) => f.write(`${i}.json`, text))]) {
    assert.throws(() => loadLockFile(path), fails("INVALID_LOCK_FILE"), path);
  }
});

test("loadHostConfig accepts the three tools with and without a container", (t) => {
  const f = folder(t);
  const full = { ...hostConfig(), containerPath: "/usr/bin/podman", containerEngine: "podman" };
  // R-SEC-02: the host approves external roots.
  for (const config of [hostConfig(), full, { ...hostConfig(), externalRoots: [] }, { ...hostConfig(), externalRoots: ["/srv/shared"] }]) {
    assert.deepEqual(loadHostConfig(f.write("config.json", JSON.stringify(config))), config);
  }
});

test("loadHostConfig refuses a configuration that breaks its format", (t) => {
  const f = folder(t);
  const { z3Path: _, ...noZ3 } = hostConfig();
  const bad = [
    noZ3,
    { ...hostConfig(), schemaVersion: 2 },
    { ...hostConfig(), javaPath: "bin/java" },
    { ...hostConfig(), extra: true },
    { ...hostConfig(), externalRoots: ["srv/shared"] },
    { ...hostConfig(), externalRoots: ["/"] },
    { ...hostConfig(), containerPath: "/usr/bin/podman" },
    { ...hostConfig(), containerEngine: "podman" },
    { ...hostConfig(), containerPath: "/usr/bin/nerdctl", containerEngine: "nerdctl" },
  ];
  for (const config of bad) {
    const path = f.write("config.json", JSON.stringify(config));
    assert.throws(() => loadHostConfig(path), fails("INVALID_HOST_CONFIG"), JSON.stringify(config));
  }
  assert.throws(() => loadHostConfig(f.at("none.json")), fails("INVALID_HOST_CONFIG"));
});

test("loadHostConfig refuses a tool path inside the verified project, also through a link", (t) => {
  const f = folder(t);
  f.write("app/bin/z3", "z3");
  symlinkSync(f.at("app/bin/z3"), f.at("z3-link"));
  symlinkSync(f.at("app"), f.at("app-link"));
  const bad = [
    { z3Path: f.at("app/bin/z3") },
    { z3Path: f.at("z3-link") },
    { runnerJarPath: f.at("app/missing.jar") },
    { javaPath: f.at("app-link/bin/z3") },
    { containerPath: f.at("app/podman"), containerEngine: "podman" },
  ];
  for (const fields of bad) {
    const path = f.write("config.json", JSON.stringify({ ...hostConfig(), ...fields }));
    for (const project of [f.at("app"), f.at("app-link")]) {
      assert.throws(() => loadHostConfig(path, project), fails("INVALID_HOST_CONFIG"), JSON.stringify(fields));
    }
  }
  const beside = f.write("config.json", JSON.stringify({ ...hostConfig(), z3Path: f.at("app-other/z3") }));
  assert.equal(loadHostConfig(beside, f.at("app")).z3Path, f.at("app-other/z3"));
});

// A message can reach a receipt, which is made to be passed on.
test("a ToolError names the file or setting and no folder", async (t) => {
  const s = installation(t);
  s.write("app/z3", "z3");
  const config = (content: string) => () => loadHostConfig(s.write("config.json", content), s.at("app"));
  const set = (fields: object) => config(JSON.stringify({ ...s.config, ...fields }));
  const long = `/${"a".repeat(300)}`;
  const cases: [() => unknown, RegExp][] = [
    [() => loadHostConfig(s.at("none.json")), /^The host configuration viper-ts\/config\.json cannot be read: ENOENT$/],
    [() => loadHostConfig(s.dir), /config\.json cannot be read: Not a file/],
    // The text of JSON.parse quotes the file, which holds paths.
    [config(`{"javaPath": ${s.dir}}`), /config\.json cannot be read: it is not valid JSON$/],
    [config("{}"), /config\.json cannot be read: .*required property/],
    [set({ z3Path: s.at("app/z3") }), /^z3Path in the host configuration is inside the project$/],
    [set({ runnerJarPath: s.dir + long }), /^runnerJarPath in the host configuration cannot be checked: ENAMETOOLONG$/],
    [() => loadLockFile(s.at("none.json")), /^The lock file toolchain\.lock\.json of Viper-TS cannot be read: ENOENT$/],
  ];
  for (const [load, message] of cases) {
    assert.throws(load, (error: Error) => {
      assert.match(error.message, message);
      assert.ok(!error.message.includes(s.dir), error.message);
      return true;
    });
  }
  await assert.rejects(checkTools(s.lock, { ...s.config, javaPath: s.config.z3Path }, s.installed),
    { message: "javaPath in the host configuration does not lead to <folder>/bin/java" });
});

test("hostConfigPath uses XDG_CONFIG_HOME, else HOME, and refuses a relative folder", () => {
  assert.equal(hostConfigPath({ XDG_CONFIG_HOME: "/x", HOME: "/h" }), "/x/viper-ts/config.json");
  assert.equal(hostConfigPath({ HOME: "/h" }), "/h/.config/viper-ts/config.json");
  for (const host of [{}, { XDG_CONFIG_HOME: "rel", HOME: "/h" }, { HOME: "rel" }]) {
    assert.throws(() => hostConfigPath(host), fails("INVALID_HOST_CONFIG"));
  }
});

const h = (text: string) => createHash("sha256").update(text).digest("hex");
// The design's rule for several files, written out: the lines are given here in the byte order of the paths.
const digest = (...files: [string, string][]) => h(files.map(([path, content]) => `${h(content)} ${path}\n`).join(""));

// Stand-in installation: a Java folder, two TypeScript packages, and one file each for Node, Z3 and the runner.
function installation(t: TestContext) {
  const f = folder(t);
  const config: HostConfig = {
    schemaVersion: 1,
    javaPath: f.write("jdk/bin/java", "java"),
    runnerJarPath: f.write("runner.jar", "runner"),
    z3Path: f.write("z3", "z3"),
    confinePath: launcher(),
  };
  f.write("jdk/B", "upper");
  f.write("jdk/a.txt", "dot");
  f.write("jdk/a/b", "slash");
  f.write("jdk/lib/modules", "modules");
  symlinkSync(f.write("outside", "outside"), f.at("jdk/link"));
  symlinkSync(f.at("jdk/a"), f.at("jdk/linked-folder"));
  f.write("nm/typescript/lib/x.js", "x");
  f.write("nm/typescript/package.json", "p");
  f.write("nm/@typescript/typescript-linux-x64/lib/tsc", "tsc");
  const installed = {
    typescript: f.at("nm/typescript"),
    typescriptPlatform: f.at("nm/@typescript/typescript-linux-x64"),
    node: f.write("node", "node"),
    // Where the package keeps its launcher. A test that needs it there writes it.
    launcher: f.at("nm/viper-ts/prebuilt/linux-x64/viper-confine"),
  };
  const lock: LockFile = {
    ...(lockFile() as LockFile),
    tools: {
      typescript: {
        version: "7.1.2",
        sha256: digest(["@typescript/typescript-linux-x64/lib/tsc", "tsc"], ["typescript/lib/x.js", "x"], ["typescript/package.json", "p"]),
      },
      node: { version: "24.24.0", sha256: h("node") },
      java: {
        version: "21",
        sha256: digest(
          ["B", "upper"], ["a.txt", "dot"], ["a/b", "slash"], ["bin/java", "java"], ["lib/modules", "modules"],
          ["link", `link:${f.at("outside")}`], ["linked-folder", `link:${f.at("jdk/a")}`],
        ),
      },
      runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
      z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
      // The launcher of this computer is the one that the lock file of the repository pins.
      confine: loadLockFile(LOCK_PATH).tools.confine!,
    },
  };
  return { ...f, config, installed, lock };
}

const states = async (s: ReturnType<typeof installation>) =>
  Object.fromEntries((await checkTools(s.lock, s.config, s.installed)).map((tool) => [tool.name, tool.state]));
const allOk = { typescript: "ok", node: "ok", java: "ok", runner: "ok", z3: "ok", confine: "ok" };

test("checkTools gets the locked hashes, with the version and the path to run", async (t) => {
  const s = installation(t);
  const tools = await checkTools(s.lock, s.config, s.installed);
  assert.deepEqual(tools.map((tool) => tool.name), ["typescript", "node", "java", "runner", "z3", "confine"]);
  for (const tool of tools) {
    const pin = s.lock.tools[tool.name]!;
    assert.deepEqual([tool.state, tool.version, tool.sha256], ["ok", pin.version, pin.sha256], tool.name);
  }
  assert.deepEqual(tools.map((tool) => tool.path), [undefined, s.installed.node, s.config.javaPath, s.config.runnerJarPath, s.config.z3Path, s.config.confinePath]);
  requireTools(tools);
});

test("checkTools follows a link to Java and gives the resolved path", async (t) => {
  const s = installation(t);
  symlinkSync(s.config.javaPath, s.at("java"));
  const java = (await checkTools(s.lock, { ...s.config, javaPath: s.at("java") }, s.installed))[2]!;
  assert.deepEqual([java.state, java.path], ["ok", s.config.javaPath]);
});

test("checkTools reports a changed, added or extra linked file as a mismatch with the found hash", async (t) => {
  const s = installation(t);
  s.write("z3", "other");
  s.write("jdk/lib/added", "new");
  symlinkSync(s.at("outside"), s.at("nm/typescript/lib/linked.js"));
  const tools = await checkTools(s.lock, s.config, s.installed);
  assert.deepEqual(tools.map((tool) => tool.state), ["mismatch", "ok", "mismatch", "ok", "mismatch", "ok"]);
  assert.equal(tools[4]!.sha256, h("other"));
  assert.throws(() => requireTools(tools), fails("TOOL_HASH_MISMATCH"));
});

test("checkTools reports a missing tool, also a runner without a lock entry", async (t) => {
  const s = installation(t);
  rmSync(s.config.z3Path);
  rmSync(s.installed.typescriptPlatform, { recursive: true });
  delete s.lock.tools.runner;
  const tools = await checkTools(s.lock, { ...s.config, javaPath: s.at("none/bin/java") }, s.installed);
  assert.deepEqual(tools.map((tool) => tool.state), ["missing", "ok", "missing", "missing", "missing", "ok"]);
  assert.deepEqual(tools[3], { name: "runner", state: "missing" });
  assert.deepEqual(tools[4], { name: "z3", state: "missing", version: "4.13.3" });
  assert.throws(() => requireTools(tools), fails("TOOL_MISSING"));
});

test("checkTools reports a folder or a named pipe in place of a file as missing", async (t) => {
  const s = installation(t);
  execFileSync("mkfifo", [s.at("pipe")]);
  assert.deepEqual(await states({ ...s, config: { ...s.config, z3Path: s.at("jdk"), runnerJarPath: s.at("pipe") } }),
    { ...allOk, runner: "missing", z3: "missing" });
});

test("checkTools refuses a javaPath that is not <folder>/bin/java after links", async (t) => {
  const s = installation(t);
  for (const javaPath of [s.config.z3Path, s.write("jdk/java", "java"), s.write("jdk/bin/other", "java")]) {
    await assert.rejects(checkTools(s.lock, { ...s.config, javaPath }, s.installed), fails("INVALID_HOST_CONFIG"));
  }
});

const engine = (s: ReturnType<typeof installation>, output: string, name = "podman") => ({
  containerPath: s.write("engine", `#!/bin/sh\necho "${output}"\n`, 0o755),
  containerEngine: name as "podman" | "docker",
});

test("checkContainerEngine gives the name and version that the program reports", async (t) => {
  const s = installation(t);
  for (const [name, output, version] of [
    ["podman", "podman version 5.4.2", "5.4.2"],
    ["docker", "Docker version 28.1.1, build 4eba377", "28.1.1"],
  ] as const) {
    const config = { ...s.config, ...engine(s, output, name) };
    assert.deepEqual(await checkContainerEngine(config, {}), { engine: { name, version, path: config.containerPath, env: {} } });
  }
});

test("checkContainerEngine gives a slow program more than 30 seconds", async (t) => {
  const s = installation(t);
  const script = `#!/bin/sh\nuntil [ -e ${s.at("go")} ]; do sleep 0.01; done\necho "podman version 1"\n`;
  const config = { ...s.config, containerPath: s.write("engine", script, 0o755), containerEngine: "podman" as const };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = checkContainerEngine(config, {});
  t.mock.timers.tick(30_000);
  writeFileSync(s.at("go"), "");
  const found = await result;
  assert.ok("engine" in found, JSON.stringify(found));
});

// A busy computer can be that slow to start the engine: the answer says so, and not that it is another program.
test("checkContainerEngine says that a program did not answer in time", async (t) => {
  const s = installation(t);
  const script = `#!/bin/sh\n: >'${s.at("asleep")}'\nexec sleep 600\n`;
  const config = { ...s.config, containerPath: s.write("engine", script, 0o755), containerEngine: "podman" as const };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = checkContainerEngine(config, {});
  await waitFor(() => existsSync(s.at("asleep")), "the engine sleeps", result);
  t.mock.timers.tick(120_000);
  assert.deepEqual(await result, { reason: "engine_timeout" });
});

// Neither the image nor the test run has failed where the clock ended it: the computer was too slow.
test("the replay probe says that the engine did not answer in time, whichever call it was", async (t) => {
  const s = installation(t);
  const hang = `: >'${s.at("asleep")}'; exec sleep 600`;
  const calls = {
    "image inspect": `case "$1" in image) ${hang};; esac`,
    "ps, asked when there is no image": `case "$1" in image) exit 1;; ps) ${hang};; esac`,
    "the test run": `case "$1" in run) ${hang};; inspect) echo $$ >'${s.at("late")}'; until [ -e '${s.at("go")}' ]; do sleep 0.01; done; exit 1;; esac`,
    "image inspect, after a late program": `case "$1" in image) ${hang};; esac`,
  };
  // Enabled once for the whole test. A program that the probe does not wait for, such as a last `inspect`, can end
  // during a later call, and clearTimeout of its time limit then has to meet the clock that holds that limit: after
  // a reset it removes another timer, such as the limit of the later call.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [name, script] of Object.entries(calls)) {
    rmSync(s.at("asleep"), { force: true });
    const path = s.write("engine", `#!/bin/sh\n${script}\n`, 0o755);
    const probed = probeReplay({ name: "podman", version: "1", path, env: {} }, "image");
    await waitFor(() => existsSync(s.at("asleep")), "the engine sleeps", probed);
    // The case before this one leaves an `inspect` that nothing waits for. It ends here, while this call waits.
    if (name.includes("late")) {
      await waitFor(() => existsSync(s.at("late")) && readFileSync(s.at("late"), "utf8").endsWith("\n"), "the old inspect runs", probed);
      const late = readFileSync(s.at("late"), "utf8").trim();
      writeFileSync(s.at("go"), "");
      await waitFor(() => hasEnded(Number(late)), "the old inspect has ended");
    }
    // Past the longest of the limits: the test run has 150 seconds.
    t.mock.timers.tick(150_000);
    assert.equal(await probed, "engine_timeout", name);
  }
  // A test run that saw from inside that nothing confines it, and was then stopped by the clock, is refused all the
  // same: what it saw does not depend on the clock.
  const seen = JSON.stringify({ index: 0, returned: { type: "bigint", value: "-1" } });
  rmSync(s.at("asleep"), { force: true });
  const open = s.write("engine", `#!/bin/sh\ncase "$1" in run) echo '${seen}'; ${hang};; inspect) exit 1;; esac\n`, 0o755);
  const probed = probeReplay({ name: "podman", version: "1", path: open, env: {} }, "image");
  await waitFor(() => existsSync(s.at("asleep")), "the engine sleeps", probed);
  t.mock.timers.tick(150_000);
  assert.equal(await probed, "not_confined");
  // A test run that fails at once is not a matter of time.
  const path = s.write("engine", `#!/bin/sh\ncase "$1" in run) exit 125;; inspect) exit 1;; esac\n`, 0o755);
  assert.equal(await probeReplay({ name: "podman", version: "1", path, env: {} }, "image"), "test_run_failed");
});

test("checkContainerEngine says why there is no usable engine", async (t) => {
  const s = installation(t);
  const reason = async (more: Partial<HostConfig>) => checkContainerEngine({ ...s.config, ...more }, {});
  assert.deepEqual(await reason({}), { reason: "not_configured" });
  assert.deepEqual(await reason({ containerPath: s.at("none"), containerEngine: "podman" }), { reason: "program_missing" });
  assert.deepEqual(await reason(engine(s, "podman version 5.4.2", "docker")), { reason: "wrong_engine" });
  assert.deepEqual(await reason(engine(s, "hello")), { reason: "wrong_engine" });
  assert.deepEqual(await reason(engine(s, 'podman version 5"; exit 1; echo "')), { reason: "wrong_engine" });
});

test("containerEnvironment passes DOCKER_HOST to Docker only", async (t) => {
  const host = { HOME: "/h", XDG_RUNTIME_DIR: "/run/u", DOCKER_HOST: "unix:///d", XDG_CONFIG_HOME: "/c" };
  assert.deepEqual(containerEnvironment("podman", host), { HOME: "/h", XDG_RUNTIME_DIR: "/run/u" });
  assert.deepEqual(containerEnvironment("docker", host), { HOME: "/h", XDG_RUNTIME_DIR: "/run/u", DOCKER_HOST: "unix:///d" });
  assert.deepEqual(containerEnvironment("docker", {}), {});
  const s = installation(t);
  const config = { ...s.config, ...engine(s, "Docker version $DOCKER_HOST", "docker") };
  assert.deepEqual(await checkContainerEngine(config, { DOCKER_HOST: "7" }), {
    engine: { name: "docker", version: "7", path: config.containerPath, env: { DOCKER_HOST: "7" } },
  });
});

// Every answer of check-env in these tests has the form that its schema gives.
async function checkEnv(options: CheckEnvOptions) {
  const result = await check(options);
  assert.equal(loadSchema("command-output")(result.report), null, JSON.stringify(result.report));
  return result;
}

function environment(t: TestContext) {
  const s = installation(t);
  const config = { ...s.config, ...engine(s, "podman version 5.4.2") };
  const options = (more: Partial<CheckEnvOptions> = {}): CheckEnvOptions => ({
    lockPath: s.write("lock.json", JSON.stringify(s.lock)),
    host: { XDG_CONFIG_HOME: s.at("xdg") },
    installed: s.installed,
    probeReplay: async () => undefined,
    probeCompiler: async () => undefined,
    probeTools: async () => undefined,
    platform: "linux-x64",
    ...more,
  });
  s.write("xdg/viper-ts/config.json", JSON.stringify(config));
  return { ...s, config, options };
}

const entry = (s: ReturnType<typeof installation>, name: "typescript" | "node" | "java" | "runner" | "z3" | "confine") => ({
  name, state: "ok", version: s.lock.tools[name]!.version, sha256: s.lock.tools[name]!.sha256,
  ...(name === "confine" && { source: "configured" }),
});

test("checkEnv reports ready with exit code 0 and probes replay with the engine and image", async (t) => {
  const s = environment(t);
  const probed: unknown[] = [];
  const result = await checkEnv(s.options({ probeReplay: async (...args) => void probed.push(args) }));
  assert.deepEqual(result, {
    exitCode: 0,
    report: {
      ready: true,
      profile: "m4",
      confinement: { mode: "confined", compiler: "confined", engine: "podman", version: "5.4.2", imageDigest: s.lock.replayImage.split("@")[1] },
      toolTrust: "pinned_hash",
      capabilities: [...openCapabilities()].sort(),
      replay: "available",
      tools: (["typescript", "node", "java", "runner", "z3", "confine"] as const).map((name) => entry(s, name)),
    },
  });
  // The third argument takes what the test run did not expect.
  assert.equal(probed.length, 1);
  assert.deepEqual((probed[0] as unknown[]).slice(0, 2), [{ name: "podman", version: "5.4.2", path: s.config.containerPath, env: {} }, s.lock.replayImage]);
});

test("checkEnv names what the test run of replay did not expect", async (t) => {
  const s = environment(t);
  const probeReplay: CheckEnvOptions["probeReplay"] = async (_engine, _image, found) => {
    found('mount point "/host"');
    return "not_confined";
  };
  const { report } = await checkEnv(s.options({ probeReplay }));
  assert.ok("tools" in report);
  assert.deepEqual([report.replayReason, report.replayDetail], ["not_confined", 'mount point "/host"']);
  assert.equal(loadSchema("command-output")(report), null);
});

test("checkEnv is not ready with exit code 3 when a proof tool is missing", async (t) => {
  const s = environment(t);
  rmSync(s.config.z3Path);
  const { report, exitCode } = await checkEnv(s.options());
  assert.equal(exitCode, 3);
  assert.equal(report.ready, false);
  assert.ok("tools" in report);
  assert.deepEqual(report.tools[4], { name: "z3", state: "missing", version: "4.13.3" });
});

test("checkEnv stays ready when only the container is missing or fails", async (t) => {
  const s = environment(t);
  const cases: [Partial<CheckEnvOptions>, string][] = [
    [{ probeReplay: async () => "image_missing" }, "image_missing"],
    [{ probeReplay: async () => { throw new Error("broken"); } }, "test_run_failed"],
    [{ configPath: s.write("no-container.json", JSON.stringify({ ...s.config, containerPath: undefined, containerEngine: undefined })) }, "not_configured"],
  ];
  for (const [more, replayReason] of cases) {
    const { report, exitCode } = await checkEnv(s.options(more));
    assert.deepEqual([exitCode, report.ready], [0, true], replayReason);
    assert.ok("replay" in report);
    assert.deepEqual([report.replay, report.replayReason], ["unavailable", replayReason]);
    // No confinement is claimed when the test run did not observe it.
    assert.equal(report.confinement.mode, "unavailable", replayReason);
  }
});

test("checkEnv refuses a program that is not the configured engine, without probing it", async (t) => {
  const s = environment(t);
  const other = s.write("other.json", JSON.stringify({ ...s.config, containerEngine: "docker" }));
  const { report, exitCode } = await checkEnv(s.options({ configPath: other, probeReplay: async () => assert.fail("probed") }));
  assert.equal(exitCode, 0);
  assert.ok("replay" in report);
  assert.deepEqual([report.replay, report.replayReason], ["unavailable", "wrong_engine"]);
});

test("checkEnv is not ready, with the cause, when the compiler would not start", async (t) => {
  const s = environment(t);
  const asked: unknown[] = [];
  const cause = "TypeScript failed: the compiler process was not started: hidden";
  const { report, exitCode } = await checkEnv(s.options({ probeCompiler: async (use) => (asked.push(use), cause) }));
  assert.equal(exitCode, 3);
  assert.ok("tools" in report);
  assert.deepEqual([report.ready, report.compilerFailure, report.confinement.compiler], [false, cause, "confined"]);
  assert.equal(loadSchema("command-output")(report), null);
  // The launcher as a run finds it, and the consent of the host configuration.
  assert.equal(asked.length, 1);
  const { tool, consent } = asked[0] as { tool: { name: string; state: string }; consent: boolean };
  assert.deepEqual([tool.name, tool.state, consent], ["confine", "ok", false]);
});

test("checkEnv starts no compiler where verify would start none", async (t) => {
  const s = environment(t);
  rmSync(s.config.z3Path);
  const { report } = await checkEnv(s.options({ probeCompiler: async () => assert.fail("started") }));
  assert.equal(report.ready, false);
  assert.ok("tools" in report && report.compilerFailure === undefined);
});

test("checkEnv is not ready, with the cause, when Java, the runner or Z3 does not start", async (t) => {
  const s = environment(t);
  const asked: unknown[] = [];
  const probeTools: CheckEnvOptions["probeTools"] = async (paths) => (asked.push(paths), "Z3 does not start: exit code 127");
  const { report, exitCode } = await checkEnv(s.options({ probeTools }));
  assert.equal(exitCode, 3);
  assert.ok("tools" in report);
  assert.deepEqual([report.ready, report.toolFailure, report.compilerFailure], [false, "Z3 does not start: exit code 127", undefined]);
  assert.equal(loadSchema("command-output")(report), null);
  // The files that were hashed.
  const real = (path: string) => realpathSync(path);
  assert.deepEqual(asked, [{ javaPath: real(s.config.javaPath), runnerJarPath: real(s.config.runnerJarPath), z3Path: real(s.config.z3Path) }]);
});

test("checkEnv starts no proof tool where a hash is not right", async (t) => {
  const s = environment(t);
  s.write("z3", "other");
  const { report } = await checkEnv(s.options({ probeTools: async () => assert.fail("started") }));
  assert.ok("tools" in report && report.toolFailure === undefined);
});

// The launcher is asked once, so that the compiler probe cannot answer otherwise than the report.
test("checkEnv decides the confinement once and starts the compiler by that decision", async (t) => {
  const s = environment(t);
  const [good] = execFileSync(s.config.confinePath!, ["--probe"], { encoding: "utf8", env: {} }).trim().split("\n");
  // Gives a good report to its first probe only, and then starts the compiler.
  const asked = s.at("asked");
  const script = `#!/bin/sh
case "$1" in --probe) echo >>'${asked}'; [ "$(wc -l <'${asked}')" -eq 1 ] && echo '${good}' || echo '{}'; exit 0;; esac
exec "$VIPER_TS_COMPILER" "$@"
`;
  s.lock.tools.confine = { ...s.lock.tools.confine!, sha256: h(script) };
  const configPath = s.write("once.json", JSON.stringify({ ...s.config, confinePath: s.write("launcher", script, 0o755) }));
  mkdirSync(s.at("probe"));
  const { report, exitCode } = await checkEnv(s.options({
    configPath, probeCompiler: (use) => probeCompiler({ ...use, folder: s.at("probe") }),
  }));
  assert.ok("tools" in report);
  assert.deepEqual([exitCode, report.ready, report.confinement.compiler, report.compilerFailure], [0, true, "confined", undefined]);
  assert.equal(readFileSync(asked, "utf8"), "\n");
});

// verify refuses such a root for every project (R-SEC-02).
test("checkEnv refuses an approved root that verify would refuse", async (t) => {
  const s = environment(t);
  for (const [i, root] of [s.at("no-such-folder"), s.config.z3Path].entries()) {
    const configPath = s.write(`roots-${i}.json`, JSON.stringify({ ...s.config, externalRoots: [root] }));
    assert.deepEqual(await checkEnv(s.options({ configPath })),
      { exitCode: 3, report: { ready: false, reasonCode: "INVALID_HOST_CONFIG" } }, root);
  }
  const configPath = s.write("roots-ok.json", JSON.stringify({ ...s.config, externalRoots: [s.at("xdg")] }));
  assert.equal((await checkEnv(s.options({ configPath }))).exitCode, 0);
});

test("checkEnv gives only the reason code when it cannot check the tools", async (t) => {
  const s = environment(t);
  // §8 of the spec: an unsupported environment is UNSUPPORTED, which is exit code 2 and not a tool failure.
  for (const platform of ["linux-arm64", "darwin-x64"]) {
    const report = { ready: false, reasonCode: "UNSUPPORTED_PLATFORM" };
    assert.deepEqual(await checkEnv(s.options({ platform })), { exitCode: 2, report }, platform);
  }
  const cases: [Partial<CheckEnvOptions>, string][] = [
    [{ lockPath: s.write("bad-lock.json", "{}") }, "INVALID_LOCK_FILE"],
    [{ configPath: s.write("bad.json", "{}") }, "INVALID_HOST_CONFIG"],
    [{ host: {} }, "INVALID_HOST_CONFIG"],
    [{ configPath: s.write("java.json", JSON.stringify({ ...s.config, javaPath: s.config.z3Path })) }, "INVALID_HOST_CONFIG"],
    [{ installed: null as never }, "INTERNAL_ERROR"],
  ];
  for (const [more, reasonCode] of cases) {
    assert.deepEqual(await checkEnv(s.options(more)), { exitCode: 3, report: { ready: false, reasonCode } }, reasonCode);
  }
});

// With the /proc of another PID namespace no program can be stopped, unless a cgroup can be made. verify would
// start nothing then.
for (const [cgroup, name] of [["none", "is not ready"], ["group", "is ready"]] as const) {
  test(`checkEnv ${name} where /proc is of another PID namespace and ${cgroup === "none" ? "no" : "a"} cgroup can be made`, (t) => {
    const s = environment(t);
    // An engine that leaves a trace when it is started.
    const started = s.at("started");
    const program = s.write("traced", `#!/bin/sh\necho >'${started}'\necho "podman version 5.4.2"\n`, 0o755);
    const configPath = s.write("traced.json", JSON.stringify({ ...s.config, containerPath: program }));
    const fixture = fileURLToPath(new URL("fixtures/checkenv.ts", import.meta.url));
    const output = JSON.parse(execFileSync(
      process.execPath, [fixture, cgroup, JSON.stringify(s.options({ configPath }))], { encoding: "utf8", timeout: HANG_MS }));
    assert.equal(loadSchema("command-output")(output.report), null, JSON.stringify(output.report));
    if (cgroup === "group") {
      assert.deepEqual([output.exitCode, output.report.ready, output.report.replay, output.probed], [0, true, "available", true]);
      return;
    }
    const report = { ready: false, reasonCode: "PROC_NOT_OWN_PID_NAMESPACE" };
    assert.deepEqual(output, { exitCode: 3, report, probed: false });
    assert.equal(loadSchema("command-output")(report), null);
    assert.ok(!existsSync(started), "a program was started");
  });
}

test("codeDigest is of the modules and the schemas, wherever they are, and of nothing else there", async (t) => {
  const s = installation(t);
  const files = { "dist/toolchain.js": "a", "dist/evidence/harness.mjs": "b", "schemas/receipt.schema.json": "{}" };
  for (const copy of ["one", "two"]) for (const [path, text] of Object.entries(files)) s.write(`${copy}/${path}`, text);
  const of = (copy: string) => codeDigest(pathToFileURL(s.at(`${copy}/dist/toolchain.js`)));
  const first = await of("one");
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(await of("two"), first);
  for (const path of ["dist/.toolchain.js.swp", "dist/notes.md", "schemas/notes.txt", "tests/a.test.ts", "doc/design.md"]) s.write(`two/${path}`, "x");
  assert.equal(await of("two"), first);
  // They are not read: neither a file that cannot be, nor the link that an editor makes beside an open module.
  chmodSync(s.write("two/dist/secret.txt", "x"), 0);
  symlinkSync("user@computer.1", s.at("two/dist/.#toolchain.js"));
  assert.equal(await of("two"), first);
  // A change of any of the three, and a module more.
  const seen = new Set([first]);
  for (const path of [...Object.keys(files), "dist/more.ts"]) {
    s.write(`two/${path}`, "changed");
    seen.add(await of("two"));
  }
  assert.equal(seen.size, 5);
});

test("toolchainUsed records the tools that were reached, in the form of its schema", async (t) => {
  const s = installation(t);
  const validate = loadSchema("toolchain-used");
  const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
  assert.deepEqual(toolchainUsed({}), { schemaVersion: 2, frontend: version });

  s.write("z3", "other");
  const full = toolchainUsed({
    lock: s.lock,
    tools: await checkTools(s.lock, s.config, s.installed),
    engine: { name: "podman", version: "5.4.2", path: "/usr/bin/podman", env: { HOME: "/h" } },
    semanticsDigest: HEX,
    codeDigest: HEX,
  });
  const { url: _, ...runner } = s.lock.tools.runner!;
  assert.deepEqual(full, {
    schemaVersion: 2,
    frontend: version,
    parser: s.lock.tools.typescript,
    compiler: s.lock.tools.typescript,
    node: s.lock.tools.node,
    jvm: s.lock.tools.java,
    runner,
    silicon: s.lock.sources.silicon,
    silver: s.lock.sources.silver,
    replayImage: s.lock.replayImage,
    containerEngine: { name: "podman", version: "5.4.2" },
    semanticsDigest: HEX,
    codeDigest: HEX,
  });
  assert.equal(validate(full), null);
  assert.equal(validate(toolchainUsed({})), null);
  for (const bad of [{ ...full, extra: 1 }, { ...full, z3: { version: "1" } }, { ...full, schemaVersion: 1 }]) {
    assert.notEqual(validate(bad), null);
  }
});

test("loadHostConfig resolves .. after a link as the system does", (t) => {
  const f = folder(t);
  f.write("app/sub/keep", "");
  f.write("app/tool", "in the project");
  f.write("tool", "outside");
  symlinkSync(f.at("app/sub"), f.at("into"));
  // Opens app/tool, although the text without "into/.." names the file outside.
  const tool = `${f.dir}/into/../tool`;
  for (const fields of [{ z3Path: tool }, { containerPath: tool, containerEngine: "podman" }]) {
    const path = f.write("config.json", JSON.stringify({ ...hostConfig(), ...fields }));
    assert.throws(() => loadHostConfig(path, f.at("app")), fails("INVALID_HOST_CONFIG"));
    assert.throws(() => loadHostConfig(path, `${f.dir}/into/..`), fails("INVALID_HOST_CONFIG"));
  }
});

test("loadHostConfig refuses a path whose links pass through the project or dangle into it", (t) => {
  const f = folder(t);
  f.write("app/keep", "");
  f.write("tool", "outside");
  f.write("other/keep", "");
  symlinkSync(f.at("tool"), f.at("app/leads-out"));
  symlinkSync(f.at("app/leads-out"), f.at("hop"));
  symlinkSync("app/later", f.at("dangling"));
  symlinkSync(f.at("app/sub"), f.at("to-missing"));
  symlinkSync(f.at("loop"), f.at("loop"));
  const load = (z3Path: string) =>
    loadHostConfig(f.write("config.json", JSON.stringify({ ...hostConfig(), z3Path })), f.at("app"));
  for (const name of ["app/leads-out", "hop", "dangling", "to-missing/z3", "app/../tool", "other/../app/keep"]) {
    assert.throws(() => load(`${f.dir}/${name}`), fails("INVALID_HOST_CONFIG"), name);
  }
  for (const name of ["other/../tool", "loop"]) assert.ok(load(`${f.dir}/${name}`), name);
});

test("installedPrograms names the installed TypeScript packages and the running Node", () => {
  const modules = fileURLToPath(new URL("../../node_modules/", import.meta.url));
  assert.deepEqual(installedPrograms(), {
    typescript: join(modules, "typescript"),
    typescriptPlatform: join(modules, "@typescript/typescript-linux-x64"),
    node: process.execPath,
    launcher: fileURLToPath(new URL("../../prebuilt/linux-x64/viper-confine", import.meta.url)),
  });
});

// A layout with links, as pnpm makes it: the program sees a link to a package in a
// store. TypeScript itself looks for its platform package beside the real folder first.
function linked(t: TestContext) {
  const s = installation(t);
  const manifest = (name: string) => JSON.stringify({ name, version: "7.1.2" });
  const platform = "@typescript/typescript-linux-x64";
  s.write("app/store/typescript/node_modules/typescript/package.json", manifest("typescript"));
  s.write(`app/store/typescript/node_modules/${platform}/package.json`, manifest(platform));
  s.write(`app/store/typescript/node_modules/${platform}/lib/tsc`, "tsc");
  mkdirSync(s.at("app/node_modules"));
  symlinkSync(s.at("app/store/typescript/node_modules/typescript"), s.at("app/node_modules/typescript"));
  s.lock.tools.typescript.sha256 = digest(
    [`${platform}/lib/tsc`, "tsc"], [`${platform}/package.json`, manifest(platform)],
    ["typescript/package.json", manifest("typescript")],
  );
  const check = async () => {
    const installed = installedPrograms(pathToFileURL(s.at("app/main.js")));
    return (await checkTools(s.lock, s.config, installed))[0]!.state;
  };
  return { ...s, platform, manifest, check };
}

test("installedPrograms finds the platform package beside the real TypeScript folder", async (t) => {
  assert.equal(await linked(t).check(), "ok");
});

test("installedPrograms takes the platform package that TypeScript runs, not another copy", async (t) => {
  const s = linked(t);
  // The approved copy where a search from the link would end, and a changed one that runs.
  s.write(`app/node_modules/${s.platform}/package.json`, s.manifest(s.platform));
  s.write(`app/node_modules/${s.platform}/lib/tsc`, "tsc");
  s.write(`app/store/typescript/node_modules/${s.platform}/lib/tsc`, "changed");
  assert.equal(await s.check(), "mismatch");
});

test("LOCK_PATH is the lock file of this package", () => {
  assert.equal(LOCK_PATH, fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)));
});

test("checkPlatform looks at the computer it runs on", (t) => {
  checkPlatform();
  for (const [key, value] of [["platform", "darwin"], ["arch", "arm64"]] as const) {
    const real = Object.getOwnPropertyDescriptor(process, key)!;
    Object.defineProperty(process, key, { ...real, value });
    try {
      assert.throws(() => checkPlatform(), fails("UNSUPPORTED_PLATFORM"), key);
    } finally {
      Object.defineProperty(process, key, real);
    }
  }
});

// A child process, because reading a pipe without a writer never returns.
test("loadLockFile and loadHostConfig do not open a named pipe", (t) => {
  const f = folder(t);
  execFileSync("mkfifo", [f.at("pipe")]);
  const module = new URL("../../src/toolchain.ts", import.meta.url).href;
  const script = `import { loadHostConfig, loadLockFile } from ${JSON.stringify(module)};
    for (const load of [loadLockFile, loadHostConfig]) {
      try { load(process.argv[1]); } catch (error) { console.log(error.reasonCode); }
    }`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script, f.at("pipe")], { timeout: HANG_MS });
  assert.equal(out.toString(), "INVALID_LOCK_FILE\nINVALID_HOST_CONFIG\n");
});

test("checkTools gives the resolved path of a linked Node, runner or Z3", async (t) => {
  const s = installation(t);
  for (const name of ["node", "runner", "z3"]) symlinkSync(s.at(name === "runner" ? "runner.jar" : name), s.at(`${name}-link`));
  const tools = await checkTools(
    s.lock,
    { ...s.config, runnerJarPath: s.at("runner-link"), z3Path: s.at("z3-link") },
    { ...s.installed, node: s.at("node-link") },
  );
  assert.deepEqual([tools[1]!.path, tools[3]!.path, tools[4]!.path], [s.at("node"), s.at("runner.jar"), s.at("z3")]);
});

test("checkTools takes a folder named bin/java for no Java", async (t) => {
  const s = installation(t);
  s.write("other/bin/java/file", "x");
  const java = (await checkTools(s.lock, { ...s.config, javaPath: s.at("other/bin/java") }, s.installed))[2]!;
  assert.equal(java.state, "missing");
});

test("checkTools counts every change of a link in the Java folder", async (t) => {
  for (const change of [
    (s: ReturnType<typeof installation>) => symlinkSync("/usr/lib", s.at("jdk/a/added")),
    (s: ReturnType<typeof installation>) => {
      rmSync(s.at("jdk/link"));
      symlinkSync(s.at("jdk/B"), s.at("jdk/link"));
    },
    (s: ReturnType<typeof installation>) => rmSync(s.at("jdk/link")),
  ]) {
    const s = installation(t);
    change(s);
    assert.deepEqual(await states(s), { ...allOk, java: "mismatch" });
  }
});

test("checkTools reports a pipe or socket in the Java or TypeScript folders as a mismatch", async (t) => {
  const s = installation(t);
  execFileSync("mkfifo", [s.at("jdk/a/pipe")]);
  const server = createServer();
  t.after(() => server.close());
  // A socket address holds about 107 bytes, so the name is given relative to its folder.
  const cwd = process.cwd();
  process.chdir(s.at("nm/typescript/lib"));
  try {
    await new Promise<void>((done, failed) => server.once("error", failed).listen("socket", done));
  } finally {
    process.chdir(cwd);
  }
  assert.deepEqual(await states(s), { ...allOk, typescript: "mismatch", java: "mismatch" });
});

test("checkTools reports a link in the Linux TypeScript package as a mismatch", async (t) => {
  const s = installation(t);
  symlinkSync(s.at("outside"), s.at("nm/@typescript/typescript-linux-x64/lib/linked"));
  assert.deepEqual(await states(s), { ...allOk, typescript: "mismatch" });
});

// One name that holds a whole line of the hashed text: without the rule, the two files
// "a.txt" and "a/b" could be gone while the hash stays the same.
test("checkTools reports a name with a line feed as a mismatch", async (t) => {
  const s = installation(t);
  rmSync(s.at("jdk/a.txt"));
  rmSync(s.at("jdk/a/b"));
  s.write(`jdk/a.txt\n${h("slash")} a/b`, "dot");
  s.write("nm/typescript/lib/x\ny", "x");
  assert.deepEqual(await states(s), { ...allOk, typescript: "mismatch", java: "mismatch" });
});

test("checkTools reports a tool that cannot be read completely as a mismatch", async (t) => {
  const s = installation(t);
  const closed = [s.at("z3"), s.write("jdk/secret", "s"), s.at("nm/typescript/lib")];
  for (const path of closed) chmodSync(path, 0);
  let tools;
  try {
    tools = await checkTools(s.lock, s.config, s.installed);
  } finally {
    // Before the folder is removed.
    chmodSync(closed[2]!, 0o755);
  }
  assert.deepEqual(tools.map((tool) => tool.state), ["mismatch", "ok", "mismatch", "ok", "mismatch", "ok"]);
  assert.deepEqual(tools[4], { name: "z3", state: "mismatch", version: "4.13.3", path: s.at("z3") });
});

test("checkContainerEngine runs the program in / and refuses one that writes too much", async (t) => {
  const s = installation(t);
  const check = (script: string) =>
    checkContainerEngine(
      { ...s.config, containerPath: s.write("engine", `#!/bin/sh\n${script}\n`, 0o755), containerEngine: "podman" },
      {},
    );
  const found = await check('echo "podman version $(pwd)"');
  assert.ok("engine" in found);
  assert.equal(found.engine.version, "/");

  // Exit code 0 together with too much output. The order follows from events: the
  // program fills the limit exactly, and writes past it only while this process
  // does not read, which it cannot do again before the program has ended.
  const first = "podman version 1\n";
  const result = check(
    `echo "podman version 1"; head -c ${(1 << 20) - first.length} /dev/zero
echo $$ > ${s.at("pid")}; mv ${s.at("pid")} ${s.at("full")}
until [ -e ${s.at("go")} ]; do sleep 0.01; done
echo past >&2`,
  );
  let settled = false;
  void result.finally(() => (settled = true));
  while (!existsSync(s.at("full")) && !settled) await new Promise((done) => setTimeout(done, 10));
  const stat = `/proc/${Number(readFileSync(s.at("full"), "utf8"))}/stat`;
  // No await up to the end of this loop. The ended program stays a zombie until then.
  writeFileSync(s.at("go"), "");
  const nothing = new Int32Array(new SharedArrayBuffer(4));
  // The limit only keeps a defect from hanging the test.
  for (const end = Date.now() + HANG_MS; !/\) Z /.test(readFileSync(stat, "utf8")) && Date.now() < end; ) {
    Atomics.wait(nothing, 0, 0, 10);
  }
  assert.deepEqual(await result, { reason: "wrong_engine" });
});

// Without this file the folder is no Java installation: a script at ~/bin/java must not
// make Viper-TS read the whole home folder.
test("checkTools reads nothing of a Java folder without the file lib/modules", async (t) => {
  const read = t.mock.method(fs, "createReadStream");
  syncBuiltinESMExports();
  t.after(() => {
    read.mock.restore();
    syncBuiltinESMExports();
  });
  const s = installation(t);
  const readInJdk = () => read.mock.calls.filter((call) => String(call.arguments[0]).startsWith(s.at("jdk/"))).length;
  assert.deepEqual(await states(s), allOk);
  assert.ok(readInJdk() > 0);
  for (const replace of [() => {}, () => s.write("jdk/lib/modules/x", "x"), () => symlinkSync(s.at("outside"), s.at("jdk/lib/modules"))]) {
    rmSync(s.at("jdk/lib/modules"), { recursive: true, force: true });
    replace();
    read.mock.resetCalls();
    const java = (await checkTools(s.lock, s.config, s.installed))[2];
    assert.deepEqual(java, { name: "java", state: "mismatch", version: "21", path: s.config.javaPath });
    assert.equal(readInJdk(), 0);
  }
});

test("loadHostConfig refuses a link whose target is not valid UTF-8", (t) => {
  const f = folder(t);
  f.write("app/sub/keep", "");
  f.write("app/podman", "in the project");
  const named = Buffer.concat([Buffer.from(`${f.dir}/`), Buffer.from([0xff])]);
  symlinkSync(f.at("app/sub"), named);
  symlinkSync(Buffer.concat([Buffer.from([0xff]), Buffer.from("/../podman")]), f.at("hop"));
  const config = { ...hostConfig(), containerPath: f.at("hop"), containerEngine: "podman" };
  const path = f.write("config.json", JSON.stringify(config));
  assert.throws(() => loadHostConfig(path, f.at("app")), fails("INVALID_HOST_CONFIG"));
});

test("loadHostConfig refuses a location that is too long to look up", (t) => {
  const f = folder(t);
  f.write("app/podman", "in the project");
  // Two short links, each about 2500 bytes deeper, so that the resolved folder passes the limit of 4096.
  const down = Array(10).fill("d".repeat(250)).join("/");
  let short = f.at("deep");
  for (let i = 0; i < 2; i++) {
    mkdirSync(`${short}/${down}`, { recursive: true });
    symlinkSync(down, `${short}/s`);
    short += "/s";
  }
  symlinkSync(f.at("app"), `${short}/in`);
  const config = { ...hostConfig(), containerPath: `${short}/in/podman`, containerEngine: "podman" };
  const path = f.write("config.json", JSON.stringify(config));
  assert.throws(() => loadHostConfig(path, f.at("app")), fails("INVALID_HOST_CONFIG"));
});

test("loadHostConfig resolves the project root as the system does", (t) => {
  const f = folder(t);
  f.write("app/sub/keep", "");
  symlinkSync(f.at("app/sub"), f.at("into"));
  // "into/.." is app. Read as text it is the parent of app, which also holds this tool.
  const path = f.write("config.json", JSON.stringify({ ...hostConfig(), z3Path: f.at("tool") }));
  assert.equal(loadHostConfig(path, `${f.dir}/into/..`).z3Path, f.at("tool"));
});

test("loadHostConfig follows as many links as the system does", (t) => {
  const f = folder(t);
  f.write("app/keep", "");
  symlinkSync(f.at("app/keep"), f.at("40"));
  for (let i = 39; i > 0; i--) symlinkSync(f.at(`${i + 1}`), f.at(`${i}`));
  // Forty links are as many as Linux follows, and one more is refused. That the forty lead to the end is asked
  // of realpath(3), which follows them one at a time: the kernel can start a walk again, for a change anywhere,
  // and then counts the links a second time, so that it sometimes refuses an open of these forty with ELOOP.
  assert.equal(realpathSync.native(f.at("1")), f.at("app/keep"));
  symlinkSync(f.at("1"), f.at("0"));
  assert.throws(() => readFileSync(f.at("0")), { code: "ELOOP" });
  const path = f.write("config.json", JSON.stringify({ ...hostConfig(), z3Path: f.at("1") }));
  assert.throws(() => loadHostConfig(path, f.at("app")), fails("INVALID_HOST_CONFIG"));
});

// Node reads such a byte as U+FFFD, and so would open the empty folder that really has that name.
test("checkTools reports a name in the Java folder that is not valid UTF-8 as a mismatch", async (t) => {
  const s = installation(t);
  mkdirSync(s.at("jdk/lib/\ufffd"));
  const hidden = Buffer.concat([Buffer.from(`${s.at("jdk/lib")}/`), Buffer.from([0xff])]);
  mkdirSync(hidden);
  writeFileSync(Buffer.concat([hidden, Buffer.from("/evil.so")]), "evil");
  assert.deepEqual(await states(s), { ...allOk, java: "mismatch" });
});

test("typescriptDigest with a limit counts the entries and bytes of both folders together", async (t) => {
  const s = installation(t);
  const { typescript, typescriptPlatform } = s.installed;
  // lib, lib/x.js, package.json and lib, lib/tsc: 5 entries with 5 bytes.
  const digest = (bytes: number, entries: number) => typescriptDigest(typescript, typescriptPlatform, { bytes, entries });
  const over = { code: "EFBIG", message: /more than .* MiB or .* files, folders and links/ };
  assert.equal(await digest(5, 5), s.lock.tools.typescript.sha256);
  await assert.rejects(digest(4, 5), over);
  await assert.rejects(digest(5, 4), over);
});

test("typescriptDigest stops at the limit for a file that grows while it is read", async (t) => {
  const s = installation(t);
  const { typescript, typescriptPlatform } = s.installed;
  // As if every file had grown since its size was asked.
  const stat = fs.promises.stat;
  const mock = t.mock.method(fs.promises, "stat", async (path: string) =>
    Object.assign(await stat(path), { size: 0 }));
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  await assert.rejects(typescriptDigest(typescript, typescriptPlatform, { bytes: 4, entries: 5 }), { code: "EFBIG" });
});

test("checkTools hashes our own packages without a limit", async (t) => {
  const s = installation(t);
  const large = s.at("nm/typescript/large");
  writeFileSync(large, "");
  truncateSync(large, (1 << 29) + 1);
  const [typescript] = await checkTools(s.lock, s.config, s.installed);
  assert.equal(typescript!.state, "mismatch");
  assert.match(typescript!.sha256!, /^[0-9a-f]{64}$/);
});

test("typescriptDigest reads nothing of a file that is over the limit", async (t) => {
  const s = installation(t);
  const large = s.at("nm/typescript/large");
  writeFileSync(large, "");
  truncateSync(large, 1 << 20);
  const read = t.mock.method(fs, "createReadStream");
  syncBuiltinESMExports();
  t.after(() => {
    read.mock.restore();
    syncBuiltinESMExports();
  });
  await assert.rejects(typescriptDigest(s.installed.typescript, s.installed.typescriptPlatform, { bytes: 100, entries: 20 }), { code: "EFBIG" });
  assert.ok(read.mock.calls.every((call) => String(call.arguments[0]) !== large));
});

test("checkEnv says what a run would do with the compiler, and is not ready when it would refuse", async (t) => {
  const s = environment(t);
  const check = async (config: object) => {
    s.write("xdg/viper-ts/config.json", JSON.stringify({ ...s.config, ...config }));
    const { report, exitCode } = await checkEnv(s.options());
    assert.ok("tools" in report, JSON.stringify(report));
    assert.equal(loadSchema("command-output")(report), null);
    const tool = report.tools.find((one) => one.name === "confine")!;
    return [report.confinement.compiler, tool.state, report.ready, exitCode];
  };
  assert.deepEqual(await check({}), ["confined", "ok", true, 0]);
  assert.deepEqual(await check({ allowUnconfinedCompiler: true }), ["confined", "ok", true, 0]);
  assert.deepEqual(await check({ confinePath: undefined }), ["unavailable", "missing", false, 3]);
  assert.deepEqual(await check({ confinePath: undefined, allowUnconfinedCompiler: true }), ["unconfined", "missing", true, 0]);
  const other = s.write("viper-confine", "#!/bin/sh\n");
  assert.deepEqual(await check({ confinePath: other, allowUnconfinedCompiler: true }), ["unavailable", "mismatch", false, 3]);
});

// What check-env says of the launcher, with the settings `config`.
async function launcherUsed(s: ReturnType<typeof environment>, config: object) {
  s.write("xdg/viper-ts/config.json", JSON.stringify({ ...s.config, ...config }));
  const { report, exitCode } = await checkEnv(s.options());
  assert.ok("tools" in report, JSON.stringify(report));
  assert.equal(loadSchema("command-output")(report), null);
  const tool = report.tools.find((one) => one.name === "confine")!;
  return { said: [report.confinement.compiler, tool.state, tool.source, report.ready, exitCode], report };
}

// The launcher of this computer, put where the package keeps its own.
function packaged(s: ReturnType<typeof environment>, mode = 0o755) {
  s.write("nm/viper-ts/prebuilt/linux-x64/viper-confine", "", mode);
  writeFileSync(s.installed.launcher, readFileSync(s.config.confinePath!));
  return s.installed.launcher;
}

test("without confinePath the launcher of the package is used, and check-env says so", async (t) => {
  const s = environment(t);
  const path = packaged(s);
  assert.deepEqual((await launcherUsed(s, { confinePath: undefined })).said, ["confined", "ok", "packaged", true, 0]);
  const tools = await checkTools(s.lock, { ...s.config, confinePath: undefined }, s.installed);
  assert.equal(tools.find((tool) => tool.name === "confine")!.path, path);
});

test("an explicit confinePath wins over the launcher of the package, also where it leads to no file", async (t) => {
  const s = environment(t);
  // A changed launcher in the package is not looked at.
  s.write("nm/viper-ts/prebuilt/linux-x64/viper-confine", "#!/bin/sh\n", 0o755);
  assert.deepEqual((await launcherUsed(s, {})).said, ["confined", "ok", "configured", true, 0]);
  packaged(s);
  assert.deepEqual((await launcherUsed(s, { confinePath: s.at("none") })).said, ["unavailable", "missing", "configured", false, 3]);
});

test("a missing or changed launcher of the package fails closed", async (t) => {
  const s = environment(t);
  const none = await launcherUsed(s, { confinePath: undefined });
  assert.deepEqual(none.said, ["unavailable", "missing", "packaged", false, 3]);
  assert.match(none.report.compilerFailure!, /^the npm package has no viper-confine and confinePath is not set/);
  s.write("nm/viper-ts/prebuilt/linux-x64/viper-confine", "#!/bin/sh\n", 0o755);
  const changed = await launcherUsed(s, { confinePath: undefined, allowUnconfinedCompiler: true });
  assert.deepEqual(changed.said, ["unavailable", "mismatch", "packaged", false, 3]);
  const tools = await checkTools(s.lock, { ...s.config, confinePath: undefined }, s.installed);
  assert.throws(() => requireTools(tools), { reasonCode: "TOOL_HASH_MISMATCH", message: "Tool confine: mismatch, the viper-confine of the npm package" });
});

test("a launcher that is not executable fails closed and says so", async (t) => {
  const s = environment(t);
  packaged(s, 0o644);
  const found = await launcherUsed(s, { confinePath: undefined });
  assert.deepEqual(found.said, ["unavailable", "ok", "packaged", false, 3]);
  assert.equal(found.report.compilerFailure, "the viper-confine of the npm package is not executable");
  s.write("plain", "", 0o644);
  writeFileSync(s.at("plain"), readFileSync(s.config.confinePath!));
  const configured = await launcherUsed(s, { confinePath: s.at("plain") });
  assert.equal(configured.report.compilerFailure, "the viper-confine at confinePath is not executable");
});
