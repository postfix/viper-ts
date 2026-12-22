import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadSchema } from "../../src/json.ts";
import {
  checkContainerEngine, checkEnv, checkTools, containerEnvironment, hostConfigPath, loadHostConfig, loadLockFile,
  requireTools, toolchainUsed,
} from "../../src/toolchain.ts";
import type { CheckEnvOptions, HostConfig, LockFile } from "../../src/toolchain.ts";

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
  for (const config of [hostConfig(), full]) {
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
    { ...hostConfig(), containerPath: "/usr/bin/podman" },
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
  };
  f.write("jdk/B", "upper");
  f.write("jdk/a.txt", "dot");
  f.write("jdk/a/b", "slash");
  symlinkSync(f.write("outside", "outside"), f.at("jdk/link"));
  symlinkSync(f.at("jdk/a"), f.at("jdk/linked-folder"));
  f.write("nm/typescript/lib/x.js", "x");
  f.write("nm/typescript/package.json", "p");
  f.write("nm/@typescript/typescript-linux-x64/lib/tsc", "tsc");
  const installed = {
    typescript: f.at("nm/typescript"),
    typescriptPlatform: f.at("nm/@typescript/typescript-linux-x64"),
    node: f.write("node", "node"),
  };
  const lock: LockFile = {
    ...(lockFile() as LockFile),
    tools: {
      typescript: {
        version: "7.1.2",
        sha256: digest(["@typescript/typescript-linux-x64/lib/tsc", "tsc"], ["typescript/lib/x.js", "x"], ["typescript/package.json", "p"]),
      },
      node: { version: "24.24.0", sha256: h("node") },
      java: { version: "21", sha256: digest(["B", "upper"], ["a.txt", "dot"], ["a/b", "slash"], ["bin/java", "java"]) },
      runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
      z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
    },
  };
  return { ...f, config, installed, lock };
}

const states = async (s: ReturnType<typeof installation>) =>
  Object.fromEntries((await checkTools(s.lock, s.config, s.installed)).map((tool) => [tool.name, tool.state]));
const allOk = { typescript: "ok", node: "ok", java: "ok", runner: "ok", z3: "ok" };

test("checkTools gets the locked hashes, with the version and the path to run", async (t) => {
  const s = installation(t);
  const tools = await checkTools(s.lock, s.config, s.installed);
  assert.deepEqual(tools.map((tool) => tool.name), ["typescript", "node", "java", "runner", "z3"]);
  for (const tool of tools) {
    const pin = s.lock.tools[tool.name]!;
    assert.deepEqual([tool.state, tool.version, tool.sha256], ["ok", pin.version, pin.sha256], tool.name);
  }
  assert.deepEqual(tools.map((tool) => tool.path), [undefined, s.installed.node, s.config.javaPath, s.config.runnerJarPath, s.config.z3Path]);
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
  assert.deepEqual(tools.map((tool) => tool.state), ["mismatch", "ok", "mismatch", "ok", "mismatch"]);
  assert.equal(tools[4]!.sha256, h("other"));
  assert.throws(() => requireTools(tools), fails("TOOL_HASH_MISMATCH"));
});

test("checkTools reports a missing tool, also a runner without a lock entry", async (t) => {
  const s = installation(t);
  rmSync(s.config.z3Path);
  rmSync(s.installed.typescriptPlatform, { recursive: true });
  delete s.lock.tools.runner;
  const tools = await checkTools(s.lock, { ...s.config, javaPath: s.at("none/bin/java") }, s.installed);
  assert.deepEqual(tools.map((tool) => tool.state), ["missing", "ok", "missing", "missing", "missing"]);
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
  for (const javaPath of [s.config.z3Path, s.write("jdk/java", "java")]) {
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

function environment(t: TestContext) {
  const s = installation(t);
  const config = { ...s.config, ...engine(s, "podman version 5.4.2") };
  const options = (more: Partial<CheckEnvOptions> = {}): CheckEnvOptions => ({
    lockPath: s.write("lock.json", JSON.stringify(s.lock)),
    host: { XDG_CONFIG_HOME: s.at("xdg") },
    installed: s.installed,
    probeReplay: async () => undefined,
    platform: "linux-x64",
    ...more,
  });
  s.write("xdg/viper-ts/config.json", JSON.stringify(config));
  return { ...s, config, options };
}

const entry = (s: ReturnType<typeof installation>, name: "typescript" | "node" | "java" | "runner" | "z3") =>
  ({ name, state: "ok", version: s.lock.tools[name]!.version, sha256: s.lock.tools[name]!.sha256 });

test("checkEnv reports ready with exit code 0 and probes replay with the engine and image", async (t) => {
  const s = environment(t);
  const probed: unknown[] = [];
  const result = await checkEnv(s.options({ probeReplay: async (...args) => void probed.push(args) }));
  assert.deepEqual(result, {
    exitCode: 0,
    report: {
      ready: true,
      profile: "m1",
      replay: "available",
      tools: (["typescript", "node", "java", "runner", "z3"] as const).map((name) => entry(s, name)),
    },
  });
  assert.deepEqual(probed, [[{ name: "podman", version: "5.4.2", path: s.config.containerPath, env: {} }, s.lock.replayImage]]);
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
    [{ configPath: s.write("no-container.json", JSON.stringify({ ...s.config, containerPath: undefined })) }, "not_configured"],
  ];
  for (const [more, replayReason] of cases) {
    const { report, exitCode } = await checkEnv(s.options(more));
    assert.deepEqual([exitCode, report.ready], [0, true], replayReason);
    assert.ok("replay" in report);
    assert.deepEqual([report.replay, report.replayReason], ["unavailable", replayReason]);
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

test("checkEnv gives only the reason code when it cannot check the tools", async (t) => {
  const s = environment(t);
  const cases: [Partial<CheckEnvOptions>, string][] = [
    [{ platform: "linux-arm64" }, "UNSUPPORTED_PLATFORM"],
    [{ platform: "darwin-x64" }, "UNSUPPORTED_PLATFORM"],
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

test("toolchainUsed records the tools that were reached, in the form of its schema", async (t) => {
  const s = installation(t);
  const validate = loadSchema("toolchain-used");
  const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
  assert.deepEqual(toolchainUsed({}), { schemaVersion: 1, viperTs: version });

  s.write("z3", "other");
  const full = toolchainUsed({
    lock: s.lock,
    tools: await checkTools(s.lock, s.config, s.installed),
    engine: { name: "podman", version: "5.4.2", path: "/usr/bin/podman", env: { HOME: "/h" } },
    semanticsDigest: HEX,
  });
  const { url: _, ...runner } = s.lock.tools.runner!;
  assert.deepEqual(full, {
    schemaVersion: 1,
    viperTs: version,
    typescript: s.lock.tools.typescript,
    node: s.lock.tools.node,
    java: s.lock.tools.java,
    runner,
    silicon: s.lock.sources.silicon,
    silver: s.lock.sources.silver,
    replayImage: s.lock.replayImage,
    containerEngine: { name: "podman", version: "5.4.2" },
    semanticsDigest: HEX,
  });
  assert.equal(validate(full), null);
  assert.equal(validate(toolchainUsed({})), null);
  for (const bad of [{ ...full, extra: 1 }, { ...full, z3: { version: "1" } }, { ...full, schemaVersion: 2 }]) {
    assert.notEqual(validate(bad), null);
  }
});
