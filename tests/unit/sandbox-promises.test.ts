// R-SEC-03: what the confined start promises besides its refusals and limits (confine.test.ts): a
// compiler that cannot start, how the compiler's end reaches the parent, and the end of the compiler with it.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { launcher } from "./launcher.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { waitFor } from "./helpers/wait.ts";

const LIMIT = { timeout: 600_000 };

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-promises-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function start(program: string, args: string[], env: Record<string, string>) {
  const child = spawn(program, args, { env, stdio: ["ignore", "pipe", "pipe"], timeout: HANG_MS, killSignal: "SIGKILL" });
  let stdout = "", stderr = "";
  child.stdout!.on("data", (data: Buffer) => (stdout += data));
  child.stderr!.on("data", (data: Buffer) => (stderr += data));
  const [code, signal] = await once(child, "close");
  return { code, signal, stdout, stderr };
}

// A static program in the compiler's place: `exit N`, `signal`, or else it says "up" and sleeps for an
// hour, which is longer than any wait of a test.
const STAND_IN = `#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (argc > 2 && !strcmp(argv[1], "exit")) return atoi(argv[2]);
  // As the Go runtime does it; musl abort() uses tkill, which the filter refuses.
  if (argc > 1 && !strcmp(argv[1], "signal")) syscall(SYS_tgkill, getpid(), syscall(SYS_gettid), SIGABRT);
  if (write(1, "up\\n", 3) != 3) return 1;
  struct timespec second = { 1, 0 };
  for (int i = 0; i < 3600; i++) nanosleep(&second, 0);
  return 0;
}
`;

function standIn(t: TestContext): string | undefined {
  const zig = process.env.VIPER_TS_ZIG;
  if (!zig) return void t.skip("VIPER_TS_ZIG is not set: there is no compiler for the stand-in");
  const dir = folder(t);
  writeFileSync(join(dir, "stand-in.c"), STAND_IN);
  const program = join(dir, "stand-in");
  execFileSync(zig, ["cc", "-target", "x86_64-linux-musl", "-static", "-o", program, join(dir, "stand-in.c")],
    { timeout: 600_000, stdio: ["ignore", "ignore", "pipe"] });
  return program;
}

// Not gone and not a zombie.
function runs(pid: number): boolean {
  try {
    return !/^\d+ \(.*\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

test("a compiler that cannot be started starts nothing and says so by the exit code", LIMIT, async (t) => {
  const dir = folder(t);
  const plain = join(dir, "not-executable");
  writeFileSync(plain, "text", { mode: 0o600 });
  for (const compiler of [join(dir, "missing"), plain, dir]) {
    const { code, stdout, stderr } = await start(launcher(), ["--api"], { VIPER_TS_COMPILER: compiler });
    // 104 START, or 106 LANDLOCK where the kernel has it and the path cannot be opened.
    assert.ok(code === 104 || code === 106, `${compiler}: ${code}`);
    assert.deepEqual([stdout, stderr], ["", ""], compiler);
  }
});

test("the exit code and the signal of the compiler are those of the start", LIMIT, async (t) => {
  const compiler = standIn(t);
  if (!compiler) return;
  const env = { VIPER_TS_COMPILER: compiler };
  for (const wanted of [0, 7, 255]) assert.equal((await start(launcher(), ["exit", String(wanted)], env)).code, wanted);
  // A signal that the compiler sends to itself is one that the filter allows.
  assert.equal((await start(launcher(), ["signal"], env)).signal, "SIGABRT");
});

test("the compiler ends when the process that started it is killed", LIMIT, async (t) => {
  const compiler = standIn(t);
  if (!compiler) return;
  // A shell between, which is killed: it starts the launcher, says its process ID and waits.
  const parent = spawn("/bin/sh", ["-c", '"$0" & echo $!; wait', launcher()],
    { env: { VIPER_TS_COMPILER: compiler }, stdio: ["ignore", "pipe", "ignore"] });
  let said = "";
  parent.stdout!.on("data", (data: Buffer) => (said += data));
  t.after(() => void parent.kill("SIGKILL"));
  await waitFor(() => /^\d+$/m.test(said) && /^up$/m.test(said), "the confined program runs");
  const pid = Number(/^(\d+)$/m.exec(said)![1]);
  assert.ok(pid > 1);
  // Ends the stand-in where the test fails: by its ID only while that is still the stand-in.
  t.after(() => {
    if (runs(pid) && readFileSync(`/proc/${pid}/cmdline`, "utf8").startsWith(compiler)) process.kill(pid, "SIGKILL");
  });
  assert.ok(runs(pid));
  parent.kill("SIGKILL");
  await waitFor(() => !runs(pid), "the compiler has ended");
});
