// Opens a project with the approved compiler and finds its targets (design "Scope" and "Compiler options and errors").
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import type { ChildProcess } from "node:child_process";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { API, DiagnosticCategory, ModuleKind, ScriptTarget, type Checker, type CompilerOptions, type Project } from "typescript/async";
import {
  SyntaxKind, type ArrayLiteralExpression, type ExpressionStatement, type FunctionDeclaration, type Identifier, type Node,
  type ObjectLiteralExpression, type PropertyAssignment, type SourceFile, type StringLiteral,
} from "typescript/ast";
import type { Diagnostic, Receipt, SourcePosition } from "../evidence/receipt.ts";
import type { SnapshotContents } from "../evidence/bundle.ts";
import type { ReplayModules } from "../evidence/container.ts";
import type { CalleeName } from "./calls.ts";
import { fileListDigest, sha256 } from "../hash.ts";
import { stableStringify } from "../json.ts";
import { isInterrupted, onInterrupt } from "../process.ts";
import { installedPrograms, type Pin } from "../toolchain.ts";
import { checkProjectCompiler, CompilerError } from "./compiler.ts";
import { crashesCompiler } from "./precheck.ts";
import { createTree, type Tree } from "../cgroup.ts";
import { kernelPath, shortPath, SnapshotError, SourceSnapshot, unsaveablePath, type SavedSource } from "./snapshot.ts";

export type ProjectReasonCode =
  | "UNSUPPORTED_COMPILER_VERSION" | "UNSUPPORTED_COMPILER_OPTIONS" | "INVALID_PROJECT" | "TYPE_ERROR"
  | "PATH_NOT_ALLOWED" | "TARGET_NOT_FOUND" | "UNSUPPORTED_SYNTAX" | "SOURCE_CHANGED" | "INPUT_TOO_LARGE"
  | "COMPILER_FAILED";

// The part of a receipt and of a bundle that comes from the files read.
export interface ProjectRecord {
  inputs: Required<Pick<Receipt["inputs"], "snapshotDigest" | "dependencyDigests" | "projectPath" | "projectFile" | "externalRoots">>
    & Pick<Receipt["inputs"], "effectiveConfigDigest">;
  source: SnapshotContents;
}

export class ProjectError extends Error {
  readonly reasonCode: ProjectReasonCode;
  readonly diagnostics: Diagnostic[];
  // For a target that was found: where its function is.
  readonly found?: { sourceSha256: string; span: SourcePosition };
  // What openProject had read before it failed.
  readonly record?: ProjectRecord;

  constructor(reasonCode: ProjectReasonCode, message: string, extra: {
    diagnostics?: Diagnostic[]; found?: ProjectError["found"]; record?: ProjectRecord;
  } = {}) {
    super(message);
    this.name = "ProjectError";
    this.reasonCode = reasonCode;
    this.diagnostics = extra.diagnostics ?? [{ message, span: null }];
    this.found = extra.found;
    this.record = extra.record;
  }
}

export interface ProjectTarget {
  symbol: string;
  // The file as the contract writes it, which can differ from node.getSourceFile().fileName through a link.
  relativePath: string;
  node: FunctionDeclaration;
  // Valid until close(). Every use belongs inside OpenProject.analyze().
  checker: Checker;
  sourceSha256: string;
  // The function, from its first keyword to its closing brace.
  span: SourcePosition;
  // The position of any node of the function's file, without the trivia before it.
  position(node: Node): SourcePosition;
  // The compiled JavaScript of the file. Left out when the compiler writes none.
  javascript?: string;
  // Node runs the compiled file as a script, not as a module: see replaced.ts.
  runsAsScript: boolean;
  // The nearest package.json that gives its package a name. Inside analyze().
  packageOf(path: string): { manifest: string; name: string } | undefined;
  // Whether Node takes a file of the program, or what a type file stands for, as CommonJS. Inside analyze().
  runsAsCommonJs(source: SourceFile): Promise<boolean>;
  // False for a file of the program that would crash the compiler if it were asked for. Call inside analyze().
  readable(path: string): boolean;
  // The compile target is missing or below ES2021: see numberLiteralProblem.
  printsSeparatedLiterals: boolean;
}

export interface OpenProject {
  snapshot: SourceSnapshot;
  // One for each path that the compiler was refused.
  diagnostics(): Diagnostic[];
  target(file: string, symbol: string): Promise<ProjectTarget>;
  // The one declaration that `name`, the callee of a call in the file of `from`, runs, or why there is none
  // (M4 design "Which function a name means", rules 3 to 7). Like target(), not inside analyze().
  callee(from: ProjectTarget, name: Identifier): Promise<CalleeName | { problem: string }>;
  // The files that replay of the target loads and how they import each other. Not inside analyze().
  modulesOf(target: ProjectTarget): Promise<ReplayModules | { reason: string }>;
  // Runs work that asks the compiler, within the analysis time limit and while the compiler lives.
  // A failure of the compiler is a ProjectError with COMPILER_FAILED.
  analyze<T>(work: () => Promise<T>): Promise<T>;
  // What is left of the analysis time of the run, for a step with its own client (see watched).
  // It does not change while analyze() runs, so it is exact only between two calls of analyze().
  analysisLeftMs(): number;
  // Call after the last target: it holds every file read until then. Nothing when a bundle cannot
  // hold one of the recorded paths.
  record(): ProjectRecord | undefined;
  close(): Promise<void>;
}

// The saved source of a bundle. `missed` gets the paths whose contents it was asked for and does not have.
export interface Saved extends SavedSource {
  missed(paths: string[]): void;
}

export interface OpenOptions {
  projectFile: string;
  // The approved TypeScript. "skip" is only for reproduce, whose saved source has no typescript
  // package. The command line of verify must never be able to reach it.
  projectCompiler: Pin | "skip";
  // The roots outside the project that the host approved (R-SEC-02), as real paths. With `source`, those that the
  // bundle names count instead.
  externalRoots?: readonly string[];
  // Only reproduce passes this. The compiler then answers from it, and the project folder is not read.
  source?: Saved;
  // The compiler program and the analysis time limit. Only tests pass others.
  compiler?: string;
  analysisLimitMs?: number;
  memoryLimitBytes?: number;
}

const STRICT = [
  "strict", "strictNullChecks", "strictFunctionTypes", "strictBindCallApply", "strictPropertyInitialization",
  "strictBuiltinIteratorReturn", "noImplicitAny", "noImplicitThis", "useUnknownInCatchVariables",
] as const;

// Under these the module format depends on the file, so each target is judged by itself.
const NODE_MODULES: ModuleKind[] = [ModuleKind.Node16, ModuleKind.Node18, ModuleKind.Node20, ModuleKind.NodeNext];
const MODULES = [ModuleKind.ES2020, ModuleKind.ES2022, ModuleKind.ESNext, ModuleKind.Preserve, ...NODE_MODULES];

// The option that is refused and why. One that is not written has the compiler's default, which meets the rules.
function optionProblem(options: CompilerOptions): [option: keyof CompilerOptions, why: string] | undefined {
  const off = STRICT.find((name) => options[name] === false);
  if (off !== undefined) return [off, `${off} must not be turned off`];
  if (options.noCheck) return ["noCheck", "noCheck is not allowed"];
  const { target, module } = options;
  if (target !== undefined && (target < ScriptTarget.ES2020 || target === ScriptTarget.JSON)) {
    return ["target", "the compile target must be ES2020 or later"];
  }
  if (module !== undefined && !MODULES.includes(module)) return ["module", "module must be es2020, es2022, esnext, preserve or a Node format"];
}

// The value of a property of a JSON object in a configuration file. The last one counts.
function property(node: Node | undefined, name: string): PropertyAssignment | undefined {
  if (node?.kind !== SyntaxKind.ObjectLiteralExpression) return undefined;
  return (node as ObjectLiteralExpression).properties.filter((one): one is PropertyAssignment =>
    one.kind === SyntaxKind.PropertyAssignment && (one.name as StringLiteral).text === name).at(-1);
}

// Whether a configuration file writes the value that the compiler reports for the option.
function writes(node: Node, options: CompilerOptions, option: keyof CompilerOptions): boolean {
  const value = options[option] as boolean | number;
  if (typeof value === "boolean") return node.kind === (value ? SyntaxKind.TrueKeyword : SyntaxKind.FalseKeyword);
  const name = (option === "target" ? ScriptTarget : ModuleKind)[value]!.toLowerCase();
  return node.kind === SyntaxKind.StringLiteral && (node as StringLiteral).text.toLowerCase().replace(/^es6$/, "es2015") === name;
}

// Where the refused value of the option is set: in the configuration file or in one that it extends, where a
// later one overrides an earlier one. Only a certain place counts, so a base that is named by a package or
// with a backslash is not looked for: the compiler's rules for those are not repeated here.
async function optionSpan(
  api: API, snapshot: SourceSnapshot, config: string, options: CompilerOptions, option: keyof CompilerOptions,
): Promise<SourcePosition | null> {
  const files = snapshot.callbacks as unknown as Files;
  const seen = new Set<string>();
  // undefined: neither the file nor a base of it sets the option. null: the place is not certain.
  const look = async (path: string): Promise<SourcePosition | null | undefined> => {
    if (seen.has(path)) return undefined;
    seen.add(path);
    const lease = await api.createSourceFile(path, files.readFile(path)!);
    let bases: (string | undefined)[];
    try {
      const source = lease.sourceFile;
      const root = (source.statements[0] as ExpressionStatement | undefined)?.expression;
      // The compiler reads every such file as JSON, whatever its name is, and takes the options also from an
      // object inside an array. In anything but one object, the search does not find what counts.
      const { length } = source.statements;
      if (length > 1 || (length === 1 && root?.kind !== SyntaxKind.ObjectLiteralExpression)) return null;
      // The compiler joins the options of an object that is written twice.
      const keys = root?.kind === SyntaxKind.ObjectLiteralExpression
        ? (root as ObjectLiteralExpression).properties.map((one) => ((one as PropertyAssignment).name as StringLiteral).text)
        : [];
      if (["compilerOptions", "extends"].some((key) => keys.indexOf(key) !== keys.lastIndexOf(key))) return null;
      const found = property(property(root, "compilerOptions")?.initializer, option);
      if (found) {
        return writes(found.initializer, options, option) ? snapshot.position(path, found.getStart(source), found.end) : null;
      }
      const value = property(root, "extends")?.initializer;
      const listed = value?.kind === SyntaxKind.ArrayLiteralExpression ? (value as ArrayLiteralExpression).elements : value ? [value] : [];
      bases = listed.map((one) => (one.kind === SyntaxKind.StringLiteral ? (one as StringLiteral).text : undefined));
    } finally {
      await lease.dispose();
    }
    for (const name of bases.reverse()) {
      if (name === undefined || name.includes("\\") || !(isAbsolute(name) || /^\.\.?\//.test(name))) return null;
      const base = resolve(dirname(path), name);
      // A question of our own: what is refused on the way says nothing about the project.
      const file = snapshot.own(() => [base, `${base}.json`].find((one) => files.fileExists(one)));
      if (file === undefined) return null;
      const span = await look(file);
      if (span !== undefined) return span;
    }
    return undefined;
  };
  return (await look(config)) ?? null;
}

const DECLARATION = /\.d(\.[^./]+)?\.m?ts$/;

const outside = (root: string, path: string) => relative(root, path).split(sep)[0] === "..";

// The callbacks are typed to also allow sentinel values; the snapshot always gives functions.
interface Files {
  readFile(path: string): string | undefined;
  fileExists(path: string): boolean;
  realpath(path: string): string;
}

type Found = Awaited<ReturnType<Project["program"]["getSemanticDiagnostics"]>>[number];

function diagnostic(snapshot: SourceSnapshot, { fileName, pos, end, code, text }: Found): Diagnostic {
  const message = `TS${code}: ${text}`;
  if (fileName === undefined) return { message, span: null };
  if (!outside(snapshot.root, fileName)) {
    try {
      return { message, span: snapshot.position(fileName, pos, end) };
    } catch (error) {
      // A diagnostic about a whole file or about a file that was not read.
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return { message: `${fileName}: ${message}`, span: null };
}

// Design limit "compiler errors listed for a run", which also holds for the refused paths.
function listed100<T>(found: T[], write: (item: T) => Diagnostic, what: string, total = found.length): Diagnostic[] {
  const listed = found.slice(0, 100).map(write);
  if (total > 100) listed.push({ message: `${total - 100} more ${what}`, span: null });
  return listed;
}

const OPTION_CALLS = ["getConfigFileParsingDiagnostics", "getProgramDiagnostics"] as const;
const SOURCE_CALLS = ["getSyntacticDiagnostics", "getBindDiagnostics", "getSemanticDiagnostics", "getGlobalDiagnostics"] as const;

const MAX_REFERENCES = 1000;

// Opens the project and every project that it references, directly or not.
async function openAll(api: API, snapshot: SourceSnapshot, config: string, projects: Project[]): Promise<void> {
  const files = snapshot.callbacks as unknown as Files;
  const configs = [config];
  // Design limit "Referenced projects", with repetitions.
  let listed = 0;
  for (const next of configs) {
    const read = files.readFile(next);
    snapshot.check();
    const project = read === undefined
      ? undefined
      : (await api.createSnapshot({ openProjects: [next] })).getConfiguredProject(next);
    if (project === undefined) {
      throw new ProjectError("INVALID_PROJECT", `${snapshot.written(relative(snapshot.root, next))} cannot be opened`);
    }
    projects.push(project);
    const references = project.program.getProjectReferences() ?? [];
    listed += references.length;
    if (listed > MAX_REFERENCES) {
      throw new ProjectError("INVALID_PROJECT", `more than ${MAX_REFERENCES} project references`);
    }
    for (const { path } of references) {
      const referenced = files.fileExists(path) ? path : join(path, "tsconfig.json");
      if (!configs.includes(referenced)) configs.push(referenced);
    }
  }
}

interface RefusedOption {
  message: string;
  config: string;
  options: CompilerOptions;
  option: keyof CompilerOptions;
}

// Design "Order of checks": the files' format, the option rules, the compiler's option errors, type errors.
// A refused option is returned, so that the search for its span runs apart from the reason.
async function judge(snapshot: SourceSnapshot, projects: Project[]): Promise<RefusedOption | undefined> {
  const refuse = async (calls: readonly (typeof OPTION_CALLS | typeof SOURCE_CALLS)[number][], reasonCode: ProjectReasonCode) => {
    // Only those that are listed are kept, the rest are counted.
    const found: Found[] = [];
    let total = 0;
    for (const { program } of projects) {
      for (const call of calls) {
        // One at a time: there can be more errors than a call takes arguments.
        for (const error of await program[call]()) {
          if (error.category === DiagnosticCategory.Error && total++ < 100) found.push(error);
        }
      }
    }
    // A file that exists but cannot be read is missing from the program without a diagnostic.
    snapshot.check();
    if (found.length === 0) return;
    const diagnostics = listed100(found, (d) => diagnostic(snapshot, d), "errors", total);
    throw new ProjectError(reasonCode, diagnostics[0]!.message, { diagnostics });
  };
  await refuse(["getConfigFileParsingDiagnostics"], "INVALID_PROJECT");
  for (const project of projects) {
    const options = project.program.getCompilerOptions();
    const problem = optionProblem(options);
    if (problem !== undefined) {
      const [option, why] = problem;
      const config = project.configFileName!;
      return { message: `${relative(snapshot.root, config)}: ${why}`, config, options, option };
    }
  }
  // The compiler reports a content mapper only when it can read a file of it, which the
  // snapshot does not allow for an extension of its own. `raw` holds what "extends" brings too.
  if (projects.some((project) => (project.parsedCommandLine?.raw as { contentMappers?: unknown } | undefined)?.contentMappers !== undefined)) {
    throw new ProjectError("INVALID_PROJECT", "a content mapper is a program that is not run");
  }
  await refuse(["getProgramDiagnostics"], "INVALID_PROJECT");
  await refuse(SOURCE_CALLS, "TYPE_ERROR");
}

// TypeScript's messages that name files and modules. One that also names a member is not listed: a
// member's name can start with "/".
const NAMES_PATHS = new Set([
  1149, 1192, 1259, 1261, 1339, 1340, 1471, 1479, 2209, 2210, 2306, 2307, 2354, 2649, 2664, 2665, 2671, 2688, 2726,
  2727, 2732, 2792, 2834, 2835, 2846, 2875, 2876, 2882, 5010, 5011, 5012, 5055, 5056, 5061, 5062, 5063, 5064, 5065,
  5066, 5083, 5116, 6053, 6054, 6059, 6137, 6142, 6202, 6231, 6263, 6305, 6306, 6307, 6310, 6377, 6504, 7016, 7042,
  18000, 18002, 18003,
]);
// The code of a message, which can have the path of its file in front.
const CODE = /^(?:TS|[^\n]*?: TS)(\d+): /;

// The compiler takes a file URL for a relative path, so it can have a folder in front.
const JOINED = /(?<=^|['"])[^'":\n]*\/(?=file:\/)/gi;
// What comes before the one slash that begins the path: a file URL with any host, or further slashes.
const BEFORE_PATH = /(?<=^|[\s'"[,(])(?:file:(?:\/\/(?!\/)[^\/\s'"]*)?\/*(?=\/)|\/+(?=\/))/gi;

// A receipt is made to be passed on, so no message names the folders above the project: a path
// below one of them is written relative to the project root. The compiler's texts have such paths too.
// A file of the compiler's library, which can be anywhere, is named by its file name. `named`: the
// text names files, so any other absolute path or file URL in it is written relative to the root too.
function unrooted(root: string, library: string, text: string, named: boolean): string {
  // A folder is replaced only where a path begins, so that "./srv" or x/srv stay with the root /srv.
  const at = (folder: string) => new RegExp(`(?<![\\w./-])${folder.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&")}(/|(?![\\w.-]))`, "g");
  if (named) text = text.replace(JOINED, "").replace(BEFORE_PATH, "");
  text = text.replace(at(library), "");
  let up = "";
  for (let folder = root; folder !== dirname(folder); folder = dirname(folder), up += "../") {
    text = text.replace(at(folder), (_, slash: string) => (slash ? up : up.slice(0, -1) || "."));
  }
  // What is left shares no folder with the project. The type of an imported module is printed with
  // its path in every message.
  const top = `${relative(root, "/")}/`;
  text = text.replace(/(?<=import\(")\/(?=[^\s"'/])/g, top);
  return named ? text.replace(/(?<=^|[\s'"[,(])\/(?=[^\s"'/])/g, top) : text;
}

// Any other error is a fault of Viper-TS and stays as it is.
function clean(root: string, library: string, error: unknown): unknown {
  if (!(error instanceof ProjectError)) return error;
  const { reasonCode, message, diagnostics, found, record } = error;
  const written = (text: string) =>
    unrooted(root, library, text, reasonCode === "COMPILER_FAILED" || NAMES_PATHS.has(Number(CODE.exec(text)?.[1])));
  return new ProjectError(reasonCode, written(message), {
    diagnostics: diagnostics.map((d) => ({ ...d, message: written(d.message) })),
    found,
    record,
  });
}

// Design limits: the analysis of a whole run, and how often the compiler's process is looked at.
const ANALYSIS_LIMIT_MS = 10 * 60_000;
const POLL_MS = 1000;
// Design limit "Memory for the compiler" (R-SEC-03).
const COMPILER_MEMORY_BYTES = 4 * 1024 * 1024 * 1024;

// The API client does not show its process. The package is pinned by hash, so its fields are fixed.
interface Client {
  process?: ChildProcess;
  connecting?: Promise<void>;
  connect(): Promise<void>;
  close(): Promise<void>;
}

// Errors that only a fault in a program gives. The API reports its own as a plain Error.
const isFault = (error: unknown) => error instanceof TypeError || error instanceof ReferenceError
  || error instanceof RangeError || error instanceof SyntaxError;

const hasReason = (error: unknown) => error instanceof Error && "reasonCode" in error;

// A compiler that has died during a request never answers it, so each use of the compiler waits
// for its process and for the time limit too. Only the time inside run() counts.
function watch(api: API, limitMs: number, quoted = true, memoryLimitBytes = COMPILER_MEMORY_BYTES) {
  const client = (api as unknown as { client: Client }).client;
  let left = limitMs;
  let failure: ProjectError | undefined;
  // The group that holds the compiler under its memory limit, where the computer allows one.
  let tree: Tree | undefined;
  let outOfMemory = false;
  const release = () => {
    outOfMemory ||= tree?.close().memoryLimitReached === true;
    tree = undefined;
  };
  // The library starts the compiler, so it is taken into the group once it runs.
  async function limit(): Promise<void> {
    if (client.process !== undefined) return;
    // Before the compiler starts: the memory controller can be turned on only while nothing else runs.
    const made = createTree(undefined, memoryLimitBytes);
    if (made.way !== "proc") tree = made;
    await client.connect();
    const { pid } = client.process!;
    if (tree === undefined || pid === undefined) return;
    try {
      made.adopt(pid);
    } catch {
      // Such as a compiler that has ended already, which the work then reports.
    }
  }
  const ended = () => client.process !== undefined && (client.process.exitCode !== null || client.process.signalCode !== null);
  // Kills first: a compiler that is stopped or stuck would not end by itself.
  const stop = async () => {
    // A client that is starting has no process yet.
    await client.connecting?.catch(() => {});
    client.process?.kill("SIGKILL");
    release();
    await client.close().catch(() => {});
  };
  const fail = (why: string) => {
    if (ended()) release();
    failure ??= new ProjectError("COMPILER_FAILED",
      `TypeScript failed: ${outOfMemory ? "the compiler process reached its memory limit" : why}`);
    void stop();
    return failure;
  };
  const unregister = onInterrupt(stop);
  // After a signal the caller gets no answer, because the process is ending.
  const never = () => new Promise<never>(() => {});

  async function run<T>(work: () => Promise<T>): Promise<T> {
    if (isInterrupted()) return never();
    if (failure) throw failure;
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    let poll: NodeJS.Timeout | undefined;
    const stopped = new Promise<never>((_, reject) => {
      const give = (why: string) => void (isInterrupted() || reject(fail(why)));
      timer = setTimeout(() => give("the analysis time limit was reached"), left);
      poll = setInterval(() => ended() && give("the compiler process ended"), POLL_MS);
    });
    try {
      return await Promise.race([limit().then(work), stopped]);
    } catch (error) {
      if (isInterrupted()) return never();
      if (error instanceof SnapshotError) throw new ProjectError(error.reasonCode, error.message);
      // A refusal by the work itself. The compiler lives on after it, so nothing waits for its end.
      if (error instanceof ProjectError || (hasReason(error) && !ended())) throw error;
      // A request can fail before the end of its process is known.
      const child = client.process;
      if (tree && child && !ended()) {
        const waited = new AbortController();
        const { signal } = waited;
        try {
          await Promise.race([once(child, "exit", { signal }), sleep(1000, undefined, { ref: false, signal })]);
        } finally {
          // Removes the listeners and the timer of the one that lost.
          waited.abort();
        }
      }
      // A fault of Viper-TS.
      if (isFault(error) && !ended()) throw error;
      throw fail(ended() ? "the compiler process ended" : quoted ? (error as Error).message : "a request failed");
    } finally {
      clearTimeout(timer);
      clearInterval(poll);
      left -= performance.now() - started;
    }
  }

  const close = async () => {
    unregister();
    await stop();
  };
  return { run, close, left: () => Math.max(0, left) };
}

// The same watch for a client that another step starts, such as the one that parses the clauses:
// COMPILER_FAILED when the compiler dies or the limit passes. The client is closed afterwards.
// An error that carries its own reasonCode passes through. No project root is known here, so
// the compiler's text, which can name any folder, is left out.
export async function watched<T>(api: API, work: () => Promise<T>, limitMs = ANALYSIS_LIMIT_MS): Promise<T> {
  const compiler = watch(api, limitMs, false);
  try {
    return await compiler.run(work);
  } finally {
    await compiler.close();
  }
}

// Nothing when a bundle cannot hold one of the recorded paths: it then has no source.
function record(snapshot: SourceSnapshot, projectFile: string, options?: CompilerOptions): ProjectRecord | undefined {
  const source = snapshot.contents();
  const { projectPath, files } = source;
  if (unsaveablePath(source) !== undefined) return undefined;
  // The folder that source/ stands for.
  const base = resolve(snapshot.root, ...projectPath.split("/").filter((part) => part !== ".").map(() => ".."));
  const relate = (value: unknown): unknown => {
    if (typeof value === "string") return isAbsolute(value) ? relative(base, value) || "." : value;
    if (Array.isArray(value)) return value.map(relate);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, relate(entry)]));
  };
  return {
    source,
    inputs: {
      snapshotDigest: fileListDigest(files),
      ...(options && { effectiveConfigDigest: sha256(stableStringify(relate(options))) }),
      dependencyDigests: files.filter((file) => file.path.split("/").includes("node_modules"))
        .map(({ path, sha256 }) => ({ path, sha256 }))
        .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))),
      projectPath,
      projectFile,
      externalRoots: snapshot.externalRoots(),
    },
  };
}

export async function openProject(options: OpenOptions): Promise<OpenProject> {
  const approved = installedPrograms().typescriptPlatform;
  const library = join(approved, "lib");
  const asked = resolve(options.projectFile);
  let snapshot: SourceSnapshot;
  try {
    snapshot = new SourceSnapshot(dirname(asked), library, options.source, options.externalRoots);
  } catch (error) {
    throw new ProjectError("INVALID_PROJECT", `The project folder cannot be opened: ${(error as NodeJS.ErrnoException).code}`);
  }
  const config = join(snapshot.root, basename(asked));
  if (snapshot.leadsOutside(config)) throw new ProjectError("PATH_NOT_ALLOWED", "The configuration file leads outside its folder");
  if (options.projectCompiler !== "skip") {
    try {
      await checkProjectCompiler(snapshot.root, options.projectCompiler);
    } catch (error) {
      if (error instanceof CompilerError) throw clean(snapshot.root, library, new ProjectError(error.reasonCode, error.message));
      throw error;
    }
  }
  // Before the snapshot shortens a path for a message.
  snapshot.written = (path) => unrooted(snapshot.root, library, path, true);
  const api = new API({
    cwd: snapshot.root,
    fs: snapshot.callbacks,
    tsserverPath: options.compiler ?? join(approved, "lib", "tsc"),
    // The project must not start programs through its configuration.
    runExternalCode: false,
  });
  const compiler = watch(api, options.analysisLimitMs ?? ANALYSIS_LIMIT_MS, true, options.memoryLimitBytes);
  const close = async () => {
    await compiler.close();
    options.source?.missed(snapshot.missingReads());
  };
  const projects: Project[] = [];
  const refused = () => listed100(snapshot.refusedPaths(),
    (path) => ({ message: `Not read: ${shortPath(snapshot.written(relative(snapshot.root, path)))}`, span: null }), "paths were not read");
  const read = () => record(snapshot, basename(config), projects[0]?.program.getCompilerOptions());
  try {
    const refusal = await compiler.run(async () => {
      await openAll(api, snapshot, config, projects);
      const refusal = await judge(snapshot, projects);
      // After the compiler's own errors, which keep their reason.
      if (!refusal) snapshot.checkRefused();
      return refusal;
    });
    if (refusal) {
      const { message, config, options, option } = refusal;
      // The span is only extra information: no failure of the search, not even of the compiler, replaces the reason.
      const span = await compiler.run(() => optionSpan(api, snapshot, config, options, option)).catch(() => null);
      throw new ProjectError("UNSUPPORTED_COMPILER_OPTIONS", message, { diagnostics: [{ message, span }] });
    }
  } catch (error) {
    await close();
    if (!(error instanceof ProjectError)) throw error;
    const found = read();
    throw clean(snapshot.root, library, new ProjectError(error.reasonCode, error.message, {
      diagnostics: [...error.diagnostics, ...refused()],
      ...(found && { record: found }),
    }));
  }
  const main = projects[0]!;
  const files = snapshot.callbacks as unknown as Files;

  // The programs' files are the same for every target, so each real path is asked once.
  const realPaths = new Map<string, string>();
  function realOf(path: string): string {
    let real = realPaths.get(path);
    if (real === undefined) realPaths.set(path, real = files.realpath(path));
    return real;
  }

  // The name under which the main project's program holds the target's file. A file can be held
  // under several names, through links: the target's own, or else the only one with its real path.
  function programName(names: readonly string[], path: string): string | undefined {
    if (names.includes(path)) return path;
    const real = files.realpath(path);
    const same = names.filter((name) => realOf(name) === real);
    if (same.length > 1) {
      const why = `${relative(snapshot.root, path)}: the file is listed under several names, and none is this one`;
      throw new ProjectError("UNSUPPORTED_COMPILER_OPTIONS", why);
    }
    return same[0];
  }

  // The nearest package.json of a folder or of one above it, and what it holds.
  function manifestOf(folder: string): { manifest: string; held: { name?: unknown; type?: unknown } | null } | undefined {
    for (let at = folder; ; at = dirname(at)) {
      const manifest = join(at, "package.json");
      if (files.fileExists(manifest)) {
        try {
          return { manifest, held: JSON.parse(files.readFile(manifest)!) };
        } catch {
          return { manifest, held: { type: "commonjs" } }; // Not JSON, so the format is unknown: refuse.
        }
      }
      if (at === dirname(at)) return undefined;
    }
  }

  // The "type" of the nearest package.json. The compiler reports none for a file that it holds
  // under a name outside node_modules.
  function packageType(path: string): unknown {
    return manifestOf(dirname(path))?.held?.type;
  }

  // A package.json without a name only marks the format of a folder inside a package.
  function packageOf(path: string): { manifest: string; name: string } | undefined {
    let found = manifestOf(dirname(path));
    while (found && typeof found.held?.name !== "string") {
      const folder = dirname(found.manifest);
      found = folder === dirname(folder) ? undefined : manifestOf(dirname(folder));
    }
    snapshot.check();
    return found && { manifest: found.manifest, name: found.held!.name as string };
  }

  // Whether the compiled text has an import or an export, as the compiler reads it. A text that would crash
  // the compiler counts as one without.
  async function hasModuleSyntax(name: string, javascript: string): Promise<boolean> {
    if (crashesCompiler(javascript)) return false;
    const lease = await api.createSourceFile(`${name}.emitted.js`, javascript);
    try {
      return lease.sourceFile.externalModuleIndicator !== undefined;
    } finally {
      await lease.dispose();
    }
  }

  // What the compiler writes for a file, and whether Node runs that as a script. Node loads a .mts file as a
  // module, and a .js file when it imports or exports or its package says so. The compiler also takes a file as
  // a module that imports or exports only types, and then writes neither.
  async function emitted(
    program: Project["program"], name: string, source: SourceFile,
  ): Promise<{ javascript: string | undefined; runsAsScript: boolean }> {
    const { outputFiles } = await program.getJavaScriptEmit([name]);
    snapshot.check();
    const javascript = [...outputFiles].find(([output]) => /\.m?js$/.test(output))?.[1].text;
    const runsAsScript = !name.endsWith(".mts") && !(javascript === undefined
      ? source.externalModuleIndicator !== undefined
      : await hasModuleSyntax(name, javascript)) && packageType(name) !== "module";
    snapshot.check();
    return { javascript, runsAsScript };
  }

  // A type file has no JavaScript of its own, so its name and its package say what stands behind it.
  async function runsAsCommonJs(program: Project["program"], source: SourceFile): Promise<boolean> {
    const name = source.fileName;
    if (/\.c[jt]s$/.test(name)) return true;
    if (/\.(m[jt]s|json)$/.test(name)) return false;
    if (!source.isDeclarationFile) return (await emitted(program, name, source)).runsAsScript;
    const commonJs = packageType(name) !== "module";
    snapshot.check();
    return commonJs;
  }

  // A file that cannot be read is left to the compiler, which then does not have it either.
  function readable(path: string): boolean {
    const text = files.readFile(path);
    return text === undefined || !crashesCompiler(text);
  }

  async function find(file: string, symbol: string): Promise<ProjectTarget> {
    const path = resolve(snapshot.root, file);
    if (outside(snapshot.root, path) || snapshot.leadsOutside(path)) {
      throw new ProjectError("PATH_NOT_ALLOWED", `${file} leads outside the project`);
    }
    const missing = (why: string) => new ProjectError("TARGET_NOT_FOUND", `${file}: ${why}`);
    // These questions are ours, not the compiler's: a refused path ends only this target.
    const programFiles = await main.program.getSourceFileNames();
    const name = snapshot.own(() => programName(programFiles, path));
    if (name === undefined) throw missing("not a file of the project");
    // A referenced project that lists the file compiles it, also when the main project lists it too.
    // The types and the module format can differ between the names of a file, so a referenced
    // project must list it under the name that the main project uses.
    const real = snapshot.own(() => files.realpath(path));
    const listing = projects.slice(1).flatMap((project) => {
      const entries = (project.parsedCommandLine.fileNames as readonly string[])
        .filter((entry) => realOf(entry) === real);
      if (entries.length === 0) return [];
      // The contract's path, listed beside the main project's name: its types can differ, and
      // nobody would notice which were used.
      return [{ project, sameName: entries.includes(name), both: path !== name && entries.includes(path) }];
    });
    const renamed = listing.some(({ sameName }) => !sameName);
    const own = renamed ? main : listing[0]?.project ?? main;
    if (!snapshot.own(() => readable(name))) {
      const why = "the compiler crashes on a long number at the start of the file; put a comment in front of the number";
      throw new ProjectError("UNSUPPORTED_SYNTAX", `${file}: ${why}`);
    }
    const source = (await own.program.getSourceFile(name))!;
    const found = source.statements.filter((statement): statement is FunctionDeclaration =>
      statement.kind === SyntaxKind.FunctionDeclaration && (statement as FunctionDeclaration).name?.text === symbol);
    const node = found[0];
    // A namespace or class of the same name merges with the function: no part stands for the whole.
    // `declare module "name"` and `declare global` add to something else.
    const merged = source.statements.some((statement) => {
      if (statement.kind !== SyntaxKind.ModuleDeclaration && statement.kind !== SyntaxKind.ClassDeclaration) return false;
      const { name } = statement as unknown as { name?: Node & { text: string } };
      if (name?.kind !== SyntaxKind.Identifier || name.text !== symbol) return false;
      // In `declare global` the name is the keyword itself; the API has no flag for it.
      return statement.kind === SyntaxKind.ClassDeclaration
        || /\b(namespace|module)\b/.test(source.text.slice(statement.getStart(source), name.getStart(source)));
    });
    if (node === undefined || found.length > 1 || merged) {
      throw missing(`not exactly one declaration, a function, named ${symbol} at its top level`);
    }
    // Saved under the contract's name too, which the receipt records. The snapshot does not read
    // through a link to a file with another extension; then only the compiler's name has contents.
    const unread = snapshot.own(() => files.readFile(path) === undefined);
    const held = unread ? name : path;
    snapshot.check();
    const contents = snapshot.contents();
    const savedAs = (used: string) => join(contents.projectPath, relative(snapshot.root, used));
    const hashOf = (used: string) => contents.files.find((entry) => entry.path === savedAs(used))?.sha256;
    const sourceSha256 = hashOf(held)!;
    // The proof is of the file under the compiler's name, and the receipt names the contract's. On a disk
    // only a change during the run makes them differ; a saved source can be forged so.
    if (sourceSha256 !== hashOf(name)) {
      options.source?.missed([savedAs(held)]);
      throw new ProjectError("SOURCE_CHANGED", `${file}: the compiler's name of the file has other contents`);
    }
    const position = (of: Node) => snapshot.position(held, of.getStart(source), of.end);
    const span = position(node);
    const refuse = (reasonCode: ProjectReasonCode, why: string) =>
      new ProjectError(reasonCode, `${file}: ${why}`, { found: { sourceSha256, span } });

    // Through a link the contract and the compiler can use names of different kinds. Both count.
    const names = [path, name];
    if (listing.length > 1) {
      throw refuse("UNSUPPORTED_COMPILER_OPTIONS", "several referenced projects list the file, so its types are not certain");
    }
    if (renamed) {
      throw refuse("UNSUPPORTED_COMPILER_OPTIONS", "a referenced project lists the file only under another name");
    }
    if (listing.some(({ both }) => both)) {
      throw refuse("UNSUPPORTED_COMPILER_OPTIONS", "a referenced project lists the file under two names");
    }
    if (names.some((used) => used.endsWith(".cts"))) throw refuse("UNSUPPORTED_COMPILER_OPTIONS", "a .cts file is compiled to CommonJS");
    if (source.isDeclarationFile || names.some((used) => !/\.m?ts$/.test(used) || DECLARATION.test(used))) {
      throw refuse("UNSUPPORTED_SYNTAX", "a target must be in a .ts or .mts file that is not a declaration file");
    }
    if (unread) throw refuse("UNSUPPORTED_SYNTAX", "a link to a file with another extension is not read");
    const { module } = own.program.getCompilerOptions();
    const byPackage = module !== undefined && NODE_MODULES.includes(module) && !name.endsWith(".mts");
    const installed = [...names, real].some((used) => used.split(sep).includes("node_modules"));
    if (byPackage && (await own.program.getSourceFileMetadata(name))?.packageJsonType !== "module") {
      throw refuse("UNSUPPORTED_COMPILER_OPTIONS", 'under this module option the nearest package.json needs "type": "module"');
    }
    // The compiler writes CommonJS for such a file also under esnext and preserve.
    // The compiler reads the package.json next to its own name, which can be another one than that of
    // the real file. Either one refuses.
    // Not as a question of our own: a package.json that is refused looks missing, and the walk goes on.
    if (installed && [name, real].some((used) => packageType(used) === "commonjs")) {
      throw refuse("UNSUPPORTED_COMPILER_OPTIONS", 'a file in node_modules with "type": "commonjs" is compiled to CommonJS');
    }
    const { target } = own.program.getCompilerOptions();
    const printsSeparatedLiterals = (target ?? 0) < ScriptTarget.ES2021;
    const { javascript, runsAsScript } = await emitted(own.program, name, source);
    return {
      symbol, relativePath: file, node, checker: own.checker, sourceSha256, span, position, readable, printsSeparatedLiterals,
      runsAsScript,
      packageOf,
      runsAsCommonJs: (used) => runsAsCommonJs(own.program, used),
      ...(javascript === undefined ? {} : { javascript }),
    };
  }

  const run = <T>(work: () => Promise<T>) => compiler.run(work).catch((error) => {
    throw clean(snapshot.root, library, error);
  });

  return {
    snapshot,
    target: (file, symbol) => run(() => find(file, symbol)),
    callee: async () => {
      throw new TypeError("loops and calls are not built yet");
    },
    modulesOf: async () => {
      throw new TypeError("loops and calls are not built yet");
    },
    diagnostics: refused,
    analyze: run,
    analysisLeftMs: compiler.left,
    record: read,
    close,
  };
}
