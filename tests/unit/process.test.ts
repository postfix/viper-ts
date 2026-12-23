import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { run } from "../../src/process.ts";

// No time limit and no drain time of run() passes unless a test says so with tick().
// Nothing here then depends on how fast the machine is.
const realSetTimeout = globalThis.setTimeout;
beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
const started: number[] = [];
afterEach(() => {
  mock.timers.reset();
  // A test that failed must not leave a program behind, which would also keep this process alive.
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It has ended.
    }
  }
});

// Makes a defect that would hang a child program fail its test. SIGKILL, because
// the programs that use process.ts handle SIGTERM themselves.
const guard = { timeout: 60000, killSignal: "SIGKILL" } as const;

const folder = mkdtempSync(join(tmpdir(), "viper-ts-process-"));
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
  const plain = JSON.parse((await node(script)).stdout.toString());
  const own = process.env.TMPDIR === undefined ? {} : { TMPDIR: process.env.TMPDIR };
  assert.deepEqual(plain, { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", ...own });
  const more = JSON.parse((await node(script, { env: { HOME: "/h", TMPDIR: "/own" } })).stdout.toString());
  assert.deepEqual(more, { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: "/own", HOME: "/h" });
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

async function until(condition: () => boolean, what: string): Promise<void> {
  // Only a guard against a test that would never end.
  const deadline = Date.now() + 60000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out: ${what}`);
    await new Promise((resolve) => realSetTimeout(resolve, 10));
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
  await until(() => existsSync(pidFile), "the tree has started");
  const pids: number[] = JSON.parse(readFileSync(pidFile, "utf8"));
  started.push(...pids);
  return { done, pids, pidFile };
}

// The process has ended and Node has collected it, so run() has handled its exit.
const reaped = (pid: number) => until(() => !existsSync(`/proc/${pid}`), `not reaped: ${pid}`);

const gone = (pids: number[]) => until(() => !pids.some(running), `still running: ${pids}`);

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

// No await: the event loop must not see the program end before the test goes on.
function blockUntilEnded(pidFile: string): void {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const ended = () =>
    existsSync(pidFile) && /\) Z /.test(readFileSync(`/proc/${readFileSync(pidFile, "utf8").trim()}/stat`, "utf8"));
  for (const deadline = Date.now() + 60000; !ended(); Atomics.wait(pause, 0, 0, 5)) assert.ok(Date.now() < deadline);
}

test("run reports a program that ended before the limit was handled as exit", async () => {
  const pidFile = join(folder, "ended");
  const done = run({
    program: "/bin/sh", args: ["-c", 'echo $$ > "$0.part"; mv "$0.part" "$0"; echo done', pidFile],
    cwd: folder, timeoutMs: 5000, maxOutputBytes: 100,
  });
  blockUntilEnded(pidFile);
  mock.timers.tick(5000);
  const result = await done;
  assert.equal(result.ended, "exit");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.toString(), "done\n");
});

test("run reports cut output as output_limit, also when the limit was handled late", async () => {
  const pidFile = join(folder, "cut");
  const done = run({
    program: "/bin/sh", args: ["-c", 'echo $$ > "$0.part"; mv "$0.part" "$0"; echo abcdef', pidFile],
    cwd: folder, timeoutMs: 5000, maxOutputBytes: 3,
  });
  blockUntilEnded(pidFile);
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

test("run rejects, and the process lives, when no file descriptor is free", () => {
  const output = execFileSync(
    "/bin/sh", ["-c", 'ulimit -n 64 && exec "$0" "$1"', process.execPath, fixture("emfile.ts")],
    { ...guard, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  assert.equal(output, "EMFILE 0");
});

function parent(mode: string) {
  const own = mkdtempSync(join(folder, "parent-"));
  const child = spawn(process.execPath, [fixture("parent.ts"), own, mode], { stdio: "inherit" });
  const exit = new Promise<number | null>((resolve) => child.on("exit", resolve));
  // Not the timeout option of spawn(): its timer is the mocked one here.
  realSetTimeout(() => child.kill("SIGKILL"), guard.timeout).unref();
  const read = (name: string) => (existsSync(join(own, name)) ? readFileSync(join(own, name), "utf8") : "");
  const pids = async (): Promise<number[]> => {
    await until(() => read("a") !== "" && read("b") !== "", "the trees have started");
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
      await until(() => read("log") !== "", "the first cleanup has run");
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

// One way of each end that run() itself brings about. The tree has a child in another session.
const ENDS = [["hang", "timeout"], ["flood", "output_limit"], ["leave", "exit"]] as const;

async function ended(mode: string, ending: string, child: string, more: Partial<Parameters<typeof run>[0]> = {}) {
  const { done, pids } = await tree(mode, { maxOutputBytes: 100000, ...more }, child);
  if (ending === "timeout") mock.timers.tick(5000);
  const result = await done;
  assert.equal(result.ended, ending);
  return { result, pids };
}

for (const [mode, ending] of ENDS) {
  for (const child of ["session", "daemon"]) {
    test(`a ${child} child is stopped when the program ends with ${ending}`, async () => {
      const { pids } = await ended(mode, ending, child);
      await gone(pids);
    });
  }
}
