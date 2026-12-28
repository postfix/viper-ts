import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { resultBytes } from "../../src/analysis.ts";
import type { Outcome, RunnerError, RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import { readBundle, type Bundle } from "../../src/evidence/bundle.ts";
import { recordedStart, replayInContainer, type ReplayRequest, type ReplayResult } from "../../src/evidence/container.ts";
import { replayTarget } from "../../src/evidence/replay.ts";
import type { Claim } from "../../src/evidence/receipt.ts";
import { run } from "../../src/process.ts";
import { report } from "../../src/report.ts";
import { differences, reproduce } from "../../src/reproduce.ts";
import { stripNodes } from "../../src/silver/map.ts";
import { shortened } from "../../src/terminal.ts";
import type { ContainerEngine } from "../../src/toolchain.ts";
import { receiptDiagnostics, verify, withoutHome, type VerifyOptions } from "../../src/verify.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const root = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-dh-core-cli-")));
after(() => rmSync(root, { recursive: true, force: true }));

function standIn(decide: (program: string, member: string) => { outcome?: Outcome; errors?: RunnerError[]; resultBytes?: Buffer | null } = () => ({})) {
  return async (input: RunnerInput): Promise<RunnerRun> => {
    const program = stripNodes(readFileSync(input.programPath, "utf8"));
    const members = [...program.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!).filter((name) => !/^m\d/.test(name));
    const member = members.at(-1)!;
    const given = decide(program, member);
    const errors = given.errors ?? (program.includes("assert false") && given.outcome === undefined
      ? [{ kind: "assert.failed", reason: "assertion.false", member, start: null, end: null, message: "" }]
      : []);
    const outcome = given.outcome ?? (errors.length > 0 ? "verification_failure" : "success");
    const budget = Math.ceil(input.timeoutMs / 1000);
    const options = ["--exhaleMode=1", `--z3Exe=${input.z3Path}`, `--timeout=${budget}`, `--tempDirectory=${input.workDir}`];
    const answered = outcome === "success" || outcome === "verification_failure";
    const result = answered
      ? { schemaVersion: 1 as const, outcome, siliconVersion: "1", options, checkedMembers: members, errors, elapsedMs: 1 }
      : null;
    return {
      start: { program: "<javaPath>", arguments: ["-jar", "<runnerJar>"], environment: {} },
      outcome,
      result,
      resultBytes: given.resultBytes !== undefined ? given.resultBytes : (result && Buffer.from(JSON.stringify(result))),
      failure: answered ? null : outcome,
      exitCode: answered ? 0 : null,
      elapsedMs: 5,
      budget,
      options,
      log: Buffer.from(`log of ${members.join()}`),
    };
  };
}

function setup(files: Record<string, string>, targets: object[], overrides: { javaPath?: string } = {}) {
  const dir = mkdtempSync(join(root, "p-"));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
    return at(path);
  };
  for (const [path, content] of Object.entries(files)) write(`app/${path}`, content);
  write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  const javaPath = overrides.javaPath ?? write("jdk/bin/java", "java");
  write("jdk/lib/modules", "modules");
  const host = {
    schemaVersion: 1,
    javaPath,
    runnerJarPath: write("runner.jar", "runner"),
    z3Path: write("z3", "z3"),
    allowUnconfinedCompiler: true,
  };
  const real = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));
  const nodeSha256 = createHash("sha256").update(readFileSync(process.execPath)).digest("hex");
  const lock = {
    ...real,
    tools: {
      ...real.tools,
      node: { ...real.tools.node, sha256: nodeSha256 },
      java: { version: "21", sha256: h(`${h("java")} bin/java\n${h("modules")} lib/modules\n`) },
      runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
      z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
    },
  };
  mkdirSync(at("work"));
  const options: VerifyOptions = {
    projectFile: at("app/tsconfig.json"),
    contracts: at("app/contracts.json"),
    out: at("out/run"),
    timeoutMs: 60_000,
    lockPath: write("lock.json", JSON.stringify(lock)),
    configPath: write("config.json", JSON.stringify(host)),
    host: {},
    workDir: at("work"),
    openCapabilities: ALL_CAPABILITIES,
    runner: standIn(),
  };
  return { at, options };
}

// 1. src-evidence-c1-p1-03: AbortSignal in run() and aborting in-flight inspect in limitProgram()
test("src-evidence-c1-p1-03: run() honors AbortSignal and replayInContainer() aborts stalled inspect", async () => {
  const controller = new AbortController();
  const started = performance.now();
  const timer = setTimeout(() => controller.abort(), 150);
  const result = await run({
    program: "/bin/sh",
    args: ["-c", "sleep 30"],
    cwd: root,
    timeoutMs: 30_000,
    maxOutputBytes: 1024,
    contain: "group",
    signal: controller.signal,
  });
  clearTimeout(timer);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 5000, `expected aborted run to settle quickly, took ${elapsed}ms`);
  assert.equal(result.exitCode, null);
  assert.equal(result.ended, "exit");

  // Pre-aborted signal resolves immediately without spawning.
  const pre = new AbortController();
  pre.abort();
  const immediate = await run({
    program: "/nonexistent/should-not-run",
    args: [],
    cwd: root,
    timeoutMs: 30_000,
    maxOutputBytes: 1024,
    contain: "group",
    signal: pre.signal,
  });
  assert.equal(immediate.exitCode, null);
  assert.equal(immediate.ended, "exit");

  // Fake container engine where `inspect` hangs for 30s while `run` exits after 1.3s (after POLL_MS=1000 triggers inspect).
  const dir = mkdtempSync(join(root, "engine-"));
  const inspectPidFile = join(dir, "inspect.pid");
  const script = join(dir, "fake-engine.sh");
  writeFileSync(script, `#!/bin/sh
cmd="$1"
if [ "$cmd" = "inspect" ]; then
  echo $$ > ${JSON.stringify(inspectPidFile)}
  sleep 30
  exit 0
fi
if [ "$cmd" = "run" ]; then
  sleep 1.3
  printf '{"index":0,"returned":{"type":"bigint","value":"7"}}\\n'
  exit 0
fi
if [ "$cmd" = "rm" ]; then
  exit 0
fi
exit 0
`);
  chmodSync(script, 0o755);
  const work = mkdtempSync(join(dir, "work-"));
  const engine: ContainerEngine = { name: "docker", version: "1.0", path: script, env: {} };
  const replayResult = await replayInContainer(engine, "test-image", {
    folder: work,
    module: Buffer.from("export function f(x) { return x; }\n"),
    export: "f",
    inputs: [[{ type: "bigint", value: "7" }]],
    timeoutMs: 5000,
    engineTimeoutMs: 5000,
  });
  assert.equal(replayResult.failure, null);
  assert.ok(existsSync(inspectPidFile), "expected inspect to have started during run");
  const inspectPid = Number(readFileSync(inspectPidFile, "utf8").trim());
  // Give the kernel a brief moment to reap the killed inspect process.
  await new Promise((r) => setTimeout(r, 150));
  let alive = true;
  try {
    process.kill(inspectPid, 0);
  } catch (error) {
    alive = (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
  assert.equal(alive, false, `stalled inspect process ${inspectPid} should have been killed`);
});

// 2. src-c1-p2-01: pre-exec executability check and sync-pipe barrier with memoryLimitBytes
test("src-c1-p2-01: memory-limited run rejects missing/non-executable binaries and closes fd 3 before exec", async () => {
  const dir = mkdtempSync(join(root, "exec-"));
  const nonExec = join(dir, "not-exec.sh");
  writeFileSync(nonExec, "#!/bin/sh\necho hi\n");
  chmodSync(nonExec, 0o644);

  await assert.rejects(
    run({ program: join(dir, "missing-bin"), args: [], cwd: dir, timeoutMs: 5000, maxOutputBytes: 1024, memoryLimitBytes: 64 * 1024 * 1024 }),
    (err: NodeJS.ErrnoException) => err.code === "ENOENT",
  );
  await assert.rejects(
    run({ program: nonExec, args: [], cwd: dir, timeoutMs: 5000, maxOutputBytes: 1024, memoryLimitBytes: 64 * 1024 * 1024 }),
    (err: NodeJS.ErrnoException) => err.code === "EACCES",
  );
  await assert.rejects(
    run({ program: "no-such-program-anywhere-xyz", args: [], cwd: dir, timeoutMs: 5000, maxOutputBytes: 1024, memoryLimitBytes: 64 * 1024 * 1024 }),
    (err: NodeJS.ErrnoException) => err.code === "ENOENT",
  );

  // Normal execution with memoryLimitBytes passes args and has fd 3 closed.
  const ok = await run({
    program: "/bin/sh",
    args: ["-c", "test ! -e /proc/self/fd/3 && printf '%s:%s' \"$1\" \"$2\"", "_", "alpha", "beta"],
    cwd: dir,
    timeoutMs: 5000,
    maxOutputBytes: 1024,
    memoryLimitBytes: 64 * 1024 * 1024,
  });
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.stdout.toString(), "alpha:beta");
});

// 3. src-c1-p1-02: resultBytes includes record[] element record objects, fields, and accesses
test("src-c1-p1-02: resultBytes accounts for record[] element objects, fields, and accesses", () => {
  const scalarArrayDomain: Claim["inputDomain"] = [
    { name: "xs", type: "array", element: "number" },
  ];
  const recordArraySmall: Claim["inputDomain"] = [
    { name: "items", type: "array", element: "record", fields: [{ name: "x", type: "number" }] },
  ];
  const recordArrayLarge: Claim["inputDomain"] = [
    {
      name: "items",
      type: "array",
      element: "record",
      fields: [
        { name: "firstFieldName", type: "number" },
        { name: "secondFieldName", type: "string" },
        { name: "thirdFieldName", type: "bigint" },
        { name: "fourthFieldName", type: "boolean" },
      ],
    },
  ];
  const scalarSize = resultBytes(scalarArrayDomain, "number", ["m"]);
  const smallRecordSize = resultBytes(recordArraySmall, "number", ["m"]);
  const largeRecordSize = resultBytes(recordArrayLarge, "number", ["m"]);
  assert.ok(smallRecordSize.short > scalarSize.short, `expected record[] short (${smallRecordSize.short}) > number[] short (${scalarSize.short})`);
  assert.ok(smallRecordSize.marks > scalarSize.marks, `expected record[] marks (${smallRecordSize.marks}) > number[] marks (${scalarSize.marks})`);
  assert.ok(largeRecordSize.short > smallRecordSize.short, `expected 4-field record[] short (${largeRecordSize.short}) > 1-field (${smallRecordSize.short})`);
});

// 4, 5, 6. src-c2-p1-01, src-c2-p1-02, src-c2-p1-04: report() fixes
test("src-c2-p1-01, src-c2-p1-02, src-c2-p1-04: report ignores unrelated javaPath, rejects trailing slash, and classifies UNSUPPORTED_PLATFORM", async () => {
  const made = setup(
    { "tsconfig.json": "{}", "src/a.ts": "export function id(x: bigint): bigint {\n  return x;\n}\n" },
    [{ file: "src/a.ts", symbol: "id", requires: [], ensures: ["result === x"], effects: [], invariants: [] }],
  );
  const verified = await verify(made.options);
  assert.equal(verified.output.status, "PROVED");

  // src-c2-p1-01: bad javaPath outside bin/java must NOT break report().
  const badJava = made.at("not-a-jdk/wrong-java");
  mkdirSync(dirname(badJava), { recursive: true });
  writeFileSync(badJava, "not java");
  const badConfigPath = made.at("bad-config.json");
  const cfg = JSON.parse(readFileSync(made.options.configPath!, "utf8"));
  cfg.javaPath = badJava;
  writeFileSync(badConfigPath, JSON.stringify(cfg));

  const outOk = made.at("ok.redacted.json");
  const resOk = await report({
    bundle: made.options.out,
    out: outOk,
    lockPath: made.options.lockPath,
    host: {},
    configPath: badConfigPath,
  });
  assert.equal(resOk.exitCode, 0);
  assert.deepEqual(resOk.output, { status: "WRITTEN", report: outOk });
  assert.ok(existsSync(outOk));

  // src-c2-p1-02: trailing slash on options.out is rejected cleanly and stripped path is not created.
  const stripped = made.at("trailing-out");
  const resSlash = await report({
    bundle: made.options.out,
    out: `${stripped}/`,
    lockPath: made.options.lockPath,
    host: {},
    configPath: badConfigPath,
  });
  assert.equal(resSlash.exitCode, 2);
  assert.equal(resSlash.output.status, "INPUT_ERROR");
  assert.ok(!existsSync(stripped), "report must not create file at stripped path when options.out ends in /");

  // src-c2-p1-04: UNSUPPORTED_PLATFORM is classified as UNSUPPORTED (exit 2), not TOOL_ERROR (exit 3).
  const origPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
  try {
    const resPlat = await report({
      bundle: made.options.out,
      out: made.at("plat.redacted.json"),
      lockPath: made.options.lockPath,
      host: {},
      configPath: badConfigPath,
    });
    assert.equal(resPlat.exitCode, 2);
    assert.equal(resPlat.output.status, "UNSUPPORTED");
    assert.equal("reasonCode" in resPlat.output && resPlat.output.reasonCode, "UNSUPPORTED_PLATFORM");
  } finally {
    Object.defineProperty(process, "platform", origPlatform);
  }
});

// 7 & 8. src-c2-p3-01 & src-c2-p1-03: reproduce differences() checks
test("src-c2-p3-01 & src-c2-p1-03: replay.json integrity checked when repeated endedByCallees, and matching truncated internal_error runner-result.json matches", async () => {
  const made = setup(
    {
      "tsconfig.json": "{}",
      "src/a.ts": "export function callee(x: bigint): bigint {\n  return x;\n}\nexport function caller(x: bigint): bigint {\n  return callee(x);\n}\n",
    },
    [
      { file: "src/a.ts", symbol: "callee", requires: [], ensures: ["result === x"], effects: [], invariants: [] },
      { file: "src/a.ts", symbol: "caller", requires: [], ensures: ["result === x"], effects: [], invariants: [] },
    ],
  );
  const v = await verify(made.options);
  assert.equal(v.output.status, "PROVED", JSON.stringify(v.output));
  const base = await readBundle(made.options.out);

  const clone = (b: Bundle): Bundle => ({
    receipt: structuredClone(b.receipt),
    files: new Map(b.files),
    source: new Map(b.source),
    links: structuredClone(b.links),
  });

  // src-c2-p3-01: recorded caller (target 1) has a claim and a corrupt replay.json, while repeated caller is endedByCallees.
  const rec = clone(base);
  const rep = clone(base);
  rec.files.set("targets/1/replay.json", Buffer.from("{not valid json"));
  rep.receipt.targets[0]!.status = "INCONCLUSIVE";
  rep.receipt.targets[0]!.reasonCode = "TIMEOUT";
  rep.receipt.targets[0]!.backend!.decision = "timeout";
  rep.receipt.targets[1] = {
    target: rep.receipt.targets[1]!.target,
    status: "INCONCLUSIVE",
    reasonCode: "CALLEE_INCONCLUSIVE",
    diagnostics: [{ message: "callee timed out", span: { file: "src/a.ts", startByte: 80, endByte: 90, startUtf16: 80, endUtf16: 90 } }],
    obligations: [],
  };
  const diffs1 = await differences(rec, rep, [[], [{ index: 0, span: { file: "src/a.ts", startByte: 80, endByte: 90, startUtf16: 80, endUtf16: 90 } }]]);
  assert.ok(diffs1.some((d) => d.target === 1 && d.item === "bundle"), `expected bundle difference on target 1, got ${JSON.stringify(diffs1)}`);

  // src-c2-p1-03: both recorded and repeated target 0 ended in internal_error with truncated non-JSON runner-result.json.
  const recErr = clone(base);
  const repErr = clone(base);
  for (const b of [recErr, repErr]) {
    const t = b.receipt.targets[0]!;
    t.status = "TOOL_ERROR";
    t.reasonCode = "RUNNER_FAILED";
    t.backend!.decision = "internal_error";
    t.backend!.exitCode = null;
    t.obligations = [];
    b.files.set("targets/0/runner-result.json", Buffer.from('{"schemaVersion":1,'));
  }
  const diffs2 = await differences(recErr, repErr);
  assert.deepEqual(diffs2, []);
});

// 9. src-c2-p2-02: notCompared includes container start from b.runs (repeated side) for unfinished target
test("src-c2-p2-02: reproduce reports Not compared when only the repeated run launched a container for an unfinished target", async () => {
  const made = setup(
    { "tsconfig.json": "{}", "src/a.ts": "export function f(x: bigint): bigint {\n  return x + 1n;\n}\n" },
    [{ file: "src/a.ts", symbol: "f", requires: [], ensures: ["result === x"], effects: [], invariants: [] }],
  );
  const failingRunner = standIn((program, member) => {
    if (program.includes("assert false")) return {};
    const lines = program.split("\n");
    const startLine = lines.findIndex((one) => one.startsWith(`method ${member}(`));
    const errors: RunnerError[] = lines.flatMap((line, n) =>
      line.startsWith("  ensures (") && n > startLine
        ? [{
            kind: "postcondition.violated",
            reason: "assertion.false",
            member,
            message: "",
            start: { line: n + 1, column: line.indexOf("(") + 2 },
            end: { line: n + 1, column: line.length },
          }]
        : []);
    return { outcome: "verification_failure", errors };
  });
  // Configure a fake podman engine so checkStarts validates the recordedStart() container invocation.
  const enginePath = made.at("fake-podman");
  writeFileSync(enginePath, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'podman version 5.0.0'; fi\nexit 0\n");
  chmodSync(enginePath, 0o755);
  const cfg = JSON.parse(readFileSync(made.options.configPath!, "utf8"));
  cfg.containerEngine = "podman";
  cfg.containerPath = enginePath;
  writeFileSync(made.options.configPath!, JSON.stringify(cfg));
  const lock = JSON.parse(readFileSync(made.options.lockPath, "utf8"));

  // Recorded run: replay unavailable (no container started).
  const recReplay: typeof replayTarget = async () => ({
    replay: { status: "unavailable" },
    inputs: [],
    outcomes: [],
    problem: "replay unavailable",
  });
  await verify({ ...made.options, runner: failingRunner, replay: recReplay });

  // Repeated run: replay failed AFTER launching a container.
  const repReplay: typeof replayTarget = async () => ({
    replay: { status: "failed" },
    inputs: [],
    outcomes: [],
    problem: "replay failed",
    start: {
      ...recordedStart({ name: "podman", version: "5.0.0", path: enginePath, env: {} }, lock.replayImage, "f"),
      inputSha256: "0".repeat(64),
    },
  });
  const res = await reproduce({
    bundle: made.options.out,
    lockPath: made.options.lockPath,
    host: {},
    workDir: made.options.workDir,
    configPath: made.options.configPath,
    openCapabilities: ALL_CAPABILITIES,
    runner: failingRunner,
    replay: repReplay,
  });
  assert.ok("message" in res.output && typeof res.output.message === "string", `expected Not compared message, got ${JSON.stringify(res.output)}`);
  assert.match(res.output.message, /the container start of targets\/0, whose replay finished in neither run/);
});

// 10. src-c2-p2-01: shortened() does not split UTF-16 surrogate pairs
test("src-c2-p2-01: shortened() preserves surrogate pair boundaries without emitting U+FFFD", () => {
  // Construct a string > 500 UTF-16 code units with emoji (2 UTF-16 code units each) everywhere,
  // testing both even and odd alignments so a surrogate pair straddles both prefix and suffix cut points.
  for (const pad of ["", "a"]) {
    const text = pad + "😀".repeat(400);
    const cut = shortened(text);
    assert.ok(cut.length <= 500, `expected length <= 500, got ${cut.length}`);
    assert.ok(!cut.includes("\uFFFD"), `shortened string must not contain U+FFFD: ${JSON.stringify(cut)}`);
    assert.ok(cut.isWellFormed(), "shortened string must be well-formed UTF-16");
  }
});

// 11. src-c3-p1-01: receiptDiagnostics() does not count first rejected entry against retained bytes
test("src-c3-p1-01: receiptDiagnostics() retains diagnostics that fit alongside the omission marker", () => {
  // Each small diagnostic is ~135 bytes (JSON + 100 overhead).
  // With maxBytes = 900 and AROUND = 300, maxBytes - AROUND = 600.
  // 3 small diagnostics (~405 bytes) fit comfortably within 600, while a 4th huge diagnostic (~585 bytes)
  // pushes bytes + size > 900. All 3 small diagnostics must be retained (not popped).
  const small = (n: number) => ({ message: `d${n}`, span: null });
  const big = { message: "x".repeat(450), span: null };
  const result = receiptDiagnostics([small(1), small(2), small(3), big], "/home/nobody", 101, 900);
  assert.equal(result.length, 4);
  assert.deepEqual(result.map((d) => d.message), ["d1", "d2", "d3", "1 more diagnostics are not listed"]);
});

// 12 & 13. src-c3-p3-02 & src-c3-p3-03: withoutHome() normalization and path-start boundary
test("src-c3-p3-02 & src-c3-p3-03: withoutHome ignores empty/relative/root home and does not rewrite interior segments", () => {
  const cwdMsg = `failed in ${process.cwd()}/src/a.ts. done.`;
  for (const badHome of ["", ".", "./", "//", "/.", "/"]) {
    assert.equal(withoutHome(cwdMsg, badHome), cwdMsg, `home=${JSON.stringify(badHome)} must not alter message`);
  }
  // Interior path segment must NOT be rewritten.
  assert.equal(withoutHome("/mnt/home/alice/project/a.ts", "/home/alice"), "/mnt/home/alice/project/a.ts");
  assert.equal(withoutHome("at /mnt/home/alice/project/a.ts", "/home/alice"), "at /mnt/home/alice/project/a.ts");
  // Leading / delimited home path MUST still be rewritten.
  assert.equal(withoutHome("/home/alice/project/a.ts", "/home/alice"), "~/project/a.ts");
  assert.equal(withoutHome("in '/home/alice/project/a.ts'", "/home/alice"), "in '~/project/a.ts'");
  assert.equal(withoutHome("in /home/alice/project/a.ts", "/home/alice/"), "in ~/project/a.ts");
});

// 14. src-c3-p3-01: verify() normalizes options.out before exists() so trailing slash fails fast
test("src-c3-p3-01: verify() fails fast with OUTPUT_EXISTS for existing regular file or dangling symlink with trailing slash", async () => {
  const dir = mkdtempSync(join(root, "out-exists-"));
  const regular = join(dir, "existing-file");
  writeFileSync(regular, "hello");
  const dangling = join(dir, "dangling-link");
  symlinkSync(join(dir, "does-not-exist"), dangling);

  for (const out of [`${regular}/`, `${dangling}/`]) {
    const res = await verify({
      projectFile: join(dir, "missing/tsconfig.json"),
      contracts: join(dir, "missing/contracts.json"),
      out,
      timeoutMs: 1000,
      // Bogus lockPath: if verify() did NOT fail fast, checkToolchain() would fail with INVALID_LOCK_FILE.
      lockPath: join(dir, "missing/lock.json"),
      host: {},
      workDir: dir,
    });
    assert.equal(res.output.status, "INPUT_ERROR", out);
    assert.equal(res.output.reasonCode, "OUTPUT_EXISTS", out);
    assert.equal(res.output.receipt, null, out);
    assert.deepEqual(res.output.targets, [], out);
    assert.equal(res.exitCode, 2, out);
  }
});
