// What can reach a built-in through a key. Every object gives `Object` or another constructor under the key
// `constructor`, whatever its type says, so a value that is read by a key that cannot be followed counts as the
// built-in itself. It may be computed with and its members may be read by their names. Where it is written, or
// escapes to code or to a place where it can be written, the search refuses.
import {
  SyntaxKind, type BinaryExpression, type ElementAccessExpression, type Identifier, type Node, type PropertyAccessExpression,
  type SourceFile,
} from 'typescript/ast';
import { isUnionType, TypeFlags } from 'typescript/async';
import type { Checker, Type } from 'typescript/async';
import { inEmittedHelper } from './helpers.ts';
import { count, due, type Intrinsic } from './math.ts';
import { setImmediate as turn } from 'node:timers/promises';

// The keys through which an object gives its constructor and its prototype.
const LEADING = new Set(['constructor', '__proto__']);
// The members of a value that give the value again, or what leads on from it.
const SAME = new Set(['constructor', '__proto__', 'valueOf']);
// The calls that write members of their first argument.
const WRITING = new Set(['assign', 'defineProperty', 'defineProperties', 'set', 'setPrototypeOf', 'deleteProperty']);
const REFLECT_READS = new Set(['get', 'getOwnPropertyDescriptor']);
// Calls that give a primitive of what they take and write nothing. The search protects these names too.
const PURE = new Set(['String', 'Number', 'Boolean', 'BigInt']);

// What `new` gives that holds only what is put into it.
const MADE = new Set([
  'Array', 'Map', 'Set', 'WeakMap', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
]);

// Where the value of its operand or condition goes no further.
export const CONSUMING = new Set([
  SyntaxKind.TypeOfExpression, SyntaxKind.VoidExpression, SyntaxKind.PrefixUnaryExpression, SyntaxKind.PostfixUnaryExpression,
  SyntaxKind.DeleteExpression, SyntaxKind.TemplateSpan, SyntaxKind.ExpressionStatement, SyntaxKind.IfStatement,
  SyntaxKind.WhileStatement, SyntaxKind.DoStatement, SyntaxKind.ForStatement, SyntaxKind.SwitchStatement,
  SyntaxKind.CaseClause, SyntaxKind.ComputedPropertyName,
]);

// Operators that give a number or a bigint whatever their operands are.
const ARITHMETIC = new Set([
  SyntaxKind.MinusToken, SyntaxKind.AsteriskToken, SyntaxKind.SlashToken, SyntaxKind.PercentToken, SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.LessThanLessThanToken, SyntaxKind.GreaterThanGreaterThanToken, SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  SyntaxKind.AmpersandToken, SyntaxKind.BarToken, SyntaxKind.CaretToken,
]);
const ARITHMETIC_ASSIGN = new Set([
  SyntaxKind.MinusEqualsToken, SyntaxKind.AsteriskEqualsToken, SyntaxKind.SlashEqualsToken, SyntaxKind.PercentEqualsToken,
  SyntaxKind.AsteriskAsteriskEqualsToken, SyntaxKind.LessThanLessThanEqualsToken, SyntaxKind.GreaterThanGreaterThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken, SyntaxKind.AmpersandEqualsToken, SyntaxKind.BarEqualsToken,
  SyntaxKind.CaretEqualsToken,
]);
export const EITHER = new Set([SyntaxKind.BarBarToken, SyntaxKind.AmpersandAmpersandToken, SyntaxKind.QuestionQuestionToken, SyntaxKind.CommaToken]);

export const assigns = (kind: SyntaxKind) => kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment;

export type Loose = {
  kind: SyntaxKind; expression?: Node; name?: Node; initializer?: Node; arguments?: readonly Node[]; text?: string; operator?: SyntaxKind;
  operand?: Node; condition?: Node; whenTrue?: Node; whenFalse?: Node; parent: Node; modifiers?: readonly { kind: SyntaxKind }[];
};
export const loose = (node: Node) => node as unknown as Loose;

// Without brackets, casts and `!`: a cast says nothing of what a value is.
export function bare(node: Node): Node {
  while (node.kind === SyntaxKind.ParenthesizedExpression || node.kind === SyntaxKind.AsExpression
    || node.kind === SyntaxKind.NonNullExpression || node.kind === SyntaxKind.TypeAssertionExpression
    || node.kind === SyntaxKind.SatisfiesExpression) node = loose(node).expression!;
  return node;
}

// The node with the brackets and casts around it.
export function wrapped(node: Node): Node {
  let at = node;
  while (at.parent && at.parent.kind !== SyntaxKind.SourceFile && bare(at.parent) === bare(at)) at = at.parent;
  return at;
}

// Whether the node is written: the left of an assignment, also inside a pattern.
export function target(node: Node): boolean {
  let at = node;
  for (;;) {
    const parent = loose(at.parent);
    if (parent.kind === SyntaxKind.BinaryExpression) {
      const { left, operatorToken } = at.parent as BinaryExpression;
      return left === at && assigns(operatorToken.kind);
    }
    if (parent.kind !== SyntaxKind.ArrayLiteralExpression && parent.kind !== SyntaxKind.ObjectLiteralExpression
      && parent.kind !== SyntaxKind.PropertyAssignment && parent.kind !== SyntaxKind.SpreadElement) return false;
    at = at.parent;
  }
}

// The place where code that is made from a text runs: `eval`, `Function`, and the constructor of a function. What
// that code writes is not in any file.
export function codeFromText(node: Node): boolean {
  const parent = loose(node.parent);
  if (node.kind === SyntaxKind.CallExpression) {
    const callee = bare(loose(node).expression!);
    if (callee.kind !== SyntaxKind.PropertyAccessExpression || loose(loose(callee).name!).text !== 'constructor') return false;
    // `this.constructor(x)` of a class is no call; one with a text, or on a function, makes code.
    const of = bare(loose(callee).expression!).kind;
    const [first] = loose(node).arguments!;
    return of === SyntaxKind.FunctionExpression || of === SyntaxKind.ArrowFunction
      || (first !== undefined && (first.kind === SyntaxKind.StringLiteral || first.kind === SyntaxKind.NoSubstitutionTemplateLiteral));
  }
  if (node.kind !== SyntaxKind.Identifier) return false;
  const { text } = node as Identifier;
  if (text !== 'eval' && text !== 'Function') return false;
  // A member or a key of that name, a type, and what only compares or reads `Function.prototype`, run nothing.
  if ((parent.name === node) || (parent.kind >= SyntaxKind.FirstTypeNode && parent.kind <= SyntaxKind.LastTypeNode)
    || parent.kind === SyntaxKind.QualifiedName || parent.kind === SyntaxKind.TypeOfExpression) return false;
  if (text === 'Function') {
    if (parent.kind === SyntaxKind.BinaryExpression) {
      return (node.parent as BinaryExpression).operatorToken.kind !== SyntaxKind.InstanceOfKeyword;
    }
    if (parent.kind === SyntaxKind.PropertyAccessExpression && loose(parent.name!).text === 'prototype') return false;
    // The compiler writes it as the design type of a method, which its own helper only records.
    if (parent.kind === SyntaxKind.CallExpression && loose(parent.expression!).text === '__metadata') return false;
  }
  return true;
}

export async function reachedThroughKeys(
  checker: Checker, file: SourceFile, nodes: readonly Node[], searched: Intrinsic, members: ReadonlySet<string>,
): Promise<Node | undefined> {
  const accesses: Node[] = [];
  const reflect: Node[] = [];
  const descriptors: Node[] = [];
  for (const node of nodes) {
    if (codeFromText(node) && !inEmittedHelper(node, file)) return node;
    if (node.kind === SyntaxKind.ElementAccessExpression) accesses.push(node);
    else if (node.kind === SyntaxKind.Identifier && (node as Identifier).text === 'Reflect') reflect.push(node);
    // It gives the value of a member by its key.
    else if (node.kind === SyntaxKind.PropertyAccessExpression && loose(loose(node).name!).text === 'getOwnPropertyDescriptor'
      && loose(loose(node).expression!).text === 'Object') descriptors.push(node);
  }
  if (accesses.length === 0 && reflect.length === 0 && descriptors.length === 0) return undefined;

  const names = nodes.filter((node): node is Identifier => node.kind === SyntaxKind.Identifier);
  const symbols = await checker.getSymbolAtLocation(names);
  const symbolOf = new Map<Node, number>(names.flatMap((name, i) => (symbols[i] ? [[name, symbols[i]!.id] as const] : [])));
  const bySymbol = new Map<number, Identifier[]>();
  const byText = new Map<string, Identifier[]>();
  for (const name of names) {
    const id = symbolOf.get(name);
    if (id !== undefined) (bySymbol.get(id) ?? bySymbol.set(id, []).get(id)!).push(name);
    // `{ o }` and `export { o }` name the variable without having its symbol.
    const { kind } = name.parent;
    if (kind === SyntaxKind.ShorthandPropertyAssignment || kind === SyntaxKind.ExportSpecifier) {
      (byText.get(name.text) ?? byText.set(name.text, []).get(name.text)!).push(name);
    }
  }

  // Whether a variable holds only what `fits` accepts: it begins with such a value and is assigned no other.
  async function holds(
    name: Node, fits: (value: Node, seen: Set<number>) => Promise<boolean>, seen: Set<number>, constant: boolean,
  ): Promise<boolean> {
    const id = symbolOf.get(name);
    if (id === undefined) return false;
    if (seen.has(id)) return true;
    seen.add(id);
    let declared = false;
    for (const use of bySymbol.get(id)!) {
      if (due()) await turn();
      count();
      const parent = loose(use.parent);
      if (parent.kind === SyntaxKind.VariableDeclaration && parent.name === use) {
        if (!parent.initializer || (constant && !(loose(use.parent.parent).kind === SyntaxKind.VariableDeclarationList
          && /^const\b/.test(file.text.slice(use.parent.parent.getStart(file), use.pos).trimStart())))) return false;
        declared = true;
        if (!await fits(parent.initializer, seen)) return false;
      } else if (parent.kind === SyntaxKind.BinaryExpression) {
        const { left, right, operatorToken: { kind } } = use.parent as BinaryExpression;
        if (left !== use || !assigns(kind) || ARITHMETIC_ASSIGN.has(kind)) continue;
        if (!await fits(right, seen)) return false;
      } else if (target(use)) return false;
    }
    return declared;
  }

  // Whether the value is a number or a bigint in every run.
  async function numeric(node: Node, seen: Set<number> = new Set()): Promise<boolean> {
    const at = bare(node);
    const parts = loose(at);
    switch (at.kind) {
      case SyntaxKind.NumericLiteral:
      case SyntaxKind.BigIntLiteral:
      case SyntaxKind.PostfixUnaryExpression:
        return true;
      case SyntaxKind.PrefixUnaryExpression:
        return parts.operator !== SyntaxKind.ExclamationToken;
      case SyntaxKind.BinaryExpression: {
        const { left, right, operatorToken: { kind } } = at as BinaryExpression;
        if (ARITHMETIC.has(kind) || ARITHMETIC_ASSIGN.has(kind)) return true;
        if (kind === SyntaxKind.EqualsToken) return numeric(right, seen);
        return kind === SyntaxKind.PlusToken && await numeric(left, seen) && numeric(right, seen);
      }
      case SyntaxKind.ConditionalExpression:
        return await numeric(parts.whenTrue!, seen) && numeric(parts.whenFalse!, seen);
      case SyntaxKind.CallExpression: {
        const callee = loose(parts.expression!);
        return callee.kind === SyntaxKind.PropertyAccessExpression && (callee.expression as Identifier).text === 'Math';
      }
      case SyntaxKind.Identifier:
        return holds(at, numeric, seen, false);
      default:
        return false;
    }
  }

  // Whether every value of the type is a key that leads neither to a constructor nor to a prototype.
  async function harmless(type: Type): Promise<boolean> {
    if (isUnionType(type)) {
      for (const part of await type.getTypes()) if (!await harmless(part)) return false;
      return true;
    }
    if (type.flags & (TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike)) return true;
    return !!(type.flags & TypeFlags.StringLiteral) && !LEADING.has(String((type as unknown as { value: string }).value));
  }

  // Whether no call in this file gives the parameter `name` a value that is not known to be harmless.
  async function argumentsFit(name: Node, seen: Set<number>): Promise<boolean> {
    const parameter = name.parent;
    const run = loose(parameter.parent);
    const index = (parameter.parent as unknown as { parameters: readonly Node[] }).parameters.indexOf(parameter);
    const holder = loose(wrapped(parameter.parent).parent);
    const called = run.name ?? (holder.kind === SyntaxKind.VariableDeclaration ? holder.name : undefined);
    const id = called && symbolOf.get(called);
    if (id === undefined || seen.has(id)) return true;
    seen.add(id);
    for (const use of bySymbol.get(id)!) {
      count();
      const callee = wrapped(use);
      const call = loose(callee.parent);
      if (call.kind !== SyntaxKind.CallExpression || call.expression !== callee) continue;
      const given = call.arguments![index];
      if (given && !await followed(given, seen)) return false;
    }
    return true;
  }

  // Whether the key is known to lead neither to a constructor nor to a prototype: by the text, or by its type where
  // no cast and no `any` stands behind it.
  async function followed(node: Node, seen: Set<number> = new Set()): Promise<boolean> {
    let at = node;
    while (at.kind === SyntaxKind.ParenthesizedExpression || at.kind === SyntaxKind.NonNullExpression
      || at.kind === SyntaxKind.SatisfiesExpression) at = loose(at).expression!;
    const parts = loose(at);
    switch (at.kind) {
      case SyntaxKind.AsExpression:
      case SyntaxKind.TypeAssertionExpression: {
        const { type } = at as unknown as { type: Node };
        return file.text.slice(type.getStart(file), type.end) === 'const' && followed(parts.expression!, seen);
      }
      case SyntaxKind.StringLiteral:
      case SyntaxKind.NoSubstitutionTemplateLiteral:
        return !LEADING.has(parts.text!);
      case SyntaxKind.ConditionalExpression:
        return await followed(parts.whenTrue!, seen) && followed(parts.whenFalse!, seen);
      case SyntaxKind.PropertyAccessExpression:
        if ((parts.expression as Identifier).text === 'Symbol') return true;
    }
    if (await numeric(at)) return true;
    const type = await checker.getTypeAtLocation(at);
    if (at.kind !== SyntaxKind.Identifier) return !!type && harmless(type);
    const id = symbolOf.get(at);
    if (id === undefined) return false;
    if (seen.has(id)) return true;
    const declaration = bySymbol.get(id)!.find((use) => loose(use.parent).name === use
      && (use.parent.kind === SyntaxKind.VariableDeclaration || use.parent.kind === SyntaxKind.Parameter));
    // A variable holds only what it is given; its values are looked at, whatever it is declared as.
    if (declaration?.parent.kind === SyntaxKind.VariableDeclaration && loose(declaration.parent).initializer) {
      return holds(at, followed, seen, false);
    }
    if (!type || !await harmless(type)) return false;
    seen.add(id);
    return declaration?.parent.kind !== SyntaxKind.Parameter || argumentsFit(declaration, seen);
  }

  // Whether the object is an array or a Map that this file makes: what it gives under any key is no built-in that
  // the search protects. An object literal gives `Object` under `constructor`, so it is not one.
  async function made(node: Node, seen: Set<number>): Promise<boolean> {
    const at = bare(node);
    if (at.kind === SyntaxKind.ArrayLiteralExpression) return true;
    if (at.kind === SyntaxKind.NewExpression) return MADE.has(String(loose(loose(at).expression!).text));
    return at.kind === SyntaxKind.Identifier && holds(at, made, seen, false);
  }

  // What the value of each of these may be.
  const open: Node[] = [];
  for (const node of accesses) {
    if (due()) await turn();
    count();
    const { expression, argumentExpression } = node as ElementAccessExpression;
    if (await followed(argumentExpression) || await made(expression, new Set())) continue;
    // The compiler's own helpers copy members under keys that they are given.
    if (inEmittedHelper(node, file) || target(wrapped(node))) continue;
    open.push(node);
  }
  for (const node of reflect) {
    const parent = loose(node.parent);
    if (inEmittedHelper(node, file)) continue;
    // `Reflect` under another name, or taken apart.
    if (parent.kind !== SyntaxKind.PropertyAccessExpression || parent.expression !== node) return node;
    if (!REFLECT_READS.has((parent.name as Identifier).text)) continue;
    const call = loose(parent.parent);
    if (call.kind !== SyntaxKind.CallExpression) return node;
    if (!call.arguments?.[1] || !await followed(call.arguments[1])) {
      if ((parent.name as Identifier).text !== 'get') return node.parent.parent;
      open.push(node.parent.parent);
    }
  }

  for (const node of descriptors) {
    if (inEmittedHelper(node, file)) continue;
    const call = loose(node.parent);
    if (call.kind !== SyntaxKind.CallExpression || call.expression !== node) return node;
    // What the descriptor holds is not followed: with such a key it counts as written.
    if (!call.arguments?.[1] || !await followed(call.arguments[1])) return node.parent;
  }

  // A constructor or prototype that is read by name out of a pattern is refused as a read of it.
  const taken = new Set<number>();
  const todo: Node[] = [...open];
  const follow = (name: Node): Node | undefined => {
    if (name.kind !== SyntaxKind.Identifier) return name;
    const id = symbolOf.get(name);
    if (id === undefined || taken.has(id)) return undefined;
    taken.add(id);
    todo.push(...bySymbol.get(id)!.filter((use) => use !== name), ...byText.get((name as Identifier).text) ?? []);
    return undefined;
  };
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (due()) await turn();
    count();
    const value = wrapped(node);
    const parent = loose(value.parent);
    // A member of the value.
    if ((parent.kind === SyntaxKind.PropertyAccessExpression || parent.kind === SyntaxKind.ElementAccessExpression)
      && parent.expression === value) {
      const member = wrapped(value.parent);
      const key = parent.kind === SyntaxKind.PropertyAccessExpression ? parent.name!
        : bare((value.parent as ElementAccessExpression).argumentExpression);
      // Undefined for a key that is not a literal.
      const name = loose(key).text !== undefined && (parent.kind === SyntaxKind.PropertyAccessExpression
        || key.kind === SyntaxKind.StringLiteral || key.kind === SyntaxKind.NumericLiteral) ? loose(key).text : undefined;
      const up = loose(member.parent);
      const written = target(member) || up.kind === SyntaxKind.DeleteExpression
        || ((up.kind === SyntaxKind.PrefixUnaryExpression || up.kind === SyntaxKind.PostfixUnaryExpression)
          && (up.operator === SyntaxKind.PlusPlusToken || up.operator === SyntaxKind.MinusMinusToken));
      // A write of another member leaves the built-in's own as they are.
      if (written && (name === undefined || members.has(name) || LEADING.has(name))) return value.parent;
      if (name !== undefined && SAME.has(name)) todo.push(member);
      continue;
    }
    // The key of another access.
    if (parent.kind === SyntaxKind.ElementAccessExpression) continue;
    switch (parent.kind) {
      case SyntaxKind.BinaryExpression: {
        const { left, right, operatorToken: { kind } } = value.parent as BinaryExpression;
        if (assigns(kind)) {
          // A variable that had the value is given another.
          if (value === left || ARITHMETIC_ASSIGN.has(kind) || kind === SyntaxKind.PlusEqualsToken) continue;
          if (value === right) {
            const escaped = follow(bare(left));
            if (escaped) return escaped;
            todo.push(value.parent);
          }
        } else if (EITHER.has(kind)) todo.push(value.parent);
        continue;
      }
      case SyntaxKind.ConditionalExpression:
        if (parent.condition !== value) todo.push(value.parent);
        continue;
      case SyntaxKind.VariableDeclaration: {
        if (parent.initializer !== value) continue;
        const statement = loose(value.parent.parent.parent);
        if (statement.modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)) return value.parent;
        if (follow(parent.name!)) return value.parent;
        continue;
      }
      case SyntaxKind.CallExpression:
      case SyntaxKind.NewExpression: {
        const callee = parent.expression!;
        if (callee === value) {
          // `x.valueOf()` gives `x` again.
          if (loose(callee).kind === SyntaxKind.PropertyAccessExpression && loose(loose(callee).name!).text === 'valueOf') todo.push(value.parent);
          continue;
        }
        const called = loose(callee);
        if (callee.kind === SyntaxKind.Identifier && PURE.has(called.text!)) continue;
        if (called.kind === SyntaxKind.PropertyAccessExpression) {
          const on = (called.expression as Identifier).text;
          if (on === 'Math' || (on === 'Number' && (called.name as Identifier).text.startsWith('is'))) continue;
        }
        if (searched !== 'Math' || (called.name && WRITING.has((called.name as Identifier).text))) return value.parent;
        continue;
      }
      default:
        if (CONSUMING.has(parent.kind) || searched === 'Math') continue;
        return value.parent;
    }
  }
  return undefined;
}
