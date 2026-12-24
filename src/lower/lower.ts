// Turns a checked function and its contract into the typed form. It takes only what subset.ts and
// contracts.ts accepted, and throws on anything else, so that no part of the source is left out.
// What it throws is a TypeError: analyze() passes that on as a fault of this program, while another
// error would count as a failure of the compiler.
import { readFileSync } from 'node:fs';
import {
  NodeFlags, SyntaxKind, tokenToString, type BigIntLiteral, type BinaryExpression, type Block, type CallExpression,
  type ConditionalExpression, type ExpressionStatement, type Identifier, type IfStatement, type Node, type NumericLiteral,
  type ParenthesizedExpression, type PrefixUnaryExpression, type ReturnStatement, type Statement as SyntaxStatement,
  type VariableStatement,
} from 'typescript/ast';
import type { SourcePosition } from '../evidence/receipt.ts';
import type { CapabilityId } from '../frontend/capabilities.ts';
import type { Clause as ContractClause, ParsedClause, TargetContract } from '../frontend/contracts.ts';
import { numberLiteralValue } from '../frontend/number-literal.ts';
import type { ProjectTarget } from '../frontend/project.ts';
import type { Field, Parameter } from '../frontend/subset.ts';
import { loadSchema, parseJson } from '../json.ts';
import { numberBits } from '../values.ts';
import type { Clause, Expression, FunctionIr, Statement, Type, ValueType, Variable } from './ir.ts';

export interface Signature { operands: Type[]; result: Type }

export interface Rule {
  id: string;
  syntax: string | null;
  ecmascript: string;
  capability: CapabilityId;
  /** Of the rule's definition, see semantics/qualification.json. */
  digest: string;
  signatures: Signature[];
  viper: string | null;
  helper: string | null;
  cases: { true: string[]; false: string[] };
}

export const { rules } = parseJson<{ rules: Rule[] }>(
  readFileSync(new URL('../../semantics/rules.json', import.meta.url)),
  { maxBytes: 1 << 20, validate: loadSchema('rules') },
);

/**
 * The rule of an expression that is not a variable, and its signature, which gives the type of the
 * expression. The syntax and the operand types select it. `resultType` is given for a literal and for a field
 * read, because their signatures differ only in the result.
 */
export function ruleFor(
  syntax: string | null, operandTypes: readonly Type[], resultType?: Type,
): { rule: Rule; signature: Signature } | undefined {
  for (const rule of rules) {
    if (rule.syntax !== syntax) continue;
    const found = rule.signatures.filter(({ operands, result }) => operands.length === operandTypes.length &&
      operands.every((type, i) => type === operandTypes[i]) && (resultType === undefined ? operands.length > 0 : result === resultType));
    // Without the result, a rule whose signatures differ only in it selects none.
    if (found.length === 1) return { rule, signature: found[0]! };
  }
  return undefined;
}

function typeOfRule(syntax: string | null, operands: Expression[]): Type {
  const types = operands.map((operand) => operand.type);
  const found = ruleFor(syntax, types);
  if (!found) throw new TypeError(`no rule for ${syntax ?? 'conditional'} on ${types.join(' and ')}`);
  return found.signature.result;
}

// What differs between an expression in the body and one in a clause.
interface Names {
  variable(node: Identifier): Variable;
  span(node: Node): SourcePosition;
  /** Only in a clause: the names inside `old`. */
  old?: Names;
}

// A name as the only thing that stands there. Symbols are looked up by position, so `x.b` would pass for `x`.
function identifier(node: Node): Identifier {
  if (node.kind !== SyntaxKind.Identifier) throw new TypeError(`cannot lower ${SyntaxKind[node.kind]} as a name`);
  return node as Identifier;
}

function expression(node: Node, names: Names): Expression {
  // A loop, not recursion: the source can have any number of parentheses.
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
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
    case SyntaxKind.Identifier: {
      const variable = names.variable(node as Identifier);
      return { kind: 'variable', type: variable.type, variable, span };
    }
    case SyntaxKind.PrefixUnaryExpression: {
      const prefix = node as PrefixUnaryExpression;
      const operator = tokenToString(prefix.operator);
      if (operator !== '!' && operator !== '-') break;
      const value = operand(prefix.operand);
      return { kind: 'unary', operator, operand: value, type: typeOfRule(operator, [value]), span };
    }
    case SyntaxKind.BinaryExpression: {
      const binary = node as BinaryExpression;
      const left = operand(binary.left);
      const right = operand(binary.right);
      // Assignment has no rule, so it is refused here.
      const operator = tokenToString(binary.operatorToken.kind) as Extract<Expression, { kind: 'binary' }>['operator'];
      return { kind: 'binary', operator, left, right, type: typeOfRule(operator, [left, right]), span };
    }
    case SyntaxKind.ConditionalExpression: {
      const conditional = node as ConditionalExpression;
      const parts = [conditional.condition, conditional.whenTrue, conditional.whenFalse].map(operand);
      const [condition, whenTrue, whenFalse] = parts as [Expression, Expression, Expression];
      const type = typeOfRule(null, parts);
      return { kind: 'conditional', condition, whenTrue, whenFalse, type, span };
    }
    case SyntaxKind.CallExpression: {
      const { expression: callee, questionDotToken, arguments: args } = node as CallExpression;
      if (!names.old || questionDotToken || identifier(callee).text !== 'old' || args.length !== 1) break;
      // M1 has no memory, and a clause already means the entry values of the parameters.
      return expression(args[0]!, names.old);
    }
  }
  throw new TypeError(`cannot lower ${SyntaxKind[node.kind]}`);
}

// Every identifier and every assigned identifier of the body. Without recursion, as parentheses nest freely.
function scan(body: Node): { identifiers: Identifier[]; assigned: Identifier[] } {
  const identifiers: Identifier[] = [];
  const assigned: Identifier[] = [];
  const todo: Node[] = [body];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (node.kind === SyntaxKind.Identifier) identifiers.push(node as Identifier);
    const binary = node as BinaryExpression;
    if (node.kind === SyntaxKind.BinaryExpression && binary.operatorToken.kind === SyntaxKind.EqualsToken &&
      binary.left.kind === SyntaxKind.Identifier) assigned.push(binary.left as Identifier);
    node.forEachChild((child) => { todo.push(child); });
  }
  return { identifiers, assigned };
}

/**
 * The target, its contract and its clauses must have passed checkFunction and checkClauses, which
 * also give `signature`. Call inside OpenProject.analyze().
 */
export async function lowerFunction(
  target: Pick<ProjectTarget, 'node' | 'checker' | 'position' | 'span' | 'symbol'>,
  contract: Pick<TargetContract, 'requires' | 'ensures'> & Partial<Pick<TargetContract, 'effects' | 'effectSpans'>>,
  signature: { parameters: Parameter[]; returnType: ValueType; fields?: Field[] },
  parsed: Map<ContractClause, ParsedClause>,
): Promise<FunctionIr> {
  const { node: fn, checker, position } = target;
  // Every use of a record brings a record parameter or a modeled field.
  if (signature.fields?.length || signature.parameters.some(({ type }) => type === 'record')) {
    throw new TypeError('records are not built yet');
  }
  const parameters: Variable[] = signature.parameters.map(({ name, type }, index) => ({ kind: 'parameter', index, name, type }));

  if (fn.asteriskToken || fn.modifiers?.some((modifier) => modifier.kind !== SyntaxKind.ExportKeyword)) {
    throw new TypeError('cannot lower a function that is more than an exported one');
  }
  if (fn.parameters.some((p) => p.modifiers || p.dotDotDotToken || p.questionToken || p.initializer)) {
    throw new TypeError('cannot lower a parameter that is more than a name and a type');
  }

  // Names are told apart by their symbols, which are asked for in one request.
  const declared = fn.parameters.map((parameter) => identifier(parameter.name));
  const { identifiers, assigned } = scan(fn.body!);
  const names = [...declared, ...identifiers];
  const symbols = await checker.getSymbolAtLocation(names);
  const symbolAt = new Map(names.map((name, i) => [name.pos, symbols[i]?.id]));
  const symbolOf = (name: Identifier) => {
    const id = symbolAt.get(name.pos);
    if (id === undefined) throw new TypeError(`no symbol for ${name.text}`);
    return id;
  };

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

  const inBody: Names = {
    span: position,
    variable(name) {
      const variable = variables.get(symbolOf(name));
      if (!variable) throw new TypeError(`${name.text} is not a variable of the function`);
      return variable;
    },
  };
  let next = parameters.length;

  function list(statements: Iterable<SyntaxStatement>, out: Statement[]): Statement[] {
    for (const statement of statements) lowerStatement(statement, out);
    return out;
  }
  // A branch of an `if`, with or without braces.
  const branch = (node: SyntaxStatement | undefined): Statement[] =>
    !node ? [] : list(node.kind === SyntaxKind.Block ? (node as Block).statements : [node], []);

  function lowerStatement(node: SyntaxStatement, out: Statement[]): void {
    const span = () => position(node);
    switch (node.kind) {
      case SyntaxKind.VariableStatement: {
        const { modifiers, declarationList } = node as VariableStatement;
        const kind = declarationList.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using);
        if (modifiers || (kind !== NodeFlags.Let && kind !== NodeFlags.Const)) break;
        for (const declaration of declarationList.declarations) {
          const name = identifier(declaration.name);
          const value = expression(declaration.initializer!, inBody);
          const variable: Variable = { kind: 'local', index: next++, name: name.text, type: value.type };
          variables.set(symbolOf(name), variable);
          locals.push(variable);
          out.push({ kind: 'assign', variable, value, span: position(declaration) });
        }
        return;
      }
      case SyntaxKind.Block:
        list((node as Block).statements, out);
        return;
      case SyntaxKind.IfStatement: {
        const { expression: test, thenStatement, elseStatement } = node as IfStatement;
        const condition = expression(test, inBody);
        out.push({ kind: 'if', condition, thenBody: branch(thenStatement), elseBody: branch(elseStatement), span: span() });
        return;
      }
      case SyntaxKind.ReturnStatement:
        out.push({ kind: 'return', value: expression((node as ReturnStatement).expression!, inBody), span: span() });
        return;
      case SyntaxKind.ExpressionStatement: {
        const assignment = (node as ExpressionStatement).expression as BinaryExpression;
        if (assignment.kind !== SyntaxKind.BinaryExpression || assignment.operatorToken.kind !== SyntaxKind.EqualsToken) break;
        const variable = inBody.variable(identifier(assignment.left));
        out.push({ kind: 'assign', variable, value: expression(assignment.right, inBody), span: span() });
        return;
      }
    }
    throw new TypeError(`cannot lower ${SyntaxKind[node.kind]}`);
  }

  list((fn.body as Block).statements, body);

  const result: Variable = { kind: 'result', index: -1, name: 'result', type: signature.returnType };
  const clauses = (list: ContractClause[], ensures: boolean): Clause[] => list.map((clause) => {
    const found = parsed.get(clause);
    if (!found || 'problem' in found) throw new TypeError(`${clause.id} was not parsed`);
    const inClause = (allowResult: boolean): Names => ({
      span: () => clause.span,
      variable({ text }) {
        const variable = text === 'result' && allowResult ? result : parameters.find((p) => p.name === text);
        if (!variable) throw new TypeError(`${text} is not allowed in ${clause.id}`);
        return variable;
      },
    });
    const names: Names = { ...inClause(ensures), old: ensures ? inClause(false) : undefined };
    const lowered = expression(found.expression, names);
    if (lowered.type !== 'boolean') throw new TypeError(`${clause.id} is not a boolean`);
    return { id: clause.id, expression: lowered, span: clause.span };
  });

  return {
    name: target.symbol,
    span: target.span,
    parameters,
    locals,
    returnType: signature.returnType,
    requires: clauses(contract.requires, false),
    ensures: clauses(contract.ensures, true),
    fields: [],
    effects: [],
    body,
  };
}
