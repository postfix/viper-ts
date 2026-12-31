// What can reach a built-in through a key. Every object gives `Object` or another constructor under the key
// `constructor`, whatever its type says, so a value that is read by a key that cannot be followed counts as the
// built-in itself. It may be computed with and its members may be read by their names. Where it is written, or
// escapes to code or to a place where it can be written, the search refuses.
import {
  SyntaxKind, type BinaryExpression, type ElementAccessExpression, type Identifier, type Node, type PropertyAccessExpression,
  type SourceFile,
} from 'typescript/ast';
import { isIntersectionType, isUnionType, SignatureKind, TypeFlags } from 'typescript/async';
import type { Checker, Type } from 'typescript/async';
import { inEmittedHelper } from './helpers.ts';
import { count, due, turn, type Intrinsic } from './math.ts';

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

// Whether the value goes no further where it stands. A tag gets the values of its template as they are.
export const consumed = (value: Node) => CONSUMING.has(value.parent.kind)
  && !(value.parent.kind === SyntaxKind.TemplateSpan && value.parent.parent.parent.kind === SyntaxKind.TaggedTemplateExpression);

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

// The node above, as what runs sees it: the name of a member that is computed, and what a class extends, run
// outside the member and the class.
export const outer = (node: Node): Node => (node.parent.kind === SyntaxKind.ComputedPropertyName ? node.parent.parent.parent : node.parent);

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

// Whether the value is written with a cast, which says nothing of what it is. `as const` changes no type.
export function isCast(node: Node): boolean {
  let at = node;
  while (at.kind === SyntaxKind.ParenthesizedExpression || at.kind === SyntaxKind.NonNullExpression
    || at.kind === SyntaxKind.SatisfiesExpression) at = loose(at).expression!;
  if (at.kind !== SyntaxKind.AsExpression && at.kind !== SyntaxKind.TypeAssertionExpression) return false;
  const { type } = at as unknown as { type: Node };
  const file = at.getSourceFile();
  return file.text.slice(type.getStart(file), type.end) !== 'const';
}

// Whether every value of the type is a key that leads neither to a constructor nor to a prototype.
export async function harmlessKey(type: Type): Promise<boolean> {
  if (isUnionType(type)) {
    for (const part of await type.getTypes()) if (!await harmlessKey(part)) return false;
    return true;
  }
  if (type.flags & (TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike)) return true;
  return !!(type.flags & TypeFlags.StringLiteral) && !LEADING.has(String((type as unknown as { value: string }).value));
}

export async function reachedThroughKeys(
  checker: Checker, file: SourceFile, nodes: readonly Node[], searched: Intrinsic, members: ReadonlySet<string>,
  lied: () => Promise<(parameter: Node) => boolean>,
): Promise<Node | undefined> {
  const accesses: Node[] = [];
  const reflect: Node[] = [];
  const descriptors: Node[] = [];
  for (const node of nodes) {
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

  // Whether one can see that the value need not have a type of harmless keys.
  async function lie(value: Node): Promise<boolean> {
    if (isCast(value)) return true;
    const type = await checker.getTypeAtLocation(value);
    return !type || !await harmlessKey(type);
  }

  // Whether the value is written as a key that leads nowhere.
  async function written(node: Node, seen: Set<number>): Promise<boolean> {
    if (isCast(node)) return false;
    const at = bare(node);
    const parts = loose(at);
    switch (at.kind) {
      case SyntaxKind.StringLiteral:
      case SyntaxKind.NoSubstitutionTemplateLiteral:
        return !LEADING.has(parts.text!);
      case SyntaxKind.ConditionalExpression:
        return await written(parts.whenTrue!, seen) && written(parts.whenFalse!, seen);
      case SyntaxKind.PropertyAccessExpression:
        return (parts.expression as Identifier).text === 'Symbol' || numeric(at);
      case SyntaxKind.Identifier:
        return await holds(at, written, new Set(seen), true) || numeric(at);
      default:
        return numeric(at);
    }
  }

  // Whether the key is known to lead neither to a constructor nor to a prototype: by the text, or by its type
  // where nothing one step away shows that the type is not that of the value.
  async function followed(node: Node): Promise<boolean> {
    if (await written(node, new Set())) return true;
    if (isCast(node)) return false;
    const at = bare(node);
    if (at.kind === SyntaxKind.ConditionalExpression) return await followed(loose(at).whenTrue!) && followed(loose(at).whenFalse!);
    if (await lie(at)) return false;
    if (at.kind !== SyntaxKind.Identifier) return true;
    const id = symbolOf.get(at);
    if (id === undefined) return false;
    for (const use of bySymbol.get(id)!) {
      if (due()) await turn();
      count();
      const parent = loose(use.parent);
      if (parent.name === use && (parent.kind === SyntaxKind.VariableDeclaration || parent.kind === SyntaxKind.Parameter)) {
        if (parent.initializer && await lie(parent.initializer)) return false;
        if (parent.kind === SyntaxKind.Parameter && (await lied())(use.parent)) return false;
      } else if (parent.kind === SyntaxKind.BinaryExpression) {
        const { left, right, operatorToken: { kind } } = use.parent as BinaryExpression;
        if (left === use && assigns(kind) && await lie(right)) return false;
      }
    }
    return true;
  }

  // Whether a value of the type can be a function or an object that a built-in is.
  async function holdsBuiltin(type: Type, seen: Set<number> = new Set()): Promise<boolean> {
    if (seen.has(type.id)) return false;
    seen.add(type.id);
    if (isUnionType(type) || isIntersectionType(type)) {
      for (const part of await type.getTypes()) if (await holdsBuiltin(part, seen)) return true;
      return false;
    }
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.TypeParameter
      | TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution)) return true;
    if (!(type.flags & TypeFlags.Object)) return false;
    const name = (await type.getSymbol())?.name;
    if (name === 'Object' || name === 'Function') return true;
    if ((await checker.getSignaturesOfType(type, SignatureKind.Call)).length > 0
      || (await checker.getSignaturesOfType(type, SignatureKind.Construct)).length > 0) return true;
    for (const { valueType } of await checker.getIndexInfosOfType(type)) if (await holdsBuiltin(valueType, seen)) return true;
    // `{}` holds anything.
    return (await checker.getPropertiesOfType(type)).length === 0 && (await checker.getIndexInfosOfType(type)).length === 0;
  }

  // Whether what is read can be a built-in by its type: also by the type of the place that takes it.
  async function readsBuiltin(access: Node): Promise<boolean> {
    // A JavaScript file declares no types: what the compiler guesses there is nothing to rest on.
    if (!/\.[cm]?tsx?$/.test(file.fileName)) return true;
    let at = access;
    while (at.parent.kind !== SyntaxKind.SourceFile && bare(at.parent) === bare(at)) {
      at = at.parent;
      if (at.kind === SyntaxKind.AsExpression || at.kind === SyntaxKind.TypeAssertionExpression) return true;
    }
    const parent = loose(at.parent);
    const taker = parent.kind === SyntaxKind.VariableDeclaration && parent.initializer === at ? parent.name
      : parent.kind === SyntaxKind.BinaryExpression && (at.parent as BinaryExpression).right === at
        && assigns((at.parent as BinaryExpression).operatorToken.kind) ? (at.parent as BinaryExpression).left : undefined;
    for (const node of taker ? [access, taker] : [access]) {
      const type = await checker.getTypeAtLocation(node);
      // Nothing but `undefined`, `null` or `never` is what the compiler says where it has no type.
      if (!type || type.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Never) || await holdsBuiltin(type)) return true;
    }
    return false;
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
    if (await followed(argumentExpression) || await made(expression, new Set()) || !await readsBuiltin(node)) continue;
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

  // No key of an object gives `Math`: a value that only goes somewhere cannot bring it there.
  const escaped = (node: Node) => (searched === 'Math' ? undefined : node);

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
            const to = follow(bare(left));
            if (to && escaped(to)) return to;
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
        if (statement.modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword) && escaped(value.parent)) return value.parent;
        if (follow(parent.name!) && escaped(value.parent)) return value.parent;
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
        // What a value read by a run-time name is handed to, a tag too, is at a listed place.
        if (CONSUMING.has(parent.kind) || searched === 'Math') continue;
        return value.parent;
    }
  }
  return undefined;
}
