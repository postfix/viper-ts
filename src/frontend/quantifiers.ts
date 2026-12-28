// `forall(i, start, end, condition)` and `exists`, the two forms of a clause that are no calls
// (doc/viper-ts-quantifiers-design.md, "Syntax").
import {
  SyntaxKind, type BinaryExpression, type CallExpression, type ConditionalExpression, type ElementAccessExpression, type Identifier, type Node,
  type NumericLiteral, type ParenthesizedExpression, type PrefixUnaryExpression, type PropertyAccessExpression,
} from 'typescript/ast';
import type { ConstantUse } from './constants.ts';
import { checkExpression, kindOf, type ExpressionContext, type ExpressionType } from './subset.ts';
import { quantifierOf, type Quantifier } from '../lower/lower.ts';
import { isArray } from '../values.ts';

// Names that a bound name cannot take, beside those that the clause can see. The reserved words of JavaScript
// that the parser reads as a name are among them.
const NOT_BOUND = new Set(['result', 'old', 'forall', 'exists', 'undefined', 'NaN', 'Infinity', 'Math', 'Number', 'Object', 'eval',
  'arguments', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'implements', 'import', 'in',
  'instanceof', 'interface', 'let', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'static',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield']);

// Of the source that a message quotes.
const MAX_QUOTED = 80;
const shape = (kind: Quantifier) => `write ${kind}(i, start, end, condition)`;
const POSITION = 'forall and exists can stand only as a clause, a side of && or ||, or a branch of ? :';
const NESTED = 'a quantifier can hold only one more of the same kind, as its whole body';
const BOUND = 'a range bound must be a literal, a.length or a number variable, plus or minus a literal';
const MAX_ARRAYS = 4;

const COMPARISONS = new Set([SyntaxKind.EqualsEqualsEqualsToken, SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.LessThanToken, SyntaxKind.LessThanEqualsToken, SyntaxKind.GreaterThanToken, SyntaxKind.GreaterThanEqualsToken]);

function unwrapped(node: Node): Node {
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
  return node;
}

const nameOf = (node: Node): string | undefined => {
  const inner = unwrapped(node);
  return inner.kind === SyntaxKind.Identifier ? (inner as Identifier).text : undefined;
};

/** What the names of the clause mean, without rejecting any. */
export interface ClauseNames {
  /** A parameter or a local that the clause can see. */
  type(name: string): ExpressionType | undefined;
  /** The type of `result`, where the clause can name it. */
  result: ExpressionType | undefined;
  constant(name: string): ConstantUse | undefined;
  /** Whether `forall` or `exists` names a function or a variable of a module at the target. */
  taken(name: Quantifier): boolean;
}

/** The quantifiers of one clause, for its check. */
export function quantifiers(root: Node, names: ClauseNames, reject: (message: string) => void) {
  // The calls that stand where a quantifier can stand.
  const allowed = new Set<Node>();
  const todo = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    node = unwrapped(node);
    if (node.kind === SyntaxKind.CallExpression) allowed.add(node);
    else if (node.kind === SyntaxKind.ConditionalExpression) {
      const { whenTrue, whenFalse } = node as ConditionalExpression;
      todo.push(whenTrue, whenFalse);
    } else if (node.kind === SyntaxKind.BinaryExpression) {
      const { left, right, operatorToken } = node as BinaryExpression;
      if (operatorToken.kind === SyntaxKind.AmpersandAmpersandToken || operatorToken.kind === SyntaxKind.BarBarToken) {
        todo.push(left, right);
      }
    }
  }

  const bound = new Set<string>();
  // The uses of a bound name that have an accepted form, each with whether it is compared with a number variable.
  const uses = new Map<Node, boolean>();
  // The bound names that read an array, and the arrays that are read by one.
  const reading = new Set<string>();
  const arrays = new Set<string>();
  let rejections = 0;
  const reported = new Set<string>();
  const report = (message: string) => {
    rejections += 1;
    if (!reported.has(message)) reject(message);
    reported.add(message);
  };

  const whole = (constant: ConstantUse | undefined) => constant !== undefined && !('problem' in constant)
    && constant.type === 'number' && Number.isInteger(constant.value);

  // The operand of a `-`, or the node itself: one `-` can stand before a literal or the name of a constant.
  const unsigned = (node: Node): Node => {
    node = unwrapped(node);
    if (node.kind !== SyntaxKind.PrefixUnaryExpression) return node;
    const { operator, operand } = node as PrefixUnaryExpression;
    return operator === SyntaxKind.MinusToken ? unwrapped(operand) : node;
  };

  // What a name that is no parameter, local or bound name means in the file, when it is a variable of a module.
  const constantAt = (node: Node): ConstantUse | undefined => {
    const name = nameOf(node);
    return name !== undefined && !bound.has(name) && names.type(name) === undefined ? names.constant(name) : undefined;
  };

  const integer = (node: Node): boolean => {
    const inner = unsigned(node);
    if (inner.kind === SyntaxKind.NumericLiteral) return Number.isInteger(Number((inner as NumericLiteral).text));
    return whole(constantAt(inner));
  };

  // A constant that the clause cannot use, which its own message says.
  const unusable = (node: Node): Node | undefined => {
    const constant = constantAt(unsigned(node));
    return constant && 'problem' in constant ? unsigned(node) : undefined;
  };

  // An index term: an integer, `a.length` or a number variable, or one of these plus or minus an integer. With
  // `unknown` a name that means nothing stands in it, which the check of the expression reports.
  function indexTerm(node: Node, outer: boolean): { variable: boolean; unknown?: Node } | undefined {
    node = unwrapped(node);
    if (node.kind === SyntaxKind.BinaryExpression) {
      const { left, right, operatorToken } = node as BinaryExpression;
      const plus = operatorToken.kind === SyntaxKind.PlusToken || operatorToken.kind === SyntaxKind.MinusToken;
      if (!plus || unwrapped(left).kind === SyntaxKind.BinaryExpression) return undefined;
      const refused = unusable(right);
      if (refused) return { variable: false, unknown: refused };
      return integer(right) ? indexTerm(left, outer) : undefined;
    }
    if (integer(node)) return { variable: false };
    const refused = unusable(node);
    if (refused) return { variable: false, unknown: refused };
    if (node.kind === SyntaxKind.PropertyAccessExpression) {
      const { expression, name, questionDotToken } = node as PropertyAccessExpression;
      const array = nameOf(expression);
      if (questionDotToken || array === undefined || (name as Identifier).text !== 'length') return undefined;
      const type = names.type(array);
      if (type === undefined) return { variable: false, unknown: node };
      return isArray(kindOf(type)) ? { variable: false } : undefined;
    }
    const name = nameOf(node);
    if (name === undefined) return undefined;
    if (bound.has(name)) return outer ? { variable: false } : undefined;
    const type = name === 'result' ? names.result : names.type(name);
    if (type !== undefined) return type === 'number' ? { variable: true } : undefined;
    return names.constant(name) === undefined ? { variable: false, unknown: node } : undefined;
  }

  // Whether `name` stands in the expression as a name, not as that of a field.
  function mentions(root: Node, name: string): boolean {
    const parts = [root];
    for (let part = parts.pop(); part; part = parts.pop()) {
      if (part.kind === SyntaxKind.Identifier) {
        if ((part as Identifier).text === name) return true;
      } else if (part.kind === SyntaxKind.PropertyAccessExpression) parts.push((part as PropertyAccessExpression).expression);
      else part.forEachChild((child) => { parts.push(child); });
    }
    return false;
  }

  // A part of the clause for a message: on one line, control and format characters escaped, and cut.
  function quoted(text: string): string {
    let found = '';
    for (const character of text.replace(/\s+/g, ' ')) {
      const shown = /[\p{Cc}\p{Cf}]/u.test(character) ? `\\u${character.codePointAt(0)!.toString(16).padStart(4, '0')}` : character;
      if (found.length + shown.length > MAX_QUOTED) return `${found}...`;
      found += shown;
    }
    return found;
  }

  // Notes the accepted uses of the bound names in the condition, and refuses the others that have a message
  // of their own.
  function scan(condition: Node): void {
    const nodes = [condition];
    for (let node = nodes.pop(); node; node = nodes.pop()) {
      if (node.kind === SyntaxKind.ElementAccessExpression) {
        const { expression, argumentExpression } = node as ElementAccessExpression;
        const index = unwrapped(argumentExpression);
        const name = nameOf(index);
        if (name !== undefined && bound.has(name)) {
          uses.set(index, false);
          reading.add(name);
          const array = nameOf(expression);
          if (array !== undefined && !arrays.has(array)) {
            arrays.add(array);
            if (arrays.size === MAX_ARRAYS + 1) report(`a clause can name at most ${MAX_ARRAYS} arrays under its bound names`);
          }
        } else {
          const inside = [index];
          let mentions = false;
          for (let part = inside.pop(); part; part = inside.pop()) {
            const found = nameOf(part);
            if (found !== undefined && bound.has(found)) {
              mentions = true;
              if (!uses.has(part)) uses.set(part, false);
            }
            if (part.kind === SyntaxKind.PropertyAccessExpression) inside.push((part as PropertyAccessExpression).expression);
            else part.forEachChild((child) => { inside.push(child); });
          }
          if (mentions) {
            const file = node.getSourceFile();
            report(`${quoted(file.text.slice(node.getStart(file), node.end))} is not supported under a quantifier; compare two bound `
              + 'names, as in forall(i, ..., ..., forall(j, i + 1, ..., ...))');
            // Only the outermost refused access is told: what is inside its index is not looked at again.
            nodes.push(expression);
            continue;
          }
        }
      }
      if (node.kind === SyntaxKind.BinaryExpression) {
        const { left, right, operatorToken } = node as BinaryExpression;
        if (COMPARISONS.has(operatorToken.kind)) {
          for (const [one, other] of [[left, right], [right, left]] as const) {
            const name = nameOf(one);
            if (name === undefined || !bound.has(name)) continue;
            const second = nameOf(other);
            if (second !== undefined && bound.has(second)) {
              if (second !== name) uses.set(unwrapped(one), false);
              continue;
            }
            const term = indexTerm(other, false);
            if (term && !term.unknown) uses.set(unwrapped(one), term.variable);
          }
        }
      }
      // An inner quantifier scans its own condition, when both names are bound.
      if (node.kind === SyntaxKind.CallExpression && quantifierOf((node as CallExpression).expression)) continue;
      node.forEachChild((child) => { nodes.push(child); });
    }
  }

  return {
    /** The type of a bound name where `node` uses it, or nothing when `node` names no bound name. */
    identifier(node: Identifier, checks: { count: number }): { type: ExpressionType | undefined } | undefined {
      if (!bound.has(node.text)) return undefined;
      const compared = uses.get(node);
      // Without a type, nothing around a refused use is checked.
      if (compared === undefined) {
        report(`${node.text} can only be an index, as in a[i], or be compared with an index`);
        return { type: undefined };
      }
      // The comparison has a check of its own, on the number variable.
      if (compared) checks.count += 1;
      return { type: 'number' };
    },

    call(context: ExpressionContext, node: CallExpression, kind: Quantifier, depth: number): ExpressionType | undefined {
      if (!allowed.has(node)) {
        report(bound.size > 0 ? NESTED : POSITION);
        return undefined;
      }
      const { questionDotToken, typeArguments, arguments: args } = node;
      const [first, start, end, condition] = args;
      if (args.some(({ kind: of }) => of === SyntaxKind.ArrowFunction || of === SyntaxKind.FunctionExpression)) {
        report(`${shape(kind)}; a clause has no function expression`);
        return undefined;
      }
      if (questionDotToken || typeArguments || args.length !== 4 || first!.kind !== SyntaxKind.Identifier) {
        report(shape(kind));
        return undefined;
      }
      if (names.type(kind) !== undefined || names.taken(kind)) {
        report(`${kind} is a form of a clause here and cannot also name a variable or a function`);
        return undefined;
      }
      const name = (first as Identifier).text;
      const constant = names.constant(name);
      if (NOT_BOUND.has(name) || bound.has(name) || names.type(name) !== undefined || (constant && !('problem' in constant))) {
        report(`${name} is already a name here`);
        return undefined;
      }

      const range = (term: Node): boolean => {
        // The bounds do not see the name that the form binds.
        if (mentions(term, name)) {
          report(`${name} is not allowed here`);
          return false;
        }
        const found = indexTerm(term, true);
        if (!found) {
          report(BOUND);
          return false;
        }
        const inside = [term];
        for (let part = inside.pop(); part; part = inside.pop()) {
          const used = nameOf(part);
          if (used !== undefined && bound.has(used)) uses.set(unwrapped(part), false);
          if (part.kind === SyntaxKind.PropertyAccessExpression) inside.push((part as PropertyAccessExpression).expression);
          else part.forEachChild((child) => { inside.push(child); });
        }
        const type = checkExpression(context, found.unknown ?? term, depth + 1);
        if (type !== undefined && (found.unknown || type !== 'number')) report(BOUND);
        // The rules of the whole term, when a part of it was unknown, are those of a refused clause.
        return !found.unknown && type === 'number';
      };
      const ranges = [range(start!), range(end!)];
      if (ranges.includes(false)) return undefined;

      const before = rejections;
      bound.add(name);
      scan(condition!);
      const inner = unwrapped(condition!);
      if (inner.kind === SyntaxKind.CallExpression && bound.size === 1
        && quantifierOf((inner as CallExpression).expression) === kind) allowed.add(inner);
      const type = checkExpression(context, condition!, depth + 1);
      bound.delete(name);
      if (type !== undefined && type !== 'boolean') report('a clause must be boolean');
      if (rejections === before && !reading.has(name)) report(`${name} reads no array`);
      reading.delete(name);
      context.used.add(kind, node);
      return type === 'boolean' ? 'boolean' : undefined;
    },
  };
}
