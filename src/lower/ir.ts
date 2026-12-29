// The small typed form between the checked syntax tree and Viper (design "Lowering and Viper output").
// Blocks are flattened into their lists and parentheses are dropped. `old(e)` is `e` with its field reads in
// the state `entry`.
import type { SourcePosition } from '../evidence/receipt.ts';
import type { ValueType } from '../frontend/subset.ts';
import type { ArrayKind, ElementType, Nullable, Nullish, ScalarType } from '../values.ts';
import type { Callee } from './lower.ts';

export type { ValueType };
/** Of a variable or an expression. A record and an array are references to an object. */
export type Type = ScalarType | 'record' | ArrayKind;

// On numbers only; each converts its operands to 32 bits.
export type BitOperator = '&' | '|' | '^' | '<<' | '>>' | '>>>';
export type UnaryOperator = '!' | '-' | '~' | 'Math.abs' | 'Math.sqrt' | 'Math.floor' | 'Math.ceil' | 'Math.trunc' | 'Math.round' | 'Math.sign'
  | 'Number.isNaN' | 'Number.isFinite' | 'Number.isInteger' | 'Number.isSafeInteger';
export type BinaryOperator = '+' | '-' | '*' | '/' | '%' | '**' | BitOperator | '<' | '<=' | '>' | '>=' | '===' | '!==' | '&&' | '||' | 'Math.max' | 'Math.min' | 'Object.is';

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
  kind: 'parameter' | 'local' | 'copy' | 'result' | 'temporary' | 'bound';
  index: number;
  name: string;
  type: Type;
  /** The modeled fields of a record parameter or of the elements of an array parameter. */
  fields?: string[];
  /** A parameter of a literal union: the only strings that it has at entry, sorted, in the form of a file. */
  literals?: readonly string[];
  /** A parameter of a tuple type: its length. */
  length?: number;
  /** Of a tagged type: what it can be beside its base type. */
  nullable?: readonly Nullish[];
}

/** A bound name of a quantifier, a whole number with `start <= name < end`. */
export interface Range { variable: Variable; start: Expression; end: Expression }

/** In a clause, `span` is the clause's whole JSON string in contracts.json. */
interface Node { span: SourcePosition }

/** The value at entry, or the present one: in `ensures`, the value at the end. */
export type State = 'entry' | 'current';

export type Expression = Node & { type: Type } & (
  /** `constant` names the module constant that the literal is the value of. */
  | { kind: 'literal'; value: bigint | boolean | number | string | null | undefined; constant?: string }
  /** A value of the base type where a tagged value is wanted. */
  | { kind: 'wrap'; type: Nullable; operand: Expression }
  /** `.length` of a string. */
  | { kind: 'length'; type: 'number'; operand: Expression }
  /** `.length` of an array. */
  | { kind: 'array-length'; type: 'number'; operand: Expression; state: State }
  // `a[e]`, with or without `!`, which the lowering drops (M6 design D10).
  | { kind: 'element'; type: ElementType; array: Expression; index: Expression; state: State }
  /** A tagged value used as its base type: an obligation proves that it holds a value. */
  | { kind: 'narrow'; type: ValueType; operand: Expression }
  | { kind: 'variable'; variable: Variable }
  /** `forall` and `exists` of a clause. A second name is that of a quantifier of the same kind, the whole condition. */
  | { kind: 'quantifier'; type: 'boolean'; quantifier: 'forall' | 'exists'; ranges: Range[]; body: Expression }
  | { kind: 'unary'; operator: UnaryOperator; operand: Expression }
  | { kind: 'binary'; operator: BinaryOperator; left: Expression; right: Expression }
  | { kind: 'conditional'; condition: Expression; whenTrue: Expression; whenFalse: Expression }
  | { kind: 'field'; object: Variable; field: string; type: ScalarType; state: State }
  | { kind: 'element-field'; object: ElementRead; field: string; type: ScalarType; state: State }
  /** A new object. The fields are in source order. */
  | { kind: 'allocate'; fields: { name: string; value: Expression }[]; type: 'record' }
  | { kind: 'array-literal'; elements: Expression[]; type: ArrayKind }
  /** A call of `FunctionIr.callees[callee]`. */
  | { kind: 'call'; callee: number; arguments: Expression[] }
);

export type ElementRead = Extract<Expression, { kind: 'element' }>;

export type Statement = Node & (
  | { kind: 'assign'; variable: Variable; value: Expression }
  | { kind: 'if'; condition: Expression; thenBody: Statement[]; elseBody: Statement[] }
  | { kind: 'return'; value: Expression }
  /** `a.f = e`. `targetSpan` is that of `a.f`. */
  | { kind: 'write'; object: Variable; field: string; value: Expression; targetSpan: SourcePosition }
  | { kind: 'write-element-field'; object: ElementRead; field: string; value: Expression; targetSpan: SourcePosition }
  /**
   * `a[i] = e`. `targetSpan` is that of `a[i]`. `update` says that `value` reads that element by these two
   * expressions, which JavaScript evaluates once.
   */
  | { kind: 'write-element'; array: Expression; index: Expression; value: Expression; update?: true; targetSpan: SourcePosition }
  /**
   * A `while` or a `for`, whose `init` stands as statements before it. `test` computes what `condition` reads
   * and is empty until temporaries.ts fills it. `scope` has the record variables in scope, in the order of
   * their declaration.
   */
  | {
    kind: 'loop'; index: number; form: 'while' | 'for'; test: Statement[]; condition: Expression; body: Statement[];
    update: Statement[]; invariants: Clause[]; scope: Variable[];
    /** The variables of a literal union in scope that the body can assign. */
    literal?: Variable[];
  }
  /** A call whose value is not used. */
  // A call whose value is dropped: of a function, or of `Math`.
  | { kind: 'evaluate'; value: Expression }
);

export interface Clause extends Node {
  /** `requires[0]`, `ensures[1]`. */
  id: string;
  expression: Expression;
}

export interface Effect extends Node {
  /** `effects[0]`. */
  id: string;
  /** The index of the root among the parameters. */
  parameter: number;
  field: string;
  mode: 'read' | 'write';
}

/** An effect on the elements of the array parameter `parameter`. */
export interface ElementEffect extends Node {
  id: string;
  parameter: number;
  mode: 'read' | 'write';
}

export interface FunctionIr extends Node {
  name: string;
  parameters: Variable[];
  /** The `local` and `copy` variables, in the order in which they are declared in the program. */
  locals: Variable[];
  returnType: ScalarType;
  returnLiterals?: readonly string[];
  returnNullable?: readonly Nullish[];
  requires: Clause[];
  ensures: Clause[];
  /** The modeled fields, in their order. */
  fields: { name: string; type: ValueType; literals?: readonly string[]; nullable?: readonly Nullish[] }[];
  /** The effects on fields, in the order of the contract. */
  effects: Effect[];
  /** Those on the elements of arrays, which count in the same IDs. Without them the property is left out. */
  elementEffects?: ElementEffect[];
  /** Field effects on the entry objects of record-array parameters. */
  elementFieldEffects?: (ElementEffect & { field: string })[];
  /** The functions that the body calls, in the order of their first call. */
  callees: Callee[];
  /** The target, or a function that it calls, uses `Math`: replay then tries more numbers. */
  math?: true;
  // Where a value that can be a built-in goes where the search for its replacement does not follow.
  openKey?: SourcePosition;
  body: Statement[];
}
