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
type Loop = Extract<Statement, { kind: 'loop' }>;

/** A counter that a statement compares with a whole literal or with the length of an array. */
export type Compared = { counter: Variable } & ({ value: bigint } | { array: Variable });
const COMPARISONS = new Set(['===', '!==', '<', '<=', '>', '>=']);

export interface Counters {
  /** The assignments to index counters, each with what it gives. */
  values: Map<Assign, CounterValue>;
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
function reachingIndex(fn: FunctionIr, body: readonly Statement[]): Set<Variable> {
  const reaches = new Set<Variable>();
  // What each variable that is assigned gets its value from.
  const assigns: { to: Variable; from: Set<Variable> }[] = [];
  // Temporaries are used again, so each stands for what it got last, or in either branch before the place.
  type Temporaries = Map<number, Set<Variable>>;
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
  const reach = (e: unknown, temporaries: Temporaries) => variablesOf(e, temporaries).forEach((variable) => reaches.add(variable));
  let resultIndexes = false;
  // What has to have a key at a node: the index of an element, and what a quantifier adds.
  const keyed = (node: Record<string, unknown>): unknown[] =>
    (node.kind === 'element' ? [node.index] : indexTermsOf(node as unknown as Expression));
  visit(fn.ensures, (node) => {
    if ([...variablesOf(keyed(node), new Map())].some(({ kind }) => kind === 'result')) resultIndexes = true;
  });
  // The indexes, arguments and written values in an expression.
  const uses = (e: unknown, temporaries: Temporaries) => visit(e, (node) => {
    reach(keyed(node), temporaries);
    if (node.kind === 'allocate') reach(node.fields, temporaries);
    else if (node.kind === 'array-literal') reach(node.elements, temporaries);
    else if (node.kind === 'call' && fn.callees[node.callee as number]!.fn.parameters.some(({ type }) => isArray(type))) {
      reach(node.arguments, temporaries);
    }
  });
  const merge = (into: Temporaries, ...branches: Temporaries[]) => {
    for (const branch of branches) {
      for (const [index, from] of branch) into.set(index, new Set([...into.get(index) ?? [], ...from]));
    }
  };
  const walk = (list: readonly Statement[], temporaries: Temporaries): void => {
    for (const s of list) {
      if (s.kind === 'if') {
        uses(s.condition, temporaries);
        const branches = [s.thenBody, s.elseBody].map((branch) => {
          const own = new Map(temporaries);
          walk(branch, own);
          return own;
        });
        temporaries.clear();
        merge(temporaries, ...branches);
      } else if (s.kind === 'loop') {
        walk(s.test, temporaries);
        uses(s.condition, temporaries);
        for (const { expression } of s.invariants) uses(expression, new Map());
        const own = new Map(temporaries);
        walk(s.body, own);
        walk(s.update, own);
        merge(temporaries, own);
      } else {
        uses(s, temporaries);
        if (s.kind === 'assign') {
          const from = variablesOf(s.value, temporaries);
          if (s.variable.kind === 'temporary') temporaries.set(s.variable.index, from);
          else assigns.push({ to: s.variable, from });
        } else if (s.kind === 'write') reach(s.value, temporaries);
        else if (s.kind === 'write-element') reach([s.index, s.value], temporaries);
        else if (s.kind === 'return' && resultIndexes) reach(s.value, temporaries);
      }
    }
  };
  walk(body, new Map());
  for (const { expression } of [...fn.requires, ...fn.ensures]) uses(expression, new Map());
  for (let size = -1; size !== reaches.size;) {
    size = reaches.size;
    for (const { to, from } of assigns) if (reaches.has(to)) from.forEach((variable) => reaches.add(variable));
  }
  return reaches;
}

/** `body` is in temporaries: a temporary stands for the value that was given to it last. */
export function countersOf(fn: FunctionIr, body: readonly Statement[]): Counters {
  const temporaries = new Map<number, Expression>();
  const resolve = (e: Expression) => (e.kind === 'variable' && e.variable.kind === 'temporary' ? temporaries.get(e.variable.index) ?? e : e);
  const lengthOf = (e: Expression) => {
    const found = resolve(e);
    if (found.kind !== 'array-length') return undefined;
    const array = resolve(found.operand);
    return array.kind === 'variable' && array.variable.kind !== 'temporary' ? array.variable : undefined;
  };
  const valueOf = (target: Variable, value: Expression): CounterValue | undefined => {
    const e = resolve(value);
    const constant = literalOf(e);
    if (constant !== undefined) return { kind: 'literal', value: constant, ...(isNegativeZero(e) && { negativeZero: true as const }) };
    const array = lengthOf(e);
    if (array) return { kind: 'length', array };
    if (e.kind !== 'binary' || (e.operator !== '+' && e.operator !== '-')) return undefined;
    const by = literalOf(resolve(e.right));
    if (by === undefined) return undefined;
    const left = resolve(e.left);
    if (left.kind === 'variable' && left.variable === target) return { kind: 'step', operator: e.operator, by };
    const from = lengthOf(e.left);
    return from && { kind: 'length', array: from, operator: e.operator, by };
  };
  const values = new Map<Assign, CounterValue>();
  const others = new Set<Variable>();
  // How many assignments each variable has, in all and in each loop.
  const total = new Map<Variable, number>();
  const inside = new Map<Statement, Map<Variable, number>>();
  // Every comparison of a local; which of them are index counters is known at the end.
  const compared = new Map<Statement, Compared[]>();
  const comparisons = (e: unknown): Compared[] => {
    const all: Compared[] = [];
    visit(e, (node) => {
      const one = node as unknown as Expression;
      if (one.kind !== 'binary' || !COMPARISONS.has(one.operator)) return;
      for (const [side, other] of [[one.left, one.right], [one.right, one.left]] as const) {
        if (side.kind !== 'variable' || side.variable.kind !== 'local') continue;
        const value = literalOf(resolve(other));
        const array = lengthOf(other);
        const found = value !== undefined ? { value } : array && { array };
        if (found) all.push({ counter: side.variable, ...found });
      }
    });
    return all;
  };
  const compare = (s: Statement, e: unknown) => {
    const all = comparisons(e);
    if (all.length > 0) compared.set(s, all);
  };
  const walk = (list: readonly Statement[], loops: readonly Map<Variable, number>[]): void => {
    for (const s of list) {
      if (s.kind === 'if') compare(s, s.condition);
      else if (s.kind !== 'loop' && 'value' in s) compare(s, s.value);
      if (s.kind === 'assign') {
        const { variable } = s;
        if (variable.kind === 'temporary') {
          temporaries.set(variable.index, s.value);
          continue;
        }
        if (variable.kind !== 'local' || variable.type !== 'number') continue;
        for (const counts of [total, ...loops]) counts.set(variable, (counts.get(variable) ?? 0) + 1);
        const found = valueOf(variable, s.value);
        if (found) values.set(s, found);
        else others.add(variable);
      } else if (s.kind === 'if') {
        walk(s.thenBody, loops);
        walk(s.elseBody, loops);
      } else if (s.kind === 'loop') {
        const counts = new Map<Variable, number>();
        inside.set(s, counts);
        for (const part of [s.test, s.body, s.update]) walk(part, [...loops, counts]);
      }
    }
  };
  walk(body, []);
  for (const [assign] of values) if (others.has(assign.variable)) values.delete(assign);
  const reaches = reachingIndex(fn, body);
  for (const [assign] of values) if (!reaches.has(assign.variable)) values.delete(assign);
  const counters = new Set([...values.keys()].map(({ variable }) => variable));
  const ofCounters = (all: Compared[]) => all.filter(({ counter }) => counters.has(counter));
  for (const [s, all] of compared) compared.set(s, ofCounters(all));
  const falling = new Set<Variable>();
  for (const [{ variable }, value] of values) {
    if (value.kind !== 'literal' && value.operator === '-') falling.add(variable);
  }
  return {
    values,
    compared,
    comparedIn: (clause) => ofCounters(comparisons(clause)),
    // A variable has its value where it is declared, so one with an assignment outside the loop has it before.
    changedBy: (loop) => [...inside.get(loop) ?? []]
      .filter(([variable, count]) => counters.has(variable) && total.get(variable)! > count).map(([variable]) => variable),
    neverNegative: (variable) => !falling.has(variable),
  };
}
