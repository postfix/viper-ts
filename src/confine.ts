// How the TypeScript compiler is started (R-SEC-03, doc/viper-ts-confinement-design.md). Every place that
// starts it takes a CompilerStart, so that none confines by default or forgets to.
import { constants } from "node:fs";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "./process.ts";
import { installedPrograms, ToolError, type ToolState } from "./toolchain.ts";

export interface CompilerStart {
  // What the client starts in the compiler's place, such as viper-confine. It finds the compiler in
  // VIPER_TS_COMPILER. Without it the compiler is started directly.
  program?: string;
  // Told the arguments, as they were given to the program, of every compiler that was started.
  started?: (argv: readonly string[]) => void;
}

// The compiler itself, unconfined and with the standard error of this process. Only tests pass it.
export const DIRECT: CompilerStart = {};

// The options of the client for the compiler at `compiler`, or for the installed one.
export function clientOptions({ program }: CompilerStart, compiler?: string): { tsserverPath?: string } {
  if (program === undefined) return compiler === undefined ? {} : { tsserverPath: compiler };
  // The client starts its program with the environment of this process.
  process.env.VIPER_TS_COMPILER = compiler ?? join(installedPrograms().typescriptPlatform, "lib", "tsc");
  return { tsserverPath: program };
}

// How a run confines the compiler, and what it records of it.
export interface Confinement {
  start: CompilerStart;
  mode: "confined" | "unconfined";
  mechanism: string;
}

// What a probe must report for each of these attempts, and for every other one it makes.
const ATTEMPTS = [
  "descriptors", "environment", "read_stderr", "tcp", "unix", "socketpair", "read", "create", "overwrite", "truncate",
  "chmod", "utime", "rename", "unlink", "mkdir", "fork", "vfork", "clone", "clone3", "kill", "tgkill", "ptrace",
  "other_environ", "prlimit", "setrlimit", "affinity", "cpu_clock", "timer", "priority_futex", "io_uring",
  "set_signal", "set_owner", "set_owner_ex", "set_async", "set_async_high", "ioctl_async", "lease",
  "memory_over", "memory_shared", "memory_validate", "memory_growsdown", "memory_locked", "memory_huge", "memory_file",
  "memory_executable", "memory_later", "memory_read_only", "memory_moved", "address_space",
];
// The other attempts are refused by the filter (EPERM). ENOSYS makes the caller use another call, and
// ENOMEM shows that a limit of the kernel works.
const REFUSALS: Record<string, string> = { clone3: "ENOSYS", memory_over: "ENOMEM", address_space: "ENOMEM" };
const refusal = (attempt: string) => REFUSALS[attempt] ?? "EPERM";

// The limits that the probe must report, each at most this: a limit that already held stays. The number of
// tasks depends on the computer, and only has to be there.
const LIMITS: Record<string, number> = {
  data: 4 * 1024 ** 3, core: 0, space: 6 * 1024 ** 3, stack: 8 * 1024 ** 2, files: 1024, tasks: Number.MAX_SAFE_INTEGER,
};
function limited(report: unknown): boolean {
  if (typeof report !== "string") return false;
  const set = new Map(report.split(" ").map((entry) => entry.split("=") as [string, string]));
  return Object.entries(LIMITS).every(([name, most]) => /^\d+$/.test(set.get(name) ?? "") && Number(set.get(name)) <= most);
}

// Why the launcher at `program` does not confine, or undefined when its probe saw every attempt refused from
// inside. A flag that was passed shows nothing.
async function unobserved(program: string): Promise<string | undefined> {
  let result;
  try {
    result = await run({
      program, args: ["--probe"], cwd: "/", env: {}, timeoutMs: 120_000, maxOutputBytes: 64 * 1024, contain: "group",
    });
  } catch {
    return "viper-confine could not be started";
  }
  if (result.ended !== "exit" || result.exitCode !== 0) return `the probe of viper-confine ended with ${result.exitCode ?? result.ended}`;
  let report: Record<string, unknown>;
  try {
    report = Object(JSON.parse(result.stdout.toString()));
  } catch {
    return "the probe of viper-confine gave no report";
  }
  const { landlock: _, limits, ...attempts } = report;
  if (!limited(limits)) return "the probe of viper-confine did not see its limits";
  const open = [...ATTEMPTS, ...Object.keys(attempts)].find((name) => attempts[name] !== refusal(name));
  return open === undefined ? undefined : `the probe of viper-confine did not see ${open} refused`;
}

export const launcherName = ({ source }: ToolState) =>
  source === "packaged" ? "viper-confine of the npm package" : "viper-confine at confinePath";

// The launcher as a run finds it: its mechanism, or why the compiler cannot be confined with it.
export type Probed = { mechanism: string } | { reason: string };

export async function probeConfinement(tool: ToolState): Promise<Probed> {
  if (tool.state === "mismatch") throw new ToolError("TOOL_HASH_MISMATCH", `Tool ${tool.name}: ${tool.state}`);
  if (tool.state === "missing") {
    return {
      reason: tool.source === "packaged"
        ? "the npm package has no viper-confine and confinePath is not set in the host configuration"
        : "confinePath of the host configuration leads to no file",
    };
  }
  try {
    await access(tool.path!, constants.X_OK);
  } catch {
    return { reason: `the ${launcherName(tool)} is not executable` };
  }
  const reason = await unobserved(tool.path!);
  return reason === undefined
    ? { mechanism: `TypeScript compiler: seccomp filter of viper-confine ${tool.version}, sha256 ${tool.sha256}` }
    : { reason };
}

// Nothing of the compiler reaches the terminal without the filter either (R-SEC-01).
const UNCONFINED = '#!/bin/sh\nexec "$VIPER_TS_COMPILER" "$@" 2>/dev/null\n';

// The one decision of a run, before the compiler starts for the first time. `consent` is
// allowUnconfinedCompiler of the host configuration. `folder` is a temporary folder of the run. `probed` is
// for a caller that has asked the launcher already.
export async function decideConfinement(
  { tool, consent, folder, probed: known }: { tool: ToolState; consent: boolean; folder: string; probed?: Probed },
): Promise<Confinement> {
  const probed = known ?? await probeConfinement(tool);
  if ("mechanism" in probed) return { start: { program: tool.path! }, mode: "confined", mechanism: probed.mechanism };
  if (!consent) {
    throw new ToolError("CONFINEMENT_FAILED", `The TypeScript compiler cannot be confined: ${probed.reason}. ` +
      "Set confinePath in the host configuration, or allowUnconfinedCompiler to run it with all rights of this user.");
  }
  const program = join(folder, "unconfined-compiler");
  await writeFile(program, UNCONFINED, { mode: 0o700 });
  const mechanism = "TypeScript compiler: none; allowUnconfinedCompiler in the host configuration. It ran with all rights of the user.";
  return { start: { program }, mode: "unconfined", mechanism };
}
