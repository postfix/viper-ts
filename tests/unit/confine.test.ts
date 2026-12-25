// R-SEC-03: each denial of the compiler's confinement, tried from inside. The test names a copy of the launcher
// as the compiler, so the launcher confines it and starts it as it starts the compiler, and the copy, which has an
// empty environment, tries what must be refused. A control runs the same attempts unconfined: they succeed there.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { sha256 } from "../../src/hash.ts";
import { loadLockFile, LOCK_PATH } from "../../src/toolchain.ts";
import { build, launcher } from "./launcher.ts";

const LIMIT = { timeout: 120_000 };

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
  const child = spawn(program, args, { env, stdio: ["ignore", "pipe", "pipe", "pipe"], timeout: 60_000, killSignal: "SIGKILL" });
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
  .filter(([name, value]) => value !== (name === "clone3" ? "ENOSYS" : "EPERM")).map(([name]) => name);

test("from inside, every attempt on the network, files, processes and the environment is refused", LIMIT, async (t) => {
  const s = await targets(t);
  const { code, stderr, reports } = await start(launcher(), ["--attack", ...s.args], {
    VIPER_TS_COMPILER: s.copy("compiler"), VIPER_TS_SECRET: "1",
  });
  assert.equal(code, 0);
  assert.equal(reports.length, 1);
  assert.deepEqual(reached(reports[0]!), []);
  assert.equal(reports[0]!.limits, "data=4294967296 core=0");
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
    "set_async", "set_async_high", "ioctl_async",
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
