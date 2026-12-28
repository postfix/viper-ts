// The automatic lines of a loop (M4 design "Loops"): which fields it touches, the heads of each field and the
// variables through which it writes. Silicon checks each line like one of the user, so a wrong line can lose a
// proof and cannot make one.
import { elementTypeOf, isArray, type ArrayKind, type ElementType, type Nullish } from '../values.ts';
import type { Expression, FunctionIr, Statement, Variable } from './ir.ts';

export type Loop = Extract<Statement, { kind: 'loop' }>;

/**
 * One line, without the text of its condition:
 * - `permission` and `frame` hold when `variable` is none of `unless`;
 * - `read` is the check of a read of `variable.field`, which a clause of the user needs;
 * - `reference` says that a variable is an object;
 * - `distinct` says that a variable is none of `others`: record parameters and variables that it cannot be here.
 */
export type LoopLine =
  | { kind: 'permission' | 'frame'; field: string; variable: Variable; unless: Variable[] }
  | { kind: 'read'; field: string; variable: Variable }
  | { kind: 'reference'; variable: Variable }
  // The domain of a literal union, which the loop must keep: of a variable that it assigns, and of a field of a
  // parameter that it writes.
  | { kind: 'domain'; variable: Variable; field?: string; literals?: readonly string[]; nullable?: readonly Nullish[] }
  | { kind: 'distinct'; variable: Variable; others: Variable[] }
  | { kind: 'record-set'; field: string; written: boolean }
  | { kind: 'record-member'; variable: Variable }
  | { kind: 'record-element-read'; array: Variable }
  // Of the elements of a type that the loop reads: the permission of their locations, and that they keep their values.
  | ElementLine;

/** The lines for the elements and arrays of a loop. */
export type ElementLine =
  // `element-subset` and `since`: a loop that allocates keeps the locations that stood before it, and its frame
  // line is about those.
  | { kind: 'element-subset'; type: ElementType }
  | { kind: 'element-permission'; type: ElementType }
  // `written` are the arrays of the type that the loop writes, whose elements the line leaves out.
  | { kind: 'element-frame'; type: ElementType; written: Variable[]; since: boolean }
  // In the place of that line for a type with a written array that no line can name: the line of the method's
  // header, which holds at every moment, for a method that has one.
  | { kind: 'element-kept'; type: ElementType }
  // That an array variable that the loop assigns is a parameter array or has none of the given locations.
  | { kind: 'element-apart'; variable: Variable }
  // Of an array variable that the loop reads: its locations are among those of the method (`within`). Of one that
  // it also assigns, that it is an array, how long it can be, and that the effects still allow the read.
  | { kind: 'array-reference' | 'array-bound' | 'array-length' | 'array-within' | 'array-domain'; variable: Variable }
  | { kind: 'array-access'; variable: Variable; write: boolean };

export const isElementLine = (line: LoopLine): line is ElementLine => /^(element|array)-/.test(line.kind);

// What a loop does, with the loops inside it.
interface Use {
  touched: Set<string>;
  /** By field, the variables through which the field is written. */
  writers: Map<string, Set<Variable>>;
  /** The record variables that are assigned, also those that are declared inside. */
  assigned: Set<Variable>;
  /** The variables of a literal union that are assigned, also those that are declared inside. */
  narrow: Set<Variable>;
}

// Found once for each loop: loops can stand 200 deep, and each asks for those inside it.
const uses = new WeakMap<Loop, Use>();

function useOf(fn: FunctionIr, loop: Loop): Use {
  let found = uses.get(loop);
  if (found) return found;
  const touched = new Set<string>();
  const writers = new Map<string, Set<Variable>>();
  const assigned = new Set<Variable>();
  const narrow = new Set<Variable>();
  const writer = (field: string, variable: Variable) => {
    touched.add(field);
    writers.set(field, (writers.get(field) ?? new Set()).add(variable));
  };

  // Every switch names each node, so that a new one does not compile until it is named here.
  function expression(e: Expression): void {
    switch (e.kind) {
      case 'literal':
      case 'variable': return;
      case 'unary':
      case 'wrap':
      case 'length':
      case 'array-length':
      case 'narrow': return expression(e.operand);
      case 'element': return [e.array, e.index].forEach(expression);
      case 'binary': return [e.left, e.right].forEach(expression);
      case 'conditional': return [e.condition, e.whenTrue, e.whenFalse].forEach(expression);
      case 'quantifier': return [...e.ranges.flatMap(({ start, end }) => [start, end]), e.body].forEach(expression);
      case 'element-field': expression(e.object);
      case 'field':
        touched.add(e.field);
        return;
      case 'allocate':
        for (const { name, value } of e.fields) {
          touched.add(name);
          expression(value);
        }
        return;
      case 'array-literal': return e.elements.forEach(expression);
      case 'call':
        e.arguments.forEach(expression);
        const called = fn.callees[e.callee]!.fn;
        for (const { parameter, field, mode } of [...called.effects, ...called.elementFieldEffects ?? []]) {
          touched.add(field);
          if (mode !== 'write') continue;
          const argument = e.arguments[parameter]!;
          if (argument.kind !== 'variable') throw new TypeError('a record argument that is not a variable');
          writer(field, argument.variable);
        }
    }
  }

  function statement(s: Statement): true {
    switch (s.kind) {
      case 'assign':
        expression(s.value);
        if (s.variable.type === 'record' && s.variable.kind !== 'temporary') assigned.add(s.variable);
        if (s.variable.literals || s.variable.nullable) narrow.add(s.variable);
        return true;
      case 'write':
        expression(s.value);
        writer(s.field, s.object);
        return true;
      case 'write-element-field':
        touched.add(s.field);
        [s.object, s.value].forEach(expression);
        return true;
      case 'write-element':
        [s.array, s.index, s.value].forEach(expression);
        return true;
      case 'if':
        expression(s.condition);
        s.thenBody.forEach(statement);
        s.elseBody.forEach(statement);
        return true;
      case 'return':
      case 'evaluate':
        expression(s.value);
        return true;
      case 'loop': {
        const inner = useOf(fn, s);
        for (const field of inner.touched) touched.add(field);
        for (const [field, variables] of inner.writers) for (const variable of variables) writer(field, variable);
        for (const variable of inner.assigned) assigned.add(variable);
        for (const variable of inner.narrow) narrow.add(variable);
        return true;
      }
    }
  }

  loop.test.forEach(statement);
  expression(loop.condition);
  loop.body.forEach(statement);
  loop.update.forEach(statement);
  for (const clause of loop.invariants) expression(clause.expression);
  // Without its permission, a variable that got another object in the loop could not be read after it.
  for (const variable of loop.scope) {
    if (assigned.has(variable)) for (const field of variable.fields ?? []) touched.add(field);
  }
  found = { touched, writers, assigned, narrow };
  uses.set(loop, found);
  return found;
}

// Which record variables can be one object: a symmetric table with one row of bits for each variable. A pair
// that is not in it is two objects.
type Same = Uint32Array;

// Adds the variables whose object `value` gives, by the row of each.
function addSources(value: Expression, out: Set<Variable>): void {
  switch (value.kind) {
    case 'allocate': return;
    case 'variable':
      out.add(value.variable);
      return;
    case 'conditional':
      addSources(value.whenTrue, out);
      addSources(value.whenFalse, out);
      return;
    default: throw new TypeError(`${value.kind} gives a record`);
  }
}

// The pairs at each loop of a function, by the index of the loop: at its start and after every round.
// The walk follows the statements, so it knows what the prover knows there: a new object is no other one, and
// at a loop only what the lines of the loop say remains of the variables that it assigns. Every record
// parameter can be every other one. A record comes only from a parameter, a variable, a conditional of these
// or a new object: no call returns one.
//
// An assignment and a branch or a round of a loop cost as much as the table is large, so the variables are
// bounded: a larger function gets no pairs.
const MAX_PAIRED = 256;
type Pairs = (loop: number, a: Variable, b: Variable) => boolean;
const loopPairs = new WeakMap<FunctionIr, Pairs>();

function pairsAtLoops(fn: FunctionIr): Pairs | undefined {
  const found = loopPairs.get(fn);
  if (found) return found;
  const records = fn.parameters.filter((parameter) => parameter.type === 'record');
  const locals = fn.locals.filter((variable) => variable.type === 'record');
  if (locals.length > MAX_PAIRED) return undefined;
  const rows = new Map([...records, ...locals].map((variable, i) => [variable, i]));
  const n = rows.size;
  const width = (n + 31) >> 5;
  const add = (same: Same, a: number, b: number) => { same[a * width + (b >> 5)]! |= 1 << (b & 31); };
  const has = (same: Same, a: number, b: number) => (same[a * width + (b >> 5)]! >>> (b & 31) & 1) === 1;
  // Adds the pairs of `from`, and says whether there was a new one.
  const join = (into: Same, from: Same): boolean => {
    let added = 0;
    for (let i = 0; i < into.length; i++) {
      added |= from[i]! & ~into[i]!;
      into[i]! |= from[i]!;
    }
    return added !== 0;
  };
  // A variable is in its own row, so the row of a source holds the source too, and `c = c` changes nothing.
  const assign = (same: Same, target: number, value: Expression) => {
    const sources = new Set<Variable>();
    addSources(value, sources);
    const row = new Uint32Array(width);
    for (const source of sources) for (let i = 0; i < width; i++) row[i]! |= same[rows.get(source)! * width + i]!;
    row[target >> 5]! |= 1 << (target & 31);
    for (let other = 0; other < n; other++) {
      const at = other * width + (target >> 5);
      const bit = 1 << (target & 31);
      if ((row[other >> 5]! >>> (other & 31) & 1) === 1) same[at]! |= bit;
      else same[at]! &= ~bit;
    }
    same.set(row, target * width);
  };
  const nothing = () => { const same = new Uint32Array(n * width); for (let i = 0; i < n; i++) add(same, i, i); return same; };
  const heads = new Map<number, Same>();
  const walk = (list: Statement[], same: Same): Same => {
    for (const s of list) {
      if (s.kind === 'assign' && s.variable.type === 'record') assign(same, rows.get(s.variable)!, s.value);
      else if (s.kind === 'if') {
        const other = walk(s.elseBody, same.slice());
        same = walk(s.thenBody, same);
        join(same, other);
        // Nothing comes out of a `return`.
      } else if (s.kind === 'return') same = nothing();
      else if (s.kind === 'loop') {
        const head = heads.get(s.index);
        // Nothing new at the start: the walk through the body would add nothing.
        if (head && !join(head, same)) same = head.slice();
        else {
          const grown = head ?? same.slice();
          heads.set(s.index, grown);
          let more = true;
          while (more) more = join(grown, walk(s.update, walk(s.body, walk(s.test, grown.slice()))));
          same = grown.slice();
        }
      }
    }
    return same;
  };
  const start = nothing();
  for (let a = 0; a < records.length; a++) for (let b = 0; b < records.length; b++) add(start, a, b);
  walk(fn.body, start);
  const pairs: Pairs = (loop, a, b) => { const head = heads.get(loop); return head !== undefined && has(head, rows.get(a)!, rows.get(b)!); };
  loopPairs.set(fn, pairs);
  return pairs;
}

// For a function with too many variables for the pairs: those that can hold a record parameter at some place,
// because some assignment gives them one, directly or through another such variable. It takes all assignments
// together, so it is linear in them.
const held = new WeakMap<FunctionIr, Set<Variable>>();

function mayHoldParameter(fn: FunctionIr): Set<Variable> {
  let found = held.get(fn);
  if (found) return found;
  const holding = new Set<Variable>(fn.parameters);
  // For each variable, those that get its object.
  const into = new Map<Variable, Set<Variable>>();
  const walk = (list: Statement[]): void => {
    for (const s of list) {
      if (s.kind === 'assign' && s.variable.type === 'record') {
        const sources = new Set<Variable>();
        addSources(s.value, sources);
        for (const source of sources) into.set(source, (into.get(source) ?? new Set()).add(s.variable));
      } else if (s.kind === 'if') [s.thenBody, s.elseBody].forEach(walk);
      else if (s.kind === 'loop') [s.test, s.body, s.update].forEach(walk);
    }
  };
  walk(fn.body);
  // A set also gives what is added to it while it is read.
  for (const variable of holding) for (const target of into.get(variable) ?? []) holding.add(target);
  held.set(fn, holding);
  return holding;
}

// The fields that the clauses read of a local or of an assigned parameter, each once.
function clauseReads(loop: Loop) {
  const reads = new Map<string, Set<Variable>>();
  const elementReads = new Set<Variable>();
  const elementRead = ({ array }: Extract<Expression, { kind: 'element' }>) => {
    if (array.type === 'record[]' && array.kind === 'variable' && array.variable.kind !== 'parameter') {
      elementReads.add(array.variable);
    }
  };
  function expression(e: Expression): void {
    switch (e.kind) {
      case 'literal':
      case 'variable': return;
      case 'unary':
      case 'wrap':
      case 'length':
      case 'array-length':
      case 'narrow': return expression(e.operand);
      case 'element': elementRead(e); return [e.array, e.index].forEach(expression);
      case 'binary': return [e.left, e.right].forEach(expression);
      case 'conditional': return [e.condition, e.whenTrue, e.whenFalse].forEach(expression);
      case 'quantifier': return [...e.ranges.flatMap(({ start, end }) => [start, end]), e.body].forEach(expression);
      case 'element-field': return expression(e.object);
      case 'field':
        if (e.object.kind !== 'parameter') reads.set(e.field, (reads.get(e.field) ?? new Set()).add(e.object));
        return;
      case 'allocate':
      case 'array-literal':
      case 'call': throw new TypeError(`${e.kind} in a clause`);
    }
  }
  for (const clause of loop.invariants) expression(clause.expression);
  return { reads, elementReads };
}

// Every node below `root` that `found` takes.
function visit(root: unknown, found: (node: { kind?: unknown }) => void): void {
  if (typeof root !== 'object' || root === null) return;
  found(root as { kind?: unknown });
  for (const part of Object.values(root)) visit(part, found);
}

// How often each array variable is assigned in the statements.
function arraysAssigned(root: unknown): Map<Variable, number> {
  const counts = new Map<Variable, number>();
  visit(root, (node) => {
    const s = node as Extract<Statement, { kind: 'assign' }>;
    if (s.kind === 'assign' && s.variable.kind !== 'temporary' && isArray(s.variable.type)) {
      counts.set(s.variable, (counts.get(s.variable) ?? 0) + 1);
    }
  });
  return counts;
}

/** The element types of the literals with a value below `root`: a set of their locations grows there. */
export function allocatedTypes(root: unknown): ElementType[] {
  const types = new Set<ElementType>();
  visit(root, (node) => {
    const e = node as Extract<Expression, { kind: 'array-literal' }>;
    if (e.kind === 'array-literal' && e.elements.length > 0) types.add(elementTypeOf(e.type));
  });
  return [...types].sort();
}

// The variables that only ever hold arrays that are made below `root`: each value that they get there is a literal
// or another of these. `before` marks a variable that holds a value from elsewhere, which is none of these.
function madeArrays(root: unknown, before: (variable: Variable) => boolean): Set<Variable> {
  // What each variable can receive: a new literal, a copy, or an array of unknown origin.
  const sources = new Map<Variable, (Variable | boolean)[]>();
  const origins = (value: Expression): (Variable | boolean)[] => {
    if (value.kind === 'conditional') return [...origins(value.whenTrue), ...origins(value.whenFalse)];
    if (value.kind === 'variable') return [value.variable];
    return [value.kind === 'array-literal'];
  };
  // A temporary counts as a variable: one that two branches assign can hold what either of them gave it.
  visit(root, (node) => {
    const s = node as Extract<Statement, { kind: 'assign' }>;
    if (s.kind !== 'assign' || !isArray(s.variable.type)) return;
    const prior = sources.get(s.variable) ?? [];
    prior.push(...origins(s.value));
    sources.set(s.variable, prior);
  });
  const made = new Set([...sources.keys()].filter((variable) => !before(variable)));
  for (let changed = true; changed;) {
    changed = false;
    for (const variable of made) {
      if (sources.get(variable)!.some((from) => from !== true && (from === false || !made.has(from)))) {
        made.delete(variable);
        changed = true;
      }
    }
  }
  return made;
}

const methodArrays = new WeakMap<FunctionIr, Set<Variable>>();

export function madeInMethod(fn: FunctionIr): Set<Variable> {
  let made = methodArrays.get(fn);
  if (!made) {
    made = madeArrays(fn.body, (variable) => variable.kind === 'parameter');
    methodArrays.set(fn, made);
  }
  return made;
}


const typesOfArrays = new WeakMap<FunctionIr, ElementType[]>();

/**
 * The element types with a set of locations in the program of the function: of the arrays that it reads, writes,
 * makes or has an effect on, and of those of the functions that it calls, whose headers stand in the same program.
 * Their order is that of the sets among the parameters of its method.
 */
export function elementTypesOf(fn: FunctionIr): ElementType[] {
  let found = typesOfArrays.get(fn);
  if (found) return found;
  const types = new Set([...(fn.elementEffects ?? []), ...(fn.elementFieldEffects ?? [])].map(({ parameter }) => elementTypeOf(fn.parameters[parameter]!.type as ArrayKind)));
  for (const parameter of fn.parameters) {
    if (isArray(parameter.type) && (parameter.literals || parameter.nullable)) types.add(elementTypeOf(parameter.type));
  }
  if ([...fn.parameters, ...fn.locals].some(({ type }) => type === 'record[]')) types.add('record');
  for (const type of allocatedTypes(fn.body)) types.add(type);
  visit(fn.body, (node) => {
    if (node.kind === 'element' || node.kind === 'write-element') {
      types.add(elementTypeOf((node as Extract<Expression, { kind: 'element' }>).array.type as ArrayKind));
    }
  });
  for (const callee of fn.callees) for (const type of elementTypesOf(callee.fn)) types.add(type);
  typesOfArrays.set(fn, found = [...types]);
  return found;
}

// The arguments of a call that are arrays of whose elements the callee takes the set, each with whether the
// callee writes them. It can write no other: each of its writes is checked against its effects.
function arraysPassed(fn: FunctionIr, call: Extract<Expression, { kind: 'call' }>):
  { variable: Variable; type: ElementType; written: boolean }[] {
  const { fn: callee } = fn.callees[call.callee]!;
  const types = elementTypesOf(callee);
  return call.arguments.flatMap((argument, i) => {
    const { type: of } = callee.parameters[i]!;
    if (!isArray(of) || argument.kind !== 'variable') return [];
    const type = elementTypeOf(of);
    if (!types.includes(type)) return [];
    const written = (callee.elementEffects ?? []).some(({ parameter, mode }) => parameter === i && mode === 'write');
    return [{ variable: argument.variable, type, written }];
  });
}

// The variables through which the function writes in the loop or behind it, also in a later round of a loop around it.
function writtenFrom(fn: FunctionIr, loop: Loop): Set<Variable> {
  let start = loop.span.startByte;
  visit(fn.body, (node) => {
    const { kind, span } = node as Statement;
    if (kind === 'loop' && span.startByte <= start && span.endByte >= loop.span.endByte) start = span.startByte;
  });
  const written = new Set<Variable>();
  visit(fn.body, (node) => {
    const s = node as Extract<Statement, { kind: 'write-element' }>;
    if (s.kind === 'write-element' && s.targetSpan.startByte >= start && s.array.kind === 'variable') written.add(s.array.variable);
    const call = node as Extract<Expression, { kind: 'call' }>;
    if (call.kind === 'call' && call.span.startByte >= start) {
      for (const one of arraysPassed(fn, call)) if (one.written) written.add(one.variable);
    }
  });
  return written;
}

// What the lines of each loop need of the whole function, found once: a walk for each loop would take the time of
// loops times size.
interface Arrays { assigned: Map<Variable, number>; reached: Set<ElementType> }
const wholes = new WeakMap<FunctionIr, Arrays>();

function arraysOf(fn: FunctionIr): Arrays {
  let found = wholes.get(fn);
  if (!found) wholes.set(fn, found = { assigned: arraysAssigned(fn.body), reached: new Set(elementTypesOf(fn)) });
  return found;
}

// The lines for the elements and arrays of a loop (M6 design "Loops").
function* elementLines(fn: FunctionIr, loop: Loop, recordSets: boolean): Generator<LoopLine> {
  const reached = new Set<Variable>();
  const written = new Set<Variable>();
  const types = new Set<ElementType>();
  // The types with a written array that no line can name: one in a temporary, or one that the loop assigns.
  const unnamed = new Set<ElementType>();
  const parts = [loop.test, loop.condition, loop.body, loop.update, loop.invariants.map(({ expression }) => expression)];
  const { assigned: all, reached: located } = arraysOf(fn);
  const inside = arraysAssigned(parts);
  // A variable that is assigned only in the loop is declared there, and holds nothing at its start.
  const before = (variable: Variable) => variable.kind === 'parameter' || (all.get(variable) ?? 0) > (inside.get(variable) ?? 0);
  // Those that hold only arrays of this loop. A copy of a literal from before the loop is not one of them.
  const fresh = madeArrays(parts, before);
  const allocated = allocatedTypes(parts);
  for (const type of allocated) types.add(type);
  // `named` is undefined for a written array that no variable of the source holds.
  const wrote = (named: Variable | undefined, type: ElementType) => {
    // An array that the loop made is in no location of its start: the frame line says nothing about it.
    if (named && fresh.has(named)) return;
    if (named) written.add(named);
    if (!named || inside.has(named)) unnamed.add(type);
  };
  visit(parts, (node) => {
    if (node.kind === 'call') {
      const call = node as Extract<Expression, { kind: 'call' }>;
      // The callee takes and gives back the permissions of its sets, so the loop holds them in its lines.
      const { fn: callee } = fn.callees[call.callee]!;
      for (const type of elementTypesOf(callee)) {
        if (callee.parameters.some((parameter) => isArray(parameter.type) && elementTypeOf(parameter.type) === type)) types.add(type);
      }
      for (const one of arraysPassed(fn, call)) {
        const named = one.variable.kind === 'temporary' ? undefined : one.variable;
        if (named) reached.add(named);
        if (one.written) wrote(named, one.type);
      }
      return;
    }
    if (node.kind !== 'element' && node.kind !== 'write-element') return;
    const { array } = node as Extract<Expression, { kind: 'element' }>;
    const type = elementTypeOf(array.type as ArrayKind);
    types.add(type);
    // What a temporary holds is one of the arrays that stand in its value.
    const named = array.kind === 'variable' && array.variable.kind !== 'temporary' ? array.variable : undefined;
    if (named) reached.add(named);
    if (node.kind === 'write-element') wrote(named, type);
  });
  // Every variable that the loop assigns has its lines, also one that only the code behind it reads.
  const assigned = [...inside.keys()].filter(before);
  const arrays = [...new Set([...reached].filter(before).concat(assigned))].sort((a, b) => a.index - b.index);
  if (recordSets && fn.parameters.some(({ type }) => type === 'record[]')) types.add('record');
  const sorted = [...types].sort();
  for (const variable of arrays) {
    if (!inside.has(variable)) continue;
    yield { kind: 'array-reference', variable };
    yield { kind: 'array-bound', variable };
    yield { kind: 'array-length', variable };
  }
  for (const type of allocated) yield { kind: 'element-subset', type };
  for (const type of sorted) yield { kind: 'element-permission', type };
  // Only of an array that the loop assigns is the mode of the access asked.
  const writes = assigned.length > 0 ? writtenFrom(fn, loop) : new Set<Variable>();
  for (const variable of assigned) {
    const type = elementTypeOf(variable.type as ArrayKind);
    // Without a set of locations there is nothing that the array could have of it.
    if (located.has(type) && fn.parameters.some((parameter) => isArray(parameter.type) && elementTypeOf(parameter.type) === type)) yield { kind: 'element-apart', variable };
  }
  for (const variable of arrays) {
    if (!located.has(elementTypeOf(variable.type as ArrayKind))) continue;
    yield { kind: 'array-within', variable };
    if (inside.has(variable)) yield { kind: 'array-access', variable, write: writes.has(variable) };
  }
  // A named array and an entry root may be the same object. Keep the domain for both where a loop
  // carries their element permissions, even when a write uses another name.
  for (const variable of new Set([...arrays, ...fn.parameters])) {
    if ((variable.literals || variable.nullable) && isArray(variable.type) && types.has(elementTypeOf(variable.type))) {
      yield { kind: 'array-domain', variable };
    }
  }
  for (const type of sorted) {
    if (unnamed.has(type)) {
      if (fn.parameters.some((parameter) => isArray(parameter.type) && elementTypeOf(parameter.type) === type)) yield { kind: 'element-kept', type };
      continue;
    }
    yield { kind: 'element-frame', type, since: allocated.includes(type),
      written: [...written].filter((variable) => elementTypeOf(variable.type as ArrayKind) === type) };
  }
}

/**
 * The automatic lines of a loop, in their order. One at a time: loops times fields times heads can be more than
 * memory holds, and the writer of the program counts each line.
 */
export function* loopLines(fn: FunctionIr, loop: Loop, recordSets = false): Generator<LoopLine> {
  const { touched, writers, assigned, narrow } = useOf(fn, loop);
  const records = fn.parameters.filter((parameter) => parameter.type === 'record');
  const { reads, elementReads } = clauseReads(loop);
  if (recordSets) {
    for (const { name: field } of fn.fields) {
      yield { kind: 'record-set', field, written: writers.has(field) };
      for (const variable of reads.get(field) ?? []) yield { kind: 'read', field, variable };
    }
    for (const variable of loop.scope) {
      if (assigned.has(variable)) yield { kind: 'record-member', variable };
    }
  } else {
    // The loop can give such a variable another object, and then nothing but this line says which objects it is
    // not. Without it a read or a write through the variable asks for an effect on a parameter, and the prover
    // tries for every permission line behind it whether two variables are one, which takes too long from about
    // eight variables. These lines stand first, as the conditions of the lines behind them depend on them.
    // Whether `variable` cannot be `other` at this loop.
    const pairs = pairsAtLoops(fn);
    const not = pairs ? (variable: Variable, other: Variable) => !pairs(loop.index, variable, other)
      : (variable: Variable, other: Variable) => other.kind === 'parameter' && !mayHoldParameter(fn).has(variable);
    const variables = loop.scope.filter((variable) => variable.kind !== 'parameter' && variable.fields?.length);
    for (const [n, variable] of variables.entries()) {
      if (!assigned.has(variable)) continue;
      // A pair of two assigned variables stands once. Only variables with a common field share a permission.
      const others = [...records.filter((other) => not(variable, other)), ...variables.filter((other, m) =>
        other !== variable && (m < n || !assigned.has(other)) && not(variable, other) &&
        other.fields!.some((field) => variable.fields!.includes(field)))];
      if (others.length > 0) yield { kind: 'distinct', variable, others };
    }
    for (const { name: field } of fn.fields) {
      if (!touched.has(field)) continue;
      const roots = fn.effects.filter((effect) => effect.field === field).map(({ parameter }) => parameter)
        .sort((a, b) => a - b).map((parameter) => fn.parameters[parameter]!);
      const variables = loop.scope.filter((variable) => variable.fields?.includes(field));
      // A root is compared with the earlier roots; a variable with every record parameter and earlier variable.
      const heads = () => [
        ...roots.map((variable, i) => ({ variable, before: roots, count: i })),
        ...variables.map((variable, i) => ({ variable, before: [...records, ...variables], count: records.length + i })),
      ];
      for (const { variable, before, count } of heads()) {
        yield { kind: 'permission', field, variable, unless: before.slice(0, count) };
      }
      const through = [...writers.get(field) ?? []];
      const known = through.every((w) => !assigned.has(w) && (w.kind === 'parameter' || loop.scope.includes(w)));
      if (known) {
        for (const { variable, before, count } of heads()) {
          if (assigned.has(variable) || through.includes(variable)) continue;
          // Only objects that the loop cannot change: an earlier variable that the loop assigns can still be
          // the same object at the start of a round, and then a line that leaves this case out is not kept.
          const unless = variable.kind === 'parameter' ? before.slice(0, count) : records;
          yield { kind: 'frame', field, variable, unless: [...unless, ...through.filter((w) => !unless.includes(w))] };
        }
      }
      for (const variable of reads.get(field) ?? []) yield { kind: 'read', field, variable };
    }
    // A record without a modeled field has no permission line, which alone says of an assigned variable that it
    // is an object. A call asks for that.
    for (const variable of loop.scope) {
      if (assigned.has(variable) && !variable.fields?.length) yield { kind: 'reference', variable };
    }
  }
  for (const variable of loop.literal ?? []) {
    if (!narrow.has(variable)) continue;
    const { literals, nullable } = variable;
    yield { kind: 'domain', variable, ...(literals && { literals }), ...(nullable && { nullable }) };
  }
  yield* elementLines(fn, loop, recordSets);
  for (const array of elementReads) yield { kind: 'record-element-read', array };
  for (const { name: field, literals, nullable } of fn.fields) {
    if (!(literals || nullable) || !touched.has(field)) continue;
    for (const effect of fn.effects) {
      if (effect.field === field && effect.mode === 'write') {
        yield { kind: 'domain', variable: fn.parameters[effect.parameter]!, field, ...(literals && { literals }), ...(nullable && { nullable }) };
      }
    }
  }
}
