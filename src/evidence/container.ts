import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { sha256 } from "../hash.ts";
import { parseJson } from "../json.ts";
import { onInterrupt, run, type RunOptions, type RunResult } from "../process.ts";
import type { ContainerEngine, ReplayReason } from "../toolchain.ts";
import type { Value } from "../values.ts";

// The limits of the design. Only tests pass other ones.
// For the program, from the moment its container runs.
const TIME_LIMIT_MS = 30_000;
// For what the engine does itself: to create, start and remove a container, and to
// answer a question. A busy computer needs far longer for these than for the program.
const ENGINE_LIMIT_MS = 120_000;
// How often the engine is asked whether the container runs.
const POLL_MS = 1000;
// The limits that end a container that nothing is left to remove are this much longer.
const EXTRA_SECONDS = 10;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
// The output limit counts bytes. Each refused line costs time on the main thread.
const MAX_REFUSED_LINES = 100;
// Docker fills these from ~/.docker/config.json into every new container, and an
// address there can hold a password. A value that is given wins.
const PROXY_VARIABLES = ["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"];
const EMPTY_PROXIES = PROXY_VARIABLES.flatMap((name) => [`--env=${name}=`, `--env=${name.toLowerCase()}=`]);
// The memory and process limits of a replay container. The engine gets the memory limit as "512m".
const MEMORY_BYTES = 512 * 1024 * 1024;
const MAX_PROCESSES = 64;
// The user "nobody".
const USER = 65534;

// The mount points that a replay container may have: its root and work folder, what Podman and Docker always
// mount, mask or make read-only, and the engine's own small files. Anything else, such as a folder or a socket of
// the host from the user's engine configuration, or /dev/shm, is refused. Another engine version can add a mount,
// which then has to be added here.
const MOUNTS = new RegExp(`^(${[
  "/", "/work", "/etc/hostname", "/etc/hosts", "/etc/resolv\\.conf", "/run/\\.containerenv",
  "/dev", "/dev/(pts|mqueue|null|zero|full|tty|random|urandom|console)",
  "/proc", "/proc/(acpi|asound|bus|fs|interrupts|irq|kcore|keys|latency_stats|sched_debug|scsi|sys|sysrq-trigger|timer_list|timer_stats)",
  "/sys", "/sys/firmware", "/sys/dev(/block)?", "/sys/fs/selinux", "/sys/fs/cgroup(/[^/]+)?", "/sys/devices/virtual/powercap",
  "/sys/devices/system/cpu/cpu[0-9]+/thermal_throttle",
].join("|")})$`);

// The module of the test run, which shows that replay works and observes its confinement from inside (R-SEC-03),
// because a flag that was passed shows nothing. It returns its input only when the process has the expected user,
// no capability that it has or can get and no way to new privileges, and a system call filter, sees no network,
// no mount beside the expected ones and no file of the host, can write neither to the root nor to the work folder,
// and runs under the memory and process limits. `hostFile` is a file that the host made outside the work folder.
const probeModule = (hostFile: string) => `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
const read = (...paths) => readFileSync(paths.find((path) => existsSync(path)), "utf8").trim();
const readOnly = (path) => {
  try {
    writeFileSync(path, "");
    return false;
  } catch (error) {
    return error.code === "EROFS";
  }
};
const status = (name) => new RegExp("^" + name + ":\\\\s*(\\\\S+)$", "m").exec(readFileSync("/proc/self/status", "utf8"))?.[1];
// The fifth field of a line is the mount point.
const mounts = () => readFileSync("/proc/self/mountinfo", "utf8").trim().split("\\n").map((line) => line.split(" ")[4]);
const confined = () =>
  process.getuid() === ${USER} && process.getgid() === ${USER} &&
  ["CapPrm", "CapEff", "CapBnd"].every((name) => /^0+$/.test(status(name))) &&
  status("NoNewPrivs") === "1" && status("Seccomp") === "2" &&
  mounts().every((point) => ${MOUNTS}.test(point)) &&
  Object.values(networkInterfaces()).flat().every((one) => one.internal) &&
  read("/proc/net/route").split("\\n").length === 1 &&
  readOnly("/tmp/probe") && readOnly("/work/probe") &&
  !existsSync(${JSON.stringify(hostFile)}) &&
  read("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes") === "${MEMORY_BYTES}" &&
  read("/sys/fs/cgroup/pids.max", "/sys/fs/cgroup/pids/pids.max") === "${MAX_PROCESSES}";
export function id(x) {
  try {
    return confined() ? x : -1n;
  } catch {
    return -1n;
  }
}
`;

export type { Value };

export type Outcome =
  | { returned: Value | { type: "other" } }
  | { threw: { name: string; message: string } };

export interface ReplayRequest {
  // An empty folder for this run. The caller deletes it.
  folder: string;
  // The compiled JavaScript of the target's file.
  module: Uint8Array;
  export: string;
  inputs: Value[][];
  timeoutMs?: number;
  engineTimeoutMs?: number;
}

export interface ReplayResult {
  identity: { image: string; moduleSha256: string; harnessSha256: string };
  // The container is known to have run: a line of its harness came, the engine said that it runs, its program
  // ran out of time, or the run ended well. The engine can also fail before it creates a container.
  started: boolean;
  // The engine itself failed, so no container ran: it did not answer, or ended with one of its own exit codes.
  engineFailed?: boolean;
  // One entry for each input, null where no valid line arrived.
  outcomes: (Outcome | null)[];
  // Not null when the run did not go as it should. The outcomes still count.
  failure: null | "timeout" | "output_limit" | "exit" | "invalid_output" | "incomplete";
}

const schema = JSON.parse(readFileSync(new URL("../../schemas/replay.schema.json", import.meta.url), "utf8"));
const isLine = new Ajv().addSchema(schema, "replay").getSchema("replay#/definitions/line")!;

function command(
  engine: ContainerEngine,
  folder: string,
  args: string[],
  { stdin, timeoutMs = ENGINE_LIMIT_MS }: { stdin?: Uint8Array; timeoutMs?: number } = {},
): RunOptions {
  const { path: program, env } = engine;
  // What the engine starts, such as Podman's helpers, serves other containers too and is left running.
  return { program, args, cwd: folder, env, stdin, timeoutMs, maxOutputBytes: MAX_OUTPUT_BYTES, contain: "group" };
}

// Stopping the client does not stop the container, so it is removed by its name.
// After a signal only the function that onInterrupt() passes can start a program.
async function remove(engine: ContainerEngine, folder: string, name: string, start: typeof run): Promise<void> {
  const now = engine.name === "podman" ? ["--time=0"] : [];
  try {
    await start(command(engine, folder, ["rm", "--force", ...now, name]));
  } catch {
    // The program cannot be started. The limit inside the container still ends it.
  }
}

// Removes the container when its program has had its time. The time starts when the
// engine says that the container runs, so nothing inside can delay or move it. The
// returned function ends this. It says whether the container was seen running and, if the program ran out of
// time, gives the removal.
function limitProgram(engine: ContainerEngine, folder: string, name: string, timeoutMs: number) {
  let done = false;
  let seen = false;
  let removal: Promise<void> | undefined;
  let timer: NodeJS.Timeout;
  const look = async () => {
    let running = false;
    try {
      const inspect = ["inspect", "--type=container", "--format={{.State.Status}}", name];
      running = (await run(command(engine, folder, inspect))).stdout.toString().trim() === "running";
    } catch {
      // Asked again. The limit of the client still holds.
    }
    seen ||= running;
    if (done) return;
    timer = running
      ? setTimeout(() => (removal = remove(engine, folder, name, run)), timeoutMs)
      : setTimeout(look, POLL_MS);
  };
  timer = setTimeout(look, POLL_MS);
  return () => {
    done = true;
    clearTimeout(timer);
    return { seen, removal };
  };
}

function containerArguments(engine: ContainerEngine, image: string, folder: string, name: string, inside: number, outside: number): string[] {
  // Podman enforces --timeout from outside: code in the container can stop the
  // "timeout" program that is its first process. Docker has no such option. Podman counts
  // it from the creation of the container, so it has to cover the start too.
  const own = engine.name === "podman" ? [`--timeout=${outside}`, "--no-hosts"] : EMPTY_PROXIES;
  return [
    "run", "--rm", "--interactive", "--pull=never", `--name=${name}`, "--network=none",
    "--read-only", ...(engine.name === "podman" ? ["--read-only-tmpfs=false"] : []), "--cap-drop=ALL",
    "--security-opt=no-new-privileges", "--ipc=none", `--user=${USER}:${USER}`, "--memory=512m",
    "--memory-swap=512m", `--pids-limit=${MAX_PROCESSES}`, "--log-driver=none", ...own,
    `--mount=type=bind,src=${folder},dst=/work,readonly`, "--workdir=/work",
    "--entrypoint=timeout", image, "--signal=KILL", String(inside), "node", "/work/harness.mjs",
  ];
}

// Returns the hash of the harness that the container gets (R-SEC-04).
function writeWorkFolder(folder: string, module: Uint8Array): string {
  // --mount takes a comma-separated list.
  if (folder.includes(",")) throw new Error("The work folder has a comma in its path: set TMPDIR to a folder without one");
  copyFileSync(new URL("harness.mjs", import.meta.url), join(folder, "harness.mjs"));
  writeFileSync(join(folder, "module.mjs"), module);
  writeFileSync(join(folder, "package.json"), '{"type":"module"}\n');
  // The user in the container is not the owner. chmod, because the umask limits new files.
  chmodSync(folder, 0o755);
  for (const file of ["harness.mjs", "module.mjs", "package.json"]) chmodSync(join(folder, file), 0o644);
  return sha256(readFileSync(join(folder, "harness.mjs")));
}

// The output comes from a process that ran project code: only complete lines
// that match the schema and name a later input are taken.
function readLines(stdout: Buffer, count: number): { outcomes: (Outcome | null)[]; valid: boolean } {
  const outcomes: (Outcome | null)[] = Array(count).fill(null);
  let refused = 0;
  let next = 0;
  let start = 0;
  for (let end; refused < MAX_REFUSED_LINES && (end = stdout.indexOf("\n", start)) !== -1; start = end + 1) {
    try {
      const { index, ...outcome } = parseJson<Outcome & { index: number }>(stdout.subarray(start, end), {
        maxBytes: MAX_OUTPUT_BYTES,
        validate: (value) => (isLine(value) ? null : "not a harness line"),
      });
      if (index < next || index >= count) refused++;
      else {
        outcomes[index] = outcome as Outcome;
        next = index + 1;
      }
    } catch {
      refused++;
    }
  }
  return { outcomes, valid: refused === 0 && start === stdout.length };
}

export async function replayInContainer(engine: ContainerEngine, image: string, request: ReplayRequest): Promise<ReplayResult> {
  const { folder, module, inputs, timeoutMs = TIME_LIMIT_MS, engineTimeoutMs = ENGINE_LIMIT_MS } = request;
  const harnessSha256 = writeWorkFolder(folder, module);
  const name = `viper-ts-${randomUUID()}`;
  const stdin = Buffer.from(JSON.stringify({ schemaVersion: 1, export: request.export, inputs }));
  const seconds = Math.ceil(timeoutMs / 1000) + EXTRA_SECONDS;
  // The client also creates, starts and, with --rm, removes the container.
  const clientTimeoutMs = engineTimeoutMs + timeoutMs;
  const forget = onInterrupt((start) => remove(engine, folder, name, start));
  let result: RunResult;
  let removal: Promise<void> | undefined;
  let seen = false;
  try {
    const outside = Math.ceil(clientTimeoutMs / 1000) + EXTRA_SECONDS;
    const args = containerArguments(engine, image, folder, name, seconds, outside);
    const client = run(command(engine, folder, args, { stdin, timeoutMs: clientTimeoutMs }));
    const endLimit = limitProgram(engine, folder, name, timeoutMs);
    try {
      result = await client;
    } finally {
      ({ seen, removal } = endLimit());
    }
  } finally {
    // Both at once, so that a removal that hangs is not waited for twice.
    await Promise.all([removal, remove(engine, folder, name, run)]);
    forget();
  }
  // The limit inside the container can come first, when the engine was slow to say that it runs.
  const overran = removal !== undefined || (result.exitCode === 137 && result.elapsedMs >= seconds * 1000);
  const { outcomes, valid } = readLines(result.stdout, inputs.length);
  const failure =
    result.ended !== "exit" ? result.ended
    : result.exitCode !== 0 ? (overran ? "timeout" : "exit")
    : !valid ? "invalid_output"
    : outcomes.includes(null) ? "incomplete"
    : null;
  const started = seen || overran || (result.ended === "exit" && result.exitCode === 0) || outcomes.some((outcome) => outcome !== null);
  // 125 to 127: the engine failed, or could not start the program of the image. Another exit code can come from
  // a program that ran and ended before it was seen to run.
  const engineFailed = !started && result.ended !== "output_limit" &&
    (result.exitCode === null || (result.exitCode >= 125 && result.exitCode <= 127));
  return { identity: { image, moduleSha256: sha256(module), harnessSha256 }, started, engineFailed, outcomes, failure };
}

// The image and harness checks, as checkEnv() in toolchain.ts calls them.
// Returns undefined when replay can run. The limits are for the test run.
export async function probeReplay(
  engine: ContainerEngine,
  image: string,
  timeoutMs?: number,
  engineTimeoutMs?: number,
): Promise<ReplayReason | undefined> {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-probe-"));
  const deleteFolder = () => {
    rmSync(folder, { recursive: true, force: true });
    rmSync(`${folder}.host`, { force: true });
  };
  // Registered before the container, so that it runs after its removal.
  const forget = onInterrupt(async () => deleteFolder());
  try {
    const inspected = await run(command(engine, folder, ["image", "inspect", image]));
    // No exit code: it was stopped at a limit, so it gave no answer about the image.
    if (inspected.exitCode === null) return "test_run_failed";
    // An engine that cannot even list its containers is broken, not without the image.
    if (inspected.exitCode !== 0) {
      return (await run(command(engine, folder, ["ps", "--quiet"]))).exitCode === 0 ? "image_missing" : "test_run_failed";
    }
    const seven: Value = { type: "bigint", value: "7" };
    // Beside the work folder, which alone the container gets.
    const hostFile = `${folder}.host`;
    writeFileSync(hostFile, "");
    const module = Buffer.from(probeModule(hostFile));
    const request = { folder, module, export: "id", inputs: [[seven]], timeoutMs, engineTimeoutMs };
    const { outcomes, failure } = await replayInContainer(engine, image, request);
    const [outcome] = outcomes;
    const same = outcome !== null && "returned" in outcome && JSON.stringify(outcome.returned) === JSON.stringify(seven);
    const open = outcome !== null && "returned" in outcome && JSON.stringify(outcome.returned) === JSON.stringify({ type: "bigint", value: "-1" });
    if (failure === null && open) return "not_confined";
    return failure === null && same ? undefined : "test_run_failed";
  } finally {
    deleteFolder();
    forget();
  }
}
