// Turns a checked function and its contract into the typed form. It takes only what subset.ts and
// contracts.ts accepted, and throws on anything else, so that no part of the source is left out.
import { readFileSync } from 'node:fs';
import {
  SyntaxKind, tokenToString, type BigIntLiteral, type BinaryExpression, type Block, type CallExpression,
  type ConditionalExpression, type ExpressionStatement, type Identifier, type IfStatement, type Node,
  type ParenthesizedExpression, type PrefixUnaryExpression, type ReturnStatement, type Statement as SyntaxStatement,
  type VariableStatement,
} from 'typescript/ast';
import type { SourcePosition } from '../evidence/receipt.ts';
import type { Clause as ContractClause, ParsedClause, TargetContract } from '../frontend/contracts.ts';
import type { ProjectTarget } from '../frontend/project.ts';
import type { Parameter } from '../frontend/subset.ts';
import { loadSchema, parseJson } from '../json.ts';
import type { Clause, Expression, FunctionIr, Statement, ValueType, Variable } from './ir.ts';

export interface Rule {
  id: string;
  syntax: string | null;
  signatures: { operands: ValueType[]; result: ValueType }[];
  viper: string | null;
  helper: string | null;
}

export const { rules } = parseJson<{ rules: Rule[] }>(
  readFileSync(new URL('../../semantics/rules.json', import.meta.url)),
  { maxBytes: 1 << 20, validate: loadSchema('rules') },
);

/** The rule of an expression that is not a variable. The operator and the number of operands select it. */
export function ruleFor(syntax: string | null, operands: number, id?: string): Rule {
  const rule = rules.find((r) => (id === undefined
    ? r.syntax === syntax && r.signatures[0]?.operands.length === operands
    : r.id === id));
  if (!rule) throw new Error(`no rule for ${id ?? syntax}`);
  return rule;
}

function resultType(rule: Rule, operands: Expression[]): ValueType {
  const signature = rule.signatures.find((s) => s.operands.length === operands.length &&
    s.operands.every((type, i) => type === operands[i]!.type));
  if (!signature) throw new Error(`${rule.id} does not accept ${operands.map((o) => o.type).join(' and ')}`);
  return signature.result;
}

// What differs between an expression in the body and one in a clause.
interface Names {
  variable(node: Identifier): Variable;
  span(node: Node): SourcePosition;
  /** Only in a clause: the names inside `old`. */
  old?: Names;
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
      return { kind: 'unary', operator, operand: value, type: resultType(ruleFor(operator, 1), [value]), span };
    }
    case SyntaxKind.BinaryExpression: {
      const binary = node as BinaryExpression;
      // Assignment has no rule, so it is refused here.
      const rule = ruleFor(tokenToString(binary.operatorToken.kind)!, 2);
      const left = operand(binary.left);
      const right = operand(binary.right);
      const operator = rule.syntax as Extract<Expression, { kind: 'binary' }>['operator'];
      return { kind: 'binary', operator, left, right, type: resultType(rule, [left, right]), span };
    }
    case SyntaxKind.ConditionalExpression: {
      const conditional = node as ConditionalExpression;
      const parts = [conditional.condition, conditional.whenTrue, conditional.whenFalse].map(operand);
      const [condition, whenTrue, whenFalse] = parts as [Expression, Expression, Expression];
      const type = resultType(ruleFor(null, 3, 'conditional'), parts);
      return { kind: 'conditional', condition, whenTrue, whenFalse, type, span };
    }
    case SyntaxKind.CallExpression: {
      const { expression: callee, arguments: args } = node as CallExpression;
      if (!names.old || (callee as Identifier).text !== 'old' || args.length !== 1) break;
      // M1 has no memory, and a clause already means the entry values of the parameters.
      return expression(args[0]!, names.old);
    }
  }
  throw new Error(`cannot lower ${SyntaxKind[node.kind]}`);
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
  contract: Pick<TargetContract, 'requires' | 'ensures'>,
  signature: { parameters: Parameter[]; returnType: ValueType },
  parsed: Map<ContractClause, ParsedClause>,
): Promise<FunctionIr> {
  // ponytail: position() reads the file up to the node, so this is quadratic in the size of one very
  // large function. Cache the byte offsets in snapshot.ts if that is ever measured to matter.
  const { node: fn, checker, position } = target;
  const parameters: Variable[] = signature.parameters.map(({ name, type }, index) => ({ kind: 'parameter', index, name, type }));

  // Names are told apart by their symbols, which are asked for in one request.
  const declared = fn.parameters.map((parameter) => parameter.name as Identifier);
  const { identifiers, assigned } = scan(fn.body!);
  const names = [...declared, ...identifiers];
  const symbols = await checker.getSymbolAtLocation(names);
  const symbolAt = new Map(names.map((name, i) => [name.pos, symbols[i]?.id]));
  const symbolOf = (name: Identifier) => {
    const id = symbolAt.get(name.pos);
    if (id === undefined) throw new Error(`no symbol for ${name.text}`);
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
      if (!variable) throw new Error(`${name.text} is not a variable of the function`);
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
      case SyntaxKind.VariableStatement:
        for (const declaration of (node as VariableStatement).declarationList.declarations) {
          const name = declaration.name as Identifier;
          const value = expression(declaration.initializer!, inBody);
          const variable: Variable = { kind: 'local', index: next++, name: name.text, type: value.type };
          variables.set(symbolOf(name), variable);
          locals.push(variable);
          out.push({ kind: 'assign', variable, value, span: position(declaration) });
        }
        return;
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
        const variable = inBody.variable(assignment.left as Identifier);
        out.push({ kind: 'assign', variable, value: expression(assignment.right, inBody), span: span() });
        return;
      }
    }
    throw new Error(`cannot lower ${SyntaxKind[node.kind]}`);
  }

  list((fn.body as Block).statements, body);

  const result: Variable = { kind: 'result', index: -1, name: 'result', type: signature.returnType };
  const clauses = (list: ContractClause[], ensures: boolean): Clause[] => list.map((clause) => {
    const found = parsed.get(clause);
    if (!found || 'problem' in found) throw new Error(`${clause.id} was not parsed`);
    const inClause = (allowResult: boolean): Names => ({
      span: () => clause.span,
      variable({ text }) {
        const variable = text === 'result' && allowResult ? result : parameters.find((p) => p.name === text);
        if (!variable) throw new Error(`${text} is not allowed in ${clause.id}`);
        return variable;
      },
    });
    const names: Names = { ...inClause(ensures), old: inClause(false) };
    return { id: clause.id, expression: expression(found.expression, names), span: clause.span };
  });

  return {
    name: target.symbol,
    span: target.span,
    parameters,
    locals,
    returnType: signature.returnType,
    requires: clauses(contract.requires, false),
    ensures: clauses(contract.ensures, true),
    body,
  };
}
