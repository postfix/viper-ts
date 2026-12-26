// `Math` (doc/viper-ts-m5-rest-design.md, "Math"): the accepted functions and constants, which `Math` the name
// means, and the search of the project for code that changes it.
import {
  NodeFlags, SyntaxKind, type BinaryExpression, type BindingElement, type ComputedPropertyName, type ElementAccessExpression,
  type Identifier, type Node,
  type PropertyAccessExpression, type PropertyAssignment, type ShorthandPropertyAssignment, type SourceFile,
} from 'typescript/ast';
import {
  isConditionalType, isIndexedAccessType, isSubstitutionType, isTypeParameter, isTypeReference, SymbolFlags, TypeFlags,
  type Checker, type Symbol, type Type,
} from 'typescript/async';

/** By function, the smallest and the largest number of arguments. */
export const MATH_FUNCTIONS: ReadonlyMap<string, readonly [number, number]> = new Map([
  ...['abs', 'sqrt', 'floor', 'ceil', 'trunc', 'round', 'sign'].map((name): [string, [number, number]] => [name, [1, 1]]),
  ['max', [0, 16]], ['min', [0, 16]],
]);
export const MATH_CONSTANTS: ReadonlySet<string> = new Set(['E', 'LN10', 'LN2', 'LOG10E', 'LOG2E', 'PI', 'SQRT1_2', 'SQRT2']);
// ECMA-262 leaves their values to the implementation.
const APPROXIMATED = new Set(['acos', 'acosh', 'asin', 'asinh', 'atan', 'atanh', 'atan2', 'cbrt', 'cos', 'cosh', 'exp',
  'expm1', 'hypot', 'log', 'log1p', 'log2', 'log10', 'pow', 'sin', 'sinh', 'tan', 'tanh']);
// What the library declares on `Math` itself.
const MEMBERS = new Set([...APPROXIMATED, ...MATH_FUNCTIONS.keys(), ...MATH_CONSTANTS,
  'random', 'clz32', 'imul', 'fround', 'f16round', 'sumPrecise']);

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

/** The identifiers `Math` under `root` that mean the `Math` of the library, by position and in source order. */
export async function libraryMaths(checker: Checker, isLibrary: IsLibrary, root: Node): Promise<Map<number, Identifier>> {
  const found = nodesOf(root, (node) => node.kind === SyntaxKind.Identifier && (node as Identifier).text === 'Math') as Identifier[];
  if (found.length === 0) return new Map();
  const symbols = await checker.getSymbolAtLocation(found);
  const result = new Map<number, Identifier>();
  for (const [i, node] of found.entries()) if (await isLibraryMath(symbols[i], isLibrary)) result.set(node.pos, node);
  return result;
}

/** Whether `Math` in a clause of the function `at` would be read as another value by the compiler. */
export const mathIsHidden = async (checker: Checker, isLibrary: IsLibrary, at: Node): Promise<boolean> =>
  !await isLibraryMath(await checker.resolveName('Math', SymbolFlags.Value | SymbolFlags.Alias, at), isLibrary);

// The search of the project (design "A changed Math"). It accepts only what it understands: each use of the word
// `Math`, of a name of the global object and of a value that has its type has to be of a listed form, and any
// other use refuses the file.

// The names under which the global object is known.
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self', 'global', 'frames', 'top', 'parent', 'defaultView', 'opener']);
const OF_OBJECT = new Set(Object.getOwnPropertyNames(Object.prototype));
// The names that a declaration without JavaScript must not take over: at run time they still mean the globals.
const WATCHED = new Set([...GLOBAL_OBJECTS, 'Math']);

const modifiersOf = (node: Node): Node[] => [...(node as unknown as { modifiers?: Iterable<Node> }).modifiers ?? []];
const declaredOnly = (node: Node) => modifiersOf(node).some(({ kind }) => kind === SyntaxKind.DeclareKeyword);

// What the compiler writes no JavaScript for: types, and statements with `declare`. A member of a class with
// `declare` is not one of them: the compiler writes its decorators.
function writesNothing(node: Node): boolean {
  switch (node.kind) {
    case SyntaxKind.InterfaceDeclaration:
    case SyntaxKind.TypeAliasDeclaration:
      return true;
    case SyntaxKind.HeritageClause:
      return (node as unknown as { token: SyntaxKind }).token === SyntaxKind.ImplementsKeyword;
    case SyntaxKind.VariableStatement:
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.ClassDeclaration:
    case SyntaxKind.ModuleDeclaration:
    case SyntaxKind.EnumDeclaration:
      return declaredOnly(node);
    // Its arguments are types; `extends f<T>` writes `f`.
    case SyntaxKind.ExpressionWithTypeArguments:
      return false;
    default:
      return node.kind >= SyntaxKind.FirstTypeNode && node.kind <= SyntaxKind.LastTypeNode;
  }
}

/** The names of `Math` and of the global object that `file` declares without JavaScript, as identifiers. */
export function declaredNames(file: SourceFile): Identifier[] {
  const statements = nodesOf(file, (node) => (writesNothing(node) && declaredOnly(node)));
  return statements.flatMap((statement) => nodesOf(statement, (node) => {
    const { name } = node as unknown as { name?: Identifier };
    return name?.kind === SyntaxKind.Identifier && WATCHED.has(name.text) && (node.kind === SyntaxKind.VariableDeclaration
      || node.kind === SyntaxKind.FunctionDeclaration || node.kind === SyntaxKind.ClassDeclaration
      || node.kind === SyntaxKind.ModuleDeclaration || node.kind === SyntaxKind.EnumDeclaration);
  }).map((node) => (node as unknown as { name: Identifier }).name));
}

const isAssignment = (kind: SyntaxKind) => kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment;

// Whether the expression `node` is written: by an assignment, also inside a pattern, `++`, `--` or `delete`, or as
// the target of a loop.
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

// The property access of which `node` is the object, when it reads or calls a named property directly.
function directRead(node: Node): PropertyAccessExpression | undefined {
  const access = node.parent as PropertyAccessExpression;
  if (access.kind !== SyntaxKind.PropertyAccessExpression || access.expression !== node || access.questionDotToken) return;
  return written(access) ? undefined : access;
}

// The expressions whose type can be that of the global object.
const VALUES = new Set([
  SyntaxKind.Identifier, SyntaxKind.ThisKeyword, SyntaxKind.PropertyAccessExpression, SyntaxKind.ElementAccessExpression,
  SyntaxKind.CallExpression, SyntaxKind.NewExpression, SyntaxKind.ConditionalExpression, SyntaxKind.BinaryExpression,
  SyntaxKind.AwaitExpression, SyntaxKind.YieldExpression, SyntaxKind.AsExpression, SyntaxKind.TypeAssertionExpression,
  SyntaxKind.TaggedTemplateExpression,
]);

const wraps = (kind: SyntaxKind) => kind === SyntaxKind.ParenthesizedExpression || kind === SyntaxKind.AsExpression
  || kind === SyntaxKind.SatisfiesExpression || kind === SyntaxKind.TypeAssertionExpression || kind === SyntaxKind.NonNullExpression;

// The outermost of the parentheses and casts around `node`, which write no JavaScript of their own.
function unwrapped(node: Node): Node {
  while (wraps(node.parent.kind)) node = node.parent;
  return node;
}

// Whether a property of this name of the global object leads neither to `Math` nor to the global object.
const harmless = (name: string) => name !== 'Math' && !GLOBAL_OBJECTS.has(name) && !OF_OBJECT.has(name);

const isFixed = (node: Node) => (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral
  || node.kind === SyntaxKind.NumericLiteral) && harmless((node as unknown as { text: string }).text);

/**
 * Whether the global object `value` stays inside the expression: `typeof`, a comparison with `undefined` or `null`,
 * or a fixed harmless name read, called, written, deleted or tested with `in` through it.
 */
function staysInside(value: Node): boolean {
  const node = unwrapped(value);
  const { parent } = node;
  switch (parent.kind) {
    case SyntaxKind.TypeOfExpression:
      return true;
    case SyntaxKind.PropertyAccessExpression: {
      const { expression, name } = parent as PropertyAccessExpression;
      return expression === node && harmless((name as Identifier).text);
    }
    case SyntaxKind.ElementAccessExpression: {
      const { expression, argumentExpression } = parent as ElementAccessExpression;
      return expression === node && isFixed(argumentExpression);
    }
    case SyntaxKind.BinaryExpression: {
      const { left, right, operatorToken: { kind } } = parent as BinaryExpression;
      if (kind === SyntaxKind.InKeyword) return right === node && isFixed(left);
      if (kind !== SyntaxKind.EqualsEqualsEqualsToken && kind !== SyntaxKind.ExclamationEqualsEqualsToken
        && kind !== SyntaxKind.EqualsEqualsToken && kind !== SyntaxKind.ExclamationEqualsToken) return false;
      const other = left === node ? right : left;
      return other.kind === SyntaxKind.NullKeyword || other.kind === SyntaxKind.Identifier && (other as Identifier).text === 'undefined';
    }
    default:
      return false;
  }
}

// Whether the string is the key by which a property is read or written: of an element access or of a pattern.
function isKey(string: Node): boolean {
  const node = unwrapped(string);
  const { parent } = node;
  if (parent.kind === SyntaxKind.ElementAccessExpression) return (parent as ElementAccessExpression).argumentExpression === node;
  const key = parent.kind === SyntaxKind.ComputedPropertyName ? parent : node;
  const element = key.parent as unknown as { kind: SyntaxKind; propertyName?: Node; name?: Node; parent: Node };
  if (element.kind === SyntaxKind.BindingElement) return element.propertyName === key;
  return element.kind === SyntaxKind.PropertyAssignment && element.name === key && written(element.parent);
}

// Whether `node`, of one of these kinds, is a value: not a name of a declaration or of a property.
function isValue(node: Node): boolean {
  if (!VALUES.has(node.kind)) return false;
  if (node.kind !== SyntaxKind.Identifier) return true;
  const parent = node.parent as unknown as { kind: SyntaxKind; name?: Node; propertyName?: Node; right?: Node };
  if (parent.kind === SyntaxKind.ShorthandPropertyAssignment) return true;
  if (parent.name === node || parent.propertyName === node || parent.right === node && parent.kind === SyntaxKind.QualifiedName) {
    return false;
  }
  return parent.kind !== SyntaxKind.ImportSpecifier && parent.kind !== SyntaxKind.ExportSpecifier;
}

/**
 * Whether a type is that of the global object, or holds it: a union, an intersection, a base or a type argument.
 * With another `name`, whether it is or holds the library type of that name.
 */
export function globalTypes(checker: Checker, isLibrary: IsLibrary, name = 'Window'): (type: Type) => Promise<boolean> {
  const known = new Map<number, Promise<boolean>>();
  const any = async (types: readonly Type[], seen: Set<number>) => {
    for (const type of types) if (await look(type, seen)) return true;
    return false;
  };
  async function look(type: Type, seen: Set<number>): Promise<boolean> {
    if (seen.has(type.id)) return false;
    seen.add(type.id);
    const symbol = await type.getSymbol();
    if (symbol?.name === 'globalThis' && symbol.declarations.length === 0) return true;
    if (symbol?.name === name) for (const path of new Set(pathsOf(symbol))) if (await isLibrary(path)) return true;
    if (type.isUnionType() || type.isIntersectionType()) return any(await type.getTypes(), seen);
    if (await any(await type.getAliasTypeArguments(), seen)) return true;
    if (isTypeReference(type) && await any(await checker.getTypeArguments(type), seen)) return true;
    if (isTypeParameter(type)) {
      const constraint = await checker.getConstraintOfTypeParameter(type);
      return constraint !== undefined && look(constraint, seen);
    }
    return any(await type.getBaseTypes() ?? [], seen);
  }
  return (type) => {
    let found = known.get(type.id);
    if (!found) known.set(type.id, found = look(type, new Set()));
    return found;
  };
}

export interface Search {
  checker: Checker;
  isLibrary: IsLibrary;
  isGlobalType: (type: Type) => Promise<boolean>;
  /** The symbols that some searched file declares without JavaScript. */
  declared: ReadonlySet<number>;
}

/**
 * The first place in `file` that can change `Math` or give the global object to other code. `this` at the top of a
 * file without imports and exports is the global object where the file runs as a script.
 */
export async function mathChangeIn({ checker, isLibrary, isGlobalType, declared }: Search, file: SourceFile): Promise<Node | undefined> {
  const nodes = nodesOf(file, () => true, writesNothing);
  // A decorator is read also on a declaration that the compiler does not write.
  for (const skipped of nodesOf(file, writesNothing)) {
    for (const decorator of nodesOf(skipped, (node) => node.kind === SyntaxKind.Decorator)) {
      nodes.push(...nodesOf(decorator, () => true, writesNothing));
    }
  }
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
  const values = nodes.filter(isValue);
  const types = new Map<Node, Type>();
  for (const [i, type] of (values.length > 0 ? await checker.getTypeAtLocation(values) : []).entries()) types.set(values[i]!, type);
  const holdsGlobal = async (node: Node) => {
    const type = types.get(node);
    return type !== undefined && isGlobalType(type);
  };

  // A declaration of the project itself, which the JavaScript has: not one of a library or of a package, and not one
  // that only says what exists.
  const own = async (symbol: Symbol | undefined) => {
    if (!symbol || symbol.declarations.length === 0 || declared.has(symbol.id)) return false;
    for (const path of new Set(pathsOf(symbol))) {
      if (path.includes('/node_modules/') || /\.d(\.[^./]+)?\.[cm]?ts$/.test(path) || await isLibrary(path)) return false;
    }
    return true;
  };
  // The symbols of the name. `{ Math }` names a property, and its value is the variable behind it.
  const meant = async (node: Node) => {
    const symbol = await checker.getSymbolAtLocation(node);
    if (node.parent.kind !== SyntaxKind.ShorthandPropertyAssignment || (node.parent as ShorthandPropertyAssignment).name !== node) {
      return [symbol];
    }
    return [symbol, await checker.getShorthandAssignmentValueSymbol(node.parent)];
  };
  const isOwn = async (node: Node) => {
    for (const symbol of await meant(node)) if (!await own(symbol)) return false;
    // In an assignment pattern a key reads a property of the value, whatever the pattern declares by its form.
    const { kind, parent } = node.parent;
    return !((kind === SyntaxKind.PropertyAssignment || kind === SyntaxKind.ShorthandPropertyAssignment)
      && (node.parent as PropertyAssignment).name === node && written(parent));
  };

  // Whether the value is one that the project itself builds, or an imported namespace or package object. Only of
  // such a value may a property `Math` be named: the type of any other, such as `this` in a function or the target
  // of an event, does not say whether it is the global object.
  const built = async (expression: Node, depth = 0): Promise<boolean> => {
    if (depth > 16) return false;
    while (wraps(expression.kind)) expression = (expression as unknown as { expression: Node }).expression;
    switch (expression.kind) {
      case SyntaxKind.ObjectLiteralExpression:
      case SyntaxKind.ClassExpression:
        return true;
      case SyntaxKind.NewExpression: {
        const made = (expression as unknown as { expression: Node }).expression;
        return made.kind === SyntaxKind.Identifier && built(made, depth + 1);
      }
      case SyntaxKind.PropertyAccessExpression: {
        const { expression: receiver, name } = expression as PropertyAccessExpression;
        return await built(receiver, depth + 1) && builtSymbol(await checker.getSymbolAtLocation(name), depth);
      }
      case SyntaxKind.Identifier:
        return builtSymbol(await checker.getSymbolAtLocation(expression), depth);
      default:
        return false;
    }
  };
  const builtSymbol = async (symbol: Symbol | undefined, depth: number): Promise<boolean> => {
    if (symbol && symbol.flags & SymbolFlags.Alias) {
      symbol = await checker.getAliasedSymbol(symbol);
      if (pathsOf(symbol).some((path) => path.includes('/node_modules/'))) return true;
    }
    if (!symbol || symbol.declarations.length === 0 || declared.has(symbol.id)) return false;
    for (const handle of symbol.declarations) {
      const declaration = await handle.resolve();
      if (!declaration) return false;
      const { initializer } = declaration as unknown as { initializer?: Node };
      switch (declaration.kind) {
        case SyntaxKind.SourceFile:
        case SyntaxKind.ClassDeclaration:
        case SyntaxKind.EnumDeclaration:
        case SyntaxKind.ModuleDeclaration:
          if (declaredOnly(declaration)) return false;
          break;
        // A `let` can get any value later.
        case SyntaxKind.VariableDeclaration:
          if (!(declaration.parent.flags & NodeFlags.Const) || !initializer || !await built(initializer, depth + 1)) return false;
          break;
        case SyntaxKind.PropertyAssignment:
        case SyntaxKind.PropertyDeclaration:
          if (!initializer || !await built(initializer, depth + 1)) return false;
          break;
        default:
          return false;
      }
    }
    return true;
  };

  const isMathType = globalTypes(checker, isLibrary, 'Math');
  // Whether the type says what it is, and that is neither the global object nor `Math`.
  const harmlessType = async (type: Type | undefined): Promise<boolean> => {
    if (!type || type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return false;
    if (isTypeParameter(type)) return harmlessType(await checker.getConstraintOfTypeParameter(type));
    if (isIndexedAccessType(type) || isConditionalType(type) || isSubstitutionType(type)) return false;
    if (type.isUnionType() || type.isIntersectionType()) {
      for (const member of await type.getTypes()) if (!await harmlessType(member)) return false;
      return true;
    }
    return !await isGlobalType(type) && !await isMathType(type);
  };
  const declaredType = async (symbol: Symbol | undefined) => symbol && checker.getTypeOfSymbol(symbol);
  // Whether the name of the global object `node` is that of a property of another object, read by an access or by
  // a pattern, whose declared type leads neither to the global object nor to `Math`.
  const readsOtherProperty = async (node: Identifier): Promise<boolean> => {
    const { parent } = node;
    if (parent.kind === SyntaxKind.PropertyAccessExpression && (parent as PropertyAccessExpression).name === node) {
      if (!await harmlessType(await checker.getTypeAtLocation((parent as PropertyAccessExpression).expression))) return false;
      const symbol = await checker.getSymbolAtLocation(node);
      return await harmlessType(await checker.getTypeAtLocation(parent))
        && (!symbol || await harmlessType(await declaredType(symbol)));
    }
    const element = parent as BindingElement;
    if (element.kind === SyntaxKind.BindingElement && element.parent.kind === SyntaxKind.ObjectBindingPattern
      && (element.propertyName ?? element.name) === node) {
      const receiver = await checker.getTypeAtLocation(element.parent);
      if (!await harmlessType(receiver)) return false;
      const symbol = await receiver!.getProperty(node.text);
      return await harmlessType(await checker.getTypeAtLocation(element.name!))
        && (!symbol || await harmlessType(await declaredType(symbol)));
    }
    // An assignment pattern says what it reads only where its value stands beside it.
    const property = parent as PropertyAssignment;
    if ((property.kind !== SyntaxKind.PropertyAssignment && property.kind !== SyntaxKind.ShorthandPropertyAssignment)
      || property.name !== node) return false;
    const assignment = property.parent.parent as BinaryExpression;
    if (assignment.kind !== SyntaxKind.BinaryExpression || assignment.left !== property.parent
      || assignment.operatorToken.kind !== SyntaxKind.EqualsToken) return false;
    const receiver = await checker.getTypeAtLocation(assignment.right);
    if (!await harmlessType(receiver)) return false;
    return harmlessType(await declaredType(await receiver!.getProperty(node.text)));
  };

  for (const node of nodes) {
    // A value that has the type of the global object, whatever its name is.
    if (isValue(node) && await holdsGlobal(node) && !staysInside(node)) return node;
    if (node.kind === SyntaxKind.ThisKeyword && script && topThis(node) && !staysInside(node)) return node;
    const { parent } = node;
    // A computed key of a pattern reads a property that nothing tells.
    if (node.kind === SyntaxKind.ComputedPropertyName && (parent.parent.kind === SyntaxKind.ObjectBindingPattern
      || parent.kind === SyntaxKind.PropertyAssignment && written(parent.parent))) {
      const { kind } = (node as ComputedPropertyName).expression;
      if (kind !== SyntaxKind.StringLiteral && kind !== SyntaxKind.NumericLiteral) return node;
    }
    // The string is refused only as the key of an access on something that is not known to declare it.
    if (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) {
      // A pattern declares its own key, so only the symbol of an element access says what is read.
      if ((node as unknown as { text: string }).text === 'Math' && isKey(node)) {
        const access = unwrapped(node).parent as ElementAccessExpression;
        if (access.kind !== SyntaxKind.ElementAccessExpression || !await own(await checker.getSymbolAtLocation(node))
          || !await built(access.expression)) return node;
      }
      continue;
    }
    if (node.kind !== SyntaxKind.Identifier) continue;
    const { text } = node as Identifier;
    if (!WATCHED.has(text)) continue;
    const binding = parent.kind === SyntaxKind.BindingElement && parent.parent.kind === SyntaxKind.ObjectBindingPattern
      && ((parent as BindingElement).propertyName ?? (parent as BindingElement).name) === node;
    if (text === 'Math') {
      // The key of a pattern reads a property that no symbol tells.
      if (binding) return node;
      if (await isOwn(node)) {
        const access = parent as PropertyAccessExpression;
        if (access.kind === SyntaxKind.PropertyAccessExpression && access.name === node && !await built(access.expression)) {
          return node;
        }
        continue;
      }
      // The global `Math` as a value: only the object of a direct read or call of a member that the library declares.
      const access = isValue(node) && parent.kind !== SyntaxKind.ShorthandPropertyAssignment ? directRead(node) : undefined;
      if (!access || !MEMBERS.has((access.name as Identifier).text)) return node;
      const symbol = await checker.getSymbolAtLocation(node);
      if (symbol && symbol.name !== 'Math') return node;
      continue;
    }
    if (await isOwn(node) && !binding) continue;
    if (GLOBAL_OBJECTS.has(text) && await readsOtherProperty(node as Identifier)) continue;
    // The name stands for the object itself, or names the property that the access before it reads.
    const value = parent.kind === SyntaxKind.PropertyAccessExpression && (parent as PropertyAccessExpression).name === node ? parent : node;
    if (parent.kind === SyntaxKind.ShorthandPropertyAssignment || !staysInside(value)) return node;
  }
  return;
}
