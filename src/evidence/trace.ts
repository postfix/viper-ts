// Runs the typed form of a target on concrete inputs and evaluates the clauses of its invariants and of its
// callees' preconditions where they stand (M4 design "What a rejected invariant means").
import type { Work } from '../evaluate.ts';
import type { FunctionIr } from '../lower/ir.ts';
import type { Outcome } from './container.ts';
import type { FileInput, Input, InputObject } from './input.ts';
import type { SourcePosition, Value } from './receipt.ts';

export interface FalseClause {
  kind: 'invariant' | 'call_requires';
  /** `invariants[i].clauses[j]`, or `requires[j]` of the callee. */
  clauseId: string;
  /** The index in `fn.callees`. */
  callee?: number;
  /** The loop or the call. */
  span: SourcePosition;
  /** 0 at the first test of the condition; null for a call. */
  iteration: number | null;
  /** The scalar variables in scope, or the arguments. */
  state: { name: string; value: Value }[];
}

export type Trace = { end: 'returned'; value: Value; heap: InputObject[]; first?: FalseClause }
  | { end: 'division-by-zero'; first?: FalseClause }
  | { end: 'work' | 'too-large'; first?: FalseClause };

export interface TraceReport { status: 'clause_false' | 'nothing_found' | 'not_finished'; input?: FileInput; first?: FalseClause }

export function traceFunction(fn: FunctionIr, input: Input, work: Work): Trace {
  throw new TypeError('loops and calls are not built yet');
}

/** The traces of the inputs, each compared with what Node did with it: `ran` has null where it did nothing usable. */
export function traceTarget(
  fn: FunctionIr, inputs: readonly Input[], ran: readonly (Outcome | null)[],
): Promise<TraceReport | { inconsistent: string }> {
  throw new TypeError('loops and calls are not built yet');
}
