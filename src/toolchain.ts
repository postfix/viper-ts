import { createHash } from "node:crypto";
import { createReadStream, readFileSync, realpathSync, statSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { fileListDigest } from "./hash.ts";
import { loadSchema, parseJson } from "./json.ts";
import { run, type HostEnvironment } from "./process.ts";

export type ToolReasonCode =
  | "UNSUPPORTED_PLATFORM"
  | "INVALID_LOCK_FILE"
  | "INVALID_HOST_CONFIG"
  | "TOOL_MISSING"
  | "TOOL_HASH_MISMATCH";

export class ToolError extends Error {
  readonly reasonCode: ToolReasonCode;
  constructor(reasonCode: ToolReasonCode, message: string) {
    super(message);
    this.name = "ToolError";
    this.reasonCode = reasonCode;
  }
}

export interface Pin {
  version: string;
  sha256: string;
}

export interface LockFile {
  schemaVersion: 1;
  platform: "linux-x64";
  tools: {
    typescript: Pin;
    node: Pin;
    java: Pin;
    runner?: Pin & { url: string };
    z3: Pin & { url: string };
  };
  sources: { silicon: string; silver: string };
  replayImage: string;
}

export interface HostConfig {
  schemaVersion: 1;
  javaPath: string;
  runnerJarPath: string;
  z3Path: string;
  containerPath?: string;
  containerEngine?: "podman" | "docker";
}

const MAX_BYTES = 1 << 20;

function load<T>(path: string, schema: string, reasonCode: ToolReasonCode): T {
  try {
    // Checked before reading: a device or a pipe would never end.
    const found = statSync(path);
    if (!found.isFile() || found.size > MAX_BYTES) throw new Error("Not a file of at most 1 MiB");
    return parseJson<T>(readFileSync(path), { maxBytes: MAX_BYTES, validate: loadSchema(schema) });
  } catch (error) {
    throw new ToolError(reasonCode, `${path}: ${(error as Error).message}`);
  }
}

export function loadLockFile(path: string): LockFile {
  return load(path, "toolchain", "INVALID_LOCK_FILE");
}

export function hostConfigPath(host: HostEnvironment): string {
  const base = host.XDG_CONFIG_HOME || (host.HOME ? join(host.HOME, ".config") : "");
  // A relative folder would be read from the current folder, which can be the verified project.
  if (!isAbsolute(base)) throw new ToolError("INVALID_HOST_CONFIG", "No absolute configuration folder");
  return join(base, "viper-ts", "config.json");
}

// The path with links resolved, as far as it exists.
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

const inside = (path: string, folder: string) => path === folder || path.startsWith(join(folder, sep));

export function loadHostConfig(path: string, projectRoot?: string): HostConfig {
  const config = load<HostConfig>(path, "host-config", "INVALID_HOST_CONFIG");
  if (projectRoot === undefined) return config;
  const roots = [resolve(projectRoot), realPath(resolve(projectRoot))];
  for (const tool of [config.javaPath, config.runnerJarPath, config.z3Path, config.containerPath]) {
    if (tool === undefined) continue;
    // Both spellings: a link inside the project, and a link that leads into it.
    if ([resolve(tool), realPath(tool)].some((spelled) => roots.some((root) => inside(spelled, root)))) {
      throw new ToolError("INVALID_HOST_CONFIG", `${tool} is inside the project`);
    }
  }
  return config;
}

export type ToolName = "typescript" | "node" | "java" | "runner" | "z3";

export interface ToolState {
  name: ToolName;
  state: "ok" | "missing" | "mismatch";
  version?: string;
  // The hash that was found.
  sha256?: string;
  // The resolved file that was hashed, and so the one to run. TypeScript has none.
  path?: string;
}

export interface Installed {
  typescript: string;
  typescriptPlatform: string;
  node: string;
}

const PLATFORM_PACKAGE = "@typescript/typescript-linux-x64";

// The TypeScript packages that this process itself loads, and the Node that runs it.
export function installedPrograms(): Installed {
  const find = (from: string, name: string) => {
    try {
      return createRequire(from).resolve(`${name}/package.json`);
    } catch {
      return "/nonexistent/package.json";
    }
  };
  const typescript = find(import.meta.url, "typescript");
  return {
    typescript: dirname(typescript),
    typescriptPlatform: dirname(find(typescript, PLATFORM_PACKAGE)),
    node: process.execPath,
  };
}

const notAFile = (path: string) => Object.assign(new Error(`${path} is not a file`), { code: "EINVAL" });

// A stream, so that hashing a large file does not block the main thread.
async function fileDigest(path: string): Promise<string> {
  // A pipe or a device would never end.
  if (!(await stat(path)).isFile()) throw notAFile(path);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

// Links are never followed. "skip" leaves them out; "record" lists them, so that a
// folder which may not have any gets another hash.
async function listFiles(folder: string, prefix: string, links: "skip" | "record"): Promise<{ path: string; sha256: string }[]> {
  const files: { path: string; sha256: string }[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name);
    const path = prefix + entry.name;
    if (entry.isDirectory()) files.push(...(await listFiles(file, `${path}/`, links)));
    else if (entry.isFile()) files.push({ path, sha256: await fileDigest(file) });
    else if (links === "record") files.push({ path, sha256: "link" });
  }
  return files;
}

// The hash over all regular files of a folder, with paths relative to it.
export async function folderDigest(folder: string): Promise<string> {
  return fileListDigest(await listFiles(folder, "", "skip"));
}

export async function typescriptDigest(typescript: string, platform: string): Promise<string> {
  return fileListDigest([
    ...(await listFiles(await realpath(typescript), "typescript/", "record")),
    ...(await listFiles(await realpath(platform), `${PLATFORM_PACKAGE}/`, "record")),
  ]);
}

async function checkTool(
  name: ToolName,
  pin: Pin | undefined,
  find: () => Promise<{ sha256: string; path?: string }>,
): Promise<ToolState> {
  // Without a pin nothing is approved, so there is nothing that could be present.
  if (pin === undefined) return { name, state: "missing" };
  try {
    const found = await find();
    return { name, state: found.sha256 === pin.sha256 ? "ok" : "mismatch", version: pin.version, ...found };
  } catch (error) {
    // Only a file system error, which has a code, means that the tool cannot be read.
    if (!(error instanceof Error && "code" in error)) throw error;
    return { name, state: "missing", version: pin.version };
  }
}

async function file(path: string): Promise<{ sha256: string; path: string }> {
  const real = await realpath(path);
  return { sha256: await fileDigest(real), path: real };
}

async function java(javaPath: string): Promise<{ sha256: string; path: string }> {
  const path = await realpath(javaPath);
  if (basename(path) !== "java" || basename(dirname(path)) !== "bin") {
    throw new ToolError("INVALID_HOST_CONFIG", `${javaPath} is not <folder>/bin/java`);
  }
  if (!(await stat(path)).isFile()) throw notAFile(path);
  return { sha256: await folderDigest(dirname(dirname(path))), path };
}

export async function checkTools(lock: LockFile, config: HostConfig, installed = installedPrograms()): Promise<ToolState[]> {
  const { tools } = lock;
  return [
    await checkTool("typescript", tools.typescript, async () => ({
      sha256: await typescriptDigest(installed.typescript, installed.typescriptPlatform),
    })),
    await checkTool("node", tools.node, () => file(installed.node)),
    await checkTool("java", tools.java, () => java(config.javaPath)),
    await checkTool("runner", tools.runner, () => file(config.runnerJarPath)),
    await checkTool("z3", tools.z3, () => file(config.z3Path)),
  ];
}

export function requireTools(tools: ToolState[]): void {
  const bad = tools.find((tool) => tool.state !== "ok");
  if (bad === undefined) return;
  const reasonCode = bad.state === "missing" ? "TOOL_MISSING" : "TOOL_HASH_MISMATCH";
  throw new ToolError(reasonCode, `Tool ${bad.name}: ${bad.state}`);
}

// All that is needed to start the engine: run({ program: path, env, ... }).
export interface ContainerEngine {
  name: "podman" | "docker";
  version: string;
  path: string;
  // The variables that run() does not set by itself.
  env: Record<string, string>;
}

export type ReplayReason =
  | "not_configured"
  | "program_missing"
  | "wrong_engine"
  | "engine_not_supported"
  | "image_missing"
  | "test_run_failed";

// What Podman and Docker get in addition to the environment of every program.
export function containerEnvironment(engine: ContainerEngine["name"], host: HostEnvironment): Record<string, string> {
  const names = ["HOME", "XDG_RUNTIME_DIR", ...(engine === "docker" ? (["DOCKER_HOST"] as const) : [])] as const;
  return Object.fromEntries(names.flatMap((name) => (host[name] === undefined ? [] : [[name, host[name]]])));
}

export async function checkContainerEngine(
  config: HostConfig,
  host: HostEnvironment,
): Promise<{ engine: ContainerEngine } | { reason: ReplayReason }> {
  const { containerPath: path, containerEngine: name } = config;
  if (path === undefined || name === undefined) return { reason: "not_configured" };
  const env = containerEnvironment(name, host);
  let result;
  try {
    result = await run({
      program: path,
      args: ["--version"],
      cwd: "/",
      env,
      timeoutMs: 30_000,
      maxOutputBytes: MAX_BYTES,
    });
  } catch {
    return { reason: "program_missing" };
  }
  const [, engine, version] = /^(podman|docker) version ([^\s,]+)/i.exec(result.stdout.toString()) ?? [];
  if (result.exitCode !== 0 || result.ended !== "exit" || engine?.toLowerCase() !== name) return { reason: "wrong_engine" };
  return { engine: { name, version: version!, path, env } };
}

export const LOCK_PATH = fileURLToPath(new URL("../toolchain.lock.json", import.meta.url));

export interface CheckEnvOptions {
  lockPath: string;
  host: HostEnvironment;
  // Runs the image and harness checks of the replay container. Returns undefined when replay can run.
  probeReplay: (engine: ContainerEngine, image: string) => Promise<ReplayReason | undefined>;
  configPath?: string;
  installed?: Installed;
  platform?: string;
}

export type CheckEnvReport =
  | {
      ready: boolean;
      profile: "m1";
      replay: "available" | "unavailable";
      replayReason?: ReplayReason;
      tools: Omit<ToolState, "path">[];
    }
  | { ready: false; reasonCode: ToolReasonCode | "INTERNAL_ERROR" };

export function checkPlatform(platform = `${process.platform}-${process.arch}`): void {
  if (platform !== "linux-x64") throw new ToolError("UNSUPPORTED_PLATFORM", `${platform} is not linux-x64`);
}

async function replayReason(config: HostConfig, image: string, options: CheckEnvOptions): Promise<ReplayReason | undefined> {
  const found = await checkContainerEngine(config, options.host);
  if ("reason" in found) return found.reason;
  try {
    return await options.probeReplay(found.engine, image);
  } catch {
    // Replay never decides whether proofs can run.
    return "test_run_failed";
  }
}

export async function checkEnv(options: CheckEnvOptions): Promise<{ report: CheckEnvReport; exitCode: 0 | 3 }> {
  try {
    checkPlatform(options.platform);
    const lock = loadLockFile(options.lockPath);
    const config = loadHostConfig(options.configPath ?? hostConfigPath(options.host));
    const tools = await checkTools(lock, config, options.installed);
    const reason = await replayReason(config, lock.replayImage, options);
    const ready = tools.every((tool) => tool.state === "ok");
    return {
      exitCode: ready ? 0 : 3,
      report: {
        ready,
        profile: "m1",
        ...(reason === undefined ? { replay: "available" } : { replay: "unavailable", replayReason: reason }),
        tools: tools.map(({ path: _, ...tool }) => tool),
      },
    };
  } catch (error) {
    const reasonCode = error instanceof ToolError ? error.reasonCode : "INTERNAL_ERROR";
    return { exitCode: 3, report: { ready: false, reasonCode } };
  }
}

export interface ToolchainUsed {
  schemaVersion: 1;
  viperTs: string;
  typescript?: Pin;
  node?: Pin;
  java?: Pin;
  runner?: Pin;
  z3?: Pin;
  silicon?: string;
  silver?: string;
  replayImage?: string;
  containerEngine?: { name: string; version: string };
  semanticsDigest?: string;
}

// The content of toolchain.json and of the receipt's toolchain part. What was not reached is left out.
export function toolchainUsed(reached: {
  lock?: LockFile;
  tools?: ToolState[];
  engine?: ContainerEngine;
  semanticsDigest?: string;
}): ToolchainUsed {
  const { lock, tools = [], engine, semanticsDigest } = reached;
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const used: ToolchainUsed = { schemaVersion: 1, viperTs: version };
  for (const tool of tools) {
    if (tool.state === "ok") used[tool.name] = { version: tool.version!, sha256: tool.sha256! };
  }
  if (lock) Object.assign(used, lock.sources, { replayImage: lock.replayImage });
  if (engine) used.containerEngine = { name: engine.name, version: engine.version };
  if (semanticsDigest !== undefined) used.semanticsDigest = semanticsDigest;
  return used;
}
