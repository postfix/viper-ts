// The small typed form between the checked syntax tree and Viper (design "Lowering and Viper output").
// Blocks are flattened into their lists, parentheses are dropped and `old(e)` is `e`.
import type { SourcePosition } from '../evidence/receipt.ts';
import type { ValueType } from '../frontend/subset.ts';

export type { ValueType };

export type UnaryOperator = '!' | '-';
export type BinaryOperator = '+' | '-' | '*' | '/' | '%' | '<' | '<=' | '>' | '>=' | '===' | '!==' | '&&' | '||';

/**
 * One object for each variable: every use holds the same object.
 * - `parameter`: `index` is its position in the parameter list, which is also its position in an input.
 * - `local`: `index` counts on after the parameters, in source order.
 * - `copy`: the variable that the body uses for a parameter that it assigns; `index` is the parameter's.
 *   The body starts by assigning it from the parameter, so clauses see the entry value.
 * - `result`: the returned value, only in `ensures`; `index` is -1.
 * - `temporary`: holds the value of one operation of the body (temporaries.ts); `index` counts from 0 and
 *   `name` is empty.
 */
export interface Variable {
  kind: 'parameter' | 'local' | 'copy' | 'result' | 'temporary';
  index: number;
  name: string;
  type: ValueType;
}

/** In a clause, `span` is the clause's whole JSON string in contracts.json. */
interface Node { span: SourcePosition }

export type Expression = Node & { type: ValueType } & (
  | { kind: 'literal'; value: bigint | boolean | number }
  | { kind: 'variable'; variable: Variable }
  | { kind: 'unary'; operator: UnaryOperator; operand: Expression }
  | { kind: 'binary'; operator: BinaryOperator; left: Expression; right: Expression }
  | { kind: 'conditional'; condition: Expression; whenTrue: Expression; whenFalse: Expression }
);

export type Statement = Node & (
  | { kind: 'assign'; variable: Variable; value: Expression }
  | { kind: 'if'; condition: Expression; thenBody: Statement[]; elseBody: Statement[] }
  | { kind: 'return'; value: Expression }
);

export interface Clause extends Node {
  /** `requires[0]`, `ensures[1]`. */
  id: string;
  expression: Expression;
}

export interface FunctionIr extends Node {
  name: string;
  parameters: Variable[];
  /** The `local` and `copy` variables, in the order in which they are declared in the program. */
  locals: Variable[];
  returnType: ValueType;
  requires: Clause[];
  ensures: Clause[];
  body: Statement[];
}
