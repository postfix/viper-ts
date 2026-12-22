// Runs the compiled function on inputs that satisfy the preconditions and compares what it did with the
// contract (design "Replay eligibility" and "Replay").
import { API } from "typescript/async";
import {
  ModifierFlags, SyntaxKind,
  type ExportDeclaration, type FunctionDeclaration, type ImportDeclaration, type MetaProperty, type NamedExports, type Node,
  type SourceFile,
} from "typescript/ast";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import { brokenClause, satisfies } from "../evaluate.ts";
import { watched, type ProjectTarget } from "../frontend/project.ts";
import type { FunctionIr } from "../lower/ir.ts";
import type { Outcome, ReplayRequest, ReplayResult } from "./container.ts";
import { readCounterexample } from "./model.ts";
import type { Replay, Value } from "./receipt.ts";
import { candidates } from "./witness.ts";

type Eligibility = { exportName: string } | { reason: string };

// Declarations that run nothing when the file is loaded.
function loadsNothing(statement: Node): boolean {
  switch (statement.kind) {
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.TypeAliasDeclaration:
    case SyntaxKind.InterfaceDeclaration:
      return true;
    case SyntaxKind.ImportDeclaration:
      return (statement as ImportDeclaration).importClause?.phaseModifier === SyntaxKind.TypeKeyword;
    case SyntaxKind.ExportDeclaration:
      return (statement as ExportDeclaration).moduleSpecifier === undefined;
    default:
      return false;
  }
}

// An `import` in any form. Without recursion, as parentheses nest freely.
function imports(file: SourceFile): boolean {
  const todo: Node[] = [file];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (node.kind === SyntaxKind.ImportKeyword || node.kind === SyntaxKind.ImportDeclaration ||
      node.kind === SyntaxKind.ImportEqualsDeclaration ||
      (node.kind === SyntaxKind.MetaProperty && (node as MetaProperty).keywordToken === SyntaxKind.ImportKeyword)) return true;
    node.forEachChild((child) => { todo.push(child); });
  }
  return false;
}

// The first name under which the JavaScript exports its function `symbol`.
function exportOf(file: SourceFile, symbol: string): string | undefined {
  const declared = file.statements.filter((statement) => statement.kind === SyntaxKind.FunctionDeclaration)
    .map((statement) => statement as FunctionDeclaration).filter(({ name }) => name?.text === symbol);
  if (declared.length !== 1) return undefined;
  for (const statement of file.statements) {
    if (statement === declared[0]) {
      const flags = (statement as FunctionDeclaration).modifierFlags;
      if (flags & ModifierFlags.Export) return flags & ModifierFlags.Default ? "default" : symbol;
    } else if (statement.kind === SyntaxKind.ExportDeclaration) {
      const list = (statement as ExportDeclaration).exportClause as NamedExports | undefined;
      const found = list?.elements?.find((element) => (element.propertyName ?? element.name).text === symbol);
      if (found) return found.name.text;
    }
  }
  return undefined;
}

// A folder that exists only for the compiler.
const MODULE = "/viper-ts-replay/module.ts";

// The JavaScript is parsed, not searched: a text search misses forms of `import` and finds it in strings.
// It is parsed as TypeScript, which reads emitted code the same way and takes nothing from comments.
async function readJavaScript(javascript: string, symbol: string, compiler?: string): Promise<Eligibility> {
  const fs: FileSystemCallbacks = {
    readFile: (path) => (path === MODULE ? javascript : undefined),
    fileExists: (path) => path === MODULE,
    directoryExists: (path) => path === "/viper-ts-replay",
    getAccessibleEntries: () => ({ files: [], directories: [], symlinks: [] }),
    realpath: serverFS.identity,
    stat: serverFS.fakeStat,
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };
  const api = new API({ cwd: "/", fs, runExternalCode: false, ...(compiler && { tsserverPath: compiler }) });
  return watched(api, async () => {
    const program = await api.createProgram([MODULE], { noLib: true, noResolve: true });
    const file = (await program.getSourceFile(MODULE))!;
    if ((await program.getSyntacticDiagnostics(MODULE)).length > 0) return { reason: "the compiled JavaScript cannot be read" };
    if (imports(file)) return { reason: "the compiled JavaScript contains an import" };
    const other = file.statements.some((statement) => statement.kind !== SyntaxKind.FunctionDeclaration &&
      !(statement.kind === SyntaxKind.ExportDeclaration && loadsNothing(statement)));
    if (other) return { reason: "the compiled JavaScript runs code when it is loaded" };
    const exportName = exportOf(file, symbol);
    return exportName === undefined ? { reason: `${symbol} is not exported` } : { exportName };
  });
}

// Whether loading the target's file runs no code of the project, and how the harness can call the target.
// A compiler that fails gives a ProjectError with COMPILER_FAILED.
export async function eligibility(
  { node, javascript, symbol }: Pick<ProjectTarget, "node" | "javascript" | "symbol">,
  compiler?: string,
): Promise<Eligibility> {
  if (!node.getSourceFile().statements.every(loadsNothing)) return { reason: "the file has more than functions and types" };
  if (javascript === undefined) return { reason: "the compiler wrote no JavaScript" };
  return readJavaScript(javascript, symbol, compiler);
}

export interface ReplayOptions {
  fn: FunctionIr;
  target: Pick<ProjectTarget, "node" | "javascript" | "symbol">;
  // Silicon's counterexamples from the main proof, in error order, and the parameters' Viper names.
  counterexamples: readonly Record<string, string>[];
  viperNames: readonly string[];
  // The input of the witness search, and the values of the witness file.
  witness?: Value[];
  userInputs: readonly Value[][];
  // An empty folder for the container. The caller deletes it.
  folder: string;
  // replayInContainer with its engine and image. Left out when there is no container program or image.
  run?: (request: ReplayRequest) => Promise<ReplayResult>;
  // Only tests pass another compiler.
  compiler?: string;
}

export interface ReplayRun {
  input: Value[];
  returned?: Value | { type: "other" };
  threw?: { name: string; message: string };
  noResult?: true;
  violates: string | null;
}

export interface ReplayReport {
  replay: Replay;
  // The content of replay.json, when a container ran.
  record?: { schemaVersion: 1; executionIdentity: ReplayResult["identity"]; runs: ReplayRun[] };
  // Why replay is unavailable or failed, for the target's diagnostics.
  problem?: string;
}

// The inputs to run, in order: each once, and only those that satisfy the preconditions.
function inputsOf({ fn, counterexamples, viperNames, witness, userInputs }: ReplayOptions): Value[][] {
  const model = fn.parameters.map(({ type }, i) => ({ name: viperNames[i]!, type }));
  const suggested = counterexamples.flatMap((counterexample) => {
    const input = readCounterexample(counterexample, model);
    return input ? [input] : [];
  });
  const seen = new Set<string>();
  const inputs: Value[][] = [];
  for (const list of [suggested, witness ? [witness] : [], userInputs, candidates(fn)]) {
    for (const input of list) {
      const key = input.map(({ value }) => String(value)).join();
      if (!seen.has(key) && satisfies(fn.requires, input)) inputs.push(input);
      seen.add(key);
    }
  }
  return inputs;
}

// What one input did. `violates` is undefined when it cannot be judged.
function judge(fn: FunctionIr, input: Value[], outcome: Outcome): string | null | undefined {
  if ("threw" in outcome) {
    // Any other error is one that the proof does not model.
    const { name, message } = outcome.threw;
    return name === "RangeError" && message === "Division by zero" ? "division-by-zero" : undefined;
  }
  const { returned } = outcome;
  return returned.type === fn.returnType ? brokenClause(fn.ensures, input, returned as Value) : undefined;
}

export async function replayTarget(options: ReplayOptions): Promise<ReplayReport> {
  const { fn, run, folder } = options;
  const unavailable = (problem: string): ReplayReport => ({ replay: { status: "unavailable" }, problem });
  const failed = (problem: string) => ({ replay: { status: "failed" as const }, problem });
  if (!run) return unavailable("Replay needs a container program and its image");
  const eligible = await eligibility(options.target, options.compiler);
  if ("reason" in eligible) return unavailable(`Replay does not run this file: ${eligible.reason}`);
  const inputs = inputsOf(options);
  if (inputs.length === 0) return { replay: { status: "no_violation_found" } };

  let ran: ReplayResult;
  try {
    ran = await run({ folder, module: Buffer.from(options.target.javascript!), export: eligible.exportName, inputs });
  } catch (error) {
    return failed(`Replay could not run: ${(error as Error).message}`);
  }

  let unjudged = 0;
  const runs = inputs.map((input, i): ReplayRun => {
    const outcome = ran.outcomes[i];
    const violates = outcome ? judge(fn, input, outcome) : undefined;
    if (violates === undefined) unjudged += 1;
    return { input, ...(outcome ?? { noResult: true }), violates: violates ?? null };
  });
  const record = { schemaVersion: 1 as const, executionIdentity: ran.identity, runs };

  // A violation in a complete result counts, whatever happened to the other inputs.
  const first = runs.find(({ violates }) => violates !== null);
  if (first) {
    const replay: Replay = {
      status: "violation_found",
      witness: first.input,
      // Only a value of the result type or a division by zero is judged as a violation.
      concreteOutcome: first.threw ? { threw: first.threw } : { returned: first.returned as Value },
      clauseId: first.threw ? null : first.violates,
      executionIdentity: ran.identity,
    };
    return { replay, record };
  }
  if (ran.failure !== null || unjudged > 0) {
    const why = ran.failure ?? "a result that cannot be judged";
    return { ...failed(`Replay did not finish: ${why} (${unjudged} of ${inputs.length} inputs without a usable result)`), record };
  }
  return { replay: { status: "no_violation_found" }, record };
}
