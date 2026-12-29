// Runs the compiled function on inputs that satisfy the preconditions and compares what it did with the
// contract (design "Replay eligibility" and "Replay").
import { isDeepStrictEqual } from "node:util";
import { baseOf, elementOf, isArray, type Nullish } from "../values.ts";
import { NOT_RUN, type Start } from "./invocations.ts";
import { setImmediate } from "node:timers/promises";
import { API } from "typescript/async";
import {
  ModifierFlags, SyntaxKind,
  type ExportDeclaration, type FunctionDeclaration, type ImportDeclaration, type MetaProperty, type NamedExports, type NamedImports, type Node,
  type SourceFile, type StringLiteral,
} from "typescript/ast";
import { statementOf, type FunctionNode } from "../frontend/functions.ts";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import { clientOptions, type CompilerStart } from "../confine.ts";
import { inputValues, clauseValue, falseAt, isDivisionByZero, isNegativeExponent, OutOfWork, resultOf, type RecordObject, Work } from "../evaluate.ts";
import { PADDING } from "../frontend/precheck.ts";
import { watched, type ProjectTarget } from "../frontend/project.ts";
import { sha256 } from "../hash.ts";
import { canonicalInput, checkInput, elementDomainsOf, followsFrom, heapText, inputText, isTooLarge, toFile, type FileInput, type Input, type Reference } from "./input.ts";
import { portableMessage } from "../terminal.ts";
import type { Parameter } from "../frontend/subset.ts";
import type { FunctionIr, Statement } from "../lower/ir.ts";
import type { Effects, Outcome, ReplayModules, ReplayRequest, ReplayResult } from "./container.ts";
import { traceFunction } from "./trace.ts";
import { readCounterexample, type ModelParameter } from "./model.ts";
import { allowedAccess, type Access, type CandidateInputs, type Replay, type Value } from "./receipt.ts";
import { candidates, prepareCandidates, satisfiesInTurns } from "./witness.ts";
import { constantStatement } from "../frontend/constants.ts";

// `addedExport` is the name of a line `export { name };` that the module gets behind the compiled JavaScript.
// `always` says why also for a target without a loop and a call, whose files are otherwise judged without a word.
type Eligibility = { exportName: string; addedExport?: string } | { reason: string; always?: true };

// Declarations that run nothing when the file is loaded.
function loadsNothing(statement: Node, functionValues = false): boolean {
  switch (statement.kind) {
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.TypeAliasDeclaration:
    case SyntaxKind.InterfaceDeclaration:
      return true;
    case SyntaxKind.VariableStatement:
      return constantStatement(statement, functionValues);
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

// Whether a statement brings in or passes on functions of another file by name: the one kind of import that a
// file may have when the other files are replayed with it (M4 design "Replay across files"). `path` says whether
// its specifier is allowed.
function named(statement: Node, path: (specifier: string) => boolean, functionValues: boolean): boolean {
  const allowed = ({ moduleSpecifier, attributes }: ImportDeclaration | ExportDeclaration) =>
    moduleSpecifier !== undefined && !attributes && path((moduleSpecifier as StringLiteral).text);
  if (statement.kind === SyntaxKind.ImportDeclaration) {
    const { importClause } = statement as ImportDeclaration;
    // A default import, alone or with named ones, only while function values are open: its callee needs them.
    return importClause !== undefined && importClause.phaseModifier === undefined &&
      (importClause.name ? functionValues && importClause.namedBindings?.kind !== SyntaxKind.NamespaceImport
        : importClause.namedBindings?.kind === SyntaxKind.NamedImports) && allowed(statement as ImportDeclaration);
  }
  return statement.kind === SyntaxKind.ExportDeclaration &&
    (statement as ExportDeclaration).exportClause?.kind === SyntaxKind.NamedExports && allowed(statement as ExportDeclaration);
}

const relative = (specifier: string) => specifier.startsWith("./") || specifier.startsWith("../");

// Whether the file has an import or a re-export that is there when it runs.
const importsFiles = ({ statements }: SourceFile) => statements.some((statement) =>
  (statement.kind === SyntaxKind.ImportDeclaration || statement.kind === SyntaxKind.ExportDeclaration) && !loadsNothing(statement));

// Whether an import or a re-export asks the other file for the name.
function asksFor(statement: Node, name: string): boolean {
  const clause = statement.kind === SyntaxKind.ImportDeclaration ? (statement as ImportDeclaration).importClause! : undefined;
  if (clause?.name && name === "default") return true;
  const elements = ((clause ? clause.namedBindings : (statement as ExportDeclaration).exportClause) as
    NamedImports | NamedExports | undefined)?.elements ?? [];
  return elements.some((element) => (element.propertyName ?? element.name).text === name);
}

// What a name in an export line can be.
const IDENTIFIER = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

// Whether an export list of the file has the name, also for a re-export, and not only for its type.
const exportsName = ({ statements }: SourceFile, name: string) => statements.some((statement) => {
  if (statement.kind !== SyntaxKind.ExportDeclaration) return false;
  const { isTypeOnly, exportClause } = statement as ExportDeclaration;
  return !isTypeOnly && exportClause?.kind === SyntaxKind.NamedExports &&
    (exportClause as NamedExports).elements.some((element) => !element.isTypeOnly && element.name.text === name);
});

// The first name under which the source exports the target, without the exports that only name its type.
// `target` is the one declaration of `symbol` in its file.
function exportOf(target: FunctionNode, symbol: string): string | undefined {
  // The statement that makes the function, which also has its export.
  const own = statementOf(target) as FunctionDeclaration;
  for (const statement of target.getSourceFile().statements) {
    if (statement.pos === own.pos) {
      const flags = own.modifierFlags;
      if (flags & ModifierFlags.Export) return flags & ModifierFlags.Default ? "default" : symbol;
    } else if (statement.kind === SyntaxKind.ExportDeclaration && !(statement as ExportDeclaration).isTypeOnly &&
      // A re-export names what another file declares.
      (statement as ExportDeclaration).moduleSpecifier === undefined) {
      const list = (statement as ExportDeclaration).exportClause as NamedExports | undefined;
      const found = list?.elements?.find((element) => !element.isTypeOnly && (element.propertyName ?? element.name).text === symbol);
      if (found) return found.name.text;
    }
  }
  return undefined;
}

// A folder that exists only for the compiler.
const FOLDER = "/viper-ts-replay";

// What the compiler itself added, such as an import of its helpers or a helper at the top of a file. The
// JavaScript is parsed as TypeScript, which can read it in another way than Node does: a project can use
// that inside a function body. So this check can only refuse, and what the project wrote is judged from
// its source. The additions of the compiler stand before any code of the project. `paths` has the specifiers
// that a file may import by name or re-export: those that lead to a file which is loaded with it.
// `target` has the specifiers of a file that lead to the target's file. None may ask it for `addedExport`: Node
// refuses to load a file that imports a name which is not exported, and with the added export it would load.
async function addedByCompiler(
  files: readonly { path: string | undefined; javascript: string; paths: ReadonlySet<string>; target: ReadonlySet<string> }[],
  addedExport: string | undefined, { analysisLimitMs, compiler, start, functionValues = false }: CheckOptions,
): Promise<Extract<Eligibility, { reason: string }> | undefined> {
  // Without type annotations a number literal stands nearer to the start than in the source, so the text
  // gets padding against the compiler's crash. Behind it, a shebang line would be a syntax error.
  const texts = new Map(files.map(({ javascript }, i) => [`${FOLDER}/module${i}.ts`, PADDING + javascript.replace(/^#!.*/, "")]));
  const fs: FileSystemCallbacks = {
    readFile: (path) => texts.get(path),
    fileExists: (path) => texts.has(path),
    directoryExists: (path) => path === FOLDER,
    getAccessibleEntries: () => ({ files: [], directories: [], symlinks: [] }),
    realpath: serverFS.identity,
    stat: serverFS.fakeStat,
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };
  const api = new API({ cwd: "/", fs, runExternalCode: false, ...clientOptions(start, compiler) });
  return watched(api, async () => {
    const program = await api.createProgram([...texts.keys()], { noLib: true, noResolve: true });
    for (const [i, path] of [...texts.keys()].entries()) {
      const file = (await program.getSourceFile(path))!;
      if ((await program.getSyntacticDiagnostics(path)).length > 0) return { reason: "the compiled JavaScript cannot be read" };
      const own = files[i]!;
      if (addedExport !== undefined && file.statements.some((statement) =>
        named(statement, (specifier) => own.target.has(specifier), functionValues) && asksFor(statement, addedExport))) {
        const who = own.path === undefined ? "its own file imports that name from itself" : `${own.path} imports that name from its file`;
        return { reason: `${addedExport} is not exported, and ${who}, which Node refuses`, always: true };
      }
      const linked = (statement: Node) => named(statement, (specifier) => files[i]!.paths.has(specifier), functionValues);
      const rest = file.statements.filter((statement) => !linked(statement));
      if (rest.some(imports)) return { reason: "the compiled JavaScript contains an import" };
      const other = rest.some((statement) => statement.kind !== SyntaxKind.FunctionDeclaration &&
        !(statement.kind === SyntaxKind.ExportDeclaration && loadsNothing(statement)) && !constantStatement(statement, functionValues));
      if (other) return { reason: "the compiled JavaScript runs code when it is loaded" };
    }
    return undefined;
  }, analysisLimitMs, start.started);
}

export interface CheckOptions {
  // How the compiler is started (R-SEC-03).
  start: CompilerStart;
  // What is left of the analysis time of the run.
  analysisLimitMs?: number;
  // Whether the gate of function values is open.
  functionValues?: boolean;
  // Only tests pass another compiler.
  compiler?: string;
}

// The checks below walk the whole file on the main thread without a pause, and at this length they take seconds.
const MAX_FILE_LENGTH = 1024 * 1024;

// Design "Replay across files": the files that replay loads, with the target's.
const MAX_FILES = 100;
const TOO_LONG = "the file is longer than 1,048,576 UTF-16 units";

// Whether loading the target's file runs no code of the project, and how the harness can call the target.
// The source tree, from which the compiler writes the JavaScript, decides what the project wrote and which
// name the target has. A compiler that fails gives a ProjectError with COMPILER_FAILED. With `modules`, the
// files that the target's file imports, named imports and re-exports by relative paths are allowed. Their
// sources are the matter of modulesOf, which gave them.
export async function eligibility(
  { node, javascript, symbol, runsAsScript, exportsValue }: Pick<ProjectTarget, "node" | "javascript" | "symbol" | "runsAsScript" | "exportsValue">,
  options: CheckOptions & { modules?: ReplayModules },
): Promise<Eligibility> {
  const { modules, functionValues = false } = options;
  const { statements, text } = node.getSourceFile();
  if (text.length > MAX_FILE_LENGTH) return { reason: TOO_LONG };
  if (!statements.every((statement) => loadsNothing(statement, functionValues) || (modules !== undefined && named(statement, relative, functionValues)))) {
    return { reason: "the file has more than functions and types" };
  }
  // An import declaration was judged above; every other statement is searched.
  if (statements.some((statement) => statement.kind !== SyntaxKind.ImportDeclaration && imports(statement))) {
    return { reason: "the file uses import() or import.meta" };
  }
  let exportName = exportOf(node, symbol);
  let addedExport: string | undefined;
  if (exportName === undefined) {
    // A second export of one name is a syntax error.
    if (exportsName(node.getSourceFile(), symbol) && await exportsValue(symbol)) {
      return { reason: `${symbol} is not exported, and the file exports something else under that name` };
    }
    // An added export would turn a script into a module, which runs in another way.
    if (runsAsScript || !IDENTIFIER.test(symbol)) return { reason: `${symbol} is not exported` };
    exportName = addedExport = symbol;
  }
  if (javascript === undefined) return { reason: "the compiler wrote no JavaScript" };
  if (modules && modules.files.length >= MAX_FILES) return { reason: `it needs more than ${MAX_FILES} files` };
  const files = [{ name: "module.mjs", path: undefined, javascript }, ...(modules?.files ?? [])];
  if (files.some((file) => file.javascript.length > MAX_FILE_LENGTH)) return { reason: TOO_LONG };
  const specifiers = (from: string, to?: string) => new Set(modules?.links.flatMap((link) =>
    (link[0] === from && (to === undefined || link[2] === to) ? [link[1]] : [])));
  const added = await addedByCompiler(files.map(({ name, path, javascript }) => ({
    path, javascript, paths: specifiers(name), target: specifiers(name, "module.mjs"),
  })), addedExport, options);
  return added ?? { exportName, ...(addedExport && { addedExport }) };
}

export interface ReplayOptions extends CheckOptions {
  fn: FunctionIr;
  target: Pick<ProjectTarget, "node" | "javascript" | "symbol" | "runsAsScript" | "exportsValue">;
  // Silicon's counterexamples from the main proof, in error order, and the parameters' Viper names.
  counterexamples: readonly Record<string, string>[];
  model: readonly ModelParameter[];
  inputDomain?: readonly Parameter[];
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
  // Set in a repeat, and told when the engine ran out of time before the container started. That is then no
  // failure of the container program, as a time limit of this computer says nothing about the bundle.
  late?: () => void;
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

export type Unsuggested = Exclude<NonNullable<CandidateInputs["unavailable"]>, "NOT_SEARCHED">;

export interface ReplayReport {
  replay: Replay;
  // The container start, for invocations.json, whether or not the container ran. A record needs it.
  start?: Start;
  // The inputs that replay chose, also when nothing ran them, and what each did: null where nothing usable
  // came back.
  inputs: Input[];
  outcomes: (Outcome | null)[];
  // Those of `inputs` that Silicon's counterexamples gave, in the order of `inputs`.
  suggested?: Input[];
  // Why `suggested` is empty, when it is.
  unsuggested?: Unsuggested;
  // The content of replay.json, when a container ran.
  record?: { schemaVersion: 2; executionIdentity: ExecutionIdentity; runs: ReplayRun[] };
  // Why replay is unavailable or failed, for the target's diagnostics.
  problem?: string;
  // Which key or range made the broken clause of a violation false, when a quantifier did.
  falseAt?: string;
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
  { fn, recorded, counterexamples, model, inputDomain, witness, userInputs, workBudget }: ReplayOptions,
): Promise<{ inputs: Input[]; suggested: Input[]; unsuggested: Unsuggested; notes: string[]; unchecked: boolean }> {
  const fromProver = counterexamples.flatMap((counterexample) => {
    const input = readCounterexample(counterexample, model, inputDomain);
    if (input === null) return [];
    // The replay loop reports oversized inputs without inspecting their domain.
    return !inputDomain || isTooLarge(input) || checkInput(input, inputDomain) === null ? [input] : [];
  });
  // By text, so that a recorded input that Silicon gives again counts as one of its own.
  const proverKeys = new Set(fromProver.filter((input) => !isTooLarge(input)).map((input) => sha256(canonicalInput(input))));
  const suggested: Input[] = [];
  // By the hash of each input, the work that checking it took.
  const seen = new Map<string, number>();
  const inputs: Input[] = [];
  let room = MAX_INPUT_TEXT;
  const notes = new Set<string>();
  // Why none of the prover's inputs is among them, as far as anything says.
  const unsuggested = (): Unsuggested => (!counterexamples.some((one) => one !== undefined) ? "NO_COUNTEREXAMPLE"
    : fromProver.length === 0 ? "VALUE_NOT_READ"
      : notes.has(UNCHECKED) ? "NOT_CHECKED"
        : fromProver.every(isTooLarge) || notes.has(LEFT_OUT) ? "TOO_LARGE" : "PRECONDITION_NOT_MET");
  const done = () => ({ inputs, suggested, unsuggested: unsuggested(), notes: [...notes], unchecked: notes.has(UNCHECKED) });
  await prepareCandidates(fn);
  for (const list of [recorded ? [recorded] : [], fromProver, witness ? [witness] : [], userInputs, candidates(fn)]) {
    const work = new Work(workBudget);
    try {
      for (const input of list) {
        // Counted before the text is joined, which for many long values is itself too much.
        if (isTooLarge(input)) {
          notes.add(SKIPPED);
          continue;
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
        const accepted = await satisfiesInTurns(fn.requires, input, work);
        seen.set(key, work.used - before);
        if (!accepted) continue;
        const size = inputText(input);
        if (size > room) {
          notes.add(LEFT_OUT);
          return done();
        }
        inputs.push(input);
        if (proverKeys.has(key)) suggested.push(input);
        room -= size;
      }
    } catch (error) {
      if (!(error instanceof OutOfWork)) throw error;
      notes.add(UNCHECKED);
    }
  }
  return done();
}

const MAX_HEAP_TEXT = 128 * 1024;
// The most accesses that the receipt schema takes. An outcome with more is not judged, as one with a longer heap.
export const MAX_ACCESSES = 2570;

// Whether a line can be judged by what it says about objects (design "Judging"). The harness prints a final heap,
// accesses and whether both runs agree for an input with objects, and none of them otherwise.
function completeEffects(fn: FunctionIr, input: Input, { heap, accesses, agree }: Outcome): boolean {
  const { objects } = input;
  if (objects.length === 0) return heap === undefined && accesses === undefined && agree === undefined;
  if (heap === undefined || accesses === undefined || agree !== true || accesses.length > MAX_ACCESSES) return false;
  const entry = new Map(objects.map((object) => [object.id, object]));
  // By object, the property names that were written.
  const written = new Map(objects.map(({ id }) => [id, new Set<string>()]));
  for (const { operation, object, field } of accesses) {
    const before = entry.get(object);
    if (operation === "other" || !before) return false;
    // Any property of an array can be read or written, but `length` only read; a record has the fields it has.
    if (before.elements ? field === "length" && operation === "write" : !Object.hasOwn(before.fields, field)) return false;
    if (operation === "write") written.get(object)!.add(field);
  }
  // The harness prints the objects in the order of the input.
  if (heap.length !== objects.length || heapText(heap) > MAX_HEAP_TEXT) return false;
  const byName = new Map(fn.fields.map((field) => [field.name, field]));
  const elements = elementDomainsOf(input, fn.parameters.map(({ type, nullable, literals, fields }) => (isArray(type)
    ? { type, element: elementOf(type), nullable, literals, fields: fields?.map((name) => byName.get(name)!) }
    : { type })));
  return heap.every((after, n) => {
    const before = objects[n]!;
    if (after.id !== before.id) return false;
    if (before.elements) {
      const domain = elements.get(before.id);
      return "length" in after && domain !== undefined && followsFrom(before, after, domain, written.get(before.id)!, entry);
    }
    const { fields } = after;
    if (!fields) return false;
    const names = Object.keys(before.fields);
    return Object.keys(fields).length === names.length && names.every((name) => {
      if (!Object.hasOwn(fields, name)) return false;
      const [was, is] = [before.fields[name]!, fields[name]!];
      // A field that changed without a write that was seen: the accesses are not complete.
      // A nullable field can end with another type of its domain than it began with.
      const field = byName.get(name);
      const kind = field?.nullable ? ([field.type, ...field.nullable] as string[]).includes(is.type) : is.type === was.type;
      return kind && (isDeepStrictEqual(is, was) || written.get(before.id)!.has(name));
    });
  });
}

// The first access that no effect allows. Both modes include reading, and `length` of an array needs none.
// Arguments that are one object share the effects on it, so a write through an alias of a writer is allowed.
function permitted(fn: FunctionIr, input: Input): (access: Access) => boolean {
  return allowedAccess(input, [
    ...fn.effects,
    ...(fn.elementEffects ?? []).map((effect) => ({ ...effect, elements: true as const })),
    ...(fn.elementFieldEffects ?? []).map((effect) => ({ ...effect, elements: true as const })),
  ]);
}

// The work for the judging of one result. Each result has its own, so that what is said of it does not depend
// on the other results or their order, which differ between verify and reproduce.
const RESULT_BUDGET = 500_000;

// `violates` is null when nothing was found broken, which `pastLimit` limits. `effect` is the access that no
// effect allows.
interface Judged { violates: string | null; effect?: Access; pastLimit?: true; falseAt?: string }

// Whether a line says enough to judge what one input did, and to compare it with its trace: everything about
// its objects, and a returned value of the result type that a receipt can hold.
export function judgeable(fn: FunctionIr, input: Input, outcome: Outcome): boolean {
  if (!completeEffects(fn, input, outcome)) return false;
  if ("threw" in outcome) return true;
  const { returned } = outcome;
  // Design "Limits": a longer value is not written into the receipt.
  return (returned.type === baseOf(fn.returnType) || fn.returnNullable?.includes(returned.type as Nullish) === true) && String(("value" in returned ? returned.value : "")).length <= MAX_RETURNED_TEXT;
}

// What one input did, or undefined when it cannot be judged. `explain` asks why a clause is false, which only the
// report of the first violation says.
async function judge(fn: FunctionIr, input: Input, outcome: Outcome, work: Work, explain: boolean): Promise<Judged | undefined> {
  if (!judgeable(fn, input, outcome)) return undefined;
  if ("threw" in outcome) {
    // Node's message of a negative exponent names no operator: the violation counts only where the trace of the
    // input raises to one.
    if (isNegativeExponent(outcome.threw)) {
      return traceFunction(fn, input, work).end === "negative-exponent" ? { violates: "negative-exponent" } : undefined;
    }
    // Any other error is one that the proof does not model.
    return isDivisionByZero(outcome.threw) ? { violates: "division-by-zero" } : undefined;
  }
  const { returned } = outcome;
  const allowed = permitted(fn, input);
  // Clause by clause, each after a turn of the event loop, as in the search. Past the limit of work the clauses
  // say nothing, but an access that the effects do not allow is still one.
  let pastLimit: true | undefined;
  if (fn.ensures.length > 0) {
    try {
      const { args: values, objects } = inputValues(input, outcome.heap ?? [], work);
      const ids = new Map([...objects].map(([id, object]) => [object, id]));
      const fieldAllowed = (object: RecordObject, field: string) =>
        allowed({ operation: "read", object: ids.get(object)!, field });
      const result = resultOf(returned as Value);
      for (const clause of fn.ensures) {
        await setImmediate();
        if (clauseValue(clause, values, work, result, fieldAllowed) !== false) continue;
        // With a budget of its own: finding why can take much more work than the clause did.
        const at = explain ? falseAt(clause, values, new Work(), result, fieldAllowed) : undefined;
        return { violates: clause.id, ...(at && { falseAt: at }) };
      }
    } catch (error) {
      if (!(error instanceof OutOfWork)) throw error;
      pastLimit = true;
    }
  }
  const effect = (outcome.accesses as Access[] | undefined)?.find((access) => !allowed(access));
  const limited = pastLimit && { pastLimit };
  return effect ? { violates: "undeclared-access", effect, ...limited } : { violates: null, ...limited };
}

// Whether the target has a loop or a call: then its claim has the profile m4, whose receipt names every file
// that a replay wrote.
function hasLoopOrCall({ body, callees }: FunctionIr): boolean {
  const loops = (statements: readonly Statement[]): boolean => statements.some((statement) => statement.kind === "loop" ||
    (statement.kind === "if" && (loops(statement.thenBody) || loops(statement.elseBody))));
  return callees.length > 0 || loops(body);
}

export async function replayTarget(options: ReplayOptions): Promise<ReplayReport> {
  const { fn, run, folder } = options;
  // Chosen first: the trace of a target with a loop or a call needs them also when nothing runs.
  const { inputs, suggested, unsuggested, notes, unchecked } = await inputsOf(options);
  let outcomes: (Outcome | null)[] = inputs.map(() => null);
  const unavailable = (problem: string): ReplayReport => ({ replay: { status: "unavailable" }, inputs, suggested, unsuggested, outcomes, problem });
  const failed = (problem: string): ReplayReport => ({ replay: { status: "failed" }, inputs, suggested, unsuggested, outcomes, problem });
  const unconfined = (problem: string) => ({ ...failed(problem), confinementFailure: problem });
  if (!run && !options.broken) return unavailable("Replay needs a container program and its image");
  // M3 knows neither of the two. A run of another target without an imported file stays as it was.
  const inM4 = hasLoopOrCall(fn);
  const notEligible = (reason: string) => unavailable(`${NOT_RUN}${reason}`);
  let modules: ReplayModules | undefined;
  let eligible: Eligibility | undefined;
  if (options.modules && importsFiles(options.target.node.getSourceFile())) {
    const found = await options.modules();
    const across: Eligibility = "reason" in found ? found : await eligibility(options.target, { ...options, modules: found });
    if (!("reason" in across)) [modules, eligible] = [found as ReplayModules, across];
    // A target with a loop or a call is told why its files cannot be loaded. For another one a refusal is as in M3.
    else if (inM4 || across.always) return notEligible(across.reason);
  }
  eligible ??= await eligibility(options.target, { ...options, modules: undefined });
  if ("reason" in eligible) return notEligible(eligible.reason);
  let start: Start | undefined;
  const noted = (report: ReplayReport): ReplayReport => {
    const problem = [report.problem, ...notes].filter(Boolean).join(". ");
    return { ...report, ...(start && { start }), ...(problem && { problem }) };
  };
  // Inputs that were not checked can hold a violation, so replay has then not finished.
  if (inputs.length === 0) return noted({ replay: { status: unchecked ? "failed" : "no_violation_found" }, inputs, unsuggested, outcomes });
  if (!run) return noted(unconfined("The container program cannot run a confined container"));

  let ran: ReplayResult;
  try {
    // The bytes of the compiler stay in front, and the added line stands alone behind them.
    const added = eligible.addedExport === undefined ? "" : `\nexport { ${eligible.addedExport} };\n`;
    const module = Buffer.from(`${options.target.javascript!}${added}`);
    ran = await run({ folder, module, export: eligible.exportName, inputs: inputs.map(toFile), ...(modules && { modules }) });
    start = ran.start;
  } catch (error) {
    // The container program is the only one that replay starts.
    const started = (error as NodeJS.ErrnoException).syscall?.startsWith("spawn");
    const what = started ? "containerPath in the host configuration cannot be started: " : "";
    return noted(unconfined(`Replay could not run: ${what}${portableMessage(error)}`));
  }

  // Nothing is known to have run, so there is no execution to identify and nothing to record.
  if (!ran.started) {
    const late = ran.engineFailed && ran.failure === "timeout" ? options.late : undefined;
    late?.();
    const report = ran.engineFailed && !late ? unconfined : failed;
    return noted(report(`Replay did not finish: ${ran.failure}, and it is not confirmed that the container started`));
  }

  outcomes = inputs.map((_, i) => ran.outcomes[i] ?? null);
  // The files are named for a loop, a call or a file of the project that is loaded. Else the identity is what
  // it was in M3. A stand-in can give an empty list.
  const { files, ...plain } = ran.identity;
  const identity: ExecutionIdentity = {
    ...((inM4 || modules?.files.length) && files.length > 0 ? ran.identity : plain),
    ...(eligible.addedExport !== undefined && { addedExport: eligible.addedExport }),
  };

  let unjudged = 0;
  const runs: ReplayRun[] = [];
  let first: { run: ReplayRun; effect?: Access; falseAt?: string } | undefined;
  for (const [i, input] of inputs.entries()) {
    await setImmediate();
    const outcome = ran.outcomes[i];
    const judged = outcome
      ? await judge(fn, input, outcome, new Work(options.resultBudget ?? RESULT_BUDGET), first === undefined) : undefined;
    if (judged?.pastLimit && !notes.includes(UNJUDGED)) notes.push(UNJUDGED);
    if (judged === undefined || (judged.pastLimit && judged.violates === null)) unjudged += 1;
    const one: ReplayRun = {
      input: toFile(input), ...(outcome ?? { noResult: true }), violates: judged?.violates ?? null,
      ...(judged?.pastLimit && { pastLimit: true }),
    };
    runs.push(one);
    if (one.violates !== null) first ??= { run: one, effect: judged!.effect, falseAt: judged!.falseAt };
  }
  const record = { schemaVersion: 2 as const, executionIdentity: identity, runs };

  // A violation in a complete result counts, whatever happened to the other inputs.
  if (first) {
    const { run: { input, returned, threw, heap, accesses, violates }, effect, falseAt: at } = first;
    const replay: Replay = {
      status: "violation_found",
      witness: input,
      // Only a value of the result type, a division by zero or a negative exponent is judged as a violation. A result of a target with
      // records comes with its final heap and accesses, which are complete then.
      concreteOutcome: threw ? { threw }
        : { returned: returned as Value, ...(heap && { heap, accesses: accesses as Access[] }) },
      // A thrown error and an undeclared access break no clause.
      clauseId: threw || effect ? null : violates,
      ...(effect && { effect }),
      executionIdentity: identity,
    };
    return noted({ replay, inputs, outcomes, record, ...(at && { falseAt: at }) });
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
