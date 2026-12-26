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
  return [...fn.requires, ...fn.ensures, ...invariants(fn.body)].find(({ expression }) => quantifiersOf(expression).length > 0)
    ?? fn.callees.map((callee) => quantifiedClause(callee.fn)).find((clause) => clause !== undefined);
}
