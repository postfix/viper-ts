// The list of allowed syntax. A node passes only when a case below names its kind and every
// one of its children; anything else is rejected.
import { dirname, relative } from 'node:path';
import { SymbolFlags, type Checker, type Symbol } from 'typescript/async';
import {
  NodeFlags, SyntaxKind, type BinaryExpression, type Block, type CallExpression, type ConditionalExpression, type ExpressionStatement,
  type FunctionDeclaration, type Identifier, type IfStatement, type Node, type ParenthesizedExpression, type ParenthesizedTypeNode,
  type PrefixUnaryExpression, type ReturnStatement, type SourceFile, type Statement, type TypeAliasDeclaration, type TypeNode, type TypeReferenceNode, type VariableStatement,
} from 'typescript/ast';
import { ruleFor, rules } from '../lower/lower.ts';
import type { ValueType } from '../values.ts';
import { numberLiteralProblem } from './number-literal.ts';
import type { ProjectTarget } from './project.ts';

export type { ValueType };
export type ReasonCode = 'UNSUPPORTED_SYNTAX' | 'UNSUPPORTED_TYPE' | 'MISSING_RETURN';
export interface Rejection {
  reasonCode: ReasonCode;
  message: string;
  /** UTF-16 offsets in the source file; null when the cause is in the contract. */
  range: { start: number; end: number } | null;
}
export interface Parameter { name: string; type: ValueType }
export interface FunctionCheck {
  reasonCode: ReasonCode | null;
  rejections: Rejection[];
  /** IDs of the rules that the function body uses, sorted. */
  rules: string[];
  parameters: Parameter[];
  returnType: ValueType | null;
  /** Where the function first uses each rule, by its ID, and each type of its signature: what a closed capability points at. */
  places: ReadonlyMap<string, { start: number; end: number }>;
}

// Design limit "Nesting of expressions and statements": operators, conditional expressions, blocks and `if`s.
const MAX_DEPTH = 200;
// Design limit "Length of a target function", checked before anything in it is read.
const MAX_FUNCTION_LENGTH = 262_144;
// Design "Types": how many type aliases in a row are followed.
const MAX_ALIASES = 100;
// Design limit "Rejections listed for one target": a receipt could not hold hundreds of thousands.
const MAX_REJECTIONS = 100;

/** The first rejections, and `last` to say how many more there are. */
export function listed<T>(all: T[], last: (more: number) => T): T[] {
  return all.length > MAX_REJECTIONS ? [...all.slice(0, MAX_REJECTIONS), last(all.length - MAX_REJECTIONS)] : all;
}
// Design limit "Length of a bigint literal", in UTF-16 units of the source text.
const MAX_LITERAL_LENGTH = 10_000;

const OPERATORS = new Map<SyntaxKind, string>([
  [SyntaxKind.ExclamationToken, '!'], [SyntaxKind.MinusToken, '-'], [SyntaxKind.PlusToken, '+'],
  [SyntaxKind.AsteriskToken, '*'], [SyntaxKind.SlashToken, '/'], [SyntaxKind.PercentToken, '%'],
  [SyntaxKind.LessThanToken, '<'], [SyntaxKind.LessThanEqualsToken, '<='],
  [SyntaxKind.GreaterThanToken, '>'], [SyntaxKind.GreaterThanEqualsToken, '>='],
  [SyntaxKind.EqualsEqualsEqualsToken, '==='], [SyntaxKind.ExclamationEqualsEqualsToken, '!=='],
  [SyntaxKind.AmpersandAmpersandToken, '&&'], [SyntaxKind.BarBarToken, '||'],
]);

type Reject = (node: Node, message: string) => void;

/** What the check of an expression needs; function bodies and contract clauses share that check. */
export interface ExpressionContext {
  /** Not on the list of allowed syntax. */
  reject: Reject;
  rejectType: Reject;
  /** Gets the ID of each rule used, with the node that uses it. A set of the IDs is enough for that. */
  used: { add(rule: string, node: Node): unknown };
  identifier(node: Identifier): ValueType | undefined;
  /** See numberLiteralProblem. */
  printsSeparatedLiterals: boolean;
  /** Only a clause accepts a call: `old`. */
  call?(node: CallExpression, depth: number): ValueType | undefined;
}

interface Variable {
  kind: 'parameter' | 'const' | 'let';
  /** Undefined when it was rejected, which silences the checks of its uses. */
  type?: ValueType | undefined;
  /** False until the end of its declaration. */
  declared: boolean;
}

// One per statement list. A function body shares its scope with the parameters.
interface Scope { parent?: Scope; variables: Map<string, Variable> }

interface Walk extends Pick<ExpressionContext, 'reject' | 'rejectType' | 'used' | 'printsSeparatedLiterals'> {
  rejectName: Reject;
  /** The written type, or undefined after rejecting it. */
  typeOf: (node: TypeNode) => Promise<ValueType | undefined>;
  returnType?: ValueType | undefined;
}

function lookup(scope: Scope | undefined, name: string): Variable | undefined {
  return scope && (scope.variables.get(name) ?? lookup(scope.parent, name));
}

// The variable that an identifier means at this point of the text.
function resolve(walk: Walk, node: Identifier, scope: Scope): Variable | undefined {
  const variable = lookup(scope, node.text);
  if (!variable) walk.rejectName(node, `${node.text} is not a parameter or local variable`);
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

// The type of an accepted expression. Undefined means that it, or a part of it, was rejected.
export function checkExpression(context: ExpressionContext, node: Node, depth: number): ValueType | undefined {
  while (node.kind === SyntaxKind.ParenthesizedExpression) {
    const inner = (node as ParenthesizedExpression).expression;
    only(context, node, [inner]);
    node = inner;
  }
  // `syntax` is null for a conditional expression.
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
    const types = operands.map((operand) => checkExpression(context, operand, depth + 1));
    if (types.includes(undefined)) return undefined;
    const found = ruleFor(syntax, types as ValueType[]);
    if (!found) {
      context.rejectType(node, `${first.id} does not accept ${types.join(' and ')}`);
      return undefined;
    }
    context.used.add(found.rule.id, node);
    return found.signature.result;
  };
  const literal = (type: ValueType) => {
    context.used.add(ruleFor(null, [], type)!.rule.id, node);
    return type;
  };
  switch (node.kind) {
    case SyntaxKind.BigIntLiteral:
      // Judged from the positions alone, so that the text of a long literal is never converted.
      if (node.end - node.getStart(node.getSourceFile()) > MAX_LITERAL_LENGTH) {
        context.reject(node, `a bigint literal longer than ${MAX_LITERAL_LENGTH} UTF-16 units`);
      }
      return literal('bigint');
    case SyntaxKind.TrueKeyword:
    case SyntaxKind.FalseKeyword:
      return literal('boolean');
    case SyntaxKind.Identifier:
      return context.identifier(node as Identifier);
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
    case SyntaxKind.CallExpression:
      if (context.call) return context.call(node as CallExpression, depth);
  }
  // A function has no calls.
  context.reject(node, `${SyntaxKind[node.kind]} is not supported`);
  return undefined;
}

// An expression in a function body, where names are the parameters and local variables.
function typeOf(walk: Walk, node: Node, scope: Scope, depth: number): ValueType | undefined {
  const identifier = (name: Identifier) => resolve(walk, name, scope)?.type;
  const { reject, rejectType, used, printsSeparatedLiterals } = walk;
  return checkExpression({ reject, rejectType, used, identifier, printsSeparatedLiterals }, node, depth);
}

function checkValue(walk: Walk, node: Node, scope: Scope, depth: number, expected: ValueType | undefined): void {
  const type = typeOf(walk, node, scope, depth);
  if (type && expected && type !== expected) walk.rejectType(node, `expected ${expected}, not ${type}`);
}

async function checkDeclarations(walk: Walk, node: VariableStatement, scope: Scope, depth: number): Promise<void> {
  const list = node.declarationList;
  only(walk, node, [list]);
  // `var` has none of these flags, and `await using` has two of them.
  const kind = list.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using);
  if (kind !== NodeFlags.Let && kind !== NodeFlags.Const) return walk.reject(node, 'only const and let are supported');
  walk.used.add('declare', node);
  only(walk, list, list.declarations);
  for (const declaration of list.declarations) {
    const { name, type, initializer } = declaration;
    only(walk, declaration, [name, type, initializer]);
    const written = type && await walk.typeOf(type);
    let value: ValueType | undefined;
    if (initializer) value = typeOf(walk, initializer, scope, depth);
    else walk.reject(declaration, 'a variable needs an initial value');
    if (written && value && written !== value) walk.rejectType(declaration, `expected ${written}, not ${value}`);
    if (name.kind !== SyntaxKind.Identifier) continue;
    const variable = scope.variables.get((name as Identifier).text)!;
    variable.declared = true;
    variable.type = type ? written : value;
  }
}

function declare(walk: Walk, name: Node, scope: Scope, kind: Variable['kind']): void {
  if (name.kind !== SyntaxKind.Identifier) return walk.reject(name, 'destructuring is not supported');
  const { text } = name as Identifier;
  if (text === 'arguments' || text === 'this' || text === 'await') walk.reject(name, `the name ${text} is not supported`);
  if (scope.variables.has(text)) walk.reject(name, `${text} is declared twice`);
  else scope.variables.set(text, { kind, declared: kind === 'parameter' });
}

async function checkList(walk: Walk, statements: Iterable<Statement>, scope: Scope, depth: number): Promise<void> {
  // A `const` or `let` hides an outer name from the start of its list, not only from its declaration.
  for (const statement of statements) {
    if (statement.kind !== SyntaxKind.VariableStatement) continue;
    const list = (statement as VariableStatement).declarationList;
    for (const { name } of list.declarations) declare(walk, name, scope, list.flags & NodeFlags.Const ? 'const' : 'let');
  }
  for (const statement of statements) {
    if (statement.kind === SyntaxKind.VariableStatement) await checkDeclarations(walk, statement as VariableStatement, scope, depth);
    else await checkStatement(walk, statement, scope, depth);
  }
}

// A branch of an `if` and its braces are one level.
function branchStatements(branch: Statement): Iterable<Statement> {
  return branch.kind === SyntaxKind.Block ? (branch as Block).statements : [branch];
}

// `depth` counts the blocks and `if`s around the statement.
function tooDeep(node: Statement, depth: number): boolean {
  return depth >= MAX_DEPTH && (node.kind === SyntaxKind.Block || node.kind === SyntaxKind.IfStatement);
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
    case SyntaxKind.ReturnStatement: {
      const { expression } = node as ReturnStatement;
      only(walk, node, [expression]);
      walk.used.add('return', node);
      if (!expression) return walk.reject(node, 'return needs a value');
      return checkValue(walk, expression, scope, depth, walk.returnType);
    }
    case SyntaxKind.ExpressionStatement: {
      // The only expression statement is an assignment to a variable.
      const { expression } = node as ExpressionStatement;
      only(walk, node, [expression]);
      const { left, operatorToken, right } = expression as BinaryExpression;
      if (expression.kind !== SyntaxKind.BinaryExpression || operatorToken.kind !== SyntaxKind.EqualsToken ||
        left.kind !== SyntaxKind.Identifier) {
        return walk.reject(node, 'the only supported expression statement assigns to a variable');
      }
      only(walk, expression, [left, operatorToken, right]);
      walk.used.add('assign', node);
      const variable = resolve(walk, left as Identifier, scope);
      if (variable?.kind === 'const') walk.rejectName(left, 'a const cannot be assigned');
      checkValue(walk, right, scope, depth, variable?.type);
      return;
    }
    default:
      walk.reject(node, `${SyntaxKind[node.kind]} is not supported here`);
  }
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

/**
 * Where a written type ends, and the number of aliases it goes through: at an accepted type, or at an alias
 * whose file must not be asked for.
 */
type Written = ({ type: ValueType } | { unreadable: string }) & { aliases: number };
/**
 * The answer for each name followed in one function, so that no chain is followed twice. The key is
 * the symbol object, which the client keeps while the project is open: it promises no id that is
 * unique over files.
 */
type Known = Map<Symbol, Written | undefined>;

// Read from the syntax and the symbols only: asked for a type, the compiler's client would convert the
// text of a literal type on the main thread.
async function writtenType(
  node: TypeNode, checker: Checker, known: Known, readable: ProjectTarget['readable'],
): Promise<Written | undefined> {
  // The names passed on the way, each of which gets the answer.
  const passed: Symbol[] = [];
  let end: Written | undefined;
  for (;;) {
    while (node.kind === SyntaxKind.ParenthesizedType) node = (node as ParenthesizedTypeNode).type;
    if (node.kind === SyntaxKind.BigIntKeyword) end = { type: 'bigint', aliases: 0 };
    if (node.kind === SyntaxKind.BooleanKeyword) end = { type: 'boolean', aliases: 0 };
    if (node.kind === SyntaxKind.NumberKeyword) end = { type: 'number', aliases: 0 };
    // Otherwise only the plain name of an alias.
    if (node.kind !== SyntaxKind.TypeReference) break;
    const { typeName, typeArguments } = node as TypeReferenceNode;
    if (typeArguments || typeName.kind !== SyntaxKind.Identifier) break;
    let symbol = await checker.getSymbolAtLocation(typeName);
    if (!symbol) break;
    if (known.has(symbol)) {
      end = known.get(symbol);
      break;
    }
    if (passed.length >= MAX_ALIASES) {
      // Too long from the first name. The names behind it may still be short enough.
      known.set(passed[0]!, undefined);
      return undefined;
    }
    passed.push(symbol);
    if (symbol.flags & SymbolFlags.Alias) {
      // An import. Its own name must not be merged with anything either.
      if (symbol.declarations?.length !== 1) break;
      symbol = await checker.getAliasedSymbol(symbol);
    }
    if (symbol?.declarations?.length !== 1) break;
    // The declaration's file is asked for, and a long number at its start would crash the compiler.
    const { path } = symbol.declarations[0]!;
    if (!readable(path)) {
      end = { unreadable: path, aliases: 0 };
      break;
    }
    const declaration = await symbol.declarations[0]!.resolve();
    if (declaration?.kind !== SyntaxKind.TypeAliasDeclaration) break;
    const alias = declaration as TypeAliasDeclaration;
    if (alias.typeParameters) break;
    node = alias.type;
  }
  const aliases = passed.length + (end?.aliases ?? 0);
  passed.forEach((name, i) => known.set(name, end && { ...end, aliases: aliases - i }));
  return end && aliases <= MAX_ALIASES ? { ...end, aliases } : undefined;
}

export async function checkFunction(
  file: SourceFile, fn: FunctionDeclaration, checker: Checker, contract: { effects: unknown[]; invariants: unknown[] },
  { readable, printsSeparatedLiterals }: Pick<ProjectTarget, 'readable' | 'printsSeparatedLiterals'>,
): Promise<FunctionCheck> {
  // `check` is the position in the design's order of checks: the first that fails gives the reason.
  const found: (Rejection & { check: number })[] = [];
  const reject = (check: number, reasonCode: ReasonCode): Reject => (node, message) => {
    found.push({ check, reasonCode, message, range: { start: node.getStart(file), end: node.end } });
  };
  const start = fn.getStart(file);
  if (fn.end - start > MAX_FUNCTION_LENGTH) {
    const message = `the function is longer than ${MAX_FUNCTION_LENGTH} UTF-16 units`;
    const rejections: Rejection[] = [{ reasonCode: 'UNSUPPORTED_SYNTAX', message, range: { start, end: fn.end } }];
    return { reasonCode: 'UNSUPPORTED_SYNTAX', rejections, rules: [], parameters: [], returnType: null, places: new Map() };
  }
  const known: Known = new Map();
  const places = new Map<string, { start: number; end: number }>();
  const rulesUsed = new Set<string>();
  const place = (of: string, node: Node) => {
    if (!places.has(of)) places.set(of, { start: node.getStart(file), end: node.end });
  };
  const walk: Walk = {
    reject: reject(1, 'UNSUPPORTED_SYNTAX'),
    rejectName: reject(2, 'UNSUPPORTED_SYNTAX'),
    rejectType: reject(3, 'UNSUPPORTED_TYPE'),
    typeOf: async (node) => {
      const written = await writtenType(node, checker, known, readable);
      if (written && 'type' in written) return written.type;
      if (written) {
        // Named from the target's folder, so that the message holds no folder above the project.
        const from = relative(dirname(file.fileName), written.unreadable);
        walk.rejectType(node, `the compiler crashes on a long number at the start of ${from.startsWith('../') ? from : `./${from}`}, which declares the type; put a comment in front of the number`);
      } else walk.rejectType(node, 'the type must be bigint, boolean or number, or an alias of one');
      return undefined;
    },
    used: {
      add: (rule, node) => {
        rulesUsed.add(rule);
        place(rule, node);
      },
    },
    printsSeparatedLiterals,
  };

  // A directive can hide any type error, also one outside the target.
  const directive = /@ts-(ignore|expect-error|nocheck)/i.exec(file.text);
  if (directive) {
    const range = { start: directive.index, end: directive.index + directive[0].length };
    found.push({ check: 0, reasonCode: 'UNSUPPORTED_SYNTAX', message: `the file hides type errors with ${directive[0]}`, range });
  }
  for (const part of ['effects', 'invariants'] as const) {
    if (contract[part].length > 0) {
      found.push({ check: 1, reasonCode: 'UNSUPPORTED_SYNTAX', message: `${part} are not supported`, range: null });
    }
  }

  const { modifiers, name, parameters, type, body } = fn;
  const exports = [...modifiers ?? []].filter((modifier) => modifier.kind === SyntaxKind.ExportKeyword);
  only(walk, fn, [...exports, name, ...parameters, type, body]);
  const scope: Scope = { variables: new Map() };
  const signature: Parameter[] = [];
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
      signature.push({ name: text, type: written });
      place(written, type!);
    }
  }
  if (type) {
    walk.returnType = await walk.typeOf(type);
    if (walk.returnType) place(walk.returnType, type);
  } else walk.rejectType(fn, 'the result type must be written');
  if (body) {
    only(walk, body, (body as Block).statements);
    await checkList(walk, (body as Block).statements, scope, 0);
    // Not left to the compiler, which accepts `{ if (true) { return x; } }`.
    if (!returns((body as Block).statements)) reject(4, 'MISSING_RETURN')(fn, 'a path can reach the end without a value');
  } else walk.reject(fn, 'a function without a body is not supported');

  const sorted = found.sort((a, b) => a.check - b.check || (a.range?.start ?? 0) - (b.range?.start ?? 0))
    .map(({ reasonCode, message, range }) => ({ reasonCode, message, range }));
  const reasonCode = sorted[0]?.reasonCode ?? null;
  const rejections = listed<Rejection>(sorted, (more) =>
    ({ reasonCode: reasonCode!, message: `${more} more rejections are not listed`, range: { start, end: fn.end } }));
  return {
    reasonCode,
    rejections,
    rules: [...rulesUsed].sort(),
    parameters: signature,
    returnType: walk.returnType ?? null,
    places,
  };
}
