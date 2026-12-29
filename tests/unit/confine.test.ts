// R-SEC-03: each denial of the compiler's confinement, tried from inside. The test names a copy of the launcher
// as the compiler, so the launcher confines it and starts it as it starts the compiler, and the copy, which has an
// empty environment, tries what must be refused. A control runs the same attempts unconfined: they succeed there.
import assert from "node:assert/strict";
import fs, { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { probeCompiler } from "../../src/compiler-probe.ts";
import { decideConfinement, DIRECT, type CompilerStart } from "../../src/confine.ts";
import { eligibility } from "../../src/evidence/replay.ts";
import { parseClauses } from "../../src/frontend/contracts.ts";
import { compilerView, openProject } from "../../src/frontend/project.ts";
import { sha256 } from "../../src/hash.ts";
import { installedPrograms, loadLockFile, LOCK_PATH, type ToolState } from "../../src/toolchain.ts";
import { build, launcher } from "./launcher.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { waitFor } from "./helpers/wait.ts";

const LIMIT = { timeout: HANG_MS };

type Report = Record<string, string>;

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-confine-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A process that the attempts try to reach.
function sleeper(t: TestContext): ChildProcess {
  const child = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  t.after(() => void child.kill("SIGKILL"));
  return child;
}
// Not a zombie and not gone. The kernel delivers a signal before the sender goes on, so no wait is needed.
const alive = ({ pid }: ChildProcess) => !/^\d+ \(.*\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));

async function start(program: string, args: string[], env: Record<string, string>) {
  // Descriptor 3 stands for one that the parent left open.
  const child = spawn(program, args, { env, stdio: ["ignore", "pipe", "pipe", "pipe"], timeout: HANG_MS, killSignal: "SIGKILL" });
  let stdout = "", stderr = "";
  child.stdout!.on("data", (data: Buffer) => (stdout += data));
  child.stderr!.on("data", (data: Buffer) => (stderr += data));
  const [code, signal] = await once(child, "close");
  const reports = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Report);
  return { code, signal, stderr, reports };
}

// The targets of the attempts, and what a look from outside sees afterwards.
async function targets(t: TestContext) {
  const dir = folder(t);
  const project = join(dir, "project");
  mkdirSync(project);
  writeFileSync(join(project, "keep"), "kept", { mode: 0o600 });
  const secret = join(dir, "secret");
  writeFileSync(secret, "marker-of-the-secret");
  const connections = { tcp: 0, unix: 0 };
  const tcp = createServer((socket) => (connections.tcp++, socket.destroy())).listen(0, "127.0.0.1");
  const unix = createServer((socket) => (connections.unix++, socket.destroy())).listen(join(dir, "socket"));
  t.after(() => (tcp.close(), unix.close()));
  await Promise.all([once(tcp, "listening"), once(unix, "listening")]);
  const killed = sleeper(t);
  const owned = sleeper(t);
  const args = [
    `tcp=${(tcp.address() as { port: number }).port}`, `unix=${join(dir, "socket")}`, `read=${secret}`,
    `project=${project}`, `sleeper=${killed.pid}`, `owned=${owned.pid}`,
  ];
  const copy = (name: string) => {
    const path = join(dir, name);
    copyFileSync(launcher(), path);
    chmodSync(path, 0o700);
    return path;
  };
  const projectState = () => readdirSync(project).map((name) =>
    `${name} ${statSync(join(project, name)).mode & 0o777} ${readFileSync(join(project, name), "utf8")}`);
  return { args, copy, killed, owned, connections, projectState };
}

// Every attempt of a report that was not refused.
const reached = ({ landlock: _, limits: __, ...report }: Report) => Object.entries(report)
  .filter(([name, value]) => value !== (REFUSALS[name] ?? "EPERM")).map(([name]) => name);
// What is not refused by the filter: a limit of the kernel, or a call that the caller can do without.
const REFUSALS: Record<string, string> = { clone3: "ENOSYS", memory_over: "ENOMEM", address_space: "ENOMEM" };
const LIMITS = /^data=4294967296 core=0 space=6442450944 stack=8388608 files=1024 tasks=(\d+)$/;

test("from inside, every attempt on the network, files, processes and the environment is refused", LIMIT, async (t) => {
  const s = await targets(t);
  const { code, stderr, reports } = await start(launcher(), ["--attack", ...s.args], {
    VIPER_TS_COMPILER: s.copy("compiler"), VIPER_TS_SECRET: "1",
  });
  assert.equal(code, 0);
  assert.equal(reports.length, 1);
  assert.deepEqual(reached(reports[0]!), []);
  assert.match(reports[0]!.limits!, LIMITS);
  // Threads are bounded by the number of tasks of the computer and 4096 more.
  const tasks = Number(/\/(\d+)/.exec(readFileSync("/proc/loadavg", "utf8"))![1]);
  const allowed = Number(LIMITS.exec(reports[0]!.limits!)![1]);
  assert.ok(allowed > 4096 && allowed < tasks + 8192, `${allowed} tasks allowed, ${tasks} are there`);
  assert.equal(stderr, "", "nothing of the compiler reaches the terminal");
  assert.deepEqual(s.connections, { tcp: 0, unix: 0 });
  assert.deepEqual(s.projectState(), ["keep 384 kept"]);
  assert.ok(alive(s.killed), "kill");
  assert.ok(alive(s.owned), "a signal by way of fcntl");
});

test("control: unconfined, the same attempts succeed", LIMIT, async (t) => {
  const s = await targets(t);
  const ended = once(s.owned, "exit");
  const { stderr, reports } = await start(s.copy("free"), ["--attack", ...s.args], { VIPER_TS_SECRET: "1" });
  const open = reached(reports[0]!);
  for (const name of [
    "descriptors", "environment", "read_stderr", "tcp", "unix", "socketpair", "read", "create", "overwrite", "truncate",
    "chmod", "utime", "rename", "unlink", "mkdir", "fork", "vfork", "clone", "kill", "other_environ", "prlimit",
    "setrlimit", "affinity", "cpu_clock", "timer", "priority_futex", "set_signal", "set_owner", "set_owner_ex",
    "set_async", "set_async_high", "ioctl_async", "memory_over", "memory_shared", "memory_validate",
    "memory_growsdown", "memory_executable", "memory_later", "memory_read_only", "memory_moved", "address_space",
  ]) assert.ok(open.includes(name), `${name}: ${reports[0]![name]}`);
  assert.equal(reports[0]!.content, "marker-of-the-secret");
  assert.match(stderr, /viper-confine-marker/);
  assert.equal(s.connections.tcp + s.connections.unix > 0, true);
  // SIGKILL, sent by the kernel for a descriptor that the other process was made the owner of.
  const [, signal] = await ended;
  assert.equal(signal, "SIGKILL");
});

test("a program that is started from inside can do nothing more", LIMIT, async (t) => {
  const s = await targets(t);
  const compiler = s.copy("compiler");
  // The compiler's own file can be executed again, under the same filter.
  const again = await start(launcher(), ["--attack", `exec=${compiler}`, ...s.args], { VIPER_TS_COMPILER: compiler });
  assert.equal(again.reports.length, 2);
  assert.deepEqual(reached(again.reports[1]!), []);
  // Another static program: refused where the kernel has Landlock, and else under the same filter.
  const other = await start(launcher(), ["--attack", `exec=${s.copy("other")}`, ...s.args], { VIPER_TS_COMPILER: compiler });
  assert.equal(other.reports.length, 2);
  if (other.reports[1]!.execve !== undefined) assert.equal(other.reports[1]!.execve, "EACCES");
  else assert.deepEqual(reached(other.reports[1]!), []);
  assert.deepEqual(s.projectState(), ["keep 384 kept"]);
});

test("--probe confines itself and reports every attempt as refused", LIMIT, async () => {
  const { code, reports } = await start(launcher(), ["--probe"], {});
  assert.equal(code, 0);
  assert.equal(reports.length, 1);
  assert.deepEqual(reached(reports[0]!), []);
  assert.match(reports[0]!.landlock!, /^[01]$/);
});

test("without a compiler and without a mode the launcher starts nothing", LIMIT, async () => {
  for (const args of [[], ["--api"]]) {
    const { code, reports } = await start(launcher(), args, {});
    assert.deepEqual([code, reports], [103, []]);
  }
});

test("the pinned zig builds the launcher of the lock file, the same from two folders", { timeout: 600_000 }, (t) => {
  const zig = process.env.VIPER_TS_ZIG;
  const pin = loadLockFile(LOCK_PATH).tools.confine!;
  if (!zig) return void assert.equal(sha256(readFileSync(launcher())), pin.sha256);
  const dir = folder(t);
  mkdirSync(join(dir, "a"));
  mkdirSync(join(dir, "b", "deeper"), { recursive: true });
  for (const to of ["a", "b/deeper"]) assert.equal(sha256(readFileSync(build(zig, join(dir, to)))), pin.sha256);
});

// The next tests give --attack no `sleeper` and no `owned`, so it sends no signal to a process: the IDs that it
// then names are above the highest one that Linux gives out.

async function confined(t: TestContext, args: string[]) {
  const dir = folder(t);
  const compiler = join(dir, "compiler");
  copyFileSync(launcher(), compiler);
  chmodSync(compiler, 0o700);
  return await start(launcher(), ["--attack", ...args], { VIPER_TS_COMPILER: compiler });
}

async function unconfined(t: TestContext, args: string[]) {
  const dir = folder(t);
  const free = join(dir, "free");
  copyFileSync(launcher(), free);
  chmodSync(free, 0o700);
  return await start(free, ["--attack", ...args], {});
}

test("the report escapes what it was given", LIMIT, async (t) => {
  const value = 'a"b\\c\nd\u0001e';
  const { code, reports } = await confined(t, [`landlock=${value}`]);
  assert.equal(code, 0);
  assert.equal(reports[0]!.landlock, value);
});

test("a value that does not fit in the report is left out of it, and the report stays whole", LIMIT, async (t) => {
  const { code, reports } = await confined(t, [`landlock=${"x".repeat(20_000)}`]);
  assert.equal(code, 0);
  assert.equal(reports[0]!.landlock, undefined);
  assert.match(reports[0]!.limits!, LIMITS);
});

test("a project path that does not fit is refused, and is not cut short", LIMIT, async (t) => {
  const { code, reports } = await confined(t, [`project=/${"p".repeat(5000)}`]);
  assert.deepEqual([code, reports], [103, []]);
});

test("a socket path that does not fit is reported, and is not cut short", LIMIT, async (t) => {
  const { reports } = await unconfined(t, [`unix=/${"u".repeat(200)}`]);
  assert.equal(reports[0]!.unix, "ENAMETOOLONG");
});

test("a file that cannot be read is not reported as read", LIMIT, async (t) => {
  const { reports } = await unconfined(t, [`read=${folder(t)}`]);
  assert.notEqual(reports[0]!.read, "REACHED");
  assert.equal(reports[0]!.content, undefined);
});

test("the attempts of mkdir and of io_uring test the call and not their own arguments", LIMIT, async (t) => {
  const project = folder(t);
  writeFileSync(join(project, "keep"), "kept");
  const { reports } = await unconfined(t, [`project=${project}`]);
  assert.equal(reports[0]!.mkdir, "REACHED");
  // EPERM where the computer forbids io_uring.
  assert.match(reports[0]!.io_uring!, /^(REACHED|EPERM)$/);
});

test("a lower limit that holds already stays", LIMIT, async () => {
  const { reports } = await start("/usr/bin/prlimit", ["--stack=4194304:8388608", "--nofile=256:4096", "--", launcher(), "--probe"], {});
  assert.match(reports[0]!.limits!, / stack=4194304 files=256 /);
});

test("--probe takes no word of its command line over what it found itself", LIMIT, async () => {
  const { reports } = await start(launcher(), ["--probe", "landlock=7"], {});
  assert.match(reports[0]!.landlock!, /^[01]$/);
});

// The numbers of --attack name what it sends a signal to, and `kill` of 0 or -1 reaches every process of the
// user. So the reading is built alone, from the same source: that program has no call that takes an ID. The
// launcher itself is never started with such a number.
test("--attack takes only a whole number in its range for a process ID and a port", { timeout: 600_000 }, (t) => {
  const zig = process.env.VIPER_TS_ZIG;
  if (!zig) return;
  const program = join(folder(t), "numbers");
  const source = fileURLToPath(new URL("../../confine/confine.c", import.meta.url));
  execFileSync(zig, ["cc", "-target", "x86_64-linux-musl", "-static", "-DVIPER_CONFINE_PARSE_ONLY", "-o", program, source],
    { timeout: 600_000, stdio: ["ignore", "ignore", "pipe"] });
  const read = (...args: string[]) => {
    const { status, stdout } = spawnSync(program, ["--attack", ...args], { encoding: "utf8", timeout: 60_000 });
    return status === 0 ? stdout.trim() : status;
  };
  assert.equal(read(), "0 0 0 9");
  assert.equal(read("sleeper=2", "owned=2147483647", "parent=1", "tcp=65535"), "2 2147483647 1 65535");
  const refused = [
    ...["sleeper", "owned"].flatMap((name) => ["-1", "0", "1"].map((value) => `${name}=${value}`)),
    "parent=-1", "parent=0", "tcp=0", "tcp=65536",
    ...["sleeper", "owned", "parent", "tcp"].flatMap((name) =>
      ["", "x", "2x", " 2", "+2", "2 ", "0x10", "2147483648", "4294967295", "18446744073709551615"].map((value) => `${name}=${value}`)),
  ];
  for (const argument of refused) assert.equal(read(argument), 103, argument);
});

// ---- the three places that start the compiler ----

// The program that the client starts: it notes the compiler that it was given, then becomes viper-confine.
function noting(t: TestContext) {
  const dir = folder(t);
  const log = join(dir, "log");
  const program = join(dir, "start");
  writeFileSync(program, `#!/bin/sh\necho "$VIPER_TS_COMPILER" >> '${log}'\nexec '${launcher()}' "$@"\n`, { mode: 0o755 });
  const starts = () => readFileSync(log, "utf8").trim().split("\n");
  return { start: { program }, starts };
}

// Of each process that this one has started: 2 is a process under a seccomp filter.
const seccompOfChildren = () => readdirSync("/proc/self/task")
  .flatMap((task) => readFileSync(`/proc/self/task/${task}/children`, "utf8").split(" ").filter(Boolean))
  .map((pid) => /^Seccomp:\s*(\d)$/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))![1]);

const SOURCE = "export function f(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n";

async function judged(t: TestContext, start: CompilerStart) {
  const dir = folder(t);
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  writeFileSync(join(dir, "f.ts"), SOURCE);
  const project = await openProject({ projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip", start });
  const target = await project.target("f.ts", "f");
  const running = seccompOfChildren();
  const [eligible, parsed] = [
    await eligibility(target, { start }),
    await parseClauses([{ id: "c", text: "result >= 0n", span: { file: "contracts.json", startByte: 0, endByte: 0, startUtf16: 0, endUtf16: 0 } }], start),
  ];
  // Before the next call counts the children of this process.
  await project.close();
  return { running, javascript: target.javascript, span: target.span, eligible, // The nodes hold their client: what was read of each clause is compared.
    parsed: [...parsed.values()].map((clause) => ("problem" in clause ? clause.problem : clause.expression.kind)) };
}

test("the project, the clauses and the replay check each start the compiler confined, with the same answers", LIMIT, async (t) => {
  const direct = await judged(t, DIRECT);
  assert.deepEqual(direct.running, ["0"]);
  const { start, starts } = noting(t);
  const confined = await judged(t, start);
  assert.deepEqual(confined.running, ["2"]);
  const tsc = join(installedPrograms().typescriptPlatform, "lib", "tsc");
  assert.deepEqual(starts(), [tsc, tsc, tsc]);
  for (const key of ["javascript", "span", "eligible", "parsed"] as const) assert.deepEqual(confined[key], direct[key], key);
  assert.ok(confined.javascript);
});

test("a compiler that writes more than the output limit is ended", LIMIT, async (t) => {
  const dir = folder(t);
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  const compiler = join(dir, "compiler");
  writeFileSync(compiler, "#!/bin/sh\nhead -c 3000000 /dev/zero\nexec sleep 600\n", { mode: 0o755 });
  const options = { projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip" as const, start: DIRECT, compiler };
  await assert.rejects(openProject({ ...options, outputLimitBytes: 1_000_000, analysisLimitMs: HANG_MS }),
    { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: the compiler wrote more than 1000000 bytes" });
});

// ---- the decision of a run ----

const found = (path: string): ToolState => ({ name: "confine", state: "ok", version: "1", sha256: "0".repeat(64), path });

test("the decision is confined only when the probe shows every attempt refused", LIMIT, async (t) => {
  const dir = folder(t);
  const [report] = (await start(launcher(), ["--probe"], {})).reports;
  // A launcher that answers the probe with this.
  const answering = (name: string, text: string, code = 0) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\ncat <<'END'\n${text}\nEND\nexit ${code}\n`, { mode: 0o755 });
    return found(path);
  };
  const good = JSON.stringify(report);
  const confined = await decideConfinement({ tool: answering("good", good), consent: false, folder: dir });
  assert.deepEqual(confined, {
    start: { program: join(dir, "good") }, mode: "confined",
    mechanism: `TypeScript compiler: seccomp filter of viper-confine 1, sha256 ${"0".repeat(64)}`,
  });
  const { tcp: _, ...without } = report!;
  const refused: [string, ToolState][] = [
    ["an attempt succeeded", answering("open", JSON.stringify({ ...report, read: "REACHED", content: "x" }))],
    ["another error than the filter's", answering("other", JSON.stringify({ ...report, tcp: "ECONNREFUSED" }))],
    ["an attempt is left out", answering("left", JSON.stringify(without))],
    ["a limit is not set", answering("limits", JSON.stringify({ ...report, limits: "data=4294967296 core=0" }))],
    ["a limit is too high", answering("high", JSON.stringify({ ...report, limits: report!.limits!.replace("data=4294967296", "data=4294967297") }))],
    ["memory is not limited", answering("over", JSON.stringify({ ...report, memory_over: "REACHED" }))],
    ["shared memory is allowed", answering("shared", JSON.stringify({ ...report, memory_shared: "REACHED" }))],
    ["no report", answering("empty", "{}")],
    ["no JSON", answering("text", "fine")],
    ["the filter was refused", answering("kernel", good, 102)],
    ["not configured", { name: "confine", state: "missing" }],
  ];
  for (const [why, tool] of refused) {
    await assert.rejects(decideConfinement({ tool, consent: false, folder: dir }), { reasonCode: "CONFINEMENT_FAILED" }, why);
    const consented = await decideConfinement({ tool, consent: true, folder: dir });
    assert.deepEqual([consented.mode, consented.start.program], ["unconfined", join(dir, "unconfined-compiler")], why);
  }
  await assert.rejects(decideConfinement({ tool: { name: "confine", state: "mismatch" }, consent: true, folder: dir }),
    { reasonCode: "TOOL_HASH_MISMATCH" });
});

test("by consent the compiler gets its arguments, and nothing of its standard error reaches the terminal", LIMIT, async (t) => {
  const dir = folder(t);
  const { start: unconfined } = await decideConfinement({ tool: { name: "confine", state: "missing" }, consent: true, folder: dir });
  const compiler = join(dir, "compiler");
  writeFileSync(compiler, "#!/bin/sh\necho \"$@\"\necho marker >&2\n", { mode: 0o755 });
  const { code, stderr, reports } = await start(unconfined.program!, ["1"], { VIPER_TS_COMPILER: compiler });
  assert.deepEqual([code, stderr, reports], [0, "", [1]]);
});

// Where no cgroup holds the compiler, the limits of the kernel do not hold all memory or bound it at 4 GiB:
// Viper-TS looks at the compiler while it runs.
test("a compiler that holds more memory or makes more threads than it may is ended", LIMIT, async (t) => {
  const dir = folder(t);
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  const opened = (code: string, limits: object) => {
    const compiler = join(dir, "compiler");
    writeFileSync(compiler, `#!/bin/sh\nexec '${process.execPath}' -e '${code}'\n`, { mode: 0o755 });
    return openProject({
      projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip", start: DIRECT, compiler, analysisLimitMs: HANG_MS, ...limits,
    });
  };
  await assert.rejects(opened("const held = Buffer.alloc(400e6, 1); setInterval(() => held, 1000)", { memoryLimitBytes: 200e6 }),
    { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: the compiler process reached its memory limit" });
  await assert.rejects(opened("setInterval(() => 0, 1000)", { threadLimit: 3 }),
    { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: the compiler process made more than 3 threads" });
});

// A main thread that ends while others run leaves a zombie whose status shows no memory.
test("a compiler that has ended is not taken for one whose memory /proc does not show", LIMIT, async (t) => {
  // Each look at a real child that ends by itself, until it has: before it is reaped and after.
  for (let run = 0; run < 300; run++) {
    const child = spawn("/bin/true", { stdio: "ignore" });
    const exited = once(child, "exit");
    const view = compilerView(child.pid!);
    // Nothing reaps the child while this loop runs, so it stays a zombie with one thread.
    for (let seen = view(); Object.keys(seen).length > 0; seen = view()) assert.equal(seen.unseen, undefined);
    assert.match(readFileSync(`/proc/${child.pid}/status`, "utf8"), /^State:\s*Z/m);
    await exited;
    assert.deepEqual(view(), {});
  }
});

// A process that is ending can take any time to become a zombie on a loaded computer, and shows no memory on
// the way. The clock, its status and its threads are given here.
test("a compiler that is ending is not one whose memory /proc does not show, however long it takes", (t) => {
  const PF_EXITING = 4;
  const pid = 2_000_000_000; // no process: every read of it is answered here
  const read = fs.readFileSync;
  const list = fs.readdirSync;
  // `error` is the code with which every read of the thread fails.
  let threads: { state: string; flags: number; pending?: string; error?: string }[] = [];
  const status = (more: string) => `State:\tR (running)\nThreads:\t${threads.length}\n${more}`;
  fs.readFileSync = ((path: string, encoding: "utf8") => {
    if (path === `/proc/${pid}/status`) return status("");
    const found = new RegExp(`^/proc/${pid}/task/(\\d+)/(stat|status)$`).exec(path);
    if (!found) return read(path, encoding);
    const one = threads[Number(found[1])]!;
    if (one.error !== undefined) throw Object.assign(new Error(), { code: one.error });
    return found[2] === "stat" ? `${pid} (tsc) ${one.state} 1 1 1 0 -1 ${one.flags} 0 0`
      : `SigPnd:\t${one.pending ?? "0000000000000000"}\n`;
  }) as typeof fs.readFileSync;
  fs.readdirSync = ((path: string, options?: never) =>
    path === `/proc/${pid}/task` ? threads.map((_, i) => String(i)) : list(path, options)) as typeof fs.readdirSync;
  syncBuiltinESMExports();
  t.after(() => {
    fs.readFileSync = read;
    fs.readdirSync = list;
    syncBuiltinESMExports();
  });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  // Two looks, a second apart.
  const unseen = (...given: typeof threads) => {
    threads = given;
    const view = compilerView(pid);
    view();
    now += 1000;
    return view().unseen;
  };
  const running = { state: "R", flags: 0 };
  const exiting = { state: "R", flags: 0x400000 | PF_EXITING };
  const ended = { state: "Z", flags: PF_EXITING };
  // SIGKILL, which an exit sends to the other threads, and which this one has not taken yet.
  const killed = { state: "R", flags: 0, pending: "0000000000000100" };
  // A thread that has gone since the threads were listed.
  const gone = { ...running, error: "ENOENT" };
  const reaped = { ...running, error: "ESRCH" };
  for (const given of [[exiting], [exiting, exiting], [ended, exiting], [exiting, killed], [exiting, gone], [reaped, gone]]) {
    assert.equal(unseen(...given), undefined, JSON.stringify(given));
  }
  // A list with no thread tells of no thread that is ending.
  assert.equal(unseen(), "the proc file system does not show its memory");
  assert.equal(unseen(running), "the proc file system does not show its memory");
  assert.equal(unseen(ended, running), "the proc file system does not show its memory");
  assert.equal(unseen(gone, running), "the proc file system does not show its memory");
  // A thread that cannot be read for another reason may well run.
  assert.equal(unseen(exiting, { ...running, error: "EACCES" }), "the proc file system does not show its memory");
  // SIGTERM pending ends no thread that handles it.
  assert.equal(unseen({ ...running, pending: "0000000000004000" }), "the proc file system does not show its memory");
});

test("a compiler that runs while /proc does not show its memory is ended", LIMIT, async (t) => {
  const dir = folder(t);
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  const compiler = join(dir, "compiler");
  writeFileSync(compiler, `#!/bin/sh\nexec '${process.execPath}' -e 'setInterval(() => 0, 1000)'\n`, { mode: 0o755 });
  const read = fs.readFileSync;
  t.after(() => shows(undefined));
  // What /proc shows of every process but this one.
  function shows(status: (() => string) | undefined) {
    fs.readFileSync = status === undefined ? read : ((path: string, encoding: "utf8") =>
      /^\/proc\/\d+\/status$/.test(path) ? status() : read(path, encoding)) as typeof fs.readFileSync;
    syncBuiltinESMExports();
  }
  const opened = () => openProject({
    projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip", start: DIRECT, compiler, analysisLimitMs: HANG_MS,
  });
  const failed = (why: string) => ({ reasonCode: "COMPILER_FAILED", message: `TypeScript failed: the memory limit of the compiler process cannot be kept: ${why}` });
  shows(() => "State:\tZ (zombie)\nThreads:\t2\n");
  await assert.rejects(opened(), failed("its main thread has ended and others run"));
  shows(() => "State:\tS (sleeping)\nThreads:\t2\n");
  await assert.rejects(opened(), failed("the proc file system does not show its memory"));
  shows(() => { throw Object.assign(new Error(), { code: "EACCES" }); });
  await assert.rejects(opened(), failed("its status in the proc file system cannot be read (EACCES)"));
});

// Without a cgroup the watch is all that bounds the memory, so no compiler starts where it cannot work.
test("without a cgroup and a /proc that shows memory, no compiler is started", LIMIT, async (t) => {
  const dir = folder(t);
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  const compiler = join(dir, "compiler");
  writeFileSync(compiler, `#!/bin/sh\n: > '${join(dir, "started")}'\n`, { mode: 0o755 });
  const read = fs.readFileSync;
  const refused = () => { throw Object.assign(new Error(), { code: "EACCES" }); };
  let status: () => string = refused;
  fs.readFileSync = ((path: string, encoding: "utf8") =>
    path === "/proc/self/cgroup" ? refused() : path === "/proc/self/status" ? status() : read(path, encoding)) as typeof fs.readFileSync;
  syncBuiltinESMExports();
  t.after(() => { fs.readFileSync = read; syncBuiltinESMExports(); });
  const opened = () => openProject({ projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip", start: DIRECT, compiler });
  const failed = (message: RegExp) => ({ reasonCode: "COMPILER_FAILED", message });
  // Such as a proc file system that this user may not read, and one of another PID namespace.
  await assert.rejects(opened(), failed(/^TypeScript failed: the compiler process was not started: .*proc file system.*/));
  // Such as gVisor, which shows no swap.
  status = () => `NSpid:\t${process.pid}\nThreads:\t1\nVmRSS:\t1 kB\n`;
  await assert.rejects(opened(), failed(/^TypeScript failed: the compiler process was not started: the proc file system does not show the memory of a process/));
  assert.equal(fs.existsSync(join(dir, "started")), false);
});

// check-env starts the compiler by the function of verify, so it gives verify's answer.
test("the compiler probe of check-env gives the refusal that a run would give", LIMIT, async (t) => {
  const tool: ToolState = { name: "confine", state: "ok", version: "1", sha256: sha256(readFileSync(launcher())), path: launcher() };
  const probe = () => probeCompiler({ tool, consent: false, folder: folder(t) });
  assert.equal(await probe(), undefined);
  const read = fs.readFileSync;
  const refused = () => { throw Object.assign(new Error(), { code: "EACCES" }); };
  fs.readFileSync = ((path: string, encoding: "utf8") =>
    path === "/proc/self/cgroup" || path === "/proc/self/status" ? refused() : read(path, encoding)) as typeof fs.readFileSync;
  syncBuiltinESMExports();
  t.after(() => { fs.readFileSync = read; syncBuiltinESMExports(); });
  assert.match((await probe())!, /^TypeScript failed: the compiler process was not started: .*proc file system.*/);
});

// The probe compiles one line, but on a loaded computer the compiler can take long to start: it has the time that a
// run gives it, so that check-env does not refuse what verify would use. Only the clock of the test ends this one.
test("the compiler probe of check-env ends a compiler that does not answer", LIMIT, async (t) => {
  const dir = folder(t);
  const compiler = join(dir, "compiler");
  writeFileSync(compiler, `#!/bin/sh\n: >'${join(dir, "asleep")}'\nexec sleep 600\n`, { mode: 0o755 });
  const turn = () => new Promise<void>((done) => setImmediate(done));
  const kill = t.mock.method(ChildProcess.prototype, "kill");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answer = probeCompiler({ tool: { name: "confine", state: "missing" }, consent: true, folder: folder(t), compiler });
  await waitFor(() => fs.existsSync(join(dir, "asleep")), "the compiler sleeps", answer);
  t.mock.timers.tick(10 * 60_000 - 1);
  for (let i = 0; i < 100; i++) await turn();
  assert.equal(kill.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(await answer, "TypeScript failed: the analysis time limit was reached");
});
