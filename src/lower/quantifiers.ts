// Where the quantifiers of a typed contract stand.
import type { Clause, Expression, FunctionIr, Statement } from './ir.ts';

export type Quantified = Extract<Expression, { kind: 'quantifier' }>;

/** A quantifier stands only below `&&`, `||` and the branches of `? :`, so only those parts are searched. */
export function quantifiersOf(e: Expression): Quantified[] {
  if (e.kind === 'quantifier') return [e];
  if (e.kind === 'conditional') return [...quantifiersOf(e.whenTrue), ...quantifiersOf(e.whenFalse)];
  if (e.kind !== 'binary' || (e.operator !== '&&' && e.operator !== '||')) return [];
  return [...quantifiersOf(e.left), ...quantifiersOf(e.right)];
}

const invariants = (statements: readonly Statement[]): Clause[] => statements.flatMap((statement) =>
  statement.kind === 'loop' ? [...statement.invariants, ...invariants(statement.body)]
    : statement.kind === 'if' ? [...invariants(statement.thenBody), ...invariants(statement.elseBody)] : []);

/** The first clause with a quantifier of the function, its loops and its callees. */
export function quantifiedClause(fn: FunctionIr): Clause | undefined {
  const seen = new WeakMap<FunctionIr, Clause | null>();
  const find = (current: FunctionIr): Clause | undefined => {
    const cached = seen.get(current);
    if (cached !== undefined) return cached ?? undefined;
    const clause = [...current.requires, ...current.ensures, ...invariants(current.body)]
      .find(({ expression }) => quantifiersOf(expression).length > 0);
    if (clause !== undefined) {
      seen.set(current, clause);
      return clause;
    }
    for (const callee of current.callees) {
      const found = find(callee.fn);
      if (found !== undefined) {
        seen.set(current, found);
        return found;
      }
    }
    seen.set(current, null);
    return undefined;
  };
  return find(fn);
}

const COMPARISONS = new Set(['===', '!==', '<', '<=', '>', '>=']);
const isBound = (e: Expression) => e.kind === 'variable' && e.variable.kind === 'bound';

/**
 * The index terms that a node brings by itself: the bounds of each range of a quantifier, or what a bound name is
 * compared with. The index of an element is not among them.
 */
export function indexTermsOf(e: Expression): Expression[] {
  if (e.kind === 'quantifier') return e.ranges.flatMap(({ start, end }) => [start, end]);
  if (e.kind !== 'binary' || !COMPARISONS.has(e.operator)) return [];
  const other = isBound(e.left) ? e.right : isBound(e.right) ? e.left : undefined;
  return other === undefined || isBound(other) ? [] : [other];
}
