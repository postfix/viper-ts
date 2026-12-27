import assert from "node:assert/strict";
import childProcess, { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, mock, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { replayInContainer } from "../../src/evidence/container.ts";
import { createTree } from "../../src/cgroup.ts";
import { run } from "../../src/process.ts";
import { checkContainerEngine, type HostConfig } from "../../src/toolchain.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { programsEnded, waitFor } from "./helpers/wait.ts";

// Whether a group can be made below the own cgroup, found without the code under test.
const ownGroup = join("/sys/fs/cgroup", /^0::(.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))?.[1] ?? "none");
const writable = (() => {
  try {
    const probe = join(ownGroup, `viper-ts-test-${process.pid}`);
    mkdirSync(probe);
    rmdirSync(probe);
    return existsSync(join(ownGroup, "cgroup.kill"));
  } catch {
    return false;
  }
})();

// No time limit and no drain time of run() passes unless a test says so with tick().
// Nothing here then depends on how fast the machine is.
const realSetTimeout = globalThis.setTimeout;
// A program that a test before left running must have ended: see programsEnded().
beforeEach(async () => {
  await programsEnded();
  mock.timers.enable({ apis: ["setTimeout"] });
});
const started: number[] = [];
afterEach(() => {
  mock.reset();
  syncBuiltinESMExports();
  // A test that failed must not leave a program behind, which would also keep this process alive.
  for (const pid of started.splice(0)) {
    // 0 and negative numbers name whole groups, such as that of this process.
    if (!(Number.isInteger(pid) && pid > 1)) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It has ended.
    }
  }
});

// Makes a defect that would hang a child program fail its test. SIGKILL, because
// the programs that use process.ts handle SIGTERM themselves.
const guard = { timeout: HANG_MS, killSignal: "SIGKILL" } as const;

// Real, as a process names its working folder: TMPDIR can lead through a link.
const folder = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-process-")));
after(() => rmSync(folder, { recursive: true }));

const fixture = (name: string) => new URL(`fixtures/process/${name}`, import.meta.url).pathname;
const node = (script: string, more: Partial<Parameters<typeof run>[0]> = {}) =>
  run({ program: process.execPath, args: ["-e", script], cwd: folder, timeoutMs: 5000, maxOutputBytes: 1 << 20, ...more });

test("run returns the exit code, both outputs and the elapsed time", async () => {
  const result = await node("process.stdout.write(process.cwd()); process.stderr.write('e'); process.exitCode = 3");
  assert.equal(result.exitCode, 3);
  assert.equal(result.signal, null);
  assert.equal(result.ended, "exit");
  assert.equal(result.stdout.toString(), folder);
  assert.equal(result.stderr.toString(), "e");
  assert.ok(result.elapsedMs > 0);
});

test("run passes on only the listed variables and those in env", async () => {
  process.env.VIPER_TS_SECRET = "x";
  const script = "process.stdout.write(JSON.stringify(process.env))";
  const own = process.env.TMPDIR === undefined ? {} : { TMPDIR: process.env.TMPDIR };
  // One more variable marks the processes of the run, in both ways.
  const seen = async (more: Partial<Parameters<typeof run>[0]> = {}) => {
    const result = await node(script, more);
    const { VIPER_TS_RUN: id, ...rest } = JSON.parse(result.stdout.toString());
    assert.ok(id !== undefined);
    assert.notEqual(id, "given");
    return rest;
  };
  for (const contain of [undefined, "proc"] as const) {
    assert.deepEqual(await seen({ contain }), { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", ...own });
    const env = { HOME: "/h", TMPDIR: "/own", VIPER_TS_RUN: "given" };
    assert.deepEqual(await seen({ contain, env }), { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: "/own", HOME: "/h" });
  }
});

test("run does not use a shell", async () => {
  const result = await run({
    program: "/bin/echo", args: ["$HOME", ";", "*"], cwd: folder, timeoutMs: 5000, maxOutputBytes: 100,
  });
  assert.equal(result.stdout.toString(), "$HOME ; *\n");
});

test("run sends stdin bytes and closes it, or gives no input", async () => {
  const echo = "process.stdin.pipe(process.stdout)";
  assert.equal((await node(echo, { stdin: new TextEncoder().encode("in") })).stdout.toString(), "in");
  assert.equal((await node(echo)).stdout.toString(), "");
});

test("run keeps an open stdin open for as long as the program runs", async () => {
  const script = "process.stdin.on('end', () => process.exit(1)).resume(); setTimeout(() => process.exit(0), 300)";
  assert.equal((await node(script, { stdin: "open" })).exitCode, 0);
});

test("run survives a program that exits without reading its input", async () => {
  const result = await node("", { stdin: new Uint8Array(4 << 20) });
  assert.equal(result.exitCode, 0);
});

test("run rejects a program that cannot start", async () => {
  await assert.rejects(
    run({ program: join(folder, "none"), args: [], cwd: folder, timeoutMs: 5000, maxOutputBytes: 100 }),
    { code: "ENOENT" },
  );
});

// A process that has ended but is not yet reaped counts as gone.
function running(pid: number): boolean {
  try {
    return !/^\d+ \(.*\) [ZX]/s.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

let trees = 0;
// Returns when the program and its child have started. `done` is run()'s result.
async function tree(mode: string, more: Partial<Parameters<typeof run>[0]> = {}, child = "same") {
  const pidFile = join(folder, `pids-${trees++}`);
  const done = run({
    program: process.execPath, args: [fixture("tree.ts"), pidFile, mode, child],
    cwd: folder, timeoutMs: 5000, maxOutputBytes: 1 << 20, ...more,
  });
  await waitFor(() => existsSync(pidFile), "the tree has started", done);
  const pids: number[] = JSON.parse(readFileSync(pidFile, "utf8"));
  started.push(...pids);
  return { done, pids, pidFile };
}

// The process has ended and Node has collected it, so run() has handled its exit.
const reaped = (pid: number) => waitFor(() => !existsSync(`/proc/${pid}`), `not reaped: ${pid}`);

const gone = (pids: number[]) => waitFor(() => !pids.some(running), `still running: ${pids}`);

test("run stops the program and its children at the time limit", async () => {
  const { done, pids } = await tree("hang");
  mock.timers.tick(4999);
  assert.ok(running(pids[0]!));
  mock.timers.tick(1);
  const result = await done;
  assert.equal(result.ended, "timeout");
  assert.equal(result.signal, "SIGKILL");
  assert.equal(result.stdout.toString(), "started\n");
  await gone(pids);
});

// Stands for a spawn that the system refuses, as at its limit of open files: Node gives a child without a process ID and,
// for this error, without streams, and says why in the next tick.
function refuseSpawn(t: TestContext): void {
  const spawned = mock.method(childProcess, "spawn", () => {
    const child = new EventEmitter() as ChildProcess;
    process.nextTick(() => child.emit("error", Object.assign(new Error("spawn /bin/sh EMFILE"), { code: "EMFILE" })));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawned.mock.restore();
    syncBuiltinESMExports();
  });
}

test("a wait for what a program writes ends with the error of its start", async (t) => {
  refuseSpawn(t);
  const options = { program: "/bin/sh", args: [], cwd: folder, timeoutMs: 5000, maxOutputBytes: 100 };
  await assert.rejects(tree("hang"), { code: "EMFILE" });
  await assert.rejects(blockUntilEnded(join(folder, "never"), run(options)), { code: "EMFILE" });
  // Work that ends without what was waited for, as a command that reports its failed start and exits.
  await assert.rejects(waitFor(() => false, "the file", Promise.resolve("done")), /ended before the file: 'done'/);
});

// `done` is run()'s result. A start that failed is told in the next tick, which the event loop reaches before it can
// see a started program end. After that nothing waits: it must not see the program end before the test goes on.
async function blockUntilEnded(pidFile: string, done: Promise<unknown>): Promise<void> {
  await Promise.race([done, new Promise<void>((resolve) => process.nextTick(resolve))]);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const ended = () => {
    const pid = existsSync(pidFile) ? /^(\d+)\n$/.exec(readFileSync(pidFile, "utf8"))?.[1] : undefined;
    return pid !== undefined && /\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  };
  for (const deadline = Date.now() + HANG_MS; !ended(); Atomics.wait(pause, 0, 0, 5)) assert.ok(Date.now() < deadline);
}

test("run reports a program that ended before the limit was handled as exit", async () => {
  const pidFile = join(folder, "ended");
  const done = run({
    program: "/bin/sh", args: ["-c", 'echo $$ > "$0"; echo done', pidFile],
    cwd: folder, timeoutMs: 5000, maxOutputBytes: 100,
  });
  await blockUntilEnded(pidFile, done);
  mock.timers.tick(5000);
  const result = await done;
  assert.equal(result.ended, "exit");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.toString(), "done\n");
});

test("run reports cut output as output_limit, also when the limit was handled late", async () => {
  const pidFile = join(folder, "cut");
  const done = run({
    program: "/bin/sh", args: ["-c", 'echo $$ > "$0"; echo abcdef', pidFile],
    cwd: folder, timeoutMs: 5000, maxOutputBytes: 3,
  });
  await blockUntilEnded(pidFile, done);
  mock.timers.tick(5000);
  const result = await done;
  assert.equal(result.stdout.toString(), "abc");
  assert.equal(result.ended, "output_limit");
});

test("run stops the program and its children at the output limit", async () => {
  const { done, pids } = await tree("flood", { maxOutputBytes: 100000 });
  const result = await done;
  assert.equal(result.ended, "output_limit");
  assert.equal(result.stdout.length + result.stderr.length, 100000);
  await gone(pids);
});

test("run allows output of exactly the limit, counted over both outputs", async () => {
  const script = "process.stdout.write('abc'); process.stderr.write('de')";
  assert.equal((await node(script, { maxOutputBytes: 5 })).ended, "exit");
  assert.equal((await node(script, { maxOutputBytes: 4 })).ended, "output_limit");
});

test("run stops children that a finished program left behind", async () => {
  const { done, pids } = await tree("leave");
  const result = await done;
  assert.equal(result.ended, "exit");
  assert.equal(result.exitCode, 0);
  await gone(pids);
});

test("run returns although a child in another session holds the output open", async () => {
  const kill = mock.method(process, "kill");
  // Only the process group is stopped here, so the child lives on and holds the output.
  const { done, pids } = await tree("leave", { contain: "group" }, "session");
  try {
    await reaped(pids[0]!);
    mock.timers.tick(5000);
    const result = await done;
    assert.equal(result.ended, "exit");
    assert.equal(result.stdout.toString(), "started\n");
    // The group is signalled once, at the exit. The time limit is off by then:
    // a later signal could reach another group that has been given the same ID.
    assert.equal(kill.mock.calls.filter((call) => call.arguments[0] === -pids[0]!).length, 1);
  } finally {
    kill.mock.restore();
  }
});

test("run keeps output that arrives shortly after the program has ended", async () => {
  // The child must live on to write.
  const { done, pids, pidFile } = await tree("late", { contain: "group" });
  await reaped(pids[0]!);
  mock.timers.tick(999);
  await new Promise((resolve) => setImmediate(resolve));
  writeFileSync(`${pidFile}.go`, "");
  assert.equal((await done).stdout.toString(), "started\nlate\n");
});

// A blocked main thread runs a timer that is due before it reads what has arrived in the meantime.
test("run keeps output that arrived while the event loop was blocked past the drain time", async () => {
  const { done, pids, pidFile } = await tree("late", { contain: "group" });
  await reaped(pids[0]!);
  writeFileSync(`${pidFile}.go`, "");
  // No await: the child writes and ends, and nothing is read until the drain time has passed.
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (const deadline = Date.now() + HANG_MS; running(pids[1]!); Atomics.wait(pause, 0, 0, 5)) assert.ok(Date.now() < deadline);
  mock.timers.tick(1000);
  assert.equal((await done).stdout.toString(), "started\nlate\n");
});

test("run rejects, and the process lives, when no file descriptor is free", () => {
  const output = execFileSync(
    "/bin/sh", ["-c", 'ulimit -n 64 && exec "$0" "$1"', process.execPath, fixture("emfile.ts")],
    { ...guard, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  assert.equal(output, "EMFILE 0");
});

function parent(mode: string, way = "", kind = "same") {
  const own = mkdtempSync(join(folder, "parent-"));
  const child = spawn(process.execPath, [fixture("parent.ts"), own, mode, way, kind], { stdio: "inherit" });
  const exit = new Promise<number | null>((resolve, reject) => child.on("exit", resolve).on("error", reject));
  // Not the timeout option of spawn(): its timer is the mocked one here.
  realSetTimeout(() => child.kill("SIGKILL"), guard.timeout).unref();
  const read = (name: string) => (existsSync(join(own, name)) ? readFileSync(join(own, name), "utf8") : "");
  const pids = async (): Promise<number[]> => {
    await waitFor(() => read("a") !== "" && read("b") !== "", "the trees have started", exit);
    const all = [...JSON.parse(read("a")), ...JSON.parse(read("b"))];
    // Stopped after the test, also when the parent left them behind.
    started.push(...all);
    return all;
  };
  return { own, child, exit, read, pids };
}

const signals = [["SIGINT", "SIGTERM", 130], ["SIGTERM", "SIGHUP", 143], ["SIGHUP", "SIGINT", 129]] as const;
for (const [signal, second, code] of signals) {
  test(`${signal} to the parent stops all programs, runs the cleanups and exits with ${code}`, async () => {
    const { own, child, exit, read, pids } = parent("wait");
    try {
      const all = await pids();
      child.kill(signal);
      await waitFor(() => read("log") !== "", "the first cleanup has run", exit);
      child.kill(second);
      writeFileSync(join(own, "go"), "");
      assert.equal(await exit, code);
      // Last registered runs first, and no interrupted run() returns to its caller.
      // A cleanup starts only when the stopped programs have ended.
      assert.equal(read("log"), "programs left: 0\nlast registered: ran\nfirst registered\n");
      await gone(all);
    } finally {
      child.kill("SIGKILL");
    }
  });
}

test("a parent that exits on its own leaves no program running", async () => {
  const { exit, pids } = parent("exit");
  const all = await pids();
  assert.equal(await exit, 7);
  await gone(all);
});

for (const [mode, ending] of [["end", "ends normally"], ["exit", "calls process.exit(0) after run()"]] as const) {
  test(`after a signal run() starts nothing and never settles, when the caller ${ending}`, () => {
    const own = mkdtempSync(join(folder, "late-"));
    const result = spawnSync(process.execPath, [fixture("late.ts"), own, mode], { ...guard, encoding: "utf8" });
    assert.equal(result.stdout, "");
    assert.equal(result.status, 143);
    assert.equal(readFileSync(join(own, "log"), "utf8"), "interrupted before: false\nstarted a program: false\ncleaned: result\n");
  });
}

test("process.exit(0) during the cleanups still exits with the signal's code", () => {
  const own = mkdtempSync(join(folder, "late-"));
  const result = spawnSync(process.execPath, [fixture("late.ts"), own, "exit-without-run"], guard);
  assert.equal(result.status, 143);
});

for (const [mode, what] of [["program", "a program that runs on"], ["run", "the exported run()"]] as const) {
  test(`a cleanup that waits for ${what} is left after 30 seconds`, async () => {
    const own = mkdtempSync(join(folder, "stuck-"));
    const result = spawnSync(process.execPath, [fixture("stuck.ts"), own, mode], guard);
    const pidFile = join(own, "pids");
    const pids: number[] = existsSync(pidFile) ? JSON.parse(readFileSync(pidFile, "utf8")) : [];
    started.push(...pids);
    assert.equal(result.status, 143);
    assert.equal(readFileSync(join(own, "log"), "utf8"), "stuck cleanup\n29999 ms passed\nnext cleanup\n");
    assert.equal(pids.length, mode === "program" ? 2 : 0);
    await gone(pids);
  });
}

function clean(env: Record<string, string>) {
  const script = `
    const { saveAndCleanEnvironment } = await import(${JSON.stringify(new URL("../../src/process.ts", import.meta.url).href)});
    const host = saveAndCleanEnvironment("/own/tmp");
    process.stdout.write(JSON.stringify({ host, env: process.env }));
  `;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { ...guard, env, encoding: "utf8" }));
}

const cleaned = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: "/own/tmp" };

test("saveAndCleanEnvironment keeps the host values and removes everything else", () => {
  const host = { HOME: "/h", XDG_CONFIG_HOME: "/c", XDG_RUNTIME_DIR: "/r", DOCKER_HOST: "unix:///d" };
  const other = { PATH: "/evil", LANG: "de_DE", TMPDIR: "/t", NODE_OPTIONS: "", GOMAXPROCS: "1" };
  assert.deepEqual(clean({ ...host, ...other }), { host, env: cleaned });
});

test("saveAndCleanEnvironment leaves out what the host does not have", () => {
  assert.deepEqual(clean({ HOME: "/h" }), { host: { HOME: "/h" }, env: cleaned });
});

test("leave() kills the programs that still run, and ends with the given exit code", async () => {
  const seen = join(folder, "left");
  const script = `
    import { existsSync } from "node:fs";
    import { leave, run } from ${JSON.stringify(new URL("../../src/process.ts", import.meta.url).href)};
    void run({ program: "/bin/sh", args: ["-c", "echo $$ > ${seen}.tmp; mv ${seen}.tmp ${seen}; exec sleep 600"],
      cwd: "/", timeoutMs: 600_000, maxOutputBytes: 1 });
    while (!existsSync(${JSON.stringify(seen)})) await new Promise((done) => setTimeout(done, 20));
    leave(7);
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { ...guard, encoding: "utf8" });
  const pid = Number(readFileSync(seen, "utf8"));
  started.push(pid);
  assert.deepEqual([child.status, child.signal, child.stderr], [7, null, ""]);
  await gone([pid]);
});

test("nothing in src ends the process with process.exit()", () => {
  // In Node 24 it can hang: it waits for V8's background threads, and one can wait for the main thread.
  const src = fileURLToPath(new URL("../../src/", import.meta.url));
  const calls = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((name) =>
    name.endsWith(".ts") && readFileSync(join(src, name), "utf8").includes("process.exit("));
  assert.deepEqual(calls, []);
});

// Each end that run() itself brings about, both ways.
const ENDS = [["hang", "timeout"], ["flood", "output_limit"], ["leave", "exit"]] as const;
const WAYS = [["cgroup", undefined], ["proc", "proc"]] as const;
const skip = (way: string) => (way === "cgroup" && !writable ? "no cgroup of its own can be made here" : false);

// The groups that this process has made and not removed.
const leftGroups = (pid = process.pid) =>
  writable ? readdirSync(ownGroup).filter((name) => name.startsWith(`viper-ts-${pid}-`)) : [];

// `survives` says that the child lives on: it can hold the output open, until the drain time.
async function ended(
  mode: string, ending: string, child: string, more: Partial<Parameters<typeof run>[0]> = {}, survives = false,
) {
  const { done, pids } = await tree(mode, { maxOutputBytes: 100000, ...more }, child);
  if (ending === "timeout") mock.timers.tick(5000);
  if (survives) {
    await reaped(pids[0]!);
    mock.timers.tick(1000);
  }
  const result = await done;
  assert.equal(result.ended, ending);
  return { result, pids };
}

for (const [way, contain] of WAYS) {
  for (const [mode, ending] of ENDS) {
    for (const child of ["session", "daemon"]) {
      test(`${way}: a ${child} child is stopped when the program ends with ${ending}`, { skip: skip(way) }, async () => {
        const { result, pids } = await ended(mode, ending, child, { contain });
        assert.equal(result.containment, way);
        await gone(pids);
        assert.deepEqual(leftGroups(), []);
      });
    }
  }

  // With an empty environment a process carries no run ID. It is still found while its
  // parent lives, or while it is in the program's session.
  test(`${way}: a child with a cleared environment is stopped at the time limit`, { skip: skip(way) }, async () => {
    const { pids } = await ended("hang", "timeout", "cleared", { contain });
    await gone(pids);
  });

  // The limit of the "proc" way, and only of it: after its parent has ended, nothing shows
  // which program such a process in a session of its own came from.
  // The same for a program file that cannot be read: its environment is then refused, and a
  // process that cannot be shown to be of the run is not taken to be.
  for (const [child, mode, ending] of [
    ["cleared", "leave", "exit"], ["lost", "hang", "timeout"], ["unreadable", "hang", "timeout"],
  ] as const) {
    const fate = way === "cgroup" ? "is stopped" : "is not found";
    // Root can read the file, and so the environment of its process too.
    const skipped = child === "unreadable" && process.getuid!() === 0 ? "root can read every file" : skip(way);
    test(`${way}: a ${child} child without its parent ${fate}`, { skip: skipped }, async () => {
      const { pids } = await ended(mode, ending, child, { contain }, way === "proc");
      if (way === "cgroup") return gone(pids);
      await gone([pids[0]!]);
      assert.ok(running(pids[1]!));
    });
  }

  test(`${way}: processes that run() did not start stay alive`, { skip: skip(way) }, async () => {
    for (const child of ["session", "daemon"]) {
      const { done, pids } = await tree("hang", { contain }, child);
      // Started while the tree runs, in sessions of their own like the children that are
      // stopped: one with another run's ID and one with none.
      const foreign = [{ VIPER_TS_RUN: "00000000-0000-0000-0000-000000000000" }, {}].map((env) =>
        spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", env }).pid!);
      started.push(...foreign);
      mock.timers.tick(5000);
      await done;
      await gone(pids);
      assert.deepEqual(foreign.map(running), [true, true]);
    }
  });

  test(`${way}: a program that cannot start leaves no group`, { skip: skip(way) }, async () => {
    await assert.rejects(
      run({ program: join(folder, "none"), args: [], cwd: folder, timeoutMs: 5000, maxOutputBytes: 100, contain }),
      { code: "ENOENT" },
    );
    assert.deepEqual(leftGroups(), []);
  });
}

test("run stops only the process group when asked to, and says so", async () => {
  // As for a container engine, whose helpers must outlive the program.
  const { result, pids } = await ended("hang", "timeout", "session", { contain: "group" }, true);
  assert.equal(result.containment, "group");
  await gone([pids[0]!]);
  assert.ok(running(pids[1]!));
  assert.deepEqual(leftGroups(), []);
});

// The same for the ends that come from outside: a signal to Viper-TS, and its own exit.
for (const [way, contain] of WAYS) {
  for (const child of ["session", "daemon"]) {
    for (const [mode, code, ending] of [["wait", 143, "SIGTERM"], ["exit", 7, "an exit"]] as const) {
      test(`${way}: ${ending} of the parent stops a ${child} child and leaves no group`, { skip: skip(way) }, async () => {
        const { own, child: running, exit, pids } = parent(mode, contain ?? "", child);
        try {
          const all = await pids();
          if (mode === "wait") {
            writeFileSync(join(own, "go"), "");
            running.kill("SIGTERM");
          }
          assert.equal(await exit, code);
          await gone(all);
          assert.deepEqual(leftGroups(running.pid), []);
        } finally {
          running.kill("SIGKILL");
        }
      });
    }
  }
}

// A scope of its own, in which the fixture is alone: only then can the memory controller
// be turned on for the groups of its programs.
const scope = ["--user", "--scope", "-q", "-p", "Delegate=yes", "-p", "MemoryMax=2G", "-p", "TasksMax=256", "--"];
const delegated = spawnSync("systemd-run", [...scope, "true"]).status === 0;

test("a memory limit stops the whole tree and says that it was reached", {
  skip: !delegated && "systemd-run cannot make a cgroup of its own here",
}, () => {
  const output = execFileSync("systemd-run", [...scope, process.execPath, fixture("memory.ts")], { ...guard, timeout: HANG_MS, encoding: "utf8" });
  const common = { ended: "exit", containment: "cgroup" };
  assert.deepEqual(JSON.parse(output), {
    over: { ...common, memory: { enforced: true, reached: true }, signal: "SIGKILL", exitCode: null },
    under: { ...common, memory: { enforced: true, reached: false }, signal: null, exitCode: 0 },
    moved: false,
    left: [],
    controllers: "",
  });
});

test("a kill for a limit around Viper-TS is not reported as the program's limit", {
  skip: !delegated && "systemd-run cannot make a cgroup of its own here",
}, () => {
  // The last -p of a name holds. Without swap, and without systemd ending the whole scope.
  const low = [...scope.slice(0, -1), "-p", "MemoryMax=384M", "-p", "MemorySwapMax=0", "-p", "OOMPolicy=continue", "--"];
  const output = execFileSync(
    "systemd-run", [...low, process.execPath, fixture("memory.ts"), "outer"], { ...guard, timeout: HANG_MS, encoding: "utf8" });
  assert.deepEqual(JSON.parse(output), { memory: { enforced: true, reached: false }, signal: "SIGKILL" });
});

test("run says that a memory limit was not enforced where it cannot be", async () => {
  const limited = await node("", { contain: "proc", memoryLimitBytes: 1 << 30 });
  assert.deepEqual(limited.memory, { enforced: false, reached: false });
  assert.equal((await node("", { contain: "proc" })).memory, undefined);
});

test("what a container engine starts is left running, also the removal of the container", async () => {
  // A stand-in that starts a helper in its own session at each call, as Podman does.
  const engine = join(folder, "engine");
  const helpers = join(folder, "helpers");
  writeFileSync(engine, `#!/bin/sh
# The helper writes its line once it is in its session, and only then does the call end.
setsid --fork sh -c 'echo "$1 $$" >>"$2"; exec sleep 600' helper "$1" ${helpers} </dev/null >/dev/null 2>&1
until grep -qs "^$1 " ${helpers}; do sleep 0.01; done
echo "podman version 1.0"
`, { mode: 0o755 });
  const calls = () => readFileSync(helpers, "utf8").trim().split("\n").map((line) => line.split(" "));
  try {
    const found = await checkContainerEngine({ containerPath: engine, containerEngine: "podman" } as HostConfig, {});
    assert.ok("engine" in found);
    const work = mkdtempSync(join(folder, "work-"));
    await replayInContainer(found.engine, "image", { folder: work, module: new Uint8Array(), export: "id", inputs: [] });
    assert.deepEqual(calls().map(([command]) => command), ["--version", "run", "rm"]);
    assert.deepEqual(calls().map(([, pid]) => running(Number(pid))), [true, true, true]);
  } finally {
    if (existsSync(helpers)) started.push(...calls().map(([, pid]) => Number(pid)));
  }
});

// cgroup.kill and the group are gone then, and only the search in /proc is left.
test("cgroup: a program that leaves and removes its group is stopped at the time limit", { skip: skip("cgroup") }, async () => {
  const { pids } = await ended("removed", "timeout", "session");
  await gone(pids);
  assert.deepEqual(leftGroups(), []);
});

// cgroup.kill does not reach a process that has moved itself to another group of the same user.
for (const [child, mode, ending] of [
  ["moved", "hang", "timeout"], ["moved", "leave", "exit"],
  ["moved-daemon", "hang", "timeout"], ["moved-daemon", "leave", "exit"],
] as const) {
  test(`cgroup: a ${child} child is stopped when the program ends with ${ending}`, { skip: skip("cgroup") }, async () => {
    // With the drain time, so that a child that is left alive does not hang the test.
    const { result, pids } = await ended(mode, ending, child, {}, true);
    assert.equal(result.containment, "cgroup");
    await gone(pids);
    assert.deepEqual(leftGroups(), []);
  });
}

// Counts the lists of /proc that are read. A search reads two.
function lists(): { count: () => number; restore: () => void } {
  const list = fs.readdirSync;
  let count = 0;
  const mocked = mock.method(fs, "readdirSync", ((path: string, options?: never) => {
    if (path === "/proc") count++;
    return list(path, options);
  }) as typeof fs.readdirSync);
  syncBuiltinESMExports();
  return {
    count: () => count,
    restore() {
      mocked.mock.restore();
      syncBuiltinESMExports();
    },
  };
}

test("cgroup: a program that leaves nothing behind is searched for once", { skip: skip("cgroup") }, async () => {
  const seen = lists();
  try {
    await run({ program: "/bin/true", args: [], cwd: folder, timeoutMs: 5000, maxOutputBytes: 100 });
    assert.equal(seen.count(), 2);
  } finally {
    seen.restore();
  }
});

// The group is stopped first. Then nothing shows any more where a process came from that has
// left the group and the session and has no variables. It holds the output open, so the
// search is made again when that is closed.
test("cgroup: a moved-cleared child is not found, and is searched for again", { skip: skip("cgroup") }, async () => {
  const seen = lists();
  try {
    const { pids } = await ended("leave", "exit", "moved-cleared", {}, true);
    assert.ok(running(pids[1]!));
    assert.equal(seen.count(), 4);
    assert.deepEqual(leftGroups(), []);
  } finally {
    seen.restore();
  }
});

test("cgroup: a moved-cleared child is not found at the time limit", { skip: skip("cgroup") }, async () => {
  const { pids } = await ended("hang", "timeout", "moved-cleared", {}, true);
  await gone([pids[0]!]);
  assert.ok(running(pids[1]!));
});

for (const [way, contain] of WAYS) {
  test(`${way}: at the program's end its group is signalled first, and once`, { skip: skip(way) }, async () => {
    const events: (number | string)[] = [];
    const list = fs.readdirSync;
    const listed = mock.method(fs, "readdirSync", ((path: string, options?: never) => {
      if (path === "/proc") events.push("search");
      return list(path, options);
    }) as typeof fs.readdirSync);
    const kill = process.kill.bind(process);
    const killed = mock.method(process, "kill", (pid: number, signal?: string | number) => {
      events.push(pid);
      return kill(pid, signal);
    });
    syncBuiltinESMExports();
    try {
      const { done, pids } = await tree("leave", { contain });
      await done;
      const group = -pids[0]!;
      assert.equal(events.find((event) => event === "search" || event === group), group);
      assert.equal(events.filter((event) => event === group).length, 1);
    } finally {
      listed.mock.restore();
      killed.mock.restore();
      syncBuiltinESMExports();
    }
  });
}

test("run does not signal the group again when the output limit is reached after the end", async () => {
  const kill = mock.method(process, "kill");
  try {
    // "started\n" fills the limit, and the child writes more once the program is gone.
    const { done, pids, pidFile } = await tree("late", { contain: "group", maxOutputBytes: 8 });
    await reaped(pids[0]!);
    writeFileSync(`${pidFile}.go`, "");
    assert.equal((await done).ended, "output_limit");
    assert.equal(kill.mock.calls.filter((call) => call.arguments[0] === -pids[0]!).length, 1);
  } finally {
    kill.mock.restore();
  }
});

// The processes that have `text` in their command line.
const holding = (text: string) => readdirSync("/proc").filter((name) => {
  try {
    return /^\d+$/.test(name) && readFileSync(`/proc/${name}/cmdline`, "utf8").includes(text) && running(Number(name));
  } catch {
    return false;
  }
});

// Each link of the chain lives for about a millisecond, so one look at /proc can miss it.
for (const [way, contain] of WAYS) {
  // No time limit: how long ten scans of /proc take depends on the machine.
  test(`${way}: a chain of processes that fork and end is stopped`, { skip: skip(way), timeout: Infinity }, async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const stop = join(folder, `chain-${way}-${attempt}`);
      const log = `${stop}.log`;
      writeFileSync(stop, "");
      try {
        // The program ends once the chain runs.
        await run({
          program: "/bin/sh",
          args: ["-c", 'setsid --fork sh "$0" "$1" "$2"; until [ -s "$2" ] || [ ! -e "$1" ]; do sleep 0.01; done',
            fixture("chain.sh"), stop, log],
          cwd: folder, timeoutMs: 5000, maxOutputBytes: 100, contain,
        });
        // Many looks, each of which can miss a link that there is.
        for (let look = 0; look < 10; look++) assert.deepEqual(holding(stop), [], `attempt ${attempt}`);
      } finally {
        rmSync(stop); // Ends a chain that is left.
      }
    }
  });
}

// A process ID namespace of its own, in which the next process ID can be chosen.
const namespace = ["--user", "--map-root-user", "--pid", "--fork", "--mount-proc", "--kill-child"];
const separate = spawnSync("unshare", [...namespace, "true"]).status === 0;

// A session ID is a process ID, and is used again. The session is then not the program's.
for (const [when, at] of [["drain", "after the search"], ["search", "during the search"]] as const) {
  for (const mode of ["ended", "alive"]) {
    test(`proc: a session that got the program's ID ${at} is left alone (its leader ${mode})`, {
      skip: !separate && "unshare cannot make a process ID namespace here",
    }, () => {
      const own = mkdtempSync(join(folder, "reuse-"));
      const output = execFileSync(
        "unshare", [...namespace, process.execPath, fixture("reuse.ts"), own, mode, when],
        { ...guard, encoding: "utf8" },
      );
      assert.deepEqual(JSON.parse(output), { taken: true, alive: true });
    });
  }
}

// The parent ID of a process can be a foreign process's by the time it is looked up.
test("proc: a child of the process that got the ID of a member of the tree is left alone", {
  skip: !separate && "unshare cannot make a process ID namespace here",
}, () => {
  const own = mkdtempSync(join(folder, "reuse-"));
  const output = execFileSync(
    "unshare", [...namespace, process.execPath, fixture("reuse.ts"), own, "alive", "parent"],
    { ...guard, encoding: "utf8" },
  );
  assert.deepEqual(JSON.parse(output), { taken: true, alive: true });
});

// The kernel gives out process IDs upwards and begins again at the end, so after that the newest
// process has a lower ID than older ones. The chain has moved on when these are looked at first.
for (const order of ["high", "low"]) {
  test(`proc: a chain of processes is stopped when its IDs are ${order === "high" ? "above" : "below"} those of older ones`, {
    skip: !separate && "unshare cannot make a process ID namespace here",
  }, () => {
    const own = mkdtempSync(join(folder, "wrap-"));
    // Below a shell, which collects the links as the first process of the namespace.
    const output = execFileSync(
      "unshare", [...namespace, "sh", "-c", '"$@"; exit $?', "sh", process.execPath, fixture("wrap.ts"), own, order],
      { ...guard, encoding: "utf8" },
    );
    assert.deepEqual(JSON.parse(output), { alive: false, marked: false, below: order === "low" });
  });
}

// While a process starts a program file, the kernel shows its environment as empty for a moment.
test("proc: a process whose environment is empty while it starts a program is stopped", async () => {
  const { done, pids } = await tree("hang", { contain: "proc" }, "daemon");
  // Empty for more reads than a search makes scans. No time passes for the search from the first of
  // these reads to the last, so how long it waits does not depend on how fast the machine is.
  const read = fs.readFileSync;
  let empty = 20;
  const environ = mock.method(fs, "readFileSync", ((path: string, options: "utf8") =>
    path === `/proc/${pids[1]}/environ` && empty > 0 && empty-- > 0 ? "" : read(path, options)) as typeof fs.readFileSync);
  const clock = performance.now.bind(performance);
  const frozen = clock();
  const now = mock.method(performance, "now", () => (empty > 0 && empty < 20 ? frozen : clock()));
  syncBuiltinESMExports();
  try {
    mock.timers.tick(5000);
    await done;
  } finally {
    environ.mock.restore();
    now.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(!running(pids[1]!), "the child was left");
});

// On a loaded computer a program file takes longer to start than a search waits, and longer than its scans take.
// The kernel then shows an environment with no address yet: a search goes on until it can be read.
test("proc: a process that is slower to start its program file than the search waits is still stopped", async () => {
  // The child does not hold the output open: run() ends also when the child is left.
  const { done, pids } = await tree("hang", { contain: "proc" }, "daemon");
  // The program starts for twelve scans, more than end a search that has nothing left.
  let lists = 0;
  const signals = await searching(done, (path, text) => {
    if (path === "/proc/loadavg") lists++;
    if (lists > 24) return text();
    if (path === `/proc/${pids[1]}/environ`) return "";
    if (path !== `/proc/${pids[1]}/stat`) return text();
    const line = text();
    const fields = line.slice(line.lastIndexOf(")") + 2).split(" ");
    // env_start and env_end.
    fields[47] = fields[48] = "0";
    return line.slice(0, line.lastIndexOf(")") + 2) + fields.join(" ");
  });
  assert.ok(signals.some(({ pid, signal }) => pid === pids[1] && signal === "SIGKILL"), "the child was left");
  await gone(pids);
});

// A program start that never ends must not cost every stop of the tree the whole time of a search.
test("proc: a process that used up one search while starting its program file is not waited for again", async () => {
  const tree = createTree("proc");
  tree.spawn((env) => {
    const child = spawn("/bin/sleep", ["600"], { detached: true, stdio: "ignore", env: { ...env } });
    started.push(child.pid!);
    return child;
  });
  const stuck = foreigner();
  const read = fs.readFileSync;
  // The search's clock moves only where it reads the entry of the process that does not finish its start.
  const clock = { now: 0 };
  const files = mock.method(fs, "readFileSync", ((path: string, options: "utf8") => {
    const text = read(path, options) as string;
    if (path !== `/proc/${stuck}/stat`) return text;
    clock.now += 100;
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    // env_start and env_end.
    fields[47] = fields[48] = "0";
    return text.slice(0, text.lastIndexOf(")") + 2) + fields.join(" ");
  }) as typeof fs.readFileSync);
  const now = mock.method(performance, "now", () => ++clock.now);
  const seen = lists();
  try {
    tree.kill();
    const first = seen.count() / 2;
    assert.ok(first > 10, `the first search ended after ${first} scans`);
    tree.kill();
    const second = seen.count() / 2 - first;
    assert.ok(second <= 5, `the second search took ${second} scans`);
  } finally {
    seen.restore();
    files.mock.restore();
    now.mock.restore();
    syncBuiltinESMExports();
    tree.close();
  }
});

// The file that names the newest ID can be missing, or empty where it is masked, or count the IDs of
// another PID namespace. Only the order of a search depends on it.
for (const [name, loadavg] of [
  ["cannot be read", undefined], ["is empty", ""],
  ["names an ID below all others", "0.00 0.00 0.00 1/1 1\n"], ["names an ID above all others", "0.00 0.00 0.00 1/1 8000000\n"],
] as const) {
  test(`proc: the tree is stopped where /proc/loadavg ${name}`, async () => {
    const { done, pids } = await tree("hang", { contain: "proc" }, "daemon");
    const read = fs.readFileSync;
    const file = mock.method(fs, "readFileSync", ((path: string, options: "utf8") => {
      if (path !== "/proc/loadavg") return read(path, options);
      if (loadavg === undefined) throw new Error("ENOENT");
      return loadavg;
    }) as typeof fs.readFileSync);
    syncBuiltinESMExports();
    try {
      mock.timers.tick(5000);
      await done;
    } finally {
      file.mock.restore();
      syncBuiltinESMExports();
    }
    await gone(pids);
  });
}

// A process can keep an empty environment. No search waits for it a second time, and a process of
// session 0, such as a thread of the kernel, is never waited for.
for (const [name, session] of [
  ["a process that keeps an empty environment is waited for once", undefined],
  ["a process of session 0 is not waited for", "0"],
] as const) {
  test(`proc: ${name}`, async () => {
    const { done } = await tree("hang", { contain: "proc" });
    const foreign = spawn("/bin/sleep", ["600"], { detached: true, stdio: "ignore", env: {} }).pid!;
    started.push(foreign);
    const read = fs.readFileSync;
    let reads = 0;
    const files = mock.method(fs, "readFileSync", ((path: string, options: "utf8") => {
      if (path === `/proc/${foreign}/environ`) reads++;
      const text = read(path, options);
      if (session === undefined || path !== `/proc/${foreign}/stat`) return text;
      const at = text.lastIndexOf(")") + 2;
      const fields = text.slice(at).split(" ");
      fields[3] = session;
      return text.slice(0, at) + fields.join(" ");
    }) as typeof fs.readFileSync);
    // The search's clock passes a millisecond each time it is read, so a wait is as many reads on any machine.
    let time = performance.now();
    const now = mock.method(performance, "now", () => ++time);
    const seen = lists();
    try {
      mock.timers.tick(5000);
      await done;
    } finally {
      seen.restore();
      files.mock.restore();
      now.mock.restore();
      syncBuiltinESMExports();
    }
    // Each scan lists /proc twice and reads the environment twice. A wait reads it more often.
    const scans = seen.count() / 2;
    assert.ok(scans >= 3, `scans: ${scans}`);
    assert.ok(session === undefined ? reads > 2 * scans && reads <= 2 * scans + 3 : reads === 2 * scans, `${reads} reads in ${scans} scans`);
    assert.match(readFileSync(`/proc/${foreign}/stat`, "utf8"), /\) [RSD] /);
  });
}

// Calls `during` with mocks of readFileSync, performance.now and process.kill, and records the signals. The
// search's clock is `clock.now`, which only the mocked reads and the calls of performance.now move.
async function searching(
  done: Promise<unknown>,
  file: (path: string, text: () => string, clock: { now: number }) => string,
  sent: (pid: number, signal: unknown) => void = () => {},
) {
  const read = fs.readFileSync;
  const clock = { now: performance.now() };
  const files = mock.method(fs, "readFileSync", ((path: string, options: "utf8") =>
    file(path, () => read(path, options), clock)) as typeof fs.readFileSync);
  const now = mock.method(performance, "now", () => ++clock.now);
  const seen = lists();
  const signals: { pid: number; signal: unknown; scan: number }[] = [];
  const kill = process.kill.bind(process);
  const killed = mock.method(process, "kill", (pid: number, signal?: string | number) => {
    // A scan lists /proc twice.
    signals.push({ pid, signal, scan: Math.ceil(seen.count() / 2) });
    sent(pid, signal);
    return kill(pid, signal);
  });
  try {
    mock.timers.tick(5000);
    await done;
  } finally {
    seen.restore();
    files.mock.restore();
    now.mock.restore();
    killed.mock.restore();
    syncBuiltinESMExports();
  }
  return signals;
}

// Processes that run() did not start, with an environment that is empty or has no run ID.
function foreigner(env: Record<string, string> = {}): number {
  const pid = spawn("/bin/sleep", ["600"], { detached: true, stdio: "ignore", env }).pid!;
  started.push(pid);
  return pid;
}

// The time limit of a search can pass during one scan, after processes have been stopped.
test("proc: what a search has stopped is killed also when its time is up", async () => {
  // The child does not hold the output open: run() ends also when the child is left.
  const { done, pids } = await tree("hang", { contain: "proc" }, "daemon");
  const foreign = foreigner();
  const signals = await searching(done, (path, text, clock) => {
    if (path === `/proc/${foreign}/environ`) clock.now += 20_000;
    return text();
  });
  assert.ok(signals.some(({ pid, signal }) => pid === pids[1] && signal === "SIGSTOP"), "the child was not stopped");
  assert.ok(signals.some(({ pid, signal }) => pid === pids[1] && signal === "SIGKILL"), "the child was left stopped");
  await gone(pids);
});

// The kill at the end of a search goes on where one of the processes cannot be looked at any more.
test("proc: one process that cannot be looked at does not leave the others stopped", async () => {
  const { done, pids } = await tree("hang", { contain: "proc" }, "daemon");
  let first: number | undefined;
  const stat = fs.statSync;
  const owners = mock.method(fs, "statSync", ((path: string, options?: never) => {
    if (path === `/proc/${first}`) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return stat(path, options);
  }) as typeof fs.statSync);
  try {
    const signals = await searching(done, (_path, text) => text(), (pid, signal) => {
      if (signal === "SIGSTOP" && pids.includes(pid)) first ??= pid;
    });
    const stopped = signals.filter(({ pid, signal }) => signal === "SIGSTOP" && pids.includes(pid) && pid !== first);
    assert.ok(stopped.length > 0, "only one was stopped");
    for (const { pid } of stopped) {
      assert.ok(signals.some((one) => one.pid === pid && one.signal === "SIGKILL"), `${pid} was left stopped`);
    }
  } finally {
    owners.mock.restore();
    syncBuiltinESMExports();
  }
});

test("proc: the waits of one search share one limit", async () => {
  const { done } = await tree("hang", { contain: "proc" });
  const foreign = [foreigner(), foreigner(), foreigner()];
  const reads = new Map<number, number>(foreign.map((pid) => [pid, 0]));
  let lists = 0;
  const list = fs.readdirSync;
  const listed = mock.method(fs, "readdirSync", ((path: string, options?: never) => {
    if (path === "/proc") lists++;
    return list(path, options);
  }) as typeof fs.readdirSync);
  try {
    await searching(done, (path, text, clock) => {
      const pid = Number(/^\/proc\/(\d+)\/environ$/.exec(path)?.[1]);
      // The first scan.
      if (reads.has(pid) && lists <= 2) {
        reads.set(pid, reads.get(pid)! + 1);
        clock.now += 60;
      }
      return text();
    });
  } finally {
    listed.mock.restore();
    syncBuiltinESMExports();
  }
  // Without a wait a process is read twice. Only one wait has time.
  assert.deepEqual([...reads.values()].filter((count) => count > 2).length, 1, `${[...reads.values()]}`);
});

// The clock can pass the limit of a wait while the environment is read, when the search has to wait
// for a processor there.
test("proc: a wait ends only after a read that began past its limit", async () => {
  const { done, pids } = await tree("hang", { contain: "proc" }, "daemon");
  // Empty for the look that finds no run ID, for the first read of the wait, and for one read during which
  // the time passes.
  let empty = 3;
  const signals = await searching(done, (path, text, clock) => {
    if (path !== `/proc/${pids[1]}/environ` || empty === 0) return text();
    if (--empty === 0) clock.now += 1000;
    return "";
  });
  assert.equal(signals.find(({ pid }) => pid === pids[1])?.scan, 1);
});

// The newest process is the one with the last ID given out, not the one with the highest.
test("proc: the processes are read by their age, not by their IDs", async () => {
  const { done } = await tree("hang", { contain: "proc" });
  const foreign = [foreigner({ A: "1" }), foreigner({ A: "1" })].sort((a, b) => a - b);
  const order: number[] = [];
  await searching(done, (path, text) => {
    if (path === "/proc/loadavg") return `0.00 0.00 0.00 1/1 ${foreign[0]}\n`;
    for (const pid of foreign) if (path === `/proc/${pid}/environ`) order.push(pid);
    return text();
  });
  assert.equal(order[0], foreign[0]);
});

test("proc: a process that loses the run ID between a wait and the signal is not signalled", async () => {
  const { done, pids } = await tree("hang", { contain: "proc" }, "daemon");
  let reads = 0;
  // Empty, empty, the run ID once, and another program's environment from then on.
  const signals = await searching(done, (path, text) => {
    if (path !== `/proc/${pids[1]}/environ`) return text();
    reads++;
    return reads <= 2 ? "" : reads === 3 ? text() : "A=1\0";
  });
  assert.ok(reads > 3, `${reads} reads`);
  assert.deepEqual(signals.filter(({ pid }) => pid === pids[1]), []);
  assert.ok(running(pids[1]!));
});

test("proc: a process of another user is not looked up", async () => {
  const { done } = await tree("hang", { contain: "proc" });
  const foreign = foreigner({ A: "1" });
  // It is not in the list of /proc, and has the last ID given out: it is looked up, and is another user's.
  const list = fs.readdirSync;
  const listed = mock.method(fs, "readdirSync", ((path: string, options?: never) => {
    const names = list(path, options) as string[];
    return path === "/proc" ? names.filter((name) => name !== String(foreign)) : names;
  }) as typeof fs.readdirSync);
  const stat = fs.statSync;
  let asked = 0;
  const owners = mock.method(fs, "statSync", ((path: string, options?: never) => {
    const found = stat(path, options);
    if (path !== `/proc/${foreign}`) return found;
    asked++;
    return { uid: process.getuid!() + 1 };
  }) as typeof fs.statSync);
  const opened: string[] = [];
  try {
    await searching(done, (path, text) => {
      opened.push(path);
      return path === "/proc/loadavg" ? `0.00 0.00 0.00 1/1 ${foreign}\n` : text();
    });
  } finally {
    listed.mock.restore();
    owners.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(asked > 0);
  assert.deepEqual(opened.filter((path) => path.startsWith(`/proc/${foreign}/`)), []);
});

test("proc: a thread is not taken for a process", async () => {
  const { done, pids } = await tree("hang", { contain: "proc" }, "daemon");
  const tasks = () => readdirSync(`/proc/${pids[1]}/task`).map(Number).filter((id) => id !== pids[1]);
  await waitFor(() => tasks().length > 0, "the child has threads");
  const threads = tasks();
  const last = Math.max(...threads);
  const opened: string[] = [];
  const signals = await searching(done, (path, text) => {
    opened.push(path);
    return path === "/proc/loadavg" ? `0.00 0.00 0.00 1/1 ${last}\n` : text();
  });
  assert.ok(opened.includes(`/proc/${last}/status`), "the thread was not looked up");
  assert.deepEqual(opened.filter((path) => threads.some((id) => path === `/proc/${id}/environ`)), []);
  assert.deepEqual(signals.filter(({ pid }) => threads.includes(pid)), []);
});

// With the /proc of another PID namespace, an ID that is read there names another process for
// process.kill(). Then nothing is searched: with a cgroup the program runs, without one it does not.
const refused = /proc file system does not show the PID namespace of Viper-TS/;
for (const [way, proc] of [["proc", "another"], ["default", "another"], ["proc", "its own"]] as const) {
  test(`${way}: with the /proc of ${proc} namespace`, {
    skip: !separate && "unshare cannot make a process ID namespace here",
  }, () => {
    const own = mkdtempSync(join(folder, "outside-"));
    const flags = proc === "another" ? namespace.filter((flag) => flag !== "--mount-proc") : namespace;
    const output = JSON.parse(execFileSync(
      "unshare", [...flags, process.execPath, fixture("outside.ts"), own, way], { ...guard, encoding: "utf8" }));
    if (proc === "its own") {
      assert.equal(output.outcome, "proc");
      assert.ok(output.started);
    } else if (way === "default" && writable) {
      assert.deepEqual(output, { outcome: "cgroup-only", started: true, others: [] });
    } else {
      assert.match(output.outcome, refused);
      assert.deepEqual({ started: output.started, others: output.others }, { started: false, others: [] });
    }
  });
}

// Calls `during` with /proc/self/status read as `status`. undefined: it cannot be read.
async function withStatus(status: string | undefined, during: () => Promise<void>): Promise<void> {
  const read = fs.readFileSync;
  const mocked = mock.method(fs, "readFileSync", ((path: string, options: "utf8") => {
    if (path !== "/proc/self/status") return read(path, options);
    if (status === undefined) throw new Error("EACCES");
    return status;
  }) as typeof fs.readFileSync);
  syncBuiltinESMExports();
  try {
    await during();
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
}

for (const [name, status] of [
  ["cannot be read", undefined], ["has no NSpid", "Name:\tnode\n"],
  ["shows another ID", `NSpid:\t${process.pid + 1}\n`], ["shows two IDs", `NSpid:\t${process.pid}\t${process.pid}\n`],
] as const) {
  test(`proc: nothing is started where /proc/self/status ${name}`, async () => {
    const file = join(folder, `status-${trees++}`);
    await withStatus(status, async () => {
      await assert.rejects(
        run({ program: "/bin/touch", args: [file], cwd: folder, timeoutMs: 5000, maxOutputBytes: 100, contain: "proc" }),
        refused,
      );
    });
    assert.ok(!existsSync(file));
  });
}

// Without the NSpid line (gVisor, Linux before 4.1 or without PID namespaces) both other names of the own
// process in /proc must be its ID.
for (const [name, pid, link, runs] of [
  ["both show the own ID", process.pid, process.pid, true],
  ["its status shows another ID", process.pid + 1, process.pid, false],
  ["its self link leads to another ID", process.pid, process.pid + 1, false],
] as const) {
  test(`proc: without an NSpid line, where ${name}`, async () => {
    const file = join(folder, `status-${trees++}`);
    const readlink = fs.readlinkSync;
    const linked = mock.method(fs, "readlinkSync", ((path: string, options?: never) =>
      path === "/proc/self" ? String(link) : readlink(path, options)) as typeof fs.readlinkSync);
    try {
      await withStatus(`Name:\tnode\nPid:\t${pid}\n`, async () => {
        const done = run({
          program: "/bin/touch", args: [file], cwd: folder, timeoutMs: 5000, maxOutputBytes: 100, contain: "proc",
        });
        if (runs) assert.equal((await done).containment, "proc");
        else await assert.rejects(done, (error: Error) => refused.test(error.message) && !error.message.includes("NSpid"));
      });
    } finally {
      linked.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(existsSync(file), runs);
  });
}

test("cgroup: a program runs where /proc is not searched, and the result says so", { skip: skip("cgroup") }, async () => {
  const seen = lists();
  try {
    await withStatus("Name:\tnode\n", async () => {
      // What has left the group is not looked for, and lives on.
      const { done, pids } = await tree("leave", {}, "moved-daemon");
      assert.equal((await done).containment, "cgroup-only");
      assert.ok(running(pids[1]!));
    });
    assert.equal(seen.count(), 0);
    assert.deepEqual(leftGroups(), []);
  } finally {
    seen.restore();
  }
});

// Calls `during` with the first read of a process's entry failing with `code`: that of the program.
async function unread(code: string, during: () => Promise<void>): Promise<void> {
  const read = fs.readFileSync;
  let failed = false;
  const mocked = mock.method(fs, "readFileSync", ((path: string, options: "utf8") => {
    if (failed || !/^\/proc\/\d+\/stat$/.test(path)) return read(path, options);
    failed = true;
    throw Object.assign(new Error(code), { code });
  }) as typeof fs.readFileSync);
  syncBuiltinESMExports();
  try {
    await during();
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(failed);
}

test("proc: a program whose entry cannot be read is killed, and run() fails", async () => {
  const marker = join(folder, "unread");
  await unread("EMFILE", async () => {
    await assert.rejects(
      run({
        program: process.execPath, args: ["-e", "setInterval(() => {}, 1000)", marker], cwd: folder,
        timeoutMs: 5000, maxOutputBytes: 100, contain: "proc",
      }),
      /entry of the program in proc cannot be read \(EMFILE\)/,
    );
  });
  await waitFor(() => holding(marker).length === 0, "the program was left");
});

test("cgroup: a program whose entry cannot be read runs, and the result says what is not searched for", { skip: skip("cgroup") }, async () => {
  await unread("EMFILE", async () => {
    const result = await node("");
    assert.equal(result.containment, "cgroup-only");
    assert.equal(result.exitCode, 0);
  });
});

test("proc: a program that ended before its entry was read is a normal result, and its daemon is stopped", async () => {
  await unread("ENOENT", async () => {
    const { done, pids } = await tree("leave", { contain: "proc" }, "daemon");
    assert.equal((await done).containment, "proc");
    await gone(pids);
  });
});

// Two Viper-TS can run in one group.
const neighbour = (moment: string) => JSON.parse(
  execFileSync("systemd-run", [...scope, process.execPath, fixture("neighbour.ts"), moment], { ...guard, encoding: "utf8" }));
const noScope = !delegated && "systemd-run cannot make a cgroup of its own here";

test("a program is stopped when Viper-TS cannot leave its group again", { skip: noScope }, () => {
  assert.deepEqual(neighbour("spawn"), { failed: "EBUSY", runs: false, next: ["proc", 0], alone: true, others: [] });
});

for (const moment of ["before", "during"]) {
  test(`no memory limit where another process has a group there ${moment} it is turned on`, { skip: noScope }, () => {
    assert.deepEqual(neighbour(moment), { memory: { enforced: false, reached: false }, controllers: "", moved: false });
  });
}

test("proc: a process that got the ID of one found before is not signalled", async () => {
  const { done, pids } = await tree("hang", { contain: "proc" });
  const foreign = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", env: {} }).pid!;
  started.push(foreign);
  // The first read of its entry shows the process that had the ID before: one in the
  // program's session that started a tick earlier.
  const read = fs.readFileSync;
  let reused = false;
  const stat = mock.method(fs, "readFileSync", ((path: string, options: "utf8") => {
    const text = read(path, options);
    if (reused || path !== `/proc/${foreign}/stat`) return text;
    reused = true;
    const at = text.lastIndexOf(")") + 2;
    const fields = text.slice(at).split(" ");
    fields[3] = String(pids[0]);
    fields[19] = String(Number(fields[19]) - 1);
    return text.slice(0, at) + fields.join(" ");
  }) as typeof fs.readFileSync);
  syncBuiltinESMExports();
  try {
    mock.timers.tick(5000);
    await done;
  } finally {
    stat.mock.restore();
    syncBuiltinESMExports();
  }
  await gone(pids);
  // Neither killed nor left stopped.
  assert.ok(reused);
  assert.match(readFileSync(`/proc/${foreign}/stat`, "utf8"), /\) [RSD] /);
});

test("proc: the program's ID is looked at again right before a member of its session is signalled", async () => {
  const { done, pids } = await tree("hang", { contain: "proc" }, "session");
  const foreign = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", env: {} }).pid!;
  started.push(foreign);
  // The foreign process is shown in the program's session. Once that has been read, the
  // program's ID is shown to be another process's: it was taken after the list was read.
  const read = fs.readFileSync;
  let taken = false;
  const stat = mock.method(fs, "readFileSync", ((path: string, options: "utf8") => {
    const text = read(path, options);
    const other = path === `/proc/${foreign}/stat`;
    if (!other && (!taken || path !== `/proc/${pids[0]}/stat`)) return text;
    const at = text.lastIndexOf(")") + 2;
    const fields = text.slice(at).split(" ");
    if (other) {
      taken = true;
      fields[3] = String(pids[0]);
    } else {
      fields[19] = String(Number(fields[19]) + 1);
    }
    return text.slice(0, at) + fields.join(" ");
  }) as typeof fs.readFileSync);
  syncBuiltinESMExports();
  try {
    mock.timers.tick(5000);
    await done;
  } finally {
    stat.mock.restore();
    syncBuiltinESMExports();
  }
  await gone(pids);
  assert.ok(taken);
  // Neither killed nor left stopped.
  assert.ok(existsSync(`/proc/${foreign}`), "the foreign process was killed");
  assert.match(readFileSync(`/proc/${foreign}/stat`, "utf8"), /\) [RSD] /);
});
