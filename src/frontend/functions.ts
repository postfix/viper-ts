// Function values (doc/viper-ts-functions-design.md): a function that a `const` at the top level of a file holds.
// What their syntax says, and the parts that a function declaration and a function value share.
import {
  NodeFlags, SyntaxKind, type ArrowFunction, type FunctionDeclaration, type FunctionExpression, type Identifier, type Node,
  type ParenthesizedExpression, type VariableDeclaration, type VariableStatement,
} from 'typescript/ast';

export type FunctionNode = FunctionDeclaration | ArrowFunction | FunctionExpression;

export const WRITTEN_TYPE = 'write the types on the parameters and the result, not on the constant';

const unbracketed = (node: Node): Node => {
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
  return node;
};

/**
 * The function that a declarator holds, when it is one of a `const` statement at the top level of its file. A
 * written type and what the function itself may have are judged by checkFunction, which names what it refuses.
 */
export function functionValue(declarator: VariableDeclaration): ArrowFunction | FunctionExpression | undefined {
  const list = declarator.parent;
  const statement = list.parent as VariableStatement;
  if (statement.kind !== SyntaxKind.VariableStatement || statement.parent.kind !== SyntaxKind.SourceFile) return;
  // `await using` has the bit of `const` too.
  if ((list.flags & NodeFlags.BlockScoped) !== NodeFlags.Const || declarator.name.kind !== SyntaxKind.Identifier) return;
  if (statement.modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword) || !declarator.initializer) return;
  const value = unbracketed(declarator.initializer);
  return value.kind === SyntaxKind.ArrowFunction || value.kind === SyntaxKind.FunctionExpression
    ? value as ArrowFunction | FunctionExpression : undefined;
}

export const isValue = (fn: FunctionNode): fn is ArrowFunction | FunctionExpression => fn.kind !== SyntaxKind.FunctionDeclaration;

/** The declarator that holds a function value. */
export function declaratorOf(fn: ArrowFunction | FunctionExpression): VariableDeclaration {
  let node: Node = fn.parent;
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = node.parent;
  return node as VariableDeclaration;
}

/** The name that a contract and a caller use: of the constant, never that of a function expression itself. */
export const nameOf = (fn: FunctionNode): Identifier => (isValue(fn) ? declaratorOf(fn).name : fn.name!) as Identifier;

/** The statement of the file that makes the function, which also has its `export`. */
export const statementOf = (fn: FunctionNode): Node => (isValue(fn) ? declaratorOf(fn).parent.parent : fn);

/**
 * Whether a declarator leaves its file closed (design "Closed files"): a function value of the accepted form,
 * with nothing that wraps or computes it.
 */
export function closedValue(declarator: VariableDeclaration): boolean {
  const value = functionValue(declarator);
  return value !== undefined && !declarator.type && !declarator.exclamationToken && !value.typeParameters
    && !(value as FunctionExpression).asteriskToken && !value.modifiers?.length;
}

/** Whether the statement is a `const`, not `declare`, whose every declarator passes `passes`. */
export function declaresOnly(statement: VariableStatement, passes: (declarator: VariableDeclaration) => boolean): boolean {
  const { declarationList } = statement;
  return (declarationList.flags & NodeFlags.BlockScoped) === NodeFlags.Const
    && !statement.modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword)
    && declarationList.declarations.every(passes);
}

/** Whether a function declaration is the default export of its file. */
export const isDefaultExport = (fn: FunctionNode) =>
  !isValue(fn) && (fn.modifiers?.some(({ kind }) => kind === SyntaxKind.DefaultKeyword) ?? false);
