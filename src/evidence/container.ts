import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { sha256 } from "../hash.ts";
import { parseJson } from "../json.ts";
import { onInterrupt, run, type RunOptions, type RunResult } from "../process.ts";
import type { ContainerEngine, ReplayReason } from "../toolchain.ts";
import type { Value } from "../values.ts";
import type { FileInput, HeapObject } from "./input.ts";
import type { Start } from "./invocations.ts";
import type { Access, WorkFile } from "./receipt.ts";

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
const PROXY_NAMES = PROXY_VARIABLES.flatMap((name) => [name, name.toLowerCase()]);
const EMPTY_PROXIES = PROXY_NAMES.map((name) => `--env=${name}=`);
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
// The listed folders that an engine can hide: the mask lists of moby (oci/defaults.go) and of Podman
// (containers/common, older releases of Podman itself). Not every engine hides every one: Podman 5.4 and Docker
// leave /sys/dev/block as it is. So a mount on one of them may be a volume of the user. It counts as the engine's
// only when it is empty, read-only and what the runtime mounts to hide a folder: the root of a tmpfs (runc and crun),
// or a folder of crun's state folder with the name below (crun 1.24 and later).
const MASKED_FOLDERS = /^\/(proc\/(acpi|asound|scsi)|sys\/(firmware|dev\/block|fs\/selinux|devices\/virtual\/powercap|devices\/system\/cpu\/cpu[0-9]+\/thermal_throttle))$/;
const EMPTY_FOLDER = "/.empty-directory";
// Those that Podman 4.9 and 5.4 and Docker 28 all hide: without a mount too, nothing may be seen in them.
const ALWAYS_HIDDEN = ["/proc/acpi", "/proc/scsi", "/sys/firmware"];
// Podman shows this one read-only instead of hiding it: the folder "asound" of a proc file system.
const SHOWN = { "/proc/asound": "/asound" };
// Every other listed point under these folders is the kernel's own. A folder of the host that was mounted over it
// shows by the type of its file system. One of a type on this list does not.
const KERNEL_POINTS = /^\/(proc|sys|dev)(\/|$)/;
const KERNEL_TYPES = ["tmpfs", "proc", "sysfs", "devtmpfs", "devpts", "cgroup", "cgroup2"];
// Both engines always mount the queue file system here (moby oci/defaults.go; Podman and crun), also with --ipc=none.
const MESSAGE_QUEUES = "/dev/mqueue";

// The environment variables that a replay container may have, because it must hold no secret (R-SEC-03), with
// their values: those of the pinned image, and Podman's "container". HOME and HOSTNAME the test run compares with
// what the container says itself. The proxy variables must be empty. Another image or engine version can add a
// variable or change a value, which then has to be changed here.
const VALUES = {
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  NODE_VERSION: "24.24.0",
  YARN_VERSION: "1.22.22",
  container: "podman",
};

// The error by which the module of the test run names what it did not expect.
const NOT_EXPECTED = "NotConfined";

// The module of the test run, which shows that replay works and observes its confinement from inside (R-SEC-03),
// because a flag that was passed shows nothing. It returns its input only when the process has the expected user,
// no capability that it has or can get and no way to new privileges, and a system call filter, sees no network
// and no file of the host, can write neither to the root nor to the work folder, and runs under the memory and
// process limits. A variable or mount that is not expected, a variable with another value than expected and a
// folder that should be hidden and is not it names in an error, never with a value. `hostFile`
// is a file that the host made outside the work folder.
const probeModule = (hostFile: string) => `import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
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
// A line has the ID, the parent's ID, the device, the root inside its file system, the mount point, the options
// and, first after " - ", the type of the file system.
const mounts = () => readFileSync("/proc/self/mountinfo", "utf8").trim().split("\\n").map((line) => {
  const [before, after] = line.split(" - ");
  const [id, parent, , root, point, options] = before.split(" ");
  return { id, parent, root, point, readOnly: options.split(",").includes("ro"), type: after.split(" ")[0] };
});
// Shortened, so that the text stays short whatever the configuration holds.
const named = (what, name) => what + " " + JSON.stringify(name.slice(0, 100));
// A folder that cannot be listed is not known to be empty.
const empty = (path, whenAbsent = false) => {
  try {
    return readdirSync(path).length === 0;
  } catch (error) {
    return whenAbsent && error.code === "ENOENT";
  }
};
const expected = () => ({
  ...${JSON.stringify(VALUES)},
  HOME: readFileSync("/etc/passwd", "utf8").split("\\n").map((line) => line.split(":")).find((user) => user[2] === "${USER}")?.[5],
  HOSTNAME: hostname(),
});
const variableAllowed = (values, name, value) =>
  Object.hasOwn(values, name) ? values[name] === value : value === "" && ${JSON.stringify(PROXY_NAMES)}.includes(name);
const hides = ({ point, type, root, readOnly }) => readOnly && (
  type === "proc" && ${JSON.stringify(SHOWN)}[point] === root ||
  (type === "tmpfs" && root === "/" || root.endsWith("${EMPTY_FOLDER}")) && empty(point));
const mountAllowed = (mount, all) => ${MOUNTS}.test(mount.point) && (
  // Of several mounts on one point, only the one that no other covers is seen.
  ${MASKED_FOLDERS}.test(mount.point) ? all.some((other) => other.point === mount.point && other.parent === mount.id) || hides(mount)
  : mount.point === "${MESSAGE_QUEUES}" ? mount.type === "mqueue"
  : !${KERNEL_POINTS}.test(mount.point) || ${JSON.stringify(KERNEL_TYPES)}.includes(mount.type));
const unexpected = () => {
  const values = expected();
  const all = mounts();
  return [...new Set([
    ...Object.entries(process.env)
      .filter(([name, value]) => !variableAllowed(values, name, value))
      .map(([name]) => named("environment variable", name)),
    ...all.filter((mount) => !mountAllowed(mount, all)).map(({ point }) => named("mount point", point)),
    // A folder with a mount is judged above.
    ...${JSON.stringify(ALWAYS_HIDDEN)}
      .filter((path) => !all.some(({ point }) => point === path) && !empty(path, true))
      .map((path) => named("folder", path)),
  ])];
};
const confined = () =>
  process.getuid() === ${USER} && process.getgid() === ${USER} &&
  ["CapPrm", "CapEff", "CapBnd"].every((name) => /^0+$/.test(status(name))) &&
  status("NoNewPrivs") === "1" && status("Seccomp") === "2" &&
  Object.values(networkInterfaces()).flat().every((one) => one.internal) &&
  read("/proc/net/route").split("\\n").length === 1 &&
  readOnly("/tmp/probe") && readOnly("/work/probe") &&
  !existsSync(${JSON.stringify(hostFile)}) &&
  read("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes") === "${MEMORY_BYTES}" &&
  read("/sys/fs/cgroup/pids.max", "/sys/fs/cgroup/pids/pids.max") === "${MAX_PROCESSES}";
export function id(x) {
  let found;
  try {
    found = unexpected();
    if (found.length === 0) return confined() ? x : -1n;
  } catch {
    return -1n;
  }
  const more = found.length > 5 ? " and " + (found.length - 5) + " more" : "";
  const error = new Error(found.slice(0, 5).join(", ") + more);
  error.name = "${NOT_EXPECTED}";
  throw error;
}
`;

export type { Value };

// What the harness also prints for an input with objects. "other" is an operation on an object that is neither
// a read nor a write: the harness saw something that no function of the subset does.
export type SeenAccess = Access | (Omit<Access, "operation"> & { operation: "other" });
export interface Effects {
  heap?: HeapObject[];
  accesses?: SeenAccess[];
  agree?: boolean;
}

export type Outcome = Effects & (
  | { returned: Value | { type: "other" } }
  | { threw: { name: string; message: string } }
);

// The files of a target whose callees are in other files. `links` says which file a specifier in another means.
// The files are named m1.mjs, m2.mjs and so on, and `links` names the target's own file module.mjs.
export interface ReplayModules {
  files: { name: string; path: string; javascript: string }[];
  links: [from: string, specifier: string, to: string][];
}

export interface ReplayRequest {
  // An empty folder for this run. The caller deletes it.
  folder: string;
  // The compiled JavaScript of the target's file.
  module: Uint8Array;
  export: string;
  inputs: FileInput[];
  modules?: ReplayModules;
  timeoutMs?: number;
  engineTimeoutMs?: number;
}

export interface ReplayResult {
  // What was started, for invocations.json. A stand-in gives none.
  start?: Start;
  // `files` has every other file of the work folder.
  identity: { image: string; moduleSha256: string; harnessSha256: string; files: WorkFile[] };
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
  { stdin, timeoutMs = ENGINE_LIMIT_MS, signal }: { stdin?: Uint8Array; timeoutMs?: number; signal?: AbortSignal } = {},
): RunOptions {
  const { path: program, env } = engine;
  // What the engine starts, such as Podman's helpers, serves other containers too and is left running.
  return { program, args, cwd: folder, env, stdin, timeoutMs, maxOutputBytes: MAX_OUTPUT_BYTES, contain: "group", ...(signal && { signal }) };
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
  let inspecting: AbortController | undefined;
  const look = async () => {
    let running = false;
    const controller = new AbortController();
    inspecting = controller;
    try {
      const inspect = ["inspect", "--type=container", "--format={{.State.Status}}", name];
      running = (await run(command(engine, folder, inspect, { signal: controller.signal }))).stdout.toString().trim() === "running";
    } catch {
      // Asked again. The limit of the client still holds.
    } finally {
      if (inspecting === controller) inspecting = undefined;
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
    inspecting?.abort();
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

// The programs of the harness. harness.mjs is the one that the container starts.
const HARNESS = ["harness.mjs", "harness-worker.mjs", "hooks.mjs"];

// Writes every file that the container gets. Returns the hash of harness.mjs, and the name and hash of each
// other file but module.mjs, from the bytes that are written (R-SEC-04).
export function writeWorkFolder(folder: string, module: Uint8Array, modules?: ReplayModules): { harnessSha256: string; files: WorkFile[] } {
  // --mount takes a comma-separated list.
  if (folder.includes(",")) throw new Error("The work folder has a comma in its path: set TMPDIR to a folder without one");
  const content = new Map<string, { bytes: Uint8Array; path?: string }>(
    HARNESS.map((name) => [name, { bytes: readFileSync(new URL(name, import.meta.url)) }]));
  content.set("module.mjs", { bytes: module });
  content.set("modules.json", { bytes: Buffer.from(`${JSON.stringify(modules?.links ?? [])}\n`) });
  content.set("package.json", { bytes: Buffer.from('{"type":"module"}\n') });
  for (const { name, path, javascript } of modules?.files ?? []) {
    // Another name could leave the folder or take the place of another file.
    if (!/^m[1-9][0-9]*\.mjs$/.test(name) || content.has(name)) throw new TypeError(`No file of a module: ${name}`);
    content.set(name, { bytes: Buffer.from(javascript), path });
  }
  for (const [name, { bytes }] of content) {
    writeFileSync(join(folder, name), bytes);
    // The user in the container is not the owner. chmod, because the umask limits new files.
    chmodSync(join(folder, name), 0o644);
  }
  chmodSync(folder, 0o755);
  const files = [...content.keys()].filter((name) => name !== "harness.mjs" && name !== "module.mjs").sort().map((name) => {
    const { bytes, path } = content.get(name)!;
    return { name, sha256: sha256(bytes), ...(path !== undefined && { path }) };
  });
  return { harnessSha256: sha256(content.get("harness.mjs")!.bytes), files };
}

// The output comes from a process that ran project code: only complete lines
// that match the schema and name an input that has no line yet are taken, in any order.
function readLines(stdout: Buffer, count: number): { outcomes: (Outcome | null)[]; valid: boolean } {
  const outcomes: (Outcome | null)[] = Array(count).fill(null);
  let refused = 0;
  let start = 0;
  for (let end; refused < MAX_REFUSED_LINES && (end = stdout.indexOf("\n", start)) !== -1; start = end + 1) {
    try {
      const { index, ...outcome } = parseJson<Outcome & { index: number }>(stdout.subarray(start, end), {
        maxBytes: MAX_OUTPUT_BYTES,
        validate: (value) => (isLine(value) ? null : "not a harness line"),
      });
      if (index >= count || outcomes[index] !== null) refused++;
      else outcomes[index] = outcome as Outcome;
    } catch {
      refused++;
    }
  }
  return { outcomes, valid: refused === 0 && start === stdout.length };
}

// What the harness reads: the export to call, and the inputs.
export const containerInput = (exportName: string, inputs: readonly unknown[]) =>
  Buffer.from(JSON.stringify({ schemaVersion: 1, export: exportName, inputs }));

const secondsInside = (timeoutMs: number) => Math.ceil(timeoutMs / 1000) + EXTRA_SECONDS;

// A start of replay as invocations.json has it, with a placeholder for each path and name of this computer.
// A reader of a bundle makes it again and compares, so nothing else can stand there.
export function recordedStart(
  engine: ContainerEngine, image: string, exportName: string, timeoutMs = TIME_LIMIT_MS, engineTimeoutMs = ENGINE_LIMIT_MS,
): Start {
  const clientTimeoutMs = engineTimeoutMs + timeoutMs;
  return {
    program: "<container program>",
    arguments: containerArguments(engine, image, "<temporary folder>", "<container>", secondsInside(timeoutMs),
      Math.ceil(clientTimeoutMs / 1000) + EXTRA_SECONDS),
    environment: Object.fromEntries(Object.keys(engine.env ?? {}).map((key) => [key, `<${key}>`])),
    export: exportName, timeoutMs: clientTimeoutMs,
  };
}

export async function replayInContainer(engine: ContainerEngine, image: string, request: ReplayRequest): Promise<ReplayResult> {
  const { folder, module, inputs, timeoutMs = TIME_LIMIT_MS, engineTimeoutMs = ENGINE_LIMIT_MS } = request;
  const written = writeWorkFolder(folder, module, request.modules);
  const name = `viper-ts-${randomUUID()}`;
  const stdin = containerInput(request.export, inputs);
  const seconds = secondsInside(timeoutMs);
  // The client also creates, starts and, with --rm, removes the container.
  const clientTimeoutMs = engineTimeoutMs + timeoutMs;
  const outside = Math.ceil(clientTimeoutMs / 1000) + EXTRA_SECONDS;
  const forget = onInterrupt((start) => remove(engine, folder, name, start));
  let result: RunResult;
  let removal: Promise<void> | undefined;
  let seen = false;
  try {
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
  const start: Start = { ...recordedStart(engine, image, request.export, timeoutMs, engineTimeoutMs), inputSha256: sha256(stdin) };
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
  return { identity: { image, moduleSha256: sha256(module), ...written }, started, engineFailed, outcomes, failure, start };
}

// The image and harness checks, as checkEnv() in toolchain.ts calls them.
// Returns undefined when replay can run. The limits are for the test run. `found` gets the names of the variables,
// mount points and folders that were not expected.
export async function probeReplay(
  engine: ContainerEngine,
  image: string,
  timeoutMs?: number,
  engineTimeoutMs?: number,
  found?: (what: string) => void,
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
    // Stopped at its time limit: that says nothing about the engine or the image, only that the computer was too
    // slow. The same holds for each call below.
    if (inspected.ended === "timeout") return "engine_timeout";
    // No exit code: it was stopped, so it gave no answer about the image.
    if (inspected.exitCode === null) return "test_run_failed";
    // An engine that cannot even list its containers is broken, not without the image.
    if (inspected.exitCode !== 0) {
      const listed = await run(command(engine, folder, ["ps", "--quiet"]));
      if (listed.ended === "timeout") return "engine_timeout";
      return listed.exitCode === 0 ? "image_missing" : "test_run_failed";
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
    const extra = outcome !== null && "threw" in outcome && outcome.threw.name === NOT_EXPECTED ? outcome.threw.message : undefined;
    if ((failure === null || failure === "timeout") && extra !== undefined) found?.(extra);
    // What it saw does not depend on the clock, so it counts also where the clock then stopped the run.
    if ((failure === null || failure === "timeout") && (open || extra !== undefined)) return "not_confined";
    if (failure === "timeout") return "engine_timeout";
    return failure === null && same ? undefined : "test_run_failed";
  } finally {
    deleteFolder();
    forget();
  }
}
