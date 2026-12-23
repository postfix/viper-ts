import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { sha256 } from "../hash.ts";
import { parseJson } from "../json.ts";
import { onInterrupt, run, type RunOptions, type RunResult } from "../process.ts";
import type { ContainerEngine, ReplayReason } from "../toolchain.ts";

// The limit of the design. Only tests pass another one.
const TIME_LIMIT_MS = 30_000;
// How much longer the limit inside the container is. It ends a container that nothing is left to remove.
const INSIDE_EXTRA_SECONDS = 10;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
// The output limit counts bytes. Each refused line costs time on the main thread.
const MAX_REFUSED_LINES = 100;
// Docker fills these from ~/.docker/config.json into every new container, and an
// address there can hold a password. A value that is given wins.
const PROXY_VARIABLES = ["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"];
const EMPTY_PROXIES = PROXY_VARIABLES.flatMap((name) => [`--env=${name}=`, `--env=${name.toLowerCase()}=`]);
// The constant module of the test run that shows that replay works.
const ID_MODULE = "export function id(x) { return x; }\n";

export type Value = { type: "bigint"; value: string } | { type: "boolean"; value: boolean };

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
}

export interface ReplayResult {
  identity: { image: string; moduleSha256: string };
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
  { stdin, timeoutMs = TIME_LIMIT_MS }: { stdin?: Uint8Array; timeoutMs?: number } = {},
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

function containerArguments(engine: ContainerEngine, image: string, folder: string, name: string, seconds: number): string[] {
  // Podman enforces --timeout from outside: code in the container can stop the
  // "timeout" program that is its first process. Docker has no such option.
  const own = engine.name === "podman" ? [`--timeout=${seconds}`, "--no-hosts"] : EMPTY_PROXIES;
  return [
    "run", "--rm", "--interactive", "--pull=never", `--name=${name}`, "--network=none",
    "--read-only", ...(engine.name === "podman" ? ["--read-only-tmpfs=false"] : []), "--cap-drop=ALL",
    "--security-opt=no-new-privileges", "--ipc=none", "--user=65534:65534", "--memory=512m",
    "--memory-swap=512m", "--pids-limit=64", "--log-driver=none", ...own,
    `--mount=type=bind,src=${folder},dst=/work,readonly`, "--workdir=/work",
    "--entrypoint=timeout", image, "--signal=KILL", String(seconds), "node", "/work/harness.mjs",
  ];
}

function writeWorkFolder(folder: string, module: Uint8Array): void {
  // --mount takes a comma-separated list.
  if (folder.includes(",")) throw new Error("The work folder has a comma in its path: set TMPDIR to a folder without one");
  copyFileSync(new URL("harness.mjs", import.meta.url), join(folder, "harness.mjs"));
  writeFileSync(join(folder, "module.mjs"), module);
  writeFileSync(join(folder, "package.json"), '{"type":"module"}\n');
  // The user in the container is not the owner. chmod, because the umask limits new files.
  chmodSync(folder, 0o755);
  for (const file of ["harness.mjs", "module.mjs", "package.json"]) chmodSync(join(folder, file), 0o644);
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
  const { folder, module, inputs, timeoutMs = TIME_LIMIT_MS } = request;
  writeWorkFolder(folder, module);
  const name = `viper-ts-${randomUUID()}`;
  const stdin = Buffer.from(JSON.stringify({ schemaVersion: 1, export: request.export, inputs }));
  const seconds = Math.ceil(timeoutMs / 1000) + INSIDE_EXTRA_SECONDS;
  const forget = onInterrupt((start) => remove(engine, folder, name, start));
  let result: RunResult;
  try {
    const args = containerArguments(engine, image, folder, name, seconds);
    result = await run(command(engine, folder, args, { stdin, timeoutMs }));
  } finally {
    await remove(engine, folder, name, run);
    forget();
  }
  const { outcomes, valid } = readLines(result.stdout, inputs.length);
  const failure =
    result.ended !== "exit" ? result.ended
    : result.exitCode !== 0 ? "exit"
    : !valid ? "invalid_output"
    : outcomes.includes(null) ? "incomplete"
    : null;
  return { identity: { image, moduleSha256: sha256(module) }, outcomes, failure };
}

// The image and harness checks, as checkEnv() in toolchain.ts calls them.
// Returns undefined when replay can run. The limit is for the test run.
export async function probeReplay(
  engine: ContainerEngine,
  image: string,
  timeoutMs?: number,
): Promise<ReplayReason | undefined> {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-probe-"));
  const deleteFolder = () => rmSync(folder, { recursive: true, force: true });
  // Registered before the container, so that it runs after its removal.
  const forget = onInterrupt(async () => deleteFolder());
  try {
    const inspected = await run(command(engine, folder, ["image", "inspect", image]));
    // No exit code: it was stopped at a limit, so it gave no answer about the image.
    if (inspected.exitCode === null) return "test_run_failed";
    if (inspected.exitCode !== 0) return "image_missing";
    const seven: Value = { type: "bigint", value: "7" };
    const module = Buffer.from(ID_MODULE);
    const request = { folder, module, export: "id", inputs: [[seven]], timeoutMs };
    const { outcomes, failure } = await replayInContainer(engine, image, request);
    const [outcome] = outcomes;
    const same = outcome !== null && "returned" in outcome && JSON.stringify(outcome.returned) === JSON.stringify(seven);
    return failure === null && same ? undefined : "test_run_failed";
  } finally {
    deleteFolder();
    forget();
  }
}
