import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { lstat, opendir, readlink, realpath, stat } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fileListDigest, sha256 } from "./hash.ts";
import { JsonInputError, loadSchema, parseJson } from "./json.ts";
import { canStopPrograms } from "./cgroup.ts";
import { run, type HostEnvironment } from "./process.ts";
import { portableMessage } from "./terminal.ts";
import { launcherName, probeConfinement, type Probed } from "./confine.ts";

export type ToolReasonCode =
  | "UNSUPPORTED_PLATFORM"
  | "INVALID_LOCK_FILE"
  | "INVALID_HOST_CONFIG"
  | "TOOL_MISSING"
  | "TOOL_HASH_MISMATCH"
  | "CONFINEMENT_FAILED";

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
    // No address while nothing is published.
    runner?: Pin & { url?: string };
    z3: Pin & { url: string };
    // viper-confine, built from confine/ (R-SEC-03).
    confine?: Pin;
  };
  sources: { silicon: string; silver: string };
  replayImage: string;
}

export interface HostConfig {
  schemaVersion: 1;
  javaPath: string;
  runnerJarPath: string;
  z3Path: string;
  confinePath?: string;
  // The consent to run the compiler where it cannot be confined (R-SEC-03).
  allowUnconfinedCompiler?: boolean;
  containerPath?: string;
  containerEngine?: "podman" | "docker";
  // Approved roots outside the project (R-SEC-02). The schema allows none yet.
  externalRoots?: string[];
}

const MAX_BYTES = 1 << 20;

// The files and the tools lie outside the project, so a message names them by `name` or by their
// setting, and never by their path: it goes into the receipt.
function load<T>(path: string, schema: string, reasonCode: ToolReasonCode, name: string): T {
  try {
    // Checked before reading: a device or a pipe would never end.
    const found = statSync(path);
    if (!found.isFile() || found.size > MAX_BYTES) throw new Error("Not a file of at most 1 MiB");
    return parseJson<T>(readFileSync(path), { maxBytes: MAX_BYTES, validate: loadSchema(schema) });
  } catch (error) {
    // The text of a syntax error quotes the file, which holds paths.
    const syntax = error instanceof JsonInputError && error.kind === "syntax";
    throw new ToolError(reasonCode, `${name} cannot be read: ${syntax ? "it is not valid JSON" : portableMessage(error)}`);
  }
}

export function loadLockFile(path: string): LockFile {
  return load(path, "toolchain", "INVALID_LOCK_FILE", "The lock file toolchain.lock.json of Viper-TS");
}

export function hostConfigPath(host: HostEnvironment): string {
  const base = host.XDG_CONFIG_HOME || (host.HOME ? join(host.HOME, ".config") : "");
  // A relative folder would be read from the current folder, which can be the verified project.
  if (!isAbsolute(base)) throw new ToolError("INVALID_HOST_CONFIG", "No absolute configuration folder");
  return join(base, "viper-ts", "config.json");
}

// A byte order mark is part of a link target.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const setting = (name: keyof HostConfig) => `${name} in the host configuration`;

// Every location that opening the path looks up, in the way the system does it: one
// part at a time, so that ".." after a link leaves the folder that the link names.
function* lookups(path: string, name: keyof HostConfig): Generator<string> {
  let current = "/";
  const parts = path.split("/");
  // 40 is the limit of Linux, after which the path cannot be opened at all.
  for (let links = 0, part; links <= 40 && (part = parts.shift()) !== undefined; ) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      current = dirname(current);
      continue;
    }
    const next = join(current, part);
    yield next;
    let target;
    try {
      // As text, only if the bytes are valid UTF-8: otherwise another name would be looked up.
      target = utf8.decode(readlinkSync(next, "buffer"));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // Any other error means "not a link, or not there". These two can hide one.
      if (code === "ENAMETOOLONG" || code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
        throw new ToolError("INVALID_HOST_CONFIG", `${setting(name)} cannot be checked: ${code}`);
      }
      current = next;
      continue;
    }
    links++;
    if (isAbsolute(target)) current = "/";
    parts.unshift(...target.split("/"));
  }
}

// The real folder of an approved root. As for a tool, not one that the project decides where it leads.
// Without a project, as for check-env, only what does not depend on one is checked.
function externalRoot(path: string, projectRoot?: string): string {
  const name = "externalRoots";
  if (projectRoot !== undefined && [...lookups(path, name)].some((found) => found === projectRoot || found.startsWith(join(projectRoot, sep)))) {
    throw new ToolError("INVALID_HOST_CONFIG", `${setting(name)} names a folder inside the project`);
  }
  let real;
  try {
    real = realpathSync.native(path);
    if (!statSync(real).isDirectory()) real = undefined;
  } catch {
    real = undefined;
  }
  if (real === undefined || real === sep) {
    throw new ToolError("INVALID_HOST_CONFIG", `${setting(name)} names something that is not a folder`);
  }
  return real;
}

export function loadHostConfig(path: string, projectRoot?: string): HostConfig {
  const config = load<HostConfig>(path, "host-config", "INVALID_HOST_CONFIG", "The host configuration viper-ts/config.json");
  if (projectRoot === undefined) return config;
  const root = realpathSync.native(projectRoot);
  for (const name of ["javaPath", "runnerJarPath", "z3Path", "confinePath", "containerPath"] as const) {
    const tool = config[name];
    if (tool === undefined) continue;
    // A path that only passes through the project is refused too: the project decides where it leads.
    if ([...lookups(tool, name)].some((found) => found === root || found.startsWith(join(root, sep)))) {
      throw new ToolError("INVALID_HOST_CONFIG", `${setting(name)} is inside the project`);
    }
  }
  if (config.externalRoots === undefined) return config;
  return { ...config, externalRoots: config.externalRoots.map((path) => externalRoot(path, root)) };
}

export type ToolName = "typescript" | "node" | "java" | "runner" | "z3" | "confine";

export interface ToolState {
  name: ToolName;
  state: "ok" | "missing" | "mismatch";
  version?: string;
  // The hash that was found.
  sha256?: string;
  // The resolved file that was hashed, and so the one to run. TypeScript has none.
  path?: string;
  // Of viper-confine only: the file of confinePath, or the one of the npm package.
  source?: "configured" | "packaged";
}

export interface Installed {
  typescript: string;
  typescriptPlatform: string;
  node: string;
  // viper-confine of the npm package, which confine/package.sh puts there. It may be absent.
  launcher: string;
}

const PLATFORM_PACKAGE = "@typescript/typescript-linux-x64";

// The TypeScript packages that this process itself loads, and the Node that runs it.
// Only tests pass `from`: every caller in the program uses its own location.
export function installedPrograms(from: string | URL = import.meta.url): Installed {
  // The rules of import, which do not search NODE_PATH. The real path, as TypeScript
  // searches for its platform package from the real folder of its own.
  const find = (from: string | URL, name: string) => {
    try {
      // Not the native realpath: this asks which package this process loads, as Node's loader does.
      return realpathSync(findPackageJSON(name, from)!);
    } catch {
      return "/nonexistent/package.json";
    }
  };
  const typescript = find(from, "typescript");
  return {
    typescript: dirname(typescript),
    typescriptPlatform: dirname(find(pathToFileURL(typescript), PLATFORM_PACKAGE)),
    node: process.execPath,
    launcher: fileURLToPath(new URL("../prebuilt/linux-x64/viper-confine", from)),
  };
}

const notAFile = (path: string) => Object.assign(new Error(`${path} is not a file`), { code: "EINVAL" });

export interface Limit {
  bytes: number;
  // Files, folders and links.
  entries: number;
}

// Design "Limits", for the packages of a project: a link in it could lead to the whole home folder.
export const PROJECT_LIMIT: Limit = { bytes: 512 * (1 << 20), entries: 20_000 };

// What a hash may still take. The code is that of a file that is too large.
function budget({ bytes, entries }: Limit) {
  const left = { bytes, entries };
  return (kind: keyof Limit, used: number, keep = true) => {
    if (used > left[kind]) {
      const why = `more than ${PROJECT_LIMIT.bytes >> 20} MiB or ${PROJECT_LIMIT.entries} files, folders and links`;
      throw Object.assign(new Error(why), { code: "EFBIG" });
    }
    if (keep) left[kind] -= used;
  };
}

type Take = ReturnType<typeof budget>;

// A stream, so that hashing a large file does not block the main thread.
async function fileDigest(path: string, take?: Take): Promise<string> {
  // A pipe or a device would never end.
  const found = await stat(path);
  if (!found.isFile()) throw notAFile(path);
  // Refused before it is read. The count is of what is read, because a file may grow.
  take?.("bytes", found.size, false);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    take?.("bytes", (chunk as Buffer).length);
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

// A line that no readable file can give, so that the folder's hash cannot be the locked one.
const UNHASHABLE = "unhashable";

// A link is never followed and counts with its target. The locked TypeScript packages
// have no links, so there a link always gives a mismatch. What `skip` names is not looked at.
async function listFiles(
  folder: string, prefix: string, take?: Take, skip?: (name: string, isFolder: boolean) => boolean,
): Promise<{ path: string; sha256: string }[]> {
  const files: { path: string; sha256: string }[] = [];
  const entries = [];
  // One at a time, so that a huge folder is not read to its end.
  for await (const entry of await opendir(folder)) {
    take?.("entries", 1);
    entries.push(entry);
  }
  for (const entry of entries) {
    if (skip?.(entry.name, entry.isDirectory())) continue;
    const file = join(folder, entry.name);
    const path = prefix + entry.name;
    // A line feed makes the hashed text ambiguous. U+FFFD stands for bytes that are not
    // UTF-8, so the name would open another file or none.
    if (/[\n\uFFFD]/.test(path)) files.push({ path: JSON.stringify(path), sha256: UNHASHABLE });
    else if (entry.isDirectory()) files.push(...(await listFiles(file, `${path}/`, take, skip)));
    else if (entry.isFile()) files.push({ path, sha256: await fileDigest(file, take) });
    else if (entry.isSymbolicLink()) {
      const target = await readlink(file, "buffer");
      files.push({ path, sha256: sha256(Buffer.concat([Buffer.from("link:"), target])) });
    } else files.push({ path, sha256: UNHASHABLE });
  }
  return files;
}

// The hash over all files of a folder, with paths relative to it.
export async function folderDigest(folder: string): Promise<string> {
  return fileListDigest(await listFiles(folder, ""));
}

// The digest of the code of Viper-TS as it runs, so that two builds with one version can be told apart: the
// modules of the folder of this one, src/ or the packed dist/, and the schemas, which say what an input may be.
// Other files there are not read, nor those whose name starts with a dot, such as the swap files and links of
// an editor. The rules and preludes have a digest of their own, `semanticsDigest`.
export async function codeDigest(from: string | URL = import.meta.url): Promise<string> {
  const files = (folder: string, prefix: string, wanted: RegExp) => listFiles(fileURLToPath(new URL(folder, from)), prefix,
    undefined, (name, isFolder) => name.startsWith(".") || (!isFolder && !wanted.test(name)));
  return fileListDigest([...(await files(".", "code/", /\.(ts|js|mjs)$/)), ...(await files("../schemas/", "schemas/", /\.json$/))]);
}

// The limit is for both folders together. Our own packages are hashed without one.
export async function typescriptDigest(typescript: string, platform: string, limit?: Limit): Promise<string> {
  const take = limit && budget(limit);
  return fileListDigest([
    ...(await listFiles(await realpath(typescript), "typescript/", take)),
    ...(await listFiles(await realpath(platform), `${PLATFORM_PACKAGE}/`, take)),
  ]);
}

interface Located {
  // The resolved file to run.
  path?: string;
  hash: () => Promise<string>;
}

// A file system error, which has a code. Anything else is a fault of Viper-TS.
function fileError(error: unknown): void {
  if (!(error instanceof Error && "code" in error)) throw error;
}

async function checkTool(name: ToolName, pin: Pin | undefined, locate: () => Promise<Located>): Promise<ToolState> {
  // Without a pin nothing is approved, so there is nothing that could be present.
  if (pin === undefined) return { name, state: "missing" };
  const { version } = pin;
  let located: Located;
  try {
    located = await locate();
  } catch (error) {
    fileError(error);
    return { name, state: "missing", version };
  }
  const { path, hash } = located;
  const at = path === undefined ? {} : { path };
  try {
    const found = await hash();
    return { name, state: found === pin.sha256 ? "ok" : "mismatch", version, sha256: found, ...at };
  } catch (error) {
    // The tool is there, but what it consists of cannot be shown.
    fileError(error);
    return { name, state: "mismatch", version, ...at };
  }
}

async function regularFile(path: string): Promise<string> {
  const real = await realpath(path);
  if (!(await stat(real)).isFile()) throw notAFile(real);
  return real;
}

async function file(configured: string): Promise<Located> {
  const path = await regularFile(configured);
  return { path, hash: () => fileDigest(path) };
}

async function java(javaPath: string): Promise<Located> {
  const real = await realpath(javaPath);
  if (basename(real) !== "java" || basename(dirname(real)) !== "bin") {
    throw new ToolError("INVALID_HOST_CONFIG", `${setting("javaPath")} does not lead to <folder>/bin/java`);
  }
  const path = await regularFile(real);
  const folder = dirname(dirname(path));
  const hash = async () => {
    // Every Java 21 build has it. Without it the folder can be any folder, such as the home folder.
    const modules = join(folder, "lib", "modules");
    if (!(await lstat(modules)).isFile()) throw notAFile(modules);
    return folderDigest(folder);
  };
  return { path, hash };
}

async function packages(typescript: string, platform: string): Promise<Located> {
  for (const folder of [typescript, platform]) await stat(folder);
  return { hash: () => typescriptDigest(typescript, platform) };
}

export async function checkTools(lock: LockFile, config: HostConfig, installed = installedPrograms()): Promise<ToolState[]> {
  const { tools } = lock;
  return [
    await checkTool("typescript", tools.typescript, () => packages(installed.typescript, installed.typescriptPlatform)),
    await checkTool("node", tools.node, () => file(installed.node)),
    await checkTool("java", tools.java, () => java(config.javaPath)),
    await checkTool("runner", tools.runner, () => file(config.runnerJarPath)),
    await checkTool("z3", tools.z3, () => file(config.z3Path)),
    // confinePath wins, also where it leads to nothing. What a missing launcher means is the decision of
    // confine.ts.
    {
      ...await checkTool("confine", tools.confine, () => file(config.confinePath ?? installed.launcher)),
      source: config.confinePath === undefined ? "packaged" : "configured",
    },
  ];
}

export function requireTools(tools: ToolState[]): void {
  // A missing viper-confine leaves the compiler unconfined, which needs the user's consent and no TOOL_MISSING.
  const bad = tools.find((tool) => tool.state !== "ok" && !(tool.name === "confine" && tool.state === "missing"));
  if (bad === undefined) return;
  const reasonCode = bad.state === "missing" ? "TOOL_MISSING" : "TOOL_HASH_MISMATCH";
  const which = bad.source === undefined ? "" : `, the ${launcherName(bad)}`;
  throw new ToolError(reasonCode, `Tool ${bad.name}: ${bad.state}${which}`);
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
  // The program did not answer in time, as on a very busy computer.
  | "engine_timeout"
  | "engine_not_supported"
  | "image_missing"
  | "test_run_failed"
  // The test run saw from inside that the container does not confine it.
  | "not_confined";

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
      // As long as the other calls of the engine in container.ts: a busy computer is slow to start it.
      timeoutMs: 120_000,
      maxOutputBytes: MAX_BYTES,
      // The first call of Podman can start a helper that later calls need.
      contain: "group",
    });
  } catch {
    return { reason: "program_missing" };
  }
  const [, engine, version] = /^(podman|docker) version ([^\s,]+)/i.exec(result.stdout.toString()) ?? [];
  if (result.ended === "timeout") return { reason: "engine_timeout" };
  if (result.exitCode !== 0 || result.ended !== "exit" || engine?.toLowerCase() !== name) return { reason: "wrong_engine" };
  return { engine: { name, version: version!, path, env } };
}

export const LOCK_PATH = fileURLToPath(new URL("../toolchain.lock.json", import.meta.url));

export interface CheckEnvOptions {
  lockPath: string;
  host: HostEnvironment;
  // Runs the image and harness checks of the replay container. Returns undefined when replay can run.
  probeReplay: (engine: ContainerEngine, image: string, found: (what: string) => void) => Promise<ReplayReason | undefined>;
  configPath?: string;
  installed?: Installed;
  platform?: string;
  // Starts the compiler as a run does, by what the launcher answered. Returns why a run could not, or undefined.
  probeCompiler: (use: { tool: ToolState; consent: boolean; probed: Probed }) => Promise<string | undefined>;
  // Starts Java with the runner JAR, and Z3. Returns why one does not start, or undefined.
  probeTools: (paths: { javaPath: string; runnerJarPath: string; z3Path: string }) => Promise<string | undefined>;
}

export type CheckEnvReport =
  | {
      ready: boolean;
      profile: "m4";
      // R-SEC-03: `mode` is of replay and `compiler` of the TypeScript compiler. Each is "confined" only when a
      // test run saw it from inside. `engine` and `version` are there when the program named itself.
      confinement: {
        mode: "confined" | "unavailable";
        compiler: "confined" | "unconfined" | "unavailable";
        engine?: ContainerEngine["name"];
        version?: string;
        imageDigest: string;
      };
      // Every tool is accepted only with the hash that the lock file pins.
      toolTrust: "pinned_hash";
      // The capability IDs whose gates are open.
      capabilities: string[];
      replay: "available" | "unavailable";
      replayReason?: ReplayReason;
      // The variables, mount points and folders that the test run did not expect, by name.
      replayDetail?: string;
      // Why verify could not start the compiler here, where the fields above do not say it.
      compilerFailure?: string;
      // Why Java with the runner JAR, or Z3, would not work here although its hash is right.
      toolFailure?: string;
      tools: Omit<ToolState, "path">[];
    }
  | { ready: false; reasonCode: ToolReasonCode | "PROC_NOT_OWN_PID_NAMESPACE" | "INTERNAL_ERROR" };

export function checkPlatform(platform = `${process.platform}-${process.arch}`): void {
  if (platform !== "linux-x64") throw new ToolError("UNSUPPORTED_PLATFORM", `${platform} is not linux-x64`);
}

async function checkReplay(found: Awaited<ReturnType<typeof checkContainerEngine>>, image: string, options: CheckEnvOptions) {
  if ("reason" in found) return { reason: found.reason };
  const { engine } = found;
  let detail: string | undefined;
  try {
    const reason = await options.probeReplay(engine, image, (what) => (detail = what));
    return { engine, reason, detail };
  } catch {
    // Replay never decides whether proofs can run.
    return { engine, reason: "test_run_failed" as const };
  }
}

// What a run on this computer would do with the compiler, and what the launcher answered, where it was asked.
async function compilerConfinement(tool: ToolState, config: HostConfig) {
  if (tool.state === "mismatch") return { compiler: "unavailable" as const };
  const probed = await probeConfinement(tool);
  const compiler = "mechanism" in probed ? "confined" as const
    : config.allowUnconfinedCompiler ? "unconfined" as const : "unavailable" as const;
  return { compiler, probed };
}

// Read here and not through capabilities.ts, which needs a package of the analysis.
function openCapabilityIds(): string[] {
  const { capabilities } = JSON.parse(readFileSync(new URL("../semantics/qualification.json", import.meta.url), "utf8"));
  return (capabilities as { id: string; gate: string }[]).filter(({ gate }) => gate === "open").map(({ id }) => id).sort();
}

export async function checkEnv(options: CheckEnvOptions): Promise<{ report: CheckEnvReport; exitCode: 0 | 2 | 3 }> {
  try {
    checkPlatform(options.platform);
    const lock = loadLockFile(options.lockPath);
    const config = loadHostConfig(options.configPath ?? hostConfigPath(options.host));
    // Where no program could be stopped, verify starts none, so nothing is probed. Exit code 3.
    if (!canStopPrograms()) return { exitCode: 3, report: { ready: false, reasonCode: "PROC_NOT_OWN_PID_NAMESPACE" } };
    // verify refuses these for every project.
    for (const root of config.externalRoots ?? []) externalRoot(root);
    const tools = await checkTools(lock, config, options.installed);
    const found = await checkContainerEngine(config, options.host);
    const launcher = tools.find((tool) => tool.name === "confine")!;
    const { compiler, probed } = await compilerConfinement(launcher, config);
    const startable = compiler !== "unavailable" && tools.every((tool) => tool.state === "ok" || tool.name === "confine");
    // As verify does, before anything of replay runs: what the engine leaves behind must not count.
    const compilerFailure = startable
      ? await options.probeCompiler({ tool: launcher, consent: config.allowUnconfinedCompiler === true, probed: probed! })
      : undefined;
    const path = (name: ToolName) => tools.find((tool) => tool.name === name)!.path!;
    const toolFailure = tools.every((tool) => tool.state === "ok" || tool.name === "confine")
      ? await options.probeTools({ javaPath: path("java"), runnerJarPath: path("runner"), z3Path: path("z3") })
      : undefined;
    const ready = startable && compilerFailure === undefined && toolFailure === undefined;
    const { engine, reason, detail } = await checkReplay(found, lock.replayImage, options);
    return {
      exitCode: ready ? 0 : 3,
      report: {
        ready,
        profile: "m4",
        confinement: {
          mode: reason === undefined ? "confined" : "unavailable",
          compiler,
          ...(engine && { engine: engine.name, version: engine.version }),
          imageDigest: lock.replayImage.slice(lock.replayImage.indexOf("@") + 1),
        },
        toolTrust: "pinned_hash",
        capabilities: openCapabilityIds(),
        ...(reason === undefined ? { replay: "available" } : { replay: "unavailable", replayReason: reason }),
        ...(detail !== undefined && { replayDetail: detail }),
        // Where the launcher does not confine and no consent covers that, its reason is the failure.
        ...(compiler === "unavailable" && probed && "reason" in probed && { compilerFailure: probed.reason }),
        ...(compilerFailure !== undefined && { compilerFailure }),
        ...(toolFailure !== undefined && { toolFailure }),
        tools: tools.map(({ path: _, ...tool }) => tool),
      },
    };
  } catch (error) {
    const reasonCode = error instanceof ToolError ? error.reasonCode : "INTERNAL_ERROR";
    // An unsupported platform is UNSUPPORTED (§8 of the spec) and so no tool failure (§9: exit code 2).
    return { exitCode: reasonCode === "UNSUPPORTED_PLATFORM" ? 2 : 3, report: { ready: false, reasonCode } };
  }
}

export interface ToolchainUsed {
  schemaVersion: 2;
  // §8 of the spec: the frontend is Viper-TS, and one TypeScript package both parses and compiles.
  frontend: string;
  parser?: Pin;
  compiler?: Pin;
  node?: Pin;
  jvm?: Pin;
  runner?: Pin;
  z3?: Pin;
  silicon?: string;
  silver?: string;
  replayImage?: string;
  containerEngine?: { name: ContainerEngine["name"]; version: string };
  semanticsDigest?: string;
  // Not in a bundle of a build before this field.
  codeDigest?: string;
}

// The content of toolchain.json; without schemaVersion, the receipt's toolchain part. What was not reached is left out.
export function toolchainUsed(reached: {
  lock?: LockFile;
  tools?: ToolState[];
  engine?: ContainerEngine;
  semanticsDigest?: string;
  codeDigest?: string;
}): ToolchainUsed {
  const { lock, tools = [], engine, semanticsDigest, codeDigest } = reached;
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const used: ToolchainUsed = { schemaVersion: 2, frontend: version };
  const fields = { typescript: ["parser", "compiler"], node: ["node"], java: ["jvm"], runner: ["runner"], z3: ["z3"], confine: [] } as const;
  for (const tool of tools) {
    if (tool.state !== "ok") continue;
    for (const field of fields[tool.name]) used[field] = { version: tool.version!, sha256: tool.sha256! };
  }
  if (lock) Object.assign(used, lock.sources, { replayImage: lock.replayImage });
  if (engine) used.containerEngine = { name: engine.name, version: engine.version };
  if (semanticsDigest !== undefined) used.semanticsDigest = semanticsDigest;
  if (codeDigest !== undefined) used.codeDigest = codeDigest;
  return used;
}
