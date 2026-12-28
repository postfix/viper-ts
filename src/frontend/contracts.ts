// Reads contracts.json and checks its clauses. A clause is only parsed, never run.
import { API } from 'typescript/async';
import {
  SyntaxKind, type CallExpression, type ElementAccessExpression, type Expression, type ExpressionStatement, type Identifier, type Node,
  type NonNullExpression, type ParenthesizedExpression, type PropertyAccessExpression, type SourceFile,
} from 'typescript/ast';
import { serverFS, type FileSystemCallbacks } from 'typescript/fs';
import { quantifierOf, ruleOn } from '../lower/lower.ts';
import { JsonInputError, loadSchema, parseProjectJson } from '../json.ts';
import { arrayOf, type Nullish, type ValueType } from '../values.ts';
import { constantRules, type Constant, type ConstantUse } from './constants.ts';
import { covers } from './effects.ts';
import { quantifiers } from './quantifiers.ts';
import { PADDING } from './precheck.ts';
import { clientOptions, type CompilerStart } from '../confine.ts';
import { watched, type ProjectTarget } from './project.ts';
import type { SourcePosition } from './snapshot.ts';
import type { RecordType } from './records.ts';
import { elementAccesses, isRecordArray, MAX_ELEMENT_ACCESSES, TOO_MANY_ACCESSES,
  checkExpression, listed, staticType, objectName, only, type ExpressionContext, type ExpressionType, type LoopCheck, type Parameter, useGlobal,
} from './subset.ts';

export type ContractReasonCode = 'INVALID_CONTRACT' | 'INPUT_TOO_LARGE';

export class ContractError extends Error {
  readonly reasonCode: ContractReasonCode;

  constructor(reasonCode: ContractReasonCode, message: string) {
    super(message);
    this.reasonCode = reasonCode;
  }
}

/** `span` covers the clause's JSON string in contracts.json, with its quotes. */
export interface Clause { id: string; text: string; span: SourcePosition }
/** The clauses of one loop, which `loop` names by its bytes in the file of the target. */
export interface InvariantEntry { id: string; loop: { startByte: number; endByte: number }; clauses: Clause[] }
export interface TargetContract {
  file: string;
  symbol: string;
  requires: Clause[];
  ensures: Clause[];
  /** With `elements` it is an effect on the elements of the array `root`, and `field` one of theirs. */
  effects: { root: string; field?: string; elements?: true; mode: 'read' | 'write' }[];
  /** Where the two strings of each effect stand in contracts.json. readContracts always sets it. */
  effectSpans?: { root: SourcePosition; field?: SourcePosition }[];
  invariants: InvariantEntry[];
}

const MAX_BYTES = 1 << 20;
const MAX_TARGETS = 100;
const validate = loadSchema('contracts');

type FileTarget = Omit<TargetContract, 'requires' | 'ensures' | 'invariants'> &
  { requires: string[]; ensures: string[]; invariants: { loop: InvariantEntry['loop']; clauses: string[] }[] };

export async function readContracts(bytes: Uint8Array): Promise<TargetContract[]> {
  let targets: FileTarget[];
  try {
    ({ targets } = await parseProjectJson<{ targets: FileTarget[] }>(bytes, { maxBytes: MAX_BYTES, validate }));
  } catch (error) {
    if (!(error instanceof JsonInputError)) throw error;
    throw new ContractError(error.kind === 'too_large' ? 'INPUT_TOO_LARGE' : 'INVALID_CONTRACT', `contracts.json: ${error.message}`);
  }
  if (targets.length > MAX_TARGETS) throw new ContractError('INPUT_TOO_LARGE', `contracts.json: more than ${MAX_TARGETS} targets`);
  const spans = stringSpans(Buffer.from(bytes).toString('utf8'));
  const seen = new Set<string>();
  return targets.map((target, i) => {
    const key = JSON.stringify([target.file, target.symbol]);
    if (seen.has(key)) throw new ContractError('INVALID_CONTRACT', `contracts.json: target ${key} is listed twice`);
    seen.add(key);
    // `path` is where the list stands among the values of the target.
    const clausesAt = (texts: string[], id: string, path: string): Clause[] =>
      texts.map((text, n) => ({ id: `${id}[${n}]`, text, span: spans.get(`targets.${i}.${path}.${n}`)! }));
    const clauses = (list: 'requires' | 'ensures') => clausesAt(target[list], list, list);
    const invariants = target.invariants.map(({ loop, clauses: texts }, n): InvariantEntry =>
      ({ id: `invariants[${n}]`, loop, clauses: clausesAt(texts, `invariants[${n}].clauses`, `invariants.${n}.clauses`) }));
    const effectSpans = target.effects.map((_, n) =>
      ({ root: spans.get(`targets.${i}.effects.${n}.root`)!, field: spans.get(`targets.${i}.effects.${n}.field`) }));
    return { ...target, requires: clauses('requires'), ensures: clauses('ensures'), invariants, effectSpans };
  });
}

// The position of every string value, by its path. The text has already passed JSON.parse and the schema.
function stringSpans(text: string): Map<string, SourcePosition> {
  const spans = new Map<string, SourcePosition>();
  const tokens = text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:,]|[^\s{}[\]:,"]+/g);
  let byte = 0;
  let utf16 = 0;
  // Counts the bytes up to `offset`. Tokens come in order, so the text is counted once.
  const byteAt = (offset: number) => {
    byte += Buffer.byteLength(text.slice(utf16, offset));
    utf16 = offset;
    return byte;
  };
  const value = (path: string, found: RegExpExecArray): void => {
    const token = found[0];
    if (token === '{' || token === '[') {
      for (let n = 0, item = tokens.next().value!; item[0] !== '}' && item[0] !== ']'; item = tokens.next().value!) {
        if (item[0] === ',') continue;
        if (token === '{') {
          const key: string = JSON.parse(item[0]);
          tokens.next(); // the colon
          value(path ? `${path}.${key}` : key, tokens.next().value!);
        } else value(`${path}.${n++}`, item);
      }
    } else if (token.startsWith('"')) {
      const start = found.index;
      const end = start + token.length;
      spans.set(path, { file: 'contracts.json', startUtf16: start, startByte: byteAt(start), endUtf16: end, endByte: byteAt(end) });
    }
  };
  value('', tokens.next().value!);
  return spans;
}

// The compiler crashed on longer texts and on unpaired surrogates, so it never sees them.
const MAX_CLAUSE_LENGTH = 10_000;
// A folder that exists only for the compiler.
const FOLDER = '/viper-ts-clauses';

export type ParsedClause = { file: SourceFile; expression: Expression } | { problem: string };

function unfit(text: string): string | undefined {
  if (text.length > MAX_CLAUSE_LENGTH) return `longer than ${MAX_CLAUSE_LENGTH} UTF-16 units`;
  if (!text.isWellFormed()) return 'contains an unpaired surrogate';
  // The compiler would count positions from after the mark.
  if (text.startsWith('\uFEFF')) return 'starts with a byte order mark';
  return undefined;
}

function expressionOf(file: SourceFile, text: string): ParsedClause {
  const [statement, second] = file.statements;
  if (file.text !== text || !statement || second || statement.kind !== SyntaxKind.ExpressionStatement) {
    return { problem: 'must be exactly one expression' };
  }
  const { expression } = statement as ExpressionStatement;
  if (text.slice(0, expression.getStart(file)).trim() !== '' || text.slice(expression.end).trim() !== '') {
    return { problem: 'only whitespace may come before and after the expression' };
  }
  return { file, expression };
}

/**
 * Parses each clause as its own file of a program that holds only the clauses.
 * A compiler that crashes or passes the time limit gives a ProjectError with COMPILER_FAILED.
 * `limitMs` is the time left for the analysis of the run; without it, watched() gives the whole limit.
 */
export async function parseClauses(
  clauses: Clause[], start: CompilerStart, compiler?: string, limitMs?: number,
): Promise<Map<Clause, ParsedClause>> {
  const parsed = new Map<Clause, ParsedClause>();
  const files = new Map<string, { clause: Clause; text: string }>();
  for (const [i, clause] of clauses.entries()) {
    const problem = unfit(clause.text);
    if (problem) parsed.set(clause, { problem });
    // The padding keeps a long number literal from crashing the compiler. No position of this text leaves here.
    else files.set(`${FOLDER}/c${i}.ts`, { clause, text: PADDING + clause.text });
  }
  if (files.size === 0) return parsed;
  // Nothing on disk is read: every path that is not a clause is missing.
  const fs: FileSystemCallbacks = {
    readFile: (path) => files.get(path)?.text,
    fileExists: (path) => files.has(path),
    directoryExists: (path) => path === FOLDER,
    getAccessibleEntries: () => ({ files: [], directories: [], symlinks: [] }),
    realpath: serverFS.identity,
    stat: serverFS.fakeStat,
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };
  const api = new API({ cwd: '/', fs, runExternalCode: false, ...clientOptions(start, compiler) });
  await watched(api, async () => {
    const program = await api.createProgram([...files.keys()], { noLib: true, noResolve: true });
    for (const [name, { clause, text }] of files) {
      const file = (await program.getSourceFile(name))!;
      const errors = await program.getSyntacticDiagnostics(name);
      parsed.set(clause, errors.length > 0 ? { problem: `TS${errors[0]!.code}: ${errors[0]!.text}` } : expressionOf(file, text));
    }
  }, limitMs, start.started);
  return parsed;
}

/** `clause` is null when the cause is a parameter's name, and in the entry that counts the rejections not listed. */
export interface ClauseRejection { clause: Clause | null; message: string }

const recordOf = (fields: readonly { name: string; type: ValueType; literals?: readonly string[]; nullable?: readonly Nullish[] }[]): RecordType => ({
  declaration: undefined,
  members: new Map(fields.map(({ name, type, literals, nullable }) => [name,
    { kind: 'value', type, readonly: false, ...(literals && { literals }), ...(nullable && { nullable }) }])),
});

function recordArrayElementRoot(node: Expression): string | undefined {
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
  if (node.kind === SyntaxKind.NonNullExpression) {
    node = (node as NonNullExpression).expression;
    while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
  }
  if (node.kind !== SyntaxKind.ElementAccessExpression) return undefined;
  node = (node as ElementAccessExpression).expression;
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
  return node.kind === SyntaxKind.Identifier ? (node as Identifier).text : undefined;
}

// Where a clause stands, and what its names mean there.
interface Names {
  /** A name, outside or inside `old`; undefined when it is not allowed. */
  type(name: string, insideOld: boolean): ExpressionType | undefined;
  /** Why `result` is refused here, when it is. */
  result: boolean;
  old: boolean;
  /** Why `root.field` is refused, or nothing. */
  field(root: string, field: string, insideOld: boolean): string | undefined;
  /** Why an element of the array `root` is refused, or nothing. */
  element(root: string, insideOld: boolean): string | undefined;
  /** Why a field of an element of the array `root` is refused, or nothing. */
  elementField(root: string, field: string, insideOld: boolean): string | undefined;
  /** What a name that `type` does not have means, when it is a variable of a module. */
  constant(name: string): ConstantUse | undefined;
  /** Whether a function or a variable of a module has the name of a form that the clause calls. */
  taken(name: string): boolean;
}

/** The content rules. Every rejection is INVALID_CONTRACT for the target. checkEffects comes first. */
export function checkClauses(
  contract: TargetContract,
  { parameters, returnType, returnNullable, undefinedHidden, math, globals, moduleNames, elementAccesses: inBody = 0 }: {
    parameters: Parameter[]; returnType: ValueType; returnNullable?: readonly Nullish[]; undefinedHidden?: boolean;
    math?: boolean;
    globals?: readonly string[];
    /** Of checkFunction: those of the body. */
    elementAccesses?: number;
    /** Of namedConstants: the constants that each clause names. Without it a constant is an unknown name. */
    moduleNames?: ReadonlyMap<Clause, ReadonlyMap<string, ConstantUse>>;
  },
  parsed: Map<Clause, ParsedClause>,
  loops: readonly LoopCheck[] = [],
): {
  rejections: ClauseRejection[]; rules: string[]; places: ReadonlyMap<string, SourcePosition>;
  /** By clause, the constants that it names. */
  constants: ReadonlyMap<Clause, ReadonlyMap<string, Constant>>;
} {
  const read = new Map<Clause, Map<string, Constant>>();
  const rejections: ClauseRejection[] = [];
  const used = new Set<string>();
  let accesses = inBody;
  // The first clause that uses each rule.
  const places = new Map<string, SourcePosition>();
  // A record has the fields that its parameter lists; clauses compare records of any two types.
  const types = new Map(parameters.map((parameter): [string, ExpressionType] => {
    if (parameter.type === 'record') return [parameter.name, recordOf(parameter.fields)];
    if (parameter.type === 'array' && parameter.element === 'record') {
      const element = recordOf(parameter.fields);
      return [parameter.name, { ...element, element, ...(parameter.length !== undefined && { length: parameter.length }) }];
    }
    return [parameter.name, parameter.type === 'array'
      ? arrayOf(parameter.element, parameter.literals, parameter.nullable) : staticType(parameter.type, parameter.nullable)];
  }));
  // With such a parameter the two words are ambiguous, so no clause is read.
  const reserved = ['result', 'old'].find((name) => types.has(name));
  if (reserved) return { rejections: [{ clause: null, message: `a parameter cannot be named ${reserved}` }], rules: [], places, constants: read };
  const check = (clause: Clause, scope: Omit<Names, 'constant' | 'taken'>) => {
    const names: Names = {
      ...scope,
      taken: (name) => moduleNames?.get(clause)?.has(`${name}()`) === true,
      constant(name) {
        const found = moduleNames?.get(clause)?.get(name);
        if (found && !('problem' in found)) read.set(clause, (read.get(clause) ?? new Map()).set(name, found));
        return found;
      },
    };
    const reject = (message: string) => { rejections.push({ clause, message: `${clause.id}: ${message}` }); };
    const found = parsed.get(clause)!;
    if ('problem' in found) reject(found.problem);
    else {
      const before = accesses;
      accesses += elementAccesses(found.expression);
      if (before <= MAX_ELEMENT_ACCESSES && accesses > MAX_ELEMENT_ACCESSES) reject(TOO_MANY_ACCESSES);
      checkClause(found.expression, names, reject);
    }
    for (const rule of used) if (!places.has(rule)) places.set(rule, clause.span);
  };
  const needsEffect = (root: string, field: string) => (covers(contract.effects, root, field) ? undefined
    : `${root}.${field} needs { "root": "${root}", "field": "${field}", "mode": "read" } in effects`);
  const needsElements = (root: string) => (contract.effects.some((effect) => effect.elements && effect.root === root) ? undefined
    : `${root}[...] needs { "root": "${root}", "elements": true, "mode": "read" } in effects`);
  const needsElementField = (root: string, field: string) => (contract.effects.some((effect) =>
    effect.elements && effect.root === root && effect.field === field) ? undefined
    : `${root}[...].${field} needs { "root": "${root}", "elements": true, "field": "${field}", "mode": "read" } in effects`);
  for (const list of ['requires', 'ensures'] as const) {
    const ensures = list === 'ensures';
    const names = { type: (name: string) => types.get(name), result: ensures, old: ensures, field: needsEffect,
      element: needsElements, elementField: (root: string, field: string) => needsElementField(root, field) };
    for (const clause of contract[list]) check(clause, names);
  }
  // The same key as in checkFunction, which has matched every entry with a loop.
  const byBytes = new Map(loops.map((loop) => [`${loop.span.startByte}-${loop.span.endByte}`, loop]));
  for (const { id, loop, clauses } of contract.invariants) {
    const found = byBytes.get(`${loop.startByte}-${loop.endByte}`);
    if (!found) {
      // No clause passes unread.
      rejections.push({ clause: null, message: `${id}: no loop of the function has these bytes` });
      continue;
    }
    const scope = new Map(found.scope.filter((name) => !name.hidden).map((name) => [name.name, name]));
    const names: Omit<Names, 'constant' | 'taken'> = {
      // In `old`, only a parameter, with its value and fields at entry. Otherwise the present value.
      type: (name, insideOld) => {
        const local = scope.get(name);
        return insideOld && !local?.parameter ? undefined : local?.type;
      },
      result: false,
      old: true,
      // A parameter that keeps its value needs an effect, as everywhere, and so does a field at entry. What
      // a local or an assigned parameter holds is known only in the proof, which checks the read.
      field: (root, field, insideOld) => {
        const { parameter, assigned } = scope.get(root)!;
        return insideOld || (parameter && !assigned) ? needsEffect(root, field) : undefined;
      },
      element: (root, insideOld) => {
        const { parameter, assigned } = scope.get(root)!;
        return insideOld || (parameter && !assigned) ? needsElements(root) : undefined;
      },
      elementField: (root, field, insideOld) => {
        const { parameter, assigned } = scope.get(root)!;
        return insideOld || (parameter && !assigned) ? needsElementField(root, field) : undefined;
      },
    };
    for (const clause of clauses) check(clause, names);
  }
  const last = (more: number): ClauseRejection => ({ clause: null, message: `${more} more rejections are not listed` });
  return { rejections: listed(rejections, last), rules: [...used].sort(), places, constants: read };

  function checkClause(expression: Expression, names: Names, reject: (message: string) => void): void {
    const checks = { count: 0 };
    const forms = quantifiers(expression, {
      type: (name) => names.type(name, false),
      result: names.result ? staticType(returnType, returnNullable) : undefined,
      constant: (name) => names.constant(name),
      taken: (name) => names.taken(name),
    }, reject);
    const context = (insideOld: boolean): ExpressionContext => ({
      used,
      checks,
      // A parameter or a local of the name is what the clause means by it.
      globalUndefined: () => !undefinedHidden && names.type('undefined', false) === undefined,
      math: () => math === true && names.type('Math', false) === undefined,
      builtin: ({ expression, name }) => expression.kind === SyntaxKind.Identifier
        && names.type((expression as Identifier).text, false) === undefined
        && globals?.includes(`${(expression as Identifier).text}.${(name as Identifier).text}`) === true,
      // A clause is not compiled, so no name of the compiler's can change it.
      printsSeparatedLiterals: false,
      sameRecords: false,
      differs: () => {},
      element(type, node) {
        let array: Expression = node.expression;
        while (array.kind === SyntaxKind.ParenthesizedExpression) array = (array as ParenthesizedExpression).expression;
        // `old(a)[0]` would read an element of the present array: the state is that of the element.
        if (array.kind !== SyntaxKind.Identifier) return reject('an element in a clause is read from a name');
        const problem = names.element((array as Identifier).text, insideOld);
        if (problem) reject(problem);
        used.add(ruleOn('read-element', type));
      },
      reject: (_, message) => reject(message),
      rejectType: (_, message) => reject(message),
      identifier(node: Identifier) {
        const { text } = node;
        const bound = forms.identifier(node, checks);
        if (bound) return bound.type;
        if (text === 'result') {
          if (names.result && !insideOld) return staticType(returnType, returnNullable);
          reject('result is not allowed here');
          return undefined;
        }
        const type = names.type(text, insideOld);
        if (type) return type;
        if (insideOld && names.type(text, false) !== undefined) {
          reject(`${text} is not allowed here`);
          return undefined;
        }
        if (globals?.includes(text)) {
          // The place of the rules is not needed: a closed gate names the clause.
          return useGlobal({ add: (rule) => used.add(rule) }, text, node);
        }
        const constant = names.constant(text);
        if (!constant) reject(`${text} is not allowed here`);
        else if ('problem' in constant) reject(constant.problem);
        else {
          const { type: of, rules } = constantRules(constant);
          for (const rule of rules) used.add(rule);
          return of;
        }
        return undefined;
      },
      property(node: PropertyAccessExpression, object?: ExpressionType) {
        const root = object === undefined ? objectName(node).text : recordArrayElementRoot(node.expression);
        const { text: field } = node.name as Identifier;
        if (!root) {
          reject('an element in a clause is read from a name');
          return undefined;
        }
        const record = object ?? this.identifier(objectName(node));
        if (!record) return undefined;
        if (typeof record === 'string' || (object === undefined && isRecordArray(record))) {
          reject(`${root} is not a record`);
          return undefined;
        }
        const problem = object === undefined ? names.field(root, field, insideOld) : names.elementField(root, field, insideOld);
        if (problem) {
          reject(problem);
          return undefined;
        }
        // The field of a parameter with an effect is one of its type: checkEffects has refused any other.
        const member = record.members.get(field);
        if (member?.kind !== 'value') {
          reject(`${root} has no field ${field}`);
          return undefined;
        }
        used.add(ruleOn('read-field', staticType(member.type, member.nullable)));
        return staticType(member.type, member.nullable);
      },
      call(node: CallExpression, depth: number) {
        const { expression: callee, arguments: args } = node;
        const [argument] = args;
        const form = quantifierOf(callee);
        if (form) return forms.call(context(insideOld), node, form, depth);
        if (!names.old || insideOld || callee.kind !== SyntaxKind.Identifier || (callee as Identifier).text !== 'old' ||
          args.length !== 1) {
          reject('the only call is old(expression), in ensures or an invariant and not inside old');
          return undefined;
        }
        // Refuses `?.` and type arguments.
        only(this, node, [callee, argument]);
        return checkExpression(context(true), argument!, depth);
      },
    });
    const type = checkExpression(context(false), expression, 0);
    if (type && type !== 'boolean') reject('a clause must be boolean');
  }
}

// The names that a clause uses, and the forms that it calls. A bound name is not looked up in its condition, and
// `forall` and `exists` not where they are called.
function namesOf(expression: Expression): { names: Set<string>; forms: Set<string> } {
  const names = new Set<string>();
  const forms = new Set<string>();
  type Binder = { name: string; wasBound: boolean };
  type ScopeChange = { scope: 'enter' | 'leave'; binder: Binder };
  // Without recursion or copying each outer binder into every nested scope.
  const bound = new Set<string>();
  const todo: (Node | ScopeChange)[] = [expression];
  for (let next = todo.pop(); next; next = todo.pop()) {
    if ('scope' in next) {
      if (next.scope === 'enter') bound.add(next.binder.name);
      else if (!next.binder.wasBound) bound.delete(next.binder.name);
      continue;
    }
    const node = next;
    if (node.kind === SyntaxKind.Identifier) {
      const { text } = node as Identifier;
      if (!bound.has(text)) names.add(text);
      continue;
    }
    if (node.kind === SyntaxKind.CallExpression) {
      const { expression: callee, arguments: args } = node as CallExpression;
      const form = quantifierOf(callee);
      const [first, start, end, condition] = args;
      if (form) {
        forms.add(form);
        if (args.length === 4 && first!.kind === SyntaxKind.Identifier) {
          const binder = { name: (first as Identifier).text, wasBound: bound.has((first as Identifier).text) };
          todo.push(first!, start!, end!, { scope: 'leave', binder }, condition!, { scope: 'enter', binder });
        } else for (const argument of args) todo.push(argument);
        continue;
      }
    }
    node.forEachChild((child) => { todo.push(child); });
  }
  names.delete('result');
  names.delete('old');
  return { names, forms };
}

/**
 * What the names of each clause mean when they are variables of modules (design "Module constants", "Names"): the
 * names as the compiler resolves them at the function, or at the loop for an invariant. `result` and `old` never
 * name a constant. Call inside OpenProject.analyze().
 */
export async function namedConstants(
  target: Pick<ProjectTarget, 'node' | 'constantsNamed' | 'valuesNamed'>, contract: Pick<TargetContract, 'requires' | 'ensures' | 'invariants'>,
  parsed: Map<Clause, ParsedClause>, loops: readonly LoopCheck[], functionValues = false,
): Promise<Map<Clause, ReadonlyMap<string, ConstantUse>>> {
  const found = new Map<Clause, ReadonlyMap<string, ConstantUse>>();
  const read = async (clauses: readonly Clause[], at: Node) => {
    for (const clause of clauses) {
      const one = parsed.get(clause)!;
      if ('problem' in one) continue;
      const { names, forms } = namesOf(one.expression);
      const uses = new Map(names.size > 0 ? await target.constantsNamed([...names], at, functionValues) : []);
      // Under a key that is no name: what a clause cannot use as a form because something else has its name.
      for (const name of forms.size > 0 ? await target.valuesNamed([...forms], at) : []) {
        uses.set(`${name}()`, { problem: `${name} names a function or a variable` });
      }
      if (uses.size > 0) found.set(clause, uses);
    }
  };
  await read([...contract.requires, ...contract.ensures], target.node);
  const byBytes = new Map(loops.map((loop) => [`${loop.span.startByte}-${loop.span.endByte}`, loop.node]));
  for (const { loop, clauses } of contract.invariants) {
    const node = byBytes.get(`${loop.startByte}-${loop.endByte}`);
    if (node) await read(clauses, node);
  }
  return found;
}
