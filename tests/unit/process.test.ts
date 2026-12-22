import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { run } from "../../src/process.ts";

const folder = mkdtempSync(join(tmpdir(), "viper-ts-process-"));
after(() => rmSync(folder, { recursive: true }));

const fixture = (name: string) => new URL(`fixtures/process/${name}`, import.meta.url).pathname;
const node = (script: string, more: Partial<Parameters<typeof run>[0]> = {}) =>
  run({ program: process.execPath, args: ["-e", script], cwd: folder, timeoutMs: 20000, maxOutputBytes: 1 << 20, ...more });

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
  assert.deepEqual(plain, { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: process.env.TMPDIR });
  const more = JSON.parse((await node(script, { env: { HOME: "/h", TMPDIR: "/own" } })).stdout.toString());
  assert.deepEqual(more, { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: "/own", HOME: "/h" });
});

test("run does not use a shell", async () => {
  const result = await run({
    program: "/bin/echo", args: ["$HOME", ";", "*"], cwd: folder, timeoutMs: 20000, maxOutputBytes: 100,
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
    run({ program: join(folder, "none"), args: [], cwd: folder, timeoutMs: 20000, maxOutputBytes: 100 }),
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
  const deadline = Date.now() + 10000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

let trees = 0;
async function tree(mode: string, more: Partial<Parameters<typeof run>[0]> = {}) {
  const pidFile = join(folder, `pids-${trees++}`);
  const result = await run({
    program: process.execPath, args: [fixture("tree.ts"), pidFile, mode],
    cwd: folder, timeoutMs: 20000, maxOutputBytes: 1 << 20, ...more,
  });
  const pids: number[] = JSON.parse(readFileSync(pidFile, "utf8"));
  return { result, pids };
}

const gone = (pids: number[]) => until(() => !pids.some(running), `still running: ${pids}`);

test("run stops the program and its children at the time limit", async () => {
  const { result, pids } = await tree("hang", { timeoutMs: 5000 });
  assert.equal(result.ended, "timeout");
  assert.equal(result.signal, "SIGKILL");
  assert.equal(result.stdout.toString(), "started\n");
  await gone(pids);
});

test("run stops the program and its children at the output limit", async () => {
  const { result, pids } = await tree("flood", { maxOutputBytes: 100000 });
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
  const { result, pids } = await tree("leave");
  assert.equal(result.ended, "exit");
  assert.equal(result.exitCode, 0);
  await gone(pids);
});

test("run returns although a child in another session holds the output open", async () => {
  const { result, pids } = await tree("escape");
  try {
    assert.equal(result.ended, "exit");
    assert.equal(result.stdout.toString(), "started\n");
  } finally {
    process.kill(pids[1]!, "SIGKILL");
  }
});

function parent(mode: string) {
  const own = mkdtempSync(join(folder, "parent-"));
  const child = spawn(process.execPath, [fixture("parent.ts"), own, mode], { stdio: "inherit" });
  const exit = new Promise<number | null>((resolve) => child.on("exit", resolve));
  const read = (name: string) => (existsSync(join(own, name)) ? readFileSync(join(own, name), "utf8") : "");
  const pids = async (): Promise<number[]> => {
    await until(() => read("a") !== "" && read("b") !== "", "the trees have started");
    return [...JSON.parse(read("a")), ...JSON.parse(read("b"))];
  };
  return { own, child, exit, read, pids };
}

for (const [signal, second, code] of [["SIGINT", "SIGTERM", 130], ["SIGTERM", "SIGINT", 143]] as const) {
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
      assert.equal(read("log"), "last registered: ran\nfirst registered\n");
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

function clean(env: Record<string, string>) {
  const script = `
    const { saveAndCleanEnvironment } = await import(${JSON.stringify(new URL("../../src/process.ts", import.meta.url).href)});
    const host = saveAndCleanEnvironment("/own/tmp");
    process.stdout.write(JSON.stringify({ host, env: process.env }));
  `;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" }));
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
