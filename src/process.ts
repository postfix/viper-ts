import { spawn } from "node:child_process";

export interface RunOptions {
  program: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  maxOutputBytes: number;
  stdin?: Uint8Array | "open";
}

export interface RunResult {
  exitCode: number | null;
  signal: string | null;
  stdout: Buffer;
  stderr: Buffer;
  ended: "exit" | "timeout" | "output_limit";
  elapsedMs: number;
}

// What every program, and Viper-TS itself, gets from the environment.
function baseEnvironment(tmpdir: string | undefined): Record<string, string> {
  return { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", ...(tmpdir === undefined ? {} : { TMPDIR: tmpdir }) };
}

// How long output may still arrive after the program has ended. Only a child that
// left the process group can hold the pipes open for longer.
const DRAIN_MS = 1000;

// A negative ID addresses the whole process group that the program leads.
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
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

interface Job {
  pid: number | undefined;
  // Set on SIGINT or SIGTERM. The caller of run() then never gets an answer, so
  // that no interrupted command goes on to print a result.
  abandoned: boolean;
  closed: Promise<void>;
}

const jobs = new Set<Job>();
const cleanups = new Set<() => Promise<void>>();
let watching = false;
let interrupted = false;

async function interrupt(exitCode: number): Promise<void> {
  if (interrupted) return;
  interrupted = true;
  const stopped = [...jobs];
  for (const job of stopped) {
    job.abandoned = true;
    killGroup(job.pid);
  }
  await Promise.all(stopped.map((job) => job.closed));
  // Last registered first: a container is removed before the folder that it uses.
  for (let next; (next = [...cleanups].at(-1)) !== undefined; ) {
    cleanups.delete(next);
    try {
      await next();
    } catch {
      // The other cleanups still have to run, and there is no output left to report to.
    }
  }
  process.exit(exitCode);
}

function watchSignals(): void {
  if (watching) return;
  watching = true;
  // Not "once": a second signal must not end the process during the cleanups.
  process.on("SIGINT", () => void interrupt(130));
  process.on("SIGTERM", () => void interrupt(143));
  // Detached groups would otherwise outlive a process that exits for another reason.
  process.on("exit", () => {
    for (const job of jobs) killGroup(job.pid);
  });
}

export function onInterrupt(cleanup: () => Promise<void>): () => void {
  watchSignals();
  const entry = () => cleanup();
  cleanups.add(entry);
  return () => void cleanups.delete(entry);
}

export function run(options: RunOptions): Promise<RunResult> {
  watchSignals();
  const { stdin } = options;
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(options.program, options.args, {
      cwd: options.cwd,
      env: { ...baseEnvironment(process.env.TMPDIR), ...options.env },
      // A new process group, so that children of the program can be stopped with it.
      detached: true,
      stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let close!: () => void;
    const closed = new Promise<void>((done) => (close = done));
    const job: Job = { pid: child.pid, abandoned: false, closed };
    jobs.add(job);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let ended: RunResult["ended"] = "exit";
    let room = options.maxOutputBytes;
    const stop = (reason: RunResult["ended"]) => {
      if (ended === "exit") ended = reason;
      killGroup(child.pid);
    };
    const keep = (chunks: Buffer[]) => (data: Buffer) => {
      if (data.length > room) stop("output_limit");
      const kept = data.subarray(0, room);
      chunks.push(kept);
      room -= kept.length;
    };
    child.stdout!.on("data", keep(stdout));
    child.stderr!.on("data", keep(stderr));
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    let drain: NodeJS.Timeout | undefined;
    child.on("exit", () => {
      clearTimeout(timer);
      killGroup(child.pid);
      drain = setTimeout(() => {
        child.stdout!.destroy();
        child.stderr!.destroy();
      }, DRAIN_MS);
    });
    // A program may exit without reading all of its input.
    child.stdin?.on("error", () => {});
    if (stdin instanceof Uint8Array) child.stdin!.end(stdin);
    child.on("error", reject);
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      clearTimeout(drain);
      jobs.delete(job);
      close();
      if (job.abandoned) return;
      resolve({
        exitCode,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        ended,
        elapsedMs: performance.now() - started,
      });
    });
  });
}
