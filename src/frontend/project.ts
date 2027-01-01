// Opens a project with the approved compiler and finds its targets (design "Scope" and "Compiler options and errors").
import { readdirSync, readFileSync } from "node:fs";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import type { ChildProcess } from "node:child_process";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { API, DiagnosticCategory, JsxEmit, ModuleKind, ScriptTarget, SymbolFlags, type Checker, type CompilerOptions, type Project, type Symbol } from "typescript/async";
import {
  NodeFlags, SyntaxKind, type ArrayLiteralExpression, type ExportAssignment, type ExportDeclaration, type ExpressionStatement, type FunctionDeclaration,
  type Identifier, type ImportDeclaration, type MetaProperty, type NamedExports, type NamedImports, type NamespaceExport, type Node,
  type CallExpression, type ExternalModuleReference, type ObjectLiteralExpression, type PropertyAssignment, type ShorthandPropertyAssignment, type SourceFile, type StringLiteral,
  type VariableDeclaration, type VariableStatement,
} from "typescript/ast";
import type { Diagnostic, Receipt, SourcePosition } from "../evidence/receipt.ts";
import type { SnapshotContents } from "../evidence/bundle.ts";
import type { ReplayModules } from "../evidence/container.ts";
import { constantStatement, holdsObject, literalOf, statementOfClosed, type ConstantUse } from "./constants.ts";
import { declaratorOf, functionValue, isValue, nameOf, type FunctionNode } from "./functions.ts";
import type { CalleeName } from "./calls.ts";
import { fileListDigest, sha256 } from "../hash.ts";
import { stableStringify } from "../json.ts";
import { isInterrupted, onInterrupt } from "../process.ts";
import { installedPrograms, type Pin } from "../toolchain.ts";
import { checkProjectCompiler, CompilerError } from "./compiler.ts";
import { refusal } from "../terminal.ts";
import { clientOptions, type CompilerStart } from "../confine.ts";
import { crashesCompiler, hidingDirectiveInSource } from "./precheck.ts";
import { replacements, exportsValue } from "./replaced.ts";
import { count, declaredNames, due, globalTypes, mathChangeIn, turn, type Intrinsic } from "./math.ts";
import { createTree, procIsOwn, type Tree } from "../cgroup.ts";
import { kernelPath, shortPath, SnapshotError, SourceSnapshot, unsaveablePath, type SavedSource } from "./snapshot.ts";
import { moduleEscapes } from "./escapes.ts";
import { foreignCode } from "./foreign.ts";
import type { Accepted } from "./allowed.ts";
import { liedParameters } from "./lies.ts";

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
  node: FunctionNode;
  // Valid until close(). Every use belongs inside OpenProject.analyze().
  checker: Checker;
  sourceSha256: string;
  // The function, from its first keyword to its closing brace.
  span: SourcePosition;
  // The position of any node of the function's file, without the trivia before it.
  position(node: Node): SourcePosition;
  // The compiled JavaScript of the file. Left out when the compiler writes none.
  javascript?: string;
  // Whether the file exports a value, and not only a type, under the name. Not inside analyze().
  exportsValue(name: string): Promise<boolean>;
  // Node runs the compiled file as a script, not as a module: see replaced.ts.
  runsAsScript: boolean;
  // The nearest package.json that gives its package a name. Inside analyze().
  packageOf(path: string): { manifest: string; name: string } | undefined;
  // Whether Node takes a file of the program, or what a type file stands for, as CommonJS. Inside analyze().
  runsAsCommonJs(source: SourceFile): Promise<boolean>;
  // False for a file of the program that would crash the compiler if it were asked for. Call inside analyze().
  readable(path: string): boolean;
  // Whether a file of the program is a library file of the compiler. Inside analyze().
  isLibrary(path: string): Promise<boolean>;
  // The first place in the TypeScript sources of the project that can change `Math`. Inside analyze().
  changeOf(name: Intrinsic, places?: Set<string>): Promise<{ file: string; line: number; blocked?: string } | undefined>;
  // By the position of its name, each identifier of the function that names a variable of the own file: the
  // constant, or why it is none. Inside analyze().
  constants(functionValues?: boolean): Promise<ReadonlyMap<number, ConstantUse>>;
  // What each of the names means for a clause at `at`, a node of the function's file, when it is a variable of a
  // module: the constant, or why it is none. Inside analyze().
  constantsNamed(names: readonly string[], at: Node, functionValues?: boolean): Promise<ReadonlyMap<string, ConstantUse>>;
  /** Those of the names that a variable or a function has at this node. */
  valuesNamed(names: readonly string[], at: Node): Promise<string[]>;
  /**
   * Why a file of an import cycle can call a function of one of these files before the file of a constant has
   * run (design "Value at the time of the call"), or nothing.
   */
  calledEarly(files: readonly string[], functionValues?: boolean): Promise<string | undefined>;
  /** The files that the searches for replaced built-ins and for early calls read, by path, with their hashes. */
  searchedFiles(searches: { builtins: boolean; calls: boolean }): Promise<{ path: string; sha256: string }[]>;
  // The names of the packages that the files of the program load, sorted, and whether a file loads something in a way
  // that is not read, which can be another package.
  packagesUsed(): Promise<{ names: string[]; unread: boolean }>;
  // Where an import of one of the modules `read` can be replaced through require().
  importWrite(read: readonly string[], places?: Set<string>): Promise<{ file: string; line: number; blocked?: string } | undefined>;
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
  modulesOf(target: ProjectTarget, functionValues?: boolean): Promise<ReplayModules | { reason: string }>;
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
  // How the compiler is started (R-SEC-03).
  start: CompilerStart;
  // The limits on what the compiler writes and on its threads. Only tests pass others.
  outputLimitBytes?: number;
  threadLimit?: number;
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

// What is wrong with the kind or the module format of a file that is compiled for a proof, or nothing: for the
// file of a target, and for every file between a call and the function that it runs. `names` are those under
// which the file was asked for, `name` among them is the compiler's, and `real` is the real path. `unread`:
// it is a link to a file with another extension.
async function formatProblem(
  own: Project, source: SourceFile, name: string, names: readonly string[], real: string,
  packageType: (path: string) => unknown, unread = false,
): Promise<{ reasonCode: "UNSUPPORTED_COMPILER_OPTIONS" | "UNSUPPORTED_SYNTAX"; why: string } | undefined> {
  const options = (why: string) => ({ reasonCode: "UNSUPPORTED_COMPILER_OPTIONS" as const, why });
  const syntax = (why: string) => ({ reasonCode: "UNSUPPORTED_SYNTAX" as const, why });
  if (names.some((used) => used.endsWith(".cts"))) return options("a .cts file is compiled to CommonJS");
  if (source.isDeclarationFile || names.some((used) => !/\.m?ts$/.test(used) || DECLARATION.test(used))) {
    return syntax("a target must be in a .ts or .mts file that is not a declaration file");
  }
  if (unread) return syntax("a link to a file with another extension is not read");
  const { module } = own.program.getCompilerOptions();
  const byPackage = module !== undefined && NODE_MODULES.includes(module) && !name.endsWith(".mts");
  if (byPackage && (await own.program.getSourceFileMetadata(name))?.packageJsonType !== "module") {
    return options('under this module option the nearest package.json needs "type": "module"');
  }
  // The compiler writes CommonJS for such a file also under esnext and preserve.
  // The compiler reads the package.json next to its own name, which can be another one than that of
  // the real file. Either one refuses.
  // Not as a question of our own: a package.json that is refused looks missing, and the walk goes on.
  if ([...names, real].some(installed) && [name, real].some((used) => packageType(used) === "commonjs")) {
    return options('a file in node_modules with "type": "commonjs" is compiled to CommonJS');
  }
}

const installed = (path: string) => path.split(sep).includes("node_modules");

// The path of the JavaScript that a project writes for a source file, or nothing for a file that has none.
// `config` is the project's configuration file: without "rootDir" its folder is the root of the sources.
function outputOf({ outDir, rootDir, jsx }: CompilerOptions, config: string, source: string): string | undefined {
  const found = /\.(?:([mc]?)[jt]s|([jt]sx)|(json))$/.exec(source);
  if (!found || /\.d(\.[^./]+)?\.[mc]?ts$/.test(source)) return undefined;
  const [, kind, tsx, json] = found;
  const extension = json ? ".json" : tsx ? (jsx === JsxEmit.Preserve ? ".jsx" : ".js") : `.${kind}js`;
  const moved = outDir === undefined ? source : join(outDir, relative(rootDir ?? dirname(config), source));
  return moved.slice(0, moved.lastIndexOf(".")) + extension;
}

// Two names that a file system without case, or one that reads both forms of an accent as one, takes for one.
const folded = (path: string) => path.normalize("NFC").toUpperCase().toLowerCase();

// A comment that hides errors: the directive stands behind the start of a comment or of a line, with only
// slashes, stars and blanks before it. The compiler takes no other place for one. Each directive is looked
// at from its own place backwards, so the time grows with the length of the text: one expression for all of
// this takes quadratic time on blank lines.
export function hidingDirective(text: string): string | undefined {
  for (const hit of text.matchAll(/@ts-(ignore|expect-error|nocheck)/gi)) {
    // No directive has a character of this kind, so no two walks cross.
    let start = hit.index;
    while (start > 0 && /[\s/*]/.test(text[start - 1]!)) start -= 1;
    if (start === 0 || /[\n\r\u2028\u2029]|\/[/*]/.test(text.slice(start, hit.index))) return hit[1];
  }
  return undefined;
}

// M4 design "Which function a name means": how many imports and re-exports lead from a name to its function.
const MAX_STEPS = 100;
// M4 design "Replay across files".
const MAX_REPLAY_FILES = 100;
// The limit of replay.ts on the file of a target holds for every file that replay loads.
const MAX_REPLAY_FILE_LENGTH = 1024 * 1024;

interface Emitted {
  javascript: string | undefined;
  // The path that the compiler names for the JavaScript.
  output: string | undefined;
  runsAsScript: boolean;
}

// One import or re-export that a name goes through.
interface Hop {
  statement: ImportDeclaration | ExportDeclaration;
  // The name that is asked for in the file behind it.
  imported: string;
  typeOnly: boolean;
}
// What stands behind a name in one file.
type Behind = { declaration: FunctionDeclaration | VariableDeclaration } | { hop: Hop } | { problem: string };

// The entry of a map that holds lists, made on first use.
function listed<T>(map: Map<string, T[]>, key: string): T[] {
  let found = map.get(key);
  if (!found) map.set(key, found = []);
  return found;
}

// What a file binds and exports, by name. Read once for each file: a run asks for many names of one file.
interface Index {
  functions: Map<string, FunctionDeclaration[]>;
  variables: Map<string, VariableDeclaration[]>;
  // The named and default imports that bring a name in.
  imports: Map<string, Hop[]>;
  exports: Map<string, (() => Behind)[]>;
  star: boolean;
}

const indexes = new WeakMap<SourceFile, Index>();

function indexOf(file: SourceFile): Index {
  let index = indexes.get(file);
  if (index) return index;
  const found: Index = { functions: new Map(), variables: new Map(), imports: new Map(), exports: new Map(), star: false };
  for (const node of file.statements) {
    if (node.kind === SyntaxKind.ImportDeclaration) {
      const statement = node as ImportDeclaration;
      const { importClause } = statement;
      if (importClause?.name) {
        listed(found.imports, importClause.name.text).push(
          { statement, imported: "default", typeOnly: importClause.phaseModifier !== undefined });
      }
      const bindings = importClause?.namedBindings;
      if (bindings?.kind !== SyntaxKind.NamedImports) continue;
      for (const element of (bindings as NamedImports).elements) {
        listed(found.imports, element.name.text).push({
          statement, imported: (element.propertyName ?? element.name).text,
          typeOnly: element.isTypeOnly || importClause!.phaseModifier !== undefined,
        });
      }
      continue;
    }
    if (node.kind === SyntaxKind.ExportDeclaration) {
      const statement = node as ExportDeclaration;
      const { exportClause } = statement;
      if (!exportClause) found.star = true;
      else if (exportClause.kind === SyntaxKind.NamespaceExport) {
        listed(found.exports, (exportClause as NamespaceExport).name.text).push(() => ({ problem: "it is exported as a namespace" }));
      } else {
        for (const element of (exportClause as NamedExports).elements) {
          const own = (element.propertyName ?? element.name).text;
          const typeOnly = element.isTypeOnly || statement.isTypeOnly;
          listed(found.exports, element.name.text).push(() => {
            if (statement.moduleSpecifier) return { hop: { statement, imported: own, typeOnly } };
            return typeOnly ? { problem: "only its type is exported" } : boundIn(file, own);
          });
        }
      }
      continue;
    }
    // `export default x;` hands on a value, not a declaration.
    if (node.kind === SyntaxKind.ExportAssignment && !(node as ExportAssignment).isExportEquals) {
      listed(found.exports, "default").push(() => ({ problem: "it is a default export of an expression" }));
      continue;
    }
    const { name } = node as { name?: Node & { text?: string } };
    if (node.kind === SyntaxKind.FunctionDeclaration && name?.text !== undefined) {
      listed(found.functions, name.text).push(node as FunctionDeclaration);
    }
    if (node.kind === SyntaxKind.VariableStatement) {
      for (const one of (node as VariableStatement).declarationList.declarations) {
        if (one.name.kind === SyntaxKind.Identifier) listed(found.variables, (one.name as Identifier).text).push(one);
      }
    }
    const flags = (node as FunctionDeclaration).modifiers?.map((modifier) => modifier.kind) ?? [];
    if (!flags.includes(SyntaxKind.ExportKeyword)) continue;
    // A type and a value can have one name.
    if (node.kind === SyntaxKind.InterfaceDeclaration || node.kind === SyntaxKind.TypeAliasDeclaration) continue;
    const declared = node.kind === SyntaxKind.VariableStatement
      ? (node as VariableStatement).declarationList.declarations.map((one) => (one.name as Identifier).text)
      : [name?.text];
    for (const one of new Set(flags.includes(SyntaxKind.DefaultKeyword) ? ["default"] : declared)) {
      if (one === undefined) continue;
      listed(found.exports, one).push(() => node.kind === SyntaxKind.FunctionDeclaration
        ? { declaration: node as FunctionDeclaration }
        : node.kind === SyntaxKind.VariableStatement ? boundIn(file, one) : { problem: "it is not a function declaration" });
    }
  }
  indexes.set(file, index = found);
  return index;
}

// The name as the file itself binds it: one function declaration or one named import.
function boundIn(file: SourceFile, name: string): Behind {
  const index = indexOf(file);
  const declared = [...index.functions.get(name) ?? [], ...index.variables.get(name) ?? []];
  const imports = index.imports.get(name) ?? [];
  if (declared.length + imports.length !== 1) {
    return { problem: declared.length > 1 ? "it has several declarations" : "it is not one function declaration or one import" };
  }
  return declared.length === 1 ? { declaration: declared[0]! } : { hop: imports[0]! };
}

// The one export of `name` in the file of a re-export or of the function.
function exportedBy(file: SourceFile, name: string): Behind {
  const index = indexOf(file);
  const found = index.exports.get(name) ?? [];
  if (found.length === 1) return found[0]!();
  return { problem: found.length > 1 ? "a file exports it more than once"
    : index.star ? "it comes through export *" : "a file on the way does not export it by this name" };
}

const specifierOf = (statement: ImportDeclaration | ExportDeclaration) => (statement.moduleSpecifier as StringLiteral).text;

// The specifiers that a path, a URL or an "imports" entry of package.json takes, and no name of a package.
const NO_PACKAGE_NAME = /^(\.\.?(\/|$)|\/|#|[a-z][a-z0-9+.-]*:)/i;

// The characters of a specifier that is read. A specifier of `import` is a URL to Node, which decodes `%xx` and cuts
// at `?` and `#`: with any other character it can name another file than its text says.
const PLAIN = /^[A-Za-z0-9_./@-]+$/;

// The modules of Node by their exact names, which are no packages; `events/` and `events/sub.js` are.
const OF_NODE = new Set(("assert assert/strict async_hooks buffer child_process cluster console constants crypto dgram "
  + "diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https inspector inspector/promises module "
  + "net os path path/posix path/win32 perf_hooks process punycode querystring readline readline/promises repl stream "
  + "stream/consumers stream/promises stream/web string_decoder sys timers timers/promises tls trace_events tty url util "
  + "util/types v8 vm wasi worker_threads zlib").split(" "));
// The members that load, of whatever object they are read.
const LOADER_MEMBERS = new Set(["require", "createRequire", "getBuiltinModule", "mainModule", "_load"]);
// What of the module object gives no way to load.
const MODULE_DATA = new Set(["exports", "id", "filename", "path", "paths", "loaded"]);
// The operators that ask a value and pass nothing of it on.
const ASKING = new Set([SyntaxKind.EqualsEqualsToken, SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken, SyntaxKind.ExclamationEqualsEqualsToken]);
const WITH_ARGUMENTS = new Set([SyntaxKind.FunctionDeclaration, SyntaxKind.FunctionExpression, SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor, SyntaxKind.GetAccessor, SyntaxKind.SetAccessor]);

// Node reads a name with a scheme as a URL, after it has dropped tabs and line ends and what is before the name in
// blanks and control characters. What such a URL loads, the ending does not say: `data:` holds the code itself.
// `node:` names a module of Node.
const asUrl = (specifier: string) => specifier.replace(/[\t\n\r]/g, "").replace(/^[\u0000- ]+/, "");
const HAS_SCHEME = /^(?!node:)[a-z][a-z0-9+.-]*:/i;

// Patterns of `paths` or of `declare module`, each with at most one `*`: those without one are looked up.
function patternsOf(patterns: Iterable<string>): { exact: Set<string>; around: [before: string, after: string][] } {
  const exact = new Set<string>();
  const around: [string, string][] = [];
  for (const pattern of patterns) {
    const [before, after] = pattern.split("*") as [string, string?];
    if (after === undefined) exact.add(pattern);
    else around.push([before, after]);
  }
  return { exact, around };
}

// Whether one of the patterns fits the text. The project sets both numbers, so the event loop gets its turns.
async function fitsOne({ exact, around }: ReturnType<typeof patternsOf>, text: string): Promise<boolean> {
  if (exact.has(text)) return true;
  for (const [before, after] of around) {
    if (due()) await turn();
    count();
    if (text.length >= before.length + after.length && text.startsWith(before) && text.endsWith(after)) return true;
  }
  return false;
}

// What an import can name that loads no code.
const ASSET = /\.(json|css|s[ac]ss|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|mp3|mp4|webm|ogg|wav|html|txt|md)$/;

// Each string in double quotes that follows `require(` in the text, and whether `)` follows it. Read by hand:
// an expression takes a step of its stack for each escape, and a string can have millions.
export function requiredStrings(javascript: string): { literal: string; closed: boolean }[] {
  const found: { literal: string; closed: boolean }[] = [];
  const call = 'require("';
  // A string ends at the first `"` after `(`, as no backslash stands before it. So the next call that can begin a
  // string has its quote at that end or behind it, and each place of the text is read once.
  for (let at = javascript.indexOf(call), end = 0; at >= 0; at = javascript.indexOf(call, Math.max(at + 1, end - call.length + 1))) {
    const start = at + call.length - 1;
    end = start + 1;
    while (end < javascript.length && javascript[end] !== '"' && javascript[end] !== "\n") end += javascript[end] === "\\" ? 2 : 1;
    if (javascript[end] === '"') found.push({ literal: javascript.slice(start, end + 1), closed: javascript[end + 1] === ")" });
  }
  return found;
}

// Whether one of the texts, which are sorted, starts with `prefix`.
function someStartsWith(sorted: readonly string[], prefix: string): boolean {
  let low = 0;
  for (let high = sorted.length; low < high;) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! < prefix) low = middle + 1;
    else high = middle;
  }
  return sorted[low]?.startsWith(prefix) === true;
}

// The specifiers that loading the file can follow: of imports and re-exports that are not for types only, and
// of require().
function loadedSpecifiers(source: SourceFile): StringLiteral[] {
  const found: StringLiteral[] = [];
  for (const statement of source.statements) {
    if (statement.kind === SyntaxKind.ImportDeclaration) {
      const { importClause, moduleSpecifier } = statement as ImportDeclaration;
      if (importClause?.phaseModifier !== SyntaxKind.TypeKeyword) found.push(moduleSpecifier as StringLiteral);
    } else if (statement.kind === SyntaxKind.ExportDeclaration) {
      const { isTypeOnly, moduleSpecifier } = statement as ExportDeclaration;
      if (!isTypeOnly && moduleSpecifier) found.push(moduleSpecifier as StringLiteral);
    }
  }
  if (source.text.includes("require")) {
    some(source, (node) => {
      if (node.kind === SyntaxKind.ExternalModuleReference) {
        const { expression } = node as ExternalModuleReference;
        if (expression.kind === SyntaxKind.StringLiteral) found.push(expression as StringLiteral);
      } else if (node.kind === SyntaxKind.CallExpression) {
        const { expression, arguments: [first] } = node as CallExpression;
        if (expression.kind === SyntaxKind.Identifier && (expression as Identifier).text === "require" &&
          first?.kind === SyntaxKind.StringLiteral) found.push(first as StringLiteral);
      }
      return false;
    });
  }
  return found;
}

// The import cycles among the files: each set of two or more that load one another (Tarjan, without recursion).
function cycles(names: readonly string[], loads: (name: string) => readonly string[]): string[][] {
  const order = new Map<string, number>();
  const lowest = new Map<string, number>();
  const stack: string[] = [];
  const open = new Set<string>();
  const found: string[][] = [];
  for (const root of names) {
    if (order.has(root)) continue;
    const todo: { name: string; next: readonly string[]; at: number }[] = [];
    const enter = (name: string) => {
      order.set(name, order.size);
      lowest.set(name, order.get(name)!);
      stack.push(name);
      open.add(name);
      todo.push({ name, next: loads(name), at: 0 });
    };
    enter(root);
    while (todo.length > 0) {
      const top = todo.at(-1)!;
      const to = top.next[top.at++];
      if (to !== undefined) {
        if (!order.has(to)) enter(to);
        else if (open.has(to)) lowest.set(top.name, Math.min(lowest.get(top.name)!, order.get(to)!));
        continue;
      }
      todo.pop();
      const caller = todo.at(-1);
      if (caller) lowest.set(caller.name, Math.min(lowest.get(caller.name)!, lowest.get(top.name)!));
      if (lowest.get(top.name) !== order.get(top.name)) continue;
      const cycle = stack.splice(stack.lastIndexOf(top.name));
      for (const name of cycle) open.delete(name);
      if (cycle.length > 1) found.push(cycle);
    }
  }
  return found;
}

// Whether the text has an `import` or `export` declaration at its top level.
const isModule = (file: SourceFile) => file.statements.some((statement) =>
  statement.kind === SyntaxKind.ImportDeclaration || statement.kind === SyntaxKind.ExportDeclaration ||
  statement.kind === SyntaxKind.ExportAssignment ||
  (statement as FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === SyntaxKind.ExportKeyword));

// Every node of the tree. Without recursion, as expressions nest freely.
function some(root: Node, found: (node: Node) => boolean): boolean {
  const todo: Node[] = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (found(node)) return true;
    node.forEachChild((child) => { todo.push(child); });
  }
  return false;
}

// Each file is searched once. A name in any place counts: `eval` can replace a function of its file.
const evalIn = new WeakMap<SourceFile, boolean>();
function namesEval(file: SourceFile): boolean {
  let found = evalIn.get(file);
  if (found === undefined) {
    evalIn.set(file, found = some(file, (node) => node.kind === SyntaxKind.Identifier && (node as Identifier).text === "eval"));
  }
  return found;
}

// A statement that replay can load: one that runs nothing, or an import or re-export of names.
function replayable(statement: Node, functionValues: boolean): boolean {
  switch (statement.kind) {
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.TypeAliasDeclaration:
    case SyntaxKind.InterfaceDeclaration:
      return true;
    case SyntaxKind.VariableStatement:
      return constantStatement(statement, functionValues);
    case SyntaxKind.ImportDeclaration: {
      const { importClause, attributes } = statement as ImportDeclaration;
      if (importClause?.phaseModifier === SyntaxKind.TypeKeyword) return true;
      return !attributes && importClause !== undefined && importClause.phaseModifier === undefined &&
        (importClause.name ? functionValues && importClause.namedBindings?.kind !== SyntaxKind.NamespaceImport
          : importClause.namedBindings?.kind === SyntaxKind.NamedImports);
    }
    case SyntaxKind.ExportDeclaration: {
      const { moduleSpecifier, exportClause, isTypeOnly, attributes } = statement as ExportDeclaration;
      return isTypeOnly || moduleSpecifier === undefined || (!attributes && exportClause?.kind === SyntaxKind.NamedExports);
    }
    default:
      return false;
  }
}

// `import()` and `import.meta`.
const usesImport = (statement: Node) => statement.kind !== SyntaxKind.ImportDeclaration && some(statement, (node) =>
  node.kind === SyntaxKind.ImportKeyword ||
  (node.kind === SyntaxKind.MetaProperty && (node as MetaProperty).keywordToken === SyntaxKind.ImportKeyword));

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
// Far more than the compiler makes. Each thread holds memory of the kernel.
const COMPILER_THREADS = 4096;
// How often its memory and threads are looked at. A compiler takes some hundred megabytes in that time.
const INSPECT_MS = 100;
// How long /proc may not show the memory of a running compiler. A compiler that is ending shows none for a
// moment before it is a zombie; the next look then ends one that stays so.
const UNSEEN_MS = INSPECT_MS / 2;

// The fields of a status file of /proc that the watch needs.
const statusField = (status: string, name: string) => {
  const value = new RegExp(`^${name}:\\s*(\\d+)`, "m").exec(status)?.[1];
  return value === undefined ? undefined : Number(value);
};

// The kernel's mark of a thread that has begun to exit (PF_EXITING in include/linux/sched.h).
const PF_EXITING = 0x4;
const SIGKILL_PENDING = 1n << 8n;

// Whether a thread is ending: it has begun to exit, has ended, or has a SIGKILL that it has not taken yet, as the
// other threads of an exiting process do. One that has gone since it was listed has ended.
function threadEnding(pid: number, task: string): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/task/${task}/stat`, "utf8");
    // The state follows the name, which is in parentheses and can hold any character. The flags are 6 fields on.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (/[ZX]/.test(fields[0]!) || (Number(fields[6]) & PF_EXITING) !== 0) return true;
    const pending = /^SigPnd:\s*([0-9a-f]+)$/m.exec(readFileSync(`/proc/${pid}/task/${task}/status`, "utf8"))?.[1];
    return pending !== undefined && (BigInt(`0x${pending}`) & SIGKILL_PENDING) !== 0n;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ESRCH";
  }
}

// Whether every thread of a process is ending. Such a process shows no memory on its way to the end, however long
// that takes on a loaded computer. No, where the threads cannot be listed, or the list has none.
function ending(pid: number): boolean {
  try {
    const tasks = readdirSync(`/proc/${pid}/task`);
    return tasks.length > 0 && tasks.every((task) => threadEnding(pid, task));
  } catch {
    return false;
  }
}

// Each call looks at a compiler once: its memory and threads, or nothing once it has ended. `unseen` says why
// its memory has not been seen for UNSEEN_MS while it runs, such as after its main thread has ended.
export function compilerView(pid: number) {
  let since: number | undefined;
  return (): { bytes?: number; threads?: number; unseen?: string } => {
    let threads: number | undefined;
    let why: string;
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const resident = statusField(status, "VmRSS");
      const swapped = statusField(status, "VmSwap");
      threads = statusField(status, "Threads");
      if (resident !== undefined && swapped !== undefined && threads !== undefined) {
        since = undefined;
        return { bytes: (resident + swapped) * 1024, threads };
      }
      // A zombie with one thread has ended. With others, only its main thread has.
      const zombie = /^State:\s*[ZX]/m.test(status);
      if (zombie && threads === 1) return {};
      why = zombie ? "its main thread has ended and others run" : "the proc file system does not show its memory";
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // Ended and reaped.
      if (code === "ENOENT" || code === "ESRCH") return {};
      why = `its status in the proc file system cannot be read (${code})`;
    }
    if (ending(pid)) {
      since = undefined;
      return { threads };
    }
    since ??= performance.now();
    return performance.now() - since < UNSEEN_MS ? { threads } : { threads, unseen: why };
  };
}

// Why this computer does not show the memory of a process, or nothing where it does.
function memoryHidden(): string | undefined {
  if (!procIsOwn()) return "the proc file system cannot be read, or shows another PID namespace";
  const status = readFileSync("/proc/self/status", "utf8");
  return ["VmRSS", "VmSwap", "Threads"].some((name) => statusField(status, name) === undefined)
    ? "the proc file system does not show the memory of a process" : undefined;
}
// Design limit "Output of the compiler": the client sets none of its own.
const COMPILER_OUTPUT_BYTES = 1024 * 1024 * 1024;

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

const ENDED = "the compiler process ended";

// A compiler that has died during a request never answers it, so each use of the compiler waits
// for its process and for the time limit too. Only the time inside run() counts.
function watch(
  api: API, limitMs: number, quoted = true, memoryLimitBytes = COMPILER_MEMORY_BYTES, outputLimitBytes = COMPILER_OUTPUT_BYTES,
  threadLimit = COMPILER_THREADS, started?: CompilerStart["started"],
) {
  const client = (api as unknown as { client: Client }).client;
  let left = limitMs;
  let failure: ProjectError | undefined;
  // The group that holds the compiler under its memory limit, where the computer allows one.
  let tree: Tree | undefined;
  let outOfMemory = false;
  let tooManyThreads = false;
  let watching: NodeJS.Timeout | undefined;
  // Whether the kernel keeps the compiler to memoryLimitBytes. Then the watch of its memory is not needed.
  let held = false;
  let unwatched: string | undefined;
  let written = 0;
  // Ends the compiler at the output limit.
  const count = (data: Buffer) => {
    written += data.length;
    if (written > outputLimitBytes) client.process?.kill("SIGKILL");
  };
  // Where no cgroup holds the compiler, no limit of the kernel keeps it to memoryLimitBytes: the one on its data
  // lets memory that is mapped over a reservation pass, which is how the compiler takes its own.
  const inspect = (view: ReturnType<typeof compilerView>) => {
    const { bytes = 0, threads = 0, unseen } = view();
    const over = !held && bytes > memoryLimitBytes;
    const many = threads > threadLimit;
    outOfMemory ||= over;
    tooManyThreads ||= many;
    if (!held) unwatched ??= unseen;
    if (over || many || unwatched !== undefined) client.process?.kill("SIGKILL");
  };
  const release = () => {
    clearInterval(watching);
    outOfMemory ||= tree?.close().memoryLimitReached === true;
    tree = undefined;
  };
  // The library starts the compiler, so it is taken into the group once it runs.
  async function limit(): Promise<void> {
    if (client.process !== undefined) return;
    // Before the compiler starts: the memory controller can be turned on only while nothing else runs.
    let made: Tree | undefined;
    let hidden: string | undefined;
    try {
      hidden = memoryHidden();
      made = createTree(undefined, memoryLimitBytes);
    } catch (error) {
      hidden ??= (error as Error).message;
    }
    // Without the limit of a cgroup, the watch is all that bounds the memory: no compiler runs without it.
    if (hidden !== undefined && !made?.memory) {
      made?.close();
      throw new ProjectError("COMPILER_FAILED", `TypeScript failed: the compiler process was not started: ${hidden}, ` +
        "and no cgroup with a memory limit can be made");
    }
    if (made !== undefined && made.way !== "proc") tree = made;
    await client.connect();
    // The library builds the arguments and keeps them only here.
    started?.(client.process!.spawnargs.slice(1));
    client.process!.stdout!.on("data", count);
    const { pid } = client.process!;
    if (pid === undefined) return;
    // Where /proc shows the IDs of another PID namespace, it would show another process.
    if (hidden === undefined) watching = setInterval(inspect, INSPECT_MS, compilerView(pid)).unref();
    if (tree === undefined) return;
    try {
      tree.adopt(pid);
      held = tree.memory;
    } catch {
      // Such as a compiler that has ended already, which the work then reports.
    }
  }
  const ended = () => client.process !== undefined && (client.process.exitCode !== null || client.process.signalCode !== null);
  // How the compiler ended, where that is known: its exit code, or the signal that ended it. What it wrote on its
  // standard error went to the one of this process.
  const how = () => {
    const { exitCode, signalCode } = client.process ?? {};
    return signalCode ? ` (signal ${signalCode})` : typeof exitCode === "number" ? ` (exit code ${exitCode})` : "";
  };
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
      `TypeScript failed: ${outOfMemory ? "the compiler process reached its memory limit"
        : unwatched !== undefined ? `the memory limit of the compiler process cannot be kept: ${unwatched}`
        : tooManyThreads ? `the compiler process made more than ${threadLimit} threads`
        : written > outputLimitBytes ? `the compiler wrote more than ${outputLimitBytes} bytes`
        : why === ENDED ? `${why}${how()}` : why}`);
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
      poll = setInterval(() => ended() && give(ENDED), POLL_MS);
    });
    try {
      return await Promise.race([limit().then(work), stopped]);
    } catch (error) {
      if (isInterrupted()) return never();
      if (error instanceof SnapshotError) throw new ProjectError(error.reasonCode, error.message);
      // A refusal by the work itself. The compiler lives on after it, so nothing waits for its end.
      if (error instanceof ProjectError || (hasReason(error) && !ended())) throw error;
      // A request can fail before the end of its process is known. A compiler that is ending has closed its
      // pipes: its end is certain, and is waited for however long it takes, as far as the time limit. One in a
      // group that still runs gets a second to begin to end.
      const child = client.process;
      const certain = child?.pid !== undefined && !ended() && procIsOwn() && ending(child.pid);
      if ((certain || tree) && child && !ended()) {
        const waited = new AbortController();
        const { signal } = waited;
        try {
          await Promise.race([once(child, "exit", { signal }), certain ? stopped : sleep(1000, undefined, { ref: false, signal })]);
        } finally {
          // Removes the listeners and the timer of the one that lost.
          waited.abort();
        }
      }
      // A fault of Viper-TS.
      if (isFault(error) && !ended()) throw error;
      // A start that the system refused is said without the compiler's text, which names the program.
      // Asked before ended(): Node gives a child that EAGAIN refused a negative exit code.
      const refused = client.process?.pid === undefined ? refusal(error) : undefined;
      throw fail(refused ? `the compiler process was not started: ${refused}` : ended() ? ENDED
        : quoted ? (error as Error).message : "a request failed");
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
export async function watched<T>(
  api: API, work: () => Promise<T>, limitMs = ANALYSIS_LIMIT_MS, started?: CompilerStart["started"],
): Promise<T> {
  const compiler = watch(api, limitMs, false, undefined, undefined, undefined, started);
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
  // A configuration that only the compiler process sees: it loads the source files that the project does not.
  const searchConfig = { path: join(snapshot.root, "tsconfig.viper-ts-search.json"), text: "" };
  const virtual = (path: string) => searchConfig.text !== "" && resolve(path) === searchConfig.path;
  const api = new API({
    cwd: snapshot.root,
    fs: {
      ...snapshot.callbacks,
      readFile: (path) => (virtual(path) ? searchConfig.text : (snapshot.callbacks as unknown as Files).readFile(path)),
      fileExists: (path) => virtual(path) || (snapshot.callbacks as unknown as Files).fileExists(path),
    },
    ...clientOptions(options.start, options.compiler ?? join(approved, "lib", "tsc")),
    // The project must not start programs through its configuration.
    runExternalCode: false,
  });
  const compiler = watch(api, options.analysisLimitMs ?? ANALYSIS_LIMIT_MS, true, options.memoryLimitBytes, options.outputLimitBytes,
    options.threadLimit, options.start.started);
  // Once for each file of a project: a run asks again for each function that a caller calls in it.
  const emits = new Map<Project["program"], Map<string, Promise<Emitted>>>();
  const verdicts = new Map<string, Promise<string | undefined>>();
  const close = async () => {
    // The compiled texts are kept only as long as the run.
    emits.clear();
    verdicts.clear();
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
      // A receipt has no span in a file outside the project: the message then names the file that sets the option.
      const diagnostic = span !== null && span.file.split(sep)[0] === ".."
        ? { message: `${span.file}: ${message}`, span: null }
        : { message, span };
      throw new ProjectError("UNSUPPORTED_COMPILER_OPTIONS", message, { diagnostics: [diagnostic] });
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
  async function hasModuleSyntax(name: string, javascript: string, jsx = false): Promise<boolean> {
    if (crashesCompiler(javascript)) return false;
    const lease = await api.createSourceFile(`${name}.emitted${jsx ? ".jsx" : ".js"}`, javascript);
    try {
      return lease.sourceFile.externalModuleIndicator !== undefined;
    } finally {
      await lease.dispose();
    }
  }

  // What the compiler writes for a file, and whether Node runs that as a script. Node loads a .mts file as a
  // module, and a .js file when it imports or exports or its package says so. The compiler also takes a file as
  // a module that imports or exports only types, and then writes neither.
  function emitted(program: Project["program"], name: string, source: SourceFile): Promise<Emitted> {
    let files = emits.get(program);
    if (!files) emits.set(program, files = new Map());
    let found = files.get(name);
    if (!found) files.set(name, found = emit(program, name, source));
    return found;
  }

  async function emit(program: Project["program"], name: string, source: SourceFile): Promise<Emitted> {
    const { outputFiles } = await program.getJavaScriptEmit([name]);
    snapshot.check();
    const [output, file] = [...outputFiles].find(([output]) => /\.([cm]?js|jsx)$/.test(output)) ?? [];
    const javascript = file?.text;
    const runsAsScript = !name.endsWith(".mts") && !(javascript === undefined
      ? source.externalModuleIndicator !== undefined
      : await hasModuleSyntax(name, javascript, output?.endsWith(".jsx") === true)) && packageType(name) !== "module";
    snapshot.check();
    return { javascript, output, runsAsScript };
  }

  // Where a path lands: through the real folders, also for a file that is not there yet.
  const landings = new Map<string, string>();
  function landed(path: string): string {
    let found = landings.get(path);
    if (found === undefined) {
      const real = snapshot.own(() => files.realpath(path));
      const parent = dirname(path);
      landings.set(path, found = real !== path || parent === path ? real : join(landed(parent), basename(path)));
    }
    return found;
  }

  // What the opened projects write, read once: by output path the sources that are compiled to it, and by
  // source its output paths. A source is known by its real path, so that one file in two projects is one source.
  let outputs: Promise<{ to: Map<string, Map<string, string>>; of: Map<string, Set<string>> }> | undefined;
  async function writtenByProjects() {
    const to = new Map<string, Map<string, string>>();
    const of = new Map<string, Set<string>>();
    const add = (output: string, name: string) => {
      const real = snapshot.own(() => realOf(name));
      const key = folded(landed(output));
      to.set(key, (to.get(key) ?? new Map()).set(real, name));
      of.set(real, (of.get(real) ?? new Set()).add(key));
    };
    for (const project of projects) {
      const options = project.program.getCompilerOptions();
      if (options.noEmit || options.emitDeclarationOnly) continue;
      const config = project.configFileName!;
      for (const name of await project.program.getSourceFileNames()) {
        const output = installed(name) ? undefined : outputOf(options, config, name);
        if (output !== undefined) add(output, name);
      }
      if (options.tsBuildInfoFile !== undefined) add(options.tsBuildInfoFile, config);
    }
    snapshot.check();
    return { to, of };
  }

  // Why the JavaScript of a file, compiled by `own`, is not certain to be what Node runs, or nothing.
  async function collision(own: Project, name: string, actual: string | undefined): Promise<string | undefined> {
    const written = (path: string) => relative(snapshot.root, path);
    const computed = outputOf(own.program.getCompilerOptions(), own.configFileName!, name);
    if (actual !== undefined && computed !== actual) {
      return `the compiler names the JavaScript of ${written(name)} ${written(actual)}, and Viper-TS cannot follow that`;
    }
    const { to, of } = await (outputs ??= writtenByProjects());
    const real = snapshot.own(() => realOf(name));
    const keys = new Set(of.get(real));
    if (computed !== undefined) keys.add(folded(landed(computed)));
    for (const key of keys) {
      const other = [...(to.get(key) ?? [])].find(([source]) => source !== real)?.[1];
      if (other === undefined) continue;
      const output = [computed, ...projects.map((project) =>
        outputOf(project.program.getCompilerOptions(), project.configFileName!, other))]
        .find((path) => path !== undefined && folded(landed(path)) === key);
      return `${written(name)} and ${written(other)} are both compiled to ${written(output ?? computed ?? name)}, ` +
        "so Node can run either";
    }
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

  // A file that cannot be read is left to the compiler, which then does not have it either. The snapshot
  // gives one text for a path, so each text is searched once.
  const readables = new Map<string, boolean>();
  function readable(path: string): boolean {
    const text = files.readFile(path);
    if (text === undefined) return true;
    let found = readables.get(path);
    if (found === undefined) readables.set(path, found = !crashesCompiler(text));
    return found;
  }

  const libraryFiles = new Map<Project, Map<string, Promise<boolean>>>();
  function isLibrary(own: Project, path: string): Promise<boolean> {
    let known = libraryFiles.get(own);
    if (!known) libraryFiles.set(own, known = new Map());
    let found = known.get(path);
    if (!found) {
      known.set(path, found = (async () => {
        const file = await own.program.getSourceFile(path);
        return file !== undefined && await own.program.isSourceFileDefaultLibrary(file);
      })());
    }
    return found;
  }

  // The sources that the search for a replaced built-in reads: every TypeScript and JavaScript source file of
  // every program of the run that is no declaration file and is in no package, and every other such file of the
  // project folder. Found once. `blocked` names what cannot be searched.
  interface Searched { sources: Map<string, { own: Project; source: SourceFile | undefined }>; projects: Project[]; blocked?: string }
  let searchable: Promise<Searched> | undefined;
  async function searchedSources(): Promise<Searched> {
    const sources: Searched["sources"] = new Map();
    for (const own of projects) {
      for (const name of await own.program.getSourceFileNames()) {
        if (sources.has(name) || installed(name) || !/\.([cm]?[tj]s|[tj]sx)$/.test(name) || /\.d(\.[^./]+)?\.[cm]?ts$/.test(name)) continue;
        if (await isLibrary(own, name)) continue;
        sources.set(name, { own, source: snapshot.own(() => readable(name)) ? await own.program.getSourceFile(name) : undefined });
      }
    }
    const all = snapshot.sourceFiles();
    if (all === undefined) return { sources, projects, blocked: "the source files of the project folder cannot all be listed" };
    if (!Array.isArray(all)) {
      return { sources, projects, blocked: `${all.link} is a link that leads to source files which are not searched` };
    }
    const unloaded = all.filter((name) => !sources.has(name));
    if (!snapshot.fits(unloaded)) return { sources, projects, blocked: "the source files of the project folder are too large to search" };
    // A text that would crash the compiler is not given to it, and one that cannot be read cannot be searched.
    const given = unloaded.filter((name) => snapshot.own(() => files.readFile(name) !== undefined && readable(name)));
    for (const name of unloaded) if (!given.includes(name)) sources.set(name, { own: projects[0]!, source: undefined });
    snapshot.check();
    if (given.length === 0) return { sources, projects };
    searchConfig.text = JSON.stringify({
      compilerOptions: { allowJs: true, noEmit: true, noResolve: true, jsx: "preserve", target: "esnext", module: "esnext", types: [] },
      files: given,
    });
    const extra = (await api.createSnapshot({ openProjects: [searchConfig.path] })).getConfiguredProject(searchConfig.path);
    for (const name of given) {
      sources.set(name, { own: extra ?? projects[0]!, source: await extra?.program.getSourceFile(name) });
    }
    snapshot.check();
    return { sources, projects: extra ? [...projects, extra] : projects };
  }

  // The compiled files that the sources have in any of the projects.
  const outputsOf = (names: Iterable<string>) => {
    const all = [...names];
    return projects.flatMap((own) => all.flatMap((name) => outputOf(own.program.getCompilerOptions(), own.configFileName!, name) ?? []));
  };
  // Whether a relative specifier leads to one of the files: by its name, with another ending, or as a folder.
  function leadsTo(from: string, specifier: string, names: Iterable<string>): string[] {
    const base = resolve(dirname(from), specifier);
    const stem = base.replace(/\.[cm]?jsx?$/, "");
    return [...names].filter((name) => name === base || [stem, join(base, "index")].includes(name.replace(/\.[cm]?[jt]sx?$/, "")));
  }

  // Where a file of the project runs code that no searched file holds.
  let compiledSources: Set<string> | undefined;
  // The places of one search where a file reads a property by a name that only the run knows.
  const placesOf = (places: Set<string>) => (source: SourceFile): Accepted => ({
    // A built-in that is taken as a value stands after the place, behind `*`; one handed over as a design type, behind `!`.
    place: (node: Node, taken?: string) => { places.add(`${shown(source.fileName)}:${lineOf(source, node)}${taken ? `*${taken}` : ""}`); },
    handed: (node: Node, name: string) => { places.add(`${shown(source.fileName)}:${lineOf(source, node)}!${name}`); },
  });

  async function foreignIn(own: Project, source: SourceFile, sources: Searched["sources"], accepted: Accepted) {
    const known = compiledSources ??= new Set([...sources.keys(), ...outputsOf(sources.keys())]);
    const name = source.fileName;
    return foreignCode(own.checker, source, (specifier) => {
      const base = resolve(dirname(name), specifier);
      return outside(snapshot.root, base) || installed(base) || leadsTo(name, specifier, known).length > 0;
    }, (specifier) => {
      const stem = resolve(dirname(name), specifier).replace(/\.[cm]?jsx?$/, "");
      return [".d.ts", ".d.mts", "/index.d.ts"].some((ending) => files.fileExists(stem + ending));
    }, accepted);
  }

  const lineOf = (source: SourceFile, node: Node) => source.text.slice(0, node.getStart(source)).split(/\r\n|[\r\n\u2028\u2029]/).length;
  const shown = (name: string) => relative(snapshot.root, name).split(sep).join("/");

  // Whether the file has a default export of its own, not one that it takes from another module. Where the file is
  // surely an ES module, its default import is then that value, not the module.
  const hasDefault = (source: SourceFile) => source.statements.some((statement) =>
    !(statement as unknown as { moduleSpecifier?: Node }).moduleSpecifier && ((statement.kind === SyntaxKind.ExportAssignment && !(statement as unknown as { isExportEquals?: boolean }).isExportEquals)
    || (statement as unknown as { modifiers?: readonly { kind: SyntaxKind }[] }).modifiers?.some(({ kind }) => kind === SyntaxKind.DefaultKeyword)
    || (statement as unknown as { exportClause?: { elements?: readonly { name: { text: string } }[] } }).exportClause
      ?.elements?.some(({ name }) => name.text === "default")));

  // The names under which a file exports a whole module: `export * as x from`, an exported `import * as x`, and
  // every name that hands one of these on.
  function namespaceNames(sources: Searched["sources"]): Set<string> {
    type Clause = { name?: { text: string }; elements?: readonly { name: { text: string }; propertyName?: { text: string } }[] };
    const names = new Set<string>();
    const imported = new Set<string>();
    const handed: { from: string; to: string }[] = [];
    for (const { source } of sources.values()) {
      for (const statement of source?.statements ?? []) {
        const { exportClause, importClause } = statement as unknown as { exportClause?: Clause; importClause?: { namedBindings?: Clause } };
        if (statement.kind === SyntaxKind.ImportDeclaration && importClause?.namedBindings?.name) imported.add(importClause.namedBindings.name.text);
        if (statement.kind !== SyntaxKind.ExportDeclaration || !exportClause) continue;
        if (exportClause.name) names.add(exportClause.name.text);
        for (const { name, propertyName } of exportClause.elements ?? []) {
          // `export { default as x } from` hands on what the default of that module is, which can be the module.
          if (propertyName?.text === "default" && (statement as unknown as { moduleSpecifier?: Node }).moduleSpecifier) names.add(name.text);
          handed.push({ from: (propertyName ?? name).text, to: name.text });
        }
      }
    }
    for (let size = -1; size !== names.size;) {
      size = names.size;
      for (const { from, to } of handed) if (imported.has(from) || names.has(from)) names.add(to);
    }
    return names;
  }

  // The names under which these files export nothing but functions that use nothing of what they are called on: no
  // `this`, `super`, `arguments` or `eval` anywhere in them.
  function receiverNames(sources: readonly SourceFile[]): Set<string> {
    const clean = (node: Node): boolean => node.kind !== SyntaxKind.ThisKeyword && node.kind !== SyntaxKind.SuperKeyword
      && !(node.kind === SyntaxKind.Identifier && ["arguments", "eval"].includes((node as unknown as { text: string }).text))
      && !node.forEachChild((child) => (clean(child) ? undefined : true));
    const found = new Set<string>();
    const other = new Set<string>();
    for (const source of sources) {
      const functions = new Map<string, boolean>();
      const exports: { local: string; as: string }[] = [];
      for (const statement of source.statements) {
        const { modifiers, name, declarationList, exportClause, moduleSpecifier, body } = statement as unknown as {
          modifiers?: readonly { kind: SyntaxKind }[]; name?: { text: string }; body?: Node; moduleSpecifier?: Node;
          declarationList?: { declarations: readonly { name: { text: string }; initializer?: Node }[] };
          exportClause?: { name?: { text: string }; elements?: readonly { name: { text: string }; propertyName?: { text: string } }[] };
        };
        const has = (kind: SyntaxKind) => modifiers?.some((modifier) => modifier.kind === kind) === true;
        const local: string[] = [];
        if (statement.kind === SyntaxKind.FunctionDeclaration) {
          // An overload has no body and says nothing.
          if (!body) continue;
          const of = name?.text ?? "default";
          functions.set(of, clean(statement));
          local.push(of);
        }
        for (const declaration of declarationList?.declarations ?? []) {
          const value = declaration.initializer;
          functions.set(declaration.name.text, value !== undefined && (value.kind === SyntaxKind.ArrowFunction
            || value.kind === SyntaxKind.FunctionExpression) && clean(value));
          local.push(declaration.name.text);
        }
        if (statement.kind === SyntaxKind.ExportDeclaration) {
          if (exportClause?.name) other.add(exportClause.name.text);
          for (const element of exportClause?.elements ?? []) {
            if (moduleSpecifier) other.add(element.name.text);
            else exports.push({ local: (element.propertyName ?? element.name).text, as: element.name.text });
          }
        } else if (statement.kind === SyntaxKind.ExportAssignment) other.add("default");
        else if (has(SyntaxKind.ExportKeyword)) {
          if (local.length === 0 && name?.text !== undefined) other.add(name.text);
          for (const of of local) exports.push({ local: of, as: has(SyntaxKind.DefaultKeyword) ? "default" : of });
        }
      }
      for (const { local, as } of exports) (functions.get(local) === true ? found : other).add(as);
    }
    return new Set([...found].filter((name) => !other.has(name)));
  }

  // The names that these files export themselves. `module.exports` is none: it is what Node calls the whole module.
  function exportedNames(sources: readonly SourceFile[]): Set<string> {
    const names = new Set<string>();
    const bound = (node: Node | undefined) => {
      if (!node) return;
      if (node.kind === SyntaxKind.Identifier || node.kind === SyntaxKind.StringLiteral) names.add((node as unknown as { text: string }).text);
      else node.forEachChild((child) => { bound((child as unknown as { name?: Node }).name); });
    };
    for (const source of sources) {
      for (const statement of source.statements) {
        const { modifiers, name, declarationList, exportClause } = statement as unknown as {
          modifiers?: readonly { kind: SyntaxKind }[]; name?: Node;
          declarationList?: { declarations: readonly { name: Node }[] };
          exportClause?: { name?: Node; elements?: readonly { name: Node }[] };
        };
        if (statement.kind === SyntaxKind.ExportDeclaration) {
          bound(exportClause?.name);
          for (const element of exportClause?.elements ?? []) bound(element.name);
        } else if (modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)) {
          bound(name);
          for (const declaration of declarationList?.declarations ?? []) bound(declaration.name);
        }
      }
    }
    names.delete("module.exports");
    return names;
  }

  // Where a file of the project writes what one of the modules `read` is, or lets it go where it can be written:
  // also for a module that its text does not tell. What a target imports from there can then be another value.
  async function importWrite(read: readonly string[], places = new Set<string>()): Promise<{ file: string; line: number; blocked?: string } | undefined> {
    const placeIn = placesOf(places);
    const { sources, blocked } = await (searchable ??= searchedSources());
    if (blocked !== undefined) return { file: ".", line: 1, blocked };
    const files = await (graph ??= loadGraph());
    // The modules, and every file that hands their exports on.
    const modules = new Set(read.map((name) => resolve(snapshot.root, name)));
    for (const name of modules) {
      for (const [from, { source, edges }] of files) {
        const specifiers = edges.get(name);
        if (specifiers && source.statements.some((statement) => statement.kind === SyntaxKind.ExportDeclaration
          && specifiers.includes((statement as unknown as { moduleSpecifier?: { text: string } }).moduleSpecifier?.text ?? ""))) {
          modules.add(from);
        }
      }
    }
    // A specifier that begins with # or fits `paths` can lead anywhere in the project.
    const mapped = patternsOf(projects.flatMap((own) => Object.keys(own.program.getCompilerOptions().paths ?? {})));
    // What a file loads can be the compiled file of a module.
    const loaded = new Map<string, string>();
    const load = (name: string) => {
      modules.add(name);
      for (const one of [name, ...outputsOf([name])]) loaded.set(one, name);
    };
    for (const name of [...modules]) load(name);
    // The modules that the specifier can mean; all of them where the text does not say.
    const leads = async (from: string, specifier: string | undefined): Promise<string[]> => {
      if (specifier === undefined || specifier.startsWith("#") || await fitsOne(mapped, specifier)) return [...modules];
      if (!/^(\.\.?(\/|$)|\/)/.test(specifier)) return [];
      return leadsTo(from, specifier, loaded.keys()).map((name) => loaded.get(name)!);
    };
    // A file outside the programs hands exports on too.
    for (let size = 0; size !== modules.size;) {
      size = modules.size;
      for (const [from, { source }] of sources) {
        for (const statement of source?.statements ?? []) {
          if (modules.has(from) || statement.kind !== SyntaxKind.ExportDeclaration) continue;
          const specifier = (statement as unknown as { moduleSpecifier?: { text: string } }).moduleSpecifier?.text;
          if (specifier !== undefined && (await leads(from, specifier)).length > 0) load(from);
        }
      }
    }
    // The namespace object of an ES module cannot be written. That is certain only where the compiler writes ES
    // modules for every one of them and Node takes its file as one.
    const esm = new Set<string>();
    for (const name of modules) {
      const found = sources.get(name);
      // Without "type": "module" another tool can write the file as CommonJS, whatever `module` says.
      if (found?.source !== undefined && !await runsAsCommonJs(found.own.program, found.source)
        && (/\.m[jt]s$/.test(name) || packageType(name) === "module")) esm.add(name);
    }
    snapshot.check();
    const fixed = esm.size === modules.size;
    // Only the default of an ES module is its default export. Every importer of a CommonJS file that asks for the
    // default can get the whole of module.exports.
    const defaults = new Set([...esm].filter((name) => hasDefault(sources.get(name)!.source!)));
    const namespaces = namespaceNames(sources);
    const receivers = receiverNames([...modules].flatMap((name) => sources.get(name)?.source ?? []));
    const exported = exportedNames([...modules].flatMap((name) => sources.get(name)?.source ?? []));
    for (const name of [...sources.keys()].sort()) {
      const { own, source } = sources.get(name)!;
      // The search for a built-in refuses a file that it cannot read, and so does this one.
      const written = shown(name);
      if (!source) return { file: written, line: 1 };
      if (source.isDeclarationFile) continue;
      const foreign = await foreignIn(own, source, sources, placeIn(source));
      if (foreign) return { file: written, line: lineOf(source, foreign) };
      for (const { node, specifier, away, namespace, byDefault } of await moduleEscapes(own.checker, source, { namespaces, exported, receivers, own: modules.has(name) })) {
        if (away && namespace && fixed) continue;
        const meant = await leads(name, specifier);
        if (meant.length === 0 || (byDefault && specifier !== undefined && meant.every((one) => defaults.has(one)))) continue;
        return { file: written, line: lineOf(source, node) };
      }
    }
    return undefined;
  }

  async function searchedFiles({ builtins, calls }: { builtins: boolean; calls: boolean }) {
    const names = new Set([
      ...(builtins ? (await (searchable ??= searchedSources())).sources.keys() : []),
      ...(calls ? (await (graph ??= loadGraph())).keys() : []),
    ]);
    const contents = snapshot.contents();
    const hashes = new Map(contents.files.map(({ path, sha256 }) => [path, sha256]));
    return [...names].flatMap((name) => {
      const hash = hashes.get(join(contents.projectPath, relative(snapshot.root, name)));
      return hash === undefined ? [] : [{ path: relative(snapshot.root, name).split(sep).join("/"), sha256: hash }];
    }).sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  // What one file loads: the texts that are read, and whether it loads anything in a way that is not. Only the forms
  // here are read, so that a form that is missing counts as one that is not.
  const loadsOf = new Map<SourceFile, { texts: string[]; unread: boolean }>();
  function loadsIn(source: SourceFile, options: { importHelpers?: boolean; jsx?: unknown }): { texts: string[]; unread: boolean } {
    let found = loadsOf.get(source);
    if (found) return found;
    loadsOf.set(source, found = { texts: [], unread: false });
    const { texts } = found;
    const literal = (node: Node | undefined) => {
      if (node?.kind !== SyntaxKind.StringLiteral && node?.kind !== SyntaxKind.NoSubstitutionTemplateLiteral) return false;
      texts.push((node as unknown as { text: string }).text);
      return true;
    };
    let jsx = false;
    const todo: Node[] = [source];
    for (let node = todo.pop(); node; node = todo.pop()) {
      const parts = node as unknown as {
        moduleSpecifier?: Node; moduleReference?: { expression?: Node }; importClause?: { phaseModifier?: SyntaxKind };
        isTypeOnly?: boolean; expression?: Node; arguments?: readonly Node[]; text?: string; argumentExpression?: Node;
      };
      // A type writes no JavaScript. Nothing else is left out for its kind: a decorator of a member with `declare`,
      // for one, runs.
      if (node.kind >= SyntaxKind.FirstTypeNode && node.kind <= SyntaxKind.LastTypeNode) continue;
      node.forEachChild((child) => { todo.push(child); });
      switch (node.kind) {
        case SyntaxKind.ImportDeclaration:
        case SyntaxKind.ExportDeclaration:
          if (!parts.isTypeOnly && parts.importClause?.phaseModifier !== SyntaxKind.TypeKeyword) literal(parts.moduleSpecifier);
          break;
        case SyntaxKind.ImportEqualsDeclaration:
          if (!parts.isTypeOnly) literal(parts.moduleReference?.expression);
          break;
        case SyntaxKind.CallExpression:
          if (parts.expression!.kind === SyntaxKind.ImportKeyword && !literal(parts.arguments![0])) found.unread = true;
          break;
        case SyntaxKind.JsxElement:
        case SyntaxKind.JsxSelfClosingElement:
        case SyntaxKind.JsxFragment:
          jsx = true;
          break;
        case SyntaxKind.ElementAccessExpression: {
          const key = parts.argumentExpression! as unknown as { kind: SyntaxKind; text?: string };
          if (key.kind === SyntaxKind.StringLiteral && LOADER_MEMBERS.has(key.text!)) found.unread = true;
          break;
        }
        case SyntaxKind.Identifier:
          if (loaderMention(node, parts.text!, literal)) found.unread = true;
          break;
      }
    }
    // What the compiler writes of its own.
    if (options.importHelpers) texts.push("tslib");
    if (jsx && (options.jsx !== undefined || source.text.includes("@jsx"))) found.unread = true;
    return found;
  }

  // Whether the name is a mention of a loader that is not read.
  function loaderMention(node: Node, name: string, literal: (argument: Node | undefined) => boolean): boolean {
    const parent = node.parent as unknown as Node & {
      name?: Node; propertyName?: Node; expression?: Node; arguments?: readonly Node[]; operatorToken?: { kind: SyntaxKind };
    };
    // A member of that name of any object, and one that a pattern or an import takes.
    if (LOADER_MEMBERS.has(name) && ((parent.kind === SyntaxKind.PropertyAccessExpression && parent.name === node)
      || parent.propertyName === node || (parent.kind === SyntaxKind.BindingElement && parent.name === node
        && node.parent.parent.kind === SyntaxKind.ObjectBindingPattern) || parent.kind === SyntaxKind.ImportSpecifier)) return true;
    if (name !== "require" && name !== "module" && name !== "process" && name !== "arguments") return false;
    // `globalThis.process` is `process` too.
    const value = name === "process" && parent.kind === SyntaxKind.PropertyAccessExpression && parent.name === node ? parent as Node : node;
    const up = value.parent as unknown as typeof parent;
    if (value === node && parent.name === node && parent.kind !== SyntaxKind.ShorthandPropertyAssignment) return false;
    if (name === "arguments") {
      for (let at = node.parent; at.kind !== SyntaxKind.SourceFile; at = at.parent) if (WITH_ARGUMENTS.has(at.kind)) return false;
      return true;
    }
    const compared = (of: typeof parent) => of.kind === SyntaxKind.TypeOfExpression || of.kind === SyntaxKind.IfStatement
      || (of.kind === SyntaxKind.BinaryExpression && ASKING.has(of.operatorToken!.kind));
    if (compared(up)) return false;
    const member = up.kind === SyntaxKind.PropertyAccessExpression && up.expression === value
      ? (up.name as unknown as { text: string }).text : undefined;
    if (name === "process") return member === undefined;
    if (name === "module") return member === undefined || !MODULE_DATA.has(member);
    if (member === "resolve") return false;
    if (member === "main") return !compared(up.parent as unknown as typeof parent);
    return !(up.kind === SyntaxKind.CallExpression && up.expression === value && literal(up.arguments![0]));
  }

  // The searched sources, and the files that the builds of this program write. A source that no build of a project
  // holds, such as an excluded one, has no output, and what stands at that path was not searched.
  async function readAndBuilt(sources: Searched["sources"]): Promise<Set<string>> {
    const all = new Set(sources.keys());
    for (const project of projects) {
      const options = project.program.getCompilerOptions();
      if (options.noEmit || options.emitDeclarationOnly) continue;
      for (const name of await project.program.getSourceFileNames()) {
        const output = installed(name) ? undefined : outputOf(options, project.configFileName!, name);
        if (output !== undefined) all.add(output);
      }
    }
    return all;
  }

  // Whether the path is a link or passes through one inside the project.
  const throughLink = (path: string) => !outside(snapshot.root, path)
    && snapshot.own(() => realOf(path) !== join(realOf(snapshot.root), relative(snapshot.root, path)));

  // Whether what Node loads for a relative specifier is a file that was searched: each file that it could take, from
  // the file itself and from where the compiler writes it, is absent, or read and behind no link, and one is found. A
  // folder with a package.json can lead anywhere.
  function readAtRunTime(from: string, specifier: string, known: ReadonlySet<string>): boolean {
    const written = outputsOf([from]).map((output) => resolve(dirname(output), specifier));
    const bases = [resolve(dirname(from), specifier), ...written];
    let found = leadsTo(from, specifier, known).length > 0;
    for (const base of bases) {
      if (outside(snapshot.root, base) || files.fileExists(join(base, "package.json"))) return false;
      // Also where no file stands yet at the path: its folder can be a link.
      if (base !== snapshot.root && (throughLink(base) || throughLink(dirname(base)))) return false;
      for (const at of [base, ...["", "/index"].flatMap((folder) => [".js", ".json", ".node"].map((ending) => `${base}${folder}${ending}`))]) {
        if (!files.fileExists(at)) continue;
        // A JSON file runs no code, so one that the specifier names is read.
        if (throughLink(at) || (!known.has(at) && !(at === base && specifier.endsWith(".json")))) return false;
        found = true;
      }
    }
    return found;
  }

  async function packagesUsed(): Promise<{ names: string[]; unread: boolean }> {
    const searched = await (searchable ??= searchedSources());
    const read = new Map<string, { own: Project; source: SourceFile | undefined }>(await (graph ??= loadGraph()));
    for (const [name, one] of searched.sources) if (!read.has(name)) read.set(name, one);
    const known = await readAndBuilt(searched.sources);
    const names = new Set<string>();
    let unread = searched.blocked !== undefined;
    // A mapping gives a specifier another meaning: `paths`, a custom condition, and the project's own "exports".
    const options = searched.projects.map((own) => own.program.getCompilerOptions() as { paths?: object; customConditions?: unknown });
    const mapped = patternsOf(options.flatMap(({ paths }) => Object.keys(paths ?? {})));
    const conditions = options.some(({ customConditions }) => customConditions !== undefined);
    const called = (parts: string[]) => parts.slice(0, parts[0]!.startsWith("@") ? 2 : 1).join("/");
    for (const [file, { own, source }] of read) {
      if (!source) unread = true;
      if (!source || source.isDeclarationFile) continue;
      const loads = loadsIn(source, own.program.getCompilerOptions());
      unread ||= loads.unread;
      for (const text of loads.texts) {
        // A module of Node by its exact name. Two of them load other code.
        if (OF_NODE.has(text.replace(/^node:/, ""))) {
          if (/^(node:)?(module|process)$/.test(text)) unread = true;
        } else if (/^\.\.?(\/|$)/.test(text)) {
          if (!PLAIN.test(text) || text.split("/").includes("")) {
            unread = true;
            continue;
          }
          const base = resolve(dirname(file), text);
          if (installed(base)) {
            const parts = base.split(sep);
            names.add(called(parts.slice(parts.lastIndexOf("node_modules") + 1)));
          } else if (!readAtRunTime(file, text, known)) unread = true;
        } else if (NO_PACKAGE_NAME.test(text) || !PLAIN.test(text) || conditions || await fitsOne(mapped, text)
          || packageOf(file)?.name === called(text.split("/"))) unread = true;
        else names.add(called(text.split("/")));
      }
    }
    return { names: [...names].sort(), unread };
  }

  // Design "A changed Math": the same answer for every target, so it is found once.
  const searched = new Map<Intrinsic, { places: Set<string>; found: Promise<{ file: string; line: number; blocked?: string } | undefined> }>();
  async function searchFor(intrinsic: Intrinsic, places: Set<string>) {
    const placeIn = placesOf(places);
    const { sources, projects: all, blocked } = await (searchable ??= searchedSources());
    if (blocked !== undefined) return { file: ".", line: 1, blocked };
    let lied: Promise<(parameter: Node) => boolean> | undefined;
    // By program, what tells the types and the declared names of its sources.
    const searches = new Map<Project, Parameters<typeof mathChangeIn>[0]>();
    const declared = new Map<Project, Set<number>>(all.map((own) => [own, new Set<number>()]));
    for (const { own, source } of sources.values()) {
      const names = source ? await declaredNames(source) : [];
      for (const symbol of names.length > 0 ? await own.checker.getSymbolAtLocation(names) : []) {
        if (symbol) declared.get(own)!.add(symbol.id);
      }
    }
    for (const name of [...sources.keys()].sort()) {
      const { own, source } = sources.get(name)!;
      const written = relative(snapshot.root, name).split(sep).join("/");
      // A file that the compiler cannot read cannot be searched.
      if (!source) return { file: written, line: 1 };
      if (source.isDeclarationFile) continue;
      let search = searches.get(own);
      if (!search) {
        const library = (path: string) => isLibrary(own, path);
        searches.set(own, search = { lied: () => (lied ??= liedParameters(sources.values())), name: intrinsic, options: own.program.getCompilerOptions(), checker: own.checker, isLibrary: library, isGlobalType: globalTypes(own.checker, library), declared: declared.get(own)! });
      }
      const found = await mathChangeIn(search, source) ?? await foreignIn(own, source, sources, placeIn(source));
      if (found) return { file: written, line: lineOf(source, found) };
    }
    return undefined;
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
    // Function declarations, and function values (design "Functions that a `const` holds").
    const found = source.statements.flatMap((statement): FunctionNode[] => {
      if (statement.kind === SyntaxKind.FunctionDeclaration) {
        return (statement as FunctionDeclaration).name?.text === symbol ? [statement as FunctionDeclaration] : [];
      }
      if (statement.kind !== SyntaxKind.VariableStatement) return [];
      return (statement as VariableStatement).declarationList.declarations.flatMap((declarator) => {
        const value = functionValue(declarator);
        return value && (declarator.name as Identifier).text === symbol ? [value] : [];
      });
    });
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
    const span = position(isValue(node) ? declaratorOf(node) : node);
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
    const format = await formatProblem(own, source, name, names, real, packageType, unread);
    if (format) throw refuse(format.reasonCode, format.why);
    const { target } = own.program.getCompilerOptions();
    const printsSeparatedLiterals = (target ?? 0) < ScriptTarget.ES2021;
    const { javascript, output, runsAsScript } = await emitted(own.program, name, source);
    const clash = await collision(own, name, output);
    if (clash) throw refuse("UNSUPPORTED_COMPILER_OPTIONS", clash);
    const opened: ProjectTarget = {
      symbol, relativePath: file, node, checker: own.checker, sourceSha256, span, position, readable, printsSeparatedLiterals,
      runsAsScript,
      exportsValue: (name) => run(() => exportsValue(node.getSourceFile(), name, own.checker)),
      packageOf,
      runsAsCommonJs: (used) => runsAsCommonJs(own.program, used),
      isLibrary: (path) => isLibrary(own, path),
      changeOf: async (name, places) => {
        let search = searched.get(name);
        if (!search) {
          const own = new Set<string>();
          searched.set(name, search = { places: own, found: searchFor(name, own) });
        }
        const found = await search.found;
        for (const place of search.places) places?.add(place);
        return found;
      },
      ...constantsFor(own, source, node, printsSeparatedLiterals), calledEarly, searchedFiles, packagesUsed, importWrite,
      ...(javascript === undefined ? {} : { javascript }),
    };
    origins.set(opened, { own, name });
    return opened;
  }

  // Design "Module constants": the statements of every file that a file of a constant, or a file between it and its
  // reader, loads, and of those files themselves, run nothing. `reader` is the file of the function, which the
  // checks of the target have read.
  async function closedProblem(
    own: Project, reader: SourceFile, roots: readonly SourceFile[], functionValues: boolean,
  ): Promise<{ runs: string } | { why: string } | undefined> {
    const runs = (file: SourceFile) => ({ runs: relative(snapshot.root, file.fileName).split(sep).join("/") });
    const seen = new Set(roots.map(({ fileName }) => fileName));
    // A list that grows while it is read is read to its end. A cycle ends at a file that was seen.
    const todo = [...roots];
    for (const file of todo) {
      const loading: (ImportDeclaration | ExportDeclaration)[] = [];
      for (const statement of file.statements) {
        if (due()) await turn();
        count();
        const kind = await statementOfClosed(statement, own.checker, functionValues);
        if (kind === "runs") return runs(file);
        if (kind === "loads") loading.push(statement as ImportDeclaration);
      }
      // The compiler can add an import of its own, of its helpers.
      const { javascript } = await emitted(own.program, file.fileName, file);
      const loaded = javascript === undefined ? undefined : await loadedBy(file.fileName, javascript);
      const specifiers = new Set(loading.map(specifierOf));
      if (!loaded) return runs(file);
      const added = [...loaded].filter((specifier) => !specifiers.has(specifier));
      // Under rewriteRelativeImportExtensions the JavaScript names another file than the source writes.
      const rewritten = [...specifiers].find((specifier) => added.includes(specifier.replace(/\.([cm]?)ts$/, ".$1js")));
      if (rewritten !== undefined && own.program.getCompilerOptions().rewriteRelativeImportExtensions) {
        const written = relative(snapshot.root, file.fileName).split(sep).join("/");
        return { why: `${written}: the compiler rewrites this import, ${JSON.stringify(rewritten)}` };
      }
      if (added.length > 0) return runs(file);
      for (const statement of loading) {
        if (!loaded.has(specifierOf(statement))) continue;
        if (!/^\.\.?\//.test(specifierOf(statement))) return runs(file);
        const next = await fileBehind(own, file, statement);
        if ("problem" in next) return { why: next.problem };
        // The same file under another path has to pass the rules of that path too.
        const problem = next.file === reader ? undefined : await fileProblem(own, next, false);
        if (problem) return { why: problem };
        if (!seen.has(next.file.fileName)) {
          seen.add(next.file.fileName);
          todo.push(next.file);
        }
      }
    }
  }

  // Every source of the run that is in no package: the files that it loads and the specifiers that lead to code
  // of the project that is not read. The same for every target, so it is found once.
  interface Loads { own: Project; source: SourceFile; edges: Map<string, string[]>; unread: string[] }
  let graph: Promise<Map<string, Loads>> | undefined;
  async function loadGraph(): Promise<Map<string, Loads>> {
    const found = new Map<string, Loads>();
    // What makes a bare name one of the project: the names of its packages and of its `declare module`.
    const ownNames = new Set<string>();
    const ambient = new Set<string>();
    for (const own of projects) {
      for (const name of await own.program.getSourceFileNames()) {
        if (found.has(name) || installed(name) || !/\.[cm]?[tj]sx?$/.test(name) || await isLibrary(own, name)) continue;
        const source = snapshot.own(() => readable(name)) ? await own.program.getSourceFile(name) : undefined;
        if (!source) continue;
        for (const statement of source.statements) {
          if (statement.kind !== SyntaxKind.ModuleDeclaration) continue;
          const declared = (statement as unknown as { name: Node & { text: string } }).name;
          if (declared.kind === SyntaxKind.StringLiteral) ambient.add(declared.text);
        }
        if (/\.d(\.[^./]+)?\.[cm]?ts$/.test(name)) continue;
        const packed = packageOf(name);
        if (packed) ownNames.add(packed.name);
        found.set(name, { own, source, edges: new Map(), unread: [] });
      }
    }
    // Whether an import that leads to no file of the graph loads nothing of the project: an asset, a module of
    // Node, or a package outside it, which is not searched. `resolved` is the file that the compiler takes for it,
    // and `required` says that the JavaScript loads it with require().
    const known = new Map<Project, ReturnType<typeof patternsOf>>();
    const outsideProject = async (own: Project, text: string, resolved: string | undefined, required: () => Promise<boolean>) => {
      if (HAS_SCHEME.test(asUrl(text))) return false;
      const bare = !NO_PACKAGE_NAME.test(text);
      const ownName = bare && ownNames.has(text.split("/").slice(0, text.startsWith("@") ? 2 : 1).join("/"));
      // A script or a declaration file that the compiler takes for the name is what is judged, never the name.
      // Where it takes nothing, as before a build, the ending says what the name stands for, without query and
      // fragment. require() takes those as a part of the file's name, and runs every file that is no JSON as
      // JavaScript. Not for a name of `imports`, which begins with #, or of the project's own package: such a name
      // can be mapped to JavaScript whatever its ending is.
      const named = text.replace(/(?<=.)[?#].*$/s, "");
      // Except `x.d.css.ts` for a relative `./x.css`: the compiler takes that form only as the types of x.css.
      // The whole name is compared: for `./x.d.css` the compiler takes `x.d.css.ts` too, which can be the types of x.d.css.js.
      const sidecar = /^\.\.?\//.test(text) && resolved !== undefined &&
        basename(resolved) === basename(named).replace(/\.[^.]*$/, ".d$&.ts");
      const script = resolved !== undefined && !sidecar && /\.[cm]?[jt]sx?$/.test(resolved);
      if (!script && !text.startsWith("#") && !ownName && ASSET.test(named) &&
        (text.endsWith(".json") || !await required())) return true;
      if (text.startsWith("node:") || (resolved !== undefined && installed(resolved))) return true;
      // A file of the project folder that is no source, such as the types of a linked package of a workspace.
      if (!bare || ownName || (resolved !== undefined && !outside(snapshot.root, resolved))) return false;
      let patterns = known.get(own);
      if (!patterns) {
        known.set(own, patterns = patternsOf([...ambient, ...Object.keys(own.program.getCompilerOptions().paths ?? {})]));
      }
      return !await fitsOne(patterns, text);
    };
    for (const [name, file] of found) {
      // Where an import leads is what the module resolution of the compiler says, and nothing else: a
      // `declare module` types a name without saying what Node loads for it.
      // The questions of one file go together: each alone waits for an answer of the compiler process.
      const specifiers = loadedSpecifiers(file.source);
      const modules = await Promise.all(specifiers.map((specifier) =>
        file.own.program.getResolvedModuleFromModuleSpecifier(specifier, name)));
      for (const [i, specifier] of specifiers.entries()) {
        const { text } = specifier;
        // An import or export declaration of an ES module is the only form that does not become require().
        const required = async () => (specifier.parent.kind !== SyntaxKind.ImportDeclaration &&
          specifier.parent.kind !== SyntaxKind.ExportDeclaration) || runsAsCommonJs(file.own.program, file.source);
        const resolved = modules[i]?.resolvedFileName;
        if (resolved !== undefined && found.has(resolved)) {
          const written = file.edges.get(resolved);
          if (written) written.push(text);
          else file.edges.set(resolved, [text]);
        } else if (!await outsideProject(file.own, text, resolved, required)) file.unread.push(text);
      }
    }
    snapshot.check();
    return found;
  }

  // Whether the JavaScript of the file can have the import that the source writes, or undefined when there is no
  // JavaScript to ask. The compiler leaves out an import that only types need.
  async function writtenImports(name: string, file: Loads): Promise<((specifier: string) => boolean) | undefined> {
    const { javascript, output } = await emitted(file.own.program, name, file.source);
    if (javascript === undefined || crashesCompiler(javascript)) return undefined;
    // Under this option the ending changes, so only what is before it is compared.
    const rewrites = file.own.program.getCompilerOptions().rewriteRelativeImportExtensions === true;
    const stem = (specifier: string) => (rewrites ? specifier.replace(/\.[cm]?[jt]sx?$/, "") : specifier);
    const lease = await api.createSourceFile(`${name}.emitted${output?.endsWith(".jsx") ? ".jsx" : ".js"}`, javascript);
    try {
      const written = new Set(loadedSpecifiers(lease.sourceFile).map(({ text }) => stem(text)));
      // The strings of each `require(` of the text, collected once for all the imports of the file.
      const strings = requiredStrings(javascript);
      const called = new Set(strings.filter(({ closed }) => closed).map(({ literal }) => literal));
      const opened = rewrites ? strings.map(({ literal }) => literal).sort() : [];
      // The compiler can call require() by another name, such as __require.
      return (specifier) => written.has(stem(specifier)) || called.has(JSON.stringify(specifier)) ||
        (rewrites && someStartsWith(opened, `${JSON.stringify(stem(specifier)).slice(0, -1)}.`));
    } finally {
      await lease.dispose();
    }
  }

  // Asked only for the files that would refuse, as the JavaScript of a file costs more than its syntax.
  const dropped = new Set<string>();
  async function dropUnloaded(name: string, file: Loads): Promise<boolean> {
    if (dropped.has(name)) return false;
    dropped.add(name);
    const written = await writtenImports(name, file);
    if (!written) return false;
    let changed = false;
    for (const [to, specifiers] of file.edges) {
      if (specifiers.some(written)) continue;
      file.edges.delete(to);
      changed = true;
    }
    file.unread = file.unread.filter(written);
    return changed;
  }

  async function runsCode(file: Loads, functionValues: boolean): Promise<boolean> {
    for (const statement of file.source.statements) {
      if (await statementOfClosed(statement, file.own.checker, functionValues) === "runs") return true;
    }
    return false;
  }

  // Only a file that loads the file of a function, itself or through others, can call it. Outside an import
  // cycle it runs after all that it loads. In a cycle it can run before them.
  async function calledEarly(roots: readonly string[], functionValues = false): Promise<string | undefined> {
    // A function value that is read brings the rule too (functions design "When the value exists").
    const early = functionValues ? "the file of a constant or of a called function" : "a constant's file";
    const files = await (graph ??= loadGraph());
    const written = (name: string) => relative(snapshot.root, name).split(sep).join("/");
    for (;;) {
      const loaders = new Map<string, string[]>();
      for (const [name, { edges }] of files) {
        // One list for each file, extended in place: many files can load one.
        for (const to of edges.keys()) {
          const known = loaders.get(to);
          if (known) known.push(name);
          else loaders.set(to, [name]);
        }
      }
      // A list that grows while it is read is read to its end.
      const callers = new Set(roots.filter((name) => files.has(name)));
      for (const name of callers) for (const from of loaders.get(name) ?? []) callers.add(from);
      // A file that is not read can load any of these back.
      const near = new Set(callers);
      for (const name of near) for (const to of files.get(name)!.edges.keys()) near.add(to);
      let changed = false;
      let unreadProblem: string | undefined;
      for (const name of [...near].sort()) {
        const file = files.get(name)!;
        if (file.unread.length === 0) continue;
        changed = await dropUnloaded(name, file) || changed;
        const [unread] = file.unread;
        if (unread !== undefined) {
          unreadProblem ??= `${written(name)} imports ${JSON.stringify(unread)}, which Viper-TS cannot follow, and which can call ` +
            `the function before ${early} has run`;
        }
      }
      if (unreadProblem !== undefined) {
        // Prune erased edges across `near` before rejecting, so unreachable unread files are dropped.
        for (const name of [...near].sort()) changed = await dropUnloaded(name, files.get(name)!) || changed;
        if (changed) continue;
        return unreadProblem;
      }
      let problem: string | undefined;
      for (const cycle of cycles([...callers].sort(), (name) => [...files.get(name)!.edges.keys()].filter((to) => callers.has(to)))) {
        let running: string | undefined;
        for (const name of cycle.sort()) {
          if (await runsCode(files.get(name)!, functionValues)) { running = name; break; }
        }
        if (running === undefined) continue;
        for (const name of cycle) changed = await dropUnloaded(name, files.get(name)!) || changed;
        problem ??= `${written(running)} is in an import cycle and runs code when it is loaded, so it can call the ` +
          `function before ${early} has run`;
      }
      // Without the imports that the compiler drops, the cycles are found again.
      if (!changed) return problem;
    }
  }

  // What the names of one function, and of its clauses, mean when they are variables of modules.
  function constantsFor(
    own: Project, source: SourceFile, fn: FunctionNode, printsSeparatedLiterals: boolean,
  ): Pick<ProjectTarget, "constants" | "constantsNamed" | "valuesNamed"> {
    const closed = new Map<string, ReturnType<typeof closedProblem>>();
    const judged = new Map<string, Promise<ConstantUse | undefined>>();

    // Undefined for a name that keeps the message of an unknown name.
    async function judge(found: Symbol, name: string, functionValues: boolean): Promise<ConstantUse | undefined> {
      const imported = (found.flags & SymbolFlags.Alias) !== 0;
      const symbol = imported ? await own.checker.getAliasedSymbol(found) : found;
      if (!(symbol.flags & SymbolFlags.Variable)) return;
      const declarations: VariableDeclaration[] = [];
      for (const handle of symbol.declarations) {
        // A global of the library, such as NaN.
        if (await isLibrary(own, handle.path) || !snapshot.own(() => readable(handle.path))) return;
        const node = await handle.resolve();
        if (node?.kind === SyntaxKind.VariableDeclaration) declarations.push(node as VariableDeclaration);
      }
      const [declaration] = declarations;
      const statement = declaration?.parent.parent as VariableStatement | undefined;
      // Only a variable at the top level of a file, with JavaScript.
      if (!declaration || statement?.kind !== SyntaxKind.VariableStatement || statement.parent.kind !== SyntaxKind.SourceFile
        || statement.modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword)) return;
      const file = declaration.getSourceFile();
      const not = (why: string) => ({ problem: `${name} is not a qualified constant: ${why}` });
      let roots = [source];
      if (imported) {
        const walked = await follow(own, source, name);
        if ("problem" in walked) {
          // The forms of import that are not accepted.
          return /default import|export \*/.test(walked.problem) ? undefined : not(walked.problem);
        }
        if (walked.declaration.getSourceFile().fileName !== file.fileName || walked.declaration.pos !== declaration.pos) {
          return not("the compiler and the imports of the files give two different declarations");
        }
        if (outside(snapshot.root, file.fileName)) return not("its file is outside the project folder");
        const problem = await filesProblem(own, walked.way);
        if (problem) return not(problem);
        roots = walked.way.slice(1).map((passed) => passed.file);
      } else if (file.fileName !== source.fileName) return;
      if (symbol.declarations.length > 1) return { problem: `${name} has several declarations` };
      if ((declaration.parent.flags & NodeFlags.BlockScoped) !== NodeFlags.Const) return { problem: `${name} is not a constant` };
      const { initializer } = declaration;
      if (initializer && holdsObject(initializer)) return { problem: `${name} holds an object, whose fields can change` };
      const literal = initializer && await literalOf(initializer, own.checker, printsSeparatedLiterals);
      if (!literal) return { problem: `${name} is not initialized with a literal` };
      if ("problem" in literal) return { problem: `${name}: ${literal.problem}` };
      // The reader of a bundle reads of a name at most ten bytes for each unit of it (evidence/bundle.ts).
      if (/\\u\{[0-9a-fA-F]{7}/.test(file.text.slice(declaration.getStart(file), declaration.name.end))) {
        return { problem: `${name}: write each escape of its name with at most six digits` };
      }
      const problemOf = (values: boolean) => {
        const key = JSON.stringify([values, ...roots.map(({ fileName }) => fileName)]);
        let found_ = closed.get(key);
        if (!found_) closed.set(key, found_ = closedProblem(own, source, roots, values));
        return found_;
      };
      // Asked without function values first, so that the claim can say that it rests on them.
      let open = await problemOf(false);
      const held = open !== undefined && functionValues;
      if (held) open = await problemOf(true);
      if (open) return "why" in open ? not(open.why) : { problem: `${name} comes through ${open.runs}, which runs other code` };
      return {
        name,
        declaration: {
          name: (declaration.name as Identifier).text,
          file: relative(snapshot.root, file.fileName).split(sep).join("/"),
          span: snapshot.position(file.fileName, declaration.getStart(file), declaration.end),
        },
        ...literal,
        ...(held && { held }),
      };
    }

    // One verdict for each symbol, under each name that means it.
    const use = (symbol: Symbol, name: string, functionValues: boolean) => {
      const key = `${functionValues}:${symbol.id}:${name}`;
      let found = judged.get(key);
      if (!found) judged.set(key, found = judge(symbol, name, functionValues));
      return found;
    };

    return {
      async constants(functionValues = false) {
        const names: Identifier[] = [];
        // The symbol of the name in `{ N }` is the property; that of the value is asked for by itself.
        const shorthands = new Map<Identifier, Node>();
        some(fn, (node) => {
          if (node.kind === SyntaxKind.Identifier) names.push(node as Identifier);
          if (node.kind === SyntaxKind.ShorthandPropertyAssignment) {
            shorthands.set((node as ShorthandPropertyAssignment).name as Identifier, node);
          }
          return false;
        });
        const symbols = await own.checker.getSymbolAtLocation(names);
        for (const [i, id] of names.entries()) {
          const member = shorthands.get(id);
          if (member) symbols[i] = await own.checker.getShorthandAssignmentValueSymbol(member);
        }
        const found = new Map<number, ConstantUse>();
        for (const [i, id] of names.entries()) {
          const symbol = symbols[i];
          const one = symbol && symbol.flags & (SymbolFlags.Variable | SymbolFlags.Alias) ? await use(symbol, id.text, functionValues) : undefined;
          if (one) found.set(id.pos, one);
        }
        return found;
      },
      async valuesNamed(names, at) {
        const found: string[] = [];
        for (const name of names) {
          if (await own.checker.resolveName(name, SymbolFlags.Value | SymbolFlags.Alias, at)) found.push(name);
        }
        return found;
      },
      async constantsNamed(names, at, functionValues = false) {
        const found = new Map<string, ConstantUse>();
        for (const name of names) {
          const symbol = await own.checker.resolveName(name, SymbolFlags.Value | SymbolFlags.Alias, at);
          const one = symbol && symbol.flags & (SymbolFlags.Variable | SymbolFlags.Alias) ? await use(symbol, name, functionValues) : undefined;
          if (one) found.set(name, one);
        }
        return found;
      },
    };
  }

  // Where each target that was given out was found.
  const origins = new WeakMap<ProjectTarget, { own: Project; name: string }>();

  // The file behind an import or a re-export of `from`, when it is the one that the path itself names (rule 4
  // and the rule "Path"). Node reads the path as a URL, the compiler as a path with the options of the project.
  async function fileBehind(
    own: Project, from: SourceFile, statement: ImportDeclaration | ExportDeclaration,
  ): Promise<{ file: SourceFile; plain: string } | { problem: string }> {
    const path = specifierOf(statement);
    const quoted = JSON.stringify(path);
    if (!/^\.\.?\//.test(path)) return { problem: `${quoted} does not start with ./ or ../` };
    if (/\/(\.\.?)?$/.test(path)) return { problem: `the path ${quoted} names a folder, not a file: name the file in it` };
    const plain = resolve(dirname(from.fileName), path);
    let url: string | undefined;
    try {
      url = fileURLToPath(new URL(path, pathToFileURL(from.fileName)));
    } catch {
      // Such as an encoded slash in the name of a folder.
    }
    if (/[%?#\\]/.test(path) || url !== plain) return { problem: `Node reads the path ${quoted} as a URL, which can name another file` };
    const named = /\.m?ts$/.test(plain) ? [plain]
      : /\.m?js$/.test(plain) ? [plain.replace(/js$/, "ts")]
      : /\.([cm]?[jt]sx?|json)$/.test(plain) ? []
      : [`${plain}.ts`, join(plain, "index.ts")];
    const module = await own.program.getResolvedModuleFromModuleSpecifier(statement.moduleSpecifier as StringLiteral, from.fileName);
    const name = module?.resolvedFileName;
    if (name === undefined || !named.includes(name)) {
      return { problem: `the compiler does not take ${quoted} for the file that the path names` };
    }
    if (!snapshot.own(() => readable(name))) return { problem: `the compiler cannot read the file of ${quoted}` };
    const file = await own.program.getSourceFile(name);
    return file ? { file, plain } : { problem: `the file of ${quoted} is not a file of the project of the caller` };
  }

  // A file on the way: the function, and the path that led to its file.
  interface Passed { file: SourceFile; plain: string | undefined }

  // Rule 4: follows a name along the imports and re-exports, as Node binds them.
  async function follow(
    own: Project, caller: SourceFile, name: string, defaults = false,
  ): Promise<{ declaration: FunctionDeclaration | VariableDeclaration; way: Passed[]; byDefault: boolean } | { problem: string }> {
    // Only a call takes a default: of a module constant none is read.
    let byDefault = false;
    const way: Passed[] = [{ file: caller, plain: undefined }];
    let behind = boundIn(caller, name);
    for (let steps = 1; "hop" in behind; steps++) {
      const { statement, imported, typeOnly } = behind.hop;
      if (steps > MAX_STEPS) return { problem: `more than ${MAX_STEPS} imports and re-exports lead to it` };
      if (typeOnly || statement.attributes) return { problem: "an import or export on the way is for a type or has attributes" };
      if (imported === "default") {
        if (!defaults) return { problem: "it comes through a default import" };
        byDefault = true;
      }
      const next = await fileBehind(own, way.at(-1)!.file, statement);
      if ("problem" in next) return next;
      way.push(next);
      behind = exportedBy(next.file, imported);
    }
    return "problem" in behind ? behind : { declaration: behind.declaration, way, byDefault };
  }

  // Rule 7 for one file, without the rules on its path, which follow() applies. Once for each file: many
  // calls have the same files on their way.
  function fileProblem(own: Project, passed: Passed, caller: boolean): Promise<string | undefined> {
    const key = JSON.stringify([projects.indexOf(own), passed.file.fileName, passed.plain, caller]);
    let found = verdicts.get(key);
    if (!found) verdicts.set(key, found = judgeFile(own, passed, caller));
    return found;
  }

  async function judgeFile(own: Project, { file, plain }: Passed, caller: boolean): Promise<string | undefined> {
    const name = file.fileName;
    const written = relative(snapshot.root, name);
    const real = snapshot.own(() => files.realpath(name));
    if (installed(name) || installed(real)) return `${written} is in a package`;
    const format = await formatProblem(own, file, name, [name], real, packageType);
    if (format) return `${written}: ${format.why}`;
    if (real !== name) return `${written} is reached through a link, and Node goes on from the real path: ` +
      "write the file's real path in contracts.json";
    if (projects.slice(1).some((project) => project !== own &&
      (project.parsedCommandLine.fileNames as readonly string[]).some((entry) => realOf(entry) === real))) {
      return `${written} is listed by another referenced project`;
    }
    const directive = hidingDirectiveInSource(file)?.kind;
    if (directive) return `${written} hides type errors with @ts-${directive}`;
    const clash = await collision(own, name, (await emitted(own.program, name, file)).output);
    if (clash) return clash;
    if (caller) return;
    // Node can take another file for the path, or for the compiled file. Such a file has to be what the
    // compiler writes for this one.
    const others = new Set([plain!, name.replace(/\.(m?)ts$/, ".$1js")]);
    others.delete(name);
    for (const other of others) {
      if (!snapshot.own(() => files.fileExists(other))) continue;
      const text = snapshot.own(() => files.readFile(other));
      const { javascript } = await emitted(own.program, name, file);
      if (text === undefined || text !== javascript) {
        return `${relative(snapshot.root, other)} is beside ${written} and is not what the compiler writes for it`;
      }
    }
  }

  // Rule 7 for every file on the way, and that each is a module.
  async function filesProblem(own: Project, way: Passed[]): Promise<string | undefined> {
    // A declaration of the caller's own file is bound without any file on the way.
    if (way.length > 1) {
      for (const [i, passed] of way.entries()) {
        const problem = await fileProblem(own, passed, i === 0);
        if (problem) return problem;
      }
    }
    for (const { file } of way) {
      if (!isModule(file)) return `${relative(snapshot.root, file.fileName)} has no import and no export`;
    }
  }

  // Rules 6 and 7: nothing replaces the function, and Node reads every file on the way as the compiler does.
  async function wayProblem(own: Project, declaration: FunctionNode, way: Passed[]): Promise<string | undefined> {
    const problem = await filesProblem(own, way);
    if (problem) return problem;
    const file = declaration.getSourceFile();
    const written = relative(snapshot.root, file.fileName);
    const { runsAsScript } = await emitted(own.program, file.fileName, file);
    const [replaced] = await replacements(declaration, own.checker, {
      readable, runsAsScript, packageOf, runsAsCommonJs: (used) => runsAsCommonJs(own.program, used),
    });
    if (replaced) return `${written}: ${replaced.message}`;
    if (namesEval(file)) return `${written} uses the name eval`;
  }

  // The answers for a name in the file of a caller, by the symbol that the compiler gives it.
  const callees = new Map<string, CalleeName | { problem: string }>();

  // What closedProblem says for the callees that a function value holds, by project, caller and roots.
  const closedCalls = new Map<string, ReturnType<typeof closedProblem>>();
  async function callee(from: ProjectTarget, id: Identifier): Promise<CalleeName | { problem: string }> {
    const { own, name } = origins.get(from)!;
    const say = (why: string) => ({ problem: `${id.text} cannot be called: ${why}` });
    // Rule 3, by the compiler.
    let symbol = await own.checker.getSymbolAtLocation(id);
    if (symbol && symbol.flags & SymbolFlags.Alias) symbol = await own.checker.getAliasedSymbol(symbol);
    const [handle, second] = symbol?.declarations ?? [];
    if (!handle) return say("it is no function of the project");
    if (second) return say("it has several declarations");
    const key = JSON.stringify([from.relativePath, id.text, symbol!.id]);
    let found = callees.get(key);
    if (found) return found;
    const answer = async (): Promise<CalleeName | { problem: string }> => {
      if (!snapshot.own(() => readable(handle.path))) return say("the compiler cannot read its file");
      // A function declaration, or the declarator of a function value.
      const found = await handle.resolve();
      const value = found?.kind === SyntaxKind.VariableDeclaration ? functionValue(found as VariableDeclaration) : undefined;
      if (found?.kind !== SyntaxKind.FunctionDeclaration && !value) return say("it is not a function declaration");
      const declaration = value ?? found as FunctionDeclaration;
      if (!declaration.body) return say("it is declared without a body");
      // Every check of a callee needs its name, and contracts.json lists a target by it.
      if (!value && !(declaration as FunctionDeclaration).name) return say("it is a default export without a name");
      const bound = value ? declaratorOf(value) : found!;
      // Rules 4 and 5, by Viper-TS.
      const caller = (await own.program.getSourceFile(name))!;
      const walked = await follow(own, caller, id.text, true);
      if ("problem" in walked) return say(walked.problem);
      const file = declaration.getSourceFile().fileName;
      if (walked.declaration.getSourceFile().fileName !== file || walked.declaration.pos !== bound.pos) {
        return say("the compiler and the imports of the files give two different functions");
      }
      if (walked.declaration.kind !== bound.kind) return say("it is not a function declaration");
      const problem = await wayProblem(own, declaration, walked.way);
      if (problem) return say(problem);
      // No entry of contracts.json has "..".
      if (outside(snapshot.root, file)) return say("its file is outside the project folder, and contracts.json cannot name it");
      // A function value exists only when its file has run (design "When the value exists"): the files of a
      // constant, with the same checks.
      if (value) {
        const roots = walked.way.length === 1 ? [caller] : walked.way.slice(1).map((passed) => passed.file);
        const walk = JSON.stringify([projects.indexOf(own), caller.fileName, roots.map((root) => root.fileName)]);
        let closed = closedCalls.get(walk);
        if (!closed) closedCalls.set(walk, closed = closedProblem(own, caller, roots, true));
        const open = await closed;
        if (open) return say("why" in open ? open.why : `it comes through ${open.runs}, which runs other code`);
      }
      return {
        file: walked.way.length === 1 ? from.relativePath : relative(snapshot.root, file).split(sep).join("/"),
        symbol: nameOf(declaration).text,
        ...((value || walked.byDefault) && {
          rules: [...(value ? ["function-value"] : []), ...(walked.byDefault ? ["default-import"] : [])],
        }),
      };
    };
    callees.set(key, found = await answer());
    snapshot.check();
    return found;
  }

  // The specifiers that Node loads for a compiled file, or nothing when the text cannot be read.
  async function loadedBy(name: string, javascript: string): Promise<Set<string> | undefined> {
    if (crashesCompiler(javascript)) return undefined;
    const lease = await api.createSourceFile(`${name}.emitted.js`, javascript);
    try {
      return new Set(lease.sourceFile.statements.flatMap((statement) =>
        (statement.kind === SyntaxKind.ImportDeclaration || statement.kind === SyntaxKind.ExportDeclaration) &&
          (statement as ExportDeclaration).moduleSpecifier ? [specifierOf(statement as ExportDeclaration)] : []));
    } finally {
      await lease.dispose();
    }
  }

  // M4 design "Replay across files". The check of the compiled code itself is replay's.
  async function modulesOf(target: ProjectTarget, functionValues = false): Promise<ReplayModules | { reason: string }> {
    const { own, name } = origins.get(target)!;
    const modules: ReplayModules = { files: [], links: [] };
    const names = new Map([[name, "module.mjs"]]);
    const todo = [(await own.program.getSourceFile(name))!];
    // A list that grows while it is read is read to its end.
    for (const file of todo) {
      const written = relative(snapshot.root, file.fileName).split(sep).join("/");
      const not = (why: string) => ({ reason: `${written} ${why}` });
      if (file.text.length > MAX_REPLAY_FILE_LENGTH) return not("is longer than 1,048,576 UTF-16 units");
      if (!file.statements.every((statement) => replayable(statement, functionValues))) return not("has more than functions, types, named imports and named re-exports");
      if (file.statements.some(usesImport)) return not("uses import() or import.meta");
      const { javascript, output } = await emitted(own.program, file.fileName, file);
      if (javascript === undefined) return not("has no JavaScript from the compiler");
      const clash = await collision(own, file.fileName, output);
      if (clash) return { reason: clash };
      const loaded = await loadedBy(file.fileName, javascript);
      if (!loaded) return not("is compiled to JavaScript that cannot be read");
      const from = names.get(file.fileName)!;
      if (from !== "module.mjs") modules.files.push({ name: from, path: written, javascript });
      for (const specifier of loaded) {
        const statement = file.statements.find((one): one is ImportDeclaration | ExportDeclaration =>
          (one.kind === SyntaxKind.ImportDeclaration || one.kind === SyntaxKind.ExportDeclaration) &&
          (one as ExportDeclaration).moduleSpecifier !== undefined && specifierOf(one as ExportDeclaration) === specifier);
        if (!statement) return not(`is compiled to an import of ${JSON.stringify(specifier)}, which its source does not have`);
        const next = await fileBehind(own, file, statement);
        if ("problem" in next) return not(`imports what replay does not load: ${next.problem}`);
        const real = snapshot.own(() => files.realpath(next.file.fileName));
        // The compiler writes no JavaScript for a file of a package.
        if (installed(next.file.fileName) || installed(real)) return not("imports a file of a package");
        if (real !== next.file.fileName) return not("imports a file through a link");
        let to = names.get(next.file.fileName);
        if (to === undefined) {
          if (names.size >= MAX_REPLAY_FILES) return { reason: `the target's file reaches more than ${MAX_REPLAY_FILES} files` };
          names.set(next.file.fileName, to = `m${names.size}.mjs`);
          todo.push(next.file);
        }
        modules.links.push([from, specifier, to]);
      }
    }
    snapshot.check();
    // Each path under the name that the receipt and the folder source/ have for the file. They count from a
    // folder that holds every file, so a file of an approved folder outside the project has no ".." in it.
    const { projectPath } = snapshot.contents();
    for (const one of modules.files) one.path = join(projectPath, one.path);
    return modules;
  }

  const run = <T>(work: () => Promise<T>) => compiler.run(work).catch((error) => {
    throw clean(snapshot.root, library, error);
  });

  return {
    snapshot,
    target: (file, symbol) => run(() => find(file, symbol)),
    callee: (from, name) => run(() => callee(from, name)),
    modulesOf: (target, functionValues) => run(() => modulesOf(target, functionValues)),
    diagnostics: refused,
    analyze: run,
    analysisLeftMs: compiler.left,
    record: read,
    close,
  };
}
