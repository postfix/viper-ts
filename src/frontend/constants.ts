// Module constants (doc/viper-ts-m5-rest-design.md, "Module constants"): what the syntax of a declaration and of a
// statement says. Which declaration a name means and which files have to be closed is project.ts.
import {
  NodeFlags, SyntaxKind, type AsExpression, type CallExpression, type ExportDeclaration, type Identifier, type ImportDeclaration,
  type Node, type ParenthesizedExpression, type PrefixUnaryExpression, type PropertyAccessExpression, type StringLiteral,
  type TypeReferenceNode, type VariableStatement,
} from 'typescript/ast';
import type { Checker } from 'typescript/async';
import type { SourcePosition } from '../evidence/receipt.ts';
import { ruleFor } from '../lower/lower.ts';
import { closedValue, declaresOnly } from './functions.ts';
import { isGlobalUndefined } from './global-undefined.ts';
import { numberLiteralProblem, numberLiteralValue } from './number-literal.ts';
import { MAX_STRING_LITERAL, stringLiteralProblem, stringLiteralValue } from './string-literal.ts';

export type ConstantType = 'bigint' | 'boolean' | 'number' | 'string' | 'null' | 'undefined';

/** A qualified constant: the literal of its declaration, which stands under a `-` when `negated`. */
export interface Constant {
  /** As the function or clause writes it. */
  name: string;
  /** As the declaration does, with its file from the project and its place. */
  declaration: { name: string; file: string; span: SourcePosition };
  type: ConstantType;
  value: bigint | boolean | number | string | null | undefined;
  negated: boolean;
  /** Its files count as closed only because a function value runs nothing. */
  held?: boolean;
}
/** Of an identifier that names a variable of a module: the constant, or why it is none. */
export type ConstantUse = Constant | { problem: string };

type Literal = Pick<Constant, 'type' | 'value' | 'negated'>;

/** The rules that a use of the constant takes: its own, and those of its literal, which the program writes. */
export function constantRules({ type, negated }: Constant): { type: 'bigint' | 'boolean' | 'number' | 'string' | 'nullish'; rules: string[] } {
  if (type === 'null' || type === 'undefined') return { type: 'nullish', rules: [`constant-${type}`, `literal-${type}`] };
  const rules = [`constant-${type}`, ruleFor(null, [], type)!.rule.id];
  if (negated) rules.push(ruleFor('-', [type])!.rule.id);
  return { type, rules };
}

/** The limit of a bigint literal, as in a body. */
export const MAX_BIGINT_LITERAL = 10_000;

// `as const` and `<const>x`, which the compiler erases.
const constAssertion = (node: Node): boolean => {
  if (node.kind !== SyntaxKind.AsExpression && node.kind !== SyntaxKind.TypeAssertionExpression) return false;
  const { type } = node as AsExpression;
  if (type.kind !== SyntaxKind.TypeReference) return false;
  const { typeName, typeArguments } = type as TypeReferenceNode;
  return !typeArguments && typeName.kind === SyntaxKind.Identifier && (typeName as Identifier).text === 'const';
};

/** `node` without parentheses and `as const`. */
export function bare(node: Node): Node {
  while (node.kind === SyntaxKind.ParenthesizedExpression || constAssertion(node)) {
    node = (node as ParenthesizedExpression).expression;
  }
  return node;
}

/** Whether the expression is an object or an array, or freezes one: for the message of a refused constant. */
export function holdsObject(node: Node): boolean {
  node = bare(node);
  if (node.kind === SyntaxKind.ObjectLiteralExpression || node.kind === SyntaxKind.ArrayLiteralExpression) return true;
  if (node.kind !== SyntaxKind.CallExpression) return false;
  const callee = (node as CallExpression).expression as PropertyAccessExpression;
  return callee.kind === SyntaxKind.PropertyAccessExpression && callee.expression.kind === SyntaxKind.Identifier
    && (callee.expression as Identifier).text === 'Object' && (callee.name as Identifier).text === 'freeze';
}

/**
 * The literal that an initializer is, with the checks that a literal of a body has, or undefined when it is none.
 * The value and the type come from the literal, never from a type annotation.
 */
export async function literalOf(
  initializer: Node, checker: Checker, printsSeparatedLiterals: boolean,
): Promise<Literal | { problem: string } | undefined> {
  let node = bare(initializer);
  const file = node.getSourceFile();
  const text = () => file.text.slice(node.getStart(file), node.end);
  let negated = false;
  if (node.kind === SyntaxKind.PrefixUnaryExpression && (node as PrefixUnaryExpression).operator === SyntaxKind.MinusToken) {
    node = bare((node as PrefixUnaryExpression).operand);
    if (node.kind !== SyntaxKind.BigIntLiteral && node.kind !== SyntaxKind.NumericLiteral) return undefined;
    negated = true;
  }
  const literal = (type: ConstantType, value: Constant['value']): Literal => ({ type, value, negated });
  switch (node.kind) {
    case SyntaxKind.BigIntLiteral:
      // Judged from the positions alone, so that the text of a long literal is never converted.
      if (node.end - node.getStart(file) > MAX_BIGINT_LITERAL) {
        return { problem: `a bigint literal longer than ${MAX_BIGINT_LITERAL} UTF-16 units` };
      }
      return literal('bigint', BigInt(text().replaceAll('_', '').replace(/n$/, '')));
    case SyntaxKind.NumericLiteral: {
      const problem = numberLiteralProblem(node.end - node.getStart(file), text, printsSeparatedLiterals);
      return problem ? { problem } : literal('number', numberLiteralValue(text()));
    }
    case SyntaxKind.TrueKeyword:
    case SyntaxKind.FalseKeyword:
      return literal('boolean', node.kind === SyntaxKind.TrueKeyword);
    case SyntaxKind.StringLiteral: {
      // A source that is too long is refused before it is decoded.
      if (node.end - node.getStart(file) > 12 * MAX_STRING_LITERAL) {
        return { problem: `a string literal longer than ${MAX_STRING_LITERAL} UTF-16 code units` };
      }
      const problem = stringLiteralProblem(text(), (node as StringLiteral).text);
      return problem ? { problem } : literal('string', stringLiteralValue(text()));
    }
    case SyntaxKind.NullKeyword:
      return literal('null', null);
    case SyntaxKind.Identifier:
      return (node as Identifier).text === 'undefined' && isGlobalUndefined(await checker.getSymbolAtLocation(node as Identifier))
        ? literal('undefined', undefined) : undefined;
    default:
      return undefined;
  }
}

// A literal by its form alone, for replay: what `undefined` means does not change that nothing runs.
function isLiteral(node: Node): boolean {
  node = bare(node);
  if (node.kind === SyntaxKind.PrefixUnaryExpression && (node as PrefixUnaryExpression).operator === SyntaxKind.MinusToken) {
    const { kind } = bare((node as PrefixUnaryExpression).operand);
    return kind === SyntaxKind.BigIntLiteral || kind === SyntaxKind.NumericLiteral;
  }
  return node.kind === SyntaxKind.BigIntLiteral || node.kind === SyntaxKind.NumericLiteral || node.kind === SyntaxKind.StringLiteral
    || node.kind === SyntaxKind.TrueKeyword || node.kind === SyntaxKind.FalseKeyword || node.kind === SyntaxKind.NullKeyword
    || (node.kind === SyntaxKind.Identifier && (node as Identifier).text === 'undefined');
}

/**
 * A `const` statement whose every declaration has a name and a literal or a function: it runs nothing, so replay
 * can load it.
 */
export function constantStatement(statement: Node, functionValues = false): boolean {
  return statement.kind === SyntaxKind.VariableStatement && declaresOnly(statement as VariableStatement,
    (declarator) => (functionValues && closedValue(declarator)) || (declarator.name.kind === SyntaxKind.Identifier
      && declarator.initializer !== undefined && isLiteral(declarator.initializer)));
}

const declaredOnly = (node: Node) => [...(node as VariableStatement).modifiers ?? []].some(({ kind }) => kind === SyntaxKind.DeclareKeyword);

/**
 * What a statement of a closed file can be: `loads` has an import or re-export that makes Node load a file,
 * `quiet` runs nothing and loads nothing, and `runs` is everything else.
 */
export async function statementOfClosed(
  statement: Node, checker: Checker, functionValues = false,
): Promise<'loads' | 'quiet' | 'runs'> {
  if (declaredOnly(statement)) return 'quiet';
  switch (statement.kind) {
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.TypeAliasDeclaration:
    case SyntaxKind.InterfaceDeclaration:
      return 'quiet';
    case SyntaxKind.ImportDeclaration: {
      const { importClause, attributes } = statement as ImportDeclaration;
      if (importClause?.phaseModifier === SyntaxKind.TypeKeyword) return 'quiet';
      return attributes || importClause?.phaseModifier !== undefined ? 'runs' : 'loads';
    }
    case SyntaxKind.ExportDeclaration: {
      const { moduleSpecifier, isTypeOnly, attributes } = statement as ExportDeclaration;
      if (isTypeOnly || moduleSpecifier === undefined) return 'quiet';
      return attributes ? 'runs' : 'loads';
    }
    case SyntaxKind.VariableStatement: {
      const { declarationList } = statement as VariableStatement;
      // `await using` has the bit of `const` too.
      if ((declarationList.flags & NodeFlags.BlockScoped) !== NodeFlags.Const) return 'runs';
      for (const declarator of declarationList.declarations) {
        // Function values design "Closed files".
        if (functionValues && closedValue(declarator)) continue;
        const { name, initializer } = declarator;
        if (name.kind !== SyntaxKind.Identifier || !initializer || !await literalOf(initializer, checker, false)) return 'runs';
      }
      return 'quiet';
    }
    default:
      return 'runs';
  }
}
