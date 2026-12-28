// The index counters of a function (M6 design "Indexes"). A counter is a local number whose every value is a whole
// literal, the length of an array, one of these plus or minus a whole literal, or itself plus or minus one. An index
// counter is a counter that reaches an index. The syntax decides both. The facts of semantics/index.vpr then give
// an index counter a key.
import { isArray } from '../values.ts';
import type { Expression, FunctionIr, Statement, Variable } from './ir.ts';
import { integralConstant } from './lengths.ts';
import { indexTermsOf } from './quantifiers.ts';

/** What an assignment gives a counter. `step` is its own value plus or minus `by`. */
export type CounterValue =
  // `-0` has the key 0, which the fact of a whole number says and that of the literal 0 does not.
  | { kind: 'literal'; value: bigint; negativeZero?: true }
  | { kind: 'length'; array: Variable; operator?: '+' | '-'; by?: bigint }
  | { kind: 'step'; operator: '+' | '-'; by: bigint };

type Assign = Extract<Statement, { kind: 'assign' }>;
export type IndexStep = { from: Variable; operator: '+' | '-'; by: bigint };
type Loop = Extract<Statement, { kind: 'loop' }>;

/** A counter that a statement compares with a whole literal or with the length of an array. */
export type Compared = { counter: Variable } & ({ value: bigint } | { array: Variable });
const COMPARISONS = new Set(['===', '!==', '<', '<=', '>', '>=']);

export interface Counters {
  /** The assignments to index counters, each with what it gives. */
  values: Map<Assign, CounterValue>;
  /** Offset expressions in temporaries that feed array keys or an index-reaching local. */
  indexSteps: Map<Assign, IndexStep>;
  /** By statement, the index counters that it compares: the fact of each comparison stands in front of it. */
  compared: Map<Statement, Compared[]>;
  /** The same of a clause. */
  comparedIn(clause: Expression): Compared[];
  /** The index counters that a loop changes and that have a value before it. */
  changedBy(loop: Loop): Variable[];
  /** Whether no value of the counter can be below 0: none is a step down or a length minus a literal. */
  neverNegative(variable: Variable): boolean;
}

const MAX_KEY = 4294967295n;
const literalOf = (e: Expression) => {
  const found = e.type === 'number' ? integralConstant(e) : undefined;
  return found !== undefined && found >= 0n && found <= MAX_KEY ? found : undefined;
};

const isNegativeZero = (e: Expression) =>
  (e.kind === 'literal' && Object.is(e.value, -0)) || (e.kind === 'unary' && e.operator === '-' && integralConstant(e.operand) === 0n);

// Every node of an expression or a statement, also of the statements inside it.
function visit(node: unknown, found: (node: Record<string, unknown>) => void): void {
  if (typeof node !== 'object' || node === null) return;
  if (!Array.isArray(node)) found(node as Record<string, unknown>);
  for (const part of Object.values(node)) visit(part, found);
}

// The locals and parameters that reach an index: they stand in an index, in a bound of a quantifier, beside a bound
// name in a comparison, in an argument of a call of a function with
// an array parameter, in a returned value while an `ensures` has `result` in one of these places, in a value that is written to
// a field or an element, or in a value that is assigned to one that reaches an index.
function reachingIndex(fn: FunctionIr, body: readonly Statement[]): {
  variables: Set<Variable>;
  indexedAssignments: Set<Assign>;
  assignedTo: Map<Assign, Set<Variable>>;
} {
  const reaches = new Set<Variable>();
  const indexedAssignments = new Set<Assign>();
  // What each assigned variable gets its value from, and which temporary assignments fed it.
  const assigns: { to: Variable; from: Set<Variable>; temporaries: Set<Assign> }[] = [];
  // A temporary stands for its last assignment, or the assignments that reach it through either branch.
  type Temporaries = Map<number, Set<Variable>>;
  type TemporaryAssignments = Map<number, Set<Assign>>;
  const variablesOf = (e: unknown, temporaries: Temporaries): Set<Variable> => {
    const found = new Set<Variable>();
    visit(e, (node) => {
      if (node.kind !== 'variable' || typeof node.variable !== 'object') return;
      const variable = node.variable as Variable;
      if (variable.kind !== 'temporary') found.add(variable);
      else temporaries.get(variable.index)?.forEach((one) => found.add(one));
    });
    return found;
  };
  const assignmentsOf = (e: unknown, temporaries: TemporaryAssignments): Set<Assign> => {
    const found = new Set<Assign>();
    visit(e, (node) => {
      if (node.kind !== 'variable' || typeof node.variable !== 'object') return;
      const variable = node.variable as Variable;
      if (variable.kind === 'temporary') temporaries.get(variable.index)?.forEach((one) => found.add(one));
    });
    return found;
  };
  const selectedAssignmentsOf = (e: Expression, temporaries: TemporaryAssignments): Set<Assign> => {
    if (e.kind === 'variable' && e.variable.kind === 'temporary') {
      return new Set(temporaries.get(e.variable.index));
    }
    if (e.kind !== 'conditional') return new Set();
    return new Set([
      ...selectedAssignmentsOf(e.whenTrue, temporaries),
      ...selectedAssignmentsOf(e.whenFalse, temporaries),
    ]);
  };
  const reach = (e: unknown, temporaries: Temporaries) => variablesOf(e, temporaries).forEach((variable) => reaches.add(variable));
  let resultIndexes = false;
  // What has to have a key at a node: an element index or a quantifier term.
  const keyed = (node: Record<string, unknown>): unknown[] =>
    (node.kind === 'element' ? [node.index] : indexTermsOf(node as unknown as Expression));
  visit(fn.ensures, (node) => {
    if ([...variablesOf(keyed(node), new Map())].some(({ kind }) => kind === 'result')) resultIndexes = true;
  });
  // The indexes, arguments and written values in an expression.
  const uses = (e: unknown, temporaries: Temporaries, assignments: TemporaryAssignments) => visit(e, (node) => {
    if (node.kind === 'element' || node.kind === 'write-element') {
      const index = node.index as Expression;
      if (index.kind === 'variable' && index.variable.kind === 'temporary') {
        assignments.get(index.variable.index)?.forEach((one) => indexedAssignments.add(one));
      }
    }
    reach(keyed(node), temporaries);
    if (node.kind === 'allocate') reach(node.fields, temporaries);
    else if (node.kind === 'array-literal') reach(node.elements, temporaries);
    else if (node.kind === 'call' && fn.callees[node.callee as number]!.fn.parameters.some(({ type }) => isArray(type))) {
      reach(node.arguments, temporaries);
    }
  });
  const merge = <T,>(into: Map<number, Set<T>>, ...branches: Map<number, Set<T>>[]) => {
    for (const branch of branches) {
      for (const [index, from] of branch) into.set(index, new Set([...into.get(index) ?? [], ...from]));
    }
  };
  const walk = (list: readonly Statement[], temporaries: Temporaries, assignments: TemporaryAssignments): void => {
    for (const s of list) {
      if (s.kind === 'if') {
        uses(s.condition, temporaries, assignments);
        const branches = [s.thenBody, s.elseBody].map((branch) => {
          const own = new Map(temporaries);
          const ownAssignments = new Map(assignments);
          walk(branch, own, ownAssignments);
          return { own, ownAssignments };
        });
        temporaries.clear();
        assignments.clear();
        merge(temporaries, ...branches.map(({ own }) => own));
        merge(assignments, ...branches.map(({ ownAssignments }) => ownAssignments));
      } else if (s.kind === 'loop') {
        walk(s.test, temporaries, assignments);
        uses(s.condition, temporaries, assignments);
        for (const { expression } of s.invariants) uses(expression, new Map(), new Map());
        const own = new Map(temporaries);
        const ownAssignments = new Map(assignments);
        walk(s.body, own, ownAssignments);
        walk(s.update, own, ownAssignments);
        merge(temporaries, own);
        merge(assignments, ownAssignments);
      } else {
        uses(s, temporaries, assignments);
        if (s.kind === 'assign') {
          const from = variablesOf(s.value, temporaries);
          if (s.variable.kind === 'temporary') {
            temporaries.set(s.variable.index, from);
            const selected = selectedAssignmentsOf(s.value, assignments);
            assignments.set(s.variable.index, selected.size > 0 ? selected : new Set([s]));
          } else assigns.push({ to: s.variable, from, temporaries: assignmentsOf(s.value, assignments) });
        } else if (s.kind === 'write') reach(s.value, temporaries);
        else if (s.kind === 'write-element') reach([s.index, s.value], temporaries);
        else if (s.kind === 'return' && resultIndexes) reach(s.value, temporaries);
      }
    }
  };
  walk(body, new Map(), new Map());
  for (const { expression } of [...fn.requires, ...fn.ensures]) uses(expression, new Map(), new Map());
  for (let size = -1; size !== reaches.size;) {
    size = reaches.size;
    for (const { to, from } of assigns) if (reaches.has(to)) from.forEach((variable) => reaches.add(variable));
  }
  const assignedTo = new Map<Assign, Set<Variable>>();
  for (const { to, temporaries } of assigns) {
    if (!reaches.has(to)) continue;
    for (const one of temporaries) {
      const all = assignedTo.get(one) ?? new Set<Variable>();
      all.add(to);
      assignedTo.set(one, all);
    }
  }
  return { variables: reaches, indexedAssignments, assignedTo };
}

/** `body` is in temporaries: a temporary stands for the value that was given to it last. */
export function countersOf(fn: FunctionIr, body: readonly Statement[]): Counters {
  type TempValues = Map<number, Expression>;
  const resolve = (e: Expression, temps: TempValues) =>
    (e.kind === 'variable' && e.variable.kind === 'temporary' ? temps.get(e.variable.index) ?? e : e);
  const lengthOf = (e: Expression, temps: TempValues) => {
    const found = resolve(e, temps);
    if (found.kind !== 'array-length') return undefined;
    const array = resolve(found.operand, temps);
    return array.kind === 'variable' && array.variable.kind !== 'temporary' ? array.variable : undefined;
  };
  const valueOf = (target: Variable, value: Expression, temps: TempValues): CounterValue | undefined => {
    const e = resolve(value, temps);
    const constant = literalOf(e);
    if (constant !== undefined) return { kind: 'literal', value: constant, ...(isNegativeZero(e) && { negativeZero: true as const }) };
    const array = lengthOf(e, temps);
    if (array) return { kind: 'length', array };
    if (e.kind !== 'binary' || (e.operator !== '+' && e.operator !== '-')) return undefined;
    const by = literalOf(resolve(e.right, temps));
    if (by === undefined) return undefined;
    const left = resolve(e.left, temps);
    if (left.kind === 'variable' && left.variable === target) return { kind: 'step', operator: e.operator, by };
    const from = lengthOf(e.left, temps);
    return from && { kind: 'length', array: from, operator: e.operator, by };
  };
  const values = new Map<Assign, CounterValue>();
  const others = new Set<Variable>();
  // How many assignments each variable has, in all and in each loop.
  const total = new Map<Variable, number>();
  const inside = new Map<Statement, Map<Variable, number>>();
  // Every comparison of a local; which of them are index counters is known at the end.
  const compared = new Map<Statement, Compared[]>();
  const comparisons = (e: unknown, temps: TempValues): Compared[] => {
    const all: Compared[] = [];
    visit(e, (node) => {
      const one = node as unknown as Expression;
      if (one.kind !== 'binary' || !COMPARISONS.has(one.operator)) return;
      for (const [side, other] of [[one.left, one.right], [one.right, one.left]] as const) {
        if (side.kind !== 'variable' || side.variable.kind !== 'local') continue;
        const value = literalOf(resolve(other, temps));
        const array = lengthOf(other, temps);
        const found = value !== undefined ? { value } : array && { array };
        if (found) all.push({ counter: side.variable, ...found });
      }
    });
    return all;
  };
  const compare = (s: Statement, e: unknown, temps: TempValues) => {
    const all = comparisons(e, temps);
    if (all.length > 0) compared.set(s, all);
  };
  const mergeTemps = (into: TempValues, left: TempValues, right: TempValues) => {
    for (const key of new Set([...into.keys(), ...left.keys(), ...right.keys()])) {
      const value = left.get(key);
      if (value !== undefined && value === right.get(key)) into.set(key, value);
      else into.delete(key);
    }
  };
  const walk = (list: readonly Statement[], loops: readonly Map<Variable, number>[], temps: TempValues): void => {
    for (const s of list) {
      if (s.kind === 'if') compare(s, s.condition, temps);
      else if (s.kind !== 'loop' && 'value' in s) compare(s, s.value, temps);
      if (s.kind === 'assign') {
        const { variable } = s;
        if (variable.kind === 'temporary') {
          temps.set(variable.index, s.value);
          continue;
        }
        if (variable.kind !== 'local' || variable.type !== 'number') continue;
        for (const counts of [total, ...loops]) counts.set(variable, (counts.get(variable) ?? 0) + 1);
        const found = valueOf(variable, s.value, temps);
        if (found) values.set(s, found);
        else others.add(variable);
      } else if (s.kind === 'if') {
        const thenTemps = new Map(temps);
        const elseTemps = new Map(temps);
        walk(s.thenBody, loops, thenTemps);
        walk(s.elseBody, loops, elseTemps);
        mergeTemps(temps, thenTemps, elseTemps);
      } else if (s.kind === 'loop') {
        const counts = new Map<Variable, number>();
        inside.set(s, counts);
        const nextLoops = [...loops, counts];
        walk(s.test, nextLoops, temps);
        const loopTemps = new Map(temps);
        walk(s.body, nextLoops, loopTemps);
        walk(s.update, nextLoops, loopTemps);
        mergeTemps(temps, temps, loopTemps);
      }
    }
  };
  walk(body, [], new Map());
  for (const [assign] of values) if (others.has(assign.variable)) values.delete(assign);
  const reaches = reachingIndex(fn, body);
  for (const [assign] of values) if (!reaches.variables.has(assign.variable)) values.delete(assign);
  const counters = new Set([...values.keys()].map(({ variable }) => variable));
  const indexSteps = new Map<Assign, IndexStep>();
  const addIndexStep = (assign: Assign) => {
    const e = assign.value;
    if (assign.variable.kind !== 'temporary' || e.kind !== 'binary' || (e.operator !== '+' && e.operator !== '-') ||
      e.left.kind !== 'variable' || e.left.variable.kind === 'temporary' || e.left.type !== 'number') return;
    const by = literalOf(e.right);
    if (by !== undefined) indexSteps.set(assign, { from: e.left.variable, operator: e.operator, by });
  };
  for (const assign of reaches.indexedAssignments) addIndexStep(assign);
  for (const [assign, targets] of reaches.assignedTo) {
    if ([...targets].some((target) => !counters.has(target))) addIndexStep(assign);
  }
  const ofCounters = (all: Compared[]) => all.filter(({ counter }) => counters.has(counter));
  for (const [s, all] of compared) compared.set(s, ofCounters(all));
  const falling = new Set<Variable>();
  for (const [{ variable }, value] of values) {
    if (value.kind !== 'literal' && value.operator === '-') falling.add(variable);
  }
  return {
    values,
    indexSteps,
    compared,
    comparedIn: (clause) => ofCounters(comparisons(clause, new Map())),
    // A variable has its value where it is declared, so one with an assignment outside the loop has it before.
    changedBy: (loop) => [...inside.get(loop) ?? []]
      .filter(([variable, count]) => counters.has(variable) && total.get(variable)! > count).map(([variable]) => variable),
    neverNegative: (variable) => !falling.has(variable),
  };
}
