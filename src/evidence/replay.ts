// Runs the compiled function on inputs that satisfy the preconditions and compares what it did with the
// contract (design "Replay eligibility" and "Replay").
import { setImmediate } from "node:timers/promises";
import { API } from "typescript/async";
import {
  ModifierFlags, SyntaxKind,
  type ExportDeclaration, type FunctionDeclaration, type ImportDeclaration, type MetaProperty, type NamedExports, type Node,
  type SourceFile,
} from "typescript/ast";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import { argumentsOf, clauseValue, isDivisionByZero, OutOfWork, resultOf, Work } from "../evaluate.ts";
import { PADDING } from "../frontend/precheck.ts";
import { watched, type ProjectTarget } from "../frontend/project.ts";
import { sha256 } from "../hash.ts";
import { canonicalInput, heapText, inputText, isTooLarge, toFile, type FileInput, type Input, type Reference } from "./input.ts";
import { portableMessage } from "../terminal.ts";
import type { FunctionIr } from "../lower/ir.ts";
import type { Effects, Outcome, ReplayModules, ReplayRequest, ReplayResult } from "./container.ts";
import { readCounterexample, type ModelParameter } from "./model.ts";
import type { Access, Replay, Value } from "./receipt.ts";
import { candidates, satisfiesInTurns } from "./witness.ts";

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

// An `import` that can run: the keyword, a declaration or import.meta. An `import("...")` in a type is
// another kind of node. Without recursion, as parentheses nest freely.
function imports(root: Node): boolean {
  const todo: Node[] = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (node.kind === SyntaxKind.ImportKeyword || node.kind === SyntaxKind.ImportDeclaration ||
      node.kind === SyntaxKind.ImportEqualsDeclaration ||
      (node.kind === SyntaxKind.MetaProperty && (node as MetaProperty).keywordToken === SyntaxKind.ImportKeyword)) return true;
    node.forEachChild((child) => { todo.push(child); });
  }
  return false;
}

// The first name under which the source exports the target, without the exports that only name its type.
// `target` is the one declaration of `symbol` in its file.
function exportOf(target: FunctionDeclaration, symbol: string): string | undefined {
  for (const statement of target.getSourceFile().statements) {
    if (statement.pos === target.pos) {
      const flags = target.modifierFlags;
      if (flags & ModifierFlags.Export) return flags & ModifierFlags.Default ? "default" : symbol;
    } else if (statement.kind === SyntaxKind.ExportDeclaration && !(statement as ExportDeclaration).isTypeOnly) {
      const list = (statement as ExportDeclaration).exportClause as NamedExports | undefined;
      const found = list?.elements?.find((element) => !element.isTypeOnly && (element.propertyName ?? element.name).text === symbol);
      if (found) return found.name.text;
    }
  }
  return undefined;
}

// A folder that exists only for the compiler.
const MODULE = "/viper-ts-replay/module.ts";

// What the compiler itself added, such as an import of its helpers or a helper at the top of the file. The
// JavaScript is parsed as TypeScript, which can read it in another way than Node does: a project can use
// that inside a function body. So this check can only refuse, and what the project wrote is judged from
// its source. The additions of the compiler stand before any code of the project.
async function addedByCompiler(javascript: string, { analysisLimitMs, compiler }: CheckOptions): Promise<string | undefined> {
  // Without type annotations a number literal stands nearer to the start than in the source, so the text
  // gets padding against the compiler's crash. Behind it, a shebang line would be a syntax error.
  const text = PADDING + javascript.replace(/^#!.*/, "");
  const fs: FileSystemCallbacks = {
    readFile: (path) => (path === MODULE ? text : undefined),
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
    if ((await program.getSyntacticDiagnostics(MODULE)).length > 0) return "the compiled JavaScript cannot be read";
    if (imports(file)) return "the compiled JavaScript contains an import";
    const other = file.statements.some((statement) => statement.kind !== SyntaxKind.FunctionDeclaration &&
      !(statement.kind === SyntaxKind.ExportDeclaration && loadsNothing(statement)));
    return other ? "the compiled JavaScript runs code when it is loaded" : undefined;
  }, analysisLimitMs);
}

export interface CheckOptions {
  // What is left of the analysis time of the run.
  analysisLimitMs?: number;
  // Only tests pass another compiler.
  compiler?: string;
}

// The checks below walk the whole file on the main thread without a pause, and at this length they take seconds.
const MAX_FILE_LENGTH = 1024 * 1024;

// Whether loading the target's file runs no code of the project, and how the harness can call the target.
// The source tree, from which the compiler writes the JavaScript, decides what the project wrote and which
// name the target has. A compiler that fails gives a ProjectError with COMPILER_FAILED.
export async function eligibility(
  { node, javascript, symbol }: Pick<ProjectTarget, "node" | "javascript" | "symbol">,
  options: CheckOptions = {},
): Promise<Eligibility> {
  const { statements, text } = node.getSourceFile();
  if (text.length > MAX_FILE_LENGTH) return { reason: "the file is longer than 1,048,576 UTF-16 units" };
  if (!statements.every(loadsNothing)) return { reason: "the file has more than functions and types" };
  // An `import type` declaration runs nothing; every other statement is searched.
  if (statements.some((statement) => statement.kind !== SyntaxKind.ImportDeclaration && imports(statement))) {
    return { reason: "the file uses import() or import.meta" };
  }
  const exportName = exportOf(node, symbol);
  if (exportName === undefined) return { reason: `${symbol} is not exported` };
  if (javascript === undefined) return { reason: "the compiler wrote no JavaScript" };
  const added = await addedByCompiler(javascript, options);
  return added === undefined ? { exportName } : { reason: added };
}

export interface ReplayOptions extends CheckOptions {
  fn: FunctionIr;
  target: Pick<ProjectTarget, "node" | "javascript" | "symbol">;
  // Silicon's counterexamples from the main proof, in error order, and the parameters' Viper names.
  counterexamples: readonly Record<string, string>[];
  model: readonly ModelParameter[];
  // The input of the witness search, and those of the witness file.
  witness?: Input;
  userInputs: readonly Input[];
  // An empty folder for the container. The caller deletes it.
  folder: string;
  // The witness of a recorded violation, which reproduce tries before every other input. Its values
  // have the types of the parameters.
  recorded?: Input;
  // replayInContainer with its engine and image. Left out when there is no container program or image.
  run?: (request: ReplayRequest) => Promise<ReplayResult>;
  // The files to load, for a target whose callees are in other files. Asked for only when replay needs them.
  modules?: () => Promise<ReplayModules | { reason: string }>;
  // There is a container program, and it cannot start a container or cannot confine one.
  broken?: boolean;
  // The work that each source of inputs has, and that the judging of each result has. Only tests pass them.
  workBudget?: number;
  resultBudget?: number;
}

export interface ReplayRun extends Effects {
  input: FileInput;
  returned?: Value | { type: "other" };
  threw?: { name: string; message: string };
  noResult?: true;
  violates: string | null;
  // The postconditions were past the limit of work, so `violates` does not say what they are on this result.
  pastLimit?: true;
}

type ExecutionIdentity = NonNullable<Replay["executionIdentity"]>;

export interface ReplayReport {
  replay: Replay;
  // The inputs that replay chose, and what each did: null where nothing usable came back. Empty when replay
  // ended before it chose them.
  inputs: Input[];
  outcomes: (Outcome | null)[];
  // The content of replay.json, when a container ran.
  record?: { schemaVersion: 2; executionIdentity: ExecutionIdentity; runs: ReplayRun[] };
  // Why replay is unavailable or failed, for the target's diagnostics.
  problem?: string;
  // Set when the replay was due and the container program failed, not the project's code.
  confinementFailure?: string;
}

// Design "Limits": the text of all inputs of a target, counted as for one input.
const MAX_INPUT_TEXT = 8 * 1024 * 1024;
const MAX_RETURNED_TEXT = 128 * 1024;
const LEFT_OUT = "Some replay inputs were left out: together their text is longer than 8 MiB";
const SKIPPED = "Replay inputs longer than 128 KiB were skipped";
const UNCHECKED = "Some replay inputs were left out: checking the preconditions needs more than the limit of evaluation work";
const UNJUDGED = "Some results were not judged: checking the postconditions needs more than the limit of evaluation work";

// The inputs to run, in order: each once, and only those that satisfy the preconditions, until one no longer fits.
// An input that is too long by itself is skipped. `notes` says what is missing, and `unchecked` that the limit of
// work ended a source of inputs.
async function inputsOf(
  { fn, recorded, counterexamples, model, witness, userInputs, workBudget }: ReplayOptions,
): Promise<{ inputs: Input[]; notes: string[]; unchecked: boolean }> {
  const suggested = counterexamples.flatMap((counterexample) => {
    const input = readCounterexample(counterexample, model);
    return input ? [input] : [];
  });
  // By the hash of each input, the work that checking it took.
  const seen = new Map<string, number>();
  const inputs: Input[] = [];
  let room = MAX_INPUT_TEXT;
  const notes = new Set<string>();
  const done = () => ({ inputs, notes: [...notes], unchecked: notes.has(UNCHECKED) });
  for (const list of [recorded ? [recorded] : [], suggested, witness ? [witness] : [], userInputs, candidates(fn)]) {
    const work = new Work(workBudget);
    try {
      for (const input of list) {
        // Counted before the text is joined, which for many long values is itself too much.
        if (isTooLarge(input)) {
          notes.add(SKIPPED);
          continue;
        }
        const size = inputText(input);
        if (size > room) {
          notes.add(LEFT_OUT);
          return done();
        }
        // Only the hash is kept: an input that does not run takes no room, but its text can be megabytes.
        const key = sha256(canonicalInput(input));
        const cost = seen.get(key);
        if (cost !== undefined) {
          // Counted again, so that each source ends at the same input whatever the sources before it had:
          // Silicon's inputs can differ from one run to the next.
          work.charge(cost);
          continue;
        }
        const before = work.used;
        if (await satisfiesInTurns(fn.requires, input, work)) {
          inputs.push(input);
          room -= size;
        }
        seen.set(key, work.used - before);
      }
    } catch (error) {
      if (!(error instanceof OutOfWork)) throw error;
      notes.add(UNCHECKED);
    }
  }
  return done();
}

const MAX_HEAP_TEXT = 128 * 1024;

// Whether a line can be judged by what it says about objects (design "Judging"). The harness prints a final heap,
// accesses and whether both runs agree for an input with objects, and none of them otherwise.
function completeEffects({ objects }: Input, { heap, accesses, agree }: Outcome): boolean {
  if (objects.length === 0) return heap === undefined && accesses === undefined && agree === undefined;
  if (heap === undefined || accesses === undefined || agree !== true) return false;
  const entry = new Map(objects.map(({ id, fields }) => [id, fields]));
  const written = new Set<string>();
  for (const { operation, object, field } of accesses) {
    const fields = entry.get(object);
    if (operation === "other" || !fields || !Object.hasOwn(fields, field)) return false;
    if (operation === "write") written.add(JSON.stringify([object, field]));
  }
  // The harness prints the objects in the order of the input.
  if (heap.length !== objects.length || heapText(heap) > MAX_HEAP_TEXT) return false;
  return heap.every(({ id, fields }, n) => {
    const before = objects[n]!;
    const names = Object.keys(before.fields);
    return id === before.id && Object.keys(fields).length === names.length && names.every((name) => {
      if (!Object.hasOwn(fields, name)) return false;
      const [was, is] = [before.fields[name]!, fields[name]!];
      // A field that changed without a write that was seen: the accesses are not complete.
      return is.type === was.type && (is.value === was.value || written.has(JSON.stringify([id, name])));
    });
  });
}

// The first access that no effect allows. Both modes include reading. Arguments that are one object share the
// effects on it, so a write through an alias of a writer is allowed.
function undeclared(fn: FunctionIr, input: Input, accesses: NonNullable<Effects["accesses"]>): Access | undefined {
  return (accesses as Access[]).find(({ operation, object, field }) => !fn.effects.some((effect) =>
    effect.field === field && (input.arguments[effect.parameter] as Reference).ref === object &&
    (operation === "read" || effect.mode === "write")));
}

// The work for the judging of one result. Each result has its own, so that what is said of it does not depend
// on the other results or their order, which differ between verify and reproduce.
const RESULT_BUDGET = 500_000;

// `violates` is null when nothing was found broken, which `pastLimit` limits. `effect` is the access that no
// effect allows.
interface Judged { violates: string | null; effect?: Access; pastLimit?: true }

// What one input did, or undefined when it cannot be judged.
async function judge(fn: FunctionIr, input: Input, outcome: Outcome, work: Work): Promise<Judged | undefined> {
  if (!completeEffects(input, outcome)) return undefined;
  if ("threw" in outcome) {
    // Any other error is one that the proof does not model.
    return isDivisionByZero(outcome.threw) ? { violates: "division-by-zero" } : undefined;
  }
  const { returned } = outcome;
  // Design "Limits": a longer value is not written into the receipt.
  if (returned.type !== fn.returnType || String((returned as Value).value).length > MAX_RETURNED_TEXT) return undefined;
  // Clause by clause, each after a turn of the event loop, as in the search. Past the limit of work the clauses
  // say nothing, but an access that the effects do not allow is still one.
  let pastLimit: true | undefined;
  if (fn.ensures.length > 0) {
    try {
      const values = argumentsOf(input, outcome.heap ?? [], work);
      const result = resultOf(returned as Value);
      for (const clause of fn.ensures) {
        await setImmediate();
        if (clauseValue(clause, values, work, result) === false) return { violates: clause.id };
      }
    } catch (error) {
      if (!(error instanceof OutOfWork)) throw error;
      pastLimit = true;
    }
  }
  const effect = undeclared(fn, input, outcome.accesses ?? []);
  const limited = pastLimit && { pastLimit };
  return effect ? { violates: "undeclared-access", effect, ...limited } : { violates: null, ...limited };
}

export async function replayTarget(options: ReplayOptions): Promise<ReplayReport> {
  const { fn, run, folder } = options;
  const unavailable = (problem: string): ReplayReport => ({ replay: { status: "unavailable" }, inputs: [], outcomes: [], problem });
  let inputs: Input[] = [];
  let outcomes: (Outcome | null)[] = [];
  const failed = (problem: string): ReplayReport => ({ replay: { status: "failed" }, inputs, outcomes, problem });
  const unconfined = (problem: string) => ({ ...failed(problem), confinementFailure: problem });
  if (!run && !options.broken) return unavailable("Replay needs a container program and its image");
  const eligible = await eligibility(options.target, options);
  if ("reason" in eligible) return unavailable(`Replay does not run this file: ${eligible.reason}`);
  const chosen = await inputsOf(options);
  const { notes, unchecked } = chosen;
  inputs = chosen.inputs;
  outcomes = inputs.map(() => null);
  const noted = (report: ReplayReport): ReplayReport => {
    const problem = [report.problem, ...notes].filter(Boolean).join(". ");
    return problem ? { ...report, problem } : report;
  };
  // Inputs that were not checked can hold a violation, so replay has then not finished.
  if (inputs.length === 0) return noted({ replay: { status: unchecked ? "failed" : "no_violation_found" }, inputs, outcomes });
  if (!run) return noted(unconfined("The container program cannot run a confined container"));

  let ran: ReplayResult;
  try {
    const module = Buffer.from(options.target.javascript!);
    ran = await run({ folder, module, export: eligible.exportName, inputs: inputs.map(toFile) });
  } catch (error) {
    // The container program is the only one that replay starts.
    const started = (error as NodeJS.ErrnoException).syscall?.startsWith("spawn");
    const what = started ? "containerPath in the host configuration cannot be started: " : "";
    return noted(unconfined(`Replay could not run: ${what}${portableMessage(error)}`));
  }

  // Nothing is known to have run, so there is no execution to identify and nothing to record.
  if (!ran.started) {
    const report = ran.engineFailed ? unconfined : failed;
    return noted(report(`Replay did not finish: ${ran.failure}, and it is not confirmed that the container started`));
  }

  outcomes = inputs.map((_, i) => ran.outcomes[i] ?? null);
  // Without other files the identity is what it was before there could be any.
  const { files, ...plain } = ran.identity;
  const identity: ExecutionIdentity = files.length > 0 ? ran.identity : plain;

  let unjudged = 0;
  const runs: ReplayRun[] = [];
  let first: { run: ReplayRun; effect?: Access } | undefined;
  for (const [i, input] of inputs.entries()) {
    await setImmediate();
    const outcome = ran.outcomes[i];
    const judged = outcome ? await judge(fn, input, outcome, new Work(options.resultBudget ?? RESULT_BUDGET)) : undefined;
    if (judged?.pastLimit && !notes.includes(UNJUDGED)) notes.push(UNJUDGED);
    if (judged === undefined || (judged.pastLimit && judged.violates === null)) unjudged += 1;
    const one: ReplayRun = {
      input: toFile(input), ...(outcome ?? { noResult: true }), violates: judged?.violates ?? null,
      ...(judged?.pastLimit && { pastLimit: true }),
    };
    runs.push(one);
    if (one.violates !== null) first ??= { run: one, effect: judged!.effect };
  }
  const record = { schemaVersion: 2 as const, executionIdentity: identity, runs };

  // A violation in a complete result counts, whatever happened to the other inputs.
  if (first) {
    const { run: { input, returned, threw, heap, accesses, violates }, effect } = first;
    const replay: Replay = {
      status: "violation_found",
      witness: input,
      // Only a value of the result type or a division by zero is judged as a violation. A result of a target with
      // records comes with its final heap and accesses, which are complete then.
      concreteOutcome: threw ? { threw }
        : { returned: returned as Value, ...(heap && { heap, accesses: accesses as Access[] }) },
      // A division and an undeclared access break no clause.
      clauseId: threw || effect ? null : violates,
      ...(effect && { effect }),
      executionIdentity: identity,
    };
    return noted({ replay, inputs, outcomes, record });
  }
  if (ran.failure !== null || unjudged > 0 || unchecked) {
    const why = ran.failure ?? (unjudged > 0 ? "a result that cannot be judged" : "inputs that were not checked");
    // Inputs that were not checked were not run, so no count of results says anything about them.
    const count = ran.failure !== null || unjudged > 0 ? ` (${unjudged} of ${inputs.length} inputs without a usable result)` : "";
    const report = failed(`Replay did not finish: ${why}${count}`);
    return noted({ ...report, replay: { status: "failed", executionIdentity: identity }, record });
  }
  return noted({ replay: { status: "no_violation_found", executionIdentity: identity }, inputs, outcomes, record });
}
