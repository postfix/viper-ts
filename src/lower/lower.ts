// Turns a checked function and its contract into the typed form. It takes only what subset.ts and
// contracts.ts accepted, and throws on anything else, so that no part of the source is left out.
// What it throws is a TypeError: analyze() passes that on as a fault of this program, while another
// error would count as a failure of the compiler.
import { isGlobalUndefined } from '../frontend/global-undefined.ts';
import { arrayOf, baseOf, isArray, elementOf, elementTypeOf, isTagged, type Nullable, type Nullish, type ScalarType } from '../values.ts';
import {
  NodeFlags, SyntaxKind, tokenToString, type ArrayLiteralExpression, type BigIntLiteral, type BinaryExpression, type Block, type CallExpression,
  type ConditionalExpression, type Expression as Expression_, type ExpressionStatement, type FunctionExpression, type ForStatement, type Identifier, type IfStatement, type Node,
  type NumericLiteral, type ObjectLiteralExpression, type ParenthesizedExpression, type PostfixUnaryExpression, type PrefixUnaryExpression,
  type PropertyAccessExpression, type ElementAccessExpression, type NonNullExpression,
  type PropertyAssignment, type ReturnStatement, type ShorthandPropertyAssignment, type Statement as SyntaxStatement,
  type VariableDeclarationList, type VariableStatement, type WhileStatement,
} from 'typescript/ast';
import type { SourcePosition } from '../evidence/receipt.ts';
import type { CapabilityId } from '../frontend/capabilities.ts';
import type { Clause as ContractClause, ParsedClause, TargetContract } from '../frontend/contracts.ts';
import type { Constant } from '../frontend/constants.ts';
import { GLOBAL_NUMBERS } from '../frontend/builtins.ts';
import { numberLiteralValue } from '../frontend/number-literal.ts';
import { stringLiteralValue } from '../frontend/string-literal.ts';
import type { ProjectTarget } from '../frontend/project.ts';
import { arrayLiteralOf, staticType, type Declared, type Field, type LoopCheck, type Parameter } from '../frontend/subset.ts';
import { RULES, type Rule, type Signature } from './rules.ts';
import { numberBits } from '../values.ts';
import type {
  BinaryOperator, Clause, Effect, ElementEffect, Expression, FunctionIr, State, Statement, Type, ValueType, Variable,
} from './ir.ts';

/** A function that a target calls: where it is, its index among the targets, and its typed form. */
export interface Callee { file: string; symbol: string; target: number; fn: FunctionIr }

export type { Rule, Signature };
// Every rule, those of a closed gate too.
export const { rules } = { rules: [...RULES] };

/**
 * The rule of an expression that is not a variable, and its signature, which gives the type of the
 * expression. The syntax and the operand types select it. `resultType` is given for a literal and for a field
 * read, because their rules differ only in the result.
 */
export function ruleFor(
  syntax: string | null, operandTypes: readonly Type[], resultType?: Type,
): { rule: Rule; signature: Signature } | undefined {
  const arrays = new Set(operandTypes.filter(isArray));
  if (arrays.size > 1) return undefined;
  const kinds = operandTypes.map((type) => isArray(type) ? arrayOf(elementOf(type)) : type);
  const found = rules.flatMap((rule) => (rule.syntax !== syntax ? [] : rule.signatures
    .filter(({ operands, result }) => operands.length === operandTypes.length &&
      operands.every((type, i) => type === kinds[i]) && (resultType === undefined ? operands.length > 0 : result === resultType))
    .map((signature) => ({ rule, signature }))));
  // Without the result, rules that differ only in it select none.
  return found.length === 1 ? found[0] : undefined;
}

/**
 * The ID of the rule of a statement, a field or a call on a value of this type. The rule has no signature
 * that selects it. The bare ID is that of bigint.
 */
export const ruleOn = (base: string, type: Type): string =>
  (type === 'bigint' ? base : `${base}-${isArray(type) ? 'array' : isTagged(type) ? 'tagged' : type}`);

function typeOfRule(syntax: string | null, operands: Expression[]): Type {
  const types = operands.map((operand) => operand.type);
  const found = ruleFor(syntax, types);
  if (!found) throw new TypeError(`no rule for ${syntax ?? 'conditional'} on ${types.join(' and ')}`);
  return isArray(found.signature.result) ? types[1]! : found.signature.result;
}

// `e` as a value of `to`: a base value is wrapped, and `null` and `undefined` take the type.
function coerce(e: Expression, to: Type): Expression {
  if (to === e.type || to === 'record' || e.type === 'record' || isArray(to) || isArray(e.type)) return e;
  if (!isTagged(to)) return isTagged(e.type) ? { kind: 'narrow', type: to as ValueType, operand: e, span: e.span } : e;
  // A conditional of only `null` and `undefined` has the type at every depth.
  if (e.type === 'nullish') {
    return e.kind === 'conditional'
      ? { ...e, whenTrue: coerce(e.whenTrue, to), whenFalse: coerce(e.whenFalse, to), type: to }
      : { ...e, type: to };
  }
  return { kind: 'wrap', type: to as Nullable, operand: e, span: e.span };
}

// `e` as a value of its base type, where an operator or a condition reads it.
const based = (e: Expression): Expression =>
  (e.type !== 'record' && e.type !== 'nullish' && !isArray(e.type) && isTagged(e.type) ? coerce(e, baseOf(e.type)) : e);

// The one type of the two sides of `===`, `!==` or `? :` on tagged values, `null` or `undefined`.
function joint(a: Expression, b: Expression): Type {
  const base = [a, b].map((side) => baseOf(side.type as ScalarType)).find((found) => found !== 'nullish');
  return base === undefined ? 'nullish' : `${base as ValueType}?`;
}

// The compound assignments whose binary operator has a rule, each with that operator.
const COMPOUND = new Map<SyntaxKind, BinaryOperator>([
  [SyntaxKind.PlusEqualsToken, '+'], [SyntaxKind.MinusEqualsToken, '-'], [SyntaxKind.AsteriskEqualsToken, '*'],
  [SyntaxKind.SlashEqualsToken, '/'], [SyntaxKind.PercentEqualsToken, '%'],
  [SyntaxKind.AsteriskAsteriskEqualsToken, '**'],
  [SyntaxKind.AmpersandAmpersandEqualsToken, '&&'], [SyntaxKind.BarBarEqualsToken, '||'],
  [SyntaxKind.AmpersandEqualsToken, '&'], [SyntaxKind.BarEqualsToken, '|'], [SyntaxKind.CaretEqualsToken, '^'],
  [SyntaxKind.LessThanLessThanEqualsToken, '<<'], [SyntaxKind.GreaterThanGreaterThanEqualsToken, '>>'],
  [SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken, '>>>'],
]);

/** `x++`, `x += e` and the like, which mean `x = x <operator> e` (doc/viper-ts-updates-design.md). */
export interface Update {
  /** As written, for a message. */
  token: string;
  operator: BinaryOperator;
  target: Node;
  /** Null for `++` and `--`, whose right side is one, of the type of the target. */
  right: Node | null;
}

export function updateOf(node: Node): Update | undefined {
  if (node.kind === SyntaxKind.PrefixUnaryExpression || node.kind === SyntaxKind.PostfixUnaryExpression) {
    const { operator, operand } = node as PrefixUnaryExpression | PostfixUnaryExpression;
    if (operator !== SyntaxKind.PlusPlusToken && operator !== SyntaxKind.MinusMinusToken) return undefined;
    const plus = operator === SyntaxKind.PlusPlusToken;
    return { token: plus ? '++' : '--', operator: plus ? '+' : '-', target: operand, right: null };
  }
  if (node.kind !== SyntaxKind.BinaryExpression) return undefined;
  const { left, operatorToken, right } = node as BinaryExpression;
  const operator = COMPOUND.get(operatorToken.kind);
  return operator && { token: `${operator}=`, operator, target: left, right };
}

// What differs between an expression in the body and one in a clause.
interface Names {
  /** Whether this `undefined` is another value than the global one: a parameter or a local. */
  otherUndefined?(name: Identifier): boolean;
  /** Whether this name is not a variable: checkFunction has then taken it for the global of the library. */
  isGlobal(name: Identifier): boolean;
  variable(node: Identifier): Variable;
  span(node: Node): SourcePosition;
  /** The state in which a field is read. */
  state: State;
  /** The modeled fields. */
  fields: readonly Field[];
  /** Only in a clause: the names inside `old`. */
  old?: Names;
  /** Only in the body: what a call becomes. */
  call?(node: CallExpression): Expression;
  /** The value of a name of a module constant. */
  constant?(name: Identifier): Expression | undefined;
  /** Only in a quantifier: its bound names, and those around it. */
  bound?: ReadonlyMap<string, Variable>;
}

/** Which form of a clause a call with this callee is, if one. */
export function quantifierOf(callee: Node): Quantifier | undefined {
  if (callee.kind !== SyntaxKind.Identifier) return undefined;
  const { text } = callee as Identifier;
  return text === 'forall' || text === 'exists' ? text : undefined;
}
export type Quantifier = 'forall' | 'exists';

// The names inside a quantifier, inside `old` too.
function withBound(names: Names, variable: Variable): Names {
  const bound = new Map(names.bound).set(variable.name, variable);
  return {
    ...names,
    bound,
    variable: (name) => bound.get(name.text) ?? names.variable(name),
    constant: (name) => (bound.has(name.text) ? undefined : names.constant?.(name)),
    ...(names.old && { old: withBound(names.old, variable) }),
  };
}

// `forall(i, start, end, condition)` and `exists` of a clause.
function quantified(quantifier: Quantifier, args: readonly Node[], names: Names, span: SourcePosition): Expression {
  const [first, start, end, condition] = args as [Node, Node, Node, Node];
  const variable: Variable = { kind: 'bound', index: names.bound?.size ?? 0, name: identifier(first).text, type: 'number' };
  const range = { variable, start: expression(start, names), end: expression(end, names) };
  const body = expression(condition, withBound(names, variable));
  return body.kind === 'quantifier' && body.quantifier === quantifier
    ? { kind: 'quantifier', type: 'boolean', quantifier, ranges: [range, ...body.ranges], body: body.body, span }
    : { kind: 'quantifier', type: 'boolean', quantifier, ranges: [range], body, span };
}

// A name as the only thing that stands there. Symbols are looked up by position, so `x.b` would pass for `x`.
function identifier(node: Node): Identifier {
  if (node.kind !== SyntaxKind.Identifier) throw new TypeError(`cannot lower ${SyntaxKind[node.kind]} as a name`);
  return node as Identifier;
}

// A loop, not recursion: the source can have any number of parentheses.
function unwrapped(node: Node): Node {
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
  return node;
}

// The literal of a constant, written as a literal of the body is.
function constantValue({ name, type, value, negated }: Constant, span: SourcePosition): Expression {
  const of = type === 'null' || type === 'undefined' ? 'nullish' : type;
  const literal: Expression = { kind: 'literal', type: of, value, constant: name, span };
  return negated ? { kind: 'unary', operator: '-', operand: literal, type: typeOfRule('-', [literal]), span } : literal;
}

// `Math.f`, as `f`, when `Math` is that of the library.
function mathName(node: Node, names: Names): string | undefined {
  if (node.kind !== SyntaxKind.PropertyAccessExpression) return undefined;
  const { expression: object, name } = node as PropertyAccessExpression;
  if (object.kind !== SyntaxKind.Identifier || (object as Identifier).text !== 'Math' || !names.isGlobal(object as Identifier)) return undefined;
  return identifier(name).text;
}

// `Number.<name>` or `Object.<name>`, as `name`, when the global is that of the library.
function memberName(global: 'Number' | 'Object', node: Node, names: Names): string | undefined {
  if (node.kind !== SyntaxKind.PropertyAccessExpression) return undefined;
  const { expression: object, name } = node as PropertyAccessExpression;
  if (object.kind !== SyntaxKind.Identifier || (object as Identifier).text !== global || !names.isGlobal(object as Identifier)) return undefined;
  return identifier(name).text;
}

// A call of `Math.<name>`. `max` and `min` of more than two are folded from the left; of one argument they are
// that argument, and of none the infinity that no number passes.
function mathCall(name: string, args: Expression[], span: SourcePosition): Expression {
  if (name === 'max' || name === 'min') {
    const [first, ...more] = args;
    if (!first) return { kind: 'literal', type: 'number', value: name === 'max' ? -Infinity : Infinity, span };
    return more.reduce<Expression>((left, right) => ({ kind: 'binary', operator: `Math.${name}`, left, right, type: 'number', span }), first);
  }
  const operator = `Math.${name}` as Extract<Expression, { kind: 'unary' }>['operator'];
  return { kind: 'unary', operator, operand: args[0]!, type: typeOfRule(operator, [args[0]!]), span };
}

// `===`, `!==` or `Object.is`: on a tagged side both are values of one tagged type, and else of one base type.
function equality(operator: '===' | '!==' | 'Object.is', left: Expression, right: Expression, span: SourcePosition): Expression {
  if ([left, right].some((side) => isTagged(side.type))) {
    const to = joint(left, right);
    return { kind: 'binary', operator, left: coerce(left, to), right: coerce(right, to), type: 'boolean', span };
  }
  const [a, b] = [based(left), based(right)];
  return { kind: 'binary', operator, left: a, right: b, type: typeOfRule(operator, [a, b]), span };
}

// The record and the field of `a.f`.
function access(node: PropertyAccessExpression, names: Names): Extract<Expression, { kind: 'field' | 'element-field' }> {
  if (node.questionDotToken) throw new TypeError('cannot lower ?.');
  const object = expression(node.expression, names);
  const { text } = identifier(node.name);
  const field = names.fields.find(({ name }) => name === text);
  if (object.type !== 'record' || !field) throw new TypeError(`cannot lower the field ${text} of ${object.kind}`);
  const read = { field: field.name, type: staticType(field.type, field.nullable), state: names.state, span: names.span(node) };
  if (object.kind === 'element') return { ...read, kind: 'element-field', object };
  if (object.kind === 'variable') return { ...read, kind: 'field', object: object.variable };
  throw new TypeError('a field is read through a variable or an element');
}

function expression(node: Node, names: Names): Expression {
  node = unwrapped(node);
  const span = names.span(node);
  const operand = (child: Node) => expression(child, names);
  switch (node.kind) {
    case SyntaxKind.BigIntLiteral: {
      const digits = (node as BigIntLiteral).text.replaceAll('_', '').replace(/n$/, '');
      return { kind: 'literal', type: 'bigint', value: BigInt(digits), span };
    }
    case SyntaxKind.NumericLiteral: {
      // The value is read from the source. The compiler's own reading must give the same bits.
      const file = node.getSourceFile();
      const value = numberLiteralValue(file.text.slice(node.getStart(file), node.end));
      if (numberBits(value) !== numberBits(Number((node as NumericLiteral).text))) {
        throw new TypeError('the compiler reads a number literal as another value');
      }
      return { kind: 'literal', type: 'number', value, span };
    }
    case SyntaxKind.TrueKeyword:
    case SyntaxKind.FalseKeyword:
      return { kind: 'literal', type: 'boolean', value: node.kind === SyntaxKind.TrueKeyword, span };
    case SyntaxKind.StringLiteral: {
      const file = node.getSourceFile();
      const value = stringLiteralValue(file.text.slice(node.getStart(file), node.end));
      return { kind: 'literal', type: 'string', value, span };
    }
    case SyntaxKind.NullKeyword:
      return { kind: 'literal', type: 'nullish', value: null, span };
    case SyntaxKind.Identifier: {
      const constant = names.constant?.(node as Identifier);
      if (constant) return constant;
      if ((node as Identifier).text === 'undefined' && !names.otherUndefined?.(node as Identifier)) {
        return { kind: 'literal', type: 'nullish', value: undefined, span };
      }
      const { text } = node as Identifier;
      if (Object.hasOwn(GLOBAL_NUMBERS, text) && names.isGlobal(node as Identifier)) {
        return { kind: 'literal', type: 'number', value: GLOBAL_NUMBERS[text]!.value, span };
      }
      const variable = names.variable(node as Identifier);
      return { kind: 'variable', type: variable.type, variable, span };
    }
    case SyntaxKind.PropertyAccessExpression: {
      const property = node as PropertyAccessExpression;
      const constant = mathName(node, names);
      // The number that Node has.
      if (constant !== undefined) return { kind: 'literal', type: 'number', value: Math[constant as 'PI'], span };
      if (memberName('Number', node, names) === 'MAX_SAFE_INTEGER') return { kind: 'literal', type: 'number', value: Number.MAX_SAFE_INTEGER, span };
      if (identifier(property.name).text === 'length') {
        // A record with a field of this name is read as any field is.
        const value = unwrapped(property.expression);
        const found = value.kind === SyntaxKind.Identifier
          && !((value as Identifier).text === 'undefined' && !names.otherUndefined?.(value as Identifier))
          && !names.constant?.(value as Identifier)
          && names.variable(value as Identifier).type === 'record' ? undefined : operand(value);
        if (found && isArray(found.type)) return { kind: 'array-length', type: 'number', operand: found, state: names.state, span };
        if (found && found.type !== 'record') return { kind: 'length', type: 'number', operand: based(found), span };
      }
      return access(property, names);
    }
    case SyntaxKind.ElementAccessExpression: {
      const element = node as ElementAccessExpression;
      const array = operand(element.expression);
      if (!isArray(array.type)) break;
      return { kind: 'element', type: elementTypeOf(array.type), array, index: based(operand(element.argumentExpression)), state: names.state, span };
    }
    // Only on an element, which the frontend checks: it changes nothing that is stored.
    case SyntaxKind.NonNullExpression: return operand((node as NonNullExpression).expression);
    case SyntaxKind.PrefixUnaryExpression: {
      const prefix = node as PrefixUnaryExpression;
      const operator = tokenToString(prefix.operator);
      if (operator !== '!' && operator !== '-' && operator !== '~') break;
      const value = based(operand(prefix.operand));
      return { kind: 'unary', operator, operand: value, type: typeOfRule(operator, [value]), span };
    }
    case SyntaxKind.BinaryExpression: {
      const binary = node as BinaryExpression;
      const left = operand(binary.left);
      const right = operand(binary.right);
      // Assignment has no rule, so it is refused here.
      const operator = tokenToString(binary.operatorToken.kind) as Extract<Expression, { kind: 'binary' }>['operator'];
      if (operator === '===' || operator === '!==') return equality(operator, left, right, span);
      const [a, b] = [based(left), based(right)];
      return { kind: 'binary', operator, left: a, right: b, type: typeOfRule(operator, [a, b]), span };
    }
    case SyntaxKind.ConditionalExpression: {
      const conditional = node as ConditionalExpression;
      const parts = [conditional.condition, conditional.whenTrue, conditional.whenFalse].map(operand);
      const [given, whenTrue, whenFalse] = parts as [Expression, Expression, Expression];
      const condition = based(given);
      if ([whenTrue, whenFalse].some((side) => isTagged(side.type))) {
        const to = joint(whenTrue, whenFalse);
        return { kind: 'conditional', condition, whenTrue: coerce(whenTrue, to), whenFalse: coerce(whenFalse, to), type: to, span };
      }
      const type = typeOfRule(null, [condition, whenTrue, whenFalse]);
      return { kind: 'conditional', condition, whenTrue, whenFalse, type, span };
    }
    case SyntaxKind.CallExpression: {
      const { expression: callee, questionDotToken, arguments: args } = node as CallExpression;
      if (memberName('Object', callee, names) === 'is') return equality('Object.is', operand(args[0]!), operand(args[1]!), span);
      const predicate = memberName('Number', callee, names);
      // The operand stays tagged: the predicate is false for `null` and `undefined`.
      if (predicate !== undefined) {
        const operator = `Number.${predicate}` as Extract<Expression, { kind: 'unary' }>['operator'];
        const value = operand(args[0]!);
        return { kind: 'unary', operator, operand: value, type: typeOfRule(operator, [value]), span };
      }
      const math = mathName(callee, names);
      if (math !== undefined) return mathCall(math, [...args].map((argument) => based(operand(argument))), span);
      // In a clause these two are no calls. In the body they are names like any other.
      const form = names.call ? undefined : quantifierOf(callee);
      if (form) return quantified(form, [...args], names, span);
      // In the body `old` is a name like any other.
      if (!names.old) {
        if (!names.call) break;
        return names.call(node as CallExpression);
      }
      if (questionDotToken || identifier(callee).text !== 'old' || args.length !== 1) break;
      // Every field in it is read at entry. A variable means the same in both states.
      return expression(args[0]!, names.old);
    }
  }
  throw new TypeError(`cannot lower ${SyntaxKind[node.kind]}`);
}

// Every identifier, assigned identifier and `{ value }` of the body. Without recursion, as parentheses nest freely.
function scan(body: Node): { identifiers: Identifier[]; assigned: Identifier[]; shorthands: ShorthandPropertyAssignment[] } {
  const identifiers: Identifier[] = [];
  const assigned: Identifier[] = [];
  const shorthands: ShorthandPropertyAssignment[] = [];
  const todo: Node[] = [body];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (node.kind === SyntaxKind.Identifier) identifiers.push(node as Identifier);
    const binary = node as BinaryExpression;
    // An update assigns too: a parameter that is only updated also gets a copy.
    const written = node.kind === SyntaxKind.BinaryExpression && binary.operatorToken.kind === SyntaxKind.EqualsToken
      ? binary.left : updateOf(node)?.target;
    if (written?.kind === SyntaxKind.Identifier) assigned.push(written as Identifier);
    if (node.kind === SyntaxKind.ShorthandPropertyAssignment) shorthands.push(node as ShorthandPropertyAssignment);
    node.forEachChild((child) => { todo.push(child); });
  }
  return { identifiers, assigned, shorthands };
}

/**
 * The target, its contract and its clauses must have passed checkFunction and checkClauses, which
 * also give `signature`. Call inside OpenProject.analyze().
 */
export async function lowerFunction(
  target: Pick<ProjectTarget, 'node' | 'checker' | 'position' | 'span' | 'symbol'>,
  contract: Pick<TargetContract, 'requires' | 'ensures'> &
    Partial<Pick<TargetContract, 'effects' | 'effectSpans' | 'invariants'>>,
  signature: {
    parameters: Parameter[]; returnType: ValueType; fields?: Field[]; returnLiterals?: readonly string[];
    returnNullable?: readonly Nullish[]; localDomains?: ReadonlyMap<number, Declared>; constants?: ReadonlyMap<number, Constant>;
    /** By clause, the constants that it names. */
    clauseConstants?: ReadonlyMap<ContractClause, ReadonlyMap<string, Constant>>;
  },
  parsed: Map<ContractClause, ParsedClause>,
  loops: readonly LoopCheck[] = [],
  callees: ReadonlyMap<CallExpression, Callee> = new Map(),
): Promise<FunctionIr> {
  const { node: fn, checker, position } = target;
  const fields = signature.fields ?? [];
  const parameters: Variable[] = signature.parameters.map((parameter, index) => {
    const variable = { kind: 'parameter' as const, index, name: parameter.name };
    if (parameter.type === 'record') return { ...variable, type: parameter.type, fields: parameter.fields.map(({ name }) => name) };
    if (parameter.type === 'array') {
      const { element, literals, nullable, length } = parameter;
      return { ...variable, type: arrayOf(element, literals, nullable), ...(literals && { literals }),
        ...(nullable && { nullable }), ...(length !== undefined && { length }),
        ...(parameter.element === 'record' && { fields: parameter.fields.map(({ name }) => name) }) };
    }
    const { type, nullable, literals } = parameter;
    return { ...variable, type: staticType(type, nullable), ...(nullable && { nullable }), ...(literals && { literals }) };
  });
  const returnType = staticType(signature.returnType, signature.returnNullable);
  const effects: Effect[] = [];
  const elementEffects: ElementEffect[] = [];
  const elementFieldEffects: (ElementEffect & { field: string })[] = [];
  for (const [n, { root, field, elements, mode }] of (contract.effects ?? []).entries()) {
    const parameter = parameters.findIndex(({ name }) => name === root);
    const span = contract.effectSpans?.[n]?.[field === undefined ? 'root' : 'field'];
    const type = parameters[parameter]?.type;
    const hasField = field !== undefined && parameters[parameter]?.fields?.includes(field);
    const admitted = elements ? field === undefined ? isArray(type) : type === 'record[]' && hasField
      : type === 'record' && hasField;
    if (!span || !admitted) throw new TypeError(`cannot lower effects[${n}] on ${root}.${field ?? 'elements'}`);
    const effect = { id: `effects[${n}]`, parameter, mode, span };
    if (!elements) effects.push({ ...effect, field: field! });
    else if (field === undefined) elementEffects.push(effect);
    else elementFieldEffects.push({ ...effect, field });
  }

  if ((fn as FunctionExpression).asteriskToken || fn.modifiers?.some((modifier) =>
    modifier.kind !== SyntaxKind.ExportKeyword && modifier.kind !== SyntaxKind.DefaultKeyword)) {
    throw new TypeError('cannot lower a function that is more than an exported one');
  }
  if (fn.parameters.some((p) => p.modifiers || p.dotDotDotToken || p.questionToken || p.initializer)) {
    throw new TypeError('cannot lower a parameter that is more than a name and a type');
  }

  // Names are told apart by their symbols, which are asked for in one request.
  const declared = fn.parameters.map((parameter) => identifier(parameter.name));
  const { identifiers, assigned, shorthands } = scan(fn.body!);
  const names = [...declared, ...identifiers];
  const symbols = await checker.getSymbolAtLocation(names);
  const symbolAt = new Map(names.map((name, i) => [name.pos, symbols[i]?.id]));
  const otherUndefined = new Set(names.filter((name, i) => name.text === 'undefined' && !isGlobalUndefined(symbols[i]))
    .map(({ pos }) => pos));
  const symbolOf = (name: Identifier) => {
    const id = symbolAt.get(name.pos);
    if (id === undefined) throw new TypeError(`no symbol for ${name.text}`);
    return id;
  };

  // The symbol of `value` in `{ value }` is the property. The variable behind it is asked for by itself, and is
  // never looked up by its text.
  const behind = new Map<number, number | undefined>();
  for (const node of shorthands) behind.set(node.pos, (await checker.getShorthandAssignmentValueSymbol(node))?.id);

  // The variable that each symbol means in the body.
  const variables = new Map(parameters.map((variable, i) => [symbolOf(declared[i]!), variable]));
  const changed = new Set(assigned.map(symbolOf));
  const locals: Variable[] = [];
  const body: Statement[] = [];
  for (const [i, parameter] of parameters.entries()) {
    const symbol = symbolOf(declared[i]!);
    if (!changed.has(symbol)) continue;
    const copy: Variable = { ...parameter, kind: 'copy' };
    const span = position(fn.parameters[i]!);
    variables.set(symbol, copy);
    locals.push(copy);
    body.push({ kind: 'assign', variable: copy, value: { kind: 'variable', type: copy.type, variable: parameter, span }, span });
  }

  // The front end has judged by the position whether the name is that of a constant.
  const constantAt = (name: Identifier): Expression | undefined => {
    const found = signature.constants?.get(name.pos);
    return found && constantValue(found, position(name));
  };

  const namedIn = (clause: ContractClause, name: string): Expression | undefined => {
    const found = signature.clauseConstants?.get(clause)?.get(name);
    return found && constantValue(found, clause.span);
  };

  const meant = (symbol: ReturnType<typeof symbolOf>, name: string) => {
    const variable = variables.get(symbol);
    if (!variable) throw new TypeError(`${name} is not a variable of the function`);
    return variable;
  };
  const inBody: Names = {
    span: position,
    state: 'current',
    fields,
    variable: (name) => meant(symbolOf(name), name.text),
    constant: (name) => constantAt(name),
    otherUndefined: ({ pos }) => otherUndefined.has(pos),
    isGlobal: (name) => !variables.has(symbolOf(name)),
    call,
  };

  // A node is known by its place: the caller of lowerFunction found it in another walk of the tree.
  const place = (node: Node) => `${node.pos}:${node.end}`;

  // The callees, numbered in the order of their first call in the source.
  const called: Callee[] = [];
  const calls = new Map<string, number>();
  for (const [node, callee] of [...callees].sort(([a], [b]) => a.pos - b.pos)) {
    let index = called.findIndex(({ file, symbol }) => file === callee.file && symbol === callee.symbol);
    if (index < 0) index = called.push(callee) - 1;
    calls.set(place(node), index);
  }
  const lowered = new Set<string>();

  function call(node: CallExpression): Expression {
    const index = calls.get(place(node));
    if (index === undefined) throw new TypeError('cannot lower a call without its callee');
    if (node.questionDotToken) throw new TypeError('cannot lower ?.');
    lowered.add(place(node));
    const { symbol, fn: callee } = called[index]!;
    const args = [...node.arguments].map((argument) => expression(argument, inBody));
    if (args.length !== callee.parameters.length) throw new TypeError(`cannot lower ${args.length} arguments for ${symbol}`);
    for (const [i, given] of args.entries()) {
      const { name, type } = callee.parameters[i]!;
      const argument = (args[i] = coerce(given, type));
      // A record and an array are passed by their names: the effects of the callee are checked on a variable.
      if (argument.type !== type || ((type === 'record' || isArray(type)) && argument.kind !== 'variable')) {
        throw new TypeError(`cannot lower the argument ${name} of ${symbol}`);
      }
    }
    // The program of the caller has the fields that a callee may touch, with the same types.
    for (const { field } of callee.effects) {
      const type = callee.fields.find(({ name }) => name === field)?.type;
      if (type === undefined || fields.find(({ name }) => name === field)?.type !== type) {
        throw new TypeError(`cannot lower a call of ${symbol}, which has an effect on ${field}`);
      }
    }
    return { kind: 'call', callee: index, arguments: args, type: callee.returnType, span: position(node) };
  }

  // The variables in scope, by name, for the clauses of the invariants.
  interface Visible { parent?: Visible; names: Map<string, Variable> }
  let visible: Visible = {
    names: new Map(parameters.map((parameter, i) => [parameter.name, variables.get(symbolOf(declared[i]!))!])),
  };
  const named = (text: string, scope: Visible | undefined = visible): Variable | undefined =>
    scope && (scope.names.get(text) ?? named(text, scope.parent));
  function scoped<T>(run: () => T): T {
    visible = { parent: visible, names: new Map() };
    const result = run();
    visible = visible.parent!;
    return result;
  }
  const checks = new Map(loops.map((check) => [place(check.node), check]));
  let loopCount = 0;

  // The whole value of a variable: only here an object literal stands for a new object.
  function assignedValue(node: Node, wanted?: Type): Expression {
    const literal = arrayLiteralOf(node);
    if (literal) return arrayLiteral(literal, wanted);
    const inner = unwrapped(node);
    if (inner.kind !== SyntaxKind.ObjectLiteralExpression) return expression(node, inBody);
    const names = new Set<string>();
    const values = [...(inner as ObjectLiteralExpression).properties].map((member) => {
      let name: string;
      let value: Expression;
      if (member.kind === SyntaxKind.PropertyAssignment) {
        const { name: key, initializer, modifiers, postfixToken } = member as PropertyAssignment;
        if (modifiers || postfixToken) throw new TypeError('cannot lower a field that is more than a name and a value');
        name = identifier(key).text;
        value = expression(initializer, inBody);
      } else if (member.kind === SyntaxKind.ShorthandPropertyAssignment) {
        const { name: key, modifiers, postfixToken, objectAssignmentInitializer } = member as ShorthandPropertyAssignment;
        if (modifiers || postfixToken || objectAssignmentInitializer) throw new TypeError('cannot lower this shorthand field');
        name = identifier(key).text;
        const constant = constantAt(identifier(key));
        if (constant) value = constant;
        else {
          const symbol = behind.get(member.pos);
          if (symbol === undefined) throw new TypeError(`no symbol for the value of ${name}`);
          // As for the plain name: what is no variable of the function is the value of the library.
          if (Object.hasOwn(GLOBAL_NUMBERS, name) && !variables.has(symbol)) {
            value = { kind: 'literal', type: 'number', value: GLOBAL_NUMBERS[name]!.value, span: position(key) };
          } else {
            const variable = meant(symbol, name);
            value = { kind: 'variable', type: variable.type, variable, span: position(key) };
          }
        }
      } else throw new TypeError(`cannot lower ${SyntaxKind[member.kind]} in a literal`);
      const field = fields.find((found) => found.name === name);
      const type = field && staticType(field.type, field.nullable);
      if (type !== undefined) value = coerce(value, type);
      if (name === '__proto__' || names.has(name) || type !== value.type) throw new TypeError(`cannot lower the field ${name}`);
      names.add(name);
      return { name, value };
    });
    return { kind: 'allocate', type: 'record', fields: values, span: position(inner) };
  }
  let next = parameters.length;

  // The values of a literal as the element type of its variable, or as the type of the first one.
  function arrayLiteral(node: ArrayLiteralExpression, wanted: Type | undefined): Expression {
    const values = [...node.elements].map((member) => expression(member, inBody));
    const element = wanted && isArray(wanted) ? elementTypeOf(wanted) : values[0] && based(values[0]).type as ValueType;
    if (element === undefined) throw new TypeError('cannot lower an array literal without a type');
    const elements = values.map((value) => coerce(value, element));
    if (elements.some((value) => value.type !== element)) throw new TypeError('cannot lower an array literal of two types');
    return { kind: 'array-literal', type: wanted && isArray(wanted) ? wanted : arrayOf(element === 'record' ? element : baseOf(element) as ValueType), elements, span: position(node) };
  }

  function list(statements: Iterable<SyntaxStatement>, out: Statement[]): Statement[] {
    for (const statement of statements) lowerStatement(statement, out);
    return out;
  }
  // A branch of an `if` or the body of a loop, with or without braces.
  const branch = (node: SyntaxStatement | undefined): Statement[] =>
    !node ? [] : scoped(() => list(node.kind === SyntaxKind.Block ? (node as Block).statements : [node], []));

  function declare(declarationList: VariableDeclarationList, out: Statement[]): void {
    const kind = declarationList.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using);
    if (kind !== NodeFlags.Let && kind !== NodeFlags.Const) throw new TypeError('cannot lower a declaration but let and const');
    for (const declaration of declarationList.declarations) {
      const name = identifier(declaration.name);
      const declared = signature.localDomains?.get(name.pos);
      const value = assignedValue(declaration.initializer!, declared?.type);
      const { literals, nullable, recordFields } = declared ?? {};
      const type = declared?.type ?? value.type;
      const variable: Variable = {
        kind: 'local', index: next++, name: name.text, type, ...(literals && { literals }), ...(nullable && { nullable }),
        ...(recordFields && { fields: recordFields.filter((name) => fields.some((field) => field.name === name)) }),
      };
      variables.set(symbolOf(name), variable);
      visible.names.set(name.text, variable);
      locals.push(variable);
      out.push({ kind: 'assign', variable, value: coerce(value, type), span: position(declaration) });
    }
  }

  // An update is lowered as `x = x <operator> e`, so nothing behind this function knows the short form. The
  // old value stands on the left, so it is read before `e`, as JavaScript does it.
  // `span` is that of the assignment. The value and its one stand at the operation, `node`.
  function update({ operator, target, right }: Update, node: Node, span: SourcePosition, out: Statement[]): void {
    const unasserted = target.kind === SyntaxKind.NonNullExpression ? (target as NonNullExpression).expression : target;
    if (target.kind !== SyntaxKind.Identifier && target.kind !== SyntaxKind.PropertyAccessExpression &&
      unasserted.kind !== SyntaxKind.ElementAccessExpression) {
      throw new TypeError(`cannot lower an update of ${SyntaxKind[target.kind]}`);
    }
    const left = expression(unasserted, inBody);
    const at = position(node);
    let other: Expression;
    if (right) other = expression(right, inBody);
    else if (based(left).type === 'bigint') other = { kind: 'literal', type: 'bigint', value: 1n, span: at };
    else if (based(left).type === 'number') other = { kind: 'literal', type: 'number', value: 1, span: at };
    else throw new TypeError(`cannot lower an update of a ${left.type} by one`);
    const [a, b] = [based(left), based(other)];
    const operation: Expression = { kind: 'binary', operator, left: a, right: b, type: typeOfRule(operator, [a, b]), span: at };
    const value = coerce(operation, left.type);
    if (value.type !== left.type) throw new TypeError(`cannot lower a ${value.type} in a ${left.type}`);
    if (left.kind === 'field') {
      out.push({ kind: 'write', object: left.object, field: left.field, value, span, targetSpan: left.span });
    } else if (left.kind === 'element-field') {
      out.push({ kind: 'write-element-field', object: left.object, field: left.field, value, span, targetSpan: left.span });
    } else if (left.kind === 'element') {
      out.push({ kind: 'write-element', array: left.array, index: left.index, value, update: true, span, targetSpan: left.span });
    } else if (left.kind === 'variable') out.push({ kind: 'assign', variable: left.variable, value, span });
  }

  // `x = e`, `a.f = e` or an update: a statement, the `init` of a `for` or its update.
  function assign(node: Node, span: SourcePosition, out: Statement[]): void {
    const short = updateOf(node);
    if (short) return update(short, node, span, out);
    const assignment = node as BinaryExpression;
    if (assignment.kind !== SyntaxKind.BinaryExpression || assignment.operatorToken.kind !== SyntaxKind.EqualsToken) {
      throw new TypeError(`cannot lower ${SyntaxKind[node.kind]} as an assignment`);
    }
    if (assignment.left.kind === SyntaxKind.PropertyAccessExpression) {
      const left = access(assignment.left as PropertyAccessExpression, inBody);
      const value = coerce(expression(assignment.right, inBody), left.type);
      if (value.type !== left.type) throw new TypeError(`cannot lower a ${value.type} in the field ${left.field}`);
      const write = { field: left.field, value, span, targetSpan: left.span };
      if (left.kind === 'field') out.push({ ...write, kind: 'write', object: left.object });
      else out.push({ ...write, kind: 'write-element-field', object: left.object });
      return;
    }
    if (assignment.left.kind === SyntaxKind.ElementAccessExpression) {
      const left = expression(assignment.left, inBody);
      if (left.kind !== 'element') throw new TypeError('cannot lower a write of what is no element');
      const value = coerce(expression(assignment.right, inBody), left.type);
      if (value.type !== left.type) throw new TypeError(`cannot lower a ${value.type} in an element of ${left.type}`);
      out.push({ kind: 'write-element', array: left.array, index: left.index, value, span, targetSpan: left.span });
      return;
    }
    const variable = inBody.variable(identifier(assignment.left));
    out.push({ kind: 'assign', variable, value: coerce(assignedValue(assignment.right, variable.type), variable.type), span });
  }

  // The variables of a literal union that the body can assign.
  function literalScope(check: LoopCheck): Variable[] {
    return check.scope.flatMap(({ name, type, assigned, hidden }) => {
      if (typeof type !== 'string' || isArray(type) || !assigned) return [];
      const variable = hidden ? variables.get(symbolOf(hidden)) : named(name);
      return variable?.literals || variable?.nullable ? [variable] : [];
    }).sort((a, b) => a.index - b.index);
  }

  // The record variables that the body can assign or has made, with the modeled fields that their types declare.
  function recordScope(check: LoopCheck): Variable[] {
    return check.scope.flatMap(({ name, type, parameter, assigned, hidden }) => {
      if (typeof type === 'string' || 'element' in type || (parameter && !assigned)) return [];
      const variable = hidden ? variables.get(symbolOf(hidden)) : named(name);
      if (variable?.type !== 'record') throw new TypeError(`${name} is not a record variable at the loop`);
      variable.fields = fields.filter((field) => type.members.get(field.name)?.kind === 'value').map((field) => field.name);
      return [variable];
    }).sort((a, b) => a.index - b.index);
  }

  // A name in a clause means the present value, also of an assigned parameter; inside `old` it means the parameter.
  function invariantsOf(check: LoopCheck): Clause[] {
    const { startByte, endByte } = check.span;
    const entry = contract.invariants?.find(({ loop }) => loop.startByte === startByte && loop.endByte === endByte);
    if (!entry) throw new TypeError(`no invariant for the loop at byte ${startByte}`);
    const inScope = new Set(check.scope.flatMap(({ name, hidden }) => hidden ? [] : [name]));
    return entry.clauses.map((clause) => {
      const current: Names = {
        span: () => clause.span,
        constant: ({ text }) => (inScope.has(text) ? undefined : namedIn(clause, text)),
        state: 'current',
        fields,
        otherUndefined: () => inScope.has('undefined'),
        isGlobal: (name) => !inScope.has(name.text),
        variable({ text }) {
          const variable = inScope.has(text) ? named(text) : undefined;
          if (!variable) throw new TypeError(`${text} is not allowed in ${clause.id}`);
          return variable;
        },
      };
      const old: Names = {
        ...current,
        state: 'entry',
        variable(node) {
          // A local has a higher index than every parameter.
          const parameter = parameters[current.variable(node).index];
          if (!parameter) throw new TypeError(`old(${node.text}) is not allowed in ${clause.id}`);
          return parameter;
        },
      };
      return clauseOf(clause, { ...current, old });
    });
  }

  function loop(node: SyntaxStatement, out: Statement[]): void {
    const check = checks.get(place(node));
    if (!check) throw new TypeError('cannot lower a loop that was not checked');
    checks.delete(place(node));
    const form = node.kind === SyntaxKind.WhileStatement ? 'while' : 'for';
    const index = loopCount++;
    scoped(() => {
      let test: Node;
      let body: SyntaxStatement;
      let incrementor: Node | undefined;
      if (form === 'while') ({ expression: test, statement: body } = node as WhileStatement);
      else {
        const header = node as ForStatement;
        if (!header.condition) throw new TypeError('cannot lower a for without a condition');
        const { initializer } = header;
        if (initializer?.kind === SyntaxKind.VariableDeclarationList) declare(initializer as VariableDeclarationList, out);
        else if (initializer) assign(unwrapped(initializer), position(unwrapped(initializer)), out);
        ({ condition: test, statement: body, incrementor } = header as ForStatement & { condition: Node });
      }
      const condition = based(expression(test, inBody));
      if (condition.type !== 'boolean') throw new TypeError('the condition of a loop is not a boolean');
      const invariants = invariantsOf(check);
      const scope = recordScope(check);
      const literal = literalScope(check);
      const statements = branch(body);
      const update: Statement[] = [];
      if (incrementor) assign(unwrapped(incrementor), position(unwrapped(incrementor)), update);
      out.push({
        kind: 'loop', index, form, test: [], condition, body: statements, update, invariants, scope,
        ...(literal.length > 0 && { literal }),
        span: position(node),
      });
    });
  }

  function returns(value: Expression_, out: Statement[], span: SourcePosition): void {
    out.push({ kind: 'return', value: coerce(expression(value, inBody), returnType), span });
  }

  function lowerStatement(node: SyntaxStatement, out: Statement[]): void {
    const span = () => position(node);
    switch (node.kind) {
      case SyntaxKind.VariableStatement: {
        const { modifiers, declarationList } = node as VariableStatement;
        if (modifiers) break;
        declare(declarationList, out);
        return;
      }
      case SyntaxKind.Block:
        scoped(() => list((node as Block).statements, out));
        return;
      case SyntaxKind.IfStatement: {
        const { expression: test, thenStatement, elseStatement } = node as IfStatement;
        const condition = based(expression(test, inBody));
        out.push({ kind: 'if', condition, thenBody: branch(thenStatement), elseBody: branch(elseStatement), span: span() });
        return;
      }
      case SyntaxKind.WhileStatement:
      case SyntaxKind.ForStatement:
        loop(node, out);
        return;
      case SyntaxKind.ReturnStatement:
        returns((node as ReturnStatement).expression!, out, span());
        return;
      case SyntaxKind.ExpressionStatement: {
        const { expression: written } = node as ExpressionStatement;
        const inner = unwrapped(written);
        // A call whose value is dropped.
        if (inner.kind === SyntaxKind.CallExpression) {
          const value = expression(inner, inBody);
          out.push({ kind: 'evaluate', value, span: span() });
          return;
        }
        assign(written, span(), out);
        return;
      }
    }
    throw new TypeError(`cannot lower ${SyntaxKind[node.kind]}`);
  }

  if (fn.body!.kind === SyntaxKind.Block) list((fn.body as Block).statements, body);
  // The expression body of an arrow function, as its `return`.
  else returns(fn.body as Expression_, body, position(fn.body!));

  // Nothing that was checked is left out.
  if (checks.size > 0 || (contract.invariants?.length ?? 0) !== loopCount) {
    throw new TypeError('the loops and the invariants of the target do not fit');
  }
  if (lowered.size !== callees.size) throw new TypeError('a call of the target was not lowered');

  const result: Variable = { kind: 'result', index: -1, name: 'result', type: returnType };
  function clauseOf(clause: ContractClause, names: Names): Clause {
    const found = parsed.get(clause);
    if (!found || 'problem' in found) throw new TypeError(`${clause.id} was not parsed`);
    const lowered = expression(found.expression, names);
    if (lowered.type !== 'boolean') throw new TypeError(`${clause.id} is not a boolean`);
    return { id: clause.id, expression: lowered, span: clause.span };
  }
  const clauses = (list: ContractClause[], ensures: boolean): Clause[] => list.map((clause) => {
    const inClause = (allowResult: boolean): Names => ({
      span: () => clause.span,
      // `result` and `old` never name a constant, and a parameter wins.
      constant: ({ text }) => (parameters.some((p) => p.name === text) ? undefined : namedIn(clause, text)),
      state: 'current',
      fields,
      otherUndefined: () => parameters.some((parameter) => parameter.name === 'undefined'),
      isGlobal: (name) => !parameters.some((parameter) => parameter.name === name.text),
      variable({ text }) {
        const variable = text === 'result' && allowResult ? result : parameters.find((p) => p.name === text);
        if (!variable) throw new TypeError(`${text} is not allowed in ${clause.id}`);
        return variable;
      },
    });
    return clauseOf(clause, { ...inClause(ensures), old: ensures ? { ...inClause(false), state: 'entry' } : undefined });
  });

  return {
    name: target.symbol,
    span: target.span,
    parameters,
    locals,
    returnType,
    ...(signature.returnNullable && { returnNullable: signature.returnNullable }),
    ...(signature.returnLiterals && { returnLiterals: signature.returnLiterals }),
    requires: clauses(contract.requires, false),
    ensures: clauses(contract.ensures, true),
    fields: fields.map(({ name, type, literals, nullable }) => ({ name, type, ...(literals && { literals }), ...(nullable && { nullable }) })),
    effects,
    ...(elementEffects.length > 0 && { elementEffects }),
    ...(elementFieldEffects.length > 0 && { elementFieldEffects }),
    callees: called,
    body,
  };
}
