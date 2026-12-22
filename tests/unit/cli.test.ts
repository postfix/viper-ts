import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSchema } from "../../src/json.ts";

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const validate = loadSchema("command-output");
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const realLock = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));

function folder(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-cli-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string, mode = 0o644) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content, { mode });
    return at(path);
  };
  mkdirSync(at("tmp"));
  return { dir, at, write };
}

// Stand-in Java, Z3 and runner, and a host configuration that names them.
function setup(t: TestContext, more: object = {}) {
  const f = folder(t);
  const config = {
    schemaVersion: 1,
    javaPath: f.write("jdk/bin/java", "java"),
    runnerJarPath: f.write("runner.jar", "runner"),
    z3Path: f.write("z3", "z3"),
    ...more,
  };
  f.write("jdk/lib/modules", "modules");
  f.write("home/.config/viper-ts/config.json", JSON.stringify(config));
  const env = { HOME: f.at("home"), TMPDIR: f.at("tmp") };
  return { ...f, env };
}

// A copy of the program, for what the command line must not be able to change: the
// lock file, which here pins the stand-in tools, and the modules.
function program(f: ReturnType<typeof folder>, files: Record<string, string> = {}) {
  cpSync(join(REPOSITORY, "src"), f.at("program/src"), { recursive: true });
  cpSync(join(REPOSITORY, "schemas"), f.at("program/schemas"), { recursive: true });
  cpSync(join(REPOSITORY, "package.json"), f.at("program/package.json"));
  symlinkSync(join(REPOSITORY, "node_modules"), f.at("program/node_modules"));
  const lock = {
    ...realLock,
    tools: {
      ...realLock.tools,
      // The design's rule for a folder, written out for the two files.
      java: { version: "21", sha256: h(`${h("java")} bin/java\n${h("modules")} lib/modules\n`) },
      runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
      z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
    },
  };
  f.write("program/toolchain.lock.json", JSON.stringify(lock));
  for (const [path, content] of Object.entries(files)) f.write(`program/${path}`, content);
  return f.at("program");
}

function start(args: string[], env: Record<string, string>, root = REPOSITORY) {
  const child = spawn(process.execPath, [join(root, "src/cli.ts"), ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (data) => (stdout += data));
  child.stderr.on("data", (data) => (stderr += data));
  const ended = new Promise<{ exitCode: number | null; stdout: string; stderr: string }>((done) =>
    child.on("close", (exitCode) => done({ exitCode, stdout, stderr })),
  );
  return { child, ended };
}

// The one line of output, which must match the schema.
async function output(args: string[], env: Record<string, string>, root?: string) {
  const { exitCode, stdout, stderr } = await start(args, env, root).ended;
  assert.match(stdout, /^[^\n]+\n$/, stderr);
  const value = JSON.parse(stdout);
  assert.equal(validate(value), null, stdout);
  return { exitCode, value };
}

test("a wrong command line gives INVALID_ARGUMENTS and exit code 2", async (t) => {
  const f = folder(t);
  const lines = [[], ["verify"], ["check-env", "x"], ["check-env", "--nope"], ["check-env", "--json=1"], ["--json"]];
  await Promise.all(
    lines.map(async (args) => {
      const { exitCode, value } = await output(args, { TMPDIR: f.at("tmp") });
      assert.equal(exitCode, 2, args.join(" "));
      assert.deepEqual([value.status, value.reasonCode], ["INPUT_ERROR", "INVALID_ARGUMENTS"]);
    }),
  );
});

test("check-env reports the tools with exit code 0, and --json changes nothing", async (t) => {
  const s = setup(t);
  const root = program(s);
  const first = await output(["check-env"], s.env, root);
  assert.equal(first.exitCode, 0);
  assert.equal(first.value.ready, true);
  assert.equal(first.value.profile, "m1");
  assert.deepEqual([first.value.replay, first.value.replayReason], ["unavailable", "not_configured"]);
  assert.deepEqual(first.value.tools.map((tool: { name: string; state: string }) => `${tool.name} ${tool.state}`), [
    "typescript ok", "node ok", "java ok", "runner ok", "z3 ok",
  ]);
  assert.deepEqual(await output(["check-env", "--json"], s.env, root), first);
  assert.deepEqual(readdirSync(s.at("tmp")), []);
});

test("check-env gives exit code 3 for a tool with the wrong hash", async (t) => {
  const s = setup(t);
  const root = program(s);
  s.write("z3", "other");
  const { exitCode, value } = await output(["check-env"], s.env, root);
  assert.deepEqual([exitCode, value.ready, value.tools[4].state], [3, false, "mismatch"]);
});

test("check-env gives INVALID_HOST_CONFIG for a broken or missing host configuration", async (t) => {
  const s = setup(t, { extra: true });
  for (const env of [s.env, { ...s.env, XDG_CONFIG_HOME: s.at("none") }]) {
    assert.deepEqual(await output(["check-env"], env), {
      exitCode: 3,
      value: { ready: false, reasonCode: "INVALID_HOST_CONFIG" },
    });
  }
  assert.deepEqual(readdirSync(s.at("tmp")), []);
});

test("check-env gives INVALID_LOCK_FILE for a broken lock file", async (t) => {
  const s = setup(t);
  const root = program(s, { "toolchain.lock.json": "{}" });
  assert.deepEqual(await output(["check-env"], s.env, root), {
    exitCode: 3,
    value: { ready: false, reasonCode: "INVALID_LOCK_FILE" },
  });
});

// The engine writes what it got to a file, and then does what the test asks for.
function engine(f: ReturnType<typeof folder>, then: string) {
  const script = `#!/bin/sh\n{ echo $$; env; } > ${f.at("seen.tmp")}\nmv ${f.at("seen.tmp")} ${f.at("seen")}\n${then}\n`;
  return { containerPath: f.write("engine", script, 0o755), containerEngine: "podman" };
}

test("check-env starts programs with a clean environment and its own temporary folder", async (t) => {
  const f = folder(t);
  const s = setup(t, engine(f, "exit 1"));
  const { value } = await output(["check-env"], { ...s.env, XDG_RUNTIME_DIR: "/run/x", SECRET: "x" });
  assert.equal(value.replayReason, "wrong_engine");
  const seen = Object.fromEntries(readFileSync(f.at("seen"), "utf8").trim().split("\n").slice(1).map((line) => line.split("=")));
  delete seen.PWD;
  assert.match(seen.TMPDIR, new RegExp(`^${s.at("tmp")}/viper-ts-[^/]+/tmp$`));
  assert.deepEqual({ ...seen, TMPDIR: "" }, {
    PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: "", HOME: s.at("home"), XDG_RUNTIME_DIR: "/run/x",
  });
});

test("SIGTERM during a check gives exit code 143, no output, and leaves nothing", async (t) => {
  const f = folder(t);
  const s = setup(t, engine(f, "exec sleep 600"));
  const { child, ended } = start(["check-env"], s.env);
  t.after(() => child.kill("SIGKILL"));
  while (!existsSync(f.at("seen")) && child.exitCode === null) await new Promise((done) => setTimeout(done, 20));
  child.kill("SIGTERM");
  const { exitCode, stdout } = await ended;
  assert.deepEqual([exitCode, stdout], [143, ""]);
  assert.deepEqual(readdirSync(s.at("tmp")), []);
  const pid = Number(readFileSync(f.at("seen"), "utf8").split("\n")[0]);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

// Stand-ins for toolchain.ts, for what no real input can bring about.
const toolchain = (body: string) => ({
  "src/toolchain.ts": `import { isInterrupted, onInterrupt } from "./process.ts";
export const LOCK_PATH = "";
export async function checkEnv() { ${body} }
`,
});

test("a check that ends or fails after a signal prints nothing", async (t) => {
  for (const end of ['return { report: { ready: false, reasonCode: "INTERNAL_ERROR" }, exitCode: 3 };', 'throw new Error("late");']) {
    const s = setup(t);
    // The slow cleanup keeps the process alive while the check still goes on.
    const root = program(s, toolchain(`
      onInterrupt(() => new Promise((done) => setTimeout(done, 200)));
      process.kill(process.pid, "SIGTERM");
      while (!isInterrupted()) await new Promise((done) => setImmediate(done));
      ${end}`));
    const { exitCode, stdout } = await start(["check-env"], s.env, root).ended;
    assert.deepEqual([exitCode, stdout], [143, ""], end);
    assert.deepEqual(readdirSync(s.at("tmp")), []);
  }
});

test("an unexpected exception gives INTERNAL_ERROR and exit code 3", async (t) => {
  for (const body of [
    'throw new Error("broken");',
    // Thrown from a callback, while something else would keep the process alive.
    'setInterval(() => {}, 1000); setImmediate(() => { throw new Error("broken"); }); return new Promise(() => {});',
  ]) {
    const s = setup(t);
    assert.deepEqual(await output(["check-env"], s.env, program(s, toolchain(body))), {
      exitCode: 3,
      value: { ready: false, reasonCode: "INTERNAL_ERROR" },
    });
    assert.deepEqual(readdirSync(s.at("tmp")), []);
  }
});

test("the output schema refuses what check-env never prints", () => {
  const tool = { name: "z3", state: "ok", version: "1", sha256: "0".repeat(64) };
  const report = { ready: true, profile: "m1", replay: "available", tools: Array(5).fill(tool) };
  assert.equal(validate(report), null);
  const bad = [
    { ...report, extra: 1 },
    { ...report, tools: [tool] },
    { ...report, replay: "unavailable" },
    { ...report, replayReason: "image_missing" },
    { ...report, tools: Array(5).fill({ ...tool, state: "missing" }) },
    { ...report, tools: Array(5).fill({ name: "z3", state: "ok", version: "1" }) },
    { ready: true, reasonCode: "INTERNAL_ERROR" },
    { ready: false, reasonCode: "TOOL_MISSING" },
    { status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS" },
  ];
  for (const value of bad) assert.notEqual(validate(value), null, JSON.stringify(value));
});
