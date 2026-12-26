// The counters of a function (M6 design "Indexes"): a local number whose every value is a whole literal, the length
// of an array, one of these plus or minus a whole literal, or itself plus or minus one. The syntax decides it. The
// facts of semantics/index.vpr then give the counter a key, so that it can be an index.
import type { Expression, Statement, Variable } from './ir.ts';
import { integralConstant } from './lengths.ts';

/** What an assignment gives a counter. `step` is its own value plus or minus `by`. */
export type CounterValue =
  // `-0` has the key 0, which the fact of a whole number says and that of the literal 0 does not.
  | { kind: 'literal'; value: bigint; negativeZero?: true }
  | { kind: 'length'; array: Variable; operator?: '+' | '-'; by?: bigint }
  | { kind: 'step'; operator: '+' | '-'; by: bigint };

type Assign = Extract<Statement, { kind: 'assign' }>;

/** A counter that a statement compares with a whole literal or with the length of an array. */
export type Compared = { counter: Variable } & ({ value: bigint } | { array: Variable });
const COMPARISONS = new Set(['===', '!==', '<', '<=', '>', '>=']);

export interface Counters {
  /** The assignments to counters, each with what it gives. */
  values: Map<Assign, CounterValue>;
  /** By statement, the counters that it compares: the fact of each comparison stands in front of it. */
  compared: Map<Statement, Compared[]>;
  /** The counters that a loop changes and that have a value before it. */
  changedBy(loop: Extract<Statement, { kind: 'loop' }>): Variable[];
}

const MAX_KEY = 4294967295n;
const literalOf = (e: Expression) => {
  const found = e.type === 'number' ? integralConstant(e) : undefined;
  return found !== undefined && found >= 0n && found <= MAX_KEY ? found : undefined;
};

const isNegativeZero = (e: Expression) =>
  (e.kind === 'literal' && Object.is(e.value, -0)) || (e.kind === 'unary' && e.operator === '-' && integralConstant(e.operand) === 0n);

/** `body` is in temporaries: a temporary stands for the value that was given to it last. */
export function countersOf(body: readonly Statement[]): Counters {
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
  // Every comparison of a number variable; which of them are counters is known at the end.
  const compared = new Map<Statement, Compared[]>();
  const compare = (s: Statement, e: unknown): void => {
    if (typeof e !== 'object' || e === null) return;
    const one = e as Expression;
    if (one.kind === 'binary' && COMPARISONS.has(one.operator)) {
      for (const [side, other] of [[one.left, one.right], [one.right, one.left]] as const) {
        if (side.kind !== 'variable' || side.variable.kind !== 'local') continue;
        const value = literalOf(resolve(other));
        const array = lengthOf(other);
        const found = value !== undefined ? { value } : array && { array };
        if (found) compared.set(s, [...(compared.get(s) ?? []), { counter: side.variable, ...found }]);
      }
    }
    Object.values(e).forEach((part) => compare(s, part));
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
  const counters = new Set([...values.keys()].map(({ variable }) => variable));
  for (const [s, all] of compared) compared.set(s, all.filter(({ counter }) => counters.has(counter)));
  return {
    values,
    compared,
    changedBy: (loop) => [...inside.get(loop) ?? []]
      .filter(([variable, count]) => !others.has(variable) && total.get(variable)! > count).map(([variable]) => variable),
  };
}
