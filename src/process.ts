import { spawn } from "node:child_process";
import type { ChildProcess, StdioOptions } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { createTree, type Tree } from "./cgroup.ts";
import { sendSignal } from "./signal.ts";

export interface RunOptions {
  program: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  maxOutputBytes: number;
  stdin?: Uint8Array | "open";
  // How the processes of the program are stopped. Without it they are in a cgroup, or
  // are looked for in /proc where there is none (see cgroup.ts). "proc" takes that second
  // way. "group" stops the process group only, for a program such as a container engine
  // that starts helpers which must outlive it.
  contain?: "proc" | "group";
  // A hard limit on the memory of all processes of the program together. It is set only
  // where a cgroup allows it: the result says whether it was.
  memoryLimitBytes?: number;
  // When aborted, stops the started program and clears its timeout timer.
  signal?: AbortSignal;
}

// A process that was not stopped (see contain) can hold the output open after the
// program has ended. The output is then closed DRAIN_MS later and may be incomplete,
// although `ended` is "exit". Nothing in the result marks this.
export interface RunResult {
  exitCode: number | null;
  signal: string | null;
  stdout: Buffer;
  stderr: Buffer;
  ended: "exit" | "timeout" | "output_limit";
  elapsedMs: number;
  // The way the processes were stopped. What each way can miss is named in cgroup.ts.
  // "cgroup-only": processes that left the group were not searched for.
  containment: "cgroup" | "cgroup-only" | "proc" | "group";
  // There when a memory limit was asked for. Where it was not enforced, the program ran
  // without one. At the limit the whole tree is stopped with SIGKILL. A kill for want of
  // memory under a limit around Viper-TS is not `reached`.
  memory?: { enforced: boolean; reached: boolean };
}

// What every program, and Viper-TS itself, gets from the environment.
function baseEnvironment(tmpdir: string | undefined): Record<string, string> {
  return { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", ...(tmpdir === undefined ? {} : { TMPDIR: tmpdir }) };
}

// How long output may still arrive after the program has ended. Only a child that
// was not stopped can hold the pipes open for longer.
const DRAIN_MS = 1000;

// A cleanup that has not ended by then is left, and the next one starts.
const CLEANUP_MS = 30_000;

function killGroup(pid: number | undefined): void {
  try {
    sendSignal(pid, "SIGKILL", true);
  } catch {
    // ESRCH: nothing is left in the group.
  }
}

const HOST_VARIABLES = ["HOME", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "DOCKER_HOST"] as const;

export type HostEnvironment = Partial<Record<(typeof HOST_VARIABLES)[number], string>>;

export function saveAndCleanEnvironment(tmpdir: string): HostEnvironment {
  const host: HostEnvironment = {};
  for (const name of HOST_VARIABLES) {
    const value = process.env[name];
    if (value !== undefined) host[name] = value;
  }
  const base = baseEnvironment(tmpdir);
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(base, name)) delete process.env[name];
  }
  Object.assign(process.env, base);
  return host;
}

// The tree first: while the program lives, its descendants are still known by it. Until
// Node has collected the program, its process ID names its group. From the "exit" event
// on it can be another group's: the group is signalled there first, and never again.
function stop(job: Pick<Job, "pid" | "tree">): void {
  try {
    job.tree?.kill();
  } finally {
    killGroup(job.pid);
  }
}

interface Job {
  pid: number | undefined;
  tree: Tree | undefined;
  // Set on SIGINT, SIGTERM or SIGHUP. The caller of run() then never gets an answer.
  abandoned: boolean;
  closed: Promise<void>;
}

const jobs = new Set<Job>();
const cleanups = new Set<() => Promise<void>>();
let watching = false;
let interruptCode: number | undefined;

// True from SIGINT, SIGTERM or SIGHUP on. Code that prints or renames without calling
// run() asks this first. The caller must also not end the process itself then: that
// would skip the cleanups. An uncaught error skips them too, and a signal can make
// pending work fail: the last error handler of cli.ts asks this first, and if it
// is true it neither prints nor exits.
export function isInterrupted(): boolean {
  return interruptCode !== undefined;
}

// isInterrupted() after the event loop has turned, for the moment before an output
// or a rename: Node calls signal handlers only from the loop. Two turns, because
// the wait for signals of the first one may be over already.
export async function interrupted(): Promise<boolean> {
  await turn();
  await turn();
  return isInterrupted();
}

async function interrupt(exitCode: number): Promise<void> {
  if (isInterrupted()) return;
  interruptCode = exitCode;
  // Also the exit code if the event loop runs out of work before the cleanups end.
  process.exitCode = exitCode;
  const stopped = [...jobs];
  for (const job of stopped) {
    job.abandoned = true;
    try {
      stop(job);
    } catch {
      // The other programs still have to be stopped.
    }
  }
  await Promise.all(stopped.map((job) => job.closed));
  // Last registered first: a container is removed before the folder that it uses.
  for (let next; (next = [...cleanups].at(-1)) !== undefined; ) {
    cleanups.delete(next);
    let timer: NodeJS.Timeout | undefined;
    // The timer also keeps the process alive while a cleanup waits for nothing
    // that would, such as run().
    const limit = new Promise<void>((done) => (timer = setTimeout(done, CLEANUP_MS)));
    try {
      await Promise.race([next(), limit]);
    } catch {
      // The other cleanups still have to run, and there is no output left to report to.
    }
    clearTimeout(timer);
  }
  leave(exitCode);
}

// Ends the process now. Not with process.exit: in Node 24 that waits for V8's background threads, and one
// of them can wait for a garbage collection by the main thread, so that neither goes on (seen in 3 of 128
// interrupted commands). The process is replaced by a shell that only exits. Node's "exit" event does not
// come then, so the programs that still run are killed here. After a signal its exit code holds.
export function leave(exitCode: number): void {
  stopAll();
  process.execve!("/bin/sh", ["sh", "-c", `exit ${interruptCode ?? exitCode}`], {});
}

// For the end of Viper-TS: no "close" event comes any more that would remove a group.
function stopAll(): void {
  for (const job of jobs) {
    // One program that cannot be stopped must not leave the others running.
    try {
      stop(job);
      job.tree?.close();
    } catch {
      // There is no output left to report to.
    }
    job.tree = undefined;
  }
}

function watchSignals(): void {
  if (watching) return;
  watching = true;
  // Not "once": a second signal must not end the process during the cleanups.
  process.on("SIGINT", () => void interrupt(130));
  process.on("SIGTERM", () => void interrupt(143));
  // The terminal was closed.
  process.on("SIGHUP", () => void interrupt(129));
  process.on("exit", () => {
    // Detached programs would otherwise outlive a process that exits for another reason.
    stopAll();
    // Also when the caller ended the process with code 0: an interrupted command has not succeeded.
    if (interruptCode !== undefined) process.exitCode = interruptCode;
  });
}

// The cleanup starts programs with the function that it receives, because run()
// does nothing after a signal.
export function onInterrupt(cleanup: (run: (options: RunOptions) => Promise<RunResult>) => Promise<void>): () => void {
  watchSignals();
  const entry = () => cleanup(start);
  cleanups.add(entry);
  return () => void cleanups.delete(entry);
}

// After SIGINT, SIGTERM or SIGHUP this starts nothing and never settles, so that no
// interrupted command goes on to print a result.
export function run(options: RunOptions): Promise<RunResult> {
  watchSignals();
  return isInterrupted() ? new Promise<never>(() => {}) : start(options);
}

function checkExecutable(program: string, cwd: string, pathEnv: string | undefined): void {
  const check = (candidate: string) => {
    accessSync(candidate, constants.X_OK);
    if (statSync(candidate).isDirectory()) {
      throw Object.assign(new Error(`spawn ${program} EACCES`), { code: "EACCES" });
    }
  };
  if (program.includes("/")) {
    check(resolvePath(cwd, program));
    return;
  }
  let eacces: unknown;
  for (const dir of (pathEnv ?? "").split(":")) {
    try {
      check(resolvePath(cwd, dir || ".", program));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EACCES") eacces ??= error;
    }
  }
  throw eacces ?? Object.assign(new Error(`spawn ${program} ENOENT`), { code: "ENOENT" });
}

function start(options: RunOptions): Promise<RunResult> {
  const { stdin } = options;
  return new Promise((resolve, reject) => {
    const started = performance.now();
    if (options.signal?.aborted) {
      resolve({
        exitCode: null,
        signal: null,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        ended: "exit",
        elapsedMs: performance.now() - started,
        containment: options.contain ?? "group",
        ...(options.memoryLimitBytes === undefined ? {} : { memory: { enforced: false, reached: false } }),
      });
      return;
    }
    const tree = options.contain === "group" ? undefined : createTree(options.contain, options.memoryLimitBytes);
    const baseEnv = { ...baseEnvironment(process.env.TMPDIR), ...options.env };
    const launch = (more: Record<string, string>, hold = false): ChildProcess => {
      const env = { ...baseEnv, ...more };
      const stdio: StdioOptions = [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe", ...(hold ? ["pipe" as const] : [])];
      const child = hold
        ? spawn("/bin/sh", ["-c", 'read _ <&3; exec 3<&-; exec "$@"', "_", options.program, ...options.args], {
            cwd: options.cwd,
            env,
            // A new session and process group, so that children of the program can be stopped with it.
            detached: true,
            stdio,
          })
        : spawn(options.program, options.args, {
            cwd: options.cwd,
            env,
            // A new session and process group, so that children of the program can be stopped with it.
            detached: true,
            stdio,
          });
      if (hold) child.stdio[3]?.on("error", () => {});
      return child;
    };
    let child: ReturnType<typeof launch>;
    try {
      if (tree?.memory) checkExecutable(options.program, options.cwd, baseEnv.PATH);
      child = tree === undefined ? launch({}) : tree.spawn(launch);
    } catch (error) {
      tree?.close();
      throw error;
    }
    child.on("error", reject);
    // A program that did not start has no process ID, and may have no streams either.
    if (child.pid === undefined) {
      tree?.close();
      return;
    }
    let close!: () => void;
    const closed = new Promise<void>((done) => (close = done));
    const job: Job = { pid: child.pid, tree, abandoned: false, closed };
    jobs.add(job);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let cut = false;
    let timedOut = false;
    let room = options.maxOutputBytes;
    const keep = (chunks: Buffer[]) => (data: Buffer) => {
      if (data.length > room) {
        cut = true;
        stop(job);
      }
      const kept = data.subarray(0, room);
      chunks.push(kept);
      room -= kept.length;
    };
    child.stdout!.on("data", keep(stdout));
    child.stderr!.on("data", keep(stderr));
    const timer = setTimeout(() => {
      timedOut = true;
      stop(job);
    }, options.timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      stop(job);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    let drain: NodeJS.Timeout | undefined;
    let last: NodeJS.Immediate | undefined;
    // Something still held the output open when the drain time was over.
    let heldOpen = false;
    child.on("exit", () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      killGroup(job.pid);
      job.pid = undefined;
      job.tree?.ended();
      stop(job);
      drain = setTimeout(() => {
        // After one more turn of the event loop, which reads what has arrived: a timer that is due runs before
        // the reading, also where the loop was blocked past it, as on a loaded computer.
        last = setImmediate(() => {
          heldOpen = true;
          child.stdout!.destroy();
          child.stderr!.destroy();
        });
      }, DRAIN_MS);
    });
    // A program may exit without reading all of its input.
    child.stdin?.on("error", () => {});
    if (stdin instanceof Uint8Array) child.stdin!.end(stdin);
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      clearTimeout(drain);
      clearImmediate(last);
      const reached = job.tree?.close(heldOpen).memoryLimitReached;
      jobs.delete(job);
      close();
      if (job.abandoned) return;
      // Programs are stopped with SIGKILL, which leaves no exit code. With one, the
      // program ended by itself, and only the handling of its end came too late.
      resolve({
        exitCode,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        ended: cut ? "output_limit" : timedOut && exitCode === null ? "timeout" : "exit",
        elapsedMs: performance.now() - started,
        containment: tree?.way ?? "group",
        ...(options.memoryLimitBytes === undefined
          ? {}
          : { memory: { enforced: reached !== undefined, reached: reached ?? false } }),
      });
    });
  });
}
