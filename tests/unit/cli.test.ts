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
function setup(t: TestContext, more: object = {}, java = "java") {
  const f = folder(t);
  const config = {
    schemaVersion: 1,
    javaPath: f.write("jdk/bin/java", java, 0o755),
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
function program(f: ReturnType<typeof folder>, files: Record<string, string> = {}, java = "java") {
  cpSync(join(REPOSITORY, "src"), f.at("program/src"), { recursive: true });
  cpSync(join(REPOSITORY, "schemas"), f.at("program/schemas"), { recursive: true });
  cpSync(join(REPOSITORY, "semantics"), f.at("program/semantics"), { recursive: true });
  cpSync(join(REPOSITORY, "package.json"), f.at("program/package.json"));
  symlinkSync(join(REPOSITORY, "node_modules"), f.at("program/node_modules"));
  const lock = {
    ...realLock,
    tools: {
      ...realLock.tools,
      // The design's rule for a folder, written out for the two files.
      java: { version: "21", sha256: h(`${h(java)} bin/java\n${h("modules")} lib/modules\n`) },
      runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
      z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
    },
  };
  f.write("program/toolchain.lock.json", JSON.stringify(lock));
  for (const [path, content] of Object.entries(files)) f.write(`program/${path}`, content);
  return f.at("program");
}

function start(args: string[], env: Record<string, string>, root = REPOSITORY, cwd?: string) {
  const child = spawn(process.execPath, [join(root, "src/cli.ts"), ...args], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    // So that a defect fails the test and leaves no process.
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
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
async function output(args: string[], env: Record<string, string>, root?: string, cwd?: string) {
  const { exitCode, stdout, stderr } = await start(args, env, root, cwd).ended;
  assert.match(stdout, /^[^\n]+\n$/, stderr);
  const value = JSON.parse(stdout);
  assert.equal(validate(value), null, stdout);
  return { exitCode, value };
}

test("a wrong command line gives INVALID_ARGUMENTS, says what is wrong, and exits with 2", async (t) => {
  const f = folder(t);
  const lines: [string[], string][] = [
    [[], "Missing command"],
    [["--json"], "Missing command"],
    [["prove", "--project", "x"], "Unknown command: prove"],
    [["check-env", "x"], "Unexpected argument: x"],
    [["check-env", "--nope"], "Unknown option: --nope"],
    [["-x", "check-env"], "Unknown option: -x"],
    [["check-env", "--json=1"], "--json takes no value"],
  ];
  await Promise.all(
    lines.map(async ([args, message]) => {
      assert.deepEqual(await output(args, { TMPDIR: f.at("tmp") }), {
        exitCode: 2,
        value: { status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS", message },
      });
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

test("NODE_PATH does not decide where the TypeScript package is found", async (t) => {
  const s = setup(t);
  const root = program(s);
  // Every installed package but TypeScript, which is then only where NODE_PATH points.
  rmSync(join(root, "node_modules"));
  mkdirSync(join(root, "node_modules"));
  for (const name of readdirSync(join(REPOSITORY, "node_modules"))) {
    if (name === "typescript" || name === "@typescript") continue;
    symlinkSync(join(REPOSITORY, "node_modules", name), join(root, "node_modules", name));
  }
  const { value } = await output(["check-env"], { ...s.env, NODE_PATH: join(REPOSITORY, "node_modules") }, root);
  assert.equal(value.tools[0].state, "missing");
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

test("a relative TMPDIR reaches programs as an absolute path", async (t) => {
  const f = folder(t);
  const s = setup(t, engine(f, "exit 1"));
  await output(["check-env"], { ...s.env, TMPDIR: "tmp" }, undefined, s.dir);
  assert.match(readFileSync(f.at("seen"), "utf8"), new RegExp(`^TMPDIR=${s.at("tmp")}/viper-ts-[^/]+/tmp$`, "m"));
});

test("SIGTERM during a check gives exit code 143, no output, and leaves nothing", async (t) => {
  // The engine leads its own process group, which the time limit of the command does
  // not reach. Registered before the folders, so that its ID can still be read.
  let seen = "";
  t.after(() => {
    try {
      process.kill(Number(readFileSync(seen, "utf8").split("\n")[0]), "SIGKILL");
    } catch {
      // It was stopped, as the test expects.
    }
  });
  const f = folder(t);
  seen = f.at("seen");
  const s = setup(t, engine(f, "exec sleep 60"));
  const { child, ended } = start(["check-env"], s.env);
  while (!existsSync(seen) && child.exitCode === null && child.signalCode === null) await new Promise((done) => setTimeout(done, 20));
  child.kill("SIGTERM");
  const { exitCode, stdout } = await ended;
  assert.deepEqual([exitCode, stdout], [143, ""]);
  assert.deepEqual(readdirSync(s.at("tmp")), []);
  const pid = Number(readFileSync(f.at("seen"), "utf8").split("\n")[0]);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

// An engine that answers as Podman does. `run` prints what the harness would print.
function replayEngine(f: ReturnType<typeof folder>, { inspect = "exit 0", run = "" }) {
  const script = `#!/bin/sh
echo "$@" >> ${f.at("calls")}
case "$1" in
  --version) echo "podman version 1" ;;
  image) ${inspect} ;;
  run) ${run} ;;
esac
`;
  return { containerPath: f.write("engine", script, 0o755), containerEngine: "podman" };
}

const line = (value: string) => `echo '{"index":0,"returned":{"type":"bigint","value":"${value}"}}'`;

test("check-env reports what the image and harness checks of the engine give", async (t) => {
  const cases: [Parameters<typeof replayEngine>[1], string, string | undefined][] = [
    [{ inspect: "exit 1" }, "unavailable", "image_missing"],
    [{ run: line("8") }, "unavailable", "test_run_failed"],
    [{ run: line("7") }, "available", undefined],
  ];
  for (const [behavior, replay, reason] of cases) {
    const f = folder(t);
    const s = setup(t, replayEngine(f, behavior));
    const { exitCode, value } = await output(["check-env"], s.env, program(s));
    assert.deepEqual([exitCode, value.ready, value.replay, value.replayReason], [0, true, replay, reason]);
    assert.deepEqual(readdirSync(s.at("tmp")), []);
  }
});

test("SIGTERM during the test run removes the container and every folder", async (t) => {
  let started = "";
  t.after(() => {
    try {
      process.kill(Number(readFileSync(started, "utf8")), "SIGKILL");
    } catch {
      // It was stopped, as the test expects.
    }
  });
  const f = folder(t);
  started = f.at("started");
  const s = setup(t, replayEngine(f, { run: `echo $$ > ${f.at("pid")}; mv ${f.at("pid")} ${started}; exec sleep 60` }));
  const { child, ended } = start(["check-env"], s.env);
  while (!existsSync(started) && child.exitCode === null && child.signalCode === null) {
    await new Promise((done) => setTimeout(done, 20));
  }
  child.kill("SIGTERM");
  const { exitCode, stdout } = await ended;
  assert.deepEqual([exitCode, stdout], [143, ""]);
  assert.deepEqual(readdirSync(s.at("tmp")), []);
  const calls = readFileSync(f.at("calls"), "utf8");
  const [, name] = /^run .*--name=(\S+)/m.exec(calls)!;
  assert.match(calls, new RegExp(`^rm --force --time=0 ${name}$`, "m"));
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

test("a signal just before a check ends or fails is not lost", async (t) => {
  const report = '{ report: { ready: false, reasonCode: "INTERNAL_ERROR" }, exitCode: 3 }';
  const kill = 'process.kill(process.pid, "SIGTERM");';
  for (const end of [
    `${kill} return ${report};`,
    `${kill} throw new Error("at once");`,
    // From a file system callback: Node has already asked for signals in this turn,
    // so that only the second turn sees this one.
    `const { stat } = await import("node:fs");
     return new Promise((done) => stat("/", () => { ${kill} done(${report}); }));`,
  ]) {
    const s = setup(t);
    const root = program(s, toolchain(end));
    const { exitCode, stdout } = await start(["check-env"], s.env, root).ended;
    assert.deepEqual([exitCode, stdout], [143, ""], end);
    assert.deepEqual(readdirSync(s.at("tmp")), []);
  }
});

test("a failure after the output prints no second JSON object", async (t) => {
  const s = setup(t);
  const root = program(s, toolchain(`
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (text) => {
      process.stdout.write = write;
      setImmediate(() => { throw new Error("after the output"); });
      return write(text);
    };
    setInterval(() => {}, 1000);
    return { report: { ready: false, reasonCode: "INVALID_LOCK_FILE" }, exitCode: 3 };`));
  assert.deepEqual(await output(["check-env"], s.env, root), {
    exitCode: 3,
    value: { ready: false, reasonCode: "INVALID_LOCK_FILE" },
  });
});

test("a report that cannot be written as JSON gives INTERNAL_ERROR", async (t) => {
  const s = setup(t);
  assert.deepEqual(await output(["check-env"], s.env, program(s, toolchain("return { report: { ready: 1n }, exitCode: 0 };"))), {
    exitCode: 3,
    value: { ready: false, reasonCode: "INTERNAL_ERROR" },
  });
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
  const names = ["typescript", "node", "java", "runner", "z3"];
  const tools = names.map((name) => ({ name, state: "ok", version: "1", sha256: "0".repeat(64) }));
  const report = { ready: true, profile: "m1", replay: "available", tools };
  const but = (index: number, tool: object) => tools.map((original, i) => (i === index ? tool : original));
  const unpinned = { name: "runner", state: "missing" };
  assert.equal(validate(report), null);
  assert.equal(validate({ ...report, ready: false, tools: but(3, unpinned) }), null);
  const bad = [
    { ...report, extra: 1 },
    { ...report, tools: tools.slice(1) },
    { ...report, tools: [...tools, tools[4]] },
    { ...report, tools: Array(5).fill(tools[4]) },
    { ...report, replay: "unavailable" },
    { ...report, replayReason: "image_missing" },
    { ...report, ready: false },
    { ...report, tools: but(3, unpinned) },
    { ...report, ready: false, tools: but(4, { name: "z3", state: "missing" }) },
    { ...report, ready: false, tools: but(4, { name: "z3", state: "missing", version: "1", sha256: "0".repeat(64) }) },
    { ...report, tools: but(4, { name: "z3", state: "ok", version: "1" }) },
    { ready: true, reasonCode: "INTERNAL_ERROR" },
    { ready: false, reasonCode: "TOOL_MISSING" },
    { status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS" },
  ];
  for (const value of bad) assert.notEqual(validate(value), null, JSON.stringify(value));
});

const VERIFY = ["verify", "--project", "app/tsconfig.json", "--contracts", "app/contracts.json", "--out", "out"];

test("a wrong verify command line gives INVALID_ARGUMENTS and writes nothing", async (t) => {
  const f = folder(t);
  const range = "--timeout-ms must be a whole number from 1000 to 3600000";
  const lines: [string[], string][] = [
    [["verify"], "--project is missing"],
    [VERIFY.slice(0, 5), "--out is missing"],
    [[...VERIFY, "x"], "Unexpected argument: x"],
    [[...VERIFY, "--json"], "Unknown option: --json"],
    [[...VERIFY, "--lock-path", "x"], "Unknown option: --lock-path"],
    [[...VERIFY, "--witnesses"], "--witnesses needs a value"],
    [[...VERIFY, "--witnesses", "--timeout-ms", "1000"], "--witnesses needs a value"],
    [[...VERIFY, "--out=other"], "--out is given twice"],
    [["verify", "--project", "app", ...VERIFY.slice(3)], "--project must name a file that ends in .json"],
    ...["999", "3600001", "1000.5", "1e4", "-1", "x"].map((value): [string[], string] => [[...VERIFY, `--timeout-ms=${value}`], range]),
  ];
  await Promise.all(
    lines.map(async ([args, message]) => {
      assert.deepEqual(await output(args, { TMPDIR: f.at("tmp") }, undefined, f.dir), {
        exitCode: 2,
        value: { status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS", message },
      }, args.join(" "));
    }),
  );
  assert.deepEqual(readdirSync(f.dir), ["tmp"]);
});

// Stands for Java with the runner: it reports every method and function of the program as checked.
const JAVA = `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs");
const value = (name) => process.argv[process.argv.indexOf(name) + 1];
const checkedMembers = [...readFileSync(value("--input"), "utf8").matchAll(/^(?:method|function) (\\w+)/gm)].map((found) => found[1]);
const { siliconOptions: options } = JSON.parse(readFileSync(value("--config"), "utf8"));
writeFileSync(value("--output"), JSON.stringify(
  { schemaVersion: 1, outcome: "success", siliconVersion: "1", options, checkedMembers, errors: [], elapsedMs: 1 }));
`;

function project(f: ReturnType<typeof folder>) {
  f.write("app/tsconfig.json", "{}");
  f.write("app/src/abs.ts", "export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n");
  const target = { file: "src/abs.ts", symbol: "abs", requires: [], ensures: ["result >= 0n"], effects: [], invariants: [] };
  f.write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets: [target] }));
  symlinkSync(join(REPOSITORY, "node_modules"), f.at("node_modules"));
}

test("verify prints the result, exits with 0, and leaves no temporary folder", { timeout: 600_000 }, async (t) => {
  const s = setup(t, {}, JAVA);
  const root = program(s, {}, JAVA);
  project(s);
  const first = await output([...VERIFY, "--timeout-ms", "1000"], s.env, root, s.dir);
  assert.deepEqual(first, {
    exitCode: 0,
    value: {
      status: "PROVED", reasonCode: null, diagnostics: [], receipt: s.at("out/receipt.json"),
      targets: [{ file: "src/abs.ts", symbol: "abs", status: "PROVED", reasonCode: null }],
    },
  });
  assert.deepEqual(JSON.parse(readFileSync(s.at("out/receipt.json"), "utf8")).options, { timeoutMs: 1000 });
  const again = await output(VERIFY, s.env, root, s.dir);
  assert.deepEqual([again.exitCode, again.value.reasonCode, again.value.receipt], [2, "OUTPUT_EXISTS", null]);
  assert.deepEqual(readdirSync(s.at("tmp")), []);
});

test("verify gives an exit code of 3 and its own result shape when something unexpected happens", async (t) => {
  const s = setup(t);
  const root = program(s, { "src/verify.ts": 'export async function verify() { throw new Error("broken"); }\n' });
  const { exitCode, value } = await output(VERIFY, s.env, root, s.dir);
  assert.deepEqual([exitCode, value.status, value.reasonCode, value.receipt, value.targets], [3, "TOOL_ERROR", "INTERNAL_ERROR", null, []]);
  assert.deepEqual(readdirSync(s.at("tmp")), []);
});

test("a wrong reproduce command line gives INVALID_ARGUMENTS", async (t) => {
  const f = folder(t);
  const range = "--timeout-ms must be a whole number from 1000 to 3600000";
  const lines: [string[], string][] = [
    [["reproduce"], "--bundle is missing"],
    [["reproduce", "out"], "Unexpected argument: out"],
    [["reproduce", "--bundle"], "--bundle needs a value"],
    [["reproduce", "--bundle", "a", "--bundle", "b"], "--bundle is given twice"],
    [["reproduce", "--bundle", "a", "--lock-path", "x"], "Unknown option: --lock-path"],
    [["reproduce", "--bundle", "a", "--timeout-ms", "999"], range],
  ];
  await Promise.all(
    lines.map(async ([args, message]) => {
      assert.deepEqual(await output(args, { TMPDIR: f.at("tmp") }, undefined, f.dir), {
        exitCode: 2,
        value: { status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS", message },
      }, args.join(" "));
    }),
  );
  assert.deepEqual(readdirSync(f.dir), ["tmp"]);
});

test("reproduce repeats the bundle of verify and prints a match, or the difference of a folder that is none", { timeout: 600_000 }, async (t) => {
  const s = setup(t, {}, JAVA);
  const root = program(s, {}, JAVA);
  project(s);
  await output(VERIFY, s.env, root, s.dir);
  assert.deepEqual(await output(["reproduce", "--bundle", "out"], s.env, root, s.dir),
    { exitCode: 0, value: { result: "match", differences: [] } });
  assert.deepEqual(await output(["reproduce", "--bundle", "app", "--timeout-ms", "1000"], s.env, root, s.dir),
    { exitCode: 1, value: { result: "mismatch", differences: [{ target: null, item: "bundle" }] } });
  assert.deepEqual(readdirSync(s.at("tmp")), []);
});

test("reproduce gives an exit code of 3 and its own result shape when something unexpected happens", async (t) => {
  const s = setup(t);
  const root = program(s, { "src/reproduce.ts": 'export async function reproduce() { throw new Error("broken"); }\n' });
  assert.deepEqual(await output(["reproduce", "--bundle", "x"], s.env, root, s.dir),
    { exitCode: 3, value: { status: "TOOL_ERROR", reasonCode: "INTERNAL_ERROR" } });
  assert.deepEqual(readdirSync(s.at("tmp")), []);
});

test("SIGTERM during reproduce gives exit code 143, no output, and leaves nothing", { timeout: 600_000 }, async (t) => {
  const f = folder(t);
  // Java hangs, and says so, once the file `hang` is there.
  const java = `#!${process.execPath}
const { existsSync, writeFileSync } = require("node:fs");
if (existsSync(${JSON.stringify(f.at("hang"))})) {
  writeFileSync(${JSON.stringify(f.at("hanging"))}, "");
  setInterval(() => {}, 1000);
} else {
${JAVA.slice(JAVA.indexOf("\n") + 1)}}
`;
  const s = setup(t, {}, java);
  const root = program(s, {}, java);
  project(s);
  await output(VERIFY, s.env, root, s.dir);
  f.write("hang", "");
  const { child, ended } = start(["reproduce", "--bundle", "out"], s.env, root, s.dir);
  while (!existsSync(f.at("hanging"))) {
    assert.equal(child.exitCode, null, "reproduce ended before the proof started");
    await new Promise((done) => setTimeout(done, 20));
  }
  child.kill("SIGTERM");
  const { exitCode, stdout } = await ended;
  assert.deepEqual([exitCode, stdout], [143, ""]);
  assert.deepEqual(readdirSync(s.at("tmp")), []);
});
