// `Math` (doc/viper-ts-m5-rest-design.md, "Math"): the accepted functions and constants, which `Math` the name
// means, and the search of the project for code that changes it.
import {
  SyntaxKind, type BinaryExpression, type BindingElement, type ExportSpecifier, type Identifier, type Node,
  type PropertyAccessExpression, type ShorthandPropertyAssignment, type SourceFile,
} from 'typescript/ast';
import { SymbolFlags, type Checker, type Symbol } from 'typescript/async';

/** By function, the smallest and the largest number of arguments. */
export const MATH_FUNCTIONS: ReadonlyMap<string, readonly [number, number]> = new Map([
  ...['abs', 'floor', 'ceil', 'trunc', 'round', 'sign'].map((name): [string, [number, number]] => [name, [1, 1]]),
  ['max', [0, 16]], ['min', [0, 16]],
]);
export const MATH_CONSTANTS: ReadonlySet<string> = new Set(['E', 'LN10', 'LN2', 'LOG10E', 'LOG2E', 'PI', 'SQRT1_2', 'SQRT2']);
// ECMA-262 leaves their values to the implementation.
const APPROXIMATED = new Set(['acos', 'acosh', 'asin', 'asinh', 'atan', 'atanh', 'atan2', 'cbrt', 'cos', 'cosh', 'exp',
  'expm1', 'hypot', 'log', 'log1p', 'log2', 'log10', 'pow', 'sin', 'sinh', 'tan', 'tanh']);
// What the library declares on `Math` itself.
const MEMBERS = new Set([...APPROXIMATED, ...MATH_FUNCTIONS.keys(), ...MATH_CONSTANTS,
  'random', 'clz32', 'imul', 'fround', 'f16round', 'sqrt', 'sumPrecise']);

/** Why a call of `Math.<name>` that is not accepted is refused. */
export const refusedCall = (name: string) => (APPROXIMATED.has(name) ? `Math.${name} has no exact meaning in ECMAScript`
  : `Math.${name} is not supported`);

/** Whether a file of the program is one of the library files of the compiler. */
export type IsLibrary = (path: string) => Promise<boolean>;

const pathsOf = (symbol: Symbol) => symbol.declarations.map((declaration) => declaration.path);

// `Math` of the library: no file of the project or of a package declares it, or adds to it.
async function isLibraryMath(symbol: Symbol | undefined, isLibrary: IsLibrary): Promise<boolean> {
  if (symbol?.name !== 'Math' || symbol.declarations.length === 0) return false;
  for (const path of new Set(pathsOf(symbol))) if (!await isLibrary(path)) return false;
  return true;
}

// Without recursion, as expressions nest freely.
function nodesOf(root: Node, wanted: (node: Node) => boolean, skip: (node: Node) => boolean = () => false): Node[] {
  const found: Node[] = [];
  const todo: Node[] = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (skip(node)) continue;
    if (wanted(node)) found.push(node);
    const children: Node[] = [];
    node.forEachChild((child) => { children.push(child); });
    for (let i = children.length - 1; i >= 0; i--) todo.push(children[i]!);
  }
  return found;
}

/** The positions of the identifiers `Math` under `root` that mean the `Math` of the library. */
export async function libraryMaths(checker: Checker, isLibrary: IsLibrary, root: Node): Promise<Set<number>> {
  const found = nodesOf(root, (node) => node.kind === SyntaxKind.Identifier && (node as Identifier).text === 'Math') as Identifier[];
  if (found.length === 0) return new Set();
  const symbols = await checker.getSymbolAtLocation(found);
  const result = new Set<number>();
  for (const [i, node] of found.entries()) if (await isLibraryMath(symbols[i], isLibrary)) result.add(node.pos);
  return result;
}

/** Whether `Math` in a clause of the function `at` would be read as another value by the compiler. */
export const mathIsHidden = async (checker: Checker, isLibrary: IsLibrary, at: Node): Promise<boolean> =>
  !await isLibraryMath(await checker.resolveName('Math', SymbolFlags.Value | SymbolFlags.Alias, at), isLibrary);

// The search. The names under which the global object is known.
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self', 'global', 'frames', 'top', 'parent']);
const OF_OBJECT = new Set(Object.getOwnPropertyNames(Object.prototype));

const modifiersOf = (node: Node): Node[] => [...(node as unknown as { modifiers?: Iterable<Node> }).modifiers ?? []];

// Code that the JavaScript does not have: types, and what is only declared.
const ambient = (node: Node) => (node.kind >= SyntaxKind.FirstTypeNode && node.kind <= SyntaxKind.LastTypeNode)
  || node.kind === SyntaxKind.InterfaceDeclaration || node.kind === SyntaxKind.TypeAliasDeclaration
  || modifiersOf(node).some(({ kind }) => kind === SyntaxKind.DeclareKeyword);

const isAssignment = (kind: SyntaxKind) => kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment;

// Whether the property access `node` is written: by an assignment, also inside a pattern, `++`, `--` or `delete`,
// or as the target of a loop.
function written(node: Node): boolean {
  for (;;) {
    const parent = node.parent;
    switch (parent.kind) {
      case SyntaxKind.ParenthesizedExpression:
      case SyntaxKind.AsExpression:
      case SyntaxKind.SatisfiesExpression:
      case SyntaxKind.TypeAssertionExpression:
      case SyntaxKind.NonNullExpression:
      case SyntaxKind.ArrayLiteralExpression:
      case SyntaxKind.ObjectLiteralExpression:
      case SyntaxKind.SpreadElement:
      case SyntaxKind.SpreadAssignment:
        break;
      case SyntaxKind.PropertyAssignment:
        if ((parent as unknown as { initializer: Node }).initializer !== node) return false;
        break;
      case SyntaxKind.BinaryExpression: {
        const { left, operatorToken } = parent as BinaryExpression;
        return left === node && isAssignment(operatorToken.kind);
      }
      case SyntaxKind.ForOfStatement:
      case SyntaxKind.ForInStatement:
        return (parent as unknown as { initializer: Node }).initializer === node;
      case SyntaxKind.DeleteExpression:
        return true;
      case SyntaxKind.PrefixUnaryExpression:
      case SyntaxKind.PostfixUnaryExpression: {
        const { operator } = parent as unknown as { operator: SyntaxKind };
        return operator === SyntaxKind.PlusPlusToken || operator === SyntaxKind.MinusMinusToken;
      }
      default:
        return false;
    }
    node = parent;
  }
}

// The property access of which `node` is the object, when it reads or calls a property directly.
function directRead(node: Node): PropertyAccessExpression | undefined {
  const access = node.parent as PropertyAccessExpression;
  if (access.kind !== SyntaxKind.PropertyAccessExpression || access.expression !== node || access.questionDotToken) return;
  return written(access) ? undefined : access;
}

/** The names of the global object that `file` itself declares with `declare`, which the walk skips. */
export function declaredGlobals(file: SourceFile): string[] {
  const declarations = nodesOf(file, (node) => node.kind === SyntaxKind.VariableDeclaration && GLOBAL_OBJECTS.has(
    (node as unknown as { name: Identifier }).name.text) && ambient(node.parent.parent));
  return declarations.map((node) => (node as unknown as { name: Identifier }).name.text);
}

/**
 * The first place in `file` that can change `Math` or give the global object to other code, by the rules of the
 * design "A changed Math". `this` at the top of a file without imports and exports is the global object.
 */
export async function mathChangeIn(
  checker: Checker, isLibrary: IsLibrary, file: SourceFile, declared: ReadonlySet<string>,
): Promise<Node | undefined> {
  const script = !file.statements.some((statement) => statement.kind === SyntaxKind.ImportDeclaration
    || statement.kind === SyntaxKind.ExportDeclaration || statement.kind === SyntaxKind.ExportAssignment
    || modifiersOf(statement).some(({ kind }) => kind === SyntaxKind.ExportKeyword));
  // `this` that no function or class gives its own value.
  const topThis = (node: Node) => {
    for (let at = node.parent; at.kind !== SyntaxKind.SourceFile; at = at.parent) {
      if (at.kind === SyntaxKind.FunctionDeclaration || at.kind === SyntaxKind.FunctionExpression
        || at.kind === SyntaxKind.ClassDeclaration || at.kind === SyntaxKind.ClassExpression
        || at.kind === SyntaxKind.MethodDeclaration || at.kind === SyntaxKind.Constructor
        || at.kind === SyntaxKind.GetAccessor || at.kind === SyntaxKind.SetAccessor) return false;
    }
    return true;
  };
  const nodes = nodesOf(file, (node) => {
    if (node.kind === SyntaxKind.Identifier) {
      const { text } = node as Identifier;
      return text === 'Math' || GLOBAL_OBJECTS.has(text);
    }
    if (node.kind === SyntaxKind.ThisKeyword) return script && topThis(node);
    return (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral)
      && (node as unknown as { text: string }).text === 'Math';
  }, ambient);
  if (nodes.length === 0) return;
  const symbols = await checker.getSymbolAtLocation(nodes);

  // Whether the identifier, which stands for a value, means the global object.
  const globalObject = async (node: Node, symbol: Symbol | undefined) => {
    if (node.kind === SyntaxKind.ThisKeyword || declared.has((node as Identifier).text)) return true;
    if (symbol === undefined || symbol.declarations.length === 0) return true;
    for (const path of new Set(pathsOf(symbol))) if (await isLibrary(path) || path.includes('/node_modules/') || path.endsWith('.d.ts')) return true;
    return false;
  };

  // `value` is `Math`: only a direct read or call of a member that the library declares on it.
  const changesMath = (value: Node) => {
    const access = directRead(value);
    return !access || !MEMBERS.has((access.name as Identifier).text);
  };
  // `value` is the global object: only a direct read of a property that the library declares as a global.
  const givesGlobal = async (value: Node): Promise<boolean> => {
    const access = directRead(value);
    if (!access) return true;
    const { text } = access.name as Identifier;
    if (text === 'Math') return changesMath(access);
    if (GLOBAL_OBJECTS.has(text)) return givesGlobal(access);
    if (OF_OBJECT.has(text)) return true;
    const symbol = await checker.getSymbolAtLocation(access.name);
    if (!symbol) return true;
    for (const path of new Set(pathsOf(symbol))) if (await isLibrary(path)) return false;
    return true;
  };

  for (const [i, node] of nodes.entries()) {
    let symbol = symbols[i];
    const parent = node.parent;
    if (node.kind === SyntaxKind.ThisKeyword) {
      if (await givesGlobal(node)) return node;
      continue;
    }
    // A module name is not a property.
    if (parent.kind === SyntaxKind.ImportDeclaration || parent.kind === SyntaxKind.ExportDeclaration) continue;
    const { text } = node as Identifier;
    const access = parent as PropertyAccessExpression;
    const isName = parent.kind === SyntaxKind.PropertyAccessExpression && access.name === node;
    // `{ Math }` names a property, and its value is the variable behind it.
    if (parent.kind === SyntaxKind.ShorthandPropertyAssignment && (parent as ShorthandPropertyAssignment).name === node) {
      symbol = await checker.getShorthandAssignmentValueSymbol(parent);
    }
    // `export { Math as other }` gives the value away.
    if (parent.kind === SyntaxKind.ExportSpecifier && !(parent.parent.parent as unknown as { moduleSpecifier?: Node }).moduleSpecifier
      && ((parent as ExportSpecifier).propertyName ?? (parent as ExportSpecifier).name) === node) {
      symbol = await checker.resolveName(text, SymbolFlags.Value | SymbolFlags.Alias, node);
      if (text === 'Math' ? !symbol || await isGlobalMath(symbol) : await globalObject(node, symbol)) return node;
      continue;
    }
    if (parent.kind === SyntaxKind.BindingElement && (parent as BindingElement).propertyName === node) {
      // The key of a pattern reads a property that no symbol tells.
      if (text === 'Math') return node;
      continue;
    }
    if (text === 'Math') {
      // Another declaration of the name, and a property of a known other declaration, are not `Math`.
      if (symbol && !await isGlobalMath(symbol)) continue;
      if (isName) {
        // `globalThis.Math` is judged with the global object; a property that nothing declares can be it.
        if (!symbol) return node;
        continue;
      }
      if (node.kind !== SyntaxKind.Identifier || changesMath(node)) return node;
      continue;
    }
    // A string that is no key of a known declaration, and a property name: no reference to the global object.
    if (node.kind !== SyntaxKind.Identifier || isName) continue;
    if ((parent as { name?: Node }).name === node && parent.kind !== SyntaxKind.ShorthandPropertyAssignment) continue;
    if (await globalObject(node, symbol) && await givesGlobal(node)) return node;
  }
  return;

  async function isGlobalMath(symbol: Symbol): Promise<boolean> {
    if (symbol.name !== 'Math') return false;
    for (const path of new Set(pathsOf(symbol))) if (await isLibrary(path)) return true;
    return symbol.declarations.length === 0;
  }
}
