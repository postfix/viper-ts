// The writes of members of what require() gives, in one file: `require("./b").f = ...`, the same through a
// variable that holds it, and the calls that write the members of their first argument.
import {
  SyntaxKind, type BinaryExpression, type CallExpression, type Identifier, type Node, type SourceFile,
} from "typescript/ast";
import { setImmediate as turn } from "node:timers/promises";
import { count, due } from "./math.ts";

export interface RequireWrite { node: Node; specifier: string | undefined }

const WRITING = new Set(["assign", "defineProperty", "defineProperties", "set", "deleteProperty", "setPrototypeOf"]);

type Parts = { kind: SyntaxKind; expression?: Node; name?: Node; initializer?: Node; arguments?: readonly Node[] };
const parts = (node: Node) => node as unknown as Parts;

// Without brackets, casts and `!`.
function bare(node: Node): Node {
  while (node.kind === SyntaxKind.ParenthesizedExpression || node.kind === SyntaxKind.AsExpression
    || node.kind === SyntaxKind.NonNullExpression || node.kind === SyntaxKind.TypeAssertionExpression
    || node.kind === SyntaxKind.SatisfiesExpression) node = parts(node).expression!;
  return node;
}

// The specifier of `require(x)`: undefined when `x` is no string literal, null when the node is no such call.
function required(node: Node): { specifier: string | undefined } | null {
  if (node.kind !== SyntaxKind.CallExpression) return null;
  const { expression, arguments: given } = node as CallExpression;
  if (expression.kind !== SyntaxKind.Identifier || (expression as Identifier).text !== "require") return null;
  const [first] = given;
  const literal = first && (first.kind === SyntaxKind.StringLiteral || first.kind === SyntaxKind.NoSubstitutionTemplateLiteral);
  return { specifier: literal ? (first as unknown as { text: string }).text : undefined };
}

export async function requireWrites(file: SourceFile): Promise<RequireWrite[]> {
  if (!file.text.includes("require")) return [];
  // The names that hold a module, whatever scope declares them.
  const held = new Map<string, string | undefined>();
  const nodes: Node[] = [];
  const todo: Node[] = [file];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (due()) await turn();
    count();
    nodes.push(node);
    const { name, initializer } = parts(node);
    if (node.kind === SyntaxKind.VariableDeclaration && name?.kind === SyntaxKind.Identifier && initializer) {
      const found = required(bare(initializer));
      if (found) held.set((name as Identifier).text, found.specifier);
    }
    if (node.kind === SyntaxKind.ImportEqualsDeclaration) {
      const { moduleReference } = node as unknown as { moduleReference: Parts };
      const written = moduleReference.expression as unknown as { text?: string } | undefined;
      if (written) held.set((name as Identifier).text, written.text);
    }
    node.forEachChild((child) => { todo.push(child); });
  }
  // What the value is a module of, or null.
  const moduleOf = (node: Node): { specifier: string | undefined } | null => {
    const value = bare(node);
    if (value.kind === SyntaxKind.Identifier) {
      const { text } = value as Identifier;
      return held.has(text) ? { specifier: held.get(text) } : null;
    }
    return required(value);
  };
  const member = (node: Node) => {
    const target = bare(node);
    return target.kind === SyntaxKind.PropertyAccessExpression || target.kind === SyntaxKind.ElementAccessExpression
      ? moduleOf(parts(target).expression!) : null;
  };
  const found: RequireWrite[] = [];
  for (const node of nodes) {
    let module: { specifier: string | undefined } | null = null;
    if (node.kind === SyntaxKind.BinaryExpression) {
      const { left, operatorToken } = node as BinaryExpression;
      if (operatorToken.kind >= SyntaxKind.FirstAssignment && operatorToken.kind <= SyntaxKind.LastAssignment) module = member(left);
    } else if (node.kind === SyntaxKind.DeleteExpression) {
      module = member(parts(node).expression!);
    } else if (node.kind === SyntaxKind.PrefixUnaryExpression || node.kind === SyntaxKind.PostfixUnaryExpression) {
      const { operator, operand } = node as unknown as { operator: SyntaxKind; operand: Node };
      if (operator === SyntaxKind.PlusPlusToken || operator === SyntaxKind.MinusMinusToken) module = member(operand);
    } else if (node.kind === SyntaxKind.CallExpression) {
      const { expression, arguments: given } = node as CallExpression;
      const [first] = given;
      if (first && expression.kind === SyntaxKind.PropertyAccessExpression
        && WRITING.has((parts(expression).name as Identifier).text)) module = moduleOf(first);
    }
    if (module) found.push({ node, specifier: module.specifier });
  }
  // In the order of the file.
  return found.sort((a, b) => a.node.pos - b.node.pos);
}
