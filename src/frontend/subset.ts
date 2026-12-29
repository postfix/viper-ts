// The list of allowed syntax. A node passes only when a case below names its kind and every
// one of its children; anything else is rejected.
import { dirname, relative } from 'node:path';
import type { Checker } from 'typescript/async';
import { otherUndefineds, undefinedIsHidden } from './global-undefined.ts';
import { GLOBAL_NUMBERS, globalsAt, libraryGlobals, NUMBER_PREDICATES } from './builtins.ts';
import { libraryMaths, MATH_CONSTANTS, MATH_FUNCTIONS, mathIsHidden, refusedCall } from './math.ts';
import {
  NodeFlags, SyntaxKind, type ArrayLiteralExpression, type BinaryExpression, type Block, type CallExpression, type ConditionalExpression, type ExpressionStatement,
  type ArrowFunction, type Expression, type FunctionDeclaration, type Identifier, type IfStatement, type Node, type ObjectLiteralExpression, type ParenthesizedExpression,
  type ElementAccessExpression, type NonNullExpression, type PrefixUnaryExpression, type StringLiteral, type PropertyAccessExpression, type PropertyAssignment, type ReturnStatement,
  type ShorthandPropertyAssignment, type SourceFile, type Statement, type TypeNode, type VariableStatement,
  type ForStatement, type VariableDeclarationList, type WhileStatement, type BigIntLiteral, isParenthesizedExpression,
} from 'typescript/ast';
import { declaratorOf, functionValue, isDefaultExport, isValue, WRITTEN_TYPE, type FunctionNode } from './functions.ts';
import type { SourcePosition } from '../evidence/receipt.ts';
import { ruleFor, ruleOn, rules, updateOf, type Update } from '../lower/lower.ts';
import { arrayDomainsOverlap, arrayOf, domainType, elementLiteralsOf, elementNullablesOf, elementOf, elementTypeOf, type ElementType, isArray, MAX_ARRAYS, MAX_RECORD_FIELDS, MAX_RECORD_PARAMETERS, type ArrayKind, type ValueType, baseOf, isTagged, type Nullish, type ScalarType } from '../values.ts';
import { bare, constantRules, MAX_BIGINT_LITERAL, type Constant, type ConstantUse } from './constants.ts';
import { numberLiteralProblem } from './number-literal.ts';
import { hidingDirectiveInSource } from './precheck.ts';
import { stringLiteralProblem } from './string-literal.ts';
import type { ProjectTarget } from './project.ts';
import type { InvariantEntry, TargetContract } from './contracts.ts';
import {
  followType, MAX_LITERALS, modeledFields, readArrayType, readRecordArrayType, recordOf, sameRecordType, type ArrayType, type Field, type Known, type Member, type RecordArrayType,
  type ReadTypes, type RecordType, type Refused,
} from './records.ts';
import type { Type } from '../lower/ir.ts';
import { closedMessage } from './capabilities.ts';
import { replacements } from './replaced.ts';

export type { Field, ValueType };
/** The type of an expression: of a value, of an array, or of a record. */
export type RecordArrayBinding = RecordArrayType & RecordType;
export type ExpressionType = ScalarType | ArrayKind | RecordType | RecordArrayBinding;

export const isRecordArray = (type: ExpressionType | undefined): type is RecordArrayBinding =>
  typeof type === 'object' && 'element' in type;
/** The name of a type in the signatures of the rules. */
export const kindOf = (type: ExpressionType) => (typeof type === 'string' ? type : isRecordArray(type) ? 'record[]' : 'record');
// A kind in the words of a message.
const words = (kind: Type) => (kind === 'nullish' ? 'null or undefined' : isArray(kind) ? `${elementOf(kind)} array${elementLiteralsOf(kind) ? " with a literal element domain" : ""}`
  : kind.endsWith('?') ? `${kind.slice(0, -1)} that can be null or undefined` : kind);
// The base type of a tagged kind, or the kind itself.
const baseKindOf = (kind: Type): Type => (kind !== 'record' && kind !== 'nullish' && !isArray(kind) && isTagged(kind)
  ? baseOf(kind) : kind);
const aOrNone = (kind: Type) => (kind === 'nullish' ? '' : 'a ');
export type ReasonCode =
  'UNSUPPORTED_SYNTAX' | 'UNSUPPORTED_TYPE' | 'MISSING_RETURN' | 'UNSUPPORTED_CALL' | 'MISSING_INVARIANT' | 'INVALID_CONTRACT';
export interface Rejection {
  reasonCode: ReasonCode;
  message: string;
  /** UTF-16 offsets in the source file; null when the cause is in the contract. */
  range: { start: number; end: number } | null;
}
/** A record parameter has the modeled fields that its type declares. */
export type Parameter =
  // `type` is the base type; `nullable` what the parameter can be beside it.
  | { name: string; type: ValueType; literals?: readonly string[]; nullable?: readonly Nullish[] }
  | { name: string; type: 'record'; fields: Field[] }
  // `length` is that of a tuple.
  | ({ name: string; type: 'array' } & ArrayType)
  | { name: string; type: 'array'; element: 'record'; fields: Field[]; length?: number; literals?: never; nullable?: never };

/** What a declared type allows: the values of its base type, or of its literals, and its `nullable`. */
export interface Declared { type: ScalarType | ArrayKind; recordFields?: readonly string[]; literals?: readonly string[] | undefined; nullable?: readonly Nullish[] | undefined }

/** The static type of a parameter, result or variable with this base type. */
const DIFFERENT_RECORDS = 'the two sides of ? : have different record types';
export const staticType = (type: ValueType, nullable?: readonly Nullish[]): ScalarType => (nullable ? `${type}?` : type);
export interface FunctionCheck {
  reasonCode: ReasonCode | null;
  rejections: Rejection[];
  /** IDs of the rules that the function body uses, sorted. */
  rules: string[];
  parameters: Parameter[];
  returnType: ValueType | null;
  /** The domain of the result, when its type is a literal union. */
  returnLiterals?: readonly string[];
  /** What the result can be beside `returnType`. */
  returnNullable?: readonly Nullish[];
  /** Set when `undefined` in a clause would not be the global one. */
  undefinedHidden?: true;
  /** Set when a clause can use `Math`: it is read, and the name means that of the library at the function. */
  math?: true;
  /** By the position of its name, each use of a qualified constant. */
  constants?: ReadonlyMap<number, Constant>;
  /** By the position of its name, each local that is declared with a type that limits or widens its values. */
  localDomains?: ReadonlyMap<number, Declared>;
  /** With arrays open, the element accesses of the body, when it has some: the clauses count to the same limit. */
  elementAccesses?: number;
  /** The modeled fields of the target, in their order. */
  fields: Field[];
  /** The type of each record parameter, by its name. */
  records: ReadonlyMap<string, RecordType>;
  /**
   * Where the function first uses each rule, by its ID, and each type of its signature, of a modeled field and of
   * the result of a call. The capabilities that the function needs are those of these keys and of the rules of
   * its clauses, and a closed one points here.
   */
  places: ReadonlyMap<string, { start: number; end: number }>;
  /** The global values that a clause can name: `NaN` and `Infinity` of the library. */
  globals?: string[];
  /** The first use of the library's `Math` in the function. */
  mathAt?: { start: number; end: number };
  /** The loops of the body. */
  loops: LoopCheck[];
}

/** What the check of a caller needs of a callee that has passed its own checks. `target` is its index. */
export interface CalleeSignature { target: number; check: FunctionCheck; effects: TargetContract['effects'] }
/** `refused` has the index of a target that has no signature. */
export type CalleeEntry = { signature: CalleeSignature } | { problem: string } | { refused: number };

/**
 * A name that is in scope at a loop: what an invariant of the loop can use. A record type has only those
 * of its value fields that the function models. `hidden` marks an outer record variable whose name an inner
 * block uses again, and is that name in its declaration: no invariant can name it, and the lines of the loop
 * keep its permission all the same.
 */
export interface LoopName { name: string; type: ExpressionType; parameter: boolean; assigned: boolean; hidden?: Identifier }
/** `scope` is in the order of the declarations. `condition` and `update` are without their outer brackets. */
export interface LoopCheck {
  node: WhileStatement | ForStatement;
  span: SourcePosition;
  scope: LoopName[];
  condition: SourcePosition;
  update: SourcePosition | null;
}

// Design limit "Nesting of expressions and statements": operators, conditional expressions, blocks and `if`s.
const MAX_DEPTH = 200;
// Design limit "Length of a target function", checked before anything in it is read.
export const MAX_FUNCTION_LENGTH = 262_144;
// M4 design "Limits of one target": the record variables whose permissions one loop can have to state.
const MAX_LOOP_RECORDS = 256;
// M6 design "Limits of one target": the array parameters and variables of one function.
const MAX_LITERAL_ELEMENTS = 32;
export const MAX_ELEMENT_ACCESSES = 200;
export const TOO_MANY_ACCESSES = `more than ${MAX_ELEMENT_ACCESSES} element accesses in the body and the clauses`;

/** The element accesses that are written below `node`. */
export function elementAccesses(node: Node): number {
  let found = 0;
  const waiting = [node];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    if (next.kind === SyntaxKind.ElementAccessExpression) found++;
    next.forEachChild((child) => { waiting.push(child); });
  }
  return found;
}
// Design limit "Rejections listed for one target": a receipt could not hold hundreds of thousands.
const MAX_REJECTIONS = 100;

/** The first rejections, and `last` to say how many more there are. */
export function listed<T>(all: T[], last: (more: number) => T): T[] {
  return all.length > MAX_REJECTIONS ? [...all.slice(0, MAX_REJECTIONS), last(all.length - MAX_REJECTIONS)] : all;
}
// Design limit "Length of a bigint literal", in UTF-16 units of the source text.
// Design "Record types": the schemas of a receipt and of an input hold no longer name of a field.
const MAX_FIELD_NAME = 1000;
// Design "Limits of one target". Parameters, fields, effects and accesses multiply each other in the checks,
// the program and the receipt. These bound the products; emit.ts bounds the text of the program.
const MAX_EFFECTS = 4096;
const MAX_MODELED_FIELDS = 4096;
// The names of the fields of all record parameters together, each with the name of its parameter and its own.
const MAX_FIELD_PATHS_LENGTH = 262_144;

const OPERATORS = new Map<SyntaxKind, string>([
  [SyntaxKind.ExclamationToken, '!'], [SyntaxKind.MinusToken, '-'], [SyntaxKind.PlusToken, '+'],
  [SyntaxKind.AsteriskToken, '*'], [SyntaxKind.SlashToken, '/'], [SyntaxKind.PercentToken, '%'],
  [SyntaxKind.AsteriskAsteriskToken, '**'],
  [SyntaxKind.LessThanToken, '<'], [SyntaxKind.LessThanEqualsToken, '<='],
  [SyntaxKind.GreaterThanToken, '>'], [SyntaxKind.GreaterThanEqualsToken, '>='],
  [SyntaxKind.EqualsEqualsEqualsToken, '==='], [SyntaxKind.ExclamationEqualsEqualsToken, '!=='],
  [SyntaxKind.AmpersandAmpersandToken, '&&'], [SyntaxKind.BarBarToken, '||'],
  [SyntaxKind.AmpersandToken, '&'], [SyntaxKind.BarToken, '|'], [SyntaxKind.CaretToken, '^'], [SyntaxKind.TildeToken, '~'],
  [SyntaxKind.LessThanLessThanToken, '<<'], [SyntaxKind.GreaterThanGreaterThanToken, '>>'],
  [SyntaxKind.GreaterThanGreaterThanGreaterThanToken, '>>>'],
]);

// The operators that convert their operands to 32 bits.
const BIT_OPERATORS = new Set(['&', '|', '^', '~', '<<', '>>', '>>>']);

const MASK_ONLY = 'the operator & on bigint values is supported only with a mask of the form 2^k - 1';
const MAX_MASK_BITS = 1024n;
// Number::exponentiate is approximated by the engine for most operands (design, "`**`").
const NO_NUMBER_POWER = 'the operator ** on numbers is not supported: ECMAScript lets the engine approximate it, as Math.pow; ' +
  'write a product such as x * x';

// A bigint literal `2^k - 1`, with `k` up to 1024, also in parentheses.
function isMask(node: Node): boolean {
  let at = node;
  while (isParenthesizedExpression(at)) at = at.expression;
  if (at.kind !== SyntaxKind.BigIntLiteral) return false;
  const value = BigInt((at as BigIntLiteral).text.slice(0, -1).replaceAll('_', ''));
  return (value & (value + 1n)) === 0n && value < 1n << MAX_MASK_BITS;
}

// Why this bit operation on bigint values is refused: `|` and `^` have no exact integer meaning, and `&` only
// with a mask.
function refusedOnBigint(operator: string, operands: readonly Node[]): string | undefined {
  if (operator === '|' || operator === '^') return `the operator ${operator} on bigint values is not supported`;
  return operator === '&' && !operands.some(isMask) ? MASK_ONLY : undefined;
}

type Reject = (node: Node, message: string) => void;

/** What the check of an expression needs; function bodies and contract clauses share that check. */
export interface ExpressionContext {
  /** Not on the list of allowed syntax. */
  reject: Reject;
  rejectType: Reject;
  /** Gets the ID of each rule used, with the node that uses it. A set of the IDs is enough for that. */
  used: { add(rule: string, node: Node): unknown };
  identifier(node: Identifier): ExpressionType | undefined;
  /** Arrays are read: a refused literal says where one may stand. */
  arraysOpen?: boolean;
  /** `a[e]` of an element of the type. */
  element?(type: ElementType, node: ElementAccessExpression): void;
  /** `a.f`, after the check of its form. */
  property(node: PropertyAccessExpression, object?: ExpressionType): ExpressionType | undefined;
  /** Both sides of `? :` need one record type: in a function body, not in a clause. */
  sameRecords: boolean;
  /** The two sides of `? :` have a field of this name with types that only a use of the field tells apart. */
  differs(name: string, node: Node): void;
  /** See numberLiteralProblem. */
  printsSeparatedLiterals: boolean;
  /** `old` in a clause, and a call of a function in a body. */
  call?(node: CallExpression, depth: number): ExpressionType | undefined;
  /**
   * How many operations with a check of their own were read: a division of bigints, a read of an element, and a
   * use of a tagged value as its base type. Whoever adds such an operation counts it here.
   */
  checks: { count: number };
  /** Whether this `undefined` is the global one. */
  globalUndefined(node: Identifier): boolean;
  /** Whether this `Math` is that of the library, and is read. */
  math(node: Identifier): boolean;
  /** Whether this `Number.<name>` or `Object.<name>` is that of the library, and is read. */
  builtin(access: PropertyAccessExpression): boolean;
}

interface Variable {
  kind: 'parameter' | 'const' | 'let';
  /** Undefined when it was rejected, which silences the checks of its uses. */
  type?: ExpressionType | undefined;
  /** False until the end of its declaration. */
  declared: boolean;
  /** The body assigns it. */
  assigned?: boolean;
  /** Made at the first loop that has the variable in scope. */
  loopName?: LoopName;
  /** The name in its declaration. */
  at: Identifier;
}

interface Visible { variable: Variable; hidden: boolean }

// One per statement list. A function body shares its scope with the parameters.
interface Scope { parent?: Scope; variables: Map<string, Variable> }

interface Walk extends Pick<ExpressionContext, 'reject' | 'rejectType' | 'used' | 'printsSeparatedLiterals'> {
  /** The positions of the identifiers `undefined` of the target that are not the global one. */
  otherUndefineds: ReadonlySet<number>;
  /** The positions of the identifiers of the target that mean a global value of the library. */
  globals: ReadonlySet<number>;
  /** The positions of the identifiers `Math` of the target that mean that of the library. */
  maths: ReadonlyMap<number, Identifier>;
  /** By the position of its name, each identifier of the target that names a variable of a module. */
  constants: ReadonlyMap<number, ConstantUse>;
  rejectName: Reject;
  /** The written type, or undefined after rejecting it. */
  typeOf: (node: TypeNode) => Promise<ExpressionType | undefined>;
  /** The domain of each written type that typeOf read as a literal union. */
  domains: Map<TypeNode, readonly string[]>;
  /** What each written type that typeOf read allows beside its base type. */
  nullables: Map<TypeNode, readonly Nullish[]>;
  localDomains: Map<number, Declared>;
  returnType?: ScalarType | undefined;
  /** The type of each returned value of a function whose result type is not written, when such a result is read. */
  returned?: ExpressionType[];
  /** Such a function has a return whose value has no type, and a call of a function that is itself refused. */
  untypedReturn?: true;
  refusedCall?: true;
  /** The names of the fields that are read, written or created. */
  modeled: Set<string>;
  /** The record types of the parameters and then of the variables, each with what a rejection points at. */
  declared: { type: RecordType; at: Node }[];
  /** The fields whose types differ between two sides of `? :`, which is refused for a field that is used. */
  differing: { name: string; node: Node }[];
  /** The fields of a type that have a rejection of their own. */
  reported: Map<RecordType, Set<string>>;
  callees: ReadonlyMap<CallExpression, CalleeEntry>;
  rejectCall: Reject;
  /** Notes a type that no rule of the function need show: that of a field, or of the result of a call. */
  typed: (type: ScalarType, node: Node) => void;
  /** The fields that calls bring into the function, each with the call. */
  brought: { name: string; type: ValueType; literals?: readonly string[] | undefined; nullable?: readonly Nullish[] | undefined;
    callee: string; call: Node }[];
  /** Whether the file itself declares a function of this name: otherwise a callee is in another file. */
  declaresFunction: (name: string) => boolean;
  /** Whether the gate of arrays is open. */
  arraysOpen: boolean;
  recordArraysOpen: boolean;
  recordViews: Map<RecordType, Node>;
  recordCalls: { element: RecordType; fields: Field[]; argument: Node }[];
  arrayKinds: Set<ArrayKind>;
  /** The array parameters and variables so far. */
  arrays: number;
  /** The length of each written tuple type that typeOf read. */
  lengths: Map<TypeNode, number>;
  /** How many loops are around the statement. */
  inLoop: number;
  /** Each loop, in source order. */
  loops: { node: WhileStatement | ForStatement; scope: Visible[]; condition: Node; update: Node | null }[];
  /** Over this number of loops the function is refused for a missing invariant, and no scope is read. */
  scopedLoops: number;
}

function lookup(scope: Scope | undefined, name: string): Variable | undefined {
  return scope && (scope.variables.get(name) ?? lookup(scope.parent, name));
}

// The variable that an identifier means at this point of the text.
function resolve(walk: Walk, node: Identifier, scope: Scope): Variable | undefined {
  const variable = lookup(scope, node.text);
  const constant = walk.constants.get(node.pos);
  if (!variable && constant && 'problem' in constant) walk.rejectName(node, constant.problem);
  else if (!variable) walk.rejectName(node, `${node.text} is not a parameter or local variable`);
  else if (!variable.declared) walk.rejectName(node, `${node.text} is used before its declaration`);
  else return variable;
  return undefined;
}

// Rejects every child that the caller does not read, so that no part of a node goes unexamined.
export function only(walk: Pick<ExpressionContext, 'reject'>, node: Node, parts: Iterable<Node | undefined>): void {
  // A list can be long: no argument for each element, and no search through it.
  const read = new Set(parts);
  node.forEachChild((child) => {
    if (!read.has(child)) walk.reject(child, `${SyntaxKind[child.kind]} is not supported here`);
  });
}

function unwrapped(context: Pick<ExpressionContext, 'reject'>, node: Node): Node {
  while (node.kind === SyntaxKind.ParenthesizedExpression) {
    const inner = (node as ParenthesizedExpression).expression;
    only(context, node, [inner]);
    node = inner;
  }
  return node;
}

// Whether `a.f` has the one accepted form: a name, then a field name.
function accessOfName(context: Pick<ExpressionContext, 'reject'>, node: PropertyAccessExpression): boolean {
  const { expression, name } = node;
  // `?.` is a child that is not listed here.
  only(context, node, [expression, name]);
  const object = unwrapped(context, expression);
  if (object.kind === SyntaxKind.Identifier && name.kind === SyntaxKind.Identifier) return true;
  context.reject(node, 'a field can be read and written only as a.f, where a is a parameter or a local variable');
  return false;
}

function recordElementObject(node: Node): ElementAccessExpression | undefined {
  node = unbracketed(node);
  if (node.kind === SyntaxKind.NonNullExpression) node = unbracketed((node as NonNullExpression).expression);
  if (node.kind !== SyntaxKind.ElementAccessExpression) return undefined;
  const array = unbracketed((node as ElementAccessExpression).expression);
  return array.kind === SyntaxKind.Identifier ? node as ElementAccessExpression : undefined;
}

/** The name in `a.f` of an accepted form. */
export function objectName({ expression }: PropertyAccessExpression): Identifier {
  return unbracketed(expression) as Identifier;
}

// The compound assignments that doc/viper-ts-updates-design.md refuses wherever they stand.
const UNSUPPORTED_COMPOUND = new Map<SyntaxKind, string>([
  [SyntaxKind.QuestionQuestionEqualsToken, '??='],
]);

/** The message for such an operator; undefined for any other expression. */
function unsupportedCompound(node: Node): string | undefined {
  if (node.kind !== SyntaxKind.BinaryExpression) return undefined;
  const operator = UNSUPPORTED_COMPOUND.get((node as BinaryExpression).operatorToken.kind);
  return operator && `the operator ${operator} is not supported`;
}

const CHECK_BELOW_TAG = 'a division, a read of an element or a use of such a value as its base type, including a power, is not supported where a value can be null or undefined';

// The type of an accepted expression. Undefined means that it, or a part of it, was rejected.
export function checkExpression(context: ExpressionContext, node: Node, depth: number): ExpressionType | undefined {
  node = unwrapped(context, node);
  const update = updateOf(node);
  if (update) {
    context.reject(node, `${update.token} is supported only as a statement of its own or as the update of a for, not as a value`);
    return undefined;
  }
  const unsupported = unsupportedCompound(node);
  if (unsupported) {
    context.reject(node, unsupported);
    return undefined;
  }
  // `syntax` is null for a conditional expression.
  // `a[e]`: an element of an array of plain values, at a number.
  const elementOfArray = ({ expression, argumentExpression, questionDotToken }: ElementAccessExpression) => {
    if (questionDotToken) return refuse('a?.[e] is not supported');
    if (!context.element) return refuse('an element of an array is not supported here');
    only(context, node, [expression, argumentExpression]);
    const array = checkExpression(context, expression, depth + 1);
    const index = checkExpression(context, argumentExpression, depth + 1);
    if (array === undefined || index === undefined) return undefined;
    const records = isRecordArray(array) ? array : undefined;
    if (!records && (typeof array !== 'string' || !isArray(array))) return refuse('ElementAccessExpression is not supported');
    if (kindOf(index) !== 'number') {
      context.rejectType(argumentExpression, 'the index of an array is a number');
      return undefined;
    }
    const type = records ? 'record' : elementTypeOf(array as ArrayKind);
    context.element(type, node as ElementAccessExpression);
    // A clause checks the bound where the element is read, so the read cannot stand under the tag of a value.
    context.checks.count += 1;
    return type === 'record' ? records?.element : type;
  };

  const operation = (syntax: string | null | undefined, operands: Node[]) => {
    // The first rule with the syntax and the number of operands names the operator in a message. The number
    // tells unary `-` and binary `-` apart.
    const first = rules.find((rule) => rule.syntax === syntax && rule.signatures.some((s) => s.operands.length === operands.length));
    if (syntax === undefined || !first) {
      context.reject(node, 'this operator is not supported');
      return undefined;
    }
    if (depth >= MAX_DEPTH) {
      context.reject(node, `more than ${MAX_DEPTH} nested levels`);
      return undefined;
    }
    const checked = context.checks.count;
    const types = operands.map((operand) => checkExpression(context, operand, depth + 1));
    if (types.includes(undefined)) return undefined;
    const kinds = (types as ExpressionType[]).map(kindOf);
    const tagged = taggedOperation(syntax, operands, kinds, context.checks.count - checked);
    if (tagged !== null) return tagged;
    // A tagged operand is used as its base type.
    const bases = kinds.map(baseKindOf);
    if (syntax === '**' && bases.every((base) => base === 'number')) {
      context.reject(node, NO_NUMBER_POWER);
      return undefined;
    }
    const found = ruleFor(syntax, bases);
    if (found && bases.some((base, i) => base !== kinds[i])) narrow();
    if (!found) {
      // The bit operators and shifts on bigint have no rule yet: that is the operator, not the types.
      if (BIT_OPERATORS.has(syntax!) && bases.includes('bigint')) context.reject(node, `the operator ${syntax} on bigint values is not supported`);
      else context.rejectType(node, `${first.id} does not accept ${kinds.map(words).join(' and ')}`);
      return undefined;
    }
    const refused = found.signature.result === 'bigint' ? refusedOnBigint(syntax!, operands) : undefined;
    if (refused !== undefined) {
      context.reject(node, refused);
      return undefined;
    }
    context.used.add(found.rule.id, node);
    if ((syntax === '/' || syntax === '%' || syntax === '**') && found.signature.result === 'bigint') context.checks.count += 1;
    const { result } = found.signature;
    const branch = kinds[1];
    if (result === 'record[]') {
      const a = types[1];
      const b = types[2];
      if (!isRecordArray(a) || !isRecordArray(b)) return undefined;
      if (!sameRecordType(a.element, b.element, (name) => context.differs(name, node))) {
        context.rejectType(node, DIFFERENT_RECORDS);
        return undefined;
      }
      return a;
    }
    if (isArray(result) && branch !== undefined && isArray(branch)) return branch;
    if (result !== 'record') return result;
    // Only `? :` has a record as its result.
    const [, whenTrue, whenFalse] = types as RecordType[];
    if (context.sameRecords && !sameRecordType(whenTrue!, whenFalse!, (name) => context.differs(name, node))) {
      context.rejectType(node, DIFFERENT_RECORDS);
      return undefined;
    }
    return whenTrue;
  };
  const narrow = () => {
    context.checks.count += 1;
    context.used.add('narrow', node);
  };
  // `Math.f(…)`, `access` being `Math.f`. The arguments of `max` and `min` are folded from the left, so each one
  // after the second is one level deeper.
  // `Number.isNaN(x)` and its kind. On a tagged value the answer is false for `null` and `undefined`, so there
  // is no narrowing and no obligation, and nothing with an obligation may stand below the tag.
  function numberCall(node: CallExpression, access: PropertyAccessExpression): ExpressionType | undefined {
    const { questionDotToken, typeArguments, arguments: args } = node;
    const { text } = access.name as Identifier;
    if (questionDotToken || access.questionDotToken) return refuse('Number?. is not supported');
    if (typeArguments) return refuse('type arguments are not supported');
    if (!Object.hasOwn(NUMBER_PREDICATES, text)) {
      return refuse(text === 'MAX_SAFE_INTEGER' ? `Number.${text} is not a function` : `Number.${text} is not supported`);
    }
    const rule = NUMBER_PREDICATES[text]!;
    if (args.length !== 1) return refuse(`Number.${text} is supported only with 1 argument`);
    if (depth >= MAX_DEPTH) return refuse(`more than ${MAX_DEPTH} nested levels`);
    const checked = context.checks.count;
    const type = checkExpression(context, args[0]!, depth + 1);
    if (type === undefined) return undefined;
    const kind = kindOf(type);
    const tagged = kind !== 'record' && kind !== 'nullish' && !isArray(kind) && isTagged(kind);
    if ((tagged ? baseOf(kind) : kind) !== 'number') {
      context.rejectType(node, `${rule} does not accept ${words(kind)}`);
      return undefined;
    }
    if (tagged && !context.sameRecords && context.checks.count > checked) return refuse(CHECK_BELOW_TAG);
    context.used.add(rule, node);
    return 'boolean';
  }
  const builtinOf = (global: string) => (access: Node): access is PropertyAccessExpression =>
    access.kind === SyntaxKind.PropertyAccessExpression && ((access as PropertyAccessExpression).expression as Identifier).text === global
      && context.builtin(access as PropertyAccessExpression);
  const ofNumber = builtinOf('Number');
  const ofObject = builtinOf('Object');
  // `Object.is(a, b)`: an operation with its own rules, on the operands that `===` takes.
  function sameValue(node: CallExpression, access: PropertyAccessExpression): ExpressionType | undefined {
    const { questionDotToken, typeArguments, arguments: args } = node;
    if (questionDotToken || access.questionDotToken) return refuse('Object?. is not supported');
    const { text } = access.name as Identifier;
    if (text !== 'is') return refuse(`Object.${text} is not supported`);
    if (typeArguments) return refuse('type arguments are not supported');
    if (args.length !== 2) return refuse('Object.is is supported only with 2 arguments');
    return operation('Object.is', [...args]);
  }
  function mathCall(node: CallExpression, access: PropertyAccessExpression): ExpressionType | undefined {
    const { questionDotToken, typeArguments, arguments: args } = node;
    const { text } = access.name as Identifier;
    if (questionDotToken || access.questionDotToken) return refuse('Math?. is not supported');
    if (typeArguments) return refuse('type arguments are not supported');
    const arity = MATH_FUNCTIONS.get(text);
    if (!arity) return refuse(refusedCall(text));
    const [least, most] = arity;
    if (args.length < least || args.length > most) {
      return refuse(`Math.${text} is supported only with ${least === most ? `${least} argument` : `${least} to ${most} arguments`}`);
    }
    const level = depth + Math.max(1, args.length - 1);
    if (level > MAX_DEPTH) return refuse(`more than ${MAX_DEPTH} nested levels`);
    const types = [...args].map((argument) => checkExpression(context, argument, level));
    if (types.includes(undefined)) return undefined;
    const kinds = (types as ExpressionType[]).map(kindOf);
    const bases = kinds.map((kind) => (baseKindOf(kind)));
    if (bases.some((base) => base !== 'number')) {
      context.rejectType(node, `math-${text}-number does not accept ${kinds.join(' and ')}`);
      return undefined;
    }
    for (const [i, base] of bases.entries()) if (base !== kinds[i]) narrow();
    context.used.add(`math-${text}-number`, node);
    return 'number';
  }
  const refuse = (message: string) => {
    context.reject(node, message);
    return undefined;
  };
  // `Math.f`, where `Math` is that of the library.
  const ofMath = (access: Node): access is PropertyAccessExpression => {
    if (access.kind !== SyntaxKind.PropertyAccessExpression) return false;
    const { expression } = access as PropertyAccessExpression;
    return expression.kind === SyntaxKind.Identifier && (expression as Identifier).text === 'Math' && context.math(expression as Identifier);
  };
  // `a.f`, or `.length` of a string, which may be any expression.
  function propertyOf(access: PropertyAccessExpression): ExpressionType | undefined {
    const { expression, name } = access;
    let object: ExpressionType | undefined;
    if (name.kind === SyntaxKind.Identifier && (name as Identifier).text === 'length') {
      only(context, access, [expression, name]);
      object = checkExpression(context, expression, depth + 1);
      if (!object) return undefined;
      const kind = kindOf(object);
      if (isArray(kind)) {
        context.used.add('array-length', access);
        return 'number';
      }
      if (kind !== 'record') {
        const base = baseKindOf(kind);
        if (base !== 'string') {
          context.reject(name, `${aOrNone(kind)}${words(kind)} has no fields`);
          return undefined;
        }
        if (base !== kind) narrow();
        context.used.add('length-string', access);
        return 'number';
      }
    }
    if (recordElementObject(expression)) {
      if (object === undefined) {
        only(context, access, [expression, name]);
        object = checkExpression(context, expression, depth + 1);
        if (object === undefined) return undefined;
      }
      return context.property(access, object);
    }
    return accessOfName(context, access) ? context.property(access) : undefined;
  }
  // `===`, `!==` and `? :` on a tagged value, `null` or `undefined`; null for every other operation.
  const taggedOperation = (
    syntax: string | null, operands: Node[], kinds: Type[], checkedInside: number,
  ): ExpressionType | undefined | null => {
    const equality = syntax === '===' || syntax === '!==' || syntax === 'Object.is';
    const values = syntax === null ? kinds.slice(1) : kinds;
    if ((!equality && syntax !== null) || !values.some(isTagged)) return null;
    // A conditional of one type needs no conversion.
    if (syntax === null && (kinds[0] === 'record' || baseOf(kinds[0] as ScalarType) !== 'boolean')) return null;
    const refused = () => {
      const first = rules.find((rule) => rule.syntax === syntax)!;
      context.rejectType(node, `${first.id} does not accept ${kinds.map(words).join(' and ')}`);
      return undefined;
    };
    if (values.some((value) => value === 'record' || isArray(value))) return refused();
    const bases = new Set((values as ScalarType[]).map(baseOf).filter((base) => base !== 'nullish'));
    if (bases.size > 1) return refused();
    // In a clause a value that cannot be `null` is not compared with it; a body is judged by the compiler.
    if (equality && !context.sameRecords && values.includes('nullish') && !(values as ScalarType[]).every(isTagged)) {
      return refused();
    }
    const [base] = [...bases] as ValueType[];
    // In a clause the check of a division or of a narrowing anywhere inside would stand under the tag of its
    // value, where the program cannot state it. That holds also for the condition of a tagged conditional.
    const directElements = equality ? operands.filter((operand, i) =>
      isTagged(kinds[i]!) && unbracketed(operand).kind === SyntaxKind.ElementAccessExpression).length : 0;
    if (!context.sameRecords && (checkedInside > directElements || (syntax === null && kinds[0] !== 'boolean'))) {
      context.reject(node, CHECK_BELOW_TAG);
      return undefined;
    }
    if (syntax === null && kinds[0] !== 'boolean') narrow();
    const joint: ScalarType = base === undefined ? 'nullish' : `${base}?`;
    if (values.some((value) => value !== joint && base !== undefined)) context.used.add('wrap-tagged', node);
    context.used.add(syntax === 'Object.is' ? 'object-is-tagged'
      : syntax === '===' ? 'equal-tagged' : syntax === '!==' ? 'not-equal-tagged' : 'conditional-tagged', node);
    return equality ? 'boolean' : joint;
  };
  const literal = (type: ValueType) => {
    context.used.add(ruleFor(null, [], type)!.rule.id, node);
    return type;
  };
  switch (node.kind) {
    case SyntaxKind.BigIntLiteral:
      // Judged from the positions alone, so that the text of a long literal is never converted.
      if (node.end - node.getStart(node.getSourceFile()) > MAX_BIGINT_LITERAL) {
        context.reject(node, `a bigint literal longer than ${MAX_BIGINT_LITERAL} UTF-16 units`);
      }
      return literal('bigint');
    case SyntaxKind.TrueKeyword:
    case SyntaxKind.FalseKeyword:
      return literal('boolean');
    case SyntaxKind.StringLiteral: {
      const file = node.getSourceFile();
      const problem = stringLiteralProblem(file.text.slice(node.getStart(file), node.end), (node as StringLiteral).text);
      if (problem) context.reject(node, problem);
      return literal('string');
    }
    case SyntaxKind.NullKeyword:
      context.used.add('literal-null', node);
      return 'nullish';
    case SyntaxKind.Identifier:
      // A parameter or a local of this name is a variable as any other, never the value.
      if ((node as Identifier).text === 'undefined' && context.globalUndefined(node as Identifier)) {
        context.used.add('literal-undefined', node);
        return 'nullish';
      }
      return context.identifier(node as Identifier);
    case SyntaxKind.PropertyAccessExpression:
      if (ofMath(node)) {
        const { text } = node.name as Identifier;
        if (node.questionDotToken) return refuse('Math?. is not supported');
        if (!MATH_CONSTANTS.has(text)) {
          return refuse(MATH_FUNCTIONS.has(text) ? `Math.${text} is supported only as a call` : refusedCall(text));
        }
        context.used.add('math-constant-number', node);
        return 'number';
      }
      if (ofObject(node)) {
        const { text } = node.name as Identifier;
        return refuse(text === 'is' ? 'Object.is is supported only as a call' : `Object.${text} is not supported`);
      }
      if (ofNumber(node)) {
        const { text } = node.name as Identifier;
        if (node.questionDotToken) return refuse('Number?. is not supported');
        if (text !== 'MAX_SAFE_INTEGER') {
          return refuse(Object.hasOwn(NUMBER_PREDICATES, text) ? `Number.${text} is supported only as a call` : `Number.${text} is not supported`);
        }
        context.used.add('number-max-safe-integer', node);
        return literal('number');
      }
      // A field read is one level of nesting.
      if (depth >= MAX_DEPTH) {
        context.reject(node, `more than ${MAX_DEPTH} nested levels`);
        return undefined;
      }
      return propertyOf(node as PropertyAccessExpression);
    case SyntaxKind.ElementAccessExpression:
      if (depth >= MAX_DEPTH) {
        context.reject(node, `more than ${MAX_DEPTH} nested levels`);
        return undefined;
      }
      return elementOfArray(node as ElementAccessExpression);
    case SyntaxKind.NonNullExpression: {
      // `!` changes what TypeScript believes and not what is stored (M6 design D10): on an element only.
      const { expression } = node as NonNullExpression;
      if (expression.kind !== SyntaxKind.ElementAccessExpression) break;
      only(context, node, [expression]);
      return checkExpression(context, expression, depth);
    }
    case SyntaxKind.PrefixUnaryExpression: {
      const { operator, operand } = node as PrefixUnaryExpression;
      only(context, node, [operand]);
      return operation(OPERATORS.get(operator), [operand]);
    }
    case SyntaxKind.BinaryExpression: {
      const { left, operatorToken, right } = node as BinaryExpression;
      only(context, node, [left, operatorToken, right]);
      return operation(OPERATORS.get(operatorToken.kind), [left, right]);
    }
    case SyntaxKind.ConditionalExpression: {
      const { condition, questionToken, whenTrue, colonToken, whenFalse } = node as ConditionalExpression;
      only(context, node, [condition, questionToken, whenTrue, colonToken, whenFalse]);
      return operation(null, [condition, whenTrue, whenFalse]);
    }
    case SyntaxKind.NumericLiteral: {
      const file = node.getSourceFile();
      const start = node.getStart(file);
      const problem = numberLiteralProblem(node.end - start, () => file.text.slice(start, node.end),
        context.printsSeparatedLiterals);
      if (problem) context.reject(node, problem);
      return literal('number');
    }
    case SyntaxKind.CallExpression: {
      const { expression: callee } = node as CallExpression;
      if (ofMath(callee)) return mathCall(node as CallExpression, callee);
      if (ofNumber(callee)) return numberCall(node as CallExpression, callee);
      if (ofObject(callee)) return sameValue(node as CallExpression, callee);
      if (context.call) return context.call(node as CallExpression, depth);
    }
  }
  // A literal that stands where it is allowed never reaches this.
  context.reject(node, node.kind === SyntaxKind.ObjectLiteralExpression
    ? 'an object literal may only be the whole value of a variable or of an assignment to a variable'
    : node.kind === SyntaxKind.ArrayLiteralExpression && context.arraysOpen
    ? 'an array literal may only be the whole value of a variable or of an assignment to a variable'
    : `${SyntaxKind[node.kind]} is not supported`);
  return undefined;
}

// Rejects a field that its record type does not declare with a value type.
function noPlainValue(walk: Walk, node: Node, type: RecordType, text: string, member: Member['kind'] | undefined): void {
  walk.reported.set(type, (walk.reported.get(type) ?? new Set()).add(text));
  walk.rejectType(node, !member ? `the type of the record has no field ${text}`
    : member === 'other' ? `the field ${text} is not a bigint, boolean or number`
    : member === 'method' ? `${text} is a method`
    : `the field ${text} is optional`);
}

// The type of the field in an accepted `a.f` of a function body.
function fieldOfType(walk: Walk, node: PropertyAccessExpression, object: ExpressionType): ScalarType | undefined {
  const { text } = node.name as Identifier;
  if (isArray(kindOf(object))) {
    walk.reject(node.name, text === 'length' ? 'the length of an array cannot be assigned' : 'an array has only the property length');
    return undefined;
  }
  if (typeof object === 'string') {
    walk.rejectType(node.name, `${aOrNone(object)}${words(object)} has no fields`);
    return undefined;
  }
  const record = object as RecordType;
  walk.modeled.add(text);
  const member = record.members.get(text);
  if (member?.kind === 'value') {
    const type = staticType(member.type, member.nullable);
    walk.typed(type, node);
    return type;
  }
  noPlainValue(walk, node.name, record, text, member?.kind);
  return undefined;
}

function fieldOf(walk: Walk, node: PropertyAccessExpression, scope: Scope): ScalarType | undefined {
  const object = resolve(walk, objectName(node), scope)?.type;
  return object ? fieldOfType(walk, node, object) : undefined;
}

function fieldTarget(walk: Walk, node: PropertyAccessExpression, scope: Scope, depth: number): ScalarType | undefined {
  only(walk, node, [node.expression, node.name]);
  if (!recordElementObject(node.expression)) return accessOfName(walk, node) ? fieldOf(walk, node, scope) : undefined;
  const object = typeOf(walk, node.expression, scope, depth + 1);
  return object ? fieldOfType(walk, node, object) : undefined;
}

// Notes the rule of a statement, a field write or a call on a value of this type. A value whose type is not
// known has been refused; the construct then counts under the bare ID, so that a closed gate still names it.
function useOn(walk: Walk, base: string, type: ExpressionType | undefined, at: Node): void {
  walk.used.add(ruleOn(base, type ? kindOf(type) : 'bigint'), at);
}

function useConstant(walk: Walk, node: Identifier, constant: Constant): ExpressionType {
  const { type, rules } = constantRules(constant);
  for (const rule of rules) walk.used.add(rule, node);
  return type;
}

// A global value is written into the program as a number literal.
export function useGlobal(used: { add(rule: string, node: Node): unknown }, name: string, node: Node): 'number' {
  used.add(GLOBAL_NUMBERS[name]!.rule, node);
  used.add(ruleFor(null, [], 'number')!.rule.id, node);
  return 'number';
}

// An expression in a function body, where names are the parameters, the local variables and the constants.
function typeOf(walk: Walk, node: Node, scope: Scope, depth: number): ExpressionType | undefined {
  const identifier = (name: Identifier) => {
    const constant = walk.constants.get(name.pos);
    if (constant && !('problem' in constant) && !lookup(scope, name.text)) return useConstant(walk, name, constant);
    if (walk.globals.has(name.pos) && Object.hasOwn(GLOBAL_NUMBERS, name.text) && !lookup(scope, name.text)) return useGlobal(walk.used, name.text, name);
    return resolve(walk, name, scope)?.type;
  };
  const property = (access: PropertyAccessExpression, object?: ExpressionType) => {
    const type = object ? fieldOfType(walk, access, object) : fieldOf(walk, access, scope);
    if (type) useOn(walk, 'read-field', type, access);
    return type;
  };
  const call = (node: CallExpression, depth: number) => checkCall(walk, node, scope, depth);
  const element = (type: ElementType, at: ElementAccessExpression) => walk.used.add(ruleOn('read-element', type), at);
  const { reject, rejectType, used, printsSeparatedLiterals } = walk;
  const checks = { count: 0 };
  const globalUndefined = (node: Identifier) => !walk.otherUndefineds.has(node.pos);
  const math = (node: Identifier) => walk.maths.has(node.pos);
  // The position is in the set only where the member too is the library's; a local of this name is a variable.
  const builtin = ({ expression }: PropertyAccessExpression) => expression.kind === SyntaxKind.Identifier
    && walk.globals.has(expression.pos) && !lookup(scope, (expression as Identifier).text);
  const context = { reject, rejectType, used, identifier, property, element, arraysOpen: walk.arraysOpen, call, sameRecords: true, printsSeparatedLiterals, checks, globalUndefined, math, builtin,
    differs: (name: string, node: Node) => { walk.differing.push({ name, node }); } };
  return checkExpression(context, node, depth);
}

// A call of `name(...)`. Its type is the callee's result type. Undefined when the callee has no signature or
// an argument is refused: the callee, or the argument, then has its own message.
function checkCall(walk: Walk, node: CallExpression, scope: Scope, depth: number): ExpressionType | undefined {
  const { expression, arguments: args, questionDotToken, typeArguments } = node;
  if (expression.kind !== SyntaxKind.Identifier || questionDotToken || typeArguments) {
    walk.reject(node, 'only a call name(...) of a function is supported');
    return undefined;
  }
  const { text } = expression as Identifier;
  if (lookup(scope, text)) {
    walk.rejectName(expression, `${text} is a parameter or local variable, and only a function can be called`);
    return undefined;
  }
  // A call is one level of nesting.
  if (depth >= MAX_DEPTH) {
    walk.reject(node, `more than ${MAX_DEPTH} nested levels`);
    return undefined;
  }
  const entry = walk.callees.get(node);
  if (!entry) throw new TypeError(`the call of ${text} has no entry for its callee`);
  // The result type of the callee names the rule.
  const returned = 'signature' in entry ? entry.signature.check : undefined;
  const resultType = returned?.returnType ? staticType(returned.returnType, returned.returnNullable) : undefined;
  useOn(walk, 'call', resultType, node);
  if (!walk.declaresFunction(text)) walk.used.add('import-function', node);
  const types = [...args].map((argument, i) => {
    const type = typeOf(walk, argument, scope, depth + 1);
    // Passing an argument is an operation of its own, with a rule for each type: that of the parameter, which the
    // value is wrapped or narrowed to.
    const parameter = 'signature' in entry ? entry.signature.check.parameters[i] : undefined;
    useOn(walk, 'argument', type && typeof type === 'string' && parameter && parameter.type !== 'record' && parameter.type !== 'array'
      ? staticType(parameter.type, parameter.nullable) : type, argument);
    // As a record, so that the checks of the call and the callee name one array.
    if (type && typeof type === 'string' && isArray(type) && unbracketed(argument).kind !== SyntaxKind.Identifier) {
      walk.reject(argument, 'an array argument must be a variable: give it a name first');
      return undefined;
    }
    // A variable, so that the checks of the call and the callee name one object.
    if (type && typeof type !== 'string' && unbracketed(argument).kind !== SyntaxKind.Identifier) {
      walk.reject(argument, 'a record argument must be a variable: give it a name first');
      return undefined;
    }
    return type;
  });
  if (!('signature' in entry)) {
    if ('problem' in entry) walk.rejectCall(expression, entry.problem);
    else walk.refusedCall = true;
    return undefined;
  }
  const { check, effects } = entry.signature;
  const { parameters } = check;
  if (args.length !== parameters.length) {
    walk.reject(node, `${text} has ${parameters.length} parameters, not ${args.length}`);
    return undefined;
  }
  let complete = true;
  const refuse = (at: Node, message: string) => {
    complete = false;
    walk.rejectType(at, message);
  };
  // By parameter, the fields on which the callee has an effect.
  const touched = new Map<string, Set<string>>();
  for (const { root, field } of effects) if (field !== undefined) touched.set(root, (touched.get(root) ?? new Set()).add(field));
  for (const [i, parameter] of parameters.entries()) {
    const type = types[i];
    const argument = args[i]!;
    if (!type) {
      complete = false;
      continue;
    }
    let record: RecordType;
    let fields: Map<string, Field>;
    if (parameter.type === 'array') {
      const wanted = arrayOf(parameter.element, parameter.literals, parameter.nullable);
      if (kindOf(type) !== wanted) {
        refuse(argument, `expected ${words(wanted)}, not ${words(kindOf(type))}`);
        continue;
      }
      if (parameter.element !== 'record' || !isRecordArray(type)) continue;
      record = type.element;
      walk.recordCalls.push({ element: record, fields: parameter.fields, argument });
      fields = new Map(parameter.fields.map((field) => [field.name, field]));
    } else {
      const wanted = parameter.type === 'record' ? parameter.type : staticType(parameter.type, parameter.nullable);
      if (kindOf(type) === 'record' ? wanted !== 'record' : wanted === 'record' || !fits(walk, argument, type, wanted)) {
        refuse(argument, `expected ${wanted}, not ${kindOf(type)}`);
        continue;
      }
      if (parameter.type !== 'record' || typeof type === 'string') continue;
      record = type;
      fields = new Map(parameter.fields.map((field) => [field.name, field]));
    }
    const requiredFields = parameter.type === 'array'
      ? parameter.fields.map((field) => field.name)
      : [...touched.get(parameter.name) ?? []];
    for (const name of requiredFields) {
      const { type: wanted, literals, nullable } = fields.get(name)!;
      const member = record.members.get(name);
      if (member?.kind !== 'value' || domainType(member.type, member.literals, member.nullable) !== domainType(wanted, literals, nullable)) {
        refuse(argument, `${text} uses the field ${name} as a ${wanted}, which the type of this argument does not declare`);
        continue;
      }
      walk.typed(staticType(wanted, nullable), node);
      walk.brought.push({ name, type: wanted, literals, nullable, callee: text, call: node });
      walk.modeled.add(name);
    }
  }
  if (!complete) return undefined;
  walk.typed(resultType!, node);
  return resultType;
}

// A field that a call brings has one value type for all called functions and record types of the function. A
// difference is refused at the call, and only there, so the field is left out of the comparison of the types.
function checkBrought(walk: Walk): void {
  const first = new Map<string, Walk['brought'][number]>();
  const refused = new Set<string>();
  const refuse = (name: string, call: Node, message: string) => {
    refused.add(name);
    walk.rejectType(call, message);
  };
  for (const found of walk.brought) {
    const { name, type, callee, call } = found;
    const other = first.get(name);
    if (!other) first.set(name, found);
    else if (domainType(other.type, other.literals, other.nullable) !== domainType(type, found.literals, found.nullable) && !refused.has(name)) {
      refuse(name, call, `the field ${name} is a ${other.type} for ${other.callee} and a ${type} for ${callee}`);
    }
  }
  for (const record of new Set(walk.declared.map(({ type }) => type))) {
    for (const [name, { type, literals, nullable, callee, call }] of first) {
      const member = record.members.get(name);
      if (!member || refused.has(name) || walk.reported.get(record)?.has(name)) continue;
      if (member.kind !== 'value' || domainType(member.type, member.literals, member.nullable) !== domainType(type, literals, nullable)) {
        refuse(name, call, `the field ${name} is a ${type} for ${callee}, and a record type here declares it differently`);
      }
    }
  }
  for (const name of refused) walk.modeled.delete(name);
}

// Whether a value of `type` can stand where `expected` is wanted. A base value, `null` and `undefined` become
// tagged values there.
function fits(walk: Walk, node: Node, type: ExpressionType, expected: ExpressionType): boolean {
  const [from, to] = [kindOf(type), kindOf(expected)];
  if (from === to) {
    return !isRecordArray(type) || !isRecordArray(expected) ||
      sameRecordType(type.element, expected.element, (name) => walk.differing.push({ name, node }));
  }
  if (from !== 'record' && to !== 'record' && !isArray(from) && isTagged(from) && baseOf(from as ScalarType) === to) {
    walk.used.add('narrow', node);
    return true;
  }
  if (to === 'record' || isArray(to) || !isTagged(to) || (from !== 'nullish' && from !== baseOf(to as ScalarType))) return false;
  walk.used.add('wrap-tagged', node);
  return true;
}

function mismatch(walk: Walk, node: Node, type: ExpressionType | undefined, expected: ExpressionType | undefined): void {
  if (type && expected && !fits(walk, node, type, expected)) walk.rejectType(node, `expected ${words(kindOf(expected))}, not ${words(kindOf(type))}`);
}

function unbracketed(node: Node): Node {
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
  return node;
}

// The object literal that stands, also in parentheses, as the whole value of a variable.
function literalOf(node: Node): ObjectLiteralExpression | undefined {
  const inner = unbracketed(node);
  return inner.kind === SyntaxKind.ObjectLiteralExpression ? inner as ObjectLiteralExpression : undefined;
}

/** The array literal that stands, also in parentheses or with `as const`, as the whole value of a variable. */
export function arrayLiteralOf(node: Node): ArrayLiteralExpression | undefined {
  const inner = bare(node);
  return inner.kind === SyntaxKind.ArrayLiteralExpression ? inner as ArrayLiteralExpression : undefined;
}

// The type of an array literal (M6 design "Types" and "Literals"): that of the variable that gets it, when it is
// known, and otherwise the one type of its values.
function checkArrayLiteral(
  walk: Walk, node: ArrayLiteralExpression, scope: Scope, depth: number, of: ExpressionType | undefined,
): ExpressionType | undefined {
  if (depth >= MAX_DEPTH) {
    walk.reject(node, `more than ${MAX_DEPTH} nested levels`);
    return undefined;
  }
  walk.used.add('allocate-array', node);
  only(walk, node, node.elements);
  if (node.elements.length > MAX_LITERAL_ELEMENTS) {
    walk.reject(node, `an array literal of more than ${MAX_LITERAL_ELEMENTS} values`);
    return undefined;
  }
  const wanted = typeof of === 'string' && isArray(of) && of !== 'record[]' ? elementTypeOf(of) as Exclude<ElementType, 'record'> : undefined;
  let element: Exclude<ElementType, 'record'> | undefined = wanted;
  let record = isRecordArray(of) ? of.element : undefined;
  let complete = true;
  for (const member of node.elements) {
    if (member.kind === SyntaxKind.OmittedExpression || member.kind === SyntaxKind.SpreadElement) {
      walk.reject(member, member.kind === SyntaxKind.SpreadElement
        ? 'spread is not supported' : 'an array literal with a hole is not supported');
      complete = false;
      continue;
    }
    const type = typeOf(walk, member, scope, depth + 1);
    if (type === undefined) complete = false;
    else if (typeof type !== 'string' && !isRecordArray(type) && walk.recordArraysOpen && !element &&
      unbracketed(member).kind === SyntaxKind.Identifier) {
      record ??= type;
      if (!sameRecordType(type, record, (name) => walk.differing.push({ name, node: member }))) {
        walk.rejectType(member, 'the records of an array must have one element type');
      }
      useOn(walk, 'initial-element', type, member);
    } else if (record || typeof type !== 'string' || isArray(type)) {
      walk.rejectType(member, 'an array literal needs one supported element type');
      complete = false;
    } else if (wanted) {
      useOn(walk, 'initial-element', wanted, member);
      mismatch(walk, member, type, wanted);
    } else if (isTagged(type as ScalarType)) {
      walk.rejectType(member, 'an array of a nullable type or of a literal union is not supported');
      complete = false;
    } else {
      element ??= type as ValueType;
      useOn(walk, 'initial-element', element, member);
      if (type !== element) walk.rejectType(member, `the values of an array have one type, not ${element} and ${type}`);
    }
  }
  if (record) return { ...record, element: record };
  if (element === undefined) {
    if (complete) walk.rejectType(node, 'an array literal without a value needs a written type');
    return undefined;
  }
  return typeof of === 'string' && isArray(of) ? of : arrayOf(baseOf(element) as ValueType);
}

// The record type of an object literal. `of` is the type of the variable that gets it, when that is known.
function checkLiteral(
  walk: Walk, node: ObjectLiteralExpression, scope: Scope, depth: number, of: ExpressionType | undefined,
): RecordType | undefined {
  if (depth >= MAX_DEPTH) {
    walk.reject(node, `more than ${MAX_DEPTH} nested levels`);
    return undefined;
  }
  walk.used.add('allocate-record', node);
  only(walk, node, node.properties);
  const members = new Map<string, { kind: 'value'; type: ValueType; readonly: boolean; nullable?: readonly Nullish[] }>();
  const names = new Set<string>();
  let complete = true;
  if (node.properties.length === 0) walk.rejectType(node, 'an object literal needs a field: {} is a type without a property');
  for (const member of node.properties) {
    let value: Node;
    let name: Identifier;
    if (member.kind === SyntaxKind.PropertyAssignment && (member as PropertyAssignment).name.kind === SyntaxKind.Identifier) {
      const assignment = member as PropertyAssignment;
      name = assignment.name as Identifier;
      value = assignment.initializer;
      only(walk, member, [name, value]);
    } else if (member.kind === SyntaxKind.ShorthandPropertyAssignment) {
      // The name is also the value. `{ a = 1n }` has more children and is refused.
      name = (member as ShorthandPropertyAssignment).name as Identifier;
      value = name;
      only(walk, member, [name]);
    } else {
      walk.reject(member, 'a literal has only fields with a plain name, such as { value: x } or { value }');
      complete = false;
      continue;
    }
    const { text } = name;
    if (text === '__proto__' || names.has(text)) {
      walk.reject(member, text === '__proto__' ? '__proto__ is not supported' : `${text} is in the literal twice`);
      complete = false;
      continue;
    }
    names.add(text);
    walk.modeled.add(text);
    const type = typeOf(walk, value, scope, depth + 1);
    // Setting an initial field is an operation of its own, on the type that the field of the variable declares, when
    // that is known. A record is no value of a field.
    const wanted = of && typeof of !== 'string' ? of.members.get(text) : undefined;
    const stored = type && wanted?.kind === 'value' ? staticType(wanted.type, wanted.nullable) : type;
    if (!type || typeof type === 'string') useOn(walk, 'initial-field', stored, member);
    if (!type) {
      complete = false;
      continue;
    }
    if (typeof type !== 'string' || isArray(type)) {
      walk.rejectType(value, 'a field holds a bigint, boolean or number');
      complete = false;
      continue;
    }
    if (wanted?.kind === 'value' && wanted.nullable) {
      // The field holds what the type of the variable declares, so the value is wrapped.
      members.set(text, wanted);
      mismatch(walk, value, type, staticType(wanted.type, wanted.nullable));
      continue;
    }
    if (isTagged(type)) {
      // Where the type of the variable declares the base type, the value is narrowed.
      if (wanted?.kind === 'value' && wanted.type === baseOf(type as ScalarType)) {
        members.set(text, { kind: 'value', type: wanted.type, readonly: false });
        mismatch(walk, value, type, wanted.type);
        continue;
      }
      walk.rejectType(value, `the field ${text} can be null or undefined, which is not supported`);
      complete = false;
      continue;
    }
    members.set(text, { kind: 'value', type: type as ValueType, readonly: false });
    if (!of || typeof of === 'string') continue;
    const declared = of.members.get(text);
    if (!declared) walk.rejectType(value, `the type of the variable has no field ${text}`);
    else if (declared.kind === 'value') mismatch(walk, value, type, declared.type);
    // Otherwise the field would be in the literal and not among the fields of the record.
    else noPlainValue(walk, value, of, text, declared.kind);
  }
  return complete && members.size > 0 ? { declaration: node, members } : undefined;
}

// The type of the whole value of a variable: a literal or an expression.
function assigned(walk: Walk, node: Node, scope: Scope, depth: number, of: ExpressionType | undefined): ExpressionType | undefined {
  const array = walk.arraysOpen ? arrayLiteralOf(node) : undefined;
  if (array) return checkArrayLiteral(walk, array, scope, depth, of);
  const literal = literalOf(node);
  return literal ? checkLiteral(walk, literal, scope, depth, of) : typeOf(walk, node, scope, depth);
}

function checkValue(walk: Walk, node: Node, scope: Scope, depth: number, expected: ExpressionType | undefined): void {
  mismatch(walk, node, typeOf(walk, node, scope, depth), expected);
}

// Two mutable views that might share nonempty storage must agree on its element domain.
function checkArrayKind(walk: Walk, kind: ArrayKind, at: Node): void {
  if (walk.arrayKinds.has(kind)) return;
  const literals = elementLiteralsOf(kind);
  const nullable = elementNullablesOf(kind);
  if ([...walk.arrayKinds].some((other) => arrayDomainsOverlap(kind, other))) {
    walk.rejectType(at, 'arrays with overlapping element domains must have the same element type');
  }
  walk.arrayKinds.add(kind);
  if (kind === 'record[]') walk.used.add('record-array-domain', at);
  if (literals || nullable) {
    walk.used.add('tagged-array-domain', at);
    walk.typed('nullish', at);
  }
}

// The declarations of a statement or of the `init` of a `for`. `node` is what a rejection points at.
async function checkDeclarations(walk: Walk, node: Node, list: VariableDeclarationList, scope: Scope, depth: number): Promise<void> {
  // `var` has none of these flags, and `await using` has two of them.
  const kind = list.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using);
  if (kind !== NodeFlags.Let && kind !== NodeFlags.Const) return walk.reject(node, 'only const and let are supported');
  only(walk, list, list.declarations);
  for (const declaration of list.declarations) {
    const { name, type, initializer } = declaration;
    only(walk, declaration, [name, type, initializer]);
    const written = type && await walk.typeOf(type);
    let value: ExpressionType | undefined;
    if (initializer) value = assigned(walk, initializer, scope, depth, written);
    else walk.reject(declaration, 'a variable needs an initial value');
    mismatch(walk, declaration, value, written);
    // A variable can bring a record type of its own: a written one, or that of a literal.
    if (written && typeof written !== 'string') walk.declared.push({ type: isRecordArray(written) ? written.element : written, at: type! });
    else if (!type && value && typeof value !== 'string' && literalOf(initializer!)) {
      walk.declared.push({ type: value, at: initializer! });
    }
    if (name.kind !== SyntaxKind.Identifier) continue;
    const variable = scope.variables.get((name as Identifier).text)!;
    variable.declared = true;
    variable.type = type ? written : value;
    // An empty literal does not show which array it is.
    const local = variable.type && kindOf(variable.type);
    const array = local && isArray(local) ? local : undefined;
    if (isRecordArray(variable.type)) {
      if (!walk.recordViews.has(variable.type.element)) walk.recordViews.set(variable.type.element, type ?? declaration);
      const recordFields = [...variable.type.element.members].filter(([, member]) => member.kind === 'value').map(([field]) => field);
      walk.localDomains.set((name as Identifier).pos, { type: 'record[]', recordFields });
    } else if (array && initializer && arrayLiteralOf(initializer)) {
      walk.localDomains.set((name as Identifier).pos, { type: array });
    }
    if (array) {
      checkArrayKind(walk, array, type ?? declaration);
      if (++walk.arrays === MAX_ARRAYS + 1) {
        walk.reject(declaration, `more than ${MAX_ARRAYS} array parameters and variables`);
      }
    }
    const literals = array ? elementLiteralsOf(array) : type && walk.domains.get(type);
    const nullable = array ? elementNullablesOf(array) : type && walk.nullables.get(type);
    if (literals || nullable) {
      walk.localDomains.set((name as Identifier).pos, { type: array ?? written as ScalarType, literals, nullable });
    } else if (!type && value === 'nullish') {
      walk.rejectType(declaration, 'a variable needs a written type when its value is only null or undefined');
    } else if (written && typeof written === 'string' && typeof value === 'string' && isTagged(value)) {
      walk.localDomains.set((name as Identifier).pos, { type: written as ScalarType });
    } else if (!type && typeof value === 'string' && isTagged(value)) {
      // Nothing is stated about which of the two it can be.
      walk.localDomains.set((name as Identifier).pos, { type: value as ScalarType, nullable: ['null', 'undefined'] });
    }
    useOn(walk, 'declare', variable.type, node);
  }
}

function declare(walk: Walk, name: Node, scope: Scope, kind: Variable['kind']): void {
  if (name.kind !== SyntaxKind.Identifier) return walk.reject(name, 'destructuring is not supported');
  const { text } = name as Identifier;
  if (text === 'arguments' || text === 'this' || text === 'await') walk.reject(name, `the name ${text} is not supported`);
  if (scope.variables.has(text)) walk.reject(name, `${text} is declared twice`);
  else scope.variables.set(text, { kind, declared: kind === 'parameter', at: name as Identifier });
}

async function checkList(walk: Walk, statements: Iterable<Statement>, scope: Scope, depth: number): Promise<void> {
  // A `const` or `let` hides an outer name from the start of its list, not only from its declaration.
  for (const statement of statements) {
    if (statement.kind !== SyntaxKind.VariableStatement) continue;
    const list = (statement as VariableStatement).declarationList;
    for (const { name } of list.declarations) declare(walk, name, scope, list.flags & NodeFlags.Const ? 'const' : 'let');
  }
  for (const statement of statements) {
    if (statement.kind === SyntaxKind.VariableStatement) {
      const { declarationList } = statement as VariableStatement;
      only(walk, statement, [declarationList]);
      await checkDeclarations(walk, statement, declarationList, scope, depth);
    } else await checkStatement(walk, statement, scope, depth);
  }
}

// A branch of an `if` and its braces are one level.
function branchStatements(branch: Statement): Iterable<Statement> {
  return branch.kind === SyntaxKind.Block ? (branch as Block).statements : [branch];
}

// `depth` counts the blocks, `if`s and loops around the statement.
function tooDeep(node: Statement, depth: number): boolean {
  return depth >= MAX_DEPTH && (node.kind === SyntaxKind.Block || node.kind === SyntaxKind.IfStatement ||
    node.kind === SyntaxKind.WhileStatement || node.kind === SyntaxKind.ForStatement);
}

// An assignment with `=` to a variable or a field. `at` is what a rejection of the whole points at.
function checkAssignment(walk: Walk, at: Node, expression: Node, scope: Scope, depth: number, only1: string): void {
  const { left, operatorToken, right } = expression as BinaryExpression;
  if (expression.kind === SyntaxKind.BinaryExpression && operatorToken.kind === SyntaxKind.EqualsToken &&
    left.kind === SyntaxKind.ElementAccessExpression) {
    only(walk, expression, [left, operatorToken, right]);
    const type = checkElementTarget(walk, left as ElementAccessExpression, scope, depth);
    useOn(walk, 'write-element', type, at);
    return checkValue(walk, right, scope, depth, type);
  }
  if (expression.kind !== SyntaxKind.BinaryExpression || operatorToken.kind !== SyntaxKind.EqualsToken ||
    (left.kind !== SyntaxKind.Identifier && left.kind !== SyntaxKind.PropertyAccessExpression)) {
    return walk.reject(at, unsupportedCompound(expression) ?? only1);
  }
  only(walk, expression, [left, operatorToken, right]);
  if (left.kind === SyntaxKind.PropertyAccessExpression) {
    const access = left as PropertyAccessExpression;
    // A write is no level of nesting of its own; the check of the form does not recurse.
    const field = fieldTarget(walk, access, scope, depth);
    useOn(walk, 'write-field', field, at);
    return checkValue(walk, right, scope, depth, field);
  }
  const variable = resolve(walk, left as Identifier, scope);
  useOn(walk, 'assign', variable?.type, at);
  if (variable?.kind === 'const') walk.rejectName(left, 'a const cannot be assigned');
  if (variable) variable.assigned = true;
  mismatch(walk, right, assigned(walk, right, scope, depth, variable?.type), variable?.type);
}

// The element `a[e]` that a write or an update stores in, with its type (M6 design "Order of evaluation"). The
// array is a name, which the lines of a loop can give.
function checkElementTarget(walk: Walk, node: ElementAccessExpression, scope: Scope, depth: number): ExpressionType | undefined {
  const { expression, argumentExpression, questionDotToken } = node;
  only(walk, node, [expression, argumentExpression]);
  if (questionDotToken) walk.reject(node, 'a?.[e] is not supported');
  if (unwrapped(walk, expression).kind !== SyntaxKind.Identifier) {
    walk.reject(node, 'an element is written only as a[e], where a is a parameter or a local variable');
    return undefined;
  }
  const array = typeOf(walk, expression, scope, depth);
  const index = typeOf(walk, argumentExpression, scope, depth);
  if (array === undefined || index === undefined) return undefined;
  const kind = kindOf(array);
  if (!isArray(kind)) {
    walk.reject(node, 'ElementAccessExpression is not supported');
    return undefined;
  }
  if (kindOf(index) !== 'number') {
    walk.rejectType(argumentExpression, 'the index of an array is a number');
    return undefined;
  }
  const type = elementTypeOf(kind);
  return type === 'record' ? (array as RecordArrayBinding).element : type;
}

// `x++`, `x += e` and the like (doc/viper-ts-updates-design.md), which mean `x = x <operator> e`.
function checkUpdate(
  walk: Walk, at: Node, expression: Node, { token, operator, target, right }: Update, scope: Scope, depth: number, only1: string,
): void {
  // `a[e]! += v`: `!` changes what TypeScript believes and not what is stored (M6 design D10).
  const unasserted = target.kind === SyntaxKind.NonNullExpression ? (target as NonNullExpression).expression : target;
  const element = unasserted.kind === SyntaxKind.ElementAccessExpression ? unasserted as ElementAccessExpression : undefined;
  if (target.kind !== SyntaxKind.Identifier && target.kind !== SyntaxKind.PropertyAccessExpression && !element) {
    return walk.reject(at, only1);
  }
  only(walk, expression, right ? [target, (expression as BinaryExpression).operatorToken, right] : [target]);
  if (element && element !== target) only(walk, target, [element]);
  // The operator is one level of nesting, as it is in the long form.
  if (depth >= MAX_DEPTH) return walk.reject(at, `more than ${MAX_DEPTH} nested levels`);
  let type: ExpressionType | undefined;
  if (element) {
    const targetType = checkElementTarget(walk, element, scope, depth);
    type = targetType;
    const primitive = typeof targetType === 'string' && baseOf(targetType as ScalarType);
    if (type && primitive !== 'bigint' && primitive !== 'number') {
      return walk.rejectType(expression, `${token} on an element needs a bigint or a number, not ${aOrNone(kindOf(type))}${words(kindOf(type))}`);
    }
    useOn(walk, 'write-element', type, at);
    if (type) useOn(walk, 'read-element', type, element);
  } else if (target.kind === SyntaxKind.PropertyAccessExpression) {
    const access = target as PropertyAccessExpression;
    type = fieldTarget(walk, access, scope, depth);
    useOn(walk, 'write-field', type, at);
    if (type) useOn(walk, 'read-field', type, access);
  } else {
    const variable = resolve(walk, target as Identifier, scope);
    if (variable?.kind === 'const') walk.rejectName(target, 'a const cannot be assigned');
    if (variable) variable.assigned = true;
    type = variable?.type;
    useOn(walk, 'assign', type, at);
  }
  const other = right ? typeOf(walk, right, scope, depth + 1) : type;
  const baseKind = (of: ExpressionType) => {
    const kind = kindOf(of);
    return baseKindOf(kind);
  };
  // The token is an operation of its own, beside the operator and the write. A target of a type without a
  // rule, which is refused below, counts under the first rule of the token.
  const own = rules.filter((rule) => rule.syntax === token);
  walk.used.add((own.find((rule) => type && rule.representation === baseKind(type)) ?? own[0]!).id, at);
  if (!type || !other) return;
  if (!right && baseKind(type) !== 'bigint' && baseKind(type) !== 'number') {
    return walk.rejectType(expression, `${token} needs a bigint or a number, not ${aOrNone(kindOf(type))}${words(kindOf(type))}`);
  }
  const kinds = [type, other].map(baseKind);
  if (operator === '**' && kinds.includes('number')) return walk.reject(at, NO_NUMBER_POWER);
  const found = ruleFor(operator, kinds);
  if (found && [type, other].some((of) => kindOf(of) !== baseKind(of))) walk.used.add('narrow', expression);
  if (!found) {
    if (BIT_OPERATORS.has(operator) && kinds.includes('bigint')) return walk.reject(at, `the operator ${token} is not supported`);
    const first = rules.find((rule) => rule.syntax === operator && rule.signatures.some((s) => s.operands.length === 2))!;
    return walk.rejectType(expression, `${first.id} does not accept ${kinds.map(words).join(' and ')}`);
  }
  if (found.signature.result === 'bigint' && right && operator === '&' && refusedOnBigint(operator, [target, right])) {
    return walk.reject(at, MASK_ONLY);
  }
  walk.used.add(found.rule.id, expression);
  // The result is stored in the target, which wraps it where the target can also be `null` or `undefined`.
  if (kindOf(type) !== baseKind(type)) walk.used.add('wrap-tagged', expression);
  // The one of `++` and `--` is a literal of the type of the target.
  if (!right) walk.used.add(ruleFor(null, [], baseKind(type) as ValueType)!.rule.id, expression);
}

// The variables that an invariant of a loop can name, in the order of their declaration. A declaration of an
// inner scope hides an outer one, also before the text reaches it. A hidden record is listed too: the loop can
// move its other names away, and the object must stay readable through the hidden one after the loop.
function visible(scope: Scope): Visible[] {
  const names = new Set<string>();
  const lists: Visible[][] = [];
  for (let at: Scope | undefined = scope; at; at = at.parent) {
    const list: Visible[] = [];
    for (const [name, variable] of at.variables) {
      const hidden = names.has(name);
      names.add(name);
      if (!variable.declared || !variable.type || (hidden && typeof variable.type === 'string')) continue;
      variable.loopName ??= { name, type: variable.type, parameter: variable.kind === 'parameter', assigned: false };
      list.push({ variable, hidden });
    }
    lists.push(list);
  }
  return lists.reverse().flat();
}

// Records a loop when its statement is reached, so that outer loops come before inner ones.
function startLoop(walk: Walk, node: WhileStatement | ForStatement, scope: Scope, condition: Node, update: Node | null): void {
  walk.loops.push({ node, condition, update, scope: walk.loops.length < walk.scopedLoops ? visible(scope) : [] });
}

// The body of a loop. Its braces belong to the loop, as those of a branch belong to the `if`.
async function loopBody(walk: Walk, body: Statement, scope: Scope, depth: number): Promise<void> {
  walk.inLoop++;
  if (body.kind === SyntaxKind.Block) {
    only(walk, body, (body as Block).statements);
    await checkList(walk, (body as Block).statements, { parent: scope, variables: new Map() }, depth + 1);
  } else await checkStatement(walk, body, scope, depth + 1);
  walk.inLoop--;
}

async function checkFor(walk: Walk, node: ForStatement, scope: Scope, depth: number): Promise<void> {
  const { initializer, condition, incrementor, statement } = node;
  only(walk, node, [initializer, condition, incrementor, statement]);
  walk.used.add('for', node);
  // What `init` declares is in the loop only.
  const inner: Scope = { parent: scope, variables: new Map() };
  const forms = 'init of a for is one assignment with = to a variable or a field, and its update can also be ++, --, ' +
    '+=, -=, *=, /=, %=, &&=, ||=, &=, |=, ^=, <<=, >>= or >>>=';
  if (initializer?.kind === SyntaxKind.VariableDeclarationList) {
    const list = initializer as VariableDeclarationList;
    for (const { name } of list.declarations) declare(walk, name, inner, list.flags & NodeFlags.Const ? 'const' : 'let');
    await checkDeclarations(walk, list, list, inner, depth);
  } else if (initializer) checkAssignment(walk, initializer, unwrapped(walk, initializer), inner, depth, forms);
  const update = incrementor ? unwrapped(walk, incrementor) : null;
  startLoop(walk, node, inner, condition ? unbracketed(condition) : node, update);
  if (condition) checkValue(walk, condition, inner, depth + 1, 'boolean');
  else walk.reject(node, 'a for needs a condition');
  await loopBody(walk, statement, inner, depth);
  if (!update) return;
  const short = updateOf(update);
  if (short) checkUpdate(walk, incrementor!, update, short, inner, depth + 1, forms);
  else checkAssignment(walk, incrementor!, update, inner, depth + 1, forms);
}

// A statement that is not a declaration: those are accepted only directly in a list.
async function checkStatement(walk: Walk, node: Statement, scope: Scope, depth: number): Promise<void> {
  const nested = (statements: Iterable<Statement>, depth: number) =>
    checkList(walk, statements, { parent: scope, variables: new Map() }, depth);
  if (tooDeep(node, depth)) {
    return walk.reject(node, `more than ${MAX_DEPTH} nested levels`);
  }
  switch (node.kind) {
    case SyntaxKind.Block: {
      walk.used.add('block', node);
      const { statements } = node as Block;
      only(walk, node, statements);
      return nested(statements, depth + 1);
    }
    case SyntaxKind.IfStatement: {
      const { expression, thenStatement, elseStatement } = node as IfStatement;
      only(walk, node, [expression, thenStatement, elseStatement]);
      walk.used.add('if', node);
      checkValue(walk, expression, scope, depth + 1, 'boolean');
      for (const branch of [thenStatement, elseStatement]) {
        if (!branch) continue;
        // The braces of a branch belong to the `if`: they do not count as a block.
        if (branch.kind === SyntaxKind.Block) {
          only(walk, branch, (branch as Block).statements);
          await nested(branchStatements(branch), depth + 1);
        } else await checkStatement(walk, branch, scope, depth + 1);
      }
      return;
    }
    case SyntaxKind.WhileStatement: {
      const { expression, statement } = node as WhileStatement;
      only(walk, node, [expression, statement]);
      walk.used.add('while', node);
      startLoop(walk, node as WhileStatement, scope, unbracketed(expression), null);
      checkValue(walk, expression, scope, depth + 1, 'boolean');
      return loopBody(walk, statement, scope, depth);
    }
    case SyntaxKind.ForStatement:
      return checkFor(walk, node as ForStatement, scope, depth);
    case SyntaxKind.ReturnStatement: {
      const { expression } = node as ReturnStatement;
      only(walk, node, [expression]);
      return returnOf(walk, expression, node, scope, depth);
    }
    case SyntaxKind.ExpressionStatement: {
      // The only expression statements are calls, assignments and updates of a variable and of a field.
      let { expression } = node as ExpressionStatement;
      only(walk, node, [expression]);
      // Brackets around a call change nothing.
      let bare: Node = expression;
      while (bare.kind === SyntaxKind.ParenthesizedExpression) bare = (bare as ParenthesizedExpression).expression;
      if (bare.kind === SyntaxKind.CallExpression) expression = bare as CallExpression;
      if (expression.kind === SyntaxKind.CallExpression) {
        // A call of `Math`, `Number` or `Object` is checked as the value that it is: what it computes is dropped.
        const { expression: callee } = expression as CallExpression;
        const object = callee.kind === SyntaxKind.PropertyAccessExpression ? (callee as PropertyAccessExpression).expression : undefined;
        if (object?.kind === SyntaxKind.Identifier && (walk.maths.has(object.pos) ||
          (walk.globals.has(object.pos) && !lookup(scope, (object as Identifier).text)))) {
          typeOf(walk, expression, scope, depth);
        } else checkCall(walk, expression as CallExpression, scope, depth);
        return;
      }
      const targets = walk.arraysOpen ? 'to a variable, a field or an element of an array' : 'to a variable or a field';
      const forms = `the only supported expression statements are calls, assignments with = ${targets}, ` +
        'and ++, --, +=, -=, *=, /=, %=, &&=, ||=, &=, |=, ^=, <<=, >>= and >>>= on them';
      const update = updateOf(expression);
      if (update) return checkUpdate(walk, node, expression, update, scope, depth, forms);
      return checkAssignment(walk, node, expression, scope, depth, forms);
    }
    default:
      walk.reject(node, `${SyntaxKind[node.kind]} is not supported here`);
  }
}

// A `return` of `expression` at `node`: a statement, or the expression body of an arrow function.
function returnOf(walk: Walk, expression: Expression | undefined, node: Node, scope: Scope, depth: number): void {
  // Without a written type, the value names the rule of the return.
  const inferred = walk.returned && expression && walk.inLoop === 0 ? typeOf(walk, expression, scope, depth) : undefined;
  if (inferred) walk.returned!.push(inferred);
  else if (walk.returned && expression) walk.untypedReturn = true;
  useOn(walk, 'return', walk.returned ? inferred : walk.returnType, node);
  if (walk.inLoop > 0) return walk.reject(node, 'return is not supported inside a loop');
  if (!expression) return walk.reject(node, 'return needs a value');
  if (walk.returned) return;
  return checkValue(walk, expression, scope, depth, walk.returnType);
}

// Counts levels as checkStatement does, so that no code within the limit goes unread.
function returns(statements: Iterable<Statement>, depth = 0): boolean {
  return [...statements].some((node) => {
    // Rejected for its nesting, so what it does is of no interest.
    if (tooDeep(node, depth)) return true;
    if (node.kind === SyntaxKind.ReturnStatement) return true;
    if (node.kind === SyntaxKind.Block) return returns((node as Block).statements, depth + 1);
    if (node.kind !== SyntaxKind.IfStatement) return false;
    const { thenStatement, elseStatement } = node as IfStatement;
    return elseStatement !== undefined &&
      returns(branchStatements(thenStatement), depth + 1) && returns(branchStatements(elseStatement), depth + 1);
  });
}

/** The forms that are read only when the caller asks for them. */
export interface Extensions {
  /** A result type that is not written. verify asks while its gate is open. */
  inferResult?: boolean;
  /** Module constants. verify always asks, so that the refusal of a closed gate names it. */
  constants?: boolean;
  /** Whether a file with function values counts as closed. verify says so while their gate is open. */
  functionValues?: boolean;
  /** Arrays (gate heap.array). */
  arrays?: boolean;
  /** Arrays with constrained element domains (gate heap.array.tagged). */
  taggedArrays?: boolean;
  recordArrays?: boolean;
}

export const UNWRITTEN = 'the result type must be written';

export async function checkFunction(
  file: SourceFile, fn: FunctionNode, checker: Checker,
  contract: { effects: readonly { root: string; field?: string; elements?: true }[]; invariants: readonly Pick<InvariantEntry, 'loop' | 'clauses'>[] },
  // `position` is needed for a function with a loop.
  target: Pick<ProjectTarget, 'readable' | 'printsSeparatedLiterals' | 'runsAsScript' | 'runsAsCommonJs' | 'packageOf'> &
    Partial<Pick<ProjectTarget, 'position' | 'isLibrary' | 'constants'>>,
  callees: ReadonlyMap<CallExpression, CalleeEntry> = new Map(),
  extensions: Extensions = {},
): Promise<FunctionCheck> {
  const { readable, printsSeparatedLiterals } = target;
  // `check` is the position in the design's order of checks: the first that fails gives the reason.
  const found: (Rejection & { check: number })[] = [];
  const reject = (check: number, reasonCode: ReasonCode): Reject => (node, message) => {
    found.push({ check, reasonCode, message, range: { start: node.getStart(file), end: node.end } });
  };
  const start = fn.getStart(file);
  // A target over a limit: nothing else is said about it, and no further work is done on it.
  const overLimit = (message: string): FunctionCheck => ({
    reasonCode: 'UNSUPPORTED_SYNTAX', rejections: [{ reasonCode: 'UNSUPPORTED_SYNTAX', message, range: { start, end: fn.end } }],
    rules: [], parameters: [], returnType: null, fields: [], records: new Map(), places: new Map(), loops: [],
  });
  if (fn.end - start > MAX_FUNCTION_LENGTH) return overLimit(`the function is longer than ${MAX_FUNCTION_LENGTH} UTF-16 units`);
  const accesses = extensions.arrays ? elementAccesses(fn) : 0;
  if (accesses > MAX_ELEMENT_ACCESSES) return overLimit(TOO_MANY_ACCESSES);
  if (contract.effects.length > MAX_EFFECTS) return overLimit(`the contract has more than ${MAX_EFFECTS} effects`);
  const known: Known = new Map();
  const readTypes: ReadTypes = new Map();
  // A file in a message, named from the target's folder, so that the message holds no folder above the project.
  const fileName = (path: string) => {
    const from = relative(dirname(file.fileName), path);
    return from.startsWith('../') ? from : `./${from}`;
  };
  const places = new Map<string, { start: number; end: number }>();
  const rulesUsed = new Set<string>();
  const place = (of: string, node: Node) => {
    if (!places.has(of)) places.set(of, { start: node.getStart(file), end: node.end });
  };
  const refuseType = (node: TypeNode, { unreadable, path, cause }: Refused) => {
    if (unreadable) {
      walk.rejectType(node, `the compiler crashes on a long number at the start of ${fileName(path!)}, which declares the type; put a comment in front of the number`);
    } else {
      const why = cause === undefined ? '' : `: ${cause}`;
      const other = path === undefined || path === file.fileName ? '' : ` (declared in ${fileName(path)})`;
      walk.rejectType(node, `the type must be bigint, boolean, number or a record type, or an alias of one${why}${other}`);
    }
  };
  const walk: Walk = {
    otherUndefineds: await otherUndefineds(checker, fn),
    // `Math` is looked up also while its gate is closed, so that the refusal can name the gate.
    globals: target.isLibrary ? await libraryGlobals(checker, target.isLibrary, fn) : new Set(),
    maths: target.isLibrary ? await libraryMaths(checker, target.isLibrary, fn) : new Map(),
    constants: extensions.constants ? await target.constants!(extensions.functionValues ?? true) : new Map(),
    reject: reject(1, 'UNSUPPORTED_SYNTAX'),
    rejectName: reject(2, 'UNSUPPORTED_SYNTAX'),
    rejectType: reject(3, 'UNSUPPORTED_TYPE'),
    typeOf: async (node) => {
      const end = await followType(node, checker, known, readable);
      if (end?.kind === 'array') {
        // While the gate is closed, nothing of the array is read: only its gate is named.
        if (!extensions.arrays) {
          walk.rejectType(node, closedMessage('heap.array'));
          return undefined;
        }
        const found = await readArrayType(end, checker, known, readable, target.isLibrary ?? (async () => false));
        if ('element' in found) {
          if ((found.nullable || found.literals) && !extensions.taggedArrays) {
            refuseType(node, { cause: `an array of a nullable type or of a literal union: ${closedMessage('heap.array.tagged')}` });
            return undefined;
          }
          if (found.literals && found.literals.length > MAX_LITERALS) {
            walk.reject(node, `a literal union of more than ${MAX_LITERALS} strings`);
            return undefined;
          }
          if (found.literals) walk.domains.set(node, found.literals);
          if (found.nullable) walk.nullables.set(node, found.nullable);
          if (found.length !== undefined) walk.lengths.set(node, found.length);
          return arrayOf(found.element, found.literals, found.nullable);
        }
        if (found.cause === 'an array of records is not supported') {
          if (!extensions.recordArrays) {
            refuseType(node, { cause: `an array of records: ${closedMessage('heap.array.record')}` });
            return undefined;
          }
          const records = await readRecordArrayType(end, checker, known, readable, target.isLibrary ?? (async () => false), readTypes);
          if ('element' in records) {
            if (records.length !== undefined) walk.lengths.set(node, records.length);
            return { ...records.element, ...records };
          }
          refuseType(node, records);
          return undefined;
        }
        refuseType(node, found);
        return undefined;
      }
      if (end?.kind === 'value') {
        if (end.literals && end.literals.length > MAX_LITERALS) {
          walk.reject(node, `a literal union of more than ${MAX_LITERALS} strings`);
        } else if (end.literals) walk.domains.set(node, end.literals);
        if (end.nullable) walk.nullables.set(node, end.nullable);
        return staticType(end.type, end.nullable);
      }
      const record = await recordOf(end, checker, known, readable, readTypes);
      if ('members' in record) return record;
      refuseType(node, record);
      return undefined;
    },
    domains: new Map(),
    nullables: new Map(),
    lengths: new Map(),
    arraysOpen: !!extensions.arrays,
    recordArraysOpen: !!extensions.recordArrays,
    recordViews: new Map(),
    recordCalls: [],
    arrayKinds: new Set(),
    arrays: 0,
    localDomains: new Map(),
    modeled: new Set(),
    declared: [],
    differing: [],
    reported: new Map(),
    used: {
      add: (rule, node) => {
        rulesUsed.add(rule);
        place(rule, node);
      },
    },
    printsSeparatedLiterals,
    callees,
    rejectCall: reject(2, 'UNSUPPORTED_CALL'),
    typed: place,
    brought: [],
    declaresFunction: (name) => file.statements.some((statement) =>
      (statement.kind === SyntaxKind.FunctionDeclaration && (statement as FunctionDeclaration).name?.text === name) ||
      (statement.kind === SyntaxKind.VariableStatement && (statement as VariableStatement).declarationList.declarations.some(
        (declarator) => functionValue(declarator) !== undefined && (declarator.name as Identifier).text === name))),
    inLoop: 0,
    loops: [],
    scopedLoops: contract.invariants.filter(({ clauses }) => clauses.length > 0).length,
  };

  // A directive can hide any type error, also one outside the target.
  const directive = hidingDirectiveInSource(file);
  if (directive) {
    const range = { start: directive.start, end: directive.end };
    found.push({ check: 0, reasonCode: 'UNSUPPORTED_SYNTAX', message: `the file hides type errors with ${directive.text}`, range });
  }
  for (const { message, range } of await replacements(fn, checker, target)) {
    // What stands inside the function is refused below: the body has no such statement or name.
    if (fn.body && range.start >= fn.body.pos && range.end <= fn.end) continue;
    found.push({ check: 1, reasonCode: 'UNSUPPORTED_SYNTAX', message, range });
  }

  const { modifiers, parameters, type, body } = fn;
  // Of a function expression, its own name; of an arrow function, none.
  const name = (fn as FunctionDeclaration).name;
  const exports = [...modifiers ?? []].filter((modifier) => modifier.kind === SyntaxKind.ExportKeyword
    || (isDefaultExport(fn) && modifier.kind === SyntaxKind.DefaultKeyword));
  only(walk, fn, [...exports, name, ...parameters, type, (fn as ArrowFunction).equalsGreaterThanToken, body]);
  if (isValue(fn)) {
    const declarator = declaratorOf(fn);
    if (declarator.type || declarator.exclamationToken) walk.reject(declarator.name, WRITTEN_TYPE);
  }
  if (isValue(fn) || isDefaultExport(fn)) walk.used.add('function-value', fn);
  const scope: Scope = { variables: new Map() };
  const signature: {
    name: string; type: ExpressionType; literals?: readonly string[]; nullable?: readonly Nullish[]; length?: number | undefined;
  }[] = [];
  const records = new Map<string, RecordType>();
  let returnLiterals: readonly string[] | undefined;
  let returnNullable: readonly Nullish[] | undefined;
  // The types that need a capability: a tagged one needs that of its base type and that of the tag.
  const placeType = (written: ExpressionType, at: Node) => {
    const kind = kindOf(written);
    // An array needs its elements' capability and that of number, which its length is.
    if (isArray(kind)) {
      place(elementOf(kind), at);
      if (elementNullablesOf(kind)) place('nullish', at);
      place('number', at);
      return place(kind, at);
    }
    if (kind === 'record' || !isTagged(kind)) return place(kind, at);
    place(baseOf(kind), at);
    place('nullish', at);
  };
  for (const parameter of parameters) {
    const { name, type, questionToken } = parameter;
    only(walk, parameter, [name, type, questionToken]);
    declare(walk, name, scope, 'parameter');
    const written = type && await walk.typeOf(type);
    if (!type) walk.rejectType(parameter, 'a parameter needs a written type');
    if (questionToken) walk.rejectType(parameter, 'optional parameters are not supported');
    if (name.kind !== SyntaxKind.Identifier) continue;
    const { text } = name as Identifier;
    const variable = scope.variables.get(text);
    if (variable) variable.type = questionToken ? undefined : written;
    if (written && !questionToken) {
      const literals = walk.domains.get(type!);
      const nullable = walk.nullables.get(type!);
      const length = walk.lengths.get(type!);
      signature.push({ name: text, type: written, ...(literals && { literals }), ...(nullable && { nullable }),
        ...(length !== undefined && { length }) });
      const kind = kindOf(written);
      if (isRecordArray(written) && !walk.recordViews.has(written.element)) walk.recordViews.set(written.element, type!);
      if (isArray(kind)) {
        checkArrayKind(walk, kind, type!);
        walk.arrays++;
      }
      placeType(written, type!);
      if (typeof written !== 'string') {
        const record = isRecordArray(written) ? written.element : written;
        records.set(text, record);
        walk.declared.push({ type: record, at: type! });
      }
    }
  }
  if (walk.arrays > MAX_ARRAYS) return overLimit(`the function has more than ${MAX_ARRAYS} array parameters`);
  if (signature.filter(({ type }) => kindOf(type) === 'record').length > MAX_RECORD_PARAMETERS) {
    return overLimit(`the function has more than ${MAX_RECORD_PARAMETERS} record parameters`);
  }
  if (type) {
    const result = await walk.typeOf(type);
    if (isRecordArray(result)) walk.rejectType(type, 'an array cannot be the result');
    else if (result && typeof result !== 'string') walk.rejectType(type, 'a record cannot be the result');
    else if (result && isArray(result)) walk.rejectType(type, 'an array cannot be the result');
    else if (result) {
      walk.returnType = result;
      returnLiterals = walk.domains.get(type);
      returnNullable = walk.nullables.get(type);
      placeType(result, type);
    }
  } else if (extensions.inferResult && body) walk.returned = [];
  else walk.rejectType(fn, UNWRITTEN);
  if (body && body.kind !== SyntaxKind.Block) {
    // An arrow function with an expression is the function with `return` of it, which cannot miss a return.
    returnOf(walk, body as Expression, body, scope, 0);
  } else if (body) {
    only(walk, body, (body as Block).statements);
    await checkList(walk, (body as Block).statements, scope, 0);
    // Not left to the compiler, which accepts `{ if (true) { return x; } }`.
    if (!returns((body as Block).statements)) reject(4, 'MISSING_RETURN')(fn, 'a path can reach the end without a value');
  } else walk.reject(fn, 'a function without a body is not supported');
  // A value of a refused function has no type, so writing the result type would not help. The result stays unknown,
  // and the run names the callee.
  if (walk.returned && !(walk.refusedCall && walk.untypedReturn)) {
    // One base type for every return: the compiler is not asked what it infers, and it can infer more, such as a
    // type predicate. The body proves the result, so nothing is assumed.
    const kinds = new Set(walk.returned.map(kindOf));
    const [only] = kinds;
    if (kinds.size === 1 && (only === 'bigint' || only === 'boolean' || only === 'number' || only === 'string')) {
      walk.returnType = only;
      walk.used.add(`inferred-result-${only}`, fn);
      place(only, fn);
    } else if (!found.some((one) => one.check < 3)) walk.rejectType(fn, UNWRITTEN);
  }

  // An effect makes a field modeled when its root is a record parameter that declares it with a value type.
  for (const { root, field, elements } of contract.effects) {
    const parameter = signature.find(({ name }) => name === root);
    const member = parameter && !!elements === isRecordArray(parameter.type) ? records.get(root)?.members.get(field!) : undefined;
    if (member?.kind !== 'value') continue;
    walk.modeled.add(field!);
    place(member.type, parameters.find((parameter) => (parameter.name as Identifier).text === root)!.type!);
  }
  checkBrought(walk);
  if (walk.modeled.size > MAX_MODELED_FIELDS) return overLimit(`the function has more than ${MAX_MODELED_FIELDS} modeled fields`);
  // Which fields are used is known only now.
  for (const node of new Set(walk.differing.flatMap(({ name, node }) => (walk.modeled.has(name) ? [node] : [])))) {
    walk.rejectType(node, DIFFERENT_RECORDS);
  }
  const { fields, conflicts, declaredAt } = modeledFields(walk.modeled, walk.declared, walk.reported);
  for (const { at, message } of conflicts) walk.rejectType(at, message);
  for (const { name } of fields) {
    // At the first record type that declares it: a name that only an effect has stands in no other part.
    if (name.length > MAX_FIELD_NAME) walk.reject(declaredAt.get(name)!, `a field name longer than ${MAX_FIELD_NAME} UTF-16 units`);
  }

  // The modeled fields of each record type, in the order of `fields`. Parameters of one type share the list.
  const order = new Map(fields.map(({ name }, i) => [name, i]));
  const lists = new Map<RecordType, { fields: Field[]; length: number }>();
  const listOf = (type: RecordType) => {
    let list = lists.get(type);
    if (!list) {
      const own = [...type.members].flatMap(([name, member]) => (member.kind === 'value' && order.has(name) ? [order.get(name)!] : []))
        .sort((a, b) => a - b).map((i) => fields[i]!);
      list = { fields: own, length: own.reduce((sum, field) => sum + field.name.length, 0) };
      lists.set(type, list);
    }
    return list;
  };
  const shape = (fields: readonly Field[]) => JSON.stringify(fields.map(({ name, type, nullable, literals }) =>
    [name, domainType(type, literals, nullable)]));
  let recordShape: string | undefined;
  for (const [element, at] of walk.recordViews) {
    const found = shape(listOf(element).fields);
    if (recordShape === undefined) recordShape = found;
    else if (recordShape !== found) walk.rejectType(at, 'record array views must have the same modeled fields and field types');
  }
  for (const { element, fields, argument } of walk.recordCalls) {
    if (shape(listOf(element).fields) !== shape(fields)) {
      walk.rejectType(argument, 'record array arguments must have the same modeled fields and field types as the parameter');
    }
  }
  let count = 0;
  let length = 0;
  for (const { name, type } of signature) {
    if (typeof type === 'string') continue;
    const list = listOf(isRecordArray(type) ? type.element : type);
    count += list.fields.length;
    length += list.fields.length * name.length + list.length;
  }
  if (count > MAX_RECORD_FIELDS) return overLimit(`the function has more than ${MAX_RECORD_FIELDS} fields of record parameters`);
  if (length > MAX_FIELD_PATHS_LENGTH) {
    return overLimit(`the names of the fields of record parameters are longer than ${MAX_FIELD_PATHS_LENGTH} UTF-16 units together`);
  }

  // The loops, with what the invariants can name. The values of a record that it does not model stay out:
  // no loop has a permission for them.
  const modeledOnly = new Map<RecordType, RecordType>();
  const restricted = (type: RecordType) => {
    let kept = modeledOnly.get(type);
    if (!kept) {
      const members = new Map([...type.members].filter(([name, member]) => member.kind !== 'value' || order.has(name)));
      modeledOnly.set(type, kept = { declaration: type.declaration, members });
    }
    return kept;
  };
  const named = new Set<Variable>();
  // A function that is refused is not lowered, so nothing asks for its loops.
  const loops = (found.length > 0 ? [] : walk.loops).map(({ node, scope, condition, update }): LoopCheck => {
    let held = 0;
    const names = scope.map(({ variable, hidden }) => {
      const name = variable.loopName!;
      if (!named.has(variable)) {
        named.add(variable);
        name.assigned = variable.assigned === true;
        if (isRecordArray(name.type)) {
          const element = restricted(name.type.element);
          name.type = { ...name.type, ...element, element };
        } else if (typeof name.type !== 'string') name.type = restricted(name.type);
      }
      if (typeof name.type !== 'string' && (!name.parameter || name.assigned)) held++;
      return hidden ? { ...name, hidden: variable.at } : name;
    });
    if (held > MAX_LOOP_RECORDS) {
      walk.reject(node, `more than ${MAX_LOOP_RECORDS} record variables are in scope at one loop`);
    }
    const position = (of: Node) => target.position!(of);
    return { node, span: position(node), scope: names, condition: position(condition), update: update && position(update) };
  });

  // M4 design "Contracts": each loop has its invariant. Only for a function that is otherwise accepted:
  // behind a refused construct not every loop has been read.
  if (found.length === 0) checkEntries(loops, contract.invariants, found, file);

  const sorted = found.sort((a, b) => a.check - b.check || (a.range?.start ?? -1) - (b.range?.start ?? -1))
    .map(({ reasonCode, message, range }) => ({ reasonCode, message, range }));
  const reasonCode = sorted[0]?.reasonCode ?? null;
  const rejections = listed<Rejection>(sorted, (more) =>
    ({ reasonCode: reasonCode!, message: `${more} more rejections are not listed`, range: { start, end: fn.end } }));
  const [firstMath] = walk.maths.values();
  return {
    ...(accesses > 0 && { elementAccesses: accesses }),
    reasonCode,
    rejections,
    rules: [...rulesUsed].sort(),
    parameters: signature.map(({ name, type, literals, nullable, length }): Parameter => (typeof type === 'string'
      ? isArray(type) ? { name, type: 'array', element: elementOf(type) as ValueType, ...(literals && { literals }), ...(nullable && { nullable }), ...(length !== undefined && { length }) }
        : { name, type: baseOf(type) as ValueType, ...(literals && { literals }), ...(nullable && { nullable }) }
      : isRecordArray(type) ? { name, type: 'array', element: 'record', fields: listOf(type.element).fields, ...(length !== undefined && { length }) }
        : { name, type: 'record', fields: listOf(type).fields })),
    returnType: walk.returnType ? baseOf(walk.returnType) as ValueType : null,
    ...(returnNullable && { returnNullable }),
    ...(await undefinedIsHidden(checker, fn) && { undefinedHidden: true as const }),
    ...(target.isLibrary && !await mathIsHidden(checker, target.isLibrary, fn) && { math: true as const }),
    ...(target.isLibrary && { globals: await globalsAt(checker, target.isLibrary, fn) }),
    ...(firstMath && { mathAt: { start: firstMath.getStart(file), end: firstMath.end } }),
    ...(returnLiterals && { returnLiterals }),
    ...(walk.localDomains.size > 0 && { localDomains: walk.localDomains }),
    ...(walk.constants.size > 0 && { constants: new Map([...walk.constants].flatMap(([at, use]) =>
      ('problem' in use ? [] : [[at, use] as const]))) }),
    fields,
    records,
    places,
    loops,
  };
}

// Matches the invariants of the contract with the loops by their bytes (M4 design "Contracts").
function checkEntries(
  loops: readonly LoopCheck[], invariants: readonly Pick<InvariantEntry, 'loop' | 'clauses'>[],
  found: (Rejection & { check: number })[], file: SourceFile,
): void {
  const key = ({ startByte, endByte }: { startByte: number; endByte: number }) => `${startByte}-${endByte}`;
  const written = ({ span }: LoopCheck) => `"loop": { "startByte": ${span.startByte}, "endByte": ${span.endByte} }`;
  const range = ({ node }: LoopCheck) => ({ start: node.getStart(file), end: node.end });
  const reject = (reasonCode: ReasonCode, message: string, at: Rejection['range']) =>
    found.push({ check: 5, reasonCode, message, range: at });
  const byLoop = new Map(loops.map((loop) => [key(loop.span), loop]));
  // The first entry of each loop.
  const entries = new Map<string, number>();
  let unknown = false;
  for (const [i, { loop }] of invariants.entries()) {
    const at = key(loop);
    const first = entries.get(at);
    if (!byLoop.has(at)) {
      unknown = true;
      reject('INVALID_CONTRACT', `invariants[${i}]: no loop of the function has startByte ${loop.startByte} and endByte ${loop.endByte}`, null);
    } else if (first !== undefined) {
      reject('INVALID_CONTRACT', `invariants[${first}] and invariants[${i}] are for the same loop`, null);
    } else entries.set(at, i);
  }
  if (unknown) {
    for (const loop of loops) reject('INVALID_CONTRACT', `a loop of the function has ${written(loop)}`, range(loop));
  }
  if (found.length > 0) return;
  for (const loop of loops) {
    const entry = entries.get(key(loop.span));
    if (entry !== undefined && invariants[entry]!.clauses.length > 0) continue;
    reject('MISSING_INVARIANT', `the loop has no invariant: give it ${written(loop)} with at least one clause in invariants`, range(loop));
  }
}
